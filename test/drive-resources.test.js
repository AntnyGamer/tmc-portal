'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {mkdtemp,rm,writeFile}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createResourceDrive}=require('../src/data/drive-resources');
const {previewAssetName,PREVIEW_ASSET_PREFIX}=require('../src/video/video-tickets');
const FOLDER='1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39';
const FILE='1saPzq4v1GdKX6T23bYT';
const OTHER='1TnC38wNAd8PPkn9eXYz';

async function uploadFixture(t,bytes){
 const directory=await mkdtemp(join(tmpdir(),'tmc-drive-test-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const filePath=join(directory,'resource');
 await writeFile(filePath,bytes);
 return filePath;
}

test('resources are unavailable without authorized Google credentials',async()=>{
 const drive=createResourceDrive({});
 assert.equal(drive.enabled(),false);
 await assert.rejects(()=>drive.browse(),{status:503});
});

test('large folders expose bounded pages without an item limit, including empty continuation pages',async()=>{
 const calls=[],entries=Array.from({length:103},(_,i)=>({id:'resource_file_'+String(i).padStart(5,'0'),name:'File '+i,mimeType:'video/mp4',size:'1073741824',parents:[FOLDER]}));
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(!opts.params.pageToken)return {data:{files:entries.slice(0,100),nextPageToken:'next-page'}};
  if(opts.params.pageToken==='next-page')return {data:{files:[],nextPageToken:'last-page'}};
  assert.equal(opts.params.pageToken,'last-page');return {data:{files:[...entries.slice(100),
   {id:'private_file_001',name:'Outside folder',mimeType:'application/pdf',parents:[OTHER]},
   {id:'private_file_002',name:'Missing parents',mimeType:'application/pdf'},
   {id:'private_file_003',name:'Trashed file',mimeType:'application/pdf',parents:[FOLDER],trashed:true}
  ]}};
 }});
 const first=await drive.browse(),empty=await drive.browse(undefined,{pageToken:first.nextPageToken});
 const last=await drive.browse(undefined,{pageToken:empty.nextPageToken});
 assert.equal(first.files.length,100);assert.equal(empty.files.length,0);assert.equal(last.files.length,3);
 assert.equal(last.nextPageToken,null);
 assert.equal(new Set([...first.files,...last.files].map(file=>file.id)).size,103);
 for(const call of calls){assert.equal(call.params.pageSize,100);assert.ok(call.params.q.includes(`'${FOLDER}' in parents`) && call.params.q.includes('trashed = false') && call.params.q.includes(`not name contains '${PREVIEW_ASSET_PREFIX}'`));}
 const before=calls.length;
 for(const pageToken of ['',[],{},'a'.repeat(8193),'bad\npage'])
  await assert.rejects(drive.browse(undefined,{pageToken}),{status:400});
 assert.equal(calls.length,before,'malformed cursors fail before Drive access');
});

test('malformed or incomplete resource listings fail with a retryable error instead of appearing empty',async()=>{
 for(const data of [{},{files:'malformed listing'},{files:[],incompleteSearch:true},{files:[],nextPageToken:123}]){
  const drive=createResourceDrive({folderId:FOLDER,request:async()=>({data})});
  await assert.rejects(drive.browse(),{status:503,message:'Google Drive returned an incomplete resource listing.'});
 }
});

test('missing Drive file and folder metadata retain a safe not-found status',async()=>{
 const drive=createResourceDrive({folderId:FOLDER,request:async()=>{
  throw Object.assign(Error('Private provider message'),{response:{status:404}});
 }});
 await assert.rejects(drive.locate(FILE),{status:404,message:'Resource not found.'});
 await assert.rejects(drive.browse(OTHER),{status:404,message:'Resource folder not found.'});
});

test('the reader lists direct files and folders, but never Drive shortcuts',async()=>{
 let sent;
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  sent=opts;
  return {data:{files:[
   {id:FILE,name:'Membership guide.pdf',mimeType:'application/pdf',size:'1802',parents:[FOLDER]},
   {id:OTHER,name:'Secret folder',mimeType:'application/vnd.google-apps.folder',parents:[FOLDER]},
   {id:'18cf67M28ph2QdkJ99L',name:'Shortcut',mimeType:'application/vnd.google-apps.shortcut',parents:[FOLDER]}
  ]}};
 }});
 const {files}=await drive.browse();
 assert.equal(files.length,2);
 assert.equal(files[0].name,'Membership guide.pdf');
 assert.equal(files[1].mimeType,'application/vnd.google-apps.folder');
 assert.ok(sent.params.q.includes(`'${FOLDER}' in parents`) && sent.params.q.includes('trashed = false') && sent.params.q.includes(`not name contains '${PREVIEW_ASSET_PREFIX}'`));
 assert.equal(sent.params.pageSize,100);
});

