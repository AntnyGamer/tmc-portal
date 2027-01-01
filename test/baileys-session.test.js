'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {createBaileysManager}=require('../src/portal/baileys-session');
const actor={sid:'admin-session',personId:'1',version:1};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
async function until(fn){
 for(let i=0;i<100;i++){const result=await fn();if(result)return result;await new Promise(resolve=>setTimeout(resolve,5));}
 assert.fail('Timed out waiting for connection state');
}
function fixture(t,{refuse=false,timeout=120000,groupMetadata={}}={}){
 const config={enabled:false,account:null,approved:[]},auth=new Map(),sockets=[];
 let keysCreated=0,requested=[];
 const db={async query(sql,args=[]){
  if(sql.includes('pg_try_advisory_lock'))return {rows:[{locked:true}]};
  if(sql.includes('pg_advisory_unlock'))return {rows:[{}]};
  if(sql.includes('FROM people p JOIN portal_sessions'))return {rows:args[0]==='1'?[{}]:[]};
  if(sql.startsWith('SELECT enabled,account,approved'))return {rows:[{...config}]};
  if(sql.startsWith('SELECT encrypted'))return {rows:auth.has(args[0])?[{encrypted:auth.get(args[0])}]:[]};
  if(sql==='DELETE FROM baileys_auth'){auth.clear();return {rows:[]};}
  if(sql.startsWith('WITH removed AS (DELETE FROM baileys_auth WHERE')){for(const id of args[0])auth.delete(id);for(let i=0;i<args[1].length;i++)auth.set(args[1][i],args[2][i]);return {rows:[]};}
  if(sql.startsWith('UPDATE baileys_settings SET enabled=')){config.enabled=sql.includes('TRUE');return {rows:[]};}
  if(sql.startsWith('UPDATE baileys_settings SET account=')){config.account=args[0];config.approved=[];return {rows:[]};}
  if(sql.startsWith('UPDATE baileys_settings SET approved=')){assert.equal(args[1],config.account);config.approved=args[0];return {rows:[]};}
  throw Error('Unexpected query: '+sql);
 },release(){}};
 const pool={query:db.query,connect:async()=>db};
 const lib={BufferJSON:{replacer:(_k,v)=>v,reviver:(_k,v)=>v},initAuthCreds:()=>({registered:false,nonce:++keysCreated}),default(options){
  const ev=new EventEmitter(),socket={ev,options,ended:false,connect(){},end(){this.ended=true;},async groupFetchAllParticipating(){return groupMetadata;},
   async requestPairingCode(phone){requested.push(phone);Object.assign(options.auth.creds,{me:{id:phone+'@s.whatsapp.net'},pairingCode:'ABC12345'});ev.emit('creds.update',options.auth.creds);if(refuse)throw {output:{statusCode:429}};return 'ABC12345';}};
  sockets.push(socket);return socket;
 }};
 const manager=createBaileysManager({getPool:()=>pool,initDb:async()=>{},signingKey:'test-secret',loadBaileys:async()=>lib,pairingTimeoutMs:timeout});
 t.after(()=>manager.stop());
 const status=()=>manager.getStatus({actor});
 const ready=socket=>socket.ev.emit('connection.update',{qr:'internal-registration-ready'});
 return {manager,status,ready,sockets,requested,config,auth};
}

test('requests one phone code after registration readiness, only the initiating session receives it',async t=>{
 const f=fixture(t);
 await assert.rejects(f.manager.enable(actor,'bad number'),/valid WhatsApp number/);
 await assert.rejects(f.manager.enable({...actor,personId:'2'},'+15551234567'),/Administrator/);
 await f.manager.enable(actor,'+1 (555) 123-4567');assert.equal(f.requested.length,0);
 const s=f.sockets[0];f.ready(s);f.ready(s);
 const result=await until(async()=>{const r=await f.status();return r.pairingCode&&r;});
 assert.deepEqual(f.requested,['15551234567']);assert.equal(result.pairingCode,'ABC12345');
 assert.equal(result.status,'pairing');assert.equal('qr' in result,false);
 assert.equal((await f.manager.getStatus({actor:{...actor,sid:'other'}})).pairingCode,null);
 assert.equal(f.auth.size,0,'unverified credentials must not be persisted');
 await f.manager.disable(actor);
 assert.equal((await f.status()).pairingCode,null);assert.equal(s.ended,true);
});

