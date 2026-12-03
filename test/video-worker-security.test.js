'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const worker=import('../video-worker/index.mjs');
const id='1saPzq4v1GdKX6T23bYT';
const env={PORTAL_ORIGIN:'https://portal.example',VIDEO_WORKER_SHARED_SECRET:'a'.repeat(64)};
const url='https://video.example/video/'+id+'?ticket=opaque-test&mode=watch';
const grant={accessToken:'private-google-token',size:1024*1024*1024,mimeType:'video/mp4',name:'Community.mp4'};
const json=(body,status=200)=>new Response(JSON.stringify(body),{status});
function stub(t,media,authorize=()=>json(grant)){
 const calls=[];
 t.mock.method(global,'fetch',async(input,opts)=>{
  calls.push({input,opts});
  return input.includes('/api/internal/video-authorize')?authorize(input,opts):media(input,opts);
 });
 return calls;
}

test('health reports configuration without accessing the broker or private media',async t=>{
 const {handle}=await worker;
 const calls=stub(t,()=>assert.fail('Unexpected media request'),()=>assert.fail('Unexpected broker request'));
 const health='https://video.example/health';
 const {PORTAL_ORIGIN,...rest}=env;
 for(const config of [env,{...rest,RENDER_ORIGIN:PORTAL_ORIGIN},{...env,RENDER_ORIGIN:'https://old.example'}]){
  const result=await handle(new Request(health),config);
  assert.equal(result.status,200);
  assert.equal(await result.text(),'{"ok":true}');
  assert.equal(result.headers.get('content-type'),'application/json; charset=utf-8');
  assert.match(result.headers.get('cache-control'),/no-store/);
  const head=await handle(new Request(health,{method:'HEAD'}),config);
  assert.equal(head.status,200);
  assert.equal(head.body,null);
 }
 for(const config of [{},{...rest,PORTAL_ORIGIN:'http://portal.example'},{...env,VIDEO_WORKER_SHARED_SECRET:'short'},{...env,VIDEO_WORKER_SHARED_SECRET:undefined},{...env,PORTAL_ORIGIN:'invalid',RENDER_ORIGIN:PORTAL_ORIGIN}]){
  const result=await handle(new Request(health),config);
  assert.equal(result.status,503);
  assert.equal(await result.text(),'{"ok":false}');
  const head=await handle(new Request(health,{method:'HEAD'}),config);
  assert.equal(head.status,503);
  assert.equal(head.body,null);
 }
 const root=await handle(new Request('https://video.example/'),env);
 assert.equal(root.status,400);
 assert.equal(await root.text(),'Invalid video link.');
 assert.equal((await handle(new Request(health,{method:'POST'}),env)).status,405);
 assert.equal((await handle(new Request(health+'/extra'),env)).status,400);
 assert.equal(calls.length,0);
});

test('single ranges retain complete suffix metadata, clamp endpoints, and reject unsafe numbers',async()=>{
 const {parseRange}=await worker,size=grant.size;
 assert.deepEqual(parseRange('bytes=-16777216',size),{start:size-16777216,end:size-1,partial:true});
 assert.deepEqual(parseRange('bytes=0-2000',1000),{start:0,end:999,partial:true});
 assert.deepEqual(parseRange('bytes=-2000',1000),{start:0,end:999,partial:true});
 for(const value of ['bytes=1000-','bytes=0-1,4-5','bytes=-0','bytes=200-100','bytes=9007199254740992-','items=0-1','bytes=NaN-'])
  assert.equal(parseRange(value,1000),null,value);
 for(const size of [0,-1,NaN,Infinity,1.5])assert.equal(parseRange(null,size),null);
});

test('full watch GETs return 200 and HEAD ignores Range without transferring media',async t=>{
 const {handle}=await worker;
 const calls=stub(t,()=>new Response('video'));
 const response=await handle(new Request(url),env);
 assert.equal(response.status,200);
 assert.equal(response.headers.get('content-range'),null);
 assert.equal(response.headers.get('content-length'),String(grant.size));
 await response.body.cancel();
 const before=calls.length;
 const head=await handle(new Request(url,{method:'HEAD',headers:{Range:'malformed'}}),env);
 assert.equal(head.status,200);
 assert.equal(head.headers.get('content-length'),String(grant.size));
 assert.equal(head.body,null);
 assert.equal(calls.length,before+1);
 assert.equal(calls[1].opts.headers.Range,undefined);
});

test('portal origin takes precedence and legacy origin still works',async t=>{
 const {handle}=await worker;
 const calls=stub(t,()=>new Response('video'));
 const {PORTAL_ORIGIN,...rest}=env;
 for(const config of [{...rest,RENDER_ORIGIN:PORTAL_ORIGIN},{...env,RENDER_ORIGIN:'https://old.example'}]){
  const result=await handle(new Request(url,{method:'HEAD'}),config);
  assert.equal(result.status,200);
 }
 assert.deepEqual(calls.map(call=>call.input),Array(2).fill(PORTAL_ORIGIN+'/api/internal/video-authorize'));
 assert.equal((await handle(new Request(url),{...rest,PORTAL_ORIGIN:'invalid',RENDER_ORIGIN:PORTAL_ORIGIN})).status,503);
 assert.equal(calls.length,2);
});

