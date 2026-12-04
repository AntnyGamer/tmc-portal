'use strict';

function createIntegrationHealth(getChecks,{ttlMs=5*60_000,timeoutMs=5000,now=Date.now}={}){
 let cache,pending;
 async function status(configured,probe){
  if(!configured)return 'Not configured';
  if(!probe)return 'Configured';
  let timer;
  try{
   await Promise.race([Promise.resolve().then(probe),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Integration check timed out')),timeoutMs);
   })]);
   return 'Operational';
  }catch{return 'Unavailable';}
  finally{clearTimeout(timer);}
 }
 return function integrationHealth(){
  if(cache&&cache.expires>now())return cache.data;
  if(pending)return pending;
  pending=Promise.all(getChecks().map(async ([name,configured,probe])=>
   [name,await status(configured,probe)])).then(entries=>{
   const data=Object.fromEntries(entries);
   cache={data,expires:now()+ttlMs};
   return data;
  }).finally(()=>{pending=null;});
  return pending;
 };
}
module.exports={createIntegrationHealth};