test('signed credentials survive restart-required even when registered was false',async t=>{
 const f=fixture(t);await f.manager.enable(actor,'15551234567');const s=f.sockets[0];f.ready(s);
 await until(async()=>(await f.status()).pairingCode);
 assert.deepEqual(f.requested,['15551234567']);
 s.ev.emit('creds.update',{registered:false,me:{id:'15551234567:2@s.whatsapp.net'},account:{signature:'verified-by-library'},signalIdentities:[{identifier:'synthetic'}]});
 s.ev.emit('connection.update',{isNewLogin:true});
 s.ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:515}}}});
 const next=await until(()=>f.sockets[1]);assert.equal(next.options.auth.creds.registered,true);
 assert.equal(next.options.auth.creds.pairingCode,undefined);
 assert.equal((await f.status()).pairingCode,null);
 next.user={id:'15551234567:2@s.whatsapp.net',name:'Bot'};
 next.ev.emit('connection.update',{connection:'open'});
 await until(async()=>(await f.status()).connected);
 assert.equal(f.config.account,'15551234567@s.whatsapp.net');
 await f.manager.disable(actor);await f.manager.enable(actor);
 assert.equal(f.sockets.length,3);assert.equal(f.requested.length,1);
 assert.equal(f.sockets[2].options.auth.creds.registered,true);
});

test('linked-device bursts wait for a free slot and do not run after disconnect',async t=>{
 const f=fixture(t);
 await f.manager.enable(actor,'15551234567');
 const s=f.sockets[0];
 s.ev.emit('creds.update',{me:{id:'15551234567@s.whatsapp.net'},account:{signature:'verified-by-library'},signalIdentities:[{}]});
 s.ev.emit('connection.update',{connection:'open'});
 await until(async()=>(await f.status()).connected);
 const started=[],release=[];
 f.manager.setMessageHandler(async(_sock,batch)=>{
  started.push(batch.messages[0].id);
  await new Promise(resolve=>release.push(resolve));
 });
 for(let id=1;id<=6;id++)s.ev.emit('messages.upsert',{type:'notify',messages:[{id}]});
 await tick();
 assert.deepEqual(started,[1,2,3,4]);
 release.shift()();
 await tick();
 assert.deepEqual(started,[1,2,3,4,5]);
 await f.manager.disable(actor);
 for(const finish of release)finish();
 await tick();
 assert.deepEqual(started,[1,2,3,4,5]);
});

test('community, announcement and duplicate group labels remain distinct without changing approvals',async t=>{
 const groupMetadata={
  '100001@g.us':{subject:'The Moral Coalition',isCommunity:true},
  '100002@g.us':{subject:'The Moral Coalition',isCommunityAnnounce:true,announce:true,linkedParent:'100001@g.us'},
  '100003@g.us':{subject:'Discussion',linkedParent:'100001@g.us'},
  '100004@g.us':{subject:'Discussion'},
  '100005@g.us':{subject:'Updates',announce:true}
 };
 const f=fixture(t,{groupMetadata});await f.manager.enable(actor,'15551234567');const s=f.sockets[0];f.ready(s);
 await until(async()=>(await f.status()).pairingCode);
 s.ev.emit('creds.update',{me:{id:'15551234567@s.whatsapp.net'},account:{signature:'verified'},signalIdentities:[{}]});
 s.ev.emit('connection.update',{connection:'open'});
 const result=await until(async()=>{const r=await f.status();return r.groups.length===5&&r;});
 const byId=Object.fromEntries(result.groups.map(g=>[g.id,g]));
 assert.equal(byId['100001@g.us'].label,'The Moral Coalition (Community)');
 assert.equal(byId['100002@g.us'].label,'The Moral Coalition (Announcements)');
 assert.equal(byId['100003@g.us'].label,'Discussion · 100003');
 assert.equal(byId['100004@g.us'].label,'Discussion · 100004');
 assert.equal(byId['100005@g.us'].label,'Updates (Admin-only group)');
 assert.equal(byId['100002@g.us'].name,'The Moral Coalition');
 const ids=['100002@g.us','100003@g.us'];await f.manager.approve(ids,actor);
 groupMetadata['100003@g.us'].subject='Member discussion';
 const updated=await f.manager.getStatus({refresh:true,actor});
 assert.deepEqual(updated.groups.filter(g=>g.approved).map(g=>g.id).sort(),ids);
 assert.equal(updated.groups.find(g=>g.id==='100003@g.us').label,'Member discussion');
 assert.equal(await f.manager.isApprovedGroup('100002@g.us'),true);
 assert.equal(await f.manager.isApprovedGroup('100001@g.us'),false);
});

