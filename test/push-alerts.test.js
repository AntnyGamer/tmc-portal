'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {generateKeys,vapidKey,available,validEndpoint,validEncryptionKeys,sendPendingPushes}=require('../src/notifications/push-alerts');

const ENDPOINT='https://fcm.googleapis.com/fcm/send/example-endpoint';
const CLAIM='2026-12-02 12:00:00.123456+00';
function restoreVapidKeys(previous){
 if(previous[0]===undefined)delete process.env.VAPID_PUBLIC_KEY;
 else process.env.VAPID_PUBLIC_KEY=previous[0];
 if(previous[1]===undefined)delete process.env.VAPID_PRIVATE_KEY;
 else process.env.VAPID_PRIVATE_KEY=previous[1];
}
test('push key generator script resolves its module and produces a matching key pair',()=>{
 const script=path.join(__dirname,'..','scripts','create-push-keys.js');
 const output=execFileSync(process.execPath,[script],{encoding:'utf8',timeout:5000});
 const match=/^VAPID_PUBLIC_KEY=([A-Za-z0-9_-]+)\r?\nVAPID_PRIVATE_KEY=([A-Za-z0-9_-]+)\r?\n?$/.exec(output);
 assert.ok(match,'The script should output a public and private VAPID key');
 const pair=crypto.createECDH('prime256v1');
 pair.setPrivateKey(Buffer.from(match[2],'base64url'));
 assert.equal(pair.getPublicKey().toString('base64url'),match[1]);
});
test('push key generation preserves leading zero bytes in a P-256 private key',t=>{
 const pair=crypto.createECDH('prime256v1');
 t.mock.method(pair,'generateKeys',()=>pair.setPrivateKey(Buffer.from([1])));
 t.mock.method(crypto,'createECDH',()=>pair);
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 try{
  const keys=generateKeys();
  const bytes=Buffer.from(keys.privateKey,'base64url');
  assert.equal(bytes.toString('hex'),'00'.repeat(31)+'01');
  process.env.VAPID_PUBLIC_KEY=keys.publicKey;
  process.env.VAPID_PRIVATE_KEY=keys.privateKey;
  assert.equal(available(),true);
 }finally{restoreVapidKeys(previous);}
});
test('push VAPID keys are valid and unsupported endpoints cannot reach the server',()=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 try{
  const keys=generateKeys();
  process.env.VAPID_PUBLIC_KEY=keys.publicKey;
  process.env.VAPID_PRIVATE_KEY=keys.privateKey;
  assert.equal(available(),true);
  assert.equal(vapidKey().publicKey,keys.publicKey);
  for(const uri of [
   'https://localhost/private','http://fcm.googleapis.com/fcm/send/x',
   'https://fcm.googleapis.com.evil.example/send/x',
   'https://fcm.googleapis.com:444/send/x',
   'https://user@fcm.googleapis.com/send/x','https://example.com/send/x'
  ])assert.equal(validEndpoint(uri),false,uri);
  assert.equal(validEndpoint(ENDPOINT),true);
  process.env.VAPID_PRIVATE_KEY=generateKeys().privateKey;
  assert.equal(available(),false,'Mismatched keys must not activate push delivery');
 }finally{
  restoreVapidKeys(previous);
 }
});
test('push VAPID validation follows credential changes',()=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 try{
  const first=generateKeys();
  process.env.VAPID_PUBLIC_KEY=first.publicKey;
  process.env.VAPID_PRIVATE_KEY=first.privateKey;
  assert.equal(vapidKey().publicKey,first.publicKey);
  assert.equal(available(),true);

  const second=generateKeys();
  process.env.VAPID_PRIVATE_KEY=second.privateKey;
  assert.equal(available(),false,'mismatched rotation must not reuse a stale key');
  process.env.VAPID_PUBLIC_KEY=second.publicKey;
  assert.equal(vapidKey().publicKey,second.publicKey);
  delete process.env.VAPID_PRIVATE_KEY;
  assert.equal(available(),false,'unconfigured keys must invalidate the cache');
  process.env.VAPID_PRIVATE_KEY=second.privateKey;
  assert.equal(available(),true);
 }finally{
  restoreVapidKeys(previous);
 }
});

