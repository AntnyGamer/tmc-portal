'use strict';
// Real application routes and PostgreSQL queries, with isolated fake Google I/O.
// No production credentials, database or media are used by these tests.
process.env.NODE_ENV='test';
process.env.SESSION_KEY='video-authorization-test-session-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
process.env.VIDEO_WORKER_ORIGIN='https://video.example';
process.env.VIDEO_WORKER_SHARED_SECRET='synthetic-worker-secret-'.repeat(3);
process.env.GOOGLE_DRIVE_CREDENTIALS_JSON=JSON.stringify({type:'authorized_user',client_id:'synthetic-client',client_secret:'synthetic-client-secret',refresh_token:'synthetic-refresh-token'});
delete process.env.GOOGLE_SHEETS_CREDENTIALS_JSON;
delete process.env.GOOGLE_DRIVE_FOLDER_ID;
delete process.env.GOOGLE_DRIVE_ADMIN_FOLDER_ID;
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const pg=require('pg');
const {UserRefreshClient}=require('google-auth-library');
const {signTicket,TICKET_LIFETIME,previewAssetName,PREVIEW_ASSET_PREFIX}=require('../video-tickets');
let database;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){
  await database.exec(sql);return {rows:[],rowCount:0};
 }
 const result=await database.query(sql,params);
 return {...result,rowCount:result.affectedRows||result.rows.length};
};
const {app,sign}=require('../server');
const shared='1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39',adminFolder='1hnKUVn4jG0bbIiTbDIwS0KpD2_d7RysV';
const sharedId='shared_video_12345',adminId='admin_video_12345',outsideId='outside_video_12345',documentId='document_file_12345';
const userAgent='Review browser',accessToken='synthetic-private-access-token';

