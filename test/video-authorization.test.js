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
const http=require('node:http');
const {UserRefreshClient}=require('google-auth-library');
const {signTicket,PREVIEW_ASSET_PREFIX}=require('../src/video/video-tickets');
const {spawnSync,execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {mkdtemp,readFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {setTimeout:delay}=require('node:timers/promises');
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
 let uploadForTest;
 t.mock.method(UserRefreshClient.prototype,'request',async opts=>{
  if(opts.url.endsWith('/drive/v3/about')){
   assert.deepEqual(opts.params,{fields:'user(emailAddress)'});
   return {data:{user:{emailAddress:'themoralcoalition@gmail.com'}}};
  }
  if(providerFailure)throw Error('Provider leaked '+accessToken+' synthetic-refresh-token');
  if(uploadForTest&&opts.url.startsWith('https://www.googleapis.com/upload/drive/v3/files'))return uploadForTest(opts);
  if(opts.params?.q){
   if(opts.params.q.includes('name ='))assert.fail('Local previews must not query Drive for prepared assets');
   if(opts.params.q.startsWith("name contains '"+PREVIEW_ASSET_PREFIX+"'"))return {data:{files:[]}};
   assert.equal(opts.params.q,`'${shared}' in parents and trashed = false and not name contains '${PREVIEW_ASSET_PREFIX}'`);
   const listed=[files.get(sharedId)];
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
 const fakeCookie='tmc_session='+sign({level:'member',sid:'f'.repeat(64),personId:'1',version:1,gateType:'leadership',exp:Date.now()+3600000});
 await request('/api/session',{cookie:fakeCookie});
 await database.query("INSERT INTO people(name,rank,roles,password_hash,is_admin) VALUES('Video member','Secretary','{}','synthetic-hash',FALSE),('Video admin','President','{}','synthetic-hash',TRUE)");
 await database.query("INSERT INTO people(name,rank,roles,password_hash,portal_type,other_label) VALUES('Regular member','Other','{}','synthetic-hash','other','member'),('Volunteer','Other','{}','synthetic-hash','other','volunteer')");
 const users={
  member:{sid:'a'.repeat(64),personId:'1',version:1,gateType:'leadership'},
  admin:{sid:'b'.repeat(64),personId:'2',version:1,gateType:'leadership'},
  regular:{sid:'d'.repeat(64),personId:'3',version:1,gateType:'other'},
  volunteer:{sid:'e'.repeat(64),personId:'4',version:1,gateType:'other'}
 };
 for(const u of Object.values(users))await database.query('INSERT INTO portal_sessions(id,person_id,expires_at) VALUES($1,$2,$3)',[u.sid,u.personId,new Date(Date.now()+3600000)]);
 const cookie=role=>'tmc_session='+sign({...users[role],level:role==='admin'?'admin':'member',exp:Date.now()+3600000});
 const issue=(role='member',scope='member',id=sharedId)=>request('/api/resources/'+id+'/video-ticket?scope='+scope+'&view=aaaaaaaaaaaa',{cookie:cookie(role)});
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

 await t.test('members upload videos to the shared folder with role-specific size limits',async()=>{
  const upload=(role,name,body,query='')=>fetch(base+'/api/resources'+query,{method:'POST',headers:{
   'Content-Type':'application/octet-stream','X-Resource-Name':encodeURIComponent(name),
   ...(role?{Cookie:cookie(role)}:{})
  },body});
  const header=Buffer.from('00000014667479706d703432000000006d703432','hex');
  const nested='shared_nested_12345';
  files.set(nested,{id:nested,name:'Recordings',mimeType:'application/vnd.google-apps.folder',parents:[shared]});
  const chunkBytes=4*1024*1024,size=chunkBytes+1024*1024+1;
  const media=Buffer.alloc(size,27);header.copy(media);
  const stored={id:'new_video_file_12345',name:'Member clip.MP4',mimeType:'video/mp4',size:String(size),parents:[nested]};
  let bytesUploaded=0;
  try{
   uploadForTest=opts=>{
    if(opts.method==='POST'){
     assert.deepEqual(opts.data,{name:stored.name,mimeType:stored.mimeType,parents:[nested]});
     return {headers:new Headers({Location:'https://www.googleapis.com/upload/drive/v3/files?upload_id=upload-test'})};
    }
    const end=bytesUploaded+opts.data.length;
    assert.equal(opts.headers['Content-Range'],`bytes ${bytesUploaded}-${end-1}/${size}`);
    assert.ok(opts.data.equals(media.subarray(bytesUploaded,end)));
    bytesUploaded=end;
    if(end<size)return {status:308,headers:new Headers({Range:`bytes=0-${end-1}`})};
    return {status:201,data:stored};
   };
   for(const [role,want] of [['regular',{maxBytes:40*1024**2,videoOnly:true}],
    ['member',{maxBytes:100*1024**2,videoOnly:true}],['admin',{maxBytes:100*1024**2,videoOnly:false}],['volunteer',null]]){
    const listing=await request('/api/resources',{cookie:cookie(role)});
    assert.deepEqual(listing.body.upload,want);
   }
   assert.equal((await upload(null,'Clip.mp4',header)).status,401);
   assert.equal((await upload('volunteer','Clip.mp4',header)).status,403);
   assert.equal((await upload('regular','Guide.pdf',header)).status,403);
   assert.equal((await upload('regular','Clip.mp4',Buffer.from('not a real video'))).status,400);
   assert.equal((await upload('regular','Clip.mp4',header,'?scope=admin')).status,403);
   assert.equal((await upload('member','Clip.mp4',header,'?scope=admin')).status,403);
   assert.equal((await upload('regular','Clip.mp4',header,'?folder='+adminFolder)).status,404);
   for(const [role,mb] of [['regular',40],['member',100],['admin',100]]){
    const status=await new Promise((resolve,reject)=>{
     const oversized=http.request(base+'/api/resources',{method:'POST',headers:{
      Cookie:cookie(role),'Content-Type':'application/octet-stream','X-Resource-Name':'Clip.mp4',
      'Content-Length':mb*1024**2+1
     }},res=>{res.resume();res.on('end',()=>{resolve(res.statusCode);oversized.destroy();});});
     oversized.on('error',reject);
     oversized.setTimeout(3000,()=>oversized.destroy(Error('No response to oversized upload')));
     oversized.flushHeaders();
    });
    assert.equal(status,413,role);
   }
   const result=await upload('regular',stored.name,media,'?folder='+nested);
   assert.equal(result.status,201);
   assert.equal((await result.json()).file.id,stored.id);
   assert.equal(bytesUploaded,size);
   const {rows}=await database.query("SELECT actor_name,subject FROM activity_log WHERE action='resource_added'");
   assert.deepEqual(rows,[{actor_name:'Regular member',subject:stored.name}]);
  }finally{uploadForTest=undefined;}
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

 const made=await issue();
 assert.equal(made.status,200,JSON.stringify(made.body));
 const ticket=ticketFrom(made);
 noSecrets(made);
 assert.equal(made.headers.get('cache-control'),'no-store');
 assert.ok(made.headers.get('content-security-policy').includes("media-src 'self' https://video.example"));
 await t.test('only the authenticated broker receives Google tokens; modes, IDs and agents are bound',async()=>{
  // Broker endpoints authorize bearer tickets without a portal cookie; UA binding is defense in depth.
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
   secret:process.env.SESSION_KEY,now:Date.now()-10*60_000-1}).ticket;
  assert.equal((await broker(expired)).status,403);
 });

 await t.test('video keepalive, close and compatible validate view_id format and session ownership',async()=>{
  const post=(path,role='member',body={})=>request('/api/resources/'+sharedId+'/'+path+'?scope=member',{
   cookie:role?cookie(role):'',body
  });
  assert.equal((await post('video-keepalive',null,{view_id:'aaaaaaaaaaaa'})).status,401);
  for(const endpoint of ['video-keepalive','video-close','video-compatible'])
   assert.equal((await post(endpoint,'member',{view_id:'bad-view'})).status,400);
  assert.equal((await post('video-keepalive','member',{view_id:'aaaaaaaaaaaa'})).status,404);
 });

 await t.test('the signed-in relay can play and seek even when the Worker is unreachable',async t=>{
  const originalFetch=global.fetch;
  t.mock.method(global,'fetch',async(input,options)=>{
   if(String(input)!=='https://www.googleapis.com/drive/v3/files/'+sharedId+'?alt=media')return originalFetch(input,options);
   assert.equal(options.headers.Authorization,'Bearer '+accessToken);
   assert.equal(options.headers.Range,'bytes=4-7');
   return new Response('test',{status:206,headers:{'Content-Range':`bytes 4-7/${1024**3}`,'Content-Length':'4'}});
  });
  const url=base+made.body.directWatchUrl,headers={Cookie:cookie('member'),Range:'bytes=4-7'};
  assert.equal((await fetch(url)).status,401);
  assert.equal((await fetch(url.replace('scope=member','scope=admin'),{headers})).status,403);
  const head=await fetch(url,{method:'HEAD',headers});
  assert.equal(head.status,200);assert.equal(head.headers.get('content-length'),String(1024**3));
  const replay=await fetch(url,{headers});
  assert.equal(replay.status,206);assert.equal(replay.headers.get('content-type'),'video/mp4');
  assert.equal(replay.headers.get('content-range'),`bytes 4-7/${1024**3}`);
  assert.equal(await replay.text(),'test');
 });

 await t.test('local conversion streams a private MP4 and poster without uploading to Drive',{
  skip:spawnSync('ffmpeg',['-version'],{stdio:'ignore'}).status!==0
 },async t=>{
  const directory=await mkdtemp(join(tmpdir(),'test-tmc-video-'));
  const source=files.get(sharedId),originalSize=source.size,originalFetch=global.fetch;
  const originals=[];
  const firstView='aaaaaaaaaaaa',secondView='bbbbbbbbbbbb';
  const viewLinks=(view,role='member')=>request('/api/resources/'+sharedId+'/video-ticket?scope=member&view='+view,{cookie:cookie(role)});
  const fallback=()=>request('/api/resources/'+sharedId+'/video-compatible?scope=member',{
   body:{view_id:firstView},cookie:cookie('member')});
  const close=view=>request('/api/resources/'+sharedId+'/video-close?scope=member',{
   body:{view_id:view},cookie:cookie('member')});
  try{
   const input=join(directory,'sample.mp4');
   execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=s=64x48:r=10',
    '-f','lavfi','-i','sine=frequency=440','-t','1','-c:v','libx264','-threads','1','-c:a','aac',input]);
   const original=await readFile(input);
   const checksum=createHash('md5').update(original).digest('hex');
   source.md5Checksum=checksum;source.size=String(original.length);
   source.videoMediaMetadata={durationMillis:'1'};
   t.mock.method(global,'fetch',async(input,options)=>{
    if(String(input)!=='https://www.googleapis.com/drive/v3/files/'+sharedId+'?alt=media')return originalFetch(input,options);
    originals.push(input);
    return new Response(original,{headers:{'Content-Length':String(original.length)}});
   });
   uploadForTest=()=>assert.fail('Conversion must not upload anything to Google Drive');
   const originalLinks=await viewLinks(firstView);assert.equal(originalLinks.body.prepareFirst,true);
   const first=await fallback();assert.equal(first.status,202);assert.equal(first.body.preparing,true);
   let ready;
   for(let i=0;i<100;i++){
    await delay(100);ready=await fallback();
    if(ready.status!==202)break;
   }
   assert.equal(ready?.status,200,JSON.stringify(ready?.body));
   assert.equal(ready.body.compatible,true);assert.equal(ready.body.prepareFirst,false);noSecrets(ready);
   const watch=ready.body.watchUrl;
   assert.equal(new URL(watch,base).pathname,'/api/resources/'+sharedId+'/video-local');
   assert.equal(new URL(ready.body.downloadUrl).pathname,'/video/'+sharedId);
   const media=(url=watch,role='member',headers={},method='GET')=>fetch(base+url,{method,headers:{...headers,...(role?{Cookie:cookie(role)}:{})}});
   const head=await media(watch,'member',{},'HEAD');assert.equal(head.status,200);
   const size=Number(head.headers.get('content-length'));assert.ok(size>100);
   const full=await media();assert.equal(full.status,200);
   assert.match(full.headers.get('cache-control'),/no-store/);
   const bytes=Buffer.from(await full.arrayBuffer());assert.equal(bytes.length,size);
   assert.equal(bytes.subarray(4,8).toString(),'ftyp');
   const part=await media(watch,'member',{Range:'bytes=10-29'});
   assert.equal(part.status,206);assert.equal(part.headers.get('content-range'),'bytes 10-29/'+size);
   assert.deepEqual(Buffer.from(await part.arrayBuffer()),bytes.subarray(10,30));
   const suffix=await media(watch,'member',{Range:'bytes=-10'});
   assert.equal(suffix.status,206);assert.deepEqual(Buffer.from(await suffix.arrayBuffer()),bytes.subarray(-10));
   const ifRange=await media(watch,'member',{Range:'bytes=10-29','If-Range':'"old-version"'});
   assert.equal(ifRange.status,200);assert.deepEqual(Buffer.from(await ifRange.arrayBuffer()),bytes);
   const oversized=await media(watch,'member',{Range:'bytes='+('0'.repeat(130))+'-1'});
   assert.equal(oversized.status,416);
   const bad=await media(watch,'member',{Range:'bytes='+size+'-'});
   assert.equal(bad.status,416);assert.equal(bad.headers.get('content-range'),'bytes */'+size);
   assert.equal((await media(watch,null)).status,401);
   assert.equal((await media(watch,'regular')).status,404);
   await database.query('UPDATE people SET is_active=FALSE WHERE id=1');
   try{assert.ok([401,403].includes((await media()).status));}
   finally{await database.query('UPDATE people SET is_active=TRUE WHERE id=1');}
   assert.equal((await media(watch.replace('scope=member','scope=admin'))).status,403);
   let cached;
   for(let i=0;i<100;i++){
    cached=await viewLinks(secondView);
    if(cached.body.posterUrl)break;
    await delay(50);
   }
   assert.equal(cached.body.prepareFirst,false);assert.equal(cached.body.compatible,true);
   assert.ok(cached.body.posterUrl,'local poster is eventually published');
   const poster=await media(cached.body.posterUrl);
   assert.equal(poster.status,200);assert.equal(poster.headers.get('content-type'),'image/jpeg');
   assert.equal(Buffer.from(await poster.arrayBuffer()).subarray(0,2).toString('hex'),'ffd8');
   assert.equal(originals.length,1,'polling and other viewers do not convert again');
   // The background poster publish also checks the original Drive metadata.
   // Finish publishing before simulating later changes to the original.
   source.md5Checksum='b'.repeat(32);assert.equal((await media()).status,404);
   source.md5Checksum=checksum;source.parents=[adminFolder];assert.equal((await media()).status,404);
   source.parents=[shared];source.trashed=true;assert.equal((await media()).status,404);source.trashed=false;
   await close(firstView);assert.equal((await media()).status,404);
   const other=await media(cached.body.watchUrl);assert.equal(other.status,200);await other.body.cancel();
   await close(secondView);assert.equal((await media(cached.body.watchUrl)).status,404);
   const fresh=await viewLinks('cccccccccccc');assert.equal(fresh.body.prepareFirst,true);assert.equal(fresh.body.compatible,false);
   await close('cccccccccccc');
  }finally{
   uploadForTest=undefined;
   source.parents=[shared];source.trashed=false;source.size=originalSize;delete source.md5Checksum;delete source.videoMediaMetadata;
   await rm(directory,{recursive:true,force:true});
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
