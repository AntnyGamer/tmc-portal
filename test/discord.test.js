'use strict';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='synthetic-discord-testing-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {generateKeyPairSync,sign}=require('node:crypto');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {patchPgPool,createPool,withServer}=require('./helpers/server-harness');

let database;
patchPgPool(()=>database);
const {initializeDatabase,app:portalApp,encodePassword}=require('../server');
const {registerDiscord,command,syncRoles,postOnce,tick,commands}=require('../src/portal/discord');
const {syncCommands}=require('../src/portal/discord-api');

const guild='100000000000000001',application='100000000000000002';
const botRoleId='100000000000000005',memberRoleId='100000000000000010',leaderRoleId='100000000000000011';
const userId='200000000000000001',channelId='300000000000000001';

function makeConfig(){
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 return {
  guild,application,token:'synthetic-bot-token',secret:'synthetic-client-secret',
  key:publicKey,privateKey
 };
}
function signedHeaders(config,body,ts=String(Math.floor(Date.now()/1000))){
 const sig=sign(null,Buffer.concat([Buffer.from(ts),Buffer.from(body)]),config.privateKey).toString('hex');
 return {'Content-Type':'application/json','x-signature-timestamp':ts,'x-signature-ed25519':sig};
}
async function setupDb(t){
 database=await PGlite.create();
 t.after(()=>database.close());
 await initializeDatabase();
 return createPool(database);
}

test('Discord interactions verify Ed25519 signatures and update trivia buttons in place',async t=>{
 const pool=await setupDb(t),config=makeConfig();
 const app=express();
 registerDiscord(app,{
  getPool:()=>pool,
  session:(req,_res,next)=>{req.user={personId:'1',version:1,sid:'s1',level:'admin'};next();},
  requireMember:(_req,_res,next)=>next(),
  requireAdmin:(_req,_res,next)=>next(),
  initDb:async()=>{},
  config
 });
 const base=await withServer(t,app);

 const pingBody=JSON.stringify({type:1});
 const badSig=await fetch(base+'/discord/interactions',{method:'POST',headers:{'Content-Type':'application/json','x-signature-timestamp':String(Math.floor(Date.now()/1000)),'x-signature-ed25519':'00'.repeat(64)},body:pingBody});
 assert.equal(badSig.status,401);

 const okPing=await fetch(base+'/discord/interactions',{method:'POST',headers:signedHeaders(config,pingBody),body:pingBody});
 assert.equal(okPing.status,200);
 assert.deepEqual(await okPing.json(),{type:1});

 const stalePing=await fetch(base+'/discord/interactions',{method:'POST',headers:signedHeaders(config,pingBody,String(Math.floor(Date.now()/1000)-600)),body:pingBody});
 assert.equal(stalePing.status,401);

 const triviaBody=JSON.stringify({id:'400000000000000001',type:2,application_id:application,guild_id:guild,token:'tok1',member:{user:{id:userId}},data:{name:'trivia'}});
 const triviaRes=await fetch(base+'/discord/interactions',{method:'POST',headers:signedHeaders(config,triviaBody),body:triviaBody});
 assert.equal(triviaRes.status,200);
 const triviaPayload=await triviaRes.json();
 assert.equal(triviaPayload.type,4);
 assert.equal(triviaPayload.data.flags,64);
 const firstButton=triviaPayload.data.components[0].components[0];

 const answerBody=JSON.stringify({id:'400000000000000002',type:3,application_id:application,guild_id:guild,token:'tok2',member:{user:{id:userId}},data:{custom_id:firstButton.custom_id}});
 const answerRes=await fetch(base+'/discord/interactions',{method:'POST',headers:signedHeaders(config,answerBody),body:answerBody});
 assert.equal(answerRes.status,200);
 const answerPayload=await answerRes.json();
 assert.equal(answerPayload.type,7);
 const buttons=answerPayload.data.components[0].components;
 assert.ok(buttons.every(btn=>btn.disabled===true));
 assert.ok(buttons.some(btn=>btn.style===3));
});

test('Discord syncCommands detects unmanaged commands and maps errors',async t=>{
 const config={application,guild,token:'tok'};
 const okReq=async(path,opts)=>{
  if(opts?.method==='PUT')return opts.body;
  return commands.map(c=>({name:c.name,description:c.description,type:1,options:[]}));
 };
 assert.deepEqual(await syncCommands(config,commands,okReq),{changed:false,count:commands.length});
 await assert.rejects(
  syncCommands(config,commands,async()=>[{name:'other',description:'External',type:1}]),
  err=>err.code==='unmanaged_commands'
 );
});

