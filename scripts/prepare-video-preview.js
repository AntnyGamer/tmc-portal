'use strict';
const {spawnSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {constants,createReadStream}=require('node:fs');
const {copyFile,mkdir,mkdtemp,rm,rmdir}=require('node:fs/promises');
const path=require('node:path');
const {previewAssetName}=require('../video-tickets');

function ffmpeg(args){
 const result=spawnSync('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-n',...args],{stdio:'inherit'});
 if(result.error)throw result.error;
 if(result.status!==0)throw Error('FFmpeg could not prepare the video.');
}

async function main(){
 const [id,original,outputDirectory]=process.argv.slice(2);
 if(!original||!outputDirectory||!previewAssetName(id,'0'.repeat(32),'mp4'))
  throw Error('Usage: node scripts/prepare-video-preview.js DRIVE_FILE_ID ORIGINAL_FILE OUTPUT_DIRECTORY');
 const hash=createHash('md5');
 for await(const chunk of createReadStream(original))hash.update(chunk);
 const checksum=hash.digest('hex');
 const output=path.resolve(outputDirectory);
 await mkdir(output,{recursive:true});
 const temporary=await mkdtemp(path.join(output,'.prepare-video-'));
 const videoName=previewAssetName(id,checksum,'mp4'),posterName=previewAssetName(id,checksum,'jpg');
 const video=path.join(temporary,videoName),poster=path.join(temporary,posterName);
 const targetVideo=path.join(output,videoName),targetPoster=path.join(output,posterName);
 try{
  ffmpeg(['-i',original,'-map','0:v:0','-map','0:a:0?',
   '-vf','scale=w=min(iw\\,1280):h=min(ih\\,1280):force_original_aspect_ratio=decrease:force_divisible_by=2',
   '-c:v','libx264','-preset','fast','-crf','20','-pix_fmt','yuv420p','-c:a','aac','-b:a','128k',
   '-movflags','+faststart',video]);
  ffmpeg(['-i',video,'-an','-vf','thumbnail=30,scale=480:-2','-frames:v','1','-update','1',poster]);
  await copyFile(video,targetVideo,constants.COPYFILE_EXCL);
  try{await copyFile(poster,targetPoster,constants.COPYFILE_EXCL);}
  catch(error){await rm(targetVideo);throw error;}
  console.log(targetVideo);console.log(targetPoster);
 }finally{
  await rm(video,{force:true});await rm(poster,{force:true});await rmdir(temporary);
 }
}

main().catch(error=>{console.error(error.message);process.exitCode=1;});
