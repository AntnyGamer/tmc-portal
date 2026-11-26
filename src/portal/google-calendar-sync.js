'use strict';
const {createHash}=require('node:crypto');

// Each publication has a durable, deterministic Google event ID. Keep old
// publications until cancellation is acknowledged, even after re-publication.
const schema=`
 CREATE TABLE IF NOT EXISTS hub_google_calendar_sync (
  calendar_id TEXT NOT NULL,
  item_id BIGINT NOT NULL REFERENCES hub_activities(id) ON DELETE CASCADE,
  publication_revision INTEGER NOT NULL,
  desired_revision INTEGER NOT NULL,
  synced_revision INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL,
  retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(calendar_id,item_id,publication_revision)
 );
 CREATE UNIQUE INDEX IF NOT EXISTS hub_google_calendar_active
  ON hub_google_calendar_sync(calendar_id,item_id) WHERE active;
 CREATE INDEX IF NOT EXISTS hub_google_calendar_pending
  ON hub_google_calendar_sync(calendar_id,retry_at) WHERE desired_revision<>synced_revision;
`;

function config(env=process.env){
 const id=env.GOOGLE_CALENDAR_ID?.trim();
 const raw=env.GOOGLE_CALENDAR_CREDENTIALS;
 if(!id&&!raw)return null;
 if(!id||!raw)throw Error('Google Calendar configuration is incomplete.');
 // Limit the writer to the dedicated secondary calendar, not a primary inbox.
 if(!id.endsWith('@group.calendar.google.com'))throw Error('Google Calendar requires a dedicated secondary calendar ID.');
 let credentials;
 try{credentials=JSON.parse(raw);}catch{throw Error('Invalid Google Calendar credential JSON.');}
 if(credentials?.type!=='service_account'||typeof credentials.client_email!=='string'||!credentials.client_email||
  typeof credentials.private_key!=='string'||!credentials.private_key)throw Error('Invalid Google Calendar service account credentials.');
 return {id,credentials};
}

function eventId(calendarId,row){
 return 'tmc'+createHash('sha256').update(JSON.stringify([calendarId,String(row.item_id),row.publication_revision])).digest('hex');
}

function eventData(id,row){
 return {id,summary:row.title,start:{dateTime:new Date(row.starts_at).toISOString()},
  end:{dateTime:new Date(row.ends_at).toISOString()},
  extendedProperties:{private:{tmcPortalPublication:id}}};
}

const owned=(event,id)=>event?.id===id&&event.extendedProperties?.private?.tmcPortalPublication===id;
const statusCode=error=>Number(error?.response?.status||error?.status||0);
const missing=error=>[404,410].includes(statusCode(error));

function calendarClient({id,credentials}){
 // Use only the Calendar events scope. The existing Drive credentials remain separate.
 const {JWT}=require('google-auth-library');
 const client=new JWT({email:credentials.client_email,key:credentials.private_key,
  scopes:['https://www.googleapis.com/auth/calendar.events']});
 const base='https://www.googleapis.com/calendar/v3/calendars/'+encodeURIComponent(id)+'/events';
 return async (method,eventId,data,etag)=>{
  const url=eventId?base+'/'+encodeURIComponent(eventId):base;
  const response=await client.request({url,method,data,timeout:10000,retry:false,
   ...(method==='GET'?(eventId?{}:{params:{fields:'accessRole',maxResults:1}}):{params:{sendUpdates:'none'}}),
   ...(etag?{headers:{'If-Match':etag}}:{})});
  return response.data;
 };
}

async function syncEvent(request,calendarId,row){
 const id=eventId(calendarId,row);
 let existing;
 try{existing=await request('GET',id);}catch(error){if(!missing(error))throw error;}
 if(existing&&existing.status!=='cancelled'&&!owned(existing,id))throw Error('Google Calendar event ownership mismatch.');
 if(!row.active){
  if(!existing||existing.status==='cancelled')return;
  try{await request('DELETE',id,undefined,existing.etag);}catch(error){if(!missing(error))throw error;}
  return;
 }
 const data=eventData(id,row);
 if(!existing||existing.status==='cancelled'){
  try{await request('POST',null,data);return;}
  catch(error){if(statusCode(error)!==409)throw error;}
  // The previous insert may have succeeded despite a network failure.
  existing=await request('GET',id);
  if(existing.status==='cancelled'||!owned(existing,id))throw Error('Google Calendar event ID conflict.');
 }
 // Google can return equivalent timestamps with a different UTC offset.
 // A successful insert followed by a lost response also needs no second write.
 if(existing.summary===data.summary&&Date.parse(existing.start?.dateTime)===Date.parse(data.start.dateTime)&&
  Date.parse(existing.end?.dateTime)===Date.parse(data.end.dateTime))return;
 const {id:unused,...patch}=data;
 await request('PATCH',id,patch,existing.etag);
}