test('If-Range falls back to a full response instead of corrupting a resumed file',async t=>{
 const {handle}=await worker;
 const calls=stub(t,()=>new Response('current version'));
 const response=await handle(new Request(url,{headers:{Range:'bytes=100-200','If-Range':'"old-version"'}}),env);
 assert.equal(response.status,200);
 assert.equal(calls[1].opts.headers.Range,undefined);
 await response.body.cancel();
});

test('every subsequent seek, resume, and HEAD reauthorizes and stops on revocation',async t=>{
 const {handle}=await worker;
 let allowed=true,media=0,checks=0;
 stub(t,()=>{media++;return new Response('video');},()=>{checks++;return allowed?json(grant):json({error:'revoked'},403);});
 const first=await handle(new Request(url),env);
 assert.equal(first.status,200);await first.body.cancel();
 allowed=false;
 for(const request of [new Request(url,{headers:{Range:'bytes=100-'}}),new Request(url.replace('watch','download'),{headers:{Range:'bytes=100-'}}),new Request(url,{method:'HEAD'})])
  assert.equal((await handle(request,env)).status,403);
 assert.equal(checks,4);assert.equal(media,1);
});

test('invalid methods, paths and ranges never fetch private data',async t=>{
 const {handle}=await worker;
 const calls=stub(t,()=>assert.fail('Unexpected media request'),()=>assert.fail('Unexpected broker request'));
 for(const [request,status] of [
  [new Request(url,{method:'POST'}),405],
  [new Request(url+'&foo=x'),400],
  [new Request(url.replace('/video/','/other/')),400],
  [new Request(url,{headers:{Range:'bytes=0-1,4-5'}}),416]
 ])assert.equal((await handle(request,env)).status,status);
 assert.equal((await handle(new Request(url),{PORTAL_ORIGIN:env.PORTAL_ORIGIN})).status,503);
 assert.equal(calls.length,0);
});

test('unsatisfiable ranges return the authorized size and never fetch media',async t=>{
 const {handle}=await worker;
 stub(t,()=>assert.fail('Unexpected media request'));
 const response=await handle(new Request(url,{headers:{Range:'bytes='+grant.size+'-'}}),env);
 assert.equal(response.status,416);
 assert.equal(response.headers.get('content-range'),'bytes */'+grant.size);
});

test('broker errors, redirects and malformed grants fail closed with generic messages',async t=>{
 const {handle}=await worker;
 let broker;
 stub(t,()=>assert.fail('Unexpected media request'),()=>broker());
 for(const [result,status] of [
  [()=>json({secret:grant.accessToken},401),403],
  [()=>json({secret:grant.accessToken},404),404],
  [()=>json({secret:grant.accessToken},415),415],
  [()=>json({secret:grant.accessToken},429),429],
  [()=>new Response(null,{status:302,headers:{Location:'https://evil.example'}}),503],
  [()=>new Response('not json'),502],
  [()=>json(null),502],
  [()=>json({...grant,mimeType:'text/html'}),502],
  [()=>json({...grant,size:0}),502],
  [()=>{throw Error('private '+grant.accessToken);},503]
 ]){
  broker=result;
  const response=await handle(new Request(url),env);
  assert.equal(response.status,status);
  assert.ok(!(await response.text()).includes(grant.accessToken));
 }
});

test('Drive redirects, errors, changed sizes and encoded or incorrect ranges are rejected and cancelled',async t=>{
 const {handle}=await worker;
 let makeMedia,cancelled=0;
 stub(t,()=>makeMedia());
 const body=()=>new ReadableStream({cancel(){cancelled++;}});
 for(const [status,headers,expected] of [
  [302,{Location:'https://evil.example'},502],[401,{},502],[403,{},502],[404,{},404],[429,{},429],
  [200,{},502],[206,{'Content-Range':'bytes 0-99/'+grant.size},502],
  [206,{'Content-Range':'bytes 100-200/'+grant.size,'Content-Length':'100'},502],
  [206,{'Content-Range':'bytes 100-200/'+grant.size,'Content-Encoding':'gzip'},502]
 ]){
  makeMedia=()=>new Response(body(),{status,headers});
  const response=await handle(new Request(url,{headers:{Range:'bytes=100-200'}}),env);
  assert.equal(response.status,expected);
  assert.equal(response.headers.get('location'),null);
 }
 assert.equal(cancelled,9);
});

