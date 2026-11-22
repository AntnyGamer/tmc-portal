'use strict';
const crypto=require('node:crypto');
const {Readable}=require('node:stream');
const {open}=require('node:fs/promises');
const {UserRefreshClient}=require('google-auth-library');
const {isVideo,PREVIEW_ASSET_PREFIX,previewAssetName,previewAssetSource}=require('./video-tickets');
const {serveVideo}=require('./video-worker/index.mjs');
const {MAX_SOURCE_BYTES,prepareVideo,preparePoster}=require('./video-preparation');

// Each instance is restricted to one explicit folder: shared or admin-only.
// Never set either folder to the unrestricted "TMC Files" parent, which contains donor records.
const DEFAULT_FOLDER='1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39';
const API='https://www.googleapis.com/drive/v3/files';
const UPLOAD='https://www.googleapis.com/upload/drive/v3/files';
const MAX_BYTES=25*1024*1024;
const MAX_THUMBNAIL_BYTES=2*1024*1024;
const PREVIEW_TYPES=new Set(['application/pdf','image/jpeg','image/png','image/webp','text/plain','text/csv']);
const MIME_BY_EXT=Object.freeze({
 '.pdf':'application/pdf','.png':'image/png','.jpg':'image/jpeg',
 '.jpeg':'image/jpeg','.webp':'image/webp','.txt':'text/plain',
 '.csv':'text/csv',
 '.docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
 '.xlsx':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
 '.pptx':'application/vnd.openxmlformats-officedocument.presentationml.presentation'
});
const FOLDER_MIME='application/vnd.google-apps.folder';
const NATIVE_TYPES=new Set([
 'application/vnd.google-apps.document',
 'application/vnd.google-apps.spreadsheet',
 'application/vnd.google-apps.presentation',
 'application/vnd.google-apps.drawing'
]);
function failure(message,status=503){return Object.assign(Error(message),{status});}
function driveConnectionFailure(error){
 // Log only fixed categories; upstream error messages may include tokens or private file data.
 const googleCode=error?.response?.data?.error;
 const reason=typeof googleCode==='string'?googleCode:googleCode?.status;
 const category=reason==='invalid_grant'?'expired_or_revoked':
  reason==='invalid_client'||reason==='unauthorized_client'?'client_configuration':
  reason==='insufficient_scope'||reason==='PERMISSION_DENIED'||error?.response?.status===403?'permission_denied':
  error?.message==='Wrong Google account'?'wrong_account':'request_failed';
 console.error('Google Drive connection failure:',category);
 return failure(category==='expired_or_revoked'?
  'Google Drive authorization expired or was revoked. Ask an administrator to reconnect it.':
  'Google Drive is unavailable. Ask an administrator to check the connection.');
}
function safeName(name){
 if(typeof name!=='string')return null;
 const clean=name.trim();
 return clean&&clean.length<=160&&!/[\\/\u0000-\u001f\u007f]/.test(clean)&&clean!=='.'&&clean!=='..'?clean:null;
}
function mimeFor(name){
 const match=/\.[^.]+$/.exec(name||'');
 return match?MIME_BY_EXT[match[0].toLowerCase()]||null:null;
}
function validId(id){return typeof id==='string'&&/^[a-zA-Z0-9_-]{10,120}$/.test(id);}
function reservedName(name){return String(name||'').startsWith(PREVIEW_ASSET_PREFIX);}
function responseHeader(response,name){return response.headers?.get?.(name)??response.headers?.[name];}
async function discard(stream){
 if(typeof stream?.destroy==='function')stream.destroy();
 else await stream?.cancel?.().catch(()=>{});
}
function safeFile(file){
 if(!file||typeof file!=='object'||!validId(file.id))return null;
 if(file.mimeType==='application/vnd.google-apps.shortcut')return null;
 if(file.mimeType?.startsWith('application/vnd.google-apps.')&&file.mimeType!==FOLDER_MIME&&!NATIVE_TYPES.has(file.mimeType))return null;
 return {id:file.id,name:String(file.name||'Untitled').slice(0,160),mimeType:file.mimeType||'application/octet-stream',
  size:file.size?Number(file.size):null,modifiedTime:file.modifiedTime||null,createdTime:file.createdTime||null,
  hasThumbnail:file.hasThumbnail===true||Boolean(file.thumbnailLink)};
}
function createResourceDrive({credentialJson,folderId=DEFAULT_FOLDER,request:providedRequest}={}){
 const validFolder=validId(folderId);
 let connected=null;
 const enabled=()=>validFolder&&Boolean(credentialJson||providedRequest);
 async function request(options){
  if(!enabled())throw failure('Member resources are not connected yet.');
  if(providedRequest)return providedRequest(options);
  try{
   if(!connected){
    const credentials=JSON.parse(credentialJson);
    const owner=credentials?.type==='authorized_user'&&credentials.refresh_token&&credentials.client_id&&credentials.client_secret;
    // A service account cannot own new files in this regular My Drive folder.
    // Require user OAuth so administrator uploads really work.
    if(!owner)throw Error('Google Drive owner OAuth authorization required');
    connected=(async()=>{
     const client=new UserRefreshClient({clientId:credentials.client_id,clientSecret:credentials.client_secret,refreshToken:credentials.refresh_token});
     // Drive's about endpoint validates the owner using the Drive scope itself;
     // the separate OAuth userinfo endpoint also needs an identity/email scope.
     const identity=await client.request({url:'https://www.googleapis.com/drive/v3/about',
      params:{fields:'user(emailAddress)'},timeout:10000,retry:false});
     if(identity.data?.user?.emailAddress!=='themoralcoalition@gmail.com')throw Error('Wrong Google account');
     return client;
    })();
   }
   return await (await connected).request({...options,timeout:options.timeout??15000,retry:false});
  }catch(error){
   connected=null;
   throw driveConnectionFailure(error);
  }
 }
 async function folderPath(id=folderId){
  const target=id||folderId;
  if(!validId(target))throw failure('Invalid resource folder.',400);
  const path=[],visited=new Set();
  let current=target;
  while(current!==folderId){
   if(visited.has(current)||visited.size>=40)throw failure('Resource folder not found.',404);
   visited.add(current);
   const {data}=await request({method:'GET',url:API+'/'+encodeURIComponent(current),params:{
    fields:'id,name,mimeType,trashed,parents',supportsAllDrives:true
   }});
   if(!data||data.id!==current||data.trashed||data.mimeType!==FOLDER_MIME||
    !Array.isArray(data.parents)||data.parents.length!==1||!validId(data.parents[0]))
    throw failure('Resource folder not found.',404);
   path.unshift({id:data.id,name:String(data.name||'Untitled').slice(0,160)});
   current=data.parents[0];
  }
  path.unshift({id:folderId,name:'Resources'});
  return path;
 }
 async function browse(id=folderId,{pageToken}={}){
  if(pageToken!==undefined&&(typeof pageToken!=='string'||!pageToken||pageToken.length>8192||/[\u0000-\u0020\u007f]/.test(pageToken)))
   throw failure('Invalid resource page. Refresh the folder and try again.',400);
  const path=await folderPath(id);
  const parent=path[path.length-1].id;
  const {data}=await request({method:'GET',url:API,params:{
   q:`'${parent}' in parents and trashed = false and not name contains '${PREVIEW_ASSET_PREFIX}'`,fields:'nextPageToken,files(id,name,mimeType,size,modifiedTime,createdTime,hasThumbnail)',
   pageSize:100,orderBy:'name',supportsAllDrives:true,...(pageToken?{pageToken}:{})
  }});
  return {files:(data.files||[]).filter(file=>!reservedName(file?.name)).map(safeFile).filter(Boolean),path,nextPageToken:data.nextPageToken||null};
 }
 async function list(id=folderId){return (await browse(id)).files;}
 // The dashboard must count *files* in the entire resource tree, not
 // just folders on the root page. Query Drive for recent files and all child
 // folders; old files are excluded by Drive before they consume result pages.
 // Share one in-flight scan across signed-in members to avoid quota spikes.
 let recentValue=null,recentUntil=0,recentPending=null,recentGeneration=0;
 function invalidateRecentCount(){recentValue=null;recentUntil=0;recentGeneration++;}
 async function recentCount(){
  if(!enabled())throw failure('Member resources are not connected yet.');
  const now=Date.now();
  if(recentValue!==null&&now<recentUntil)return recentValue;
  if(recentPending?.generation===recentGeneration)return recentPending.promise;
  const generation=recentGeneration;
  let nextExpiry=Infinity;
  const pending=(async()=>{
   const cutoff=now-7*86400000;
   const cutoffQuery=new Date(cutoff-1).toISOString();
   const visited=new Set([folderId]),queue=[{id:folderId,depth:0}];
   let count=0,pages=0;
   async function scanFolder({id,depth}){
    let pageToken=null;
    const tokens=new Set();
    do{
     if(++pages>2000)throw failure('Resource count exceeds the safe scan limit.');
     const {data}=await request({method:'GET',url:API,params:{
      // Keep folder discovery possible, but let Drive filter old files.
      q:`'${id}' in parents and trashed = false and (mimeType = '${FOLDER_MIME}' or createdTime > '${cutoffQuery}') and not name contains '${PREVIEW_ASSET_PREFIX}'`,
      fields:'nextPageToken,files(id,name,mimeType,createdTime,parents)',
      pageSize:1000,supportsAllDrives:true,...(pageToken?{pageToken}:{})
     }});
     for(const file of data.files||[]){
      if(!safeFile(file)||reservedName(file.name)||file.parents?.length!==1||file.parents[0]!==id)continue;
      if(file.mimeType===FOLDER_MIME){
       if(visited.has(file.id))continue;
       if(depth>=39||visited.size>=500)throw failure('Resource count exceeds the safe folder limit.');
       visited.add(file.id);queue.push({id:file.id,depth:depth+1});
      }else if(file.createdTime){
       const created=Date.parse(file.createdTime);
       if(created>=cutoff){
        count++;
        nextExpiry=Math.min(nextExpiry,created+7*86400000);
       }
      }
     }
     pageToken=data.nextPageToken||null;
     if(pageToken){if(tokens.has(pageToken))throw failure('Google Drive returned repeated resource pages.');tokens.add(pageToken);}
    }while(pageToken);
   }
   while(queue.length)await Promise.all(queue.splice(0,4).map(scanFolder));
   // Every waiter, including those sharing this promise, must get a current
   // result if an upload or deletion occurred during the Drive traversal.
   if(generation!==recentGeneration)return recentCount();
   // Reuse the result for a minute at most, or until the first 7-day expiry.
   recentValue=count;recentUntil=Math.min(Date.now()+60_000,nextExpiry);
   return count;
  })();
  recentPending={generation,promise:pending};
  try{return await pending;}
  finally{if(recentPending?.promise===pending)recentPending=null;}
 }
 async function readMetadata(id,fields='',allowPreviewAsset=false){
  if(!validId(id))throw failure('Invalid resource ID.',400);
  const {data}=await request({method:'GET',url:API+'/'+encodeURIComponent(id),params:{
   fields:'id,name,mimeType,size,modifiedTime,createdTime,trashed,parents,hasThumbnail'+fields,
   supportsAllDrives:true
  }});
  if(data?.id!==id||data.trashed||!Array.isArray(data.parents)||data.parents.length!==1||!safeFile(data)||
   (!allowPreviewAsset&&reservedName(data.name)))
   throw failure('Resource not found.',404);
  return data;
 }
 async function checkedMetadata(id,fields=''){
  const data=await readMetadata(id,fields);
  await folderPath(data.parents[0]);
  return data;
 }
 async function lookup(id){
  return safeFile(await checkedMetadata(id));
 }
 async function findVideoAsset(source,extension){
  const name=previewAssetName(source.id,source.md5Checksum,extension);
  if(!name)return null;
  const parent=source.parents[0];
  const mimeType=extension==='mp4'?'video/mp4':'image/jpeg';
  const {data}=await request({method:'GET',url:API,params:{
   q:`'${parent}' in parents and trashed = false and name = '${name}' and mimeType = '${mimeType}'`,
   fields:'files(id,name,mimeType,parents,size)',pageSize:10,supportsAllDrives:true
  }});
  return safeFile((data.files||[]).find(file=>file?.name===name&&file.mimeType===mimeType&&
   file.parents?.length===1&&file.parents[0]===parent&&validId(file.id)&&Number(file.size)>0));
 }
 // Read both prepared assets with one scoped Drive search. The results are
 // still checked locally for exact names, types, parent and nonempty sizes.
 async function findVideoPreviewAssets(source){
  const parent=source.parents[0];
  const names=['mp4','jpg'].map(ext=>previewAssetName(source.id,source.md5Checksum,ext));
  if(names.some(name=>!name))return {playback:null,poster:null};
  const types=['video/mp4','image/jpeg'];
  const found=[null,null];
  let pageToken;
  // Drive may return fewer than pageSize items and still supply a next page.
  // Include MIME filters to avoid unrelated files with duplicate names.
  for(let page=0;page<20;page++){
   const {data}=await request({method:'GET',url:API,params:{
    q:`'${parent}' in parents and trashed = false and ((name = '${names[0]}' and mimeType = '${types[0]}') or (name = '${names[1]}' and mimeType = '${types[1]}'))`,
    fields:'nextPageToken,files(id,name,mimeType,parents,size)',pageSize:100,supportsAllDrives:true,
    ...(pageToken?{pageToken}:{})
   }});
   for(const file of data.files||[]){
    const index=names.indexOf(file?.name);
    if(index<0||found[index]||file.mimeType!==types[index]||
     file.parents?.length!==1||file.parents[0]!==parent||
     !validId(file.id)||!Number.isFinite(Number(file.size))||Number(file.size)<=0)continue;
    found[index]=safeFile(file);
   }
   pageToken=data.nextPageToken||null;
   if(!pageToken||found.every(Boolean))break;
  }
  return {playback:found[0],poster:found[1]};
 }
 async function videoPreviewInfo(id,forceCompatible=false){
  const source=await checkedMetadata(id,',md5Checksum,videoMediaMetadata(durationMillis)');
  const duration=Number(source.videoMediaMetadata?.durationMillis);
  const preferCompatible=isVideo(source)&&duration>0&&Number(source.size)*8000/duration>16_000_000&&
   Number(source.size)<=MAX_SOURCE_BYTES&&/^[a-f0-9]{32}$/.test(source.md5Checksum||'');
  const playable=isVideo(source)&&(forceCompatible||preferCompatible);
  const {playback,poster}=playable?await findVideoPreviewAssets(source):{playback:null,poster:null};
  return {source,preferCompatible,playback,poster:playback?poster:null};
 }
 async function uploadVideoAsset(source,localPath,extension,signal){
  const name=previewAssetName(source.id,source.md5Checksum,extension);
  const type=extension==='mp4'?'video/mp4':'image/jpeg';
  const input=await open(localPath,'r');
  try{
   const {size}=await input.stat();
   if(!size||extension==='jpg'&&size>MAX_THUMBNAIL_BYTES)throw failure('The prepared file has an invalid size.');
   const initial=await request({method:'POST',url:UPLOAD,signal,redirect:'error',
    params:{uploadType:'resumable',fields:'id,name,mimeType,size',supportsAllDrives:true},
    headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':type,'X-Upload-Content-Length':String(size)},
    data:{name,mimeType:type,parents:source.parents}
   });
   let url;
   try{url=new URL(responseHeader(initial,'location'));}catch{throw failure('Google Drive did not start the upload.');}
   if(url.origin!=='https://www.googleapis.com'||url.username||url.password||url.hash||url.pathname!=='/upload/drive/v3/files')
    throw failure('Google Drive returned an invalid upload session.');
   const uploadOptions={method:'PUT',url:url.href,signal,redirect:'manual',timeout:60_000,
    validateStatus:status=>status===200||status===201||status===308};
   let offset=0,retries=0;
   // Drive acknowledges each chunk before the next is sent, so one 4 MiB
   // buffer can be reused instead of allocating one for every upload part.
   const buffer=Buffer.allocUnsafe(Math.min(4*1024*1024,size));
   while(offset<size){
    const chunk=buffer.subarray(0,Math.min(buffer.length,size-offset));
    const {bytesRead}=await input.read(chunk,0,chunk.length,offset);
    if(bytesRead!==chunk.length)throw failure('The prepared file could not be read.');
    let result;
    try{
     result=await request({...uploadOptions,headers:{'Content-Type':type,'Content-Length':String(chunk.length),
      'Content-Range':`bytes ${offset}-${offset+chunk.length-1}/${size}`},data:chunk});
    }catch(error){
     if(signal.aborted||retries>=2)throw error;
     result=await request({...uploadOptions,headers:{'Content-Length':'0','Content-Range':'bytes */'+size},data:Buffer.alloc(0)});
    }
    if(result.status===200||result.status===201){
     if(!validId(result.data?.id)||result.data.name!==name)throw failure('Google Drive did not confirm the prepared file.');
     return;
    }
    const range=responseHeader(result,'range');
    const progress=range?/^bytes=0-(\d+)$/.exec(range):null;
    const next=range?(progress?Number(progress[1])+1:NaN):0;
    if(!Number.isSafeInteger(next)||next<offset||next>=size||next>offset+chunk.length)
     throw failure('Google Drive reported unexpected upload progress.');
    retries=next===offset?retries+1:0;
    if(retries>2)throw failure('The upload stopped making progress.');
    offset=next;
   }
  }finally{await input.close();}
 }
 async function prepareVideoCopy(original){
  async function currentSource(){
   const source=await checkedMetadata(original.id,',md5Checksum');
   if(!isVideo(source)||source.md5Checksum!==original.md5Checksum||source.parents[0]!==original.parents[0])
    throw failure('The original video changed during preparation.',409);
   return source;
  }
  async function downloadForPreparation(file,message,signal){
   const response=await serveVideo(new Request('https://portal.invalid/',{signal}),file.id,'watch',
    {...file,accessToken:await accessToken()});
   if(!response.ok||!response.body){await discard(response.body);throw failure(message);}
   return response.body;
  }
  async function publishPreparedAsset(localPath,extension,signal){
   const current=await currentSource();
   if(!await findVideoAsset(current,extension))await uploadVideoAsset(current,localPath,extension,signal);
  }
  const source=await currentSource();
  const {playback:prior,poster}=await findVideoPreviewAssets(source);
  if(prior){
   if(poster)return;
   await preparePoster(prior,{
    download:signal=>downloadForPreparation(prior,'The playable copy cannot be read.',signal),
    publish:publishPreparedAsset
   });
   return;
  }
  await prepareVideo(source,{
   download:signal=>downloadForPreparation(source,'Google Drive could not deliver the original video.',signal),
   publish:publishPreparedAsset
  });
 }
 // The original Drive file remains untouched. Preview copies are permanently
 // deleted (not moved to Trash) when no viewer holds the temporary lease.
 async function deletePreparedVideoAssets(source){
  // One Drive lookup locates both temporary assets. Delete a poster even if
  // its MP4 was already removed by a prior partial cleanup attempt.
  const {playback,poster}=await findVideoPreviewAssets(source);
  for(const prepared of [playback,poster]){
   if(!prepared)continue;
   await request({method:'DELETE',url:API+'/'+encodeURIComponent(prepared.id),
    params:{supportsAllDrives:true}});
  }
 }
 // Recovery after an interrupted browser/device/server session. Only exact
 // reserved preview names under this Drive's configured folder are deleted.
 async function purgeStaleVideoAssets(isActive,scope,olderThan){
  let token,checked=0,deleted=0;
  do{
   const {data}=await request({method:'GET',url:API,params:{
    // Google Drive can filter by creation date. Avoid downloading pages of
    // recent previews that local checks would discard as too young anyway.
    q:`name contains '${PREVIEW_ASSET_PREFIX}' and trashed = false and createdTime < '${new Date(olderThan).toISOString()}'`,
    fields:'nextPageToken,files(id,name,parents,createdTime,mimeType)',
    pageSize:100,supportsAllDrives:true,...(token?{pageToken:token}:{})
   }});
   for(const file of data.files||[]){
    const marker=previewAssetSource(file.name);
    if(!marker||file.mimeType!==(marker.extension==='mp4'?'video/mp4':'image/jpeg')||
     !validId(file.id)||!Array.isArray(file.parents)||file.parents.length!==1||
     !Number.isFinite(Date.parse(file.createdTime))||Date.parse(file.createdTime)>=olderThan||
     isActive(scope,marker.id,marker.checksum))continue;
    try{await folderPath(file.parents[0]);}catch{continue;}
    await request({method:'DELETE',url:API+'/'+encodeURIComponent(file.id),
     params:{supportsAllDrives:true}});
    deleted++;
   }
   checked++;token=data.nextPageToken||null;
  }while(token&&checked<20);
  return deleted;
 }
 async function videoForTicket(id,mode){
  const file=await readMetadata(id,'',true);
  if(reservedName(file.name)){
   const marker=previewAssetSource(file.name);
   if(mode!=='watch'||marker?.extension!=='mp4'||file.mimeType!=='video/mp4')throw failure('Resource not found.',404);
   const source=await readMetadata(marker.id,',md5Checksum');
   // Check the current revision and shared parent before verifying its ancestry.
   if(!isVideo(source)||source.md5Checksum!==marker.checksum||source.parents[0]!==file.parents[0])
    throw failure('Resource not found.',404);
  }
  await folderPath(file.parents[0]);
  return safeFile(file);
 }
 async function thumbnail(id){
  // Never expose Drive thumbnailLink to the browser. It is short-lived and
  // may grant access to a private file; proxy only verified Google URLs.
  const meta=await checkedMetadata(id,',thumbnailLink,md5Checksum');
  // Drive can report hasThumbnail without exposing a usable thumbnailLink.
  // For raster images, serve the verified file itself as a last resort,
  // without exposing private Google URLs to the browser.
  const image=['image/jpeg','image/png','image/webp'].includes(meta.mimeType);
  const video=isVideo(meta);
  const original=async()=>{
   if(video){
    const poster=await findVideoAsset(meta,'jpg');
    if(!poster||poster.size>MAX_THUMBNAIL_BYTES)throw failure('Thumbnail is unavailable.',404);
    const response=await request({method:'GET',url:API+'/'+encodeURIComponent(poster.id),
     params:{alt:'media'},responseType:'stream'});
    if(responseHeader(response,'content-type')?.split(';')[0].toLowerCase()!=='image/jpeg'){
     await discard(response.data);throw failure('Thumbnail is unavailable.',404);
    }
    return {stream:response.data,mimeType:'image/jpeg',maxBytes:MAX_THUMBNAIL_BYTES};
   }
   if(!image||Number(meta.size)>MAX_BYTES)throw failure('Thumbnail is unavailable.',404);
   const response=await request({method:'GET',url:API+'/'+encodeURIComponent(id),
    params:{alt:'media'},responseType:'stream'});
   // Google Drive sometimes responds with application/octet-stream (or omits
   // Content-Type) for image bytes. Verify the actual PNG/JPEG/WebP magic
   // instead of rejecting a genuine picture based on the HTTP header.
   const stream=response.data;
   const iter=stream?.[Symbol.asyncIterator]?.();
   if(!iter)throw failure('Thumbnail is unavailable.',404);
   const head=[],signature=Buffer.alloc(12);
   let length=0;
   try{
    while(length<signature.length){
     const part=await iter.next();
     if(part.done)break;
     // A provider chunk can be much larger than 12 bytes. Inspect only
     // the signature without copying the entire chunk into a new buffer.
     const bytes=Buffer.isBuffer(part.value)?part.value:Buffer.from(part.value);
     head.push(bytes);
     const count=Math.min(bytes.length,signature.length-length);
     bytes.copy(signature,length,0,count);length+=count;
    }
    const format=signature.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'))?'image/png':
     signature[0]===0xff&&signature[1]===0xd8&&signature[2]===0xff?'image/jpeg':
     signature.toString('ascii',0,4)==='RIFF'&&signature.toString('ascii',8,12)==='WEBP'?'image/webp':null;
    if(format!==meta.mimeType)throw failure('Thumbnail is unavailable.',404);
    const verified=Readable.from((async function*(){
     try{
      for(const bytes of head)yield bytes;
      while(true){const part=await iter.next();if(part.done)break;yield part.value;}
     }finally{
      // Closing an active consumer also releases the upstream Drive response.
      await iter.return?.();
     }
    })());
    // A disconnect before the generator's first read skips its finally block.
    // Always release the upstream response when this wrapper closes.
    verified.once('close',()=>stream.destroy?.());
    return {stream:verified,mimeType:format,maxBytes:MAX_BYTES};
   }catch(error){stream.destroy?.();throw error;}
  };
  // Drive-generated thumbnails may flatten a PNG or WebP's transparent
  // pixels against white. Prefer verified original bytes so alpha survives.
  // The existing 25 MB image limit avoids turning huge files into thumbnails.
  if(['image/png','image/webp'].includes(meta.mimeType)&&Number(meta.size)>0&&Number(meta.size)<=MAX_BYTES)
   return original();
  if(!meta.thumbnailLink)return original();
  let url;
  try{url=new URL(meta.thumbnailLink);}
  catch{throw failure('Invalid preview thumbnail.',404);}
  if(url.protocol!=='https:'||!(/^(?:lh[3456]\.googleusercontent\.com|drive\.google\.com)$/.test(url.hostname))||
   url.username||url.password||url.port)throw failure('Invalid preview thumbnail.',404);
  let result;
  try{
   result=await request({method:'GET',url:url.href,responseType:'stream',
    redirect:'error',maxRedirects:0,timeout:10_000});
  }catch(error){
   if(image||video)return original();
   throw error;
  }
  const type=String(responseHeader(result,'content-type')||'').split(';')[0].toLowerCase();
  if(!['image/jpeg','image/png','image/webp','image/gif'].includes(type)){
   await discard(result.data);
   if(image||video)return original();
   throw failure('Thumbnail is unavailable.',404);
  }
  return {stream:result.data,mimeType:type,maxBytes:MAX_THUMBNAIL_BYTES};
 }
 async function download(id,{preview=false}={}){
  const file=await lookup(id);
  if(file.mimeType===FOLDER_MIME)throw failure('Folders cannot be downloaded.',415);
  if(preview&&!PREVIEW_TYPES.has(file.mimeType)&&!NATIVE_TYPES.has(file.mimeType))
   throw failure('A full preview is unavailable for this file type. Download it instead.',415);
  if(!NATIVE_TYPES.has(file.mimeType)&&file.size>MAX_BYTES*2)throw failure('Resource is too large to download through the portal.',413);
  const native=NATIVE_TYPES.has(file.mimeType);
  const response=await request({method:'GET',
   url:API+'/'+encodeURIComponent(id)+(native?'/export':''),
   params:native?{mimeType:'application/pdf'}:{alt:'media'},
   responseType:'stream'
  });
  const name=native?file.name+'.pdf':file.name;
  return {stream:response.data,name,mimeType:native?'application/pdf':file.mimeType,maxBytes:MAX_BYTES*2};
 }
 async function upload({name,buffer,folder=folderId}){
  const clean=safeName(name),type=mimeFor(clean);
  if(!clean||reservedName(clean)||!type||!Buffer.isBuffer(buffer)||buffer.length<1||buffer.length>MAX_BYTES)throw failure('Upload a PDF, image, text, CSV or Office document up to 25 MB.',400);
  const path=await folderPath(folder);
  const metadata={name:clean,mimeType:type,parents:[path[path.length-1].id]};
  let response;
  // Google's multipart upload is for files <= 5 MB. Use a resumable session
  // for larger resources, sending the bytes in one PUT to avoid chunk overhead.
  if(buffer.length>5*1024*1024){
   const init=await request({method:'POST',url:UPLOAD,params:{uploadType:'resumable',fields:'id,name,mimeType,size,modifiedTime'},
    headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':type,'X-Upload-Content-Length':String(buffer.length)},
    data:metadata
   });
   const sessionUrl=init.headers?.location;
   let parsed;
   try{parsed=new URL(sessionUrl);}
   catch{throw failure('Google Drive did not start the upload.');}
   if(parsed.protocol!=='https:'||parsed.hostname!=='www.googleapis.com'||parsed.pathname!=='/upload/drive/v3/files'||
     parsed.username||parsed.password||parsed.port||parsed.hash)
    throw failure('Google Drive returned an invalid upload session.');
   response=await request({method:'PUT',url:parsed.href,
    headers:{'Content-Type':type,'Content-Length':String(buffer.length)},
    data:buffer,timeout:90_000
   });
  }else{
   const boundary='tmc'+crypto.randomBytes(16).toString('hex');
   const header=Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${type}\r\n\r\n`);
   const footer=Buffer.from(`\r\n--${boundary}--\r\n`);
   response=await request({method:'POST',url:UPLOAD,params:{uploadType:'multipart',fields:'id,name,mimeType,size,modifiedTime'},
    headers:{'Content-Type':`multipart/related; boundary=${boundary}`},
    data:Buffer.concat([header,buffer,footer])
   });
  }
  const result=safeFile(response.data);
  if(!result)throw failure('Google Drive did not confirm the upload.');
  return result;
 }
 async function accessToken(){
  // Caller must first use lookup() to verify the file's private folder.
  if(!connected)throw failure('Google Drive is unavailable.');
  try{
   const client=await connected;
   const response=await client.getAccessToken();
   if(typeof response?.token!=='string'||!response.token)throw Error('No access token');
   return response.token;
  }catch(error){throw driveConnectionFailure(error);}
 }
 async function rename(id,name){
  const clean=safeName(name);
  if(!clean||reservedName(clean))throw failure('Enter a valid file name.',400);
  const original=await lookup(id);
  const {data}=await request({method:'PATCH',url:API+'/'+encodeURIComponent(id),
   params:{fields:'id,name,mimeType,size,modifiedTime',supportsAllDrives:true},data:{name:clean}});
  return {...(safeFile(data)||{id,name:clean}),previousName:original.name};
 }
 async function trash(id){
  const original=await checkedMetadata(id,',md5Checksum');
  await request({method:'PATCH',url:API+'/'+encodeURIComponent(id),params:{supportsAllDrives:true},data:{trashed:true}});
  // Original files remain in Google Drive Trash. Unlike originals, generated
  // playback files and posters are disposable and must never linger after removal.
  if(isVideo(original)&&/^[a-f0-9]{32}$/.test(original.md5Checksum||'')){
   try{await deletePreparedVideoAssets(original);}
   catch(error){console.error('Video preview cleanup after trash failed:',error.code||error.name);}
  }
  return {ok:true,previousName:original.name};
 }
 return {enabled,list,browse,recentCount,invalidateRecentCount,lookup,thumbnail,download,upload,accessToken,rename,trash,folderId,videoPreviewInfo,prepareVideoCopy,deletePreparedVideoAssets,purgeStaleVideoAssets,videoForTicket};
}
module.exports={createResourceDrive,MAX_BYTES,safeName};