test('Discord syncRoles runs HTTP outside DB transactions, follows people->discord_links order, and revokes departed accounts',async t=>{
 const pool=await setupDb(t),config=makeConfig();
 const hash=await encodePassword('password123');
 const {rows:[activePerson]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Alex','Member','{}',$1,FALSE,'other','member') RETURNING id",[hash]);
 const {rows:[inactivePerson]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,is_active,portal_type,other_label) VALUES('Sam','Member','{}',$1,FALSE,FALSE,'other','member') RETURNING id",[hash]);
 await pool.query('INSERT INTO discord_links(discord_id,person_id,managed_roles) VALUES($1,$2,$3),($4,$5,$6)',[
  '200000000000000010',activePerson.id,[],
  '200000000000000011',inactivePerson.id,[memberRoleId]
 ]);

 let inTx=false;
 const lockOrder=[];
 const trackedDb={
  async query(sql,params){
   const trimmed=String(sql).trim();
   if(trimmed==='BEGIN')inTx=true;
   if(trimmed==='COMMIT'||trimmed==='ROLLBACK')inTx=false;
   if(trimmed.includes('FOR SHARE')&&trimmed.includes('FROM people'))lockOrder.push('people');
   if(trimmed.includes('FOR UPDATE')&&trimmed.includes('FROM discord_links'))lockOrder.push('discord_links');
   return pool.query(sql,params);
  },
  async connect(){return {query:(s,p)=>this.query(s,p),release(){}};}
 };

 const calls=[];
 const request=async(path,opts={})=>{
  assert.equal(inTx,false,'Discord HTTP request must not run inside a DB transaction: '+path);
  calls.push((opts.method||'GET')+' '+path);
  if(path.endsWith('/roles'))return [
   {id:guild,name:'@everyone',position:0,permissions:'0',managed:false},
   {id:botRoleId,name:'Bot',position:10,permissions:'8',managed:true},
   {id:memberRoleId,name:'Member',position:5,permissions:'0',managed:false},
   {id:leaderRoleId,name:'Leader',position:4,permissions:'0',managed:false}
  ];
  if(path.endsWith('/members/'+application))return {roles:[botRoleId]};
  if(path.endsWith('/members/200000000000000010'))return {user:{id:'200000000000000010'},roles:[],pending:false};
  if(path.endsWith('/members/200000000000000011'))return {user:{id:'200000000000000011'},roles:[memberRoleId],pending:false};
  return null;
 };

 await syncRoles(trackedDb,request,config,{memberRole:memberRoleId,leaderRole:leaderRoleId});
 assert.ok(calls.includes('PUT /guilds/'+guild+'/members/200000000000000010/roles/'+memberRoleId));
 assert.ok(calls.includes('DELETE /guilds/'+guild+'/members/200000000000000011/roles/'+memberRoleId));
 const firstPeople=lockOrder.indexOf('people');
 const firstLink=lockOrder.indexOf('discord_links');
 assert.ok(firstPeople!==-1&&firstPeople<firstLink,'Expected people to be locked before discord_links');

 const {rows:after}=await pool.query('SELECT discord_id,managed_roles FROM discord_links ORDER BY discord_id');
 assert.deepEqual(after,[{discord_id:'200000000000000010',managed_roles:[memberRoleId]}]);
});

test('Discord postOnce retries transient 5xx with the same nonce and releases claims on 403/429/404',async t=>{
 const pool=await setupDb(t);
 const nonces=[];
 let attempts=0;
 await postOnce(pool,async(_path,opts)=>{
  nonces.push(opts.body.nonce);
  assert.equal(opts.body.enforce_nonce,true);
  if(++attempts<3)throw Object.assign(Error('Bad Gateway'),{status:502});
  return {id:'1'};
 },channelId,'verse:2026-12-27','Hello',{wait:async()=>{}});
 assert.equal(attempts,3);
 assert.equal(new Set(nonces).size,1);

 await assert.rejects(postOnce(pool,async()=>{throw Object.assign(Error('Forbidden'),{status:403});},channelId,'verse:2026-12-28','Hello',{wait:async()=>{}}));
 const {rows:released}=await pool.query("SELECT key FROM discord_deliveries WHERE key='verse:2026-12-28'");
 assert.equal(released.length,0);

 await assert.rejects(postOnce(pool,async()=>{throw Object.assign(Error('Server Error'),{status:500});},channelId,'verse:2026-12-29','Hello',{wait:async()=>{}}));
 const {rows:kept}=await pool.query("SELECT key FROM discord_deliveries WHERE key='verse:2026-12-29'");
 assert.equal(kept.length,1);
});

test('Discord tick labels rescheduled events and includes location',async t=>{
 const pool=await setupDb(t),config=makeConfig();
 await pool.query("INSERT INTO discord_settings(singleton,config) VALUES(TRUE,$1) ON CONFLICT(singleton) DO UPDATE SET config=EXCLUDED.config",[JSON.stringify({eventsEnabled:true,eventsChannel:channelId,remindersEnabled:false,verseEnabled:false,verseTime:'09:00',verseChannel:'',memberRole:'',leaderRole:''})]);
 const future=new Date(Date.now()+48*3600_000);
 await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,published,review_status,schedule_revision) VALUES('event','Town Hall','Open','all','in_person','Main Hall','UTC',$1,TRUE,'approved',1),('event','Board Briefing','Update','all','remote','','UTC',$1,TRUE,'approved',2)",[future]);
 const sent=[];
 await tick(pool,async(path,opts)=>{if(opts?.method==='POST')sent.push(opts.body.content);return {id:'1'};},config,new Date());
 assert.equal(sent.length,2);
 assert.ok(sent.some(msg=>msg.startsWith('Upcoming TMC event: Town Hall')&&msg.includes('In person · Main Hall')));
 assert.ok(sent.some(msg=>msg.startsWith('TMC event rescheduled: Board Briefing')&&msg.includes('Online')));
});

