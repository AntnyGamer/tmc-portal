'use strict';

const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const readEditor = /^(?:\/|\/(?:editor\.(?:css|js)|sortable\.js|index|draft|history|export|canvas|media-library|site-settings))$/;
const writeEditor = /^\/(?:page|draft|discard|publish|restore|media-library|upload|site-settings)$/;
const readAsset = /^\/assets(?:(?:\/layout\/[a-z0-9_-]+\.css)|(?:\/site\.(?:css|js))|(?:\/fonts\/[a-z0-9_-]+\.woff2)|(?:\/media\/[a-z0-9_~.-]+\.(?:png|avif|gif|jpe?g|svg|webp|mp4))|(?:\/uploads\/[a-f0-9]{64}(?:\.(?:360|720|1440))?\.(?:webp|mp4)))$/i;
const base = '/api/website';
const copiedHeaders = ['content-type', 'content-disposition', 'content-security-policy', 'x-frame-options','content-range','accept-ranges'];

function registerWebsiteManagement(app,{ session, requireMember, requireAdmin, env=process.env, request=fetch }){
 const key=env.TMC_WEBSITE_EDITOR_KEY||'';
 const port=Number(env.TMC_WEBSITE_EDITOR_PORT||4173);
 const enabled=key.length>=32&&Number.isInteger(port)&&port>=1024&&port<=65535;
 app.get('/website-management',session,requireMember,requireAdmin,(_req,res)=>res.redirect(302,base+'/'));
 app.use(base,session,requireMember,requireAdmin,async(req,res,next)=>{
  if(!enabled)return res.status(503).json({error:'Website Management is unavailable.'});
  const read=req.method==='GET'||req.method==='HEAD', change=req.method==='POST';
  const asset=read&&readAsset.test(req.path);
  const upload=change&&req.path==='/upload';
  if(!(asset||(read&&readEditor.test(req.path))||(change&&writeEditor.test(req.path))))return res.sendStatus(404);
  if(change&&(!req.get('origin')||req.get('sec-fetch-site')==='cross-site'))return res.sendStatus(403);
  if(req.get('sec-fetch-site')==='cross-site')return res.sendStatus(403);
  const length=Number(req.get('content-length'));
  if(upload&&(!Number.isSafeInteger(length)||length<1||length>22*1024*1024))return res.status(413).json({error:'Choose a file under 22 MB.'});
  const target=new URL('http://127.0.0.1:'+port);
  target.pathname=asset&&!req.path.startsWith('/assets/uploads/')?req.path.slice('/assets'.length):'/_manage'+req.path;
  target.search=new URL(req.originalUrl,'http://localhost').search;
  try{
   const headers={'Authorization':'Bearer '+key,'X-TMC-Actor':String(req.user.personId)};
   if(asset&&/^bytes=(?:\d+-\d*|-\d+)$/.test(req.get('range')||''))headers.Range=req.get('range');
   if(upload){
    headers['Content-Type']=req.get('content-type');
    headers['Content-Length']=String(length);
    const name=req.get('x-tmc-media-name');
    if(name&&name.length<=600)headers['X-TMC-Media-Name']=name;
   }else if(change)headers['Content-Type']='application/json';
   const upstream=await request(target,{headers,method:req.method,redirect:'error',signal:AbortSignal.timeout(upload?60_000:20_000),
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
   await pipeline(Readable.fromWeb(upstream.body),res);
  }catch(error){
   if(res.headersSent)return next(error);
   console.error('Website editor unavailable:',error.name);
   res.status(503).json({error:'The website editor is unavailable. Try again in a moment.'});
  }
 });
}
module.exports={registerWebsiteManagement};
