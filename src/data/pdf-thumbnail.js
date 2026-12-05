'use strict';
const {spawn}=require('node:child_process');
const {accessSync,constants}=require('node:fs');
const path=require('node:path');
const MAX_PDF_BYTES=8*1024**2;
const MAX_OUTPUT_BYTES=512*1024;
function executable(name){
 return (process.env.PATH||'').split(path.delimiter).some(directory=>{
  if(!path.isAbsolute(directory))return false;
  try{accessSync(path.join(directory,name),constants.X_OK);return true;}catch{return false;}
 });
}
// Poppler is optional. Require a Linux resource limiter as well; otherwise
// preserve the browser's original PDF preview rather than run an unbounded decoder.
const available=process.platform==='linux'&&executable('prlimit')&&executable('pdftoppm');
let active=false;
async function renderPdfThumbnail(bytes){
 if(!available||active||bytes.length>MAX_PDF_BYTES||bytes.subarray(0,5).toString()!=='%PDF-')return null;
 active=true;
 try{return await new Promise(resolve=>{
  const child=spawn('prlimit',['--as=536870912','--cpu=6','--','pdftoppm','-f','1','-l','1','-singlefile',
   '-scale-to','480','-jpeg','-jpegopt','quality=85','-'],
  {env:{PATH:process.env.PATH,LANG:'C'},stdio:['pipe','pipe','ignore'],signal:AbortSignal.timeout(8000),killSignal:'SIGKILL'});
  const chunks=[];let size=0,failed=false;
  child.on('error',()=>{failed=true;});
  child.stdin.on('error',()=>{});
  child.stdout.on('data',chunk=>{
   size+=chunk.length;
   if(size>MAX_OUTPUT_BYTES){failed=true;child.kill('SIGKILL');}
   else if(!failed)chunks.push(chunk);
  });
  child.on('close',code=>{
   const data=!failed&&code===0?Buffer.concat(chunks):null;
   resolve(data?.[0]===255&&data[1]===216?data:null);
  });
  child.stdin.end(bytes);
 });}finally{active=false;}
}
module.exports={available,renderPdfThumbnail,MAX_PDF_BYTES};