test('push queue signs each generic request and advances its cursor only after delivery',async()=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY],oldFetch=global.fetch;
 const pair=generateKeys();process.env.VAPID_PUBLIC_KEY=pair.publicKey;
 process.env.VAPID_PRIVATE_KEY=pair.privateKey;
 let sent=0,taskCursor='4',announcementCursor='2';
 const queries=[];
 const pool={query:async(sql,params=[])=>{
  queries.push({sql,params});
  if(sql.includes('SELECT s.id::text'))return {rows:[{id:'1'}]};
  if(sql.includes('SET claimed_at=clock_timestamp()'))return {rows:[{claimed_at:CLAIM}]};
  if(sql.includes('END AS task_id'))return {rows:[{endpoint:ENDPOINT,task_id:'5',announcement_id:'3',hub_id:null}]};
  if(sql.includes('task_cursor=GREATEST(')){
   taskCursor=params[2]??taskCursor;announcementCursor=params[3]??announcementCursor;return {rowCount:1,rows:[]};
  }
  return {rowCount:1,rows:[]};
 }};
 try{
  global.fetch=async(url,options)=>{
   sent++;
   assert.equal(url,ENDPOINT);
   assert.equal(options.method,'POST');
   assert.equal(options.body,undefined);
   assert.equal(options.headers.TTL,'86400');
   assert.equal(options.redirect,'error');
   const authorization=options.headers.Authorization;
   const [,jwt,key]=/^vapid t=([^,]+), k=([^,]+)$/.exec(authorization)||[];
   assert.equal(key,pair.publicKey);
   const [header,payload,sig]=jwt.split('.');
   assert.deepEqual(JSON.parse(Buffer.from(header,'base64url')),{typ:'JWT',alg:'ES256'});
   const body=JSON.parse(Buffer.from(payload,'base64url'));
   assert.equal(body.aud,'https://fcm.googleapis.com');
   assert.match(body.sub,/^mailto:/);
   assert.ok(body.exp>Math.floor(Date.now()/1000));
   const publicKey=crypto.createPublicKey(vapidKey().privateKey);
   assert.equal(crypto.verify('sha256',Buffer.from(header+'.'+payload),
    {key:publicKey,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')),true);
   return {ok:true,status:201};
  };
  await sendPendingPushes(pool);
  assert.equal(sent,2,'Both pending categories should produce separate generic device alerts');
  assert.equal(taskCursor,'5');
  assert.equal(announcementCursor,'3');
  const lookups=queries.filter(q=>q.sql.includes('FROM notification_recipients')||q.sql.includes('FROM portal_announcements'));
  assert.equal(lookups.length,2);
  assert.deepEqual(lookups[0].params,[]);
  assert.deepEqual(lookups[1].params,['1',CLAIM]);
  assert.ok(queries.some(q=>q.sql.includes('last_checked_at=NOW()')));
 }finally{
  global.fetch=oldFetch;
  restoreVapidKeys(previous);
 }
});

test('encrypted pushes keep each notice private and advance the matching cursor',async t=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 t.after(()=>restoreVapidKeys(previous));
 const pair=generateKeys();process.env.VAPID_PUBLIC_KEY=pair.publicKey;process.env.VAPID_PRIVATE_KEY=pair.privateKey;
 const receiver=crypto.createECDH('prime256v1'),pub=receiver.generateKeys(),auth=crypto.randomBytes(16);
 const keys={p256dh:pub.toString('base64url'),auth:auth.toString('base64url')};
 assert.ok(validEncryptionKeys(keys));
 assert.equal(validEncryptionKeys({...keys,p256dh:Buffer.alloc(65).toString('base64url')}),false);
 assert.equal(validEncryptionKeys({...keys,auth:'invalid'}),false);
 assert.equal(validEncryptionKeys({...keys,auth:[keys.auth]}),false);
 assert.equal(validEncryptionKeys({...keys,p256dh:[keys.p256dh]}),false);
 const destinations=['/#hub-notice-9','/#notice-5','/#announcement-3'];
 const cursors=[];
 let sendIndex=0;
 const pool={query:async(sql,params=[])=>{
  if(sql.includes('SELECT s.id::text'))return {rows:[{id:'1'}]};
  if(sql.includes('SET claimed_at=clock_timestamp()'))return {rows:[{claimed_at:CLAIM}]};
  if(sql.includes('END AS task_id')){
   assert.match(sql,/read_at IS NULL/i);
   assert.deepEqual(params,['1',CLAIM]);
   return {rows:[{endpoint:ENDPOINT,task_id:'5',announcement_id:'3',hub_id:'9',
    push_p256dh:keys.p256dh,push_auth:keys.auth}]};
  }
  if(sql.includes('FROM hub_notices'))throw Error('Unexpected second notice lookup');
  if(sql.includes('task_cursor=GREATEST('))cursors.push(params);
  return {rowCount:1,rows:[]};
 }};
 const mock=t.mock.method(global,'fetch',async (url,options)=>{
  assert.equal(url,ENDPOINT);
  assert.equal(options.headers['Content-Encoding'],'aes128gcm');
  const payload=options.body,destination=destinations[sendIndex++];
  assert.equal(payload.includes(destination),false);
  assert.equal(payload.readUInt32BE(16),4096);
  const size=payload[20],sender=payload.subarray(21,21+size),salt=payload.subarray(0,16);
  assert.equal(size,65);
  const derive=(secret,key,info,size)=>crypto.hkdfSync('sha256',secret,key,info,size);
  const shared=derive(receiver.computeSecret(sender),auth,Buffer.concat([Buffer.from('WebPush: info\0'),pub,sender]),32);
  const key=derive(shared,salt,'Content-Encoding: aes128gcm\0',16);
  const nonce=derive(shared,salt,'Content-Encoding: nonce\0',12);
  const decipher=crypto.createDecipheriv('aes-128-gcm',key,nonce);
  decipher.setAuthTag(payload.subarray(-16));
  const plain=Buffer.concat([decipher.update(payload.subarray(21+size,-16)),decipher.final()]);
  assert.equal(plain.at(-1),2);
  assert.deepEqual(JSON.parse(plain.subarray(0,-1)),{url:destination});
  return {ok:true,status:201};
 });
 await sendPendingPushes(pool);
 assert.equal(mock.mock.callCount(),3);
 assert.deepEqual(cursors,[['1',CLAIM,null,null,'9'],['1',CLAIM,'5',null,null],['1',CLAIM,null,'3',null]]);
});

