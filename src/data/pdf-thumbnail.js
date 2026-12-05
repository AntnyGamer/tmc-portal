'use strict';
const {spawn}=require('node:child_process');
const {executable,collectJpeg}=require('../process-utils');
const MAX_PDF_BYTES=8*1024**2;
// Poppler is optional. Require a Linux resource limiter as well; otherwise
// preserve the browser's original PDF preview rather than run an unbounded decoder.
const available=process.platform==='linux'&&executable('prlimit')&&executable('pdftoppm');
let active=false;
async function renderPdfThumbnail(bytes){
 if(!available||active||bytes.length>MAX_PDF_BYTES||bytes.subarray(0,5).toString()!=='%PDF-')return null;
 active=true;
 try{
  const child=spawn('prlimit',['--as=536870912','--cpu=6','--','pdftoppm','-f','1','-l','1','-singlefile',
   '-scale-to','480','-jpeg','-jpegopt','quality=85','-'],
  {env:{PATH:process.env.PATH,LANG:'C'},stdio:['pipe','pipe','ignore'],signal:AbortSignal.timeout(8000),killSignal:'SIGKILL'});
  const result=collectJpeg(child);
  child.stdin.on('error',()=>{});
  child.stdin.end(bytes);
  return await result;
 }finally{active=false;}
}
module.exports={available,renderPdfThumbnail,MAX_PDF_BYTES};
