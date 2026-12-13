'use strict';
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const {createWriteStream}=require('node:fs');
const {mkdtemp,rm,stat,statfs}=require('node:fs/promises');
const os=require('node:os');
const path=require('node:path');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {collectStdout}=require('../process-utils');

const MAX_SOURCE_BYTES=2*1024**3;
const MAX_PREVIEW_BYTES=4*1024**3;
const PREPARATION_TIMEOUT=20*60_000;
const RETRY_DELAY=60_000;
// Bound encoder parallelism to the available CPUs; keep the single-job queue.
const ENCODER_THREADS=String(Math.max(1,Math.min(2,os.availableParallelism())));
const MAX_COPY_BITRATE=2_500_000;
const decoderEnvironment=()=>({PATH:process.env.PATH,LANG:'C',...(process.platform==='win32'?{SystemRoot:process.env.SystemRoot}:{})});

function ffmpeg(args,signal){
 return new Promise((resolve,reject)=>{
  const child=spawn('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-n',...args],{
   // Do not pass portal credentials or signing keys into the untrusted media decoder.
   env:decoderEnvironment(),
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

function videoDemuxerArgs(mimeType){
 return mimeType==='video/webm'?['-f','matroska']:['-f','mov','-enable_drefs','0'];
}

// Only bypass video encoding for conservative browser-compatible AVC streams that already meet the preview limits.
async function canCopyVideo(input,source,signal){
 const driveDuration=Number(source.videoMediaMetadata?.durationMillis);
 if(driveDuration>0&&Number(source.size)*8000/driveDuration>MAX_COPY_BITRATE)return false;
 const child=spawn('ffprobe',['-v','error','-protocol_whitelist','file,pipe',...videoDemuxerArgs(source.mimeType),
  '-select_streams','v:0','-show_entries','stream=codec_name,codec_tag_string,profile,pix_fmt,width,height,level,field_order,avg_frame_rate,r_frame_rate:stream_disposition=attached_pic:format=duration',
  '-of','json',input],{env:decoderEnvironment(),stdio:['ignore','pipe','ignore'],
  signal:AbortSignal.any([signal,AbortSignal.timeout(4000)]),killSignal:'SIGKILL',windowsHide:true});
 const bytes=await collectStdout(child,16*1024);
 if(!bytes)return false;
 try{
  const result=JSON.parse(bytes),v=result.streams?.[0],duration=Number(result.format?.duration);
  const rate=value=>{const [n,d]=String(value).split('/').map(Number);return n/d;};
  return v?.codec_name==='h264'&&v.codec_tag_string==='avc1'&&['Constrained Baseline','Baseline','Main','High'].includes(v.profile)&&
   v.pix_fmt==='yuv420p'&&Number.isInteger(v.width)&&Number.isInteger(v.height)&&v.width>0&&v.height>0&&
   v.width<=1280&&v.height<=1280&&v.width%2===0&&v.height%2===0&&v.level>0&&v.level<=41&&
   v.field_order==='progressive'&&v.disposition?.attached_pic===0&&
   [v.avg_frame_rate,v.r_frame_rate].every(value=>rate(value)>0&&rate(value)<=30)&&
   duration>0&&Number(source.size)*8/duration<=MAX_COPY_BITRATE;
 }catch{return false;}
}

async function downloadVerifiedVideo(stream,destPath,expectedSize,expectedMd5,signal,{mode,overflowMessage='Drive returned more bytes than expected.'}={}){
 const expected=Number(expectedSize),hash=createHash('md5');
 let bytes=0;
 await pipeline(stream,new Transform({transform(chunk,encoding,done){
  bytes+=chunk.length;
  if(bytes>expected)return done(Error(overflowMessage));
  hash.update(chunk);done(null,chunk);
 }}),createWriteStream(destPath,mode!==undefined?{mode,flags:'wx'}:{flags:'wx'}),{signal});
 return bytes===expected&&hash.digest('hex')===expectedMd5;
}

async function prepareVideo(source,{download,publish,workspace=os.tmpdir(),maxOutputBytes=MAX_PREVIEW_BYTES,signal:viewerSignal}){
 const directory=await mkdtemp(path.join(workspace,'tmc-video-'));
 const input=path.join(directory,'original'),video=path.join(directory,'playback.mp4'),poster=path.join(directory,'poster.jpg');
 const timeout=AbortSignal.timeout(PREPARATION_TIMEOUT);
 const signal=viewerSignal?AbortSignal.any([timeout,viewerSignal]):timeout;
 try{
  const started=performance.now();
  const stream=await download(signal);
  const verified=await downloadVerifiedVideo(stream,input,source.size,source.md5Checksum,signal);
  if(!verified)throw Error('The original video changed during preparation.');
  const downloaded=performance.now();
  const inputFormat=videoDemuxerArgs(source.mimeType);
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
  let copied=false;
  try{
   const encodeSignal=AbortSignal.any([signal,capacity.signal]);
   if(await canCopyVideo(input,source,encodeSignal)){
    try{
     await ffmpeg(['-protocol_whitelist','file,pipe',...inputFormat,'-i',input,'-map','0:v:0','-map','0:a:0?',
      '-c:v','copy','-c:a','aac','-b:a','128k','-movflags','+faststart',video],encodeSignal);
     copied=true;
    }catch(error){encodeSignal.throwIfAborted();await rm(video,{force:true});}
   }
   if(!copied)await ffmpeg(['-protocol_whitelist','file,pipe','-filter_threads','1',...inputFormat,'-threads','1','-i',input,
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
   publish:Math.round(published-encoded),threads:Number(ENCODER_THREADS),videoMode:copied?'copy':'encode'
  });
  try{
   await extractPoster(playablePath,poster,signal);
   await publish(poster,'jpg',signal);
  }catch(error){console.error('Video poster preparation failed:',error.code||error.name);}
 }finally{await rm(directory,{recursive:true,force:true});}
}

// Keep processing isolated to one encode and prevent any account from flooding the queue.
function createVideoPreparationQueue(){
 const active=new Map(),failures=new Map(),limits=new Map();
 let tail=Promise.resolve();
 return function requestPreparation(key,owner,work,onSettled=()=>{},signal){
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
   if(signal?.aborted)return;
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

module.exports={MAX_SOURCE_BYTES,MAX_PREVIEW_BYTES,prepareVideo,createVideoPreparationQueue,downloadVerifiedVideo,videoDemuxerArgs};