test('changing a push subscription during a sweep cancels stale delivery and cleanup',async t=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 t.after(()=>restoreVapidKeys(previous));
 const keys=generateKeys();
 process.env.VAPID_PUBLIC_KEY=keys.publicKey;
 process.env.VAPID_PRIVATE_KEY=keys.privateKey;
 const db=await PGlite.create();
 t.after(()=>db.close());
 await db.exec(`
  CREATE TABLE people (id bigint PRIMARY KEY, is_active boolean, password_hash text, portal_type text, is_admin boolean);
  CREATE TABLE web_push_subscriptions (id bigint PRIMARY KEY, person_id bigint, endpoint text,
   tasks_enabled boolean DEFAULT false, announcements_enabled boolean DEFAULT false, hub_enabled boolean DEFAULT false,
   task_cursor bigint DEFAULT 0, announcement_cursor bigint DEFAULT 0, hub_cursor bigint DEFAULT 0,
   push_p256dh text, push_auth text, retry_after timestamptz, claimed_at timestamptz, last_checked_at timestamptz, failure_count int DEFAULT 0);
  CREATE TABLE notification_recipients (person_id bigint, notification_id bigint);
  CREATE TABLE task_notifications (id bigint, task_id bigint, kind text);
  CREATE TABLE tasks (id bigint, person_id bigint);
  CREATE TABLE portal_announcements (id bigint, archived boolean, audience text);
  CREATE TABLE hub_notices (id bigint, person_id bigint, read_at timestamptz, kind text DEFAULT 'resource');
  INSERT INTO people VALUES (7,true,'fixture','other',false),(8,true,'fixture','leadership',false);
  INSERT INTO portal_announcements VALUES (1,false,'other');
 `);
 const seed=async()=>db.query(`INSERT INTO web_push_subscriptions (id,person_id,endpoint,announcements_enabled)
  VALUES(1,7,$1,true) ON CONFLICT(id) DO UPDATE SET person_id=7,announcements_enabled=true,claimed_at=NULL,announcement_cursor=0`,[ENDPOINT]);
 const changed=async()=>db.exec(`UPDATE web_push_subscriptions SET person_id=8,claimed_at=NULL,announcement_cursor=25`);
 await seed();
 const sends=t.mock.method(global,'fetch',async()=>({ok:true,status:201}));
 await sendPendingPushes({query:async(sql,params)=>{
  const result=await db.query(sql,params);
  if(sql.includes('SET claimed_at=clock_timestamp()'))await changed();
  return result;
 }});
 assert.equal(sends.mock.callCount(),0);
 await seed();
 sends.mock.mockImplementation(async()=>{
  await changed();
  return {ok:false,status:410};
 });
 await sendPendingPushes(db);
 assert.equal(sends.mock.callCount(),1);
 const {rows:[device]}=await db.query('SELECT person_id,announcement_cursor,claimed_at FROM web_push_subscriptions');
 assert.equal(Number(device.person_id),8);
 assert.equal(Number(device.announcement_cursor),25);
 assert.equal(device.claimed_at,null);
});

