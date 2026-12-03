'use strict';
const {mkdtemp,readdir,stat,statfs,rename,rm,open}=require('node:fs/promises');
const {rmSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {pipeline}=require('node:stream/promises');
const {parseRange}=require('../../video-worker/index.mjs');
const {MAX_PREVIEW_BYTES}=require('./video-preparation');

const PREFIX='.tmc-local-video-';
const MAX_POSTER_BYTES=2*1024**2;
function unavailable(message,status=503){return Object.assign(Error(message),{status});}
function processAlive(pid){
 try{process.kill(pid,0);return true;}
 catch(error){return error.code!=='ESRCH';}
}
async function clearAbandoned(base){
 for(const entry of await readdir(base,{withFileTypes:true})){
  const match=/^\.tmc-local-video-([1-9][0-9]*)-[a-zA-Z0-9]{6}$/.exec(entry.name);
  if(!entry.isDirectory()||!match||processAlive(Number(match[1])))continue;
  const dir=join(base,entry.name),info=await stat(dir).catch(()=>null);
  if(!info||process.getuid&&info.uid!==process.getuid())continue;
  await rm(dir,{recursive:true,force:true}).catch(error=>console.error('Abandoned video cleanup failed:',error.code||error.name));
 }
}
// One process-private directory, never under public/ or addressed by user input.
// Files are indexed by original checksum and scope, not by client-supplied paths.
function createLocalVideoStore(){
 const entries=new Map();
 let rootPromise,bytes=0;
 const key=(scope,source)=>scope+':'+source.id+':'+source.md5Checksum;
 const reapAbandoned=()=>clearAbandoned(tmpdir());
 async function workspace(){
  if(!rootPromise){
   rootPromise=(async()=>{
    const base=tmpdir();
    await reapAbandoned();
    const root=await mkdtemp(join(base,PREFIX+process.pid+'-'));
    process.once('exit',()=>{try{rmSync(root,{recursive:true,force:true});}catch{}});
    return root;
   })().catch(error=>{rootPromise=null;throw error;});
  }
  return rootPromise;
 }
 async function reserve(sourceSize=0){
  const root=await workspace();
  const disk=await statfs(root);
  const maxOutputBytes=Math.min(MAX_PREVIEW_BYTES-bytes,disk.bavail*disk.bsize-Number(sourceSize)-1024**3);
  if(!Number.isSafeInteger(maxOutputBytes)||maxOutputBytes<=0)
   throw unavailable('Not enough temporary video storage.');
  return {workspace:root,maxOutputBytes};
 }
 function get(scope,source){
  return entries.get(key(scope,source))||{};
 }
 async function publish(scope,source,localPath,extension,signal){
  signal.throwIfAborted();
  if(!['mp4','jpg'].includes(extension))throw unavailable('Invalid preview type.');
  const id=key(scope,source),kind=extension==='mp4'?'playback':'poster';
  const existing=entries.get(id)||{};
  if(existing[kind])return existing[kind].path;
  const {size}=await stat(localPath);
  if(!size||size>(extension==='jpg'?MAX_POSTER_BYTES:MAX_PREVIEW_BYTES)||bytes+size>MAX_PREVIEW_BYTES)
   throw unavailable('Temporary video storage is full.');
  const root=await workspace();
  const file=join(root,createHash('sha256').update(id).digest('hex')+'.'+extension);
  signal.throwIfAborted();
  await rename(localPath,file);
  existing[kind]={id:source.id,local:true,path:file,size,mimeType:extension==='mp4'?'video/mp4':'image/jpeg'};
  entries.set(id,existing);
  bytes+=size;
  return file;
 }
 async function remove(scope,source){
  const id=key(scope,source),entry=entries.get(id);
  if(!entry)return;
  for(const kind of ['playback','poster']){
   const asset=entry[kind];
   if(!asset)continue;
   await rm(asset.path,{force:true});
   bytes-=asset.size;
   delete entry[kind];
  }
  entries.delete(id);
 }
 return {get,publish,remove,reserve,reapAbandoned};
}

async function sendLocalVideo(req,res,asset){
 if(!asset)throw unavailable('Temporary video preview has expired.',404);
 let file;
 try{file=await open(asset.path,'r');}
 catch(error){if(error.code==='ENOENT')throw unavailable('Temporary video preview has expired.',404);throw error;}
 try{
  const {size}=await file.stat();
  if(size!==asset.size)throw unavailable('Temporary video preview has expired.',404);
  const video=asset.mimeType==='video/mp4';
  const range=video&&req.method==='GET'&&!req.get('if-range')?req.get('range'):null;
  const parsed=range&&range.length>128?null:parseRange(range,size);
  res.set({'Cache-Control':'private, no-store','Accept-Ranges':video?'bytes':'none','Content-Type':asset.mimeType});
  if(!parsed){
   res.status(416).set('Content-Range','bytes */'+size).end();
   return;
  }
  const {start,end,partial}=parsed;
  res.status(partial?206:200).set('Content-Length',String(end-start+1));
  if(partial)res.set('Content-Range','bytes '+start+'-'+end+'/'+size);
  if(req.method==='HEAD'){res.end();return;}
  await pipeline(file.createReadStream({start,end,autoClose:false}),res);
 }finally{await file.close();}
}
module.exports={createLocalVideoStore,sendLocalVideo};
