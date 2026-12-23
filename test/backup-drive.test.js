'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {uploadBackup,downloadBackup}=require('../scripts/ops/backup-drive.cjs');
const folder='privateFolder12345',owner='themoralcoalition@gmail.com',bytes=Buffer.alloc(128,42);
const now=new Date('2026-12-02T00:00:00Z');
const credentials={type:'authorized_user',client_id:'test',client_secret:'test',refresh_token:'test'};
const newId='newArchive123456';
function artifact(id,overrides={}){
 return {id,name:'tmc-tmc_portal-2026-11-01-example.dump.gpg',parents:[folder],mimeType:'application/octet-stream',ownedByMe:true,shared:false,trashed:false,createdTime:'2026-11-01T00:00:00Z',appProperties:{tmcBackup:'tmc-postgres-v1',database:'tmc_portal'},...overrides};
}
function mock({items=[],current={},wrongOwner=false,shared=false,corrupt=false,uploadFail=false}={}){
 const calls=[],deleted=[];
 const json=x=>Response.json(x);
 const fetcher=async(raw,opt={})=>{
  const u=new URL(raw),p=u.pathname,m=opt.method||'GET';
  calls.push([p,m,u.searchParams.get('alt')]);
  if(u.hostname==='oauth2.googleapis.com')return json({access_token:'mock-token'});
  if(p.endsWith('/about'))return json({user:{emailAddress:wrongOwner?'wrong@example.com':owner},storageQuota:{limit:'10000000',usage:'10'}});
  if(p.endsWith('/files/'+folder))return json({id:folder,mimeType:'application/vnd.google-apps.folder',trashed:false,shared,ownedByMe:true,permissions:[{role:'owner',emailAddress:owner}],capabilities:{canAddChildren:true}});
  if(p==='/upload/drive/v3/files')return uploadFail?new Response(null,{status:503}):json({id:newId,size:String(bytes.length),parents:[folder],shared:false});
  if(p.endsWith('/files/'+newId)&&u.searchParams.get('alt')==='media')return new Response(corrupt?Buffer.alloc(128,7):bytes);
  if(p==='/drive/v3/files')return json({files:items});
  const id=p.split('/').at(-1);
  if(m==='DELETE'){deleted.push(id);return new Response(null,{status:204});}
  return json(current[id]||items.find(x=>x.id===id));
 };
 return {fetcher,calls,deleted};
}
const run=(m,database='tmc_portal')=>uploadBackup({folder,credentials,bytes,now,database,fetcher:m.fetcher});
test('15-day retention permanently deletes only expired owned private tagged archives after readback',async()=>{
 const expired=artifact('expiredArchive123',{mimeType:'application/pgp-encrypted'});
 const moved=artifact('movedArchive12345');
 const items=[expired,moved,artifact('recentArchive123',{createdTime:'2026-11-18T00:00:00Z'}),artifact('boundaryArchive123',{createdTime:'2026-11-17T00:00:00Z'}),artifact('unrelatedArchive123',{appProperties:{}}),artifact('sharedArchive123',{shared:true}),artifact('folderArchive123',{mimeType:'application/vnd.google-apps.folder'}),artifact(newId),artifact('wrongParent12345',{parents:['elsewhere123']}),artifact('renamedArchive123',{name:'unrelated-file'}),artifact('oldRehearsal123',{name:'tmc-tmc_portal_rehearsal-2026-11-01-example.dump.gpg',appProperties:{tmcBackup:'tmc-postgres-v1',database:'tmc_portal_rehearsal'}})];
 const m=mock({items,current:{[moved.id]:{...moved,parents:['elsewhere123']}}});
 const result=await run(m);
 assert.deepEqual(m.deleted,[expired.id]);assert.equal(result.expired,1);
 assert.ok(m.calls.findIndex(x=>x[2]==='media')<m.calls.findIndex(x=>x[1]==='DELETE'));
});
test('failed upload, mismatched readback, wrong account and shared folder never delete files',async()=>{
 for(const scenario of [{uploadFail:true},{corrupt:true},{wrongOwner:true},{shared:true}]){
  const m=mock({...scenario,items:[artifact('expiredArchive123')]});
  await assert.rejects(run(m));assert.deepEqual(m.deleted,[]);
 }
});
test('retired portal rehearsal backups are rejected before accessing Drive',async()=>{
 const m=mock({items:[artifact('expiredArchive123')]});
 await assert.rejects(run(m,'tmc_portal_rehearsal'),/Invalid backup configuration/);assert.deepEqual(m.calls,[]);
});