// Cross-instance lock: two Render instances may overlap during a deploy.
// Commit reconciliation before any remote request so IDs survive crashes.
async function locked(pool,work){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  const {rows:[row]}=await db.query('SELECT pg_try_advisory_xact_lock(674209,1) AS locked');
  if(!row.locked){await db.query('ROLLBACK');return false;}
  await work(db);
  await db.query('COMMIT');
  return true;
 }catch(error){await db.query('ROLLBACK');throw error;}
 finally{db.release();}
}

async function reconcile(pool,id){
 return locked(pool,async db=>{
  // Never send a new private title: withdrawn publications are delete-only.
  await db.query(`UPDATE hub_google_calendar_sync q SET active=FALSE,desired_revision=a.revision,retry_at=NOW()
   FROM hub_activities a WHERE q.calendar_id=$1 AND q.item_id=a.id AND q.active
   AND (a.archived_at IS NOT NULL OR NOT a.published OR a.audience<>'all')`,[id]);
  await db.query(`INSERT INTO hub_google_calendar_sync(calendar_id,item_id,publication_revision,desired_revision,active)
   SELECT $1,a.id,a.revision,a.revision,TRUE FROM hub_activities a
   WHERE a.kind='event' AND a.published AND a.audience='all' AND a.archived_at IS NULL
   AND (a.ends_at>=NOW() OR EXISTS(SELECT 1 FROM hub_google_calendar_sync q
    WHERE q.calendar_id=$1 AND q.item_id=a.id AND q.active))
   ON CONFLICT(calendar_id,item_id) WHERE active DO UPDATE SET
    desired_revision=EXCLUDED.desired_revision,retry_at=NOW()
   WHERE hub_google_calendar_sync.desired_revision<>EXCLUDED.desired_revision`,[id]);
 });
}

async function syncPending(pool,id,request,log=console.error){
 if(!await reconcile(pool,id))return false;
 return locked(pool,async db=>{
  const {rows}=await db.query(`SELECT q.item_id::text,q.publication_revision,q.desired_revision,q.active,
    CASE WHEN q.active THEN a.title END AS title,a.starts_at,a.ends_at
   FROM hub_google_calendar_sync q JOIN hub_activities a ON a.id=q.item_id
   WHERE q.calendar_id=$1 AND q.desired_revision<>q.synced_revision AND q.retry_at<=NOW()
   AND (NOT q.active OR (a.kind='event' AND a.published AND a.audience='all' AND a.archived_at IS NULL
    AND a.revision=q.desired_revision AND NOT EXISTS(SELECT 1 FROM hub_google_calendar_sync older
     WHERE older.calendar_id=q.calendar_id AND older.item_id=q.item_id AND NOT older.active
      AND older.desired_revision<>older.synced_revision)))
   ORDER BY q.active,q.retry_at,q.item_id LIMIT 5`,[id]);
  // A missing event can also mean the calendar is inaccessible. Verify
  // writable access before treating a 404 as an acknowledged deletion.
  if(rows.length){
   // The normal portal pool has a 15-second idle transaction limit. A single
   // synchronization can require several sequential, individually bounded
   // Google requests. Extend only this transaction, preserving the normal
   // timeout for every other route and releasing the lock at commit.
   await db.query("SET LOCAL idle_in_transaction_session_timeout = '90s'");
   const access=await request('GET',null);
   if(!['writer','owner'].includes(access?.accessRole))throw Error('Google Calendar is not writable.');
  }
  for(const row of rows){
   const keys=[id,row.item_id,row.publication_revision,row.desired_revision];
   try{
    await syncEvent(request,id,row);
    await db.query(`UPDATE hub_google_calendar_sync SET synced_revision=$4
     WHERE calendar_id=$1 AND item_id=$2 AND publication_revision=$3 AND desired_revision=$4`,keys);
   }catch(error){
    // Never print API request details or credentials. Retry without blocking event saves.
    log('Google Calendar synchronization failed:',statusCode(error)||'request failed');
    await db.query(`UPDATE hub_google_calendar_sync SET retry_at=NOW()+INTERVAL '2 minutes'
     WHERE calendar_id=$1 AND item_id=$2 AND publication_revision=$3 AND desired_revision=$4`,keys);
   }
  }
 });
}

function startGoogleCalendarSync(pool){
 let settings;
 try{settings=config();}catch(error){console.error(error.message);return ()=>{};}
 if(!settings)return ()=>{};
 let request;
 try{request=calendarClient(settings);}catch{console.error('Google Calendar authentication could not initialize.');return ()=>{};}
 let running=false,stopped=false;
 const tick=async()=>{
  if(running||stopped)return;
  running=true;
  try{await syncPending(pool,settings.id,request);}
  catch(error){console.error('Google Calendar synchronization check failed:',statusCode(error)||'database or request failed');}
  finally{running=false;}
 };
 const timer=setInterval(tick,30000);
 timer.unref();
 void tick();
 return ()=>{stopped=true;clearInterval(timer);};
}

module.exports={schema,config,eventId,eventData,syncEvent,reconcile,syncPending,startGoogleCalendarSync};
