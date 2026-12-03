const BASE_HEADERS={
 'Cache-Control':'private, no-store, max-age=0',
 'Referrer-Policy':'no-referrer',
 'X-Content-Type-Options':'nosniff',
 'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
 'X-Frame-Options':'DENY',
 'Accept-Ranges':'bytes'
};
const response=(message,status,extra={})=>new Response(message,{status,headers:{...BASE_HEADERS,...extra,'Content-Type':'text/plain; charset=utf-8'}});

const RANGE_SYNTAX=/^bytes=(?:\d+-\d*|-\d+)$/;
function parseRange(value,size){
 if(value&&!RANGE_SYNTAX.test(value))return null;
 if(!Number.isSafeInteger(size)||size<1)return null;
 let start=0,end=size-1;
 if(value){
  const span=value.slice(6);
  if(span.startsWith('-')){
   const count=Number(span.slice(1));
   if(!Number.isSafeInteger(count)||count<1)return null;
   start=Math.max(size-count,0);
  }else{
   const [first,last]=span.split('-');
   start=Number(first);
   if(!Number.isSafeInteger(start)||start>=size)return null;
   if(last!==''){
    end=Number(last);
    if(!Number.isSafeInteger(end)||end<start)return null;
    end=Math.min(end,size-1);
   }
  }
 }
 // Honor the complete requested range, including suffixes used to read MP4
 // metadata. Artificial chunk caps can stall native players and multiply
 // portal/Drive authorization traffic. A request without Range is a full 200.
 return {start,end,partial:Boolean(value)};
}
function filenameHeader(name,mode){
 const safe=String(name||'video').replace(/[\u0000-\u001f\u007f]/g,'').slice(0,160).toWellFormed();
 return (mode==='download'?'attachment':'inline')+"; filename*=UTF-8''"+
  encodeURIComponent(safe).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
}
function origin(raw){
 try{
  const url=new URL(raw);
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/'?url.origin:null;
 }catch{return null;}
}
function configuredOrigin(env){
 const base=origin(env.PORTAL_ORIGIN??env.RENDER_ORIGIN);
 return base&&typeof env.VIDEO_WORKER_SHARED_SECRET==='string'&&env.VIDEO_WORKER_SHARED_SECRET.length>=32?base:null;
}
async function handle(request,env){
 if(!['GET','HEAD'].includes(request.method))return response('Method not allowed.',405,{'Allow':'GET, HEAD'});
 const url=new URL(request.url);
 if(url.pathname==='/health'){
  const ok=Boolean(configuredOrigin(env));
  return new Response(request.method==='HEAD'?null:JSON.stringify({ok}),{
   status:ok?200:503,
   headers:{...BASE_HEADERS,'Content-Type':'application/json; charset=utf-8'}
  });
 }
 const match=/^\/video\/([A-Za-z0-9_-]{10,120})$/.exec(url.pathname);
 const ticket=url.searchParams.get('ticket');
 const mode=url.searchParams.get('mode');
 if(!match||!ticket||ticket.length>2000||!['watch','download'].includes(mode)||url.searchParams.size!==2)
  return response('Invalid video link.',400);
 const base=configuredOrigin(env);
 if(!base)return response('Video streaming is not configured.',503);
 // Range applies only to GET. Without a matching validator, If-Range must
 // fall back to a complete representation rather than splice changed bytes.
 const rangeHeader=request.method==='GET'&&!request.headers.has('If-Range')?request.headers.get('Range'):null;
 if(rangeHeader&&(rangeHeader.length>128||!RANGE_SYNTAX.test(rangeHeader)))return response('Invalid byte range.',416);
 let authorization;
 try{
  authorization=await fetch(base+'/api/internal/video-authorize',{
   method:'POST',redirect:'manual',headers:{
    'Content-Type':'application/json',
    'X-TMC-Worker-Secret':env.VIDEO_WORKER_SHARED_SECRET
   },
   body:JSON.stringify({ticket,id:match[1],mode,userAgent:request.headers.get('User-Agent')||''}),
   cache:'no-store',signal:request.signal
  });
 }catch{return response('Video authorization is temporarily unavailable.',503);}
 if(!authorization.ok){
  await authorization.body?.cancel().catch(()=>{});
  return response(authorization.status===403||authorization.status===401?'Video access denied.':'Unable to load video.',
   authorization.status===401||authorization.status===403?403:[404,415,429].includes(authorization.status)?authorization.status:503);
 }
 let grant;
 try{grant=await authorization.json();}catch{return response('Video authorization failed.',502);}
 return serveVideo(request,match[1],mode,grant);
}

