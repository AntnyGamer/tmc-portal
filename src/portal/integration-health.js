'use strict';

function createIntegrationHealth(getChecks,{ttlMs=5*60_000,timeoutMs=5000,now=Date.now}={}){
 let cache,pending;
 async function status(configured,probe){
  if(!configured)return 'Not configured';
  if(!probe)return 'Configured';
  let timer;
  try{
   const result=await Promise.race([Promise.resolve().then(probe),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Integration check timed out')),timeoutMs);
   })]);
   return result==='Configured'?'Configured':'Operational';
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

// Two consecutive unavailable checks are required to avoid transient alerts.
// The incident and its notification are committed atomically; restarts and
// multiple portal processes cannot repeat an alert for the same outage.
const schema=`
 CREATE TABLE IF NOT EXISTS portal_integration_incidents (
  name TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  incident BIGINT NOT NULL DEFAULT 0,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
`;
async function recordIntegrationHealth(pool,health){
 for(const [name,status] of Object.entries(health)){
  await pool.query(`WITH state AS (
   INSERT INTO portal_integration_incidents(name,failures)
   VALUES($1,CASE WHEN $2='Unavailable' THEN 1 ELSE 0 END)
   ON CONFLICT(name) DO UPDATE SET
    failures=CASE WHEN $2='Unavailable' THEN LEAST(portal_integration_incidents.failures+1,2) ELSE 0 END,
    incident=portal_integration_incidents.incident+CASE WHEN $2='Unavailable' AND portal_integration_incidents.failures=1 THEN 1 ELSE 0 END,
    checked_at=NOW()
   WHERE portal_integration_incidents.checked_at<=NOW()-INTERVAL '4 minutes'
   RETURNING failures,incident
  )
  INSERT INTO hub_notices(person_id,kind,target_id,reason)
   SELECT p.id,'integration',$1,'integration-'||state.incident
   FROM state CROSS JOIN people p WHERE state.failures=2 AND p.is_admin AND p.is_active AND p.password_hash IS NOT NULL
   ON CONFLICT DO NOTHING`,[name,status]);
 }
}
function startIntegrationMonitor(pool,health,{intervalMs=5*60_000,initialDelayMs=15_000}={}){
 let stopped=false,timer;
 async function tick(){
  if(stopped)return;
  try{const result=await health();if(!stopped)await recordIntegrationHealth(pool,result);}
  catch(error){console.error('Background integration check failed:',error.code||error.name);}
  finally{if(!stopped){timer=setTimeout(tick,intervalMs);timer.unref();}}
 }
 timer=setTimeout(tick,initialDelayMs);timer.unref();
 return ()=>{stopped=true;clearTimeout(timer);};
}
module.exports={createIntegrationHealth,schema,recordIntegrationHealth,startIntegrationMonitor};
