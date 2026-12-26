'use strict';
const {timingSafeEqual}=require('node:crypto');
const {accessSync,constants}=require('node:fs');
const {lstat,readdir,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {delimiter,isAbsolute,join}=require('node:path');

function safeEqualText(a,b){
 if(typeof a!=='string'||typeof b!=='string')return false;
 const left=Buffer.from(a,'utf8'),right=Buffer.from(b,'utf8');
 return left.length===right.length&&timingSafeEqual(left,right);
}
function startPollingWorker({intervalMs,initialDelayMs=0,task,errorLabel,enabled=true}){
 if(!enabled)return ()=>{};
 let stopped=false,running=false,timer=null;
 async function tick(){
  if(stopped||running)return;
  running=true;
  try{await task(()=>stopped);}
  catch(error){if(errorLabel)console.error(errorLabel,error.code||error.name);}
  finally{
   running=false;
   if(!stopped){timer=setTimeout(tick,intervalMs);timer.unref?.();}
  }
 }
 timer=setTimeout(tick,initialDelayMs);
 timer.unref?.();
 return ()=>{stopped=true;clearTimeout(timer);};
}

function startVerificationWorker({enabled,errorLabel,cleanup,deliver}){
 let cleanedAt=0;
 return startPollingWorker({
  enabled,errorLabel,intervalMs:5000,initialDelayMs:5000,
  task:async()=>{
   if(Date.now()-cleanedAt>3600_000){
    await cleanup();
    cleanedAt=Date.now();
   }
   await deliver();
  }
 });
}

function executable(name){
 return (process.env.PATH||'').split(delimiter).some(dir=>{
  if(!isAbsolute(dir))return false;
  try{accessSync(join(dir,name),constants.X_OK);return true;}catch{return false;}
 });
}
function processAlive(pid){
 try{process.kill(pid,0);return true;}
 catch(error){return error.code!=='ESRCH';}
}
function collectStdout(child,maxBytes){
 return new Promise(resolve=>{
  const chunks=[];
  let size=0,failed=false;
  child.on('error',()=>{failed=true;});
  child.stdout.on('data',chunk=>{
   size+=chunk.length;
   if(size>maxBytes){failed=true;child.kill('SIGKILL');}
   else if(!failed)chunks.push(chunk);
  });
  child.on('close',code=>resolve(!failed&&code===0?Buffer.concat(chunks):null));
 });
}
// Bound decoder output and accept only a successful JPEG result.
async function collectJpeg(child){
 const bytes=await collectStdout(child,512*1024);
 return bytes?.[0]===255&&bytes[1]===216?bytes:null;
}
async function reapPidDirectories({base=tmpdir(),pattern,isAlive=processAlive,requirePrivateMode=false,errorLabel}){
 for(const entry of await readdir(base,{withFileTypes:true})){
  const match=pattern.exec(entry.name);
  if(!entry.isDirectory()||!match)continue;
  const pid=Number(match[1]);
  if(!Number.isSafeInteger(pid)||pid>2147483647||isAlive(pid))continue;
  const dir=join(base,entry.name);
  const info=await lstat(dir).catch(()=>null);
  if(!info?.isDirectory())continue;
  if(requirePrivateMode&&(info.mode&0o077)!==0)continue;
  if(process.getuid&&info.uid!==process.getuid())continue;
  await rm(dir,{recursive:true,force:true}).catch(error=>console.error(errorLabel,error.code||error.name));
 }
}
module.exports={safeEqualText,startPollingWorker,startVerificationWorker,executable,processAlive,collectStdout,collectJpeg,reapPidDirectories};
