'use strict';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='synthetic-whatsapp-testing-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';

const assert=require('node:assert/strict');
const {test}=require('node:test');
const {createHmac}=require('node:crypto');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {createPool,withServer}=require('./helpers/server-harness');
const {integrationSchema,commandSettingsSchema,sharedCommand,dateTextForZone,plain}=require('../src/portal/bot-commands');
const {schema:whatsappSchema,registerWhatsApp,configuration,inboundMessages,signed,processMessage}=require('../src/portal/whatsapp');
const {schema:baileysSchema,createBaileysCommandHandler}=require('../src/portal/baileys-commands');
const {parseWhatsAppCommand,runWhatsAppCommand}=require('../src/portal/whatsapp-commands');

const env={
 WHATSAPP_ENABLED:'true',
 WHATSAPP_GRAPH_VERSION:'v25.0',
 WHATSAPP_WABA_ID:'11111111',
 WHATSAPP_PHONE_NUMBER_ID:'22222222',
 WHATSAPP_TEST_NUMBER:'+15550001111',
 WHATSAPP_TEST_RECIPIENTS:'15551234567',
 WHATSAPP_TEST_SENDER_IDS:'BSUID_TEST_1',
 WHATSAPP_BILLING_TIME_ZONE:'America/New_York',
 WHATSAPP_ACCESS_TOKEN:'synthetic-wa-token',
 WHATSAPP_APP_SECRET:'synthetic-wa-app-secret-12345',
 WHATSAPP_VERIFY_TOKEN:'v'.repeat(32)
};
const signBody=(body,secret)=>'sha256='+createHmac('sha256',secret).update(body).digest('hex');

async function setupDb(t){
 const db=await PGlite.create();
 t.after(()=>db.close());
 await db.exec(`
  CREATE TABLE people(
   id BIGSERIAL PRIMARY KEY,name TEXT NOT NULL,roles TEXT[] NOT NULL DEFAULT '{}',
   portal_type TEXT NOT NULL DEFAULT 'other',other_label TEXT,is_admin BOOLEAN NOT NULL DEFAULT FALSE,
   is_active BOOLEAN NOT NULL DEFAULT TRUE,password_hash TEXT,credential_version INTEGER NOT NULL DEFAULT 1,extra_permissions TEXT[],
   ui_preferences JSONB NOT NULL DEFAULT '{}'::jsonb
  );
  CREATE TABLE portal_sessions(id TEXT PRIMARY KEY,person_id BIGINT REFERENCES people(id) ON DELETE CASCADE,expires_at TIMESTAMPTZ NOT NULL);
  CREATE TABLE tasks(id BIGSERIAL PRIMARY KEY,person_id BIGINT NOT NULL,title TEXT NOT NULL,status TEXT NOT NULL,due_at TIMESTAMPTZ,due_date DATE,blocked_at TIMESTAMPTZ,goal_count INTEGER,progress_count INTEGER NOT NULL DEFAULT 0,deleted_at TIMESTAMPTZ);
  CREATE TABLE hub_activities(id BIGSERIAL PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,audience TEXT NOT NULL,mode TEXT NOT NULL DEFAULT 'remote',location TEXT NOT NULL DEFAULT '',starts_at TIMESTAMPTZ,schedule_revision INTEGER NOT NULL DEFAULT 1,deadline TIMESTAMPTZ,published BOOLEAN NOT NULL DEFAULT TRUE,review_status TEXT NOT NULL DEFAULT 'approved',archived_at TIMESTAMPTZ);
  CREATE TABLE hub_participation(item_id BIGINT NOT NULL,person_id BIGINT NOT NULL,response TEXT NOT NULL,PRIMARY KEY(item_id,person_id));
  CREATE TABLE hub_polls(id BIGSERIAL PRIMARY KEY,question TEXT NOT NULL,options TEXT[] NOT NULL,audience TEXT NOT NULL,closes_at TIMESTAMPTZ,closed_at TIMESTAMPTZ);
  CREATE TABLE hub_poll_votes(poll_id BIGINT NOT NULL,person_id BIGINT NOT NULL,option_index INTEGER NOT NULL,PRIMARY KEY(poll_id,person_id));
  ${integrationSchema}
  ${commandSettingsSchema}
  ${whatsappSchema}
  ${baileysSchema}
 `);
 return createPool(db);
}

