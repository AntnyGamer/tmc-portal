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
 assert.ok(raw.length>0&&raw.length<1000*800*4&&raw.length%4===0,'Decoded thumbnail has fewer pixels than the original');
 assert.ok(raw[3]>100&&raw[3]<150,'alpha must survive the thumbnail conversion');
 assert.equal(await optimizeImage(Buffer.from('invalid image'),'image/png'),null);
});

test('background warming cannot evict previews actively used by members',async()=>{
 const cache=createPreviewCache({maxEntries:2,maxBytes:8});
 let calls=0;
 const load=(key,warm=false)=>cache.load(key,async()=>{calls++;return source(key);},{warm});
 await load('aaa');await load('bbb');
 await load('ccc',true);
 assert.equal(calls,2,'do not fetch a background resource when all capacity is occupied by interactive previews');
 await load('aaa');await load('bbb');
 assert.equal(calls,2);
});

test('PDFs without Drive thumbnails can use generated first pages without duplicating the PDF download',async()=>{
 const root='testFolder00001',id='resourceFile001';
 let downloads=0,renders=0;
 const drive=createResourceDrive({folderId:root,previewCache:createPreviewCache(),pdfThumbnail:async bytes=>{
  renders++;assert.equal(bytes.toString(),'%PDF-1.4 test');return Buffer.from([255,216,255,217]);
 },request:async opts=>{
  if(opts.params?.alt==='media'){downloads++;return {data:Readable.from([Buffer.from('%PDF-1.4 test')])};}
  const file={id,name:'handbook.pdf',mimeType:'application/pdf',size:13,parents:[root],version:'1'};
  return {data:opts.params?.q?{files:[file]}:file};
 }});
 const listing=await drive.browse();
 assert.equal(listing.files[0].hasThumbnail,true);
 await drive.warmPreview(id);
 const first=await drive.thumbnail(id);
 assert.equal(first.mimeType,'image/jpeg');
 assert.deepEqual(await read(first),Buffer.from([255,216,255,217]));
 assert.equal(downloads,1);assert.equal(renders,1);
 assert.equal((await read(await drive.download(id,{preview:true}))).toString(),'%PDF-1.4 test');
 assert.equal(downloads,1);
});

test('real PDF thumbnail rendering creates a bounded image and rejects non-PDF input',async t=>{
 const {available,renderPdfThumbnail}=require('../src/data/pdf-thumbnail');
 if(!available){t.skip('Poppler or Linux resource limiter unavailable');return;}
 const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R >>','<< /Length 19 >>\nstream\n0 0 100 100 re f\nendstream'];
 let pdf='%PDF-1.4\n';const offsets=[];
 for(const [index,object] of objects.entries()){offsets.push(pdf.length);pdf+=(index+1)+' 0 obj\n'+object+'\nendobj\n';}
 const xref=pdf.length;
 pdf+='xref\n0 5\n0000000000 65535 f \n'+offsets.map(x=>String(x).padStart(10,'0')+' 00000 n \n').join('')+
  'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n';
 const result=await renderPdfThumbnail(Buffer.from(pdf));
 assert.ok(result?.length>0&&result.length<=512*1024);
 assert.deepEqual([...result.subarray(0,2)],[255,216]);
 assert.equal(await renderPdfThumbnail(Buffer.from('not a PDF')),null);
});

test('nested background preview reads do not promote content into the interactive cache',async()=>{
 const cache=createPreviewCache({maxEntries:2,maxBytes:8});
 const readKey=(key,options)=>cache.load(key,async()=>source(key),options);
 await readKey('aaa');
 await readKey('bbb',{warm:true});
 assert.equal((await read(await readKey('bbb',{background:true}))).toString(),'bbb');
 await readKey('ccc',{warm:true});
 let loads=0;
 await cache.load('aaa',async()=>{loads++;return source('aaa');});
 await cache.load('ccc',async()=>{loads++;return source('ccc');});
 assert.equal(loads,0);
});

test('an interactive read joining a warm fill promotes the result before cache eviction',async()=>{
 const cache=createPreviewCache({maxEntries:2,maxBytes:8});
 await cache.load('aaa',async()=>source('aaa'),{warm:true});
 await cache.load('bbb',async()=>source('bbb'));
 let release;
 const warm=cache.load('ccc',async()=>{
  await new Promise(resolve=>{release=resolve;});
  return source('ccc');
 },{warm:true});
 const foreground=cache.load('ccc',async()=>{assert.fail('duplicate download');});
 // While the fill is in progress, the old warm entry becomes interactive,
 // so the finishing foreground result must still be retained.
 await cache.load('aaa',async()=>{assert.fail('missing warm entry');});
 release();
 await warm;
 assert.equal((await read(await foreground)).toString(),'ccc');
 await cache.load('ccc',async()=>{assert.fail('foreground result was not retained');});
});

test('oversized background exports stop early, avoid repeated warming and remain streamable',async()=>{
 let now=0,loads=0,chunks=0,closed=false;
 const cache=createPreviewCache({maxBytes:8,now:()=>now});
 const load=async()=>{
  loads++;
  return {mimeType:'application/pdf',maxBytes:100,stream:Readable.from((async function*(){
   try{for(let i=0;i<20;i++){chunks++;yield Buffer.from('abc');}}
   finally{closed=true;}
  })())};
 };
 await cache.load('file-version-1',load,{warm:true});
 assert.ok(chunks<20,'a large export must not be fully consumed for a cache fill');
 assert.ok(closed,'early exit closes the provider stream');
 await cache.load('file-version-1',load,{warm:true});
 assert.equal(loads,1);
 assert.equal((await read(await cache.load('file-version-1',load))).length,60);
 assert.equal(loads,2,'an interactive request still streams the entire export');
 await cache.load('file-version-2',load,{warm:true});
 assert.equal(loads,3,'a changed Drive version can be warmed again');
 now=6*60*60_000+1;
 await cache.load('file-version-1',load,{warm:true});
 assert.equal(loads,4,'the oversized-source cooldown eventually expires');
});

test('an interactive request joining an oversized warm export keeps the full response',async()=>{
 const cache=createPreviewCache({maxBytes:8});
 let release;
 const warm=cache.load('oversized',async()=>{
  await new Promise(resolve=>{release=resolve;});
  return source('complete export');
 },{warm:true});
 const foreground=cache.load('oversized',async()=>{assert.fail('duplicate export');});
 release();
 await warm;
 assert.equal((await read(await foreground)).toString(),'complete export');
});
