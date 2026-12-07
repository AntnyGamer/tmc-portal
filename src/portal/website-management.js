'use strict';

const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const readEditor = /^(?:\/|\/(?:editor\.(?:css|js)|sortable\.js|index|draft|history|export|canvas))$/;
const writeEditor = /^\/(?:draft|discard|publish|restore)$/;
const readAsset = /^\/assets(?:(?:\/layout\/[a-z0-9_-]+\.css)|(?:\/site\.(?:css|js))|(?:\/fonts\/[a-z0-9_-]+\.woff2)|(?:\/media\/[a-z0-9_~.-]+\.(?:png|avif|gif|jpe?g|svg|webp|mp4)))$/i;
const base = '/api/website';
const copiedHeaders = ['content-type', 'content-disposition', 'content-security-policy', 'x-frame-options'];

function registerWebsiteManagement(app,{ session, requireMember, requireAdmin, env=process.env, request=fetch }){
 const key=env.TMC_WEBSITE_EDITOR_KEY||'';
 const port=Number(env.TMC_WEBSITE_EDITOR_PORT||4173);
 const enabled=key.length>=32&&Number.isInteger(port)&&port>=1024&&port<=65535;
 app.get('/website-management',session,requireMember,requireAdmin,(_req,res)=>res.redirect(302,base+'/'));
 app.use(base,session,requireMember,requireAdmin,async(req,res,next)=>{
  if(!enabled)return res.status(503).json({error:'Website Management is unavailable.'});
  const read=req.method==='GET'||req.method==='HEAD', change=req.method==='POST';
  const asset=read&&readAsset.test(req.path);
  if(!(asset||(read&&readEditor.test(req.path))||(change&&writeEditor.test(req.path))))return res.sendStatus(404);
  if(change&&(!req.get('origin')||req.get('sec-fetch-site')==='cross-site'))return res.sendStatus(403);
  if(req.get('sec-fetch-site')==='cross-site')return res.sendStatus(403);
  const target=new URL('http://127.0.0.1:'+port);
  target.pathname=asset?req.path.slice('/assets'.length):'/_manage'+req.path;
  target.search=new URL(req.originalUrl,'http://localhost').search;
  try{
   const headers={'Authorization':'Bearer '+key,'X-TMC-Actor':String(req.user.personId)};
   if(change)headers['Content-Type']='application/json';
   const upstream=await request(target,{headers,method:req.method,redirect:'error',signal:AbortSignal.timeout(20_000),
    body:change?JSON.stringify(req.body):undefined});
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
