'use strict';
const {allowed}=require('../portal/permissions');
const {createWriteStream}=require('node:fs');
const {mkdtemp,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {processAlive,reapPidDirectories}=require('../process-utils');

const MEMBER_UPLOAD_BYTES=40*1024*1024;
const LEADERSHIP_UPLOAD_BYTES=100*1024*1024;
const MAX_UPLOADS=3;
const UPLOAD_TIMEOUT=15*60_000;
const activeUploads=new Set();
const UPLOAD_PREFIX='tmc-upload-';
const ABANDONED_UPLOAD_PATTERN=/^tmc-(?:upload|poster)-([1-9][0-9]*)-[a-zA-Z0-9]{6}$/;
// Only remove our exact private staging directories from a dead process.
// A live process, an unrelated name or a symbolic link is never touched.
function reapAbandonedUploads({base=tmpdir(),isAlive=processAlive}={}){
 return reapPidDirectories({
  base,
  pattern:ABANDONED_UPLOAD_PATTERN,
  isAlive,
  requirePrivateMode:true,
  errorLabel:'Abandoned upload cleanup failed:'
 });
}

function uploadPolicy(user){
 if(allowed(user,'resources'))return {maxBytes:LEADERSHIP_UPLOAD_BYTES,videoOnly:false};
 if(user.gateType==='leadership')return {maxBytes:LEADERSHIP_UPLOAD_BYTES,videoOnly:true};
 return user.otherLabel==='volunteer'?null:{maxBytes:MEMBER_UPLOAD_BYTES,videoOnly:true};
}
function uploadError(message,status){return Object.assign(Error(message),{status});}
function checkUploadSize(size,maxBytes){
 if(size>maxBytes)throw uploadError(`Choose a file up to ${maxBytes/1024**2} MB.`,413);
 if(!Number.isSafeInteger(size)||size<1)throw uploadError('Select a nonempty file to upload.',400);
}
async function withResourceUpload(req,res,maxBytes,writeToDrive){
 if(![undefined,'identity'].includes(req.get('content-encoding')))
  throw uploadError('Upload the original file without HTTP compression.',415);
 const account=req.user.personId;
 if(activeUploads.has(account)||activeUploads.size>=MAX_UPLOADS)
  throw uploadError('An upload is already in progress or uploads are busy. Try again shortly.',429);
 activeUploads.add(account);
 const disconnected=new AbortController();
 const timeout=AbortSignal.timeout(UPLOAD_TIMEOUT);
 const signal=AbortSignal.any([disconnected.signal,timeout]);
 const cancel=()=>disconnected.abort();
 res.once('close',cancel);
 if(res.destroyed)cancel();
 let directory;
 try{
  directory=await mkdtemp(join(tmpdir(),UPLOAD_PREFIX+process.pid+'-'));
  const filePath=join(directory,'resource');
  let size=0;
  const limit=new Transform({transform(chunk,encoding,callback){
   size+=chunk.length;
   try{checkUploadSize(size,maxBytes);}catch(error){return callback(error);}
   callback(null,chunk);
  }});
  // Keep the request outside the pipeline so an oversized body can receive a 413.
  const written=pipeline(limit,createWriteStream(filePath,{mode:0o600}),{signal});
  req.pipe(limit);
  try{await written;}finally{req.unpipe(limit);}
  checkUploadSize(size,maxBytes);
  return await writeToDrive(filePath,signal);
 }catch(error){
  if(timeout.aborted)throw uploadError('The upload timed out. Try again.',408);
  throw error;
 }finally{
  res.off('close',cancel);
  if(directory)await rm(directory,{recursive:true,force:true}).catch(error=>{
   console.error('Resource upload cleanup failed:',error.code||error.name);
  });
  activeUploads.delete(account);
 }
}

module.exports={MEMBER_UPLOAD_BYTES,LEADERSHIP_UPLOAD_BYTES,UPLOAD_TIMEOUT,uploadPolicy,checkUploadSize,withResourceUpload,reapAbandonedUploads};