test('early registered flag without signed identity is not treated as paired',async t=>{
 const f=fixture(t);await f.manager.enable(actor,'+15551234567');const s=f.sockets[0];f.ready(s);
 await until(async()=>(await f.status()).pairingCode);
 s.ev.emit('creds.update',{registered:true});
 s.ev.emit('connection.update',{connection:'close',lastDisconnect:{error:{output:{statusCode:515}}}});
 await until(async()=>(await f.status()).status==='needs_pairing');
 assert.equal(f.sockets.length,1);assert.equal(f.auth.size,0);assert.equal(f.config.enabled,false);
});

test('code request refusal returns a sanitized reason and no code',async t=>{
 const f=fixture(t,{refuse:true});await f.manager.enable(actor,'+15551234567');f.ready(f.sockets[0]);
 await until(async()=>(await f.status()).status==='needs_pairing');
 assert.match((await f.status()).lastError,/429/);assert.equal((await f.status()).pairingCode,null);assert.equal(f.config.enabled,false);
});

test('an abandoned code expires without a replacement or persisted secret',async t=>{
 const f=fixture(t,{timeout:75});await f.manager.enable(actor,'+15551234567');f.ready(f.sockets[0]);
 await until(async()=>(await f.status()).pairingCode);
 await until(async()=>(await f.status()).status==='needs_pairing');
 assert.equal((await f.status()).pairingCode,null);assert.match((await f.status()).lastError,/expired/);assert.equal(f.sockets.length,1);assert.equal(f.auth.size,0);
});

test('all bot transports share the current member-session lock',async()=>{
 const {lockBotMemberSession}=require('../src/portal/bot-commands');
 const db={query:async(sql,args)=>{
  assert.match(sql,/p\.credential_version=\$2/);
  assert.match(sql,/s\.expires_at>NOW\(\) FOR UPDATE OF p,s$/);
  assert.deepEqual(args,[actor.personId,actor.version,actor.sid]);
  return {rows:[{id:actor.personId}]};
 }};
 assert.deepEqual(await lockBotMemberSession(db,actor),{id:actor.personId});
 await assert.rejects(lockBotMemberSession({query:async()=>({rows:[]})},actor),/Please sign in again/);
});

test('group replies avoid a redundant database check but still require final group approval',async()=>{
 const {createBaileysCommandHandler}=require('../src/portal/baileys-commands');
 for(const revoke of [false,true]){
  let checks=0,sends=0;
  const manager={isCurrent:()=>true,accountId:()=> '15551234567@s.whatsapp.net',connectedAt:()=>Date.now()-5000,
   isApprovedGroup:async()=>++checks<3||!revoke};
  const db={query:async sql=>{
   if(sql.startsWith('DELETE FROM baileys_inbound'))return {rowCount:0};
   if(sql.startsWith('INSERT INTO baileys_inbound'))return {rows:[{digest:'claimed'}]};
   if(sql.startsWith('SELECT disabled FROM bot_command_settings'))return {rows:[]};
   throw Error('Unexpected command query: '+sql);
  }};
  const sock={async sendMessage(chat,{text}){assert.equal(chat,'123456@g.us');assert.match(text,/portal link/);sends++;}};
  await createBaileysCommandHandler({getPool:()=>db,signingKey:'synthetic',manager})(sock,{type:'notify',messages:[{
   key:{fromMe:false,remoteJid:'123456@g.us',participant:'123456789@lid',id:'message123'},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'!portal'}
  }]});
  assert.equal(checks,3);
  assert.equal(sends,revoke?0:1);
 }

 let linkReads=0,taskReads=0;const sent=[];
 const person={id:'42',name:'Casey',roles:['Member'],portal_type:'other',other_label:'member',is_admin:false,credential_version:1};
 const db={query:async sql=>{
  if(sql.startsWith('DELETE FROM baileys_inbound'))return {rowCount:0};
  if(sql.startsWith('INSERT INTO baileys_inbound'))return {rows:[{digest:'claimed'}]};
  if(sql.startsWith('SELECT disabled FROM bot_command_settings'))return {rows:[]};
  if(sql.includes('FROM baileys_links')){linkReads++;return {rows:[person]};}
  if(sql.includes('FROM tasks WHERE person_id')){taskReads++;return {rows:[]};}
  throw Error('Unexpected group command query: '+sql);
 }};
 const manager={isCurrent:()=>true,accountId:()=> '15551234567@s.whatsapp.net',connectedAt:()=>Date.now()-5000,isApprovedGroup:async()=>true};
 const sock={async sendMessage(_chat,{text}){sent.push(text);}};
 const handler=createBaileysCommandHandler({getPool:()=>db,signingKey:'synthetic',manager});
 for(const [index,name] of ['tasks','profile'].entries())await handler(sock,{type:'notify',messages:[{
  key:{fromMe:false,remoteJid:'123456@g.us',participant:'123456789@lid',id:'private'+index},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'!'+name}
 }]});
 assert.match(sent[0],/You’re all caught up|You're all caught up/);
 assert.match(sent[1],/Your TMC profile/);
 assert.match(sent[1],/Casey/);
 assert.equal(linkReads,4,'each personal group command must resolve and revalidate only the sender’s linked account');
 assert.equal(taskReads,1);
 const before=linkReads;
 await handler(sock,{type:'notify',messages:[{key:{fromMe:false,remoteJid:'123456@g.us',participant:'123456789@lid',id:'unlink123'},messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:'!unlink'}}]});
 assert.match(sent[2],/message this bot privately/);
 assert.equal(linkReads,before,'group unlink must never inspect or mutate an account link');
});

