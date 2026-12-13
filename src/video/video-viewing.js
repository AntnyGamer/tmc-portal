'use strict';

// Short-lived, session-scoped viewers. A generated MP4 and JPG are never
// treated as permanent resources; close and idle expiry schedule hard deletion.
const VIEW_IDLE_MS=5*60_000;
const ORPHAN_AGE_MS=2*60*60_000;
function validViewId(value){
 return typeof value==='string'&&/^[a-f0-9-]{12,64}$/i.test(value)?value:null;
}
function createVideoViewRegistry(){
 const entries=new Map();
 const key=(scope,id,checksum)=>scope+':'+id+':'+checksum;
 const viewer=(sid,id)=>sid+':'+id;
 async function remember(scope,drive,source,sid,viewId){
  const id=validViewId(viewId);
  if(!id){const error=Error('Invalid video view identifier.');error.status=400;throw error;}
  if(!/^[a-f0-9]{32}$/.test(source.md5Checksum||''))return null;
  const idKey=key(scope,source.id,source.md5Checksum);
  let slot=entries.get(idKey);
  while(slot?.deleting){await slot.deleting;slot=entries.get(idKey);}
  if(!slot){
   slot={key:idKey,scope,source,drive,viewers:new Map(),jobs:0,deleting:null};
   entries.set(idKey,slot);
  }
  slot.viewers.set(viewer(sid,id),Date.now()+VIEW_IDLE_MS);
  return idKey;
 }
 function touch(scope,sourceId,checksum,sid,viewId){
  const id=validViewId(viewId);
  if(!id)return false;
  return renew(entries.get(key(scope,sourceId,checksum)),viewer(sid,id),Date.now());
 }
 function renew(slot,owner,now){
  const expiry=slot?.viewers.get(owner);
  if(!expiry||expiry<=now){if(expiry)slot.viewers.delete(owner);return false;}
  slot.viewers.set(owner,now+VIEW_IDLE_MS);
  return true;
 }
 function cleanup(slot){
  if(slot.viewers.size||slot.deleting)return slot.deleting;
  if(slot.jobs){slot.controller?.abort();return;}
  // Publish the pending promise before invoking cleanup, even if the drive throws synchronously.
  slot.deleting=Promise.resolve().then(async()=>{
   let cleaned=false;
   try{await slot.drive.deletePreparedVideoAssets(slot.source);cleaned=true;}
   catch(error){console.error('Temporary video cleanup failed:',error.code||error.name);}
   finally{
    slot.deleting=null;
    if(cleaned&&entries.get(slot.key)===slot&&!slot.viewers.size&&!slot.jobs)
     entries.delete(slot.key);
   }
  });
  return slot.deleting;
 }
 function finishWork(idKey){
  const slot=entries.get(idKey);
  if(!slot)return;
  slot.jobs=Math.max(0,slot.jobs-1);
  if(!slot.jobs)slot.controller=null;
  void cleanup(slot);
 }
 function startWork(idKey,controller){
  const slot=entries.get(idKey);
  if(slot){slot.jobs++;slot.controller=controller;}
 }
 function keepAlive(scope,sourceId,sid,viewId){
  const id=validViewId(viewId);
  if(!id)return false;
  const owner=viewer(sid,id),now=Date.now();
  let found=false;
  for(const slot of entries.values()){
   if(slot.scope===scope&&slot.source.id===sourceId)
    found=renew(slot,owner,now)||found;
  }
  return found;
 }
 function close(scope,sourceId,sid,viewId){
  const id=validViewId(viewId);
  if(!id)return false;
  const owner=viewer(sid,id);
  let removed=false;
  for(const slot of entries.values()){
   if(slot.scope!==scope||slot.source.id!==sourceId)continue;
   removed=slot.viewers.delete(owner)||removed;
   void cleanup(slot);
  }
  return removed;
 }
 function sweep(){
  const now=Date.now();
  for(const slot of entries.values()){
   for(const [id,expiry] of slot.viewers)if(expiry<=now)slot.viewers.delete(id);
   void cleanup(slot);
  }
 }
 // Queued work is useful only while at least one unexpired viewer remains.
 function hasViewers(idKey){
  const slot=entries.get(idKey),now=Date.now();
  return slot?.viewers.values().some(expiry=>expiry>now)??false;
 }
 function isActive(scope,id,checksum){
  const slot=entries.get(key(scope,id,checksum));
  return Boolean(slot&&(slot.viewers.size||slot.jobs||slot.deleting));
 }
 const timer=setInterval(sweep,60_000);
 timer.unref?.();
 return {remember,touch,keepAlive,close,startWork,finishWork,sweep,hasViewers,isActive,ORPHAN_AGE_MS};
}
module.exports={createVideoViewRegistry,validViewId};
