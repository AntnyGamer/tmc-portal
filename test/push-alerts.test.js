'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const path=require('node:path');
const {generateKeys,vapidKey,available,validEndpoint,validEncryptionKeys,sendPush,sendPendingPushes}=require('../src/notifications/push-alerts');

const ENDPOINT='https://fcm.googleapis.com/fcm/send/example-endpoint';
// Restore both environment values, including unset keys, after each test.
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
test('push VAPID key validation is reused until credentials change',()=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 try{
  const first=generateKeys();
  process.env.VAPID_PUBLIC_KEY=first.publicKey;
  process.env.VAPID_PRIVATE_KEY=first.privateKey;
  const initiallyValidated=vapidKey();
  assert.ok(initiallyValidated);
  assert.strictEqual(vapidKey(),initiallyValidated,'unchanged keys must not recreate the crypto key');
  assert.strictEqual(vapidKey().privateKey,initiallyValidated.privateKey);
  assert.equal(available(),true);
  assert.strictEqual(vapidKey(),initiallyValidated,'availability checks reuse the verified key');

  const second=generateKeys();
  process.env.VAPID_PRIVATE_KEY=second.privateKey;
  assert.equal(vapidKey(),null,'mismatched rotation must not reuse a stale key');
  assert.equal(available(),false);
  process.env.VAPID_PUBLIC_KEY=second.publicKey;
  const rotated=vapidKey();
  assert.ok(rotated);
  assert.notStrictEqual(rotated,initiallyValidated,'new keys are validated and parsed again');
  assert.strictEqual(vapidKey(),rotated);

  delete process.env.VAPID_PRIVATE_KEY;
  assert.equal(vapidKey(),null,'unconfigured keys must invalidate the cache');
  process.env.VAPID_PRIVATE_KEY=second.privateKey;
  assert.notStrictEqual(vapidKey(),rotated,'restoring keys after removal validates them again');
 }finally{
  restoreVapidKeys(previous);
 }
});

test('VAPID signs a valid empty push request without sending private content',async()=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY],oldFetch=global.fetch;
 const pair=generateKeys();process.env.VAPID_PUBLIC_KEY=pair.publicKey;
 process.env.VAPID_PRIVATE_KEY=pair.privateKey;
 try{
  let seen=0;
  global.fetch=async(url,options)=>{
   seen++;
   assert.equal(url,ENDPOINT);
   assert.equal(options.method,'POST');
   assert.equal(options.body,undefined);
   assert.equal(options.headers.TTL,'3600');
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
  await sendPush(ENDPOINT);
  assert.equal(seen,1);
 }finally{
  global.fetch=oldFetch;
  restoreVapidKeys(previous);
 }
});
test('push queue advances both event cursors only after accepted delivery',async()=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY],oldFetch=global.fetch;
 const pair=generateKeys();process.env.VAPID_PUBLIC_KEY=pair.publicKey;
 process.env.VAPID_PRIVATE_KEY=pair.privateKey;
 let sent=0,taskCursor='4',announcementCursor='2';
 const queries=[];
 const pool={query:async(sql,params=[])=>{
  queries.push({sql,params});
  if(sql.includes('SELECT s.id::text,s.person_id::text'))return {rows:[{
   id:'1',person_id:'7',endpoint:ENDPOINT,tasks_enabled:true,announcements_enabled:true,
   task_cursor:taskCursor,announcement_cursor:announcementCursor,portal_type:'other',is_admin:false
  }]};
  if(sql.includes('claimed_at=NOW()')&&sql.includes('RETURNING id'))return {rowCount:1,rows:[{id:'1'}]};
  if(sql.includes('END AS task_id'))return {rows:[{task_id:'5',announcement_id:'3'}]};
  if(sql.includes('task_cursor=GREATEST(')){
   taskCursor=params[1];announcementCursor=params[2];return {rowCount:1,rows:[]};
  }
  return {rowCount:1,rows:[]};
 }};
 try{
  global.fetch=async()=>{sent++;return {ok:true,status:201};};
  await sendPendingPushes(pool);
  assert.equal(sent,1,'Both pending categories should produce only one generic device alert');
  assert.equal(taskCursor,'5');
  assert.equal(announcementCursor,'3');
  const lookups=queries.filter(q=>q.sql.includes('FROM notification_recipients')||q.sql.includes('FROM portal_announcements'));
  assert.equal(lookups.length,1);
  assert.deepEqual(lookups[0].params,['7','4','2',false,'other',true,true,false,'0']);
  assert.ok(queries.some(q=>q.sql.includes('last_checked_at=NOW()')));
 }finally{
  global.fetch=oldFetch;
  restoreVapidKeys(previous);
 }
});