function makePayload(id,text,from='15551234567',timestamp=Math.floor(Date.now()/1000)){
 return JSON.stringify({
  object:'whatsapp_business_account',
  entry:[{id:env.WHATSAPP_WABA_ID,changes:[{field:'messages',value:{messaging_product:'whatsapp',metadata:{phone_number_id:env.WHATSAPP_PHONE_NUMBER_ID},messages:[{id,from,timestamp:String(timestamp),type:'text',text:{body:text}}]}}]}]
 });
}

test('WhatsApp verifies signatures, allowlist, and service window',()=>{
 const config=configuration(env);
 assert.ok(config);
 const body=Buffer.from(makePayload('wamid.1','!help'));
 assert.equal(signed(body,signBody(body,config.secret),config.secret),true);
 assert.equal(signed(body,signBody(body,'wrong-secret-value-12345'),config.secret),false);

 const now=Date.now();
 assert.equal(inboundMessages(JSON.parse(body),config,now).length,1);
 assert.equal(inboundMessages(JSON.parse(makePayload('wamid.2','!help','15559999999')),config,now).length,0);
 assert.equal(inboundMessages(JSON.parse(makePayload('wamid.3','!help','15551234567',Math.floor(now/1000)-90000)),config,now).length,0);
});

test('Both WhatsApp connections use the same private linking syntax and command settings',async()=>{
 const code='AABBCCDDEEFF0011';
 const parsed=parseWhatsAppCommand(' !LINK '+code+' ');
 assert.deepEqual(parsed,{name:'link',arg:code.toLowerCase()});
 assert.equal(parseWhatsAppCommand('!link '+code,true),null);
 for(const body of ['!link xyz','!help '+code,'!stop now','hello','!help'+' '.repeat(300)])assert.equal(parseWhatsAppCommand(body),null);
 const db={query:async sql=>{
  assert.match(sql,/SELECT disabled FROM bot_command_settings/);
  return {rows:[{disabled:['tasks']}]};
 }};
 const links={linkChallenge:async(pool,scope,digest,key)=>{
  assert.equal(pool,db);
  assert.deepEqual([scope,digest,key],['account','hashed-'+code.toLowerCase(),'sender']);
  return true;
 }};
 const run=msg=>runWhatsAppCommand(db,msg,{scope:'account',links,senderKey:'sender',hashChallenge:value=>'hashed-'+value,replyAllowed:true});
 const response=await run(parsed);
 assert.match(response.text,/confirm your connection/);
 assert.doesNotMatch(response.text,/aabbccdd/i);
 assert.match((await run({name:'tasks'})).text,/disabled/);
 const help=await run({name:'help'});
 assert.doesNotMatch(help.text,/!tasks|!trivia|!leaderboard/);
 assert.match(help.text,/!stop/);
});

test('WhatsApp webhook rate limits bursts and drains in-flight replies on shutdown',async t=>{
 const pool=await setupDb(t),config=configuration(env);
 let sent=0,release;
 const hold=new Promise(resolve=>{release=resolve;});
 const app=express();
 const service=registerWhatsApp(app,{
  getPool:()=>pool,
  session:(req,_res,next)=>{req.user={personId:'1',version:1,sid:'s1',level:'admin'};next();},
  requireMember:(_req,_res,next)=>next(),
  requireAdmin:(_req,_res,next)=>next(),
  initDb:async()=>{},
  config,
  fetcher:async()=>{sent++;if(sent===1)await hold;return {ok:true,json:async()=>({})};}
 });
 const base=await withServer(t,app);

 const verify=await fetch(base+'/whatsapp/webhook?hub.mode=subscribe&hub.verify_token='+env.WHATSAPP_VERIFY_TOKEN+'&hub.challenge=abc123');
 assert.equal(verify.status,200);
 assert.equal(await verify.text(),'abc123');

 // 6 messages from same sender: rate limiter caps at 4/min.
 for(let i=1;i<=6;i++){
  const raw=makePayload('wamid.burst'+i,'!verse');
  const res=await fetch(base+'/whatsapp/webhook',{method:'POST',headers:{'Content-Type':'application/json','x-hub-signature-256':signBody(raw,config.secret)},body:raw});
  assert.equal(res.status,200);
 }
 await new Promise(resolve=>setTimeout(resolve,40));
 release();
 await service.drain();
 assert.equal(sent,4);
 const {rows:[budget]}=await pool.query('SELECT attempted FROM whatsapp_reply_budget');
 assert.equal(budget.attempted,4);
});