async function serveVideo(request,id,mode,grant){
 const rangeHeader=request.method==='GET'&&!request.headers.has('If-Range')?request.headers.get('Range'):null;
 if(rangeHeader&&rangeHeader.length>128)return response('Invalid byte range.',416);
 const size=Number(grant?.size),mime=grant?.mimeType,token=grant?.accessToken;
 if(!Number.isSafeInteger(size)||size<1||!['video/mp4','video/webm','video/quicktime'].includes(mime)||
  typeof token!=='string'||token.length<10)return response('Video authorization failed.',502);
 const parsed=parseRange(rangeHeader,size);
 if(!parsed)return response('Requested range is unavailable.',416,{'Content-Range':'bytes */'+size});
 const expectedLength=parsed.end-parsed.start+1,contentLength=String(expectedLength);
 const fileHeaders={'Content-Type':mime,'Content-Length':contentLength,
  'Content-Disposition':filenameHeader(grant.name,mode),...BASE_HEADERS};
 if(request.method==='HEAD')return new Response(null,{status:200,headers:fileHeaders});
 const upstreamHeaders={'Authorization':'Bearer '+token,'Accept-Encoding':'identity'};
 const span=parsed.start+'-'+parsed.end;
 if(parsed.partial)upstreamHeaders.Range='bytes='+span;
 let upstream;
 try{
  upstream=await fetch('https://www.googleapis.com/drive/v3/files/'+encodeURIComponent(id)+'?alt=media',
   {headers:upstreamHeaders,redirect:'manual',cache:'no-store',signal:request.signal});
  // Google's media endpoint may redirect to a signed Google content host.
  // Follow at most one HTTPS Googleusercontent redirect, without forwarding
  // the bearer token to the redirected server.
  if([301,302,303,307,308].includes(upstream.status)){
   let target;
   try{target=new URL(upstream.headers.get('Location'));}catch{}
   if(!target||target.protocol!=='https:'||
    !/^[a-z0-9.-]+\.googleusercontent\.com$/i.test(target.hostname)||
    target.username||target.password||target.port){
    await upstream.body?.cancel().catch(()=>{});
    return response('Google Drive returned an unsafe redirect.',502);
   }
   await upstream.body?.cancel().catch(()=>{});
   const redirectedHeaders={'Accept-Encoding':'identity'};
   if(parsed.partial)redirectedHeaders.Range=upstreamHeaders.Range;
   upstream=await fetch(target.href,{headers:redirectedHeaders,redirect:'manual',cache:'no-store',signal:request.signal});
  }
 }catch{return response('Google Drive is temporarily unavailable.',503);}
 // Never forward Google redirects, authentication, or upstream headers to clients.
 if(upstream.status!==200&&upstream.status!==206){
  await upstream.body?.cancel().catch(()=>{});
  return response('Google Drive could not deliver this video.',upstream.status===404?404:upstream.status===429?429:502);
 }
 const encoding=upstream.headers.get('Content-Encoding');
 const length=upstream.headers.get('Content-Length');
 if((encoding&&encoding!=='identity')||(length!==null&&length!==contentLength)){
  await upstream.body?.cancel().catch(()=>{});
  return response('Google Drive returned an unexpected representation.',502);
 }
 if(parsed.partial){
  const contentRange='bytes '+span+'/'+size;
  if(upstream.status!==206||upstream.headers.get('Content-Range')!==contentRange){
   await upstream.body?.cancel().catch(()=>{});
   return response('Google Drive returned an unexpected range.',502);
  }
  fileHeaders['Content-Range']=contentRange;
 }else if(upstream.status!==200){
  await upstream.body?.cancel().catch(()=>{});
  return response('Google Drive returned an unexpected response.',502);
 }
 // Cloudflare ignores Content-Length on an ordinary ReadableStream response.
 // FixedLengthStream preserves the declared size and rejects truncated or
 // oversized upstream bodies while streaming without buffering the video.
 // Node's native test runner lacks this Cloudflare API.
 let body=upstream.body;
 if(typeof FixedLengthStream==='function'){
  const {readable,writable}=new FixedLengthStream(expectedLength);
  void body.pipeTo(writable,{signal:request.signal}).catch(()=>{});
  body=readable;
 }
 return new Response(body,{status:parsed.partial?206:200,headers:fileHeaders});
}
export default {fetch:handle};
export {handle,parseRange,serveVideo};