test('push sweeps isolate device failures, bound parallel sends and honor provider retry timing',async t=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 t.after(()=>restoreVapidKeys(previous));
 const keys=generateKeys();
 process.env.VAPID_PUBLIC_KEY=keys.publicKey;process.env.VAPID_PRIVATE_KEY=keys.privateKey;
 const rows=Array.from({length:9},(_,index)=>({id:String(index+1)}));
 const advanced=[],retried=[],deleted=[],released=[];
 let active=0,peak=0;
 const pool={query:async(sql,params=[])=>{
  const id=params[0];
  if(sql.includes('SELECT s.id::text'))return {rows};
  if(sql.includes('SET claimed_at=clock_timestamp()')){
   if(id==='1')throw Error('claim failed');
   return {rows:[{claimed_at:CLAIM}]};
  }
  if(sql.includes('END AS task_id'))return {rows:[{endpoint:ENDPOINT+'-'+id,task_id:'5'}]};
  if(sql.includes('task_cursor=GREATEST('))advanced.push(id);
  if(sql.includes('failure_count=failure_count+1'))retried.push(params);
  if(sql.includes('DELETE FROM web_push_subscriptions'))deleted.push(id);
  if(sql.includes('last_checked_at=NOW()'))released.push(id);
  return {rows:[],rowCount:1};
 }};
 t.mock.method(console,'error',()=>{});
 t.mock.method(global,'fetch',async url=>{
  active++;peak=Math.max(peak,active);
  await new Promise(resolve=>setTimeout(resolve,10));
  active--;
  const id=url.split('-').at(-1);
  if(id==='2')return new Response(null,{status:429,headers:{'Retry-After':'120'}});
  if(id==='3')return new Response(null,{status:410});
  return new Response(null,{status:201});
 });
 await sendPendingPushes(pool);
 assert.ok(peak>1&&peak<=4,'delivery should be concurrent but bounded');
 assert.deepEqual(advanced.sort(),['4','5','6','7','8','9']);
 assert.deepEqual(retried,[['2',CLAIM,120]]);
 assert.deepEqual(deleted,['3']);
 assert.deepEqual(released.sort(),['2','3','4','5','6','7','8','9']);
});

test('successful category advances independently when another category fails',async t=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 t.after(()=>restoreVapidKeys(previous));
 const keys=generateKeys();
 process.env.VAPID_PUBLIC_KEY=keys.publicKey;process.env.VAPID_PRIVATE_KEY=keys.privateKey;
 const advances=[],retries=[];
 let attempt=0;
 const pool={query:async(sql,params=[])=>{
  if(sql.includes('SELECT s.id::text'))return {rows:[{id:'1'}]};
  if(sql.includes('SET claimed_at=clock_timestamp()'))return {rows:[{claimed_at:CLAIM}]};
  if(sql.includes('END AS task_id'))return {rows:[{endpoint:ENDPOINT,task_id:'5',announcement_id:'3',hub_id:'9'}]};
  if(sql.includes('task_cursor=GREATEST('))advances.push(params.slice(2));
  if(sql.includes('failure_count=failure_count+1'))retries.push(params);
  return {rows:[],rowCount:1};
 }};
 t.mock.method(console,'error',()=>{});
 const fetchMock=t.mock.method(global,'fetch',async()=>{
  if(++attempt===2)return new Response(null,{status:503});
  return new Response(null,{status:201});
 });
 await sendPendingPushes(pool);
 assert.equal(fetchMock.mock.callCount(),2);
 assert.deepEqual(advances,[[null,null,'9']]);
 assert.deepEqual(retries,[['1',CLAIM,0]]);
});
test('service worker groups related alerts and preserves separate notification categories',async()=>{
 const vm=require('node:vm'),fs=require('node:fs');
 const handlers={},shown=[];
 const self={addEventListener:(name,callback)=>handlers[name]=callback,registration:{showNotification:async(title,options)=>shown.push(options)}};
 vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/sw.js'),'utf8'),{self});
 for(const url of ['/#notice-1','/#notice-2','/#announcement-1','/#hub-notice-1','/']){
  let pending;
  handlers.push({data:{json:()=>({url})},waitUntil:promise=>{pending=promise;}});
  await pending;
 }
 assert.equal(shown[0].tag,shown[1].tag);
 assert.equal(new Set(shown.slice(0,4).map(options=>options.tag)).size,3);
 assert.equal(shown[4].tag,undefined);
 assert.equal(shown[4].renotify,undefined);
 assert.ok(shown.every(options=>options.body==='You have a new portal update.'));
});