test('Cloud WhatsApp honors a private !stop even when the sender has exhausted replies',async t=>{
 const pool=await setupDb(t),config=configuration(env);
 const msg=inboundMessages(JSON.parse(makePayload('wamid.stop','!stop')),config,Date.now())[0];
 const {rows:[person]}=await pool.query("INSERT INTO people(name,password_hash) VALUES('Casey','test') RETURNING id");
 await pool.query('INSERT INTO whatsapp_links(person_id,phone_number_id,sender_key,credential_version) VALUES($1,$2,$3,1)',[person.id,config.phoneId,msg.senderKey]);
 await pool.query('INSERT INTO whatsapp_inbound(phone_number_id,message_id) VALUES($1,$2)',[config.phoneId,msg.id]);
 await processMessage(pool,config,msg,()=>assert.fail('no reply allowed'),Date.now,()=>false);
 assert.equal((await pool.query('SELECT * FROM whatsapp_links')).rows.length,0);
 assert.equal((await pool.query('SELECT * FROM whatsapp_reply_budget')).rows.length,0);
});

test('Linked WhatsApp honors private unlink after four replies, never in a group',async t=>{
 const pool=await setupDb(t),account='15550001111@s.whatsapp.net',sender='123456789@lid',signingKey='synthetic';
 const hash=(...parts)=>createHmac('sha256',signingKey).update(JSON.stringify(parts)).digest('hex');
 const {rows:[person]}=await pool.query("INSERT INTO people(name,password_hash,extra_permissions) VALUES('Casey','test',ARRAY['activities']) RETURNING id");
 await pool.query('INSERT INTO baileys_links(person_id,account_key,sender_key,credential_version) VALUES($1,$2,$3,1)',[person.id,hash('account',account),hash('sender',account,sender)]);
 await pool.query("INSERT INTO hub_activities(kind,title,audience,starts_at,published) VALUES('event','Board meeting','leadership',NOW()+INTERVAL '1 day',false)");
 const manager={isCurrent:()=>true,accountId:()=>account,connectedAt:()=>Date.now()-5000,isApprovedGroup:async()=>true};
 const sent=[],sock={sendMessage:async(chat,{text})=>sent.push(text)};
 const handle=createBaileysCommandHandler({getPool:()=>pool,signingKey,manager});
 let seq=0;
 const send=(text,group=false)=>handle(sock,{type:'notify',messages:[{
  key:{id:'message'+(++seq),fromMe:false,remoteJid:group?'123456@g.us':sender,participant:sender},
  messageTimestamp:Math.floor(Date.now()/1000),message:{conversation:text}
 }]});
 await send('!events');
 await send('!events',true);
 await send('!help',true);
 await send('!portal');
 await send('!stop',true);
 assert.equal((await pool.query('SELECT * FROM baileys_links')).rows.length,1);
 await send('!UNLINK');
 assert.equal((await pool.query('SELECT * FROM baileys_links')).rows.length,0);
 assert.equal(sent.length,4);
 assert.match(sent[0],/Board meeting/);
 assert.doesNotMatch(sent[1],/Board meeting/);
 assert.match(sent[2],/everyone in this group/i);
});