test('download headers encode filenames safely and strip all upstream secrets',async t=>{
 const {handle}=await worker;
 stub(t,()=>new Response('video',{headers:{'Set-Cookie':'secret=private','Location':'https://private.example','X-Google-Token':grant.accessToken}}),
  ()=>json({...grant,name:"Member's (video) \uD800\r\n.mp4"}));
 const response=await handle(new Request(url.replace('watch','download')),env);
 assert.equal(response.status,200);
 assert.match(response.headers.get('content-disposition'),/^attachment;.*Member%27s%20%28video%29/);
 for(const header of ['Set-Cookie','Location','X-Google-Token','Authorization'])assert.equal(response.headers.get(header),null);
 await response.body.cancel();
});

test('client cancellation and upstream interruption propagate without buffering',async t=>{
 const {handle}=await worker;
 let cancelled=false,interrupt=false;
 const controller=new AbortController();
 const calls=stub(t,()=>new Response(new ReadableStream({
  cancel(){cancelled=true;},pull(c){if(interrupt)c.error(Error('connection interrupted'));}
 })));
 const response=await handle(new Request(url,{signal:controller.signal}),env);
 await response.body.cancel();
 assert.equal(cancelled,true);
 controller.abort();
 assert.equal(calls[0].opts.signal.aborted,true);
 assert.equal(calls[1].opts.signal.aborted,true);
 interrupt=true;
 const interrupted=await handle(new Request(url),env);
 await assert.rejects(interrupted.arrayBuffer(),/connection interrupted/);
});

test('a generated 1 GiB download preserves every byte and checksum in a streaming consumer',async t=>{
 const {handle}=await worker,size=grant.size,chunk=new Uint8Array(1024*1024).fill(97);
 const expected=createHash('sha256');
 for(let i=0;i<1024;i++)expected.update(chunk);
 let produced=0;
 const calls=stub(t,()=>new Response(new ReadableStream({pull(controller){
  if(produced===size){controller.close();return;}
  produced+=chunk.length;controller.enqueue(chunk);
 }}),{headers:{'Content-Length':String(size)}}));
 const response=await handle(new Request(url.replace('watch','download')),env);
 assert.equal(response.status,200);
 assert.equal(response.headers.get('content-length'),String(size));
 assert.equal(calls[1].opts.headers.Authorization,'Bearer '+grant.accessToken);
 const received=createHash('sha256');let count=0;
 for await(const part of response.body){received.update(part);count+=part.length;}
 assert.equal(count,size);
 assert.equal(received.digest('hex'),expected.digest('hex'));
});

test('Cloudflare fixed-length streaming path copies exact range bytes',async t=>{
 const {handle}=await worker;
 const previous=globalThis.FixedLengthStream,observed=[];
 globalThis.FixedLengthStream=class {
  constructor(length){
   observed.push(length);
   const stream=new TransformStream();
   this.readable=stream.readable;
   this.writable=stream.writable;
  }
 };
 t.after(()=>{
  if(previous===undefined)delete globalThis.FixedLengthStream;
  else globalThis.FixedLengthStream=previous;
 });
 stub(t,()=>new Response(new Uint8Array([1,2,3]),{
  status:206,headers:{'Content-Range':'bytes 0-2/3','Content-Length':'3'}
 }),()=>json({...grant,size:3}));
 const response=await handle(new Request(url,{headers:{Range:'bytes=0-2'}}),env);
 assert.equal(response.status,206);
 assert.equal(response.headers.get('content-range'),'bytes 0-2/3');
 assert.equal(response.headers.get('cache-control'),'private, no-store, max-age=0');
 assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[1,2,3]);
 assert.deepEqual(observed,[3]);
});

test('Googleusercontent redirects can stream but never receive the Google bearer',async t=>{
 const {handle}=await worker,seen=[];
 stub(t,(input,opts)=>{
  seen.push({input,opts});
  if(input.startsWith('https://www.googleapis.com/'))
   return new Response(null,{status:302,headers:{Location:'https://r3---sn.googleusercontent.com/private-media'}});
  return new Response(new Uint8Array([4,5,6]),{
   status:206,headers:{'Content-Range':'bytes 100-102/103','Content-Length':'3'}
  });
 },()=>json({...grant,size:103}));
 const response=await handle(new Request(url,{headers:{Range:'bytes=100-'}}),env);
 assert.equal(response.status,206);
 assert.equal(response.headers.get('content-range'),'bytes 100-102/103');
 assert.deepEqual([...new Uint8Array(await response.arrayBuffer())],[4,5,6]);
 assert.equal(seen.length,2);
 assert.equal(seen[0].opts.headers.Authorization,'Bearer '+grant.accessToken);
 assert.equal(seen[1].opts.headers.Authorization,undefined);
 assert.equal(seen[0].opts.headers.Range,'bytes=100-102');
 assert.equal(seen[1].opts.headers.Range,'bytes=100-102');
 assert.equal(response.headers.get('location'),null);
});