test('encrypted push delivers an opaque deep link using the registered browser keys',async t=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 t.after(()=>restoreVapidKeys(previous));
 const vapid=generateKeys();
 process.env.VAPID_PUBLIC_KEY=vapid.publicKey;
 process.env.VAPID_PRIVATE_KEY=vapid.privateKey;
 const receiver=crypto.createECDH('prime256v1');
 const publicKey=receiver.generateKeys();
 const auth=crypto.randomBytes(16);
 const keys={p256dh:publicKey.toString('base64url'),auth:auth.toString('base64url')};
 assert.ok(validEncryptionKeys(keys));
 assert.equal(validEncryptionKeys({...keys,p256dh:Buffer.alloc(65).toString('base64url')}),false);
 assert.equal(validEncryptionKeys({...keys,auth:'invalid'}),false);
 const destination='/#hub-notice-128';
 const mock=t.mock.method(global,'fetch',async (url,options)=>{
  assert.equal(url,ENDPOINT);
  assert.equal(options.headers['Content-Encoding'],'aes128gcm');
  const payload=options.body;
  assert.equal(payload.includes(destination),false);
  assert.equal(payload.readUInt32BE(16),4096);
  const size=payload[20],sender=payload.subarray(21,21+size),salt=payload.subarray(0,16);
  assert.equal(size,65);
  const derive=(secret,key,info,size)=>crypto.hkdfSync('sha256',secret,key,info,size);
  const shared=derive(receiver.computeSecret(sender),auth,Buffer.concat([Buffer.from('WebPush: info\0'),publicKey,sender]),32);
  const key=derive(shared,salt,'Content-Encoding: aes128gcm\0',16);
  const nonce=derive(shared,salt,'Content-Encoding: nonce\0',12);
  const decipher=crypto.createDecipheriv('aes-128-gcm',key,nonce);
  decipher.setAuthTag(payload.subarray(-16));
  const plain=Buffer.concat([decipher.update(payload.subarray(21+size,-16)),decipher.final()]);
  assert.equal(plain.at(-1),2);
  assert.deepEqual(JSON.parse(plain.subarray(0,-1)),{url:destination});
  return {ok:true,status:201};
 });
 await sendPush(ENDPOINT,destination,keys);
 assert.equal(mock.mock.callCount(),1);
});

test('push worker reads all enabled cursors in one database request and prefers a membership notice',async t=>{
 const previous=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 t.after(()=>restoreVapidKeys(previous));
 const pair=generateKeys();process.env.VAPID_PUBLIC_KEY=pair.publicKey;process.env.VAPID_PRIVATE_KEY=pair.privateKey;
 const receiver=crypto.createECDH('prime256v1'),pub=receiver.generateKeys(),auth=crypto.randomBytes(16);
 let cursor,lookups=0;
 const pool={query:async(sql,params=[])=>{
  if(sql.includes('SELECT s.id::text,s.person_id::text'))return {rows:[{
   id:'1',person_id:'7',endpoint:ENDPOINT,portal_type:'other',is_admin:false,
   tasks_enabled:true,announcements_enabled:true,hub_enabled:true,
   task_cursor:'4',announcement_cursor:'2',hub_cursor:'8',
   push_p256dh:pub.toString('base64url'),push_auth:auth.toString('base64url')
  }]};
  if(sql.includes('END AS task_id')){
   lookups++;assert.match(sql,/CASE WHEN \$8::boolean THEN/);assert.match(sql,/read_at IS NULL/);
   assert.deepEqual(params,['7','4','2',false,'other',true,true,true,'8']);
   return {rows:[{task_id:'5',announcement_id:'3',hub_id:'9'}]};
  }
  if(sql.includes('FROM hub_notices'))throw Error('Unexpected second notice lookup');
  if(sql.includes('task_cursor=GREATEST('))cursor=params;
  return {rowCount:1,rows:[]};
 }};
 const mock=t.mock.method(global,'fetch',async(_url,options)=>{
  const body=options.body,size=body[20],sender=body.subarray(21,21+size),salt=body.subarray(0,16);
  const derive=(secret,key,info,size)=>crypto.hkdfSync('sha256',secret,key,info,size);
  const shared=derive(receiver.computeSecret(sender),auth,Buffer.concat([Buffer.from('WebPush: info\0'),pub,sender]),32);
  const key=derive(shared,salt,'Content-Encoding: aes128gcm\0',16);
  const nonce=derive(shared,salt,'Content-Encoding: nonce\0',12);
  const decipher=crypto.createDecipheriv('aes-128-gcm',key,nonce);
  decipher.setAuthTag(body.subarray(-16));
  const plain=Buffer.concat([decipher.update(body.subarray(21+size,-16)),decipher.final()]);
  assert.deepEqual(JSON.parse(plain.subarray(0,-1)),{url:'/#hub-notice-9'});
  return {ok:true,status:201};
 });
 await sendPendingPushes(pool);
 assert.equal(lookups,1);assert.equal(mock.mock.callCount(),1);
 assert.deepEqual(cursor,['1','5','3','9']);
});