test('nested folders can be browsed and their files can be downloaded and uploaded securely',async t=>{
 const nested=OTHER,calls=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.method==='GET'&&opts.url.endsWith('/'+nested))
   return {data:{id:nested,name:'Promotions',mimeType:'application/vnd.google-apps.folder',parents:[FOLDER]}};
  if(opts.method==='GET'&&opts.url.endsWith('/'+FILE)&&!opts.params?.alt)
   return {data:{id:FILE,name:'Flyer.pdf',mimeType:'application/pdf',parents:[nested],size:'12'}};
  if(opts.method==='GET'&&opts.params?.q)
   return {data:{files:[{id:FILE,name:'Flyer.pdf',mimeType:'application/pdf',parents:[nested]}]}};
  if(opts.method==='GET'&&opts.params?.alt==='media')return {data:Readable.from(['private file'])};
  if(opts.method==='POST')return {data:{id:FILE,name:'New.pdf',mimeType:'application/pdf'}};
  throw Error('Unexpected Drive operation: '+opts.method+' '+opts.url);
 }});
 const result=await drive.browse(nested);
 assert.deepEqual(result.path.map(folder=>folder.id),[FOLDER,nested]);
 assert.equal(result.files[0].name,'Flyer.pdf');
 assert.match(calls.find(call=>call.params?.q).params.q,new RegExp("'"+nested+"' in parents"));
 const download=await drive.download(FILE);
 const parts=[];for await(const part of download.stream)parts.push(part);
 assert.equal(Buffer.concat(parts.map(part=>Buffer.from(part))).toString(),'private file');
 const filePath=await uploadFixture(t,'PDF');
 await drive.upload({name:'New.pdf',filePath,folder:nested});
 const create=calls.find(call=>call.method==='POST');
 assert.ok(create.data.includes(Buffer.from('"parents":["'+nested+'"]')));
});

test('folders outside the authorized tree cannot be listed or used for uploads',async t=>{
 const outsider=OTHER,drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  if(opts.url.endsWith('/'+outsider))
   return {data:{id:outsider,name:'Outsider',mimeType:'application/vnd.google-apps.folder',parents:['outside']}};
  throw Error('Outside folders must never be listed or changed');
 }});
 await assert.rejects(()=>drive.browse(outsider),{status:404});
 const filePath=await uploadFixture(t,'PDF');
 await assert.rejects(()=>drive.upload({name:'New.pdf',filePath,folder:outsider}),{status:404});
 await assert.rejects(()=>drive.browse('../escape'),{status:400});
});

test('file access checks direct parent before reading or changing bytes',async()=>{
 const calls=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.method==='GET'&&opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Private.pdf',mimeType:'application/pdf',parents:['different-folder']}};
  if(opts.method==='GET'&&opts.url.endsWith('/different-folder'))return {data:{id:'different-folder',mimeType:'application/vnd.google-apps.folder',parents:['outside']}};
  throw Error('Must not fetch media or mutate a file outside the configured folder');
 }});
 for(const action of [
  ()=>drive.download(FILE),()=>drive.rename(FILE,'Rename.pdf'),()=>drive.trash(FILE)
 ])await assert.rejects(action(),{status:404});
 assert.equal(calls.length,6);
 await assert.rejects(()=>drive.download('..'),{status:400});
});

test('upload enforces a small file allowlist and pins the parent folder server-side',async t=>{
 let operation;
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  operation=opts;
  return {data:{id:FILE,name:'Guide.pdf',mimeType:'application/pdf',size:'10'}};
 }});
 const filePath=await uploadFixture(t,'sample pdf');
 for(const name of ['virus.html','widget.svg','script.js','../secret.pdf',''])await assert.rejects(()=>drive.upload({name,filePath}),{status:400});
 await assert.rejects(()=>drive.upload({name:'Big.pdf',filePath,maxBytes:9}),{status:413});
 const result=await drive.upload({name:'Guide.pdf',filePath});
 assert.equal(result.name,'Guide.pdf');
 assert.equal(operation.method,'POST');
 assert.match(operation.url,/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files$/);
 assert.ok(operation.data.includes(Buffer.from('"parents":["'+FOLDER+'"]')));
 assert.ok(operation.data.includes(Buffer.from('sample pdf')));
 assert.match(operation.headers['Content-Type'],/^multipart\/related; boundary=/);
});

test('large resource uploads resume at the range confirmed by Drive',async t=>{
 const size=5*1024*1024+1,chunkSize=4*1024*1024;
 const buffer=Buffer.alloc(size,7);
 buffer[chunkSize-2]=9;
 const calls=[];
 const session='https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=opaque-test-id';
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.method==='POST'){
   assert.deepEqual(opts.data.parents,[FOLDER]);
   assert.equal(opts.params.uploadType,'resumable');
   assert.equal(opts.headers['X-Upload-Content-Length'],String(size));
   return {headers:new Headers({Location:session})};
  }
  assert.equal(opts.url,session);
  if(calls.length===2){
   assert.equal(opts.headers['Content-Range'],`bytes 0-${chunkSize-1}/${size}`);
   return {status:308,headers:new Headers({Range:`bytes=0-${chunkSize-3}`})};
  }
  assert.equal(opts.headers['Content-Range'],`bytes ${chunkSize-2}-${size-1}/${size}`);
  assert.equal(opts.data.length,size-chunkSize+2);
  assert.equal(opts.data[0],9,'Only the acknowledged part of the first chunk may be skipped');
  return {status:201,data:{id:FILE,name:'Large.pdf',mimeType:'application/pdf',size:String(size)}};
 }});
 const filePath=await uploadFixture(t,buffer);
 assert.equal((await drive.upload({name:'Large.pdf',filePath})).name,'Large.pdf');
 assert.equal(calls.length,3);
});

test('Drive upload refuses a resumable session outside the Google API host',async t=>{
 const drive=createResourceDrive({request:async()=>({headers:{location:'https://elsewhere.example/collect'},data:null})});
 const filePath=await uploadFixture(t,Buffer.alloc(5*1024*1024+1));
 await assert.rejects(()=>drive.upload({name:'Large.pdf',filePath}),{status:503});
});

test('resumable Drive uploads reject credentials, custom ports and fragments before sending bytes',async t=>{
 const urls=[
  'https://user:secret@www.googleapis.com/upload/drive/v3/files?upload_id=opaque',
  'https://www.googleapis.com:444/upload/drive/v3/files?upload_id=opaque',
  'https://www.googleapis.com/upload/drive/v3/files?upload_id=opaque#fragment'
 ];
 const filePath=await uploadFixture(t,Buffer.alloc(5*1024*1024+1));
 for(const location of urls){
  let puts=0;
  const drive=createResourceDrive({request:async opts=>{
   if(opts.method==='PUT')puts++;
   return {headers:{location},data:null};
  }});
  await assert.rejects(()=>drive.upload({name:'Large.pdf',filePath}),{status:503});
  assert.equal(puts,0,'unsafe upload URLs must never receive file bytes');
 }
});

