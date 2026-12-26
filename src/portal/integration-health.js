'use strict';
const {activeAccountSql}=require('./permissions');

function createIntegrationHealth(getChecks,{ttlMs=5*60_000,timeoutMs=5000,now=Date.now}={}){
 let cache,pending,pendingData;
 async function status(configured,probe){
  if(!configured)return {status:'Not configured'};
  if(!probe)return {status:'Configured'};
  let timer;
  try{
   const result=await Promise.race([Promise.resolve().then(probe),new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('Integration check timed out')),timeoutMs);
   })]);
   const statuses=['Configured','Simulated','Access verified','Reachable','No queue issues','Unavailable','Not configured'];
   if(statuses.includes(result?.status))return {status:result.status,detail:result.detail};
   return {status:statuses.includes(result)?result:'Unavailable'};
  }catch{return {status:'Unavailable'};}
  finally{clearTimeout(timer);}
 }
 function batch(){
  if(cache&&cache.expires>now()){
   const current=cache,checks=getChecks().filter(check=>check[3]);
   if(!checks.length)return current;
   return Promise.all(checks.map(async ([name,configured,probe])=>[name,await status(configured,probe)])).then(entries=>{
    const data={...current.data},details={...current.details};
    for(const [name,result] of entries){data[name]=result.status;if(result.detail==null)delete details[name];else details[name]=result.detail;}
    return {...current,data,details};
   });
  }
  if(pending)return pending;
  pending=Promise.all(getChecks().map(async ([name,configured,probe])=>
   [name,await status(configured,probe)])).then(entries=>{
   const checkedAt=now();
   cache={data:Object.fromEntries(entries.map(([name,result])=>[name,result.status])),
    details:Object.fromEntries(entries.filter(([,result])=>result.detail!=null).map(([name,result])=>[name,result.detail])),
    checkedAt,expires:checkedAt+ttlMs};
   return cache;
  }).finally(()=>{pending=null;pendingData=null;});
  return pending;
 }
 function integrationHealth(){
  const result=batch();
  if(result===cache)return result.data;
  return result===pending?(pendingData??=result.then(value=>value.data)):result.then(value=>value.data);
 }
 integrationHealth.snapshot=async()=>{const {data,details,checkedAt}=await batch();return {data,details,checkedAt:new Date(checkedAt).toISOString()};};
 return integrationHealth;
}

// Two consecutive unavailable checks are required to avoid transient alerts.
// The incident and its notification are committed atomically; restarts and
// multiple portal processes cannot repeat an alert for the same outage.
const schema=`
 CREATE TABLE IF NOT EXISTS portal_integration_incidents (
  name TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  incident BIGINT NOT NULL DEFAULT 0,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  recovered BOOLEAN NOT NULL DEFAULT FALSE
 );
`;
async function recordIntegrationHealth(pool,health){
 for(const [name,status] of Object.entries(health)){
  await pool.query(`WITH state AS (
   INSERT INTO portal_integration_incidents(name,failures)
   VALUES($1,CASE WHEN $2='Unavailable' THEN 1 ELSE 0 END)
   ON CONFLICT(name) DO UPDATE SET
    failures=CASE WHEN $2='Unavailable' THEN LEAST(portal_integration_incidents.failures+1,2)
     WHEN $2 IN ('Configured','Simulated') AND portal_integration_incidents.failures=2 THEN 2 ELSE 0 END,
    incident=portal_integration_incidents.incident+CASE WHEN $2='Unavailable' AND portal_integration_incidents.failures=1 THEN 1 ELSE 0 END,
    recovered=($2 IN ('Access verified','Reachable','No queue issues') AND portal_integration_incidents.failures=2),
    checked_at=NOW()
   WHERE portal_integration_incidents.checked_at<=NOW()-INTERVAL '4 minutes'
   RETURNING failures,incident,recovered
  ), cleared AS (
   UPDATE hub_notices n SET read_at=NOW() FROM state
   WHERE state.recovered AND n.kind='integration'
    AND n.target_id=$1 AND n.reason='integration-'||state.incident AND n.read_at IS NULL
  ), notices AS (
   SELECT p.id AS person_id,'integration-'||state.incident AS reason
   FROM state CROSS JOIN people p WHERE $2='Unavailable' AND state.failures=2 AND p.is_admin AND ${activeAccountSql('p')}
   UNION ALL
   SELECT p.id,'integration_cleared-'||state.incident
   FROM state JOIN hub_notices n ON n.kind='integration' AND n.target_id=$1 AND n.reason='integration-'||state.incident
   JOIN people p ON p.id=n.person_id
   WHERE state.recovered
    AND p.is_admin AND ${activeAccountSql('p')}
  )
  INSERT INTO hub_notices(person_id,kind,target_id,reason)
   SELECT person_id,'integration',$1,reason FROM notices
   WHERE NOT EXISTS (SELECT 1 FROM hub_notices n WHERE n.person_id=notices.person_id
    AND n.kind='integration' AND n.target_id=$1 AND n.reason=notices.reason)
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