test('disappearing messages unwrap cleanly and sendMessage timeout frees in-flight slot',async()=>{
 const {createBaileysCommandHandler}=require('../src/portal/baileys-commands');
 let sends=0;
 const manager={isCurrent:()=>true,accountId:()=>'15551234567@s.whatsapp.net',connectedAt:()=>Date.now()-5000,isApprovedGroup:async()=>true,rememberSentMessage(){}};
 const db={query:async sql=>{
  if(sql.startsWith('DELETE FROM baileys_inbound'))return {rowCount:0};
  if(sql.startsWith('INSERT INTO baileys_inbound'))return {rows:[{digest:'claimed'}]};
  if(sql.startsWith('SELECT disabled FROM bot_command_settings'))return {rows:[]};
  throw Error('Unexpected query: '+sql);
 }};
 const handler=createBaileysCommandHandler({getPool:()=>db,signingKey:'synthetic',manager,sendTimeout:30});
 const sock={async sendMessage(_chat,{text}){sends++;assert.match(text,/portal link/);if(sends===1)return new Promise(()=>{});return {key:{id:'out1'},message:{conversation:text}};}};
 const nowSec=Math.floor(Date.now()/1000);
 await handler(sock,{type:'notify',messages:[{key:{fromMe:false,remoteJid:'123456789@lid',id:'ephem0001'},messageTimestamp:nowSec,message:{ephemeralMessage:{message:{extendedTextMessage:{text:'!portal'}}}}}]});
 await handler(sock,{type:'notify',messages:[{key:{fromMe:false,remoteJid:'123456789@lid',id:'ephem0002'},messageTimestamp:nowSec,message:{ephemeralMessage:{message:{ephemeralMessage:{message:{conversation:'!portal'}}}}}}]});
 assert.equal(sends,2);
});

