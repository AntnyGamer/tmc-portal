'use strict';
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const {createWriteStream}=require('node:fs');
const {mkdtemp,rm,stat,statfs}=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');

const MAX_SOURCE_BYTES=2*1024**3;
const MAX_PREVIEW_BYTES=4*1024**3;
const PREPARATION_TIMEOUT=20*60_000;
const RETRY_DELAY=60_000;
// Bound encoder parallelism to the available CPUs; keep the single-job queue.
const ENCODER_THREADS=String(Math.max(1,Math.min(2,os.availableParallelism())));

function ffmpeg(args,signal){
 return new Promise((resolve,reject)=>{
  const child=spawn('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-n',...args],{
   signal,killSignal:'SIGKILL',windowsHide:true,stdio:'ignore'
  });
  let failure;
  child.once('error',error=>{failure=error;});
  // Wait for actual process closure before deleting its temporary files.
  child.once('close',code=>failure?reject(failure):code===0?resolve():reject(Error('FFmpeg could not prepare a playable video.')));
 });
}

function extractPoster(input,poster,signal){
 return ffmpeg(['-protocol_whitelist','file,pipe','-filter_threads','1','-threads','1','-i',input,'-an',
  '-vf','scale=480:-2','-frames:v','1','-update','1','-threads','1',poster],signal);
}

async function prepareVideo(source,{download,publish,workspace=os.tmpdir(),maxOutputBytes=MAX_PREVIEW_BYTES}){
 const directory=await mkdtemp(path.join(workspace,'tmc-video-'));
 const input=path.join(directory,'original'),video=path.join(directory,'playback.mp4'),poster=path.join(directory,'poster.jpg');
 const signal=AbortSignal.timeout(PREPARATION_TIMEOUT);
 try{
  const started=performance.now();
  const stream=await download(signal),hash=createHash('md5');
  let bytes=0;
  await pipeline(stream,new Transform({transform(chunk,encoding,done){
   bytes+=chunk.length;
   if(bytes>Number(source.size))return done(Error('Drive returned more bytes than expected.'));
   hash.update(chunk);done(null,chunk);
  }}),createWriteStream(input,{flags:'wx'}),{signal});
  if(bytes!==Number(source.size)||hash.digest('hex')!==source.md5Checksum)
   throw Error('The original video changed during preparation.');
  const downloaded=performance.now();
  const inputFormat=source.mimeType==='video/webm'?['-f','matroska']:['-f','mov','-enable_drefs','0'];
  // Stop an unexpectedly large encode instead of publishing a truncated MP4
  // or letting it consume the disk needed by the rest of the portal.
  const capacity=new AbortController();
  let checking=false;
  const checkSpace=async()=>{
   if(checking)return;
   checking=true;
   try{
    const output=await stat(video).catch(error=>{if(error.code!=='ENOENT')throw error;});
    const disk=await statfs(directory);
    if((output&&output.size>maxOutputBytes)||disk.bavail*disk.bsize<1024**3)
     capacity.abort();
   }catch{capacity.abort();}
   finally{checking=false;}
  };
  const watchdog=setInterval(()=>{void checkSpace();},1000);
  try{
   await ffmpeg(['-protocol_whitelist','file,pipe','-filter_threads','1',...inputFormat,'-threads','1','-i',input,
   '-map','0:v:0','-map','0:a:0?',
   '-vf','scale=w=min(iw\\,1280):h=min(ih\\,1280):force_original_aspect_ratio=decrease:force_divisible_by=2',
   '-c:v','libx264','-threads',ENCODER_THREADS,'-preset','veryfast','-crf','21','-fpsmax','30','-maxrate','2500k','-bufsize','5M','-pix_fmt','yuv420p',
   '-c:a','aac','-b:a','128k','-movflags','+faststart',video],AbortSignal.any([signal,capacity.signal]));
  }finally{clearInterval(watchdog);}
  if((await stat(video)).size>maxOutputBytes)throw Error('The playable video exceeds temporary storage capacity.');
  const encoded=performance.now();
  await rm(input,{force:true});
  const playablePath=await publish(video,'mp4',signal)||video;
  const published=performance.now();
  // Aggregate stage durations only: no file names, IDs, URLs or credentials.
  console.info('Video preparation timing (ms):',{
   download:Math.round(downloaded-started),encode:Math.round(encoded-downloaded),
   publish:Math.round(published-encoded),threads:Number(ENCODER_THREADS)
  });
  try{
   await extractPoster(playablePath,poster,signal);
   await publish(poster,'jpg',signal);
  }catch(error){console.error('Video poster preparation failed:',error.code||error.name);}
 }finally{await rm(directory,{recursive:true,force:true});}
}

// Keep processing isolated to one encode and prevent any account from flooding the queue.
// Regenerate a missing poster from the already converted MP4; never encode
// the original a second time just because a thumbnail step failed.
async function preparePoster(copy,{download,publish}){
 const directory=await mkdtemp(path.join(os.tmpdir(),'tmc-poster-'));
 const input=path.join(directory,'playback.mp4'),poster=path.join(directory,'poster.jpg');
 const signal=AbortSignal.timeout(PREPARATION_TIMEOUT);
 try{
  const stream=await download(signal);
  let bytes=0;
  await pipeline(stream,new Transform({transform(chunk,encoding,done){
   bytes+=chunk.length;
   if(bytes>Number(copy.size))return done(Error('The playable copy changed during poster generation.'));
   done(null,chunk);
  }}),createWriteStream(input,{flags:'wx'}),{signal});
  if(bytes!==Number(copy.size))throw Error('The playable copy is incomplete.');
  await extractPoster(input,poster,signal);
  await publish(poster,'jpg',signal);
 }finally{await rm(directory,{recursive:true,force:true});}
}

function createVideoPreparationQueue(){
 const active=new Map(),failures=new Map(),limits=new Map();
 let tail=Promise.resolve();
 return function requestPreparation(key,owner,work,onSettled=()=>{}){
  const now=Date.now();
  for(const [id,retryAt] of failures)if(retryAt<=now)failures.delete(id);
  for(const [id,record] of limits)if(record.until<=now)limits.delete(id);
  if(failures.has(key))return 'failed';
  if(active.has(key))return 'pending';
  const ownerKey=String(owner);
  if(active.size>=3||active.values().some(value=>value===ownerKey))return 'busy';
  const limit=limits.get(ownerKey)||{count:0,until:now+60*60_000};
  if(limit.count>=6)return 'limited';
  limit.count++;limits.set(ownerKey,limit);
  active.set(key,ownerKey);
  tail=tail.then(work).catch(error=>{
   if(failures.size>=32)failures.delete(failures.keys().next().value);
   failures.set(key,Date.now()+RETRY_DELAY);
   console.error('Video preparation failed:',error.code||error.name);
  }).finally(()=>{
   active.delete(key);
   try{onSettled();}catch(error){console.error('Video preparation cleanup failed:',error.code||error.name);}
  });
  return 'queued';
 };
}

module.exports={MAX_SOURCE_BYTES,MAX_PREVIEW_BYTES,prepareVideo,preparePoster,createVideoPreparationQueue};