test('config archives use separate tags and retention, never deleting database backups',async()=>{
 const db=artifact('expiredDatabase123');
 const cfg=artifact('expiredConfig123',{name:'tmc-tmc_portal_config-2026-11-01-example.tar.gz.gpg',appProperties:{tmcBackup:'tmc-config-v1',database:'tmc_portal_config'}});
 const mislabeled=artifact('mislabeledConfig123',{name:cfg.name,appProperties:{tmcBackup:'tmc-postgres-v1',database:'tmc_portal_config'}});
 const m=mock({items:[db,cfg,mislabeled]});
 const result=await run(m,'tmc_portal_config');
 assert.match(result.name,/^tmc-tmc_portal_config-.*\.tar\.gz\.gpg$/);
 assert.deepEqual(m.deleted,[cfg.id]);
 const other=mock({items:[db,cfg]});
 await run(other);assert.deepEqual(other.deleted,[db.id]);
});

test('website backups reuse private content and verify ciphertext classified as PGP by Drive',async()=>{
 const key='b'.repeat(64);
 const checksum=createHash('sha256').update(bytes).digest('hex');
 const record=artifact(newId,{name:'tmc-tmc_website_object-example.gpg',mimeType:'application/x-pgp-message',
  size:String(bytes.length),appProperties:{database:'tmc_website_object',tmcBackup:'tmc-website-v1',tmcObject:key,tmcCipherSHA256:checksum}});
 const m=mock({items:[record]});
 const settings={folder,credentials,database:'tmc_website_object',fetcher:m.fetcher};
 const previous=await uploadBackup({...settings,objectKey:key,bytes:()=>assert.fail('Unchanged content should not be encrypted again')});
 assert.equal(previous.id,newId);
 assert.equal(previous.reused,true);
 assert.ok(!m.calls.some(call=>call[1]==='POST'&&call[0]==='/upload/drive/v3/files'));
 assert.deepEqual(await downloadBackup({...settings,id:newId}),bytes);
 const moved=mock({items:[{...record,parents:['outsideFolder12345']}]});
 await assert.rejects(downloadBackup({...settings,id:newId,fetcher:moved.fetcher}),/parent/);
 const corrupted=mock({items:[record],corrupt:true});
 await assert.rejects(downloadBackup({...settings,id:newId,fetcher:corrupted.fetcher}),/checksum/);
});

test('website snapshot retention preserves legacy backups and other recovery key generations',async()=>{
 const key='c'.repeat(40);
 const snapshot=(id,recipient)=>artifact(id,{
  name:'tmc-tmc_website_preview-2026-11-01-example.gpg',
  appProperties:{tmcBackup:'tmc-website-v1',database:'tmc_website_preview',
   ...(recipient?{tmcRecipient:recipient}:{})}
 });
 const expired=snapshot('expiredWebsite1234',key);
 const rehearsal=artifact('websiteRehearsal123',{name:'tmc-tmc_website_rehearsal-2026-11-01-example.gpg',
  appProperties:{tmcBackup:'tmc-website-v1',database:'tmc_website_rehearsal',tmcRecipient:key}});
 const items=[expired,rehearsal,snapshot('legacyWebsite1234'),snapshot('oldRecoveryWebsite1234','d'.repeat(40))];
 const m=mock({items});
 const options={folder,credentials,bytes,now,database:'tmc_website_preview'};
 await uploadBackup({...options,snapshotKey:key,fetcher:m.fetcher});
 assert.deepEqual(m.deleted,[expired.id]);
 const legacy=mock({items});
 await uploadBackup({...options,fetcher:legacy.fetcher});
 assert.deepEqual(legacy.deleted,[]);
});
