'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {mkdtemp,readFile,rm}=require('node:fs/promises');
const {join}=require('node:path');
const {tmpdir}=require('node:os');
const {Readable}=require('node:stream');
const {available,renderVideoPoster,canRenderPoster,MAX_POSTER_SOURCE}=require('../src/video/video-poster');

test('standalone video poster decodes a seekable MP4 with a trailing movie index',{skip:!available},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'poster-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'video.mp4');
 execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=red:s=640x360:d=0.2',
  '-c:v','libx264','-threads','1',file]);
 const bytes=await readFile(file),meta={mimeType:'video/mp4',size:bytes.length,md5Checksum:createHash('md5').update(bytes).digest('hex')};
 assert.ok(bytes.indexOf('moov')>bytes.indexOf('mdat'));
 const result=await renderVideoPoster(meta,()=>Readable.from([bytes]));
 assert.equal(result?.subarray(0,2).toString('hex'),'ffd8');
 assert.ok(result.length<512*1024);
 assert.equal(await renderVideoPoster({...meta,md5Checksum:'0'.repeat(32)},()=>Readable.from([bytes])),null);
});

test('video poster rejects oversized or unsupported sources and never starts concurrent downloads',{skip:!available},async()=>{
 const meta={mimeType:'video/mp4',size:1,md5Checksum:'0'.repeat(32)};
 assert.equal(canRenderPoster({...meta,size:MAX_POSTER_SOURCE+1}),false);
 assert.equal(canRenderPoster({...meta,mimeType:'video/avi'}),false);
 const forbidden=()=>{throw Error('Must not download');};
 assert.equal(await renderVideoPoster({...meta,size:MAX_POSTER_SOURCE+1},forbidden),null);
 let release;
 const pending=renderVideoPoster(meta,()=>new Promise(resolve=>{release=()=>resolve(Readable.from([Buffer.from('x')]));}));
 await assert.rejects(renderVideoPoster(meta,forbidden),{status:503});
 while(!release)await new Promise(resolve=>setImmediate(resolve));
 release();assert.equal(await pending,null);
 await assert.rejects(renderVideoPoster(meta,()=>Readable.from([Buffer.from('xx')])),/changed/);
 assert.equal(await renderVideoPoster(meta,()=>Readable.from([Buffer.from('x')])),null);
});

test('video poster supports MOV and WebM and safely rejects malformed video',{skip:!available},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'poster-formats-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 for(const [ext,mimeType,codec] of [['mov','video/quicktime','libx264'],['webm','video/webm','libvpx-vp9']]){
  const file=join(dir,'video.'+ext);
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c=blue:s=320x180:d=0.2',
   '-c:v',codec,'-threads','1',file]);
  const bytes=await readFile(file);
  const meta={mimeType,size:bytes.length,md5Checksum:createHash('md5').update(bytes).digest('hex')};
  const poster=await renderVideoPoster(meta,()=>Readable.from([bytes]));
  assert.equal(poster?.subarray(0,2).toString('hex'),'ffd8',ext);
 }
 const bytes=Buffer.from('not a video');
 assert.equal(await renderVideoPoster({mimeType:'video/mp4',size:bytes.length,md5Checksum:createHash('md5').update(bytes).digest('hex')},
  ()=>Readable.from([bytes])),null);
});
