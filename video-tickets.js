'use strict';
const crypto=require('node:crypto');
const VIDEO_TYPES=new Set(['video/mp4','video/webm','video/quicktime']);
const PREVIEW_ASSET_PREFIX='.tmc-preview-';
const PREVIEW_ASSET=/^\.tmc-preview-([A-Za-z0-9_-]{10,120})-([a-f0-9]{32})\.(mp4|jpg)$/;
// Keep reusable media links short-lived; the player renews them when needed.
const TICKET_LIFETIME=10*60*1000;

function isVideo(file){
 return Boolean(file&&VIDEO_TYPES.has(file.mimeType)&&Number.isSafeInteger(Number(file.size))&&Number(file.size)>0);
}
function previewAssetName(id,checksum,extension){
 if(typeof id!=='string'||typeof checksum!=='string')return null;
 const name=PREVIEW_ASSET_PREFIX+id+'-'+checksum+'.'+extension;
 return PREVIEW_ASSET.test(name)?name:null;
}
function previewAssetSource(name){
 const match=PREVIEW_ASSET.exec(String(name||''));
 return match?{id:match[1],checksum:match[2],extension:match[3]}:null;
}
function workerOrigin(raw){
 try{
  const url=new URL(raw);
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.search&&!url.hash&&url.pathname==='/'?url.origin:null;
 }catch{return null;}
}
function ready(origin,secret){
 return Boolean(workerOrigin(origin)&&typeof secret==='string'&&secret.length>=32);
}
function signTicket({file,scope,mode,user,userAgent,secret,now=Date.now()}){
 if(!isVideo(file)||!['member','admin'].includes(scope)||!['watch','download'].includes(mode)||
  !user?.sid||!user.personId||!Number.isSafeInteger(user.version)||!secret)throw Error('Invalid video authorization.');
 const payload={
  v:1,id:file.id,scope,mode,sid:user.sid,personId:String(user.personId),
  version:user.version,gateType:user.gateType,exp:now+TICKET_LIFETIME,
  ua:crypto.createHash('sha256').update(userAgent||'').digest('hex').slice(0,32)
 };
 const raw=Buffer.from(JSON.stringify(payload)).toString('base64url');
 const signature=crypto.createHmac('sha256',secret).update(raw).digest('base64url');
 return {ticket:raw+'.'+signature,expiresAt:payload.exp};
}
function verifyTicket(ticket,secret,userAgent='',now=Date.now()){
 if(typeof ticket!=='string'||ticket.length>2000||!secret||typeof userAgent!=='string')return null;
 const parts=ticket.split('.');
 if(parts.length!==2||!parts.every(x=>/^[A-Za-z0-9_-]+$/.test(x)))return null;
 const expected=crypto.createHmac('sha256',secret).update(parts[0]).digest();
 const actual=Buffer.from(parts[1],'base64url');
 if(actual.length!==expected.length||!crypto.timingSafeEqual(actual,expected))return null;
 try{
  const payload=JSON.parse(Buffer.from(parts[0],'base64url').toString('utf8'));
  if(payload.v!==1||!['member','admin'].includes(payload.scope)||!['watch','download'].includes(payload.mode)||
   typeof payload.id!=='string'||!/^[A-Za-z0-9_-]{10,120}$/.test(payload.id)||
   typeof payload.sid!=='string'||!/^[a-f0-9]{64}$/.test(payload.sid)||
   typeof payload.personId!=='string'||!/^[0-9]+$/.test(payload.personId)||
   !Number.isSafeInteger(payload.version)||!['leadership','other'].includes(payload.gateType)||
   !Number.isSafeInteger(payload.exp)||payload.exp<=now||payload.exp>now+TICKET_LIFETIME||
   payload.ua!==crypto.createHash('sha256').update(userAgent||'').digest('hex').slice(0,32))return null;
  return payload;
 }catch{return null;}
}
module.exports={isVideo,workerOrigin,ready,signTicket,verifyTicket,TICKET_LIFETIME,PREVIEW_ASSET_PREFIX,previewAssetName,previewAssetSource};
