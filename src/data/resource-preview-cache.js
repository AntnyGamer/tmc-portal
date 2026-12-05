'use strict';
const {Readable,addAbortSignal}=require('node:stream');
const {spawn}=require('node:child_process');

const MB=1024**2;
const IMAGE_CODECS={'image/png':'png','image/jpeg':'mjpeg','image/webp':'webp'};

// Decode only the verified raster format, with bounded CPU, memory, output
// and runtime. WebP retains transparency; the Drive original is never changed.
function optimizeImage(bytes,type){
 const codec=IMAGE_CODECS[type];
 if(!codec)return Promise.resolve(null);
 return new Promise(resolve=>{
  const child=spawn('ffmpeg',['-hide_banner','-loglevel','error','-nostdin','-max_alloc',String(128*MB),
   '-protocol_whitelist','pipe','-max_pixels','25000000','-threads','1','-f','image2pipe','-c:v',codec,'-i','pipe:0',
   '-filter_threads','1','-vf','scale=w=min(iw\\,480):h=min(ih\\,480):force_original_aspect_ratio=decrease',
   '-frames:v','1','-c:v','libwebp','-quality','86','-threads','1','-f','webp','pipe:1'],
   {env:{PATH:process.env.PATH,LANG:'C'},stdio:['pipe','pipe','ignore'],signal:AbortSignal.timeout(8000),killSignal:'SIGKILL'});
  let failed=false,size=0;
  const chunks=[];
  child.on('error',()=>{failed=true;});
  child.stdin.on('error',()=>{});
  child.stdout.on('data',chunk=>{
   size+=chunk.length;
   if(size>2*MB){failed=true;child.kill('SIGKILL');}
   else if(!failed)chunks.push(chunk);
  });
  child.on('close',code=>resolve(!failed&&code===0&&size>0&&size<bytes.length?
   {bytes:Buffer.concat(chunks),mimeType:'image/webp'}:null));
  child.stdin.end(bytes);
 });
}

// Keep private content only in bounded process memory. Callers must verify
// current Drive metadata and folder ancestry before every access, including hits.
function createPreviewCache({maxBytes=96*MB,maxEntries=256,ttlMs=30*60_000,maxConcurrent=2,now=Date.now,optimize=optimizeImage}={}){
 const items=new Map(),pending=new Map(),oversized=new Map();
 const entryLimit=Math.min(8*MB,maxBytes);
 function rememberOversized(key){
  oversized.delete(key);oversized.set(key,now()+6*60*60_000);
  while(oversized.size>maxEntries)oversized.delete(oversized.keys().next().value);
 }
 let retained=0;
 function remove(key){
  const entry=items.get(key);
  if(entry){retained-=entry.bytes.length;items.delete(key);}
 }
 function oldestWarmKey(){
  for(const [key,entry] of items)if(entry.warm)return key;
 }
 function result(entry){return {...entry,stream:Readable.from([entry.bytes]),maxBytes:entry.bytes.length};}
 async function load(key,loader,{thumbnail=false,warm=false,background=warm}={}){
  if(!key)return warm?null:loader();
  const timestamp=now();
  for(const [id,entry] of items)if(entry.expires<=timestamp)remove(id);
  const cached=items.get(key);
  if(cached&&cached.expires>now()){
   if(!background){cached.warm=false;items.delete(key);items.set(key,cached);}
   return warm?null:result(cached);
  }
  remove(key);
  // An unchanged, uncacheably large export should not be downloaded every
  // warming cycle. Interactive callers can still stream it normally.
  if(!thumbnail&&oversized.has(key)){
   if(oversized.get(key)>timestamp)return warm?null:loader();
   oversized.delete(key);
  }
  const pendingLoad=pending.get(key);
  if(pendingLoad){
   // A foreground request joining a background fill makes the result
   // interactive before the eviction decision, not after it.
   if(!background)pendingLoad.background=false;
   const entry=await pendingLoad.task;
   if(!entry)return warm?null:loader();
   if(!background&&items.get(key)===entry){entry.warm=false;items.delete(key);items.set(key,entry);}
   return warm?null:result(entry);
  }
  // Interactive requests retain their existing streaming fallback when the
  // background workers are busy. Background warming never joins an unbounded queue.
  if(pending.size>=maxConcurrent)return warm?null:loader();
  if(background&&(retained>=maxBytes||items.size>=maxEntries)&&oldestWarmKey()===undefined)return warm?null:loader();
  const loadState={background,task:null};
  const task=(async()=>{
   const file=await loader();
   const chunks=[];let length=0;
   for await(const chunk of addAbortSignal(AbortSignal.timeout(30_000),file.stream)){
    const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
    length+=bytes.length;
    if(length>file.maxBytes)throw Error('Resource exceeds preview limit.');
    if(!thumbnail&&warm&&loadState.background&&length>entryLimit){
     rememberOversized(key);return null;
    }
    chunks.push(bytes);
   }
   let bytes=Buffer.concat(chunks),mimeType=file.mimeType;
   if(thumbnail&&!file.optimized&&IMAGE_CODECS[mimeType]&&bytes.length<=25*MB){
    const optimized=await optimize(bytes,mimeType).catch(()=>null);
    if(optimized){bytes=optimized.bytes;mimeType=optimized.mimeType;}
   }
   const entry={bytes,mimeType,name:file.name,expires:now()+ttlMs,warm:loadState.background};
   if(!thumbnail&&bytes.length>entryLimit)rememberOversized(key);
   if(bytes.length<=entryLimit){
    while(items.size&&(retained+bytes.length>maxBytes||items.size>=maxEntries)){
     const disposable=oldestWarmKey();
     if(disposable!==undefined)remove(disposable);
     else if(!loadState.background)remove(items.keys().next().value);
     else break;
    }
    if(items.size<maxEntries&&retained+bytes.length<=maxBytes){items.set(key,entry);retained+=bytes.length;}
   }
   return entry;
  })();
  loadState.task=task;pending.set(key,loadState);
  try{const entry=await task;return warm?null:result(entry);}
  finally{pending.delete(key);}
 }
 return {load};
}
module.exports={createPreviewCache,optimizeImage};