test('native Docs can be downloaded as PDF but cannot access files outside the folder',async()=>{
 const drive=createResourceDrive({request:async opts=>{
  if(opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Welcome',parents:[FOLDER],mimeType:'application/vnd.google-apps.document'}};
  if(opts.url.endsWith('/'+FILE+'/export'))return {data:Readable.from(['PDF_CONTENT'])};
  throw Error('unexpected request');
 }});
 const file=await drive.download(FILE);
 assert.equal(file.mimeType,'application/pdf');
 assert.equal(file.name,'Welcome.pdf');
 const chunks=[];for await(const chunk of file.stream)chunks.push(chunk);
 assert.equal(Buffer.concat(chunks.map(x=>Buffer.from(x))).toString(),'PDF_CONTENT');
});

test('Drive lists thumbnails without revealing their private short-lived URLs',async()=>{
 const drive=createResourceDrive({request:async opts=>{
  assert.ok(opts.params.fields.includes('hasThumbnail'));
  return {data:{files:[{id:FILE,name:'Flyer.png',mimeType:'image/png',parents:[FOLDER],
   hasThumbnail:true,thumbnailLink:'https://lh3.googleusercontent.com/private-thumbnail'}]}};
 }});
 const {files}=await drive.browse();
 assert.equal(files[0].hasThumbnail,true);
 assert.equal(files[0].thumbnailLink,undefined);
 assert.equal(JSON.stringify(files).includes('googleusercontent'),false);
});

test('private previews verify folder membership and MIME type before sending file bytes',async()=>{
 const calls=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.params?.alt==='media')return {data:Readable.from([Buffer.from('IMAGE_DATA')])};
  if(opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Flyer.png',mimeType:'image/png',
   size:'1234',parents:[FOLDER]}};
  throw Error('Unexpected request');
 }});
 const file=await drive.download(FILE,{preview:true});
 assert.equal(file.mimeType,'image/png');
 assert.equal(file.name,'Flyer.png');
 let bytes='';for await(const chunk of file.stream)bytes+=chunk.toString();
 assert.equal(bytes,'IMAGE_DATA');
 assert.equal(calls.length,2);
 const office=createResourceDrive({folderId:FOLDER,request:async opts=>{
  assert.equal(opts.url.endsWith('/'+FILE),true,'Office previews must not download original bytes');
  return {data:{id:FILE,name:'Flyer.docx',
   mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',parents:[FOLDER]}};
 }});
 await assert.rejects(()=>office.download(FILE,{preview:true}),{status:415});
 const outside=createResourceDrive({folderId:FOLDER,request:async opts=>{
  if(opts.url.endsWith('/private-other-folder'))return {data:{id:'private-other-folder',
   mimeType:'application/vnd.google-apps.folder',parents:['unrelated']}};
  assert.equal(opts.url.endsWith('/'+FILE),true);
  return {data:{id:FILE,name:'Flyer.png',mimeType:'image/png',parents:['private-other-folder']}};
 }});
 await assert.rejects(()=>outside.download(FILE,{preview:true}),{status:404});
});

test('private thumbnail proxy validates parents, Google host and image responses',async()=>{
 const calls=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Flyer.png',mimeType:'image/png',parents:[FOLDER],
   thumbnailLink:'https://lh3.googleusercontent.com/a/thumbnail?sz=w240'}};
  assert.equal(opts.url,'https://lh3.googleusercontent.com/a/thumbnail?sz=w240');
  assert.equal(opts.responseType,'stream');
  assert.equal(opts.maxRedirects,0);
  assert.equal(opts.redirect,'error');
  return {data:Readable.from([Buffer.from('JPEG_BYTES')]),headers:new Headers({'Content-Type':'image/jpeg'})};
 }});
 const image=await drive.thumbnail(FILE);
 assert.equal(image.mimeType,'image/jpeg');
 assert.equal(image.maxBytes,2*1024*1024);
 assert.equal(calls.length,2);
 const payload=[];for await(const chunk of image.stream)payload.push(chunk);
 assert.equal(Buffer.concat(payload).toString(),'JPEG_BYTES');
 const invalid=createResourceDrive({request:async opts=>({data:{id:FILE,name:'Safe.png',
  mimeType:'image/png',parents:[FOLDER],thumbnailLink:'https://evil.example/private'}})});
 await assert.rejects(()=>invalid.thumbnail(FILE),{status:404});
 const spoof=createResourceDrive({request:async opts=>{
  if(opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Safe.png',mimeType:'image/png',parents:[FOLDER],
   thumbnailLink:'https://lh3.googleusercontent.com/something'}};
  return {data:Readable.from(['not an image']),headers:{'content-type':'text/html'}};
 }});
 await assert.rejects(()=>spoof.thumbnail(FILE),{status:404});
 const missing=createResourceDrive({folderId:FOLDER,request:async opts=>({
  data:{id:FILE,name:'Document.pdf',mimeType:'application/pdf',parents:[FOLDER]}
 })});
 await assert.rejects(()=>missing.thumbnail(FILE),{status:404});
});