test('groups.update patches cached labels incrementally, truncates above 500, and caches sent messages for retries',async t=>{
 const groupMetadata={};
 for(let i=0;i<502;i++)groupMetadata[String(100000+i)+'@g.us']={subject:'Group '+i};
 const f=fixture(t,{groupMetadata});
 await f.manager.enable(actor,'15551234567');const s=f.sockets[0];f.ready(s);
 await until(async()=>(await f.status()).pairingCode);
 s.ev.emit('creds.update',{me:{id:'15551234567@s.whatsapp.net'},account:{signature:'verified'},signalIdentities:[{}]});
 s.ev.emit('connection.update',{connection:'open'});
 const status=await until(async()=>{const r=await f.status();return r.groups.length===500&&r;});
 assert.equal(status.groupsTruncated,true);

 let fetches=0;
 const origFetch=s.groupFetchAllParticipating.bind(s);
 s.groupFetchAllParticipating=async()=>{fetches++;return origFetch();};
 s.ev.emit('groups.update',[{id:'100000@g.us',subject:'Renamed Group'}]);
 s.ev.emit('groups.update',[{id:'100000@g.us',subject:undefined,announce:true}]);
 const after=await f.status();
 assert.equal(fetches,0);
 assert.equal(after.groups.find(g=>g.id==='100000@g.us').label,'Renamed Group (Admin-only group)');

 const sent={key:{id:'sent123'},message:{conversation:'Hello'}};
 f.manager.rememberSentMessage(s,sent);
 assert.deepEqual(await s.options.getMessage({id:'sent123'}),{conversation:'Hello'});
 await f.manager.disable(actor);
 assert.equal(await s.options.getMessage({id:'sent123'}),undefined);
});

test('dedicated leaseClientFactory avoids pool.connect and cleans up on disable',async t=>{
 let poolConnects=0,clientConnects=0,clientEnds=0,unlocked=0;
 const config={enabled:false,account:null,approved:[]};
 const baseQuery=async sql=>{
  if(sql.includes('pg_try_advisory_lock'))return {rows:[{locked:true}]};
  if(sql.includes('pg_advisory_unlock')){unlocked++;return {rows:[{}]};}
  if(sql.includes('FROM people p JOIN portal_sessions'))return {rows:[{}]};
  if(sql.startsWith('SELECT enabled,account,approved'))return {rows:[{...config}]};
  if(sql.startsWith('UPDATE baileys_settings SET enabled=')){config.enabled=sql.includes('TRUE');return {rows:[{}]};}
  if(sql.startsWith('SELECT encrypted'))return {rows:[]};
  if(sql==='DELETE FROM baileys_auth')return {rows:[]};
  throw Error('Unexpected query: '+sql);
 };
 const pool={query:baseQuery,connect:async()=>{poolConnects++;throw Error('pool.connect should not be called');}};
 const lib={BufferJSON:{replacer:(_k,v)=>v,reviver:(_k,v)=>v},initAuthCreds:()=>({registered:false}),default(){
  const ev=new EventEmitter();return {ev,connect(){},end(){}};
 }};
 const manager=createBaileysManager({
  getPool:()=>pool,initDb:async()=>{},signingKey:'test-secret',loadBaileys:async()=>lib,
  leaseClientFactory:()=>({connect:async()=>{clientConnects++;},query:baseQuery,on(){},removeListener(){},end:async()=>{clientEnds++;}})
 });
 t.after(()=>manager.stop());
 await manager.enable(actor,'15551234567');
 assert.equal(poolConnects,0);
 assert.equal(clientConnects,1);
 await manager.disable(actor);
 assert.equal(unlocked,1);
 assert.equal(clientEnds,1);
});

test('group and user JID validators match 32-digit IDs consistently',()=>{
 const {isGroupId,parseUserJid}=require('../src/portal/baileys-session');
 const longGroup='1'+'2'.repeat(31)+'@g.us';
 const longUser='1'+'2'.repeat(31)+'@lid';
 assert.equal(isGroupId(longGroup),true);
 assert.equal(isGroupId('012345@g.us'),false);
 assert.equal(parseUserJid(longUser)?.id,longUser);
});

test('getStatus reports connecting instead of needs_pairing while initial start() is running',async t=>{
 let releaseInit;
 const initDone=new Promise(resolve=>{releaseInit=resolve;});
 const pool={query:async sql=>{
  if(sql.startsWith('SELECT enabled,account,approved'))return {rows:[{enabled:true,account:'15551234567@s.whatsapp.net',approved:[]}]};
  return {rows:[]};
 },connect:async()=>{throw Error('stop after init');}};
 const manager=createBaileysManager({getPool:()=>pool,initDb:()=>initDone,signingKey:'test-secret',loadBaileys:async()=>({BufferJSON:{replacer:(_k,v)=>v,reviver:(_k,v)=>v},initAuthCreds:()=>({}),default:()=>({ev:new EventEmitter(),connect(){},end(){}})})});
 t.after(()=>manager.stop());
 manager.start();
 const during=await manager.getStatus();
 assert.equal(during.status,'connecting');
 releaseInit();
});