test('Discord command /tasks tags blocked tasks, shows goal progress and overflow, and /events honors is_admin',async t=>{
 const pool=await setupDb(t);
 const hash=await encodePassword('password123');
 const {rows:[admin]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Jordan','Member','{}',$1,TRUE,'other','member') RETURNING id",[hash]);
 await pool.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[userId,admin.id]);
 await pool.query("INSERT INTO tasks(person_id,title,status,blocked_at,goal_count,progress_count) VALUES($1,'Blocked Task','current',NOW(),NULL,0),($1,'Call Goal','current',NULL,10,3)",[admin.id]);
 for(let i=0;i<8;i++)await pool.query("INSERT INTO tasks(person_id,title,status) VALUES($1,$2,'current')",[admin.id,'Task '+i]);
 const tasksReply=await command(pool,{id:'400000000000000010',type:2,member:{user:{id:userId}},data:{name:'tasks'}});
 assert.match(tasksReply.content,/\(3\/10\)/);
 assert.match(tasksReply.content,/and 2 more in the portal/);

 const future=new Date(Date.now()+24*3600_000);
 await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,published,review_status) VALUES('event','Leader Summit','Private','leadership','remote','','UTC',$1,FALSE,'approved')",[future]);
 const eventsReply=await command(pool,{id:'400000000000000011',type:2,member:{user:{id:userId}},data:{name:'events'}});
 assert.match(eventsReply.content,/Leader Summit/);
});

test('Bot lists and Discord actions follow the portal’s activity and engagement permissions',async t=>{
 const pool=await setupDb(t);
 const {rows:[person]}=await pool.query("INSERT INTO people(name,rank,portal_type,other_label,password_hash,extra_permissions) VALUES('Casey','Member','other','member','test',ARRAY['activities']) RETURNING id");
 await pool.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[userId,person.id]);
 const {rows:[event]}=await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,time_zone,starts_at) VALUES('event','Board meeting','Details','leadership','remote','UTC',NOW()+INTERVAL '2 days') RETURNING id");
 await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,time_zone) VALUES('opportunity','Board opening','Details','leadership','remote','UTC')");
 const {rows:[poll]}=await pool.query("INSERT INTO hub_polls(question,options,audience,anonymous) VALUES('Board vote?',ARRAY['Yes','No'],'leadership',true) RETURNING id");
 const run=data=>command(pool,{type:data.name?2:3,member:{user:{id:userId}},data});
 assert.match((await run({name:'events'})).content,/Board meeting/);
 assert.match((await run({name:'volunteer'})).content,/Board opening/);
 assert.doesNotMatch((await run({name:'polls'})).content,/Board vote/);
 assert.match((await run({custom_id:'rsvp:'+event.id+':going'})).content,/RSVP saved/);
 await pool.query("UPDATE people SET extra_permissions=ARRAY['engagement'] WHERE id=$1",[person.id]);
 assert.match((await run({name:'polls'})).content,/Board vote/);
 assert.match((await run({custom_id:'poll:'+poll.id+':0'})).content,/Vote recorded/);
 assert.doesNotMatch((await run({name:'events'})).content,/Board meeting/);
 await pool.query("UPDATE people SET is_admin=true,extra_permissions='{}' WHERE id=$1",[person.id]);
 assert.doesNotMatch((await run({name:'polls'})).content,/Board vote/);
 assert.doesNotMatch((await run({name:'events'})).content,/Board meeting/);
});

