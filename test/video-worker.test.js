'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const worker=import('../video-worker/index.mjs');
const id='1saPzq4v1GdKX6T23bYT';
const env={RENDER_ORIGIN:'https://tmc-leadership-portal.onrender.com',VIDEO_WORKER_SHARED_SECRET:'a'.repeat(64)};
const url='https://video.example.workers.dev/video/'+id+'?ticket=opaque-test&mode=watch';
test('worker range selection preserves full playback and rejects invalid ranges',async()=>{
 const {parseRange}=await worker;
 assert.deepEqual(parseRange(null,1024*1024*1024,true),{start:0,end:1024*1024*1024-1,partial:false});
 assert.deepEqual(parseRange('bytes=100-200',1000,true),{start:100,end:200,partial:true});
 assert.deepEqual(parseRange('bytes=-200',1000,true),{start:800,end:999,partial:true});
 assert.equal(parseRange('bytes=1000-',1000,true),null);
 assert.equal(parseRange('bytes=0-1,4-5',1000,true),null);
 assert.deepEqual(parseRange(null,1024*1024*1024,false),{start:0,end:1024*1024*1024-1,partial:false});
});
test('worker streams full downloads and range seeks without disclosing Google tokens',async()=>{
 const {handle}=await worker;
 const previous=global.fetch;
 const calls=[];
 global.fetch=async(input,opts)=>{
  calls.push({input,opts});
  if(input.includes('/api/internal/video-authorize'))
   return new Response(JSON.stringify({accessToken:'private-google-token',size:1024*1024*1024,mimeType:'video/mp4',name:'Community.mp4'}),{status:200});
  const range=opts.headers.Range;
  if(range){
   const [start,end]=range.slice(6).split('-').map(Number);
   return new Response(new Uint8Array([1,2,3]),{status:206,headers:{'Content-Range':'bytes '+start+'-'+end+'/'+(1024*1024*1024)}});
  }
  return new Response(new Uint8Array([1,2,3]),{status:200});
 };
 try{
  const watch=await handle(new Request(url,{headers:{Range:'bytes=100-'}}),env);
  assert.equal(watch.status,206);
  assert.equal(watch.headers.get('content-range'),'bytes 100-1073741823/1073741824');
  assert.equal(calls[1].opts.headers.Range,'bytes=100-1073741823');
  assert.equal(watch.headers.get('cache-control'),'private, no-store, max-age=0');
  const download=await handle(new Request(url.replace('mode=watch','mode=download')),env);
  assert.equal(download.status,200);
  assert.match(download.headers.get('content-disposition'),/^attachment/);
  assert.equal(calls[3].opts.headers.Authorization,'Bearer private-google-token');
  assert.equal(download.headers.get('content-length'),'1073741824');
  assert.equal((await download.arrayBuffer()).byteLength,3);
 }finally{global.fetch=previous;}
});
test('worker rejects unconfigured requests and does not fetch any media',async()=>{
 const {handle}=await worker;
 const original=global.fetch;
 global.fetch=async()=>{throw Error('Should not fetch');};
 try{
  const r=await handle(new Request(url),{RENDER_ORIGIN:env.RENDER_ORIGIN});
  assert.equal(r.status,503);
  const bad=await handle(new Request(url+'&foo=x'),env);
  assert.equal(bad.status,400);
 }finally{global.fetch=original;}
});