test('a prepared poster is served through the private original URL when Drive has no thumbnail',async()=>{
 const checksum='a'.repeat(32),name=previewAssetName(FILE,checksum,'jpg');
 const prepared={id:OTHER,name,mimeType:'image/jpeg',parents:[FOLDER],size:'4'};
 const drive=createResourceDrive({request:async opts=>{
  if(opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Private recording.mp4',mimeType:'video/mp4',
   size:'8192',md5Checksum:checksum,parents:[FOLDER]}};
  if(opts.params?.q?.includes('name =')){
   assert.ok(opts.params.q.includes("name = '"+name+"'"));
   return {data:{files:[prepared]}};
  }
  if(opts.params?.alt==='media')return {data:Readable.from([Buffer.from('JPEG')]),headers:new Headers({'Content-Type':'image/jpeg'})};
  return {data:prepared};
 }});
 const poster=await drive.thumbnail(FILE);
 assert.equal(poster.mimeType,'image/jpeg');
 const bytes=[];for await(const chunk of poster.stream)bytes.push(chunk);
 assert.equal(Buffer.concat(bytes).toString(),'JPEG');
 await assert.rejects(()=>drive.download(OTHER),{status:404});
});

test('renames and deletions remain soft changes only',async()=>{
 const calls=[];
 const drive=createResourceDrive({request:async opts=>{
  calls.push(opts);
  if(opts.method==='GET')return {data:{id:FILE,name:'Guide.pdf',mimeType:'application/pdf',parents:[FOLDER]}};
  if(opts.method==='PATCH'&&opts.data.name)return {data:{id:FILE,name:opts.data.name,mimeType:'application/pdf'}};
  return {data:{}};
 }});
 await assert.rejects(drive.rename(FILE,'../private'),{status:400});
 await assert.rejects(drive.rename(FILE,'x\nfile'),{status:400});
 const renamed=await drive.rename(FILE,'Guide updated.pdf');
 assert.equal(renamed.name,'Guide updated.pdf');
 assert.equal(renamed.previousName,'Guide.pdf');
 const trashed=await drive.trash(FILE);
 assert.deepEqual(trashed,{ok:true,previousName:'Guide.pdf'});
 assert.equal(calls.filter(c=>c.method==='GET').length,2,
  'Rename and trash each verify folder membership once, not twice');
 assert.equal(calls.filter(c=>c.method==='PATCH').length,2);
 assert.deepEqual(calls.at(-1).data,{trashed:true});
 assert.equal(calls.some(c=>c.method==='DELETE'),false);
});

test('raster images without Google thumbnails can be displayed through the private thumbnail endpoint',async()=>{
 const calls=[],validPng=Buffer.from('89504e470d0a1a0a00000000','hex');
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.params?.alt==='media')return {data:Readable.from([validPng]),headers:{'content-type':'application/octet-stream'}};
  if(opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Poster.png',mimeType:'image/png',
   size:'4194304',hasThumbnail:false,parents:[FOLDER]}};
  throw Error('Unexpected external request');
 }});
 const preview=await drive.thumbnail(FILE);
 assert.equal(preview.mimeType,'image/png');
 assert.equal(preview.maxBytes,25*1024*1024);
 assert.equal(calls.length,2);
 assert.equal(calls[1].params.alt,'media');
 const parts=[];for await(const part of preview.stream)parts.push(part);
 assert.deepEqual(Buffer.concat(parts.map(p=>Buffer.from(p))),validPng);
});

test('image magic reads across chunk boundaries without changing delivered bytes',async()=>{
 const validPng=Buffer.from('89504e470d0a1a0a00000000','hex');
 const content=Buffer.concat([validPng,Buffer.alloc(128*1024,0x7a)]);
 const pieces=[content.subarray(0,2),content.subarray(2,7),content.subarray(7,11),content.subarray(11)];
 const drive=createResourceDrive({request:async opts=>{
  if(opts.params?.alt==='media')return {data:Readable.from(pieces),headers:{'content-type':'application/octet-stream'}};
  return {data:{id:FILE,name:'Large flyer.png',mimeType:'image/png',size:String(content.length),parents:[FOLDER]}};
 }});
 const preview=await drive.thumbnail(FILE);
 const received=[];for await(const chunk of preview.stream)received.push(chunk);
 assert.deepEqual(Buffer.concat(received.map(x=>Buffer.from(x))),content);
});

test('canceling a verified thumbnail stream also closes the provider stream',async()=>{
 const validPng=Buffer.from('89504e470d0a1a0a00000000','hex');
 const source=Readable.from([validPng,Buffer.alloc(512*1024)]);
 const drive=createResourceDrive({request:async opts=>{
  if(opts.params?.alt==='media')return {data:source};
  return {data:{id:FILE,name:'Canceled flyer.png',mimeType:'image/png',size:'524300',parents:[FOLDER]}};
 }});
 const preview=await drive.thumbnail(FILE);
 for await(const chunk of preview.stream){
  assert.deepEqual(Buffer.from(chunk),validPng);
  break;
 }
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(source.destroyed,true,'Cancel must close the upstream Google Drive response');
});

test('canceled image preview closes Google stream even before its first read',async()=>{
 const validPng=Buffer.from('89504e470d0a1a0a00000000','hex');
 const source=Readable.from([validPng,Buffer.alloc(32*1024)]);
 const drive=createResourceDrive({request:async opts=>{
  if(opts.params?.alt==='media')return {data:source};
  return {data:{id:FILE,name:'Early cancel.png',mimeType:'image/png',size:'32780',parents:[FOLDER]}};
 }});
 const preview=await drive.thumbnail(FILE);
 // Do not start reading the returned stream: its generator has not begun.
 preview.stream.destroy();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(source.destroyed,true,'Early cancellation must release the upstream stream');
});