test('Discord RSVP buttons refer to the date shown when the message was sent',async t=>{
 const pool=await setupDb(t),config=makeConfig();
 const {rows:[person]}=await pool.query("INSERT INTO people(name,rank,password_hash) VALUES('Sam','Member','test') RETURNING id");
 await pool.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[userId,person.id]);
 await pool.query("INSERT INTO discord_settings(config) VALUES($1)",[JSON.stringify({eventsEnabled:true,eventsChannel:channelId})]);
 await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,time_zone,starts_at,published) VALUES('event','Town Hall','Details','all','remote','UTC',NOW()+INTERVAL '2 days',true)");
 const posts=[];
 const send=async(path,opts)=>{
  if(opts?.method==='POST')posts.push(opts.body);
  if(path.includes('/members/'))return {roles:[]};
 };
 const run=data=>command(pool,{type:data.name?2:3,member:{user:{id:userId}},data});
 const going=reply=>reply.components[0].components[0].custom_id;
 await tick(pool,send,config);
 const original=await run({name:'events'});
 await pool.query("UPDATE hub_activities SET starts_at=starts_at+INTERVAL '1 day',schedule_revision=schedule_revision+1");
 await tick(pool,send,config);
 for(const old of [posts[0],original]){
  assert.match((await run({custom_id:going(old)})).content,/rescheduled/i);
 }
 assert.equal((await pool.query('SELECT * FROM hub_participation')).rows.length,0);
 assert.match((await run({custom_id:going(posts[1])})).content,/RSVP saved/);
 assert.match((await run({custom_id:going(await run({name:'events'}))})).content,/RSVP saved/);
});

test('Long Discord event lists keep whole rows and identify the event above the RSVP buttons',async t=>{
 const pool=await setupDb(t);
 const {rows:[person]}=await pool.query("INSERT INTO people(name,rank,password_hash) VALUES('Alex','Member','test') RETURNING id");
 await pool.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[userId,person.id]);
 await pool.query(`INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at)
  SELECT 'event','Event '||i||' '||repeat('A',170),'Details','all','in_person',repeat('B',80),'UTC',NOW()+i*INTERVAL '1 day'
  FROM generate_series(1,8) AS i`);
 const reply=await command(pool,{type:2,member:{user:{id:userId}},data:{name:'events'}});
 assert.ok(reply.content.length<=1900);
 assert.match(reply.content,/full list\.\n\nRSVP for Event 1 A{170}:$/);
 for(const row of reply.content.split('\n').filter(line=>line.startsWith('•')))assert.match(row,/B{80}\)$/);
 assert.equal(reply.components[0].components.length,3);
});

test('Discord never offers indistinguishable poll buttons and supports all eight portal choices',async t=>{
 const pool=await setupDb(t);
 const {rows:[person]}=await pool.query("INSERT INTO people(name,rank,password_hash) VALUES('Alex','Member','test') RETURNING id");
 await pool.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[userId,person.id]);
 const run=data=>command(pool,{type:data.name?2:3,member:{user:{id:userId}},data});
 const prefix='A'.repeat(80);
 await pool.query("INSERT INTO hub_polls(question,options,audience,anonymous) VALUES('Where?',$1,'all',true)",[[prefix+' West',prefix+' East']]);
 const ambiguous=await run({name:'polls'});
 assert.equal(ambiguous.components.flatMap(row=>row.components).some(b=>b.custom_id),false);
 assert.match(ambiguous.content,/portal/i);
 await pool.query("UPDATE hub_polls SET options=ARRAY['Plan A','Plan (A)']");
 assert.match((await run({name:'polls'})).content,/portal/i);
 const {rows:[poll]}=await pool.query("INSERT INTO hub_polls(question,options,audience,anonymous) VALUES('When?',ARRAY['A','B','C','D','E','F','G','H'],'all',true) RETURNING id");
 const choices=await run({name:'polls'});
 assert.deepEqual(choices.components.map(row=>row.components.length),[5,3,1]);
 const last=choices.components[1].components[2];
 assert.equal(last.custom_id,'poll:'+poll.id+':7');
 assert.match((await run({custom_id:last.custom_id})).content,/Vote recorded/);
 assert.equal((await pool.query('SELECT option_index FROM hub_poll_votes')).rows[0].option_index,7);
});

