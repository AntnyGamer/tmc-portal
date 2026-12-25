'use strict';

const http = require('node:http');
const { isPreview } = require('./deployment-env');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const readEditor = /^(?:\/|\/(?:editor\.(?:css|js)|(?:sortable|components)\.js|index|draft|history|export|canvas|section-source|form-inbox|templates|media-library|site-settings|articles|article-campaign|seo|redirects|form-inbox-export|link-scan))$/;
const writeEditor = /^\/(?:page|draft|discard|publish|restore|templates|media-library|media-batch|crop|upload|site-settings|article-schedule|redirects|form-inbox|link-scan)$/;
const readAsset = /^\/assets(?:(?:\/layout\/[a-z0-9_-]+\.css)|(?:\/(?:site|blocks)\.(?:css|js))|(?:\/fonts\/[a-z0-9_-]+\.woff2)|(?:\/media\/[a-z0-9_~.-]+\.(?:png|avif|gif|jpe?g|svg|webp|mp4))|(?:\/(?:crops|posters)\/[a-z0-9_-]+(?:\.[0-9]{2,4})?\.(?:webp|jpe?g))|(?:\/apply\/[a-z0-9_-]+\.(?:png|webp|svg))|(?:\/uploads\/[a-f0-9]{64}(?:\.(?:360|720|1440))?\.(?:webp|mp4|woff2)))$/i;
const base = '/api/website';
const copiedHeaders = ['content-type', 'content-disposition', 'content-security-policy', 'x-frame-options','content-range','accept-ranges'];

const previewSocket='/run/tmc-website-editor-preview/editor.sock';

function requestOverSocket(target,{headers,method,signal,body}){
 return new Promise((resolve,reject)=>{
  const outgoing=http.request({socketPath:previewSocket,path:target.pathname+target.search,
   headers,method,signal,agent:false},incoming=>{
   const status=incoming.statusCode;
   if(status<200||status>=300&&status<400){
    incoming.resume();
    reject(Error('Unexpected editor response'));
    return;
   }
   const empty=method==='HEAD'||status===204;
   if(empty)incoming.resume();
   resolve(new Response(empty?null:Readable.toWeb(incoming),{status,headers:incoming.headers}));
  });
  outgoing.on('error',reject);
  if(body instanceof Readable){
   body.on('error',error=>outgoing.destroy(error));
   body.on('aborted',()=>outgoing.destroy());
   body.pipe(outgoing);
  }else{
   outgoing.end(body);
  }
 });
}

