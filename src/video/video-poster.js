'use strict';
const {spawn}=require('node:child_process');
const {createHash}=require('node:crypto');
const {createWriteStream}=require('node:fs');
const {mkdtemp,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {executable,collectJpeg}=require('../process-utils');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');

const MAX_POSTER_SOURCE=16*1024**2;
const formats={'video/mp4':'mov','video/quicktime':'mov','video/webm':'matroska'};
const available=process.platform==='linux'&&executable('ffmpeg')&&executable('prlimit');
let active=false;
function canRenderPoster(meta){
 const size=Number(meta.size);
 return Object.hasOwn(formats,meta.mimeType)&&Number.isSafeInteger(size)&&size>0&&size<=MAX_POSTER_SOURCE&&
  /^[a-f0-9]{32}$/.test(meta.md5Checksum||'');
}
function decodePoster(file,format){
 const child=spawn('prlimit',['--as=1073741824','--cpu=6','--','ffmpeg','-hide_banner','-loglevel','error','-nostdin','-max_alloc','134217728',
  '-protocol_whitelist','file,pipe','-max_pixels','25000000','-threads','1','-f',format,
  ...(format==='mov'?['-enable_drefs','0']:[]),'-i',file,'-map','0:v:0','-an','-sn','-dn',
  '-filter_threads','1','-vf','scale=w=min(iw\\,480):h=min(ih\\,480):force_original_aspect_ratio=decrease',
  '-frames:v','1','-c:v','mjpeg','-q:v','4','-threads','1','-f','image2pipe','pipe:1'],
 {env:{PATH:process.env.PATH,LANG:'C'},stdio:['ignore','pipe','ignore'],signal:AbortSignal.timeout(8000),killSignal:'SIGKILL'});
 return collectJpeg(child);
}

// One bounded fallback across both resource scopes. No transcoding, no
// background queue, and no download at all for unsupported or large sources.
async function renderVideoPoster(meta,download){
 if(!available||!canRenderPoster(meta))return null;
 if(active)throw Object.assign(Error('Video thumbnail preparation is busy.'),{status:503});
 active=true;
 let directory;
 try{
  directory=await mkdtemp(join(tmpdir(),'tmc-poster-'+process.pid+'-'));
  const file=join(directory,'original'),signal=AbortSignal.timeout(15000);
  const stream=await download(signal),hash=createHash('md5');
  const expectedSize=Number(meta.size);
  let length=0;
  await pipeline(stream,new Transform({transform(chunk,encoding,done){
   length+=chunk.length;
   if(length>expectedSize)return done(Error('Video changed during preview.'));
   hash.update(chunk);done(null,chunk);
  }}),createWriteStream(file,{mode:0o600,flags:'wx'}),{signal});
  if(length!==expectedSize||hash.digest('hex')!==meta.md5Checksum)return null;
  return await decodePoster(file,formats[meta.mimeType]);
 }finally{
  try{if(directory)await rm(directory,{recursive:true,force:true});}
  finally{active=false;}
 }
}
module.exports={available,canRenderPoster,renderVideoPoster,MAX_POSTER_SOURCE};