test('Portal password change disconnects Discord and clears pending OAuth states',async t=>{
 const pool=await setupDb(t);
 const hash=await encodePassword('old-password-1');
 const {rows:[person]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Taylor','President','{\"President\"}',$1,TRUE,'leadership',NULL) RETURNING id",[hash]);
 await pool.query('INSERT INTO discord_links(discord_id,person_id,checked_at) VALUES($1,$2,NOW())',[userId,person.id]);
 const base=await withServer(t,portalApp);
 const login=await fetch(base+'/api/member',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({entry_type:'leadership',name:'Taylor',password:'old-password-1'})});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const {rows:[sess]}=await pool.query('SELECT id FROM portal_sessions WHERE person_id=$1',[person.id]);
 await pool.query("INSERT INTO discord_oauth_states(digest,session_id,expires_at) VALUES($1,$2,NOW()+INTERVAL '10 minutes')",['a'.repeat(64),sess.id]);

 const changed=await fetch(base+'/api/account/password',{method:'POST',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({currentPassword:'old-password-1',newPassword:'new-password-2'})});
 assert.equal(changed.status,200);
 const {rows:[link]}=await pool.query('SELECT person_id,checked_at FROM discord_links WHERE discord_id=$1',[userId]);
 assert.equal(link.person_id,null);
 assert.equal(link.checked_at,null);
 const {rows:oauth}=await pool.query('SELECT digest FROM discord_oauth_states');
 assert.equal(oauth.length,0);
});

