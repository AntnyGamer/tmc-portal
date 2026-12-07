'use strict';
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const {Readable}=require('node:stream');
const {resourceUploadMetadata}=require('./drive-resources');

const FOLDER_MIME='application/vnd.google-apps.folder';
const PNG_1X1=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64');
const SAMPLE_PDF=Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n2 0 obj<< /Type /Catalog /Pages 3 0 R >>endobj\n3 0 obj<< /Type /Pages /Kids [4 0 R] /Count 1 >>endobj\n4 0 obj<< /Type /Page /Parent 3 0 R /MediaBox [0 0 300 144] >>endobj\ntrailer<< /Root 2 0 R >>\n%%EOF\n','utf8');

function fail(message,status=503){return Object.assign(Error(message),{status});}

function seedItems(scope,rootId,now){
 const folder=(id,name,parentId)=>({id,name,mimeType:FOLDER_MIME,parentId,size:null,modifiedTime:now,createdTime:now,hasThumbnail:false,bytes:null});
 const file=(id,name,mimeType,parentId,content)=>({
  id,name,mimeType,parentId,bytes:Buffer.isBuffer(content)?content:Buffer.from(content,'utf8'),
  size:String(Buffer.isBuffer(content)?content.length:Buffer.byteLength(content)),
  modifiedTime:now,createdTime:now,hasThumbnail:mimeType==='image/png'
 });
 if(scope==='admin'){
  return [
   folder('prev-adm-policies','Board Policies',rootId),
   file('prev-adm-checklist','Preview Operations Checklist.txt','text/plain',rootId,'Isolated preview checklist.\nAll data shown here is fictional.\n'),
   file('prev-adm-review','Annual Review Template.csv','text/csv',rootId,'section,owner,status\nMembership,President,Open\nEvents,Events Coordinator,Ready\n'),
   file('prev-adm-charter','Admin Policy Brief.pdf','application/pdf','prev-adm-policies',SAMPLE_PDF)
  ];
 }
 return [
  folder('prev-mem-guides','Onboarding Guides',rootId),
  file('prev-mem-handbook','Volunteer Handbook.txt','text/plain',rootId,'Welcome to The Moral Coalition (Preview).\nThis is a fictional resource file for preview testing.\n'),
  file('prev-mem-notes','Meeting Notes Template.csv','text/csv',rootId,'date,topic,owner\n2026-12-01,Community Outreach,Preview Admin\n'),
  file('prev-mem-charter','Coalition Charter Summary.pdf','application/pdf','prev-mem-guides',SAMPLE_PDF),
  file('prev-mem-banner','Welcome Banner.png','image/png','prev-mem-guides',PNG_1X1)
 ];
}

function createPreviewResourceDrive({scope='member'}={}){
 const rootId=`preview-${scope}-root`;
 const now=new Date().toISOString();
 const entries=new Map();
 for(const item of seedItems(scope,rootId,now))entries.set(item.id,item);
 const safeItem=item=>({id:item.id,name:item.name,mimeType:item.mimeType,folder:item.mimeType===FOLDER_MIME,size:item.size,modifiedTime:item.modifiedTime,hasThumbnail:item.hasThumbnail});
 function folderPath(id=rootId){
  const target=id||rootId;
  const path=[],visited=new Set();
  let cur=target;
  while(cur!==rootId){
   if(visited.has(cur))throw fail('Resource folder not found.',404);
   visited.add(cur);
   const node=entries.get(cur);
   if(!node||node.mimeType!==FOLDER_MIME)throw fail('Resource folder not found.',404);
   path.push({id:node.id,name:node.name});
   cur=node.parentId;
  }
  path.push({id:rootId,name:'Resources'});
  return path.reverse();
 }
 return {
  enabled:()=>true,
  checkAccess:async()=>'Preview synthetic resources',
  browse:async(id=rootId)=>{
   const path=folderPath(id);
   const parent=path[path.length-1].id;
   const files=[...entries.values()].filter(x=>x.parentId===parent).sort((a,b)=>a.name.localeCompare(b.name)).map(safeItem);
   return {files,path,nextPageToken:null};
  },
  locate:async id=>{
   const item=entries.get(id);
   if(!item)throw fail('Resource not found.',404);
   return {file:safeItem(item),path:folderPath(item.parentId)};
  },
  scanResourceFiles:async()=>[...entries.values()]
   .filter(x=>x.mimeType!==FOLDER_MIME)
   .map(x=>({id:x.id,createdTime:x.createdTime})),
  download:async id=>{
   const item=entries.get(id);
   if(!item||item.mimeType===FOLDER_MIME)throw fail('Resource not found.',404);
   return {stream:Readable.from([item.bytes]),name:item.name,mimeType:item.mimeType,maxBytes:item.bytes.length+1024};
  },
  thumbnail:async id=>{
   const item=entries.get(id);
   if(!item||!item.hasThumbnail)throw fail('Thumbnail unavailable.',404);
   return {stream:Readable.from([item.bytes]),mimeType:item.mimeType,maxBytes:item.bytes.length+1024};
  },
  warmPreview:async()=>{},
  upload:async({name,filePath,folder=rootId,signal,videoOnly=false})=>{
   if(entries.size>=64)throw fail('Preview resource storage limit reached.',507);
   const path=folderPath(folder);
   const parent=path[path.length-1].id;
   const {name:clean,mimeType}=resourceUploadMetadata(name,videoOnly);
   const bytes=await fs.readFile(filePath,{signal});
   if(bytes.length>1024*1024)throw fail('Preview uploads are limited to 1 MiB.',413);
   const id='prev-'+crypto.randomUUID().slice(0,12);
   const ts=new Date().toISOString();
   const item={id,name:clean,mimeType,parentId:parent,bytes,size:String(bytes.length),modifiedTime:ts,createdTime:ts,hasThumbnail:mimeType==='image/png'};
   entries.set(id,item);
   return safeItem(item);
  },
  rename:async(id,name)=>{
   const item=entries.get(id);
   if(!item)throw fail('Resource not found.',404);
   const clean=String(name||'').trim();
   if(!clean||clean.length>160||/[\\/\u0000-\u001f\u007f]/.test(clean)||clean==='.'||clean==='..')
    throw fail('Enter a valid name.',400);
   const previousName=item.name;
   item.name=clean;
   item.modifiedTime=new Date().toISOString();
   return {...safeItem(item),previousName};
  },
  trash:async id=>{
   const item=entries.get(id);
   if(!item)throw fail('Resource not found.',404);
   const previousName=item.name;
   const remove=target=>{
    for(const child of [...entries.values()])if(child.parentId===target)remove(child.id);
    entries.delete(target);
   };
   remove(id);
   return {ok:true,previousName};
  },
  purgeStaleVideoAssets:async()=>{},
  videoSourceInfo:async()=>{throw fail('Video playback is unavailable in preview.',404);},
  videoForTicket:async()=>{throw fail('Video playback is unavailable in preview.',404);}
 };
}

module.exports={createPreviewResourceDrive};
