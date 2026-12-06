'use strict';
const {spawn}=require('node:child_process');
const {mkdtemp,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {executable,collectJpeg}=require('../process-utils');
const {downloadVerifiedVideo,videoDemuxerArgs}=require('./video-preparation');

const MAX_POSTER_SOURCE=16*1024**2;
const POSTER_MIME_TYPES=new Set(['video/mp4','video/quicktime','video/webm']);
const available=process.platform==='linux'&&executable('ffmpeg')&&executable('prlimit');
let active=false;
function canRenderPoster(meta){
 const size=Number(meta.size);
 return POSTER_MIME_TYPES.has(meta.mimeType)&&Number.isSafeInteger(size)&&size>0&&size<=MAX_POSTER_SOURCE&&
  /^[a-f0-9]{32}$/.test(meta.md5Checksum||'');
}
function decodePoster(file,mimeType){
 const child=spawn('prlimit',['--as=1073741824','--cpu=6','--','ffmpeg','-hide_banner','-loglevel','error','-nostdin','-max_alloc','134217728',
  '-protocol_whitelist','file,pipe','-max_pixels','25000000','-threads','1',...videoDemuxerArgs(mimeType),'-i',file,'-map','0:v:0','-an','-sn','-dn',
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
  const stream=await download(signal);
  const verified=await downloadVerifiedVideo(stream,file,meta.size,meta.md5Checksum,signal,{
   mode:0o600,
   overflowMessage:'Video changed during preview.'
  });
  if(!verified)return null;
  return await decodePoster(file,meta.mimeType);
 }finally{
  try{if(directory)await rm(directory,{recursive:true,force:true});}
  finally{active=false;}
 }
}
module.exports={available,canRenderPoster,renderVideoPoster,MAX_POSTER_SOURCE};