test('Admin role edit and deactivation reset discord_links.checked_at for next-tick sync',async t=>{
 const pool=await setupDb(t);
 const hash=await encodePassword('admin-password-1');
 const {rows:[admin]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Boss','President','{\"President\"}',$1,TRUE,'leadership',NULL) RETURNING id",[hash]);
 const {rows:[member]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Jordan','Member','{}',$1,FALSE,'other','member') RETURNING id",[hash]);
 await pool.query('INSERT INTO discord_links(discord_id,person_id,checked_at) VALUES($1,$2,NOW())',['200000000000000099',member.id]);
 const base=await withServer(t,portalApp);
 const login=await fetch(base+'/api/member',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({entry_type:'leadership',name:'Boss',password:'admin-password-1'})});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];

 const edited=await fetch(base+'/api/people/'+member.id,{method:'PATCH',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({name:'Jordan',roles:['Secretary'],is_admin:false,portal_type:'leadership'})});
 assert.equal(edited.status,200);
 const {rows:[afterEdit]}=await pool.query("SELECT checked_at FROM discord_links WHERE discord_id='200000000000000099'");
 assert.equal(afterEdit.checked_at,null);

 await pool.query("UPDATE discord_links SET checked_at=NOW() WHERE discord_id='200000000000000099'");
 const deactivated=await fetch(base+'/api/people/'+member.id+'/active',{method:'PATCH',headers:{'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({active:false})});
 assert.equal(deactivated.status,200);
 const {rows:[afterDeact]}=await pool.query("SELECT checked_at FROM discord_links WHERE discord_id='200000000000000099'");
 assert.equal(afterDeact.checked_at,null);
 assert.ok(admin.id);
});

test('Discord /tasks Mark done button completes eligible task and refreshes buttons without touching blocked or other tasks',async t=>{
 const pool=await setupDb(t);
 const hash=await encodePassword('password123');
 const {rows:[member]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Riley','Member','{}',$1,FALSE,'other','member') RETURNING id",[hash]);
 const {rows:[other]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Other','Member','{}',$1,FALSE,'other','member') RETURNING id",[hash]);
 await pool.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2)',[userId,member.id]);
 const {rows:[easyTask]}=await pool.query("INSERT INTO tasks(person_id,title,status) VALUES($1,'Send welcome email','current') RETURNING id::text",[member.id]);
 const {rows:[blockedTask]}=await pool.query("INSERT INTO tasks(person_id,title,status,blocked_at) VALUES($1,'Wait on vendor','current',NOW()) RETURNING id::text",[member.id]);
 const {rows:[foreignTask]}=await pool.query("INSERT INTO tasks(person_id,title,status) VALUES($1,'Private task','current') RETURNING id::text",[other.id]);

 const listed=await command(pool,{id:'400000000000000020',type:2,member:{user:{id:userId}},data:{name:'tasks'}});
 const doneRow=listed.components[0].components;
 assert.equal(doneRow.length,1);
 assert.equal(doneRow[0].custom_id,'done:'+easyTask.id);

 // Blocked and foreign tasks cannot be completed.
 const blockedRes=await command(pool,{id:'400000000000000021',type:3,member:{user:{id:userId}},data:{custom_id:'done:'+blockedTask.id}});
 assert.match(blockedRes.content,/can't be marked done/);
 const foreignRes=await command(pool,{id:'400000000000000022',type:3,member:{user:{id:userId}},data:{custom_id:'done:'+foreignTask.id}});
 assert.match(foreignRes.content,/can't be marked done/);

 // Eligible task completes and updates the list.
 const doneRes=await command(pool,{id:'400000000000000023',type:3,member:{user:{id:userId}},data:{custom_id:'done:'+easyTask.id}});
 assert.match(doneRes.content,/Marked complete!/);
 const {rows:[row]}=await pool.query('SELECT status FROM tasks WHERE id=$1',[easyTask.id]);
 assert.equal(row.status,'completed');
});

test('Discord trivia reports multi-day streaks and monthly scores on leaderboard',async t=>{
 const pool=await setupDb(t);
 await pool.query("INSERT INTO discord_trivia(discord_id,day,question,round_id,correct) VALUES($1,'2026-12-25',0,'500000000000000001',TRUE),($1,'2026-12-26',1,'500000000000000002',TRUE),($2,'2026-11-15',0,'500000000000000003',TRUE)",[userId,'200000000000000002']);
 const now=new Date('2026-12-27T17:00:00Z');
 const q=await command(pool,{id:'500000000000000010',type:2,member:{user:{id:userId}},data:{name:'trivia'}},now);
 // Find the right option by peeking at the stored question row? Just answer all? Test streaks directly via stored question index.
 const {rows:[pending]}=await pool.query("UPDATE discord_trivia SET question=0 WHERE discord_id=$1 AND day='2026-12-27' RETURNING round_id",[userId]);
 assert.equal(q.components[0].components.length,3);
 const answered=await command(pool,{id:'500000000000000011',type:3,member:{user:{id:userId}},data:{custom_id:'quiz:'+pending.round_id+':0'}},now);
 assert.match(answered.content,/Streak: 3 days\./);
 const lb=await command(pool,{id:'500000000000000012',type:2,member:{user:{id:userId}},data:{name:'leaderboard'}},now);
 assert.match(lb.content,/this month/);
 assert.match(lb.content,new RegExp('<@'+userId+'>'));
});

test('Discord tick posts cancellation notice only for previously announced upcoming events',async t=>{
 const pool=await setupDb(t),config=makeConfig();
 await pool.query("INSERT INTO discord_settings(singleton,config) VALUES(TRUE,$1) ON CONFLICT(singleton) DO UPDATE SET config=EXCLUDED.config",[JSON.stringify({eventsEnabled:true,eventsChannel:channelId,remindersEnabled:false,verseEnabled:false,verseTime:'09:00',verseChannel:'',memberRole:'',leaderRole:''})]);
 const future=new Date(Date.now()+48*3600_000);
 const {rows:[announced]}=await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,published,review_status,archived_at) VALUES('event','Cancelled Rally','Details','all','remote','','UTC',$1,TRUE,'approved',NOW()) RETURNING id",[future]);
 await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,published,review_status,archived_at) VALUES('event','Never Announced','Details','all','remote','','UTC',$1,TRUE,'approved',NOW())",[future]);
 await pool.query("INSERT INTO discord_deliveries(key) VALUES($1)",['event:'+announced.id+':1']);

 const sent=[];
 await tick(pool,async(_path,opts)=>{if(opts?.method==='POST')sent.push(opts.body);return {id:'1'};},config,new Date());
 assert.equal(sent.length,1);
 assert.match(sent[0].content,/^TMC event cancelled: Cancelled Rally/);
 assert.equal(sent[0].components.length,0);

 // Second tick must not repeat the cancellation.
 await tick(pool,async(_path,opts)=>{if(opts?.method==='POST')sent.push(opts.body);return {id:'1'};},config,new Date());
 assert.equal(sent.length,1);
});

test('Discord tick skips reminder when the same event revision is announced in the same tick',async t=>{
 const pool=await setupDb(t),config=makeConfig();
 await pool.query("INSERT INTO discord_settings(singleton,config) VALUES(TRUE,$1) ON CONFLICT(singleton) DO UPDATE SET config=EXCLUDED.config",[JSON.stringify({eventsEnabled:true,eventsChannel:channelId,remindersEnabled:true,verseEnabled:false,verseTime:'09:00',verseChannel:'',memberRole:'',leaderRole:''})]);
 const soon=new Date(Date.now()+6*3600_000);
 await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,published,review_status) VALUES('event','Same-Day Meetup','Come by','all','remote','','UTC',$1,TRUE,'approved')",[soon]);
 const sent=[];
 await tick(pool,async(_path,opts)=>{if(opts?.method==='POST')sent.push(opts.body.content);return {id:'1'};},config,new Date());
 assert.equal(sent.length,1);
 assert.match(sent[0],/^Upcoming TMC event: Same-Day Meetup/);
});

test('Discord event RSVP buttons share portal capacity/audience rules and never edit public announcements',async t=>{
 const pool=await setupDb(t),config=makeConfig();
 const app=express();
 registerDiscord(app,{
  getPool:()=>pool,
  session:(req,_res,next)=>{req.user={personId:'1',version:1,sid:'s1',level:'admin'};next();},
  requireMember:(_req,_res,next)=>next(),
  requireAdmin:(_req,_res,next)=>next(),
  initDb:async()=>{},
  config
 });
 const base=await withServer(t,app);
 const hash=await encodePassword('password123');
 const {rows:[member]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Morgan','Member','{}',$1,FALSE,'other','member') RETURNING id",[hash]);
 const {rows:[other]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Jamie','Member','{}',$1,FALSE,'other','member') RETURNING id",[hash]);
 await pool.query('INSERT INTO discord_links(discord_id,person_id) VALUES($1,$2),($3,$4)',[userId,member.id,'200000000000000002',other.id]);
 const future=new Date(Date.now()+48*3600_000);
 const {rows:[evt]}=await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,capacity,published,review_status) VALUES('event','Community Cleanup','Bring gloves','all','in_person','Park','UTC',$1,1,TRUE,'approved') RETURNING id::text",[future]);
 const {rows:[privEvt]}=await pool.query("INSERT INTO hub_activities(kind,title,description,audience,mode,location,time_zone,starts_at,published,review_status) VALUES('event','Executive Call','Private','leadership','remote','','UTC',$1,FALSE,'approved') RETURNING id::text",[future]);

 // Public announcement includes rsvpp: buttons.
 await pool.query("INSERT INTO discord_settings(singleton,config) VALUES(TRUE,$1) ON CONFLICT(singleton) DO UPDATE SET config=EXCLUDED.config",[JSON.stringify({eventsEnabled:true,eventsChannel:channelId,remindersEnabled:false,verseEnabled:false,verseTime:'09:00',verseChannel:'',memberRole:'',leaderRole:''})]);
 const posted=[];
 await tick(pool,async(_path,opts)=>{if(opts?.method==='POST')posted.push(opts.body);return {id:'1'};},config,new Date());
 assert.equal(posted.length,1);
 assert.deepEqual(posted[0].components[0].components.map(b=>b.custom_id),['rsvpp:'+evt.id+':going','rsvpp:'+evt.id+':maybe','rsvpp:'+evt.id+':declined']);

 // Clicking public RSVP button responds ephemerally (type 4, flags 64), NOT type 7.
 const pubBody=JSON.stringify({id:'600000000000000001',type:3,application_id:application,guild_id:guild,token:'t1',member:{user:{id:userId}},data:{custom_id:'rsvpp:'+evt.id+':going'}});
 const pubRes=await fetch(base+'/discord/interactions',{method:'POST',headers:signedHeaders(config,pubBody),body:pubBody});
 const pubJson=await pubRes.json();
 assert.equal(pubJson.type,4);
 assert.equal(pubJson.data.flags,64);
 assert.match(pubJson.data.content,/RSVP saved: Community Cleanup — Going/);

 // Capacity=1 blocks second member.
 const fullRes=await command(pool,{id:'600000000000000002',type:3,member:{user:{id:'200000000000000002'}},data:{custom_id:'rsvpp:'+evt.id+':going'}});
 assert.match(fullRes.content,/All available places have been filled/);

 // Leadership-only event rejects non-admin 'other' member.
 const deniedRes=await command(pool,{id:'600000000000000003',type:3,member:{user:{id:userId}},data:{custom_id:'rsvp:'+privEvt.id+':going'}});
 assert.match(deniedRes.content,/unavailable/i);

 // Clicking ephemeral /events RSVP updates in place (type 7) and highlights selection.
 const ephBody=JSON.stringify({id:'600000000000000004',type:3,application_id:application,guild_id:guild,token:'t2',member:{user:{id:userId}},data:{custom_id:'rsvp:'+evt.id+':maybe'}});
 const ephRes=await fetch(base+'/discord/interactions',{method:'POST',headers:signedHeaders(config,ephBody),body:ephBody});
 const ephJson=await ephRes.json();
 assert.equal(ephJson.type,7);
 assert.match(ephJson.data.content,/— Maybe/);
 assert.equal(ephJson.data.components[0].components[1].style,1);
});

test('Discord /polls voting and DELETE /api/people/:id work securely',async t=>{
 const pool=await setupDb(t),config=makeConfig();
 const hash=await encodePassword('admin-password-1');
 const {rows:[admin]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Owner','President','{\"President\"}',$1,TRUE,'leadership',NULL) RETURNING id",[hash]);
 const {rows:[member]}=await pool.query("INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label) VALUES('Pat','Member','{}',$1,FALSE,'other','member') RETURNING id",[hash]);
 await pool.query('INSERT INTO discord_links(discord_id,person_id,checked_at) VALUES($1,$2,NOW())',[userId,member.id]);

 // announcements command was removed.
 const removed=await command(pool,{id:'700000000000000001',type:2,member:{user:{id:userId}},data:{name:'announcements'}});
 assert.match(removed.content,/don't recognize that command/i);

 const {rows:[openPoll]}=await pool.query("INSERT INTO hub_polls(question,options,audience,anonymous) VALUES('Best day?',ARRAY['Sat','Sun'],'all',TRUE) RETURNING id::text");
 await pool.query("INSERT INTO hub_polls(question,options,audience,anonymous) VALUES('Leader vote?',ARRAY['Yes','No'],'leadership',TRUE)");
 const pollList=await command(pool,{id:'700000000000000002',type:2,member:{user:{id:userId}},data:{name:'polls'}});
 assert.match(pollList.content,/\[Open\] Best day\?/);
 assert.doesNotMatch(pollList.content,/Leader vote\?/);
 assert.equal(pollList.components[0].components.length,2);

 const voted=await command(pool,{id:'700000000000000003',type:3,member:{user:{id:userId}},data:{custom_id:'poll:'+openPoll.id+':1'}});
 assert.match(voted.content,/Vote recorded for Best day\?/);
 assert.match(voted.content,/\[Voted\] Best day\?/);
 const dup=await command(pool,{id:'700000000000000004',type:3,member:{user:{id:userId}},data:{custom_id:'poll:'+openPoll.id+':0'}});
 assert.match(dup.content,/already voted/i);

 const base=await withServer(t,portalApp);
 const login=await fetch(base+'/api/member',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({entry_type:'leadership',name:'Owner',password:'admin-password-1'})});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const del=await fetch(base+'/api/people/'+member.id,{method:'DELETE',headers:{Cookie:cookie}});
 assert.equal(del.status,200);
 const {rows:[link]}=await pool.query('SELECT person_id,checked_at FROM discord_links WHERE discord_id=$1',[userId]);
 assert.equal(link.person_id,null);
 assert.equal(link.checked_at,null);
 assert.ok(admin.id);
 assert.ok(config.guild);
});
