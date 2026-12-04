'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {execFileSync}=require('node:child_process');
const {createPreviewCache,optimizeImage}=require('../src/data/resource-preview-cache');
const {createResourceDrive}=require('../src/data/drive-resources');
const source=(bytes,mimeType='application/pdf')=>({stream:Readable.from([Buffer.from(bytes)]),maxBytes:1024**2,mimeType,name:'Resource'});
const read=async file=>Buffer.concat(await Array.fromAsync(file.stream));

test('bounded preview cache coalesces concurrent loads, expires and evicts least recently used entries',async()=>{
 let now=0,loads=0;
 const cache=createPreviewCache({now:()=>now,ttlMs:100,maxEntries:2,maxBytes:8});
 const load=key=>cache.load(key,async()=>{loads++;return source(key);});
 const [a,b]=await Promise.all([load('aaa'),load('aaa')]);
 assert.equal((await read(a)).toString(),'aaa');
 assert.equal((await read(b)).toString(),'aaa');
 assert.equal(loads,1);
 await load('bbb');await load('aaa');await load('ccc');
 assert.equal(loads,3);
 await load('bbb');assert.equal(loads,4,'least recently used entry was evicted');
 now=101;await load('bbb');assert.equal(loads,5,'expired entry must be fetched again');
});

test('busy preview cache keeps interactive streaming available and skips extra background work',async()=>{
 const cache=createPreviewCache({maxConcurrent:1});
 let release;const gate=new Promise(resolve=>{release=resolve;});
 const busy=cache.load('first',async()=>{await gate;return source('first');});
 let loads=0;
 assert.equal(await cache.load('second',async()=>{loads++;return source('second');},{warm:true}),null);
 const fallback=await cache.load('second',async()=>{loads++;return source('second');});
 assert.equal((await read(fallback)).toString(),'second');assert.equal(loads,1);
 release();await busy;
});

test('Drive cache warms PDF, rechecks live ancestry on every hit, invalidates changed content and never changes downloads',async()=>{
 const root='testFolder00001',id='resourceFile001';
 let parent=root,version='1',downloads=0,metaReads=0;
 const drive=createResourceDrive({folderId:root,previewCache:createPreviewCache(),request:async opts=>{
  if(opts.params?.alt==='media'){downloads++;return {data:Readable.from([Buffer.from('pdf-version-'+version)])};}
  if(opts.url.endsWith('/'+id)){
   metaReads++;return {data:{id,name:'handbook.pdf',mimeType:'application/pdf',size:20,parents:[parent],version}};
  }
  return {data:{id:parent,mimeType:'application/vnd.google-apps.folder',parents:['unrelatedRoot000'],trashed:true}};
 }});
 await drive.warmPreview(id);
 assert.equal(downloads,1);
 assert.equal((await read(await drive.download(id,{preview:true}))).toString(),'pdf-version-1');
 assert.equal(downloads,1);
 assert.equal(metaReads,2);
 version='2';
 assert.equal((await read(await drive.download(id,{preview:true}))).toString(),'pdf-version-2');
 assert.equal(downloads,2);
 await drive.download(id);
 assert.equal(downloads,3,'downloads bypass the preview cache');
 parent='outsideFolder001';
 await assert.rejects(drive.download(id,{preview:true}),{status:404});
 assert.equal(downloads,3,'a cached private file is never returned after it moves outside the folder');
});

test('real image optimization generates smaller WebP thumbnails while preserving transparency',async t=>{
 try{execFileSync('ffmpeg',['-version'],{stdio:'ignore'});}catch{t.skip('FFmpeg unavailable');return;}
 const png=execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc=size=1000x800:rate=1',
  '-vf','format=rgba,colorchannelmixer=aa=0.5','-frames:v','1','-threads','1','-f','image2pipe','-c:v','png','pipe:1']);
 const result=await optimizeImage(png,'image/png');
 assert.equal(result?.mimeType,'image/webp');
 assert.ok(result.bytes.length<png.length);
 const raw=execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-i','pipe:0','-frames:v','1','-f','rawvideo','-pix_fmt','rgba','pipe:1'],{input:result.bytes});
 assert.equal(raw.length,480*384*4);
 assert.ok(raw[3]>100&&raw[3]<150,'alpha must survive the thumbnail conversion');
 assert.equal(await optimizeImage(Buffer.from('invalid image'),'image/png'),null);
});
