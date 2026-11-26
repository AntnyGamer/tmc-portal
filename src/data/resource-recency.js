'use strict';

// First availability is a portal event, not a Google Drive creation timestamp.
// Retain file IDs after removal, so moving a resource out and back never
// incorrectly treats it as a second new resource.
const schema=`
 CREATE TABLE IF NOT EXISTS portal_resource_scans (
  scope VARCHAR(12) PRIMARY KEY CHECK(scope IN ('member','admin')),
  scanned_at TIMESTAMPTZ
 );
 CREATE TABLE IF NOT EXISTS portal_resource_seen (
  scope VARCHAR(12) NOT NULL CHECK(scope IN ('member','admin')),
  file_id VARCHAR(120) NOT NULL,
  first_available_at TIMESTAMPTZ NOT NULL,
  present BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY(scope,file_id)
 );
 CREATE INDEX IF NOT EXISTS portal_resource_recent ON portal_resource_seen(scope,first_available_at)
  WHERE present=TRUE;
`;
const WEEK_MS=7*86400000;
const DEFAULT_REFRESH_MS=5*60000;
const CACHE_MS=60000;
const OLD_DATE='2000-01-01T00:00:00.000Z';

function createRecentResourceCounter({pool,drives,refreshMs=DEFAULT_REFRESH_MS}){
 const state=new Map();
 const get=scope=>{
  if(!state.has(scope))state.set(scope,{value:null,until:0,pending:null,generation:0,force:false});
  return state.get(scope);
 };
 // One database read provides both the refresh age and the recent count.
 async function readState(scope,database=pool){
  const {rows:[row]}=await database.query(`SELECT
   NOW() AS checked_at,
   (SELECT scanned_at FROM portal_resource_scans WHERE scope=$1) AS scanned_at,
   COUNT(*)::integer AS count,MIN(first_available_at) AS oldest
   FROM portal_resource_seen
   WHERE scope=$1 AND present=TRUE AND first_available_at>NOW()-INTERVAL '7 days'`,[scope]);
  return {checkedAt:new Date(row.checked_at).getTime(),
   scannedAt:row.scanned_at?new Date(row.scanned_at).getTime():0,
   count:Number(row.count),expires:row.oldest?new Date(row.oldest).getTime()+WEEK_MS:Infinity};
 }
 async function sync(scope,force){
  const drive=drives[scope];
  const prior=await readState(scope);
  if(!force&&prior.scannedAt&&prior.checkedAt-prior.scannedAt<refreshMs)return prior;
  const started=prior.checkedAt;
  // Fetch a complete snapshot *before* changing the database. Failed Drive
  // scans never partially mark resources as missing.
  const files=await drive.scanResourceFiles({includeCreatedTime:!prior.scannedAt});
  const ids=files.map(file=>file.id);
  const client=await pool.connect();
  let inTransaction=false;
  try{
   await client.query('BEGIN');inTransaction=true;
   await client.query('INSERT INTO portal_resource_scans(scope) VALUES($1) ON CONFLICT(scope) DO NOTHING',[scope]);
   const {rows:locked}=await client.query('SELECT scanned_at,NOW() AS checked_at FROM portal_resource_scans WHERE scope=$1 FOR UPDATE',[scope]);
   const previous=locked[0]?.scanned_at?new Date(locked[0].scanned_at).getTime():0;
   const checkedAt=new Date(locked[0].checked_at).getTime(),cutoff=checkedAt-WEEK_MS;
   // A concurrent instance may have finished a fresher scan while we waited.
   if(previous&&previous>=started){
    await client.query('COMMIT');inTransaction=false;
    return await readState(scope,client);
   }
   const baseline=!previous;
   const dates=baseline?files.map(file=>{
    const created=Date.parse(file.createdTime||'');
    return created>=cutoff&&created<=checkedAt?file.createdTime:OLD_DATE;
   }):null;
   // Send timestamps only for the migration snapshot. Later scans send IDs
   // alone and let PostgreSQL timestamp new entries consistently.
   if(ids.length)await client.query(`INSERT INTO portal_resource_seen(scope,file_id,first_available_at,present)
    SELECT $1, entries.id, ${baseline?'entries.available':'NOW()'}, TRUE
    FROM UNNEST($2::text[]${baseline?',$3::timestamptz[]':''}) AS entries(id${baseline?',available':''})
    ON CONFLICT(scope,file_id) DO UPDATE SET present=TRUE
    WHERE portal_resource_seen.present=FALSE`,baseline?[scope,ids,dates]:[scope,ids]);
   // When files leave shared resources they no longer contribute to the badge,
   // but their permanent ID history survives re-entry and folder moves.
   await client.query('UPDATE portal_resource_seen SET present=FALSE WHERE scope=$1 AND present=TRUE AND NOT (file_id=ANY($2::text[]))',[scope,ids]);
   await client.query('UPDATE portal_resource_scans SET scanned_at=NOW() WHERE scope=$1',[scope]);
   await client.query('COMMIT');inTransaction=false;
   return await readState(scope,client);
  }catch(error){
   if(inTransaction)try{await client.query('ROLLBACK');}catch{}
   throw error;
  }finally{client.release();}
 }
 async function recentCount(scope){
  if(!Object.hasOwn(drives,scope))throw Error('Invalid resource scope');
  if(!drives[scope].enabled())throw Error('Member resources are not connected yet.');
  const entry=get(scope);
  const now=Date.now();
  if(entry.value!==null&&now<entry.until)return entry.value;
  if(entry.pending)return entry.pending;
  const pending=(async()=>{
   // Restart if a portal upload or deletion invalidates a scan in flight.
   // Two consecutive invalidations still lead to one final current count.
   for(;;){
    const generation=entry.generation,force=entry.force;
    const result=await sync(scope,force);
    if(generation!==entry.generation)continue;
    entry.force=false;
    entry.value=result.count;
    entry.until=Date.now()+Math.max(0,Math.min(CACHE_MS,result.expires-result.checkedAt));
    return result.count;
   }
  })();
  entry.pending=pending;
  try{return await pending;}
  finally{if(entry.pending===pending)entry.pending=null;}
 }
 function invalidate(scope){
  if(!Object.hasOwn(drives,scope))return;
  const entry=get(scope);
  entry.value=null;entry.until=0;entry.force=true;entry.generation++;
 }
 return {recentCount,invalidate};
}
module.exports={schema,createRecentResourceCounter};