test('original-image thumbnail fallback refuses HTML or spoofed media bytes',async()=>{
 const fake=createResourceDrive({folderId:FOLDER,request:async options=>{
  if(options.params?.alt==='media')return {data:Readable.from(['<script>not an image</script>']),
   headers:{'content-type':'image/png'}};
  return {data:{id:FILE,name:'Fake.png',mimeType:'image/png',parents:[FOLDER],size:'30'}};
 }});
 await assert.rejects(()=>fake.thumbnail(FILE),{status:404});
});

test('prepared MP4 and JPG are hidden from resources and hard-deleted without deleting the original',async()=>{
 const checksum='a'.repeat(32),posterId='prepared_poster_12345';
 const source={id:FILE,name:'Original.mp4',size:'2048',mimeType:'video/mp4',parents:[FOLDER],md5Checksum:checksum};
 const video={id:OTHER,name:previewAssetName(FILE,checksum,'mp4'),size:'512',mimeType:'video/mp4',parents:[FOLDER]};
 const poster={id:posterId,name:previewAssetName(FILE,checksum,'jpg'),size:'64',mimeType:'image/jpeg',parents:[FOLDER]};
 const deleted=[],calls=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.method==='DELETE'){deleted.push(opts.url.split('/').at(-1));return {data:null};}
  if(opts.method==='PATCH')return {data:{trashed:true}};
  if(opts.params?.q?.includes('name ='))return {data:{files:[video,poster]}};
  if(opts.params?.q)return {data:{files:[source,video,poster]}};
  if(opts.url.endsWith('/'+FILE))return {data:source};
  throw Error('Unexpected Google Drive operation');
 }});
 const listed=await drive.browse();
 assert.deepEqual(listed.files.map(f=>f.id),[FILE]);
 await drive.deletePreparedVideoAssets(source);
 assert.deepEqual(deleted,[OTHER,posterId]);
 assert.equal(calls.filter(call=>call.params?.q?.includes('name =')).length,1,
  'one scoped lookup should identify both preview files');
 assert.ok(!deleted.includes(FILE),'the original must never be permanently deleted');

 deleted.length=0;
 await drive.trash(FILE);
 assert.deepEqual(deleted,[OTHER,posterId]);
 assert.equal(calls.filter(c=>c.method==='PATCH').length,1);
 assert.equal(calls.find(c=>c.method==='PATCH').data.trashed,true,
  'the original only moves to trash');
});

test('orphan cleanup removes old matching media only within the authorized resource tree',async()=>{
 const checksum='c'.repeat(32),old=new Date(Date.now()-3*60*60_000).toISOString();
 const live=new Date().toISOString();
 const stale={id:'stale_video_asset_1234',name:previewAssetName(FILE,checksum,'mp4'),
  mimeType:'video/mp4',parents:[FOLDER],createdTime:old};
 const wrongType={...stale,id:'wrong_type_asset_1234',mimeType:'application/pdf'};
 const fresh={...stale,id:'fresh_video_asset_123',createdTime:live};
 const outOfScope={...stale,id:'outside_video_asset_12',parents:['outside_folder_12345']};
 const activeHash='d'.repeat(32);
 const active={...stale,id:'active_video_asset_123',name:previewAssetName(FILE,activeHash,'mp4')};
 const deleted=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  if(opts.method==='DELETE'){deleted.push(opts.url.split('/').at(-1));return {data:null};}
  if(opts.params?.q)return {data:{files:[stale,wrongType,fresh,outOfScope,active]}};
  if(opts.url.endsWith('/outside_folder_12345'))
   return {data:{id:'outside_folder_12345',mimeType:'application/vnd.google-apps.folder',
    parents:['unrelated_parent_12345']}};
  throw Error('Unexpected Google Drive operation');
 }});
 const removed=await drive.purgeStaleVideoAssets((scope,id,hash)=>
  scope==='member'&&id===FILE&&hash===activeHash,'member',Date.now()-2*60*60_000);
 assert.equal(removed,1);
 assert.deepEqual(deleted,[stale.id]);
 assert.ok(!deleted.includes(active.id),'a currently viewed copy must be retained');
 assert.ok(!deleted.includes(wrongType.id));
 assert.ok(!deleted.includes(fresh.id));
 assert.ok(!deleted.includes(outOfScope.id));
});

test('video preview cleanup ignores mismatched files',async()=>{
 const checksum='b'.repeat(32),source={
  id:FILE,name:'Recording.mp4',mimeType:'video/mp4',parents:[FOLDER],size:'30000000',
  md5Checksum:checksum,videoMediaMetadata:{durationMillis:'3000'}
 };
 const copy={id:OTHER,name:previewAssetName(FILE,checksum,'mp4'),
  mimeType:'video/mp4',parents:[FOLDER],size:'2500000'};
 const poster={id:'poster_preview_12345',name:previewAssetName(FILE,checksum,'jpg'),
  mimeType:'image/jpeg',parents:[FOLDER],size:'12000'};
 const wrongParent={...poster,id:'bad_parent_123456',parents:['outside_folder_12345']};
 const wrongType={...poster,id:'bad_type_1234567',mimeType:'application/pdf'};
 const deleted=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  if(opts.method==='DELETE'){deleted.push(opts.url.split('/').at(-1));return {data:null};}
  if(opts.url.endsWith('/'+FILE)){
   return {data:source};
  }
  if(opts.url==='https://www.googleapis.com/drive/v3/files'&&opts.params?.q){
   assert.ok(opts.params.q.includes("'"+FOLDER+"' in parents and trashed = false"));
   assert.ok(opts.params.q.includes("name = '"+copy.name+"'"));
   assert.ok(opts.params.q.includes("name = '"+poster.name+"'"));
   assert.ok(opts.params.q.includes("mimeType = 'video/mp4'"));
   assert.ok(opts.params.q.includes("mimeType = 'image/jpeg'"));
   return {data:{files:[wrongParent,wrongType,copy,poster]}};
  }
  throw Error('Unexpected Drive request');
 }});
 const result=await drive.videoSourceInfo(FILE);
 assert.equal(result.preferCompatible,true);
 await drive.deletePreparedVideoAssets(result.source);
 assert.deepEqual(deleted,[OTHER,poster.id]);
});

