'use strict';
const {accessSync,constants}=require('node:fs');
const {delimiter,isAbsolute,join}=require('node:path');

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
// Bound decoder output and accept only a successful JPEG result.
function collectJpeg(child){
 return new Promise(resolve=>{
  const chunks=[];let size=0,failed=false;
  child.on('error',()=>{failed=true;});
  child.stdout.on('data',chunk=>{
   size+=chunk.length;
   if(size>512*1024){failed=true;child.kill('SIGKILL');}
   else if(!failed)chunks.push(chunk);
  });
  child.on('close',code=>{
   const bytes=!failed&&code===0?Buffer.concat(chunks,size):null;
   resolve(bytes?.[0]===255&&bytes[1]===216?bytes:null);
  });
 });
}
module.exports={executable,processAlive,collectJpeg};
