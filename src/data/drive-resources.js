'use strict';
const crypto=require('node:crypto');
const {Readable,addAbortSignal}=require('node:stream');
const {MAX_PDF_BYTES}=require('./pdf-thumbnail');
const {canRenderPoster}=require('../video/video-poster');
const {open}=require('node:fs/promises');
const {UserRefreshClient}=require('google-auth-library');
const {MEMBER_UPLOAD_BYTES,LEADERSHIP_UPLOAD_BYTES,checkUploadSize}=require('./resource-upload');
const {isVideo,PREVIEW_ASSET_PREFIX,previewAssetName,previewAssetSource}=require('../video/video-tickets');
const {serveVideo}=require('../../video-worker/index.mjs');
const {MAX_SOURCE_BYTES,prepareVideo}=require('../video/video-preparation');

// Each instance is restricted to one explicit folder: shared or admin-only.
// Never set either folder to the unrestricted "TMC Files" parent, which contains donor records.
const DEFAULT_FOLDER='1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39';
const API='https://www.googleapis.com/drive/v3/files';
const UPLOAD='https://www.googleapis.com/upload/drive/v3/files';
const MULTIPART_BYTES=5*1024*1024;
const UPLOAD_CHUNK_BYTES=4*1024*1024;
const MAX_THUMBNAIL_BYTES=2*1024*1024;
const MAX_ORIGINAL_THUMBNAIL_BYTES=25*1024*1024;
let localPdfThumbnailRunning=false;
const PREVIEW_TYPES=new Set(['application/pdf','image/jpeg','image/png','image/webp','text/plain','text/csv']);
const MIME_BY_EXT=Object.freeze({
 '.mp4':'video/mp4','.webm':'video/webm','.mov':'video/quicktime',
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
function resourceUploadMetadata(name,videoOnly){
 const clean=safeName(name);
 if(!clean||reservedName(clean))throw failure('Enter a valid file name.',400);
 const extension=/\.[^.]+$/.exec(clean)?.[0].toLowerCase();
 const type=MIME_BY_EXT[extension];
 if(videoOnly&&!type?.startsWith('video/'))
  throw failure('Choose an MP4, WebM or MOV video.',403);
 if(!type)throw failure('Choose a PDF, image, text, CSV, Office document or MP4, WebM or MOV video.',400);
 return {name:clean,mimeType:type};
}
function matchesVideoContainer(type,header){
 if(type==='video/webm')return header.readUInt32BE(0)===0x1a45dfa3&&
  header.includes(Buffer.from([0x42,0x82,0x84,0x77,0x65,0x62,0x6d]));
 const size=header.readUInt32BE(0),atom=header.toString('ascii',4,8);
 if(atom==='ftyp')return size===1||size>=12;
 return type==='video/quicktime'&&size>=8&&['moov','mdat','wide','free','skip'].includes(atom);
}
function validId(id){return typeof id==='string'&&/^[a-zA-Z0-9_-]{10,120}$/.test(id);}
function reservedName(name){return String(name||'').startsWith(PREVIEW_ASSET_PREFIX);}
function responseHeader(response,name){return response.headers?.get?.(name)??response.headers?.[name];}
async function discard(stream){
 if(typeof stream?.destroy==='function')stream.destroy();
 else await stream?.cancel?.().catch(()=>{});
}
function supportedResourceType(mimeType){
 return !mimeType?.startsWith('application/vnd.google-apps.')||mimeType===FOLDER_MIME||NATIVE_TYPES.has(mimeType);
}
function safeFile(file){
 if(!file||typeof file!=='object'||!validId(file.id)||!supportedResourceType(file.mimeType))return null;
 return {id:file.id,name:String(file.name||'Untitled').slice(0,160),mimeType:file.mimeType||'application/octet-stream',
  size:file.size?Number(file.size):null,modifiedTime:file.modifiedTime||null,createdTime:file.createdTime||null,
  hasThumbnail:file.hasThumbnail===true||Boolean(file.thumbnailLink)};
}
function createResourceDrive({credentialJson,folderId=DEFAULT_FOLDER,request:providedRequest,previewCache,pdfThumbnail,videoPoster}={}){
 const validFolder=validId(folderId);
 let connected=null;
 const posterFailures=new Map();
 const enabled=()=>validFolder&&Boolean(credentialJson||providedRequest);
 async function request(options,notFound){
  if(!enabled())throw failure('Member resources are not connected yet.');
  try{
   if(providedRequest)return await providedRequest(options);
   if(!connected){
    const credentials=JSON.parse(credentialJson);
    const owner=credentials?.type==='authorized_user'&&credentials.refresh_token&&credentials.client_id&&credentials.client_secret;
    // A service account cannot own new files in this regular My Drive folder.
    // Require user OAuth for portal uploads.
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
   if(notFound&&(error?.response?.status===404||error?.status===404))throw failure(notFound,404);
   if(providedRequest)throw error;
   connected=null;
   throw driveConnectionFailure(error);
  }
 }
 function visibleFile(file){
  const safe=safeFile(file);
  if(safe&&pdfThumbnail&&safe.mimeType==='application/pdf'&&safe.size>0&&safe.size<=MAX_PDF_BYTES)safe.hasThumbnail=true;
  return safe;
 }
 async function checkAccess(){
  const {data}=await request({method:'GET',url:API+'/'+encodeURIComponent(folderId),timeout:5000,params:{
   fields:'id,mimeType,trashed,capabilities(canListChildren)',supportsAllDrives:true
  }});
  if(data?.id!==folderId||data.trashed||data.mimeType!==FOLDER_MIME||data.capabilities?.canListChildren!==true)
   throw failure('Resource folder is unavailable.');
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
   }},'Resource folder not found.');
   if(!data||data.id!==current||data.trashed||data.mimeType!==FOLDER_MIME||
    !Array.isArray(data.parents)||data.parents.length!==1||!validId(data.parents[0]))
    throw failure('Resource folder not found.',404);
   path.push({id:data.id,name:String(data.name||'Untitled').slice(0,160)});
   current=data.parents[0];
  }
  path.push({id:folderId,name:'Resources'});
  return path.reverse();
 }
 function validateResourceListing(data){
  if(!Array.isArray(data?.files)||(data.incompleteSearch!==undefined&&data.incompleteSearch!==false)||
   (data.nextPageToken!=null&&typeof data.nextPageToken!=='string'))
   throw failure('Google Drive returned an incomplete resource listing.');
 }
 async function browse(id=folderId,{pageToken}={}){
  if(pageToken!==undefined&&(typeof pageToken!=='string'||!pageToken||pageToken.length>8192||/[\u0000-\u0020\u007f]/.test(pageToken)))
   throw failure('Invalid resource page. Refresh the folder and try again.',400);
  const path=await folderPath(id);
  const parent=path[path.length-1].id;
  const {data}=await request({method:'GET',url:API,params:{
   q:`'${parent}' in parents and trashed = false and not name contains '${PREVIEW_ASSET_PREFIX}'`,fields:'nextPageToken,incompleteSearch,files(id,name,mimeType,size,modifiedTime,createdTime,hasThumbnail)',
   pageSize:100,orderBy:'name',supportsAllDrives:true,...(pageToken?{pageToken}:{})
  }});
  validateResourceListing(data);
  const files=[];
  for(const file of data.files){
   if(reservedName(file?.name))continue;
   const safe=visibleFile(file);
   if(safe)files.push(safe);
  }
  return {files,path,nextPageToken:data.nextPageToken||null};
 }
 // Take a complete, validated snapshot of all file IDs below the resource
 // root. PostgreSQL tracks first availability, so moving existing files
 // between these folders does not turn them into new resources.
 async function scanResourceFiles({includeCreatedTime=true}={}){
  if(!enabled())throw failure('Member resources are not connected yet.');
  const files=new Map(),visited=new Set([folderId]);
  const queue=[{id:folderId,depth:0}];
  let pages=0;
  async function scanFolder({id,depth}){
   let pageToken=null;
   const tokens=new Set();
   do{
    if(++pages>2000)throw failure('Resource count exceeds the safe scan limit.');
    const {data}=await request({method:'GET',url:API,params:{
     q:`'${id}' in parents and trashed = false and not name contains '${PREVIEW_ASSET_PREFIX}'`,
     fields:includeCreatedTime?'nextPageToken,incompleteSearch,files(id,name,mimeType,createdTime,parents)':
      'nextPageToken,incompleteSearch,files(id,name,mimeType,parents)',
     pageSize:1000,supportsAllDrives:true,...(pageToken?{pageToken}:{})
    }});
    // A malformed successful response is not an empty folder: applying an
    // incomplete snapshot could incorrectly remove every tracked resource.
    validateResourceListing(data);
    for(const file of data.files){
     if(!file||typeof file!=='object'||!validId(file.id)||typeof file.name!=='string'||
      typeof file.mimeType!=='string'||!Array.isArray(file.parents))
      throw failure('Google Drive returned an incomplete resource listing.');
     if(!supportedResourceType(file.mimeType)||reservedName(file.name)||file.parents.length!==1||file.parents[0]!==id)continue;
     if(file.mimeType===FOLDER_MIME){
      if(visited.has(file.id))continue;
      if(depth>=39||visited.size>=500)throw failure('Resource count exceeds the safe folder limit.');
      visited.add(file.id);queue.push({id:file.id,depth:depth+1});
     }else if(!files.has(file.id))files.set(file.id,{id:file.id,createdTime:file.createdTime||null});
    }
    pageToken=data.nextPageToken||null;
    if(pageToken){
     if(tokens.has(pageToken))throw failure('Google Drive returned repeated resource pages.');
     tokens.add(pageToken);
    }
   }while(pageToken);
  }
  const active=new Map();
  while(queue.length||active.size){
   while(queue.length&&active.size<4){
    const folder=queue.shift();
    active.set(folder,scanFolder(folder).then(()=>folder));
   }
   // Like the original batch traversal, fail immediately on a rejected request.
   active.delete(await Promise.race(active.values()));
  }
  return [...files.values()];
 }
 async function readMetadata(id,fields='',allowPreviewAsset=false){
  if(!validId(id))throw failure('Invalid resource ID.',400);
  const {data}=await request({method:'GET',url:API+'/'+encodeURIComponent(id),params:{
   fields:'id,name,mimeType,size,modifiedTime,createdTime,trashed,parents,hasThumbnail'+fields,
   supportsAllDrives:true
  }},'Resource not found.');
  if(data?.id!==id||data.trashed||!Array.isArray(data.parents)||data.parents.length!==1||!supportedResourceType(data.mimeType)||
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
  return visibleFile(await checkedMetadata(id));
 }
 async function locate(id,paths=new Map()){
  const data=await readMetadata(id);
  if(data.mimeType===FOLDER_MIME)throw failure('Resource not found.',404);
  const parent=data.parents[0];
  if(!paths.has(parent))paths.set(parent,folderPath(parent));
  return {file:visibleFile(data),path:await paths.get(parent)};
 }
 // Query only the requested assets, sharing pagination and validation for
 // single-asset and combined lookups. Never treat a partial listing as absence.
 async function findVideoAssets(source,extensions){
  const parent=source.parents[0];
  const names=extensions.map(ext=>previewAssetName(source.id,source.md5Checksum,ext));
  const found=names.map(()=>null);
  if(names.some(name=>!name))return found;
  const types=extensions.map(ext=>ext==='mp4'?'video/mp4':'image/jpeg');
  const filters=names.map((name,i)=>"name = '"+name+"' and mimeType = '"+types[i]+"'");
  const condition=filters.length===1?filters[0]:'(('+filters.join(') or (')+'))';
  const tokens=new Set();
  let pageToken;
  for(let page=0;page<20;page++){
   const {data}=await request({method:'GET',url:API,params:{
    q:`'${parent}' in parents and trashed = false and ${condition}`,
    fields:'nextPageToken,incompleteSearch,files(id,name,mimeType,parents,size)',pageSize:100,supportsAllDrives:true,
    ...(pageToken?{pageToken}:{})
   }});
   if(!Array.isArray(data?.files)||(data.incompleteSearch!==undefined&&data.incompleteSearch!==false)||
    (data.nextPageToken!=null&&typeof data.nextPageToken!=='string'))
    throw failure('Google Drive returned an incomplete preview listing.');
   for(const file of data.files){
    const index=names.indexOf(file?.name);
    if(index<0||found[index]||file.mimeType!==types[index]||
     file.parents?.length!==1||file.parents[0]!==parent||!validId(file.id))continue;
    const size=Number(file.size);
    if(!Number.isFinite(size)||size<=0)continue;
    found[index]=safeFile(file);
   }
   pageToken=data.nextPageToken||null;
   if(!pageToken||found.every(Boolean))return found;
   if(tokens.has(pageToken))throw failure('Google Drive returned repeated preview pages.');
   tokens.add(pageToken);
  }
  throw failure('Google Drive preview listing exceeds the safe scan limit.');
 }
 async function videoSourceInfo(id){
  const source=await checkedMetadata(id,',md5Checksum,videoMediaMetadata(durationMillis)');
  const duration=Number(source.videoMediaMetadata?.durationMillis);
  const video=isVideo(source);
  const preferCompatible=video&&duration>0&&Number(source.size)*8000/duration>16_000_000&&
   Number(source.size)<=MAX_SOURCE_BYTES&&/^[a-f0-9]{32}$/.test(source.md5Checksum||'');
  return {source,preferCompatible};
 }
 async function uploadResumable(metadata,size,readChunk,signal){
  const type=metadata.mimeType;
  const initial=await request({method:'POST',url:UPLOAD,signal,redirect:'error',
   params:{uploadType:'resumable',fields:'id,name,mimeType,size,modifiedTime,createdTime',supportsAllDrives:true},
   headers:{'Content-Type':'application/json; charset=UTF-8','X-Upload-Content-Type':type,'X-Upload-Content-Length':String(size)},
   data:metadata
  });
  let url;
  try{url=new URL(responseHeader(initial,'location'));}catch{throw failure('Google Drive did not start the upload.');}
  if(url.origin!=='https://www.googleapis.com'||url.username||url.password||url.hash||url.pathname!=='/upload/drive/v3/files')
   throw failure('Google Drive returned an invalid upload session.');
  const uploadOptions={method:'PUT',url:url.href,signal,redirect:'manual',timeout:60_000,
   validateStatus:status=>status===200||status===201||status===308};
  let offset=0,retries=0;
  const buffer=Buffer.allocUnsafe(Math.min(UPLOAD_CHUNK_BYTES,size));
  while(offset<size){
   const chunk=buffer.subarray(0,Math.min(buffer.length,size-offset));
   await readChunk(chunk,offset);
   let result;
   try{
    result=await request({...uploadOptions,headers:{'Content-Type':type,'Content-Length':String(chunk.length),
     'Content-Range':`bytes ${offset}-${offset+chunk.length-1}/${size}`},data:chunk});
   }catch(error){
    if(signal?.aborted||retries>=2)throw error;
    result=await request({...uploadOptions,headers:{'Content-Length':'0','Content-Range':'bytes */'+size},data:Buffer.alloc(0)});
   }
   if(result.status===200||result.status===201){
    if(!validId(result.data?.id)||result.data.name!==metadata.name||Number(result.data.size)!==size)
     throw failure('Google Drive did not confirm the complete file.');
    return result.data;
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
 }
 async function prepareVideoCopy(original,{publish,workspace,maxOutputBytes}){
  async function currentSource(){
   const source=await checkedMetadata(original.id,',md5Checksum');
   if(!isVideo(source)||source.md5Checksum!==original.md5Checksum||source.parents[0]!==original.parents[0])
    throw failure('The original video changed during preparation.',409);
   return source;
  }
  const source=await currentSource();
  await prepareVideo(source,{
   workspace,maxOutputBytes,
   download:async signal=>{
    const response=await serveVideo(new Request('https://portal.invalid/',{signal}),source.id,'watch',
     {...source,accessToken:await accessToken()});
    if(!response.ok||!response.body){
     await discard(response.body);
     throw failure('Google Drive could not deliver the original video.');
    }
    return response.body;
   },
   publish:async(localPath,extension,signal)=>{
    await currentSource();
    return publish(localPath,extension,signal);
   }
  });
 }
 // The original Drive file remains untouched. Preview copies are permanently
 // deleted (not moved to Trash) when no viewer holds the temporary lease.
 async function deletePreparedVideoAssets(source){
  // One Drive lookup locates both temporary assets. Delete a poster even if
  // its MP4 was already removed by a prior partial cleanup attempt.
  const assets=await findVideoAssets(source,['mp4','jpg']);
  for(const prepared of assets){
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
   if(!isVideo(source)||source.md5Checksum!==marker.checksum||source.parents[0]!==file.parents[0])
    throw failure('Resource not found.',404);
  }
  await folderPath(file.parents[0]);
  return safeFile(file);
 }
 async function thumbnail(id,{warm=false}={}){
  // Never expose Drive thumbnailLink to the browser. It is short-lived and
  // may grant access to a private file; proxy only verified Google URLs.
  const meta=await checkedMetadata(id,',thumbnailLink,md5Checksum,version');
  const key=meta.version?folderId+':thumbnail:'+id+':'+meta.version:null;
  const loader=()=>loadThumbnail(meta,{warm});
  return previewCache?previewCache.load(key,loader,{thumbnail:meta.mimeType!=='application/pdf',warm}):warm?null:loader();
 }
 async function loadThumbnail(meta,{warm=false}={}){
  const id=meta.id;
  // Drive can report hasThumbnail without exposing a usable thumbnailLink.
  // For raster images, serve the verified file itself as a last resort,
  // without exposing private Google URLs to the browser.
  const image=['image/jpeg','image/png','image/webp'].includes(meta.mimeType);
  const video=isVideo(meta),size=Number(meta.size);
  const original=async()=>{
   if(pdfThumbnail&&meta.mimeType==='application/pdf'&&size>0&&size<=MAX_PDF_BYTES){
    // Bound the download as well as the converter, including interactive
    // requests that bypass a busy preview cache.
    if(localPdfThumbnailRunning)throw failure('Thumbnail is unavailable.',404);
    localPdfThumbnailRunning=true;
    try{
     const file=safeFile(meta),key=meta.version?folderId+':preview:'+id+':'+meta.version:null;
     const pdf=previewCache?await previewCache.load(key,()=>loadDownload(file,true),{background:warm}):await loadDownload(file,true);
     const chunks=[];let length=0;
     for await(const chunk of addAbortSignal(AbortSignal.timeout(30_000),pdf.stream)){
      length+=chunk.length;
      if(length>MAX_PDF_BYTES)throw failure('Thumbnail is unavailable.',404);
      chunks.push(chunk);
     }
     const bytes=await pdfThumbnail(Buffer.concat(chunks));
     if(!bytes)throw failure('Thumbnail is unavailable.',404);
     return {stream:Readable.from([bytes]),mimeType:'image/jpeg',maxBytes:MAX_THUMBNAIL_BYTES};
    }finally{localPdfThumbnailRunning=false;}
   }
   if(video){
    const [poster]=await findVideoAssets(meta,['jpg']);
    if(!poster||poster.size>MAX_THUMBNAIL_BYTES){
     if(videoPoster&&canRenderPoster(meta)){
      // Keep failures short-lived and version-specific; a newly prepared
      // Drive poster still takes priority over this local decoder cooldown.
      const key=id+':'+meta.md5Checksum;
      if(Date.now()<(posterFailures.get(key)||0))throw failure('Thumbnail is unavailable.',404);
      const bytes=await videoPoster(meta,async signal=>{
       const response=await request({method:'GET',url:API+'/'+encodeURIComponent(id),
        params:{alt:'media'},responseType:'stream',signal,timeout:15000});
       return response.data;
      });
      if(bytes){posterFailures.delete(key);return {stream:Readable.from([bytes]),mimeType:'image/jpeg',maxBytes:MAX_THUMBNAIL_BYTES,optimized:true};}
      posterFailures.delete(key);posterFailures.set(key,Date.now()+2*60_000);
      while(posterFailures.size>256)posterFailures.delete(posterFailures.keys().next().value);
     }
     throw failure('Thumbnail is unavailable.',404);
    }
    const response=await request({method:'GET',url:API+'/'+encodeURIComponent(poster.id),
     params:{alt:'media'},responseType:'stream'});
    if(responseHeader(response,'content-type')?.split(';')[0].toLowerCase()!=='image/jpeg'){
     await discard(response.data);throw failure('Thumbnail is unavailable.',404);
    }
    return {stream:response.data,mimeType:'image/jpeg',maxBytes:MAX_THUMBNAIL_BYTES};
   }
   if(!image||size>MAX_ORIGINAL_THUMBNAIL_BYTES)throw failure('Thumbnail is unavailable.',404);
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
      await iter.return?.();
     }
    })());
    // A disconnect before the generator's first read skips its finally block.
    // Always release the upstream response when this wrapper closes.
    verified.once('close',()=>stream.destroy?.());
    return {stream:verified,mimeType:format,maxBytes:MAX_ORIGINAL_THUMBNAIL_BYTES};
   }catch(error){stream.destroy?.();throw error;}
  };
  // Drive-generated thumbnails may flatten a PNG or WebP's transparent
  // pixels against white. Prefer verified original bytes so alpha survives.
  // The existing 25 MB image limit avoids turning huge files into thumbnails.
  if(['image/png','image/webp'].includes(meta.mimeType)&&size>0&&size<=MAX_ORIGINAL_THUMBNAIL_BYTES)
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
   if(image||video||(pdfThumbnail&&meta.mimeType==='application/pdf'))return original();
   throw error;
  }
  const type=String(responseHeader(result,'content-type')||'').split(';')[0].toLowerCase();
  if(!['image/jpeg','image/png','image/webp','image/gif'].includes(type)){
   await discard(result.data);
   if(image||video||(pdfThumbnail&&meta.mimeType==='application/pdf'))return original();
   throw failure('Thumbnail is unavailable.',404);
  }
  return {stream:result.data,mimeType:type,maxBytes:MAX_THUMBNAIL_BYTES};
 }
 async function download(id,{preview=false,warm=false}={}){
  const meta=await checkedMetadata(id,preview&&previewCache?',version':'');
  const file=safeFile(meta);
  const key=preview&&meta.version&&(NATIVE_TYPES.has(file.mimeType)||(file.mimeType==='application/pdf'&&file.size>0&&file.size<=8*1024**2))?folderId+':preview:'+id+':'+meta.version:null;
  const loader=()=>loadDownload(file,preview);
  return previewCache&&key?previewCache.load(key,loader,{warm}):warm?null:loader();
 }
 async function loadDownload(file,preview){
  const id=file.id;
  if(file.mimeType===FOLDER_MIME)throw failure('Folders cannot be downloaded.',415);
  const native=NATIVE_TYPES.has(file.mimeType);
  if(preview&&!native&&!PREVIEW_TYPES.has(file.mimeType))
   throw failure('A full preview is unavailable for this file type. Download it instead.',415);
  const maxBytes=preview||native?50*1024*1024:LEADERSHIP_UPLOAD_BYTES;
  if(file.size>maxBytes)throw failure('Resource is too large to '+(preview?'preview':'download')+' through the portal.',413);
  const response=await request({method:'GET',
   url:API+'/'+encodeURIComponent(id)+(native?'/export':''),
   params:native?{mimeType:'application/pdf'}:{alt:'media'},
   responseType:'stream'
  });
  const name=native?file.name+'.pdf':file.name;
  return {stream:response.data,name,mimeType:native?'application/pdf':file.mimeType,maxBytes};
 }
 async function warmPreview(id){
  if(!previewCache)return;
  const meta=await checkedMetadata(id,',thumbnailLink,md5Checksum,version');
  if(!meta.version||meta.mimeType===FOLDER_MIME)return;
  if(NATIVE_TYPES.has(meta.mimeType)||(meta.mimeType==='application/pdf'&&Number(meta.size)>0&&Number(meta.size)<=8*1024**2))
   await previewCache.load(folderId+':preview:'+id+':'+meta.version,()=>loadDownload(safeFile(meta),true),{warm:true});
  if(meta.hasThumbnail||meta.thumbnailLink||(videoPoster&&canRenderPoster(meta))||(pdfThumbnail&&meta.mimeType==='application/pdf'&&Number(meta.size)>0&&Number(meta.size)<=MAX_PDF_BYTES)||['image/jpeg','image/png','image/webp'].includes(meta.mimeType))
   await previewCache.load(folderId+':thumbnail:'+id+':'+meta.version,()=>loadThumbnail(meta,{warm:true}),{thumbnail:meta.mimeType!=='application/pdf',warm:true});
 }
 async function upload({name,filePath,folder=folderId,videoOnly=false,maxBytes=MEMBER_UPLOAD_BYTES,signal}){
  const metadata=resourceUploadMetadata(name,videoOnly);
  const input=await open(filePath,'r');
  try{
   const {size}=await input.stat();
   checkUploadSize(size,maxBytes);
   const readChunk=async(chunk,offset)=>{
    const {bytesRead}=await input.read(chunk,0,chunk.length,offset);
    if(bytesRead!==chunk.length)throw failure('The file could not be read.');
   };
   if(metadata.mimeType.startsWith('video/')){
    const header=Buffer.alloc(Math.min(size,4096));
    await readChunk(header,0);
    if(header.length<8||!matchesVideoContainer(metadata.mimeType,header))
     throw failure('The file does not match its video format.',400);
   }
   const path=await folderPath(folder);
   metadata.parents=[path.at(-1).id];
   let data;
   if(size>MULTIPART_BYTES)data=await uploadResumable(metadata,size,readChunk,signal);
   else{
    const body=Buffer.allocUnsafe(size);
    await readChunk(body,0);
    const boundary='tmc'+crypto.randomBytes(16).toString('hex');
    const header=Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${metadata.mimeType}\r\n\r\n`);
    const footer=Buffer.from(`\r\n--${boundary}--\r\n`);
    ({data}=await request({method:'POST',url:UPLOAD,signal,redirect:'error',
     params:{uploadType:'multipart',fields:'id,name,mimeType,size,modifiedTime,createdTime',supportsAllDrives:true},
     headers:{'Content-Type':`multipart/related; boundary=${boundary}`},data:Buffer.concat([header,body,footer])
    }));
   }
   const result=safeFile(data);
   if(!result)throw failure('Google Drive did not confirm the upload.');
   return result;
  }finally{await input.close();}
 }
 async function accessToken(){
  // The caller must verify the file's private folder before requesting a token.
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
 return {enabled,checkAccess,browse,locate,scanResourceFiles,thumbnail,download,warmPreview,upload,accessToken,rename,trash,videoSourceInfo,prepareVideoCopy,deletePreparedVideoAssets,purgeStaleVideoAssets,videoForTicket};
}
module.exports={createResourceDrive,resourceUploadMetadata};