test('cleanup also deletes a standalone poster after its MP4 was already removed',async()=>{
 const checksum='e'.repeat(32);
 const source={id:FILE,name:'Original.mp4',size:'4096',mimeType:'video/mp4',
  parents:[FOLDER],md5Checksum:checksum};
 const poster={id:'orphan_poster_12345',name:previewAssetName(FILE,checksum,'jpg'),
  mimeType:'image/jpeg',parents:[FOLDER],size:'1024'};
 const calls=[],deleted=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.method==='DELETE'){deleted.push(opts.url.split('/').at(-1));return {data:null};}
  if(opts.params?.q)return {data:{files:[poster]}};
  throw Error('Unexpected Drive operation');
 }});
 await drive.deletePreparedVideoAssets(source);
 assert.deepEqual(deleted,[poster.id]);
 assert.equal(calls.filter(call=>call.params?.q).length,1);
});

test('video asset lookup follows partial Drive pages and ignores mismatched metadata',async()=>{
 const checksum='f'.repeat(32),source={
  id:FILE,name:'Recording.mp4',mimeType:'video/mp4',parents:[FOLDER],size:'30000000',
  md5Checksum:checksum,videoMediaMetadata:{durationMillis:'3000'}
 };
 const mp4={id:OTHER,name:previewAssetName(FILE,checksum,'mp4'),
  mimeType:'video/mp4',parents:[FOLDER],size:'2500000'};
 const poster={id:'poster_preview_12346',name:previewAssetName(FILE,checksum,'jpg'),
  mimeType:'image/jpeg',parents:[FOLDER],size:'12000'};
 let pages=0;
 const deleted=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  if(opts.method==='DELETE'){deleted.push(opts.url.split('/').at(-1));return {data:null};}
  if(opts.url==='https://www.googleapis.com/drive/v3/files'&&opts.params?.q){
   assert.ok(opts.params.fields.includes('nextPageToken'));
   if(!opts.params.pageToken){
    pages++;
    return {data:{files:[mp4,{...poster,parents:['outside_parent_12345']}],nextPageToken:'more-previews'}};
   }
   assert.equal(opts.params.pageToken,'more-previews');
   pages++;
   return {data:{files:[poster]}};
  }
  throw Error('Unexpected Drive request');
 }});
 await drive.deletePreparedVideoAssets(source);
 assert.deepEqual(deleted,[mp4.id,poster.id]);
 assert.equal(pages,2,'the first partial page must not hide the valid poster');
});

test('PNG and WebP thumbnails preserve original transparency-capable bytes',async()=>{
 const samples=[
  {mimeType:'image/png',bytes:Buffer.from('89504e470d0a1a0a0000000000000000','hex')},
  {mimeType:'image/webp',bytes:Buffer.from('52494646080000005745425056503820','hex')}
 ];
 for(const sample of samples){
  const calls=[];
  const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
   calls.push(opts);
   if(opts.url.endsWith('/'+FILE)&&!opts.params?.alt)
    return {data:{id:FILE,name:'Transparent artwork',mimeType:sample.mimeType,
     size:String(sample.bytes.length),parents:[FOLDER],
     thumbnailLink:'https://lh3.googleusercontent.com/flattened-preview'}};
   if(opts.params?.alt==='media')return {data:Readable.from([sample.bytes]),
    headers:new Headers({'content-type':'application/octet-stream'})};
   throw Error('Unexpected Drive request for alpha-capable image: '+opts.url);
  }});
  const preview=await drive.thumbnail(FILE);
  assert.equal(preview.mimeType,sample.mimeType);
  const received=[];
  for await(const bytes of preview.stream)received.push(bytes);
  assert.deepEqual(Buffer.concat(received),sample.bytes);
  assert.equal(calls.filter(call=>call.params?.alt==='media').length,1);
  assert.equal(calls.some(call=>call.url.includes('googleusercontent.com')),false,
   'Google-generated thumbnails may replace transparency with an opaque background');
 }
});