test('video endpoints enforce live sessions, Drive ancestry, scoped tickets and credential secrecy',async t=>{
 database=await PGlite.create();
 const server=app.listen(0),base='http://127.0.0.1:'+server.address().port;
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await database.close();});
 const files=new Map([
  [sharedId,{id:sharedId,name:'Shared.mp4',mimeType:'video/mp4',size:String(1024**3),parents:[shared]}],
  [adminId,{id:adminId,name:'Admin.mp4',mimeType:'video/mp4',size:String(1024**3),parents:[adminFolder]}],
  [outsideId,{id:outsideId,name:'Private elsewhere.mp4',mimeType:'video/mp4',size:'100',parents:['unrelated_root_12345']}],
  [documentId,{id:documentId,name:'Guide.pdf',mimeType:'application/pdf',size:'100',parents:[shared]}],
  [shared,{id:shared,mimeType:'application/vnd.google-apps.folder',parents:['unrelated_root_12345']}],
  [adminFolder,{id:adminFolder,mimeType:'application/vnd.google-apps.folder',parents:['unrelated_root_12345']}],
  ['unrelated_root_12345',{id:'unrelated_root_12345',mimeType:'application/vnd.google-apps.folder',parents:[]}]
 ]);
 let metadataReads=0,tokenReads=0,providerFailure=false;
 let preparedCopy;
 t.mock.method(UserRefreshClient.prototype,'request',async opts=>{
  if(opts.url.endsWith('/userinfo'))return {data:{email:'themoralcoalition@gmail.com',email_verified:true}};
  if(providerFailure)throw Error('Provider leaked '+accessToken+' synthetic-refresh-token');
  if(opts.params?.q){
   if(opts.params.q.includes('name ='))return {data:{files:preparedCopy?[preparedCopy]:[]}};
   assert.equal(opts.params.q,`'${shared}' in parents and trashed = false and not name contains '${PREVIEW_ASSET_PREFIX}'`);
   const listed=[files.get(sharedId),preparedCopy].filter(Boolean);
   return {data:{files:listed,...(opts.params.pageToken?{}:{nextPageToken:'next-page'})}};
  }
  assert.equal(opts.params?.alt,undefined,'Render never fetches video bytes');
  const id=opts.url.split('/').at(-1);metadataReads++;
  assert.ok(files.has(id),'Unexpected metadata ID '+id);
  return {data:{...files.get(id)}};
 });
 t.mock.method(UserRefreshClient.prototype,'getAccessToken',async()=>{tokenReads++;return {token:accessToken};});
 async function request(path,{cookie,body,secret,method=body===undefined?'GET':'POST'}={}){
  const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json','User-Agent':userAgent,
   ...(cookie?{Cookie:cookie}:{}),...(secret?{'X-TMC-Worker-Secret':secret}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,body:await response.json(),headers:response.headers};
 }
 // Trigger normal application initialization before inserting fixtures.
 const fakeCookie='tmc_session='+sign({level:'member',sid:'f'.repeat(64),personId:'1',version:1,gateType:'leadership',exp:Date.now()+3600000});
 await request('/api/session',{cookie:fakeCookie});
 await database.query("INSERT INTO people(name,rank,roles,password_hash,is_admin) VALUES('Video member','Secretary','{}','synthetic-hash',FALSE),('Video admin','President','{}','synthetic-hash',TRUE)");
 const users={member:{sid:'a'.repeat(64),personId:'1',version:1,gateType:'leadership'},admin:{sid:'b'.repeat(64),personId:'2',version:1,gateType:'leadership'}};
 for(const u of Object.values(users))await database.query('INSERT INTO portal_sessions(id,person_id,expires_at) VALUES($1,$2,$3)',[u.sid,u.personId,new Date(Date.now()+3600000)]);
 const cookie=role=>'tmc_session='+sign({...users[role],level:role,exp:Date.now()+3600000});
 const issue=(role='member',scope='member',id=sharedId)=>request('/api/resources/'+id+'/video-ticket?scope='+scope,{cookie:cookie(role)});
 const broker=(ticket,id=sharedId,mode='watch',extra={})=>request('/api/internal/video-authorize',{
  body:{ticket,id,mode,userAgent,...extra},secret:process.env.VIDEO_WORKER_SHARED_SECRET
 });
 const ticketFrom=(result,mode='watch')=>new URL(result.body[mode+'Url']).searchParams.get('ticket');
 const noSecrets=result=>{
  const text=JSON.stringify(result.body);
  for(const value of [accessToken,'synthetic-refresh-token','synthetic-client-secret',process.env.VIDEO_WORKER_SHARED_SECRET])assert.ok(!text.includes(value));
 };

 await t.test('resource pagination preserves authentication and scope checks on each page',async()=>{
  const first=await request('/api/resources?scope=member',{cookie:cookie('member')});
  assert.equal(first.status,200);assert.equal(first.body.nextPageToken,'next-page');
  const last=await request('/api/resources?scope=member&pageToken=next-page',{cookie:cookie('member')});
  assert.equal(last.status,200);assert.equal(last.body.nextPageToken,null);
  assert.equal((await request('/api/resources?scope=member&pageToken=next-page')).status,401);
  assert.equal((await request('/api/resources?scope=admin&pageToken=next-page',{cookie:cookie('member')})).status,403);
  assert.equal((await request('/api/resources?scope=member&pageToken=x&pageToken=y',{cookie:cookie('member')})).status,400);
 });

 await t.test('unauthenticated callers, retired entry cookies and non-admins cannot mint unauthorized links',async()=>{
  assert.equal((await request('/api/resources/'+sharedId+'/video-ticket')).status,401);
  const gateSid='c'.repeat(64);
  await database.query('INSERT INTO portal_sessions(id,expires_at) VALUES($1,$2)',[gateSid,new Date(Date.now()+3600000)]);
  const gate='tmc_session='+sign({sid:gateSid,gateType:'leadership',level:'gate',exp:Date.now()+3600000});
  assert.equal((await request('/api/resources/'+sharedId+'/video-ticket',{cookie:gate})).status,401);
  assert.equal((await issue('member','admin',adminId)).status,403);
  assert.equal((await issue('member','member',adminId)).status,404);
  assert.equal((await issue('admin','admin',sharedId)).status,404);
  assert.equal((await issue('member','member',outsideId)).status,404);
  assert.equal((await issue('member','member',documentId)).status,415);
  assert.equal(tokenReads,0);
 });

 const made=await issue(),ticket=ticketFrom(made);
 assert.equal(made.status,200);noSecrets(made);
 assert.equal(made.headers.get('cache-control'),'no-store');
 assert.ok(made.headers.get('content-security-policy').includes("media-src 'self' https://video.example"));
 await t.test('only the authenticated broker receives Google tokens; modes, IDs and agents are bound',async()=>{
  const grant=await broker(ticket);
  assert.equal(grant.status,200);assert.equal(grant.body.accessToken,accessToken);
  assert.equal(grant.headers.get('cache-control'),'no-store');
  assert.equal((await broker(ticketFrom(made,'download'),sharedId,'download')).status,200);
  for(const result of [
   await request('/api/internal/video-authorize',{body:{ticket,id:sharedId,mode:'watch',userAgent}}),
   await request('/api/internal/video-authorize',{body:{ticket,id:sharedId,mode:'watch',userAgent},secret:'wrong-secret'}),
   await broker(ticket,adminId),await broker(ticket,sharedId,'download'),
   await broker(ticket,sharedId,'watch',{userAgent:'Other browser'}),
   await broker(ticket,sharedId,'watch',{userAgent:{unexpected:true}}),
   await broker(ticket.slice(0,-1)+'!')
  ]){assert.equal(result.status,403);noSecrets(result);}
  const expired=signTicket({file:files.get(sharedId),scope:'member',mode:'watch',user:users.member,userAgent,
   secret:process.env.SESSION_KEY,now:Date.now()-TICKET_LIFETIME-1}).ticket;
  assert.equal((await broker(expired)).status,403);
 });

 await t.test('copied URLs are bearer capabilities while the original session is live',async()=>{
  // No recipient portal cookie is required. UA binding is spoofable, not proof
  // that the requester is the original member. This limitation is intentional.
  assert.equal((await broker(ticket)).status,200);
 });

 await t.test('compatible playback uses the current original and downloads keep the original file',async()=>{
  const source=files.get(sharedId),copyId='compatible_video_12345',checksum='a'.repeat(32);
  source.md5Checksum=checksum;
  preparedCopy={id:copyId,name:previewAssetName(sharedId,checksum,'mp4'),mimeType:'video/mp4',size:'21000',parents:[shared]};
  files.set(copyId,preparedCopy);
  const fallback=()=>request('/api/resources/'+sharedId+'/video-ticket?scope=member&compatible=1',{cookie:cookie('member')});
  try{
   const alternate=await fallback();assert.equal(alternate.status,200);noSecrets(alternate);
   assert.equal(new URL(alternate.body.watchUrl).pathname,'/video/'+copyId);
   assert.equal(new URL(alternate.body.downloadUrl).pathname,'/video/'+sharedId);
   const readCopy=()=>broker(ticketFrom(alternate),copyId);
   assert.equal((await readCopy()).body.size,21000);
   assert.equal((await issue('member','member',copyId)).status,404);
   assert.equal((await request('/api/resources?scope=member',{cookie:cookie('member')})).body.files.length,1);
   source.md5Checksum='b'.repeat(32);assert.equal((await readCopy()).status,404);assert.equal((await fallback()).status,404);
   source.md5Checksum=checksum;source.parents=[adminFolder];assert.equal((await readCopy()).status,404);
   source.parents=[shared];source.trashed=true;assert.equal((await readCopy()).status,404);
  }finally{
   source.parents=[shared];source.trashed=false;delete source.md5Checksum;
   files.delete(copyId);preparedCopy=undefined;
  }
 });

 await t.test('file moves, trashing and unsupported replacements are checked again on each grant',async()=>{
  const file=files.get(sharedId),before=metadataReads;
  file.parents=[adminFolder];assert.equal((await broker(ticket)).status,404);
  file.parents=[shared];file.trashed=true;assert.equal((await broker(ticket)).status,404);
  file.trashed=false;file.mimeType='application/pdf';assert.equal((await broker(ticket)).status,415);
  file.mimeType='video/mp4';assert.equal((await broker(ticket)).status,200);
  assert.ok(metadataReads>=before+4);
 });

 await t.test('deactivation, credential changes, portal changes and admin demotion revoke new grants',async()=>{
  const before=tokenReads;
  for(const change of ["is_active=FALSE","credential_version=2","portal_type='other'"]){
   await database.query('UPDATE people SET '+change+' WHERE id=1');
   const denied=await broker(ticket);assert.equal(denied.status,403);noSecrets(denied);
   await database.query("UPDATE people SET is_active=TRUE,credential_version=1,portal_type='leadership' WHERE id=1");
  }
  assert.equal(tokenReads,before);
  const adminMade=await issue('admin','admin',adminId),adminTicket=ticketFrom(adminMade);
  assert.equal((await broker(adminTicket,adminId)).status,200);
  await database.query('UPDATE people SET is_admin=FALSE WHERE id=2');
  assert.equal((await broker(adminTicket,adminId)).status,403);
 });

 await t.test('expired sessions cannot authorize a still-unexpired video ticket',async()=>{
  await database.query('UPDATE portal_sessions SET expires_at=$2 WHERE id=$1',[users.member.sid,new Date(Date.now()-1000)]);
  assert.equal((await broker(ticket)).status,403);
  await database.query('UPDATE portal_sessions SET expires_at=$2 WHERE id=$1',[users.member.sid,new Date(Date.now()+3600000)]);
 });

 await t.test('Google errors are sanitized and logout deletes access for both ticket modes',async()=>{
  providerFailure=true;
  const failed=await broker(ticket);assert.equal(failed.status,503);noSecrets(failed);
  providerFailure=false;
  assert.equal((await request('/api/lock',{cookie:cookie('member'),body:{}})).status,200);
  assert.equal((await broker(ticket)).status,403);
  assert.equal((await broker(ticketFrom(made,'download'),sharedId,'download')).status,403);
 });
});