test('WhatsApp releases reserved budget when paused before sending',async t=>{
 const pool=await setupDb(t),config=configuration(env);
 await pool.query("INSERT INTO whatsapp_inbound(phone_number_id,message_id) VALUES($1,'wamid.pause1')",[config.phoneId]);
 let checks=0,fetchCalls=0;
 const db={
  async query(sql,params){
   if(String(sql).includes('SELECT enabled FROM bot_integration_settings')){
    checks++;
    return {rows:[{enabled:checks<3}]};
   }
   return pool.query(sql,params);
  },
  async connect(){return {query:(s,p)=>this.query(s,p),release(){}};}
 };
 const message=inboundMessages(JSON.parse(makePayload('wamid.pause1','!verse')),config,Date.now())[0];
 await processMessage(db,config,message,async()=>{fetchCalls++;return {ok:true};},Date.now);
 assert.equal(fetchCalls,0);
 const {rows:[budget]}=await pool.query('SELECT attempted FROM whatsapp_reply_budget');
 assert.equal(budget.attempted,0);
});

test('sharedCommand preserves brackets for WhatsApp, respects member timezone, and tags blocked tasks',async t=>{
 const pool=await setupDb(t);
 const {rows:[person]}=await pool.query("INSERT INTO people(name,portal_type,password_hash,ui_preferences) VALUES('Casey','leadership','hash','{\"timeZone\":\"America/Los_Angeles\"}'::jsonb) RETURNING id,name,roles,portal_type,other_label,is_admin,ui_preferences->>'timeZone' AS time_zone");
 const due=new Date('2026-12-28T20:00:00Z');
 await pool.query("INSERT INTO tasks(person_id,title,status,due_at,blocked_at) VALUES($1,'Board Review (Q1)','current',$2,NOW())",[person.id,due]);

 assert.equal(plain('Board Review (Q1)',180),'Board Review Q1');
 assert.equal(plain('Board Review (Q1) *bold* @all',180,{keepBrackets:true}),'Board Review (Q1) bold all');

 const res=await sharedCommand(pool,{name:'tasks',person,commandPrefix:'!',dateText:dateTextForZone(person.time_zone),keepBrackets:true});
 assert.match(res.message,/\[Blocked\] Board Review \(Q1\)/);
 assert.match(res.message,/PST/);

 const future=new Date(Date.now()+48*3600_000);
 await pool.query("INSERT INTO hub_activities(kind,title,audience,mode,starts_at) VALUES('event','Public Event','all','remote',$1),('event','Leader Event','leadership','remote',$1)",[future]);
 await pool.query("INSERT INTO hub_activities(kind,title,audience,mode) VALUES('opportunity','Public Help','all','remote'),('opportunity','Leader Help','leadership','remote')");
 const {rows:[publicPoll]}=await pool.query("INSERT INTO hub_polls(question,options,audience) VALUES('Public Poll',ARRAY['A','B'],'all'),('Leader Poll',ARRAY['A','B'],'leadership') RETURNING id");
 await pool.query('INSERT INTO hub_poll_votes(poll_id,person_id,option_index) VALUES($1,$2,0)',[publicPoll.id,person.id]);
 assert.equal(await sharedCommand(pool,{name:'announcements',person,commandPrefix:'!'}),null);
 const dmEvents=await sharedCommand(pool,{name:'events',person,commandPrefix:'!',publicOnly:false});
 assert.match(dmEvents.message,/Leader Event/);
 const groupEvents=await sharedCommand(pool,{name:'events',person,commandPrefix:'!',publicOnly:true});
 assert.match(groupEvents.message,/Public Event/);
 assert.doesNotMatch(groupEvents.message,/Leader Event/);
 const groupVol=await sharedCommand(pool,{name:'volunteer',person,commandPrefix:'!',publicOnly:true});
 assert.match(groupVol.message,/Public Help/);
 assert.doesNotMatch(groupVol.message,/Leader Help/);
 const groupPolls=await sharedCommand(pool,{name:'polls',person,commandPrefix:'!',keepBrackets:true,publicOnly:true});
 assert.match(groupPolls.message,/\[Voted\] Public Poll/);
 assert.doesNotMatch(groupPolls.message,/Leader Poll/);
 const privatePolls=await sharedCommand(pool,{name:'polls',person,commandPrefix:'!',keepBrackets:true});
 assert.match(privatePolls.message,/\[Voted\] Public Poll/);
});
