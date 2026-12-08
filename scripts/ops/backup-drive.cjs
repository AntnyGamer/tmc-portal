'use strict';
const fs=require('node:fs/promises');
const path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const BASE='https://www.googleapis.com/drive/v3';
const DB_TAG='tmc-postgres-v1',CONFIG_TAG='tmc-config-v1';
const OWNER='themoralcoalition@gmail.com';
const MAX=16*1024*1024;
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
function assertSize(bytes){
 if(!Buffer.isBuffer(bytes)||bytes.length<100||bytes.length>MAX)throw Error('Encrypted archive size outside allowed limits');
}
const websiteSnapshot='tmc_website_preview', websiteRehearsal='tmc_website_rehearsal', websiteObject='tmc_website_object';
const idPattern=/^[A-Za-z0-9_-]{10,120}$/;
const digestPattern=/^[a-f0-9]{64}$/;
async function privateDrive({folder,credentials,fetcher}){
 if(!idPattern.test(folder||''))throw Error('Invalid backup configuration');
 if(credentials.type!=='authorized_user'||!credentials.client_id||!credentials.client_secret||!credentials.refresh_token)throw Error('Owner OAuth credentials required');
 const tokenResponse=await fetcher('https://oauth2.googleapis.com/token',{
  method:'POST',redirect:'error',signal:AbortSignal.timeout(15000),
  body:new URLSearchParams({client_id:credentials.client_id,client_secret:credentials.client_secret,refresh_token:credentials.refresh_token,grant_type:'refresh_token'})
 });
 if(!tokenResponse.ok)throw Error('Drive authorization failed: '+tokenResponse.status);
 const {access_token:token}=await tokenResponse.json();
 if(!token)throw Error('Drive authorization failed');
 async function request(url,options={}){
  const response=await fetcher(url,{...options,redirect:'error',signal:AbortSignal.timeout(60000),
   headers:{...options.headers,Authorization:'Bearer '+token}});
  if(!response.ok){await response.body?.cancel().catch(()=>{});throw Error('Drive request failed: '+response.status);}
  return response;
 }
 const query=(url,params)=>url+'?'+new URLSearchParams(params);
 const identity=await (await request(query(BASE+'/about',{fields:'user(emailAddress),storageQuota(limit,usage)'}))).json();
 if(identity.user?.emailAddress!==OWNER)throw Error('Wrong Google account');
 const {limit,usage}=identity.storageQuota||{};
 const parent=await (await request(query(BASE+'/files/'+folder,{fields:'id,mimeType,trashed,shared,ownedByMe,permissions(type,role,emailAddress),capabilities(canAddChildren)'}))).json();
 if(parent.id!==folder||parent.mimeType!=='application/vnd.google-apps.folder'||parent.trashed||parent.shared!==false||parent.ownedByMe!==true||
  parent.capabilities?.canAddChildren!==true||parent.permissions?.length!==1||parent.permissions[0].role!=='owner'||parent.permissions[0].emailAddress!==OWNER)
  throw Error('Backup folder is not exclusively owned by TMC');
 return {request,query,quota:{limit,usage}};
}
const websiteDatabases=[websiteSnapshot,websiteRehearsal,websiteObject,'tmc_website'];
const websiteFields='id,name,size,sha256Checksum,md5Checksum,parents,appProperties,ownedByMe,shared,trashed,mimeType';
const websiteTag='tmc-website-v1';
function checksum(item){
 const recorded=item.appProperties?.tmcCipherSHA256;
 const provider=item.sha256Checksum;
 if(provider&&recorded&&provider!==recorded)return null;
 if(digestPattern.test(recorded||provider||''))return {algorithm:'sha256',value:recorded||provider};
 if(/^[a-f0-9]{32}$/.test(item.md5Checksum||''))return {algorithm:'md5',value:item.md5Checksum};
 return null;
}
function websiteScope(item,folder,database){
 return {
  identity:idPattern.test(item.id||''),
  owner:item.ownedByMe===true,
  sharing:item.shared===false,
  trash:item.trashed===false,
  parent:item.parents?.length===1&&item.parents[0]===folder,
  binary:typeof item.mimeType==='string'&&!item.mimeType.startsWith('application/vnd.google-apps.'),
  tag:item.appProperties?.tmcBackup===websiteTag,
  database:item.appProperties?.database===database,
  title:item.name?.startsWith('tmc-'+database+'-')&&item.name.endsWith('.gpg'),
  size:Number(item.size)>=100&&Number(item.size)<=MAX
 };
}
const isWebsiteFile=(item,folder,database)=>Object.values(websiteScope(item,folder,database)).every(Boolean);
async function downloadBackup({folder,credentials,id,database,fetcher=fetch}){
 if(!idPattern.test(id||'')||!websiteDatabases.includes(database))throw Error('Invalid website backup reference');
 const {request,query}=await privateDrive({folder,credentials,fetcher});
 const item=await (await request(query(BASE+'/files/'+id,{fields:websiteFields}))).json();
 const invalid=Object.entries(websiteScope(item,folder,database)).filter(([,ok])=>!ok).map(([field])=>field);
 if(item.id!==id)invalid.push('reference');
 if(invalid.length)throw Error('Invalid website backup fields: '+invalid.join(' '));
 const expected=checksum(item);
 if(!expected)throw Error('No checksum available for the website backup');
 const response=await request(query(BASE+'/files/'+id,{alt:'media'}));
 const bytes=Buffer.from(await response.arrayBuffer());
 if(bytes.length!==Number(item.size)||createHash(expected.algorithm).update(bytes).digest('hex')!==expected.value)throw Error('Website backup download checksum mismatch');
 return bytes;
}
async function uploadBackup({folder,credentials,bytes,database,objectKey,snapshotKey,fetcher=fetch,now=new Date()}){
 const website=websiteDatabases.includes(database);
 if(!website&&!['tmc_portal','tmc_portal_rehearsal','tmc_portal_config'].includes(database))throw Error('Invalid backup configuration');
 if(database===websiteObject?!digestPattern.test(objectKey||''):objectKey!==undefined)throw Error('Invalid backup object key');
 if(snapshotKey!==undefined&&(!website||database===websiteObject||!/^[a-f0-9]{40}$/.test(snapshotKey)))
  throw Error('Invalid website snapshot recipient');
 const config=database==='tmc_portal_config',TAG=website?websiteTag:config?CONFIG_TAG:DB_TAG,suffix=website?'.gpg':config?'.tar.gz.gpg':'.dump.gpg';
 if(typeof bytes!=='function')assertSize(bytes);
 else if(!objectKey)throw Error('Content-keyed encryption is required for deferred backups');
 const {request,query,quota:{limit,usage}}=await privateDrive({folder,credentials,fetcher});
 if(objectKey){
  const q="'"+folder+"' in parents and trashed = false and appProperties has { key='tmcObject' and value='"+objectKey+"' }";
  const result=await (await request(query(BASE+'/files',{q,fields:'nextPageToken,files('+websiteFields+')',pageSize:'100'}))).json();
  const previous=(result.files||[]).find(item=>isWebsiteFile(item,folder,database)&&item.appProperties.tmcObject===objectKey&&checksum(item));
  if(previous)return {id:previous.id,name:previous.name,bytes:Number(previous.size),expired:0,reused:true};
 }
 if(typeof bytes==='function')bytes=await bytes();
 assertSize(bytes);
 if(limit&&Number(limit)-Number(usage)<bytes.length*2)throw Error('Insufficient Drive storage');
 const name='tmc-'+database+'-'+now.toISOString().replace(/[:.]/g,'-')+'-'+randomUUID()+suffix;
 const boundary='tmc-'+randomUUID();
 const metadata={name,parents:[folder],mimeType:'application/octet-stream',appProperties:{tmcBackup:TAG,database,
  ...(website?{tmcCipherSHA256:hash(bytes)}:{}),...(objectKey?{tmcObject:objectKey}:{}),
  ...(snapshotKey?{tmcRecipient:snapshotKey}:{})}};
 const body=Buffer.concat([Buffer.from('--'+boundary+'\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify(metadata)+'\r\n--'+boundary+'\r\nContent-Type: application/octet-stream\r\n\r\n'),bytes,Buffer.from('\r\n--'+boundary+'--\r\n')]);
 const uploaded=await (await request(query('https://www.googleapis.com/upload/drive/v3/files',{uploadType:'multipart',fields:'id,size,parents,sha256Checksum,shared'}),{method:'POST',headers:{'Content-Type':'multipart/related; boundary='+boundary},body})).json();
 if(!/^[A-Za-z0-9_-]{10,120}$/.test(uploaded.id||'')||Number(uploaded.size)!==bytes.length||
  uploaded.parents?.length!==1||uploaded.parents[0]!==folder||uploaded.shared!==false||
  (uploaded.sha256Checksum&&uploaded.sha256Checksum!==hash(bytes)))throw Error('Drive upload verification failed');
 const downloaded=await request(query(BASE+'/files/'+uploaded.id,{alt:'media'}));
 const copy=Buffer.from(await downloaded.arrayBuffer());
 if(!copy.equals(bytes))throw Error('Encrypted backup readback mismatch');
 if(objectKey||(website&&!snapshotKey))return {name,id:uploaded.id,bytes:bytes.length,expired:0};
 // Only after verified upload: permanently delete our own expired artifacts.
 // Website retention applies only to snapshots protected by this recovery key.
 const cutoffMs=now.getTime()-15*86400000;
 const cutoff=new Date(cutoffMs).toISOString();
 const q="'"+folder+"' in parents and trashed = false and createdTime < '"+cutoff+"' and appProperties has { key='tmcBackup' and value='"+TAG+"' }";
 const eligible=item=>/^[A-Za-z0-9_-]{10,120}$/.test(item.id||'')&&item.id!==uploaded.id&&item.ownedByMe===true&&item.shared===false&&item.trashed===false&&item.parents?.length===1&&item.parents[0]===folder&&['application/octet-stream','application/pgp-encrypted'].includes(item.mimeType)&&item.appProperties?.tmcBackup===TAG&&[database,...(database==='tmc_portal'?['tmc_portal_rehearsal']:[])].includes(item.appProperties.database)&&(!website||item.appProperties.tmcRecipient===snapshotKey)&&item.name?.startsWith('tmc-'+item.appProperties.database+'-')&&item.name?.endsWith(suffix)&&Date.parse(item.createdTime)<cutoffMs;
 const fields='id,name,parents,appProperties,createdTime,ownedByMe,shared,trashed,mimeType';
 let pageToken,expired=new Set();
 do{
  const result=await (await request(query(BASE+'/files',{q,fields:'nextPageToken,files('+fields+')',pageSize:'100',...(pageToken?{pageToken}:{})}))).json();
  for(const item of result.files||[]){
   if(eligible(item))expired.add(item.id);
  }
  pageToken=result.nextPageToken;
 }while(pageToken);
 let deleted=0;
 for(const id of expired){
  const current=await (await request(query(BASE+'/files/'+id,{fields}))).json();
  if(current.id!==id||!eligible(current))continue;
  await request(BASE+'/files/'+id,{method:'DELETE'});
  deleted++;
 }
 return {name,id:uploaded.id,bytes:bytes.length,expired:deleted};
}
async function main(){
 const [file,database]=process.argv.slice(2);
 const credentials=JSON.parse(await fs.readFile(path.join(process.env.CREDENTIALS_DIRECTORY,'drive-auth'),'utf8'));
 const stat=await fs.stat(file);
 if(stat.size>MAX)throw Error('Backup exceeds size limit');
 const result=await uploadBackup({folder:process.env.BACKUP_DRIVE_FOLDER,credentials,bytes:await fs.readFile(file),database});
 console.info('Verified encrypted Drive backup:',result.name,result.bytes+' bytes; expired archives permanently deleted:',result.expired);
}
if(require.main===module)main().catch(error=>{console.error('Encrypted backup failed:',/^(Drive request failed|Drive authorization failed): \d+$/.test(error.message)?error.message:'configuration, encryption, network or verification error');process.exitCode=1;});
module.exports={uploadBackup,downloadBackup};