test('snapshot scans every nested resource, regardless of creation date, and ignores unsupported files',async()=>{
 const now=new Date().toISOString(),old='2018-02-04T12:00:00.000Z';
 const folder={id:OTHER,name:'Graphics',mimeType:'application/vnd.google-apps.folder',parents:[FOLDER],createdTime:old};
 const nested={id:FILE,name:'Promotions',mimeType:'application/vnd.google-apps.folder',parents:[OTHER],createdTime:old};
 const file=(id,parent,createdTime=old,name='Resource.pdf')=>({
  id,name,mimeType:'application/pdf',parents:[parent],createdTime
 });
 const calls=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  assert.equal(opts.params.pageSize,1000);
  assert.ok(['nextPageToken,incompleteSearch,files(id,name,mimeType,createdTime,parents)',
   'nextPageToken,incompleteSearch,files(id,name,mimeType,parents)'].includes(opts.params.fields));
  assert.ok(!opts.params.q.includes('createdTime'),'old imported files must remain discoverable');
  if(opts.params.q.includes("'"+FOLDER+"' in parents")){
   if(!opts.params.pageToken)return {data:{files:[
    folder,file('root_oldfile_12345',FOLDER),file('root_newfile_12345',FOLDER,now)
   ],nextPageToken:'second'}};
   return {data:{files:[file('root_second_12345',FOLDER,now)],incompleteSearch:false}};
  }
  if(opts.params.q.includes("'"+OTHER+"' in parents"))return {data:{files:[
   nested,file('graphics_old_123456',OTHER),file('outside_folder_12345',FOLDER),
   {id:'drive_shortcut_12345',name:'Shortcut',mimeType:'application/vnd.google-apps.shortcut',parents:[OTHER]}
  ]}};
  if(opts.params.q.includes("'"+FILE+"' in parents"))return {data:{files:[
   file('promo_oldfile_12345',FILE),file('graphics_old_123456',FILE),
   file('generated_pre_12345',FILE,now,PREVIEW_ASSET_PREFIX+'preview.mp4')
  ]}};
  throw Error('Unexpected folder');
 }});
 const result=await drive.scanResourceFiles();
 assert.deepEqual(result.map(f=>f.id).sort(),[
  'root_oldfile_12345','root_newfile_12345','root_second_12345',
  'graphics_old_123456','promo_oldfile_12345'
 ].sort());
 assert.equal(result.find(f=>f.id==='root_oldfile_12345').createdTime,old);
 assert.equal(calls.length,4);
 // Snapshots are demand driven; caching and de-duplication belong to the
 // shared PostgreSQL-backed counter, not the Drive connector.
 await drive.scanResourceFiles({includeCreatedTime:false});
 assert.equal(calls.length,8);
 assert.ok(calls.slice(4).every(call=>!call.params.fields.includes('createdTime')),
  'subsequent scans avoid downloading creation dates');
});

test('snapshot rejects a partial Drive traversal instead of reporting a false count',async()=>{
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  if(opts.params.q.includes("'"+FOLDER+"' in parents"))return {data:{files:[
   {id:OTHER,name:'Folder',mimeType:'application/vnd.google-apps.folder',parents:[FOLDER]}
  ]}};
  throw Error('Drive unavailable');
 }});
 await assert.rejects(drive.scanResourceFiles(),/Drive unavailable/);
});


test('malformed Drive listings never masquerade as empty resource folders',async()=>{
 for(const data of [{}, {files:null}, {files:[],nextPageToken:123},
  {files:[],incompleteSearch:true}, {files:[],incompleteSearch:'false'},
  {files:[{id:FILE,name:'Incomplete',mimeType:'application/pdf'}]},
  {files:[{id:'not valid id',name:'Broken',mimeType:'application/pdf',parents:[FOLDER]}]}]){
  const drive=createResourceDrive({folderId:FOLDER,request:async()=>({data})});
  await assert.rejects(drive.scanResourceFiles(),/incomplete resource listing/);
 }
});

test('snapshot fills a freed request slot without waiting for slower siblings',async()=>{
 const folders=Array.from({length:5},(_,i)=>'resource_folder_'+i);
 const started=[];
 let releaseSlow,active=0,peak=0;
 const slow=new Promise(resolve=>{releaseSlow=resolve;});
 const drive=createResourceDrive({folderId:FOLDER,request:async({params})=>{
  const parent=params.q.split("'")[1];
  if(parent===FOLDER)return {data:{files:folders.map(id=>({id,name:id,mimeType:'application/vnd.google-apps.folder',parents:[FOLDER]}))}};
  started.push(parent);
  peak=Math.max(peak,++active);
  try{
   if(parent===folders[0])await slow;
   else await new Promise(setImmediate);
   return {data:{files:[{id:parent+'_file',name:'File',mimeType:'application/pdf',parents:[parent]}]}};
  }finally{active--;}
 }});
 const pending=drive.scanResourceFiles();
 try{
  await new Promise(setImmediate);
  await new Promise(setImmediate);
  assert.ok(started.includes(folders[4]),'the fifth folder starts while the first remains blocked');
  assert.equal(peak,4,'never exceed four concurrent folder requests');
 }finally{releaseSlow();}
 assert.deepEqual((await pending).map(file=>file.id).sort(),folders.map(id=>id+'_file').sort());
});

test('a single video poster lookup follows continuation pages and rejects incomplete results',async()=>{
 const checksum='a'.repeat(32),posterId='poster_preview_12345';
 const source={id:FILE,name:'Recording.mp4',mimeType:'video/mp4',parents:[FOLDER],size:'100000',md5Checksum:checksum};
 const poster={id:posterId,name:previewAssetName(FILE,checksum,'jpg'),mimeType:'image/jpeg',parents:[FOLDER],size:'12'};
 let pages=0,broken=false;
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  if(opts.url.endsWith('/'+FILE))return {data:source};
  if(opts.url.endsWith('/'+posterId)&&opts.params.alt==='media')return {data:Readable.from(['jpeg']),headers:new Headers({'content-type':'image/jpeg'})};
  if(opts.params?.q){
   assert.ok(opts.params.q.includes("mimeType = 'image/jpeg'"));
   assert.ok(!opts.params.q.includes("mimeType = 'video/mp4'"));
   pages++;
   if(broken)return {data:{files:[],incompleteSearch:true}};
   return {data:opts.params.pageToken?{files:[poster]}:{files:[],nextPageToken:'poster-next'}};
  }
  throw Error('Unexpected Drive request');
 }});
 const result=await drive.thumbnail(FILE);
 assert.equal(result.mimeType,'image/jpeg');assert.equal(pages,2);
 for await(const chunk of result.stream)assert.ok(chunk);
 broken=true;
 await assert.rejects(drive.thumbnail(FILE),{status:503,message:'Google Drive returned an incomplete preview listing.'});
});