function registerWebsiteManagement(app,{ session, requireMember, requireAdmin, previewAccess=requireAdmin, campaignAccess=requireAdmin, env=process.env, request }){
 const key=env.TMC_WEBSITE_EDITOR_KEY||'';
 const preview=isPreview(env);
 const enabled=key.length>=32&&(preview?env.TMC_WEBSITE_EDITOR_SOCKET_PATH===previewSocket:
  !env.TMC_WEBSITE_EDITOR_SOCKET_PATH&&(!env.TMC_WEBSITE_EDITOR_PORT||env.TMC_WEBSITE_EDITOR_PORT==='4174'));
 const forward=request??(preview?requestOverSocket:fetch);
 const authorization=req=>({'Authorization':'Bearer '+key,'X-TMC-Actor':String(req.user.personId)});
 const access=[session,requireMember,requireAdmin];
 app.get('/website-management/campaign-preview',session,requireMember,previewAccess,(_req,res)=>res.set({
  'Cache-Control':'no-store','X-Frame-Options':'SAMEORIGIN',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src https://www.themoralcoalition.org; frame-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'"
 }).type('html').send('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Email preview</title>'+
  '<style>html,body,iframe{width:100%;height:100%;display:block;margin:0;border:0}iframe{background:#fff}</style>'+
  '<script src="/campaign-preview.js" defer></script></head><body><iframe title="Campaign email" sandbox></iframe></body></html>'));
 app.get(base+'/status',...access,async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!enabled)return res.sendStatus(503);
  try{
   const upstream=await forward(new URL('http://127.0.0.1:4174/_manage/ready'),{
    headers:authorization(req),redirect:'error',signal:AbortSignal.timeout(2000)});
   await upstream.body?.cancel();
   return res.sendStatus(upstream.status===204?204:503);
  }catch{
   return res.sendStatus(503);
  }
 });
 app.use(base,session,requireMember,(req,res,next)=>
  (req.method==='GET'&&req.path==='/article-campaign'?campaignAccess:requireAdmin)(req,res,next),async(req,res,next)=>{
  if(!enabled)return res.status(503).json({error:'Website Management is unavailable.'});
  const read=req.method==='GET'||req.method==='HEAD', change=req.method==='POST';
  const asset=read&&readAsset.test(req.path);
  const upload=change&&req.path==='/upload';
  if(!(asset||(read&&readEditor.test(req.path))||(change&&writeEditor.test(req.path))))return res.sendStatus(404);
  if(req.get('sec-fetch-site')==='cross-site')return res.sendStatus(403);
  if(change&&req.get('origin')!==req.protocol+'://'+req.get('host'))return res.sendStatus(403);
  const length=Number(req.get('content-length'));
  if(upload&&(!Number.isSafeInteger(length)||length<1||length>22*1024*1024))return res.status(413).json({error:'Choose a file under 22 MB.'});
  const target=new URL('http://127.0.0.1:4174');
  target.pathname=asset&&!req.path.startsWith('/assets/uploads/')?req.path.slice('/assets'.length):'/_manage'+req.path;
  target.search=new URL(req.originalUrl,'http://localhost').search;
  const disconnect=new AbortController();
  const onClose=()=>{if(!res.writableFinished)disconnect.abort();};
  res.once('close',onClose);
  try{
   const headers=authorization(req);
   if(asset&&/^bytes=(?:\d+-\d*|-\d+)$/.test(req.get('range')||''))headers.Range=req.get('range');
   if(upload){
    headers['Content-Type']=req.get('content-type');
    headers['Content-Length']=String(length);
    const name=req.get('x-tmc-media-name');
    if(name&&name.length<=600)headers['X-TMC-Media-Name']=name;
   }else if(change)headers['Content-Type']='application/json';
   const upstream=await forward(target,{headers,method:req.method,redirect:'error',signal:AbortSignal.any([disconnect.signal,AbortSignal.timeout(upload?60_000:20_000)]),
    body:upload?req:change?JSON.stringify(req.body):undefined,...(upload?{duplex:'half'}:{})});
   res.status(upstream.status).set('Cache-Control','no-store');
   for(const header of copiedHeaders){
    const value=upstream.headers.get(header);
    if(value)res.set(header,value);
   }
   if(!upstream.body)return res.end();
   if(asset&&req.path==='/assets/site.css'){
    const styles=await upstream.text();
    return res.send(styles.replaceAll('"/fonts/','"'+base+'/assets/fonts/'));
   }
   if(!asset&&req.path!=='/export'&&req.path!=='/form-inbox-export'){
    const content=Buffer.from(await upstream.arrayBuffer());
    if(!res.destroyed)res.end(content);
    return;
   }
   const stream=Readable.fromWeb(upstream.body);
   // A late abort can emit after pipeline teardown. Keep an error listener for that lifetime.
   stream.on('error',()=>{});
   await pipeline(stream,res);
  }catch(error){
   if(disconnect.signal.aborted||res.destroyed)return;
   console.error('Website editor unavailable:',error.name);
   if(res.headersSent){res.destroy();return;}
   for(const header of copiedHeaders)res.removeHeader(header);
   res.status(503).json({error:'The website editor is unavailable. Your changes may still be saved; retry from the editor.'});
  }finally{res.removeListener('close',onClose);}
 });
}
module.exports={registerWebsiteManagement};