test('resource health checks read only root folder metadata and reject inaccessible folders',async()=>{
 const calls=[];
 const root={id:FOLDER,mimeType:'application/vnd.google-apps.folder',trashed:false,capabilities:{canListChildren:true}};
 let data=root;
 const drive=createResourceDrive({folderId:FOLDER,request:async options=>{calls.push(options);return {data};}});
 await drive.checkAccess();
 assert.equal(calls.length,1);
 assert.equal(calls[0].method,'GET');
 assert.ok(calls[0].url.endsWith('/'+FOLDER));
 for(const invalid of [{...root,trashed:true},{...root,id:OTHER},{...root,mimeType:'image/png'},{...root,capabilities:{canListChildren:false}}]){
  data=invalid;await assert.rejects(drive.checkAccess(),{status:503});
 }
});

test('video poster warming is cached by version, rechecks ancestry, and skips large sources',async()=>{
 const {createPreviewCache}=require('../src/data/resource-preview-cache');
 const {MAX_POSTER_SOURCE}=require('../src/video/video-poster');
 const meta={id:FILE,name:'Recording.mp4',mimeType:'video/mp4',size:'5',md5Checksum:'a'.repeat(32),version:'1',parents:[FOLDER]};
 let media=0,generated=0,optimizations=0;
 const drive=createResourceDrive({previewCache:createPreviewCache({optimize:async()=>{optimizations++;return null;}}),
  videoPoster:async (source,download)=>{
   generated++;
   const stream=await download();for await(const _ of stream){}
   return Buffer.from([255,216,255,217]);
  },
  request:async opts=>{
   if(opts.params?.q)return {data:{files:[]}};
   if(opts.params?.alt==='media'){media++;return {data:Readable.from([Buffer.from('video')])};}
   if(opts.url.endsWith('/'+FILE))return {data:{...meta}};
   throw Object.assign(Error('not found'),{response:{status:404}});
  }});
 await drive.warmPreview(FILE);
 const first=await drive.thumbnail(FILE);assert.equal(first.mimeType,'image/jpeg');
 await drive.thumbnail(FILE);assert.equal(media,1);assert.equal(generated,1);
 meta.version='2';await drive.thumbnail(FILE);assert.equal(media,2);
 meta.parents=[OTHER];await assert.rejects(drive.thumbnail(FILE),{status:404});assert.equal(media,2);
 meta.parents=[FOLDER];meta.version='3';meta.size=String(MAX_POSTER_SOURCE+1);
 await drive.warmPreview(FILE);await assert.rejects(drive.thumbnail(FILE),{status:404});
 assert.equal(media,2);assert.equal(optimizations,0);
});

test('an actual video poster decode failure backs off without suppressing a later prepared poster',async()=>{
 const meta={id:FILE,name:'Recording.mp4',mimeType:'video/mp4',size:'5',md5Checksum:'a'.repeat(32),version:'1',parents:[FOLDER]};
 let calls=0,prepared=false,busy=true;
 const drive=createResourceDrive({
  videoPoster:async()=>{
   calls++;
   if(busy)throw Object.assign(Error('busy'),{status:503});
   return null;
  },
  request:async opts=>{
   if(opts.params?.q)return {data:{files:prepared?[{id:OTHER,name:previewAssetName(FILE,meta.md5Checksum,'jpg'),
    mimeType:'image/jpeg',size:'4',parents:[FOLDER]}]:[]}};
   if(opts.params?.alt==='media')return {data:Readable.from([Buffer.from('JPEG')]),headers:new Headers({'Content-Type':'image/jpeg'})};
   if(opts.url.endsWith('/'+FILE))return {data:{...meta}};
   throw Error('Unexpected lookup');
  }});
 await assert.rejects(drive.thumbnail(FILE),{status:503});
 busy=false;
 await assert.rejects(drive.thumbnail(FILE),{status:404});
 await assert.rejects(drive.thumbnail(FILE),{status:404});
 assert.equal(calls,2,'only a completed failed decode is cooled down');
 meta.md5Checksum='b'.repeat(32);
 await assert.rejects(drive.thumbnail(FILE),{status:404});
 assert.equal(calls,3,'changed bytes immediately allow another attempt');
 prepared=true;
 assert.equal((await drive.thumbnail(FILE)).mimeType,'image/jpeg');
 assert.equal(calls,3);
});

test('preview synthetic resource drive supports browsing, previewing, uploading, renaming and trashing',async t=>{
 const {createPreviewResourceDrive}=require('../src/data/preview-resources');
 const os=require('node:os'),path=require('node:path'),fs=require('node:fs');
 const drive=createPreviewResourceDrive({scope:'member'});
 assert.equal(drive.enabled(),true);
 const root=await drive.browse();
 assert.ok(root.files.some(f=>f.folder&&f.name==='Onboarding Guides'));
 const scanned=await drive.scanResourceFiles();
 assert.ok(Array.isArray(scanned)&&scanned.every(f=>f.id&&f.createdTime));
 const handbook=root.files.find(f=>!f.folder&&f.name.endsWith('.txt'));
 const dl=await drive.download(handbook.id,{preview:true});
 const chunks=[];for await(const c of dl.stream)chunks.push(c);
 assert.ok(Buffer.concat(chunks).toString('utf8').includes('Preview'));

 const tmpFile=path.join(os.tmpdir(),`preview-upload-${Date.now()}.txt`);
 fs.writeFileSync(tmpFile,'Sample preview upload');
 t.after(()=>fs.rmSync(tmpFile,{force:true}));
 const uploaded=await drive.upload({name:'Notes.txt',filePath:tmpFile});
 assert.equal(uploaded.name,'Notes.txt');
 const renamed=await drive.rename(uploaded.id,'Updated Notes.txt');
 assert.equal(renamed.name,'Updated Notes.txt');
 await drive.trash(uploaded.id);
 await assert.rejects(drive.locate(uploaded.id),{status:404});
});
