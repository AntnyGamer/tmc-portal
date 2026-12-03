'use strict';
const {createHash,randomUUID}=require('node:crypto');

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
  claim_token UUID,
  lease_until TIMESTAMPTZ,
  last_error VARCHAR(120),
  PRIMARY KEY(calendar_id,item_id,publication_revision)
 );
 CREATE UNIQUE INDEX IF NOT EXISTS hub_google_calendar_active
  ON hub_google_calendar_sync(calendar_id,item_id) WHERE active;
 CREATE INDEX IF NOT EXISTS hub_google_calendar_pending_lease
  ON hub_google_calendar_sync(calendar_id,retry_at,lease_until) WHERE desired_revision<>synced_revision;
 CREATE TABLE IF NOT EXISTS hub_google_calendar_sync_status (
  calendar_id TEXT PRIMARY KEY,
  last_attempt_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_error VARCHAR(120),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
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

const END_NOTE='End time not specified. The displayed calendar duration is a placeholder.';
function eventData(id,row){
 const unspecified=row.ends_at==null;
 // Google requires an end timestamp and rejected endTimeUnspecified=true on
 // the dedicated calendar. Use a labeled compatibility duration instead.
 return {id,summary:row.title,location:row.location||'',start:{dateTime:new Date(row.starts_at).toISOString()},
  end:{dateTime:new Date(row.ends_at ?? (+new Date(row.starts_at)+3600000)).toISOString()},
  ...(unspecified?{description:END_NOTE}:{endTimeUnspecified:false}),
  extendedProperties:{private:{tmcPortalPublication:id,...(unspecified?{tmcPortalEndUnspecified:'true'}:{})}}};
}

const owned=(event,id)=>event?.id===id&&event.extendedProperties?.private?.tmcPortalPublication===id;
const statusCode=error=>Number(error?.response?.status||error?.status||0);
const missing=error=>[404,410].includes(statusCode(error));

const googleReasons=new Map([['accessNotConfigured','Calendar API not enabled'],['SERVICE_DISABLED','Calendar API not enabled'],['insufficientPermissions','Insufficient Google permissions'],['ACCESS_TOKEN_SCOPE_INSUFFICIENT','Insufficient Google permissions'],['forbidden','Google access forbidden'],['rateLimitExceeded','Google rate limit exceeded'],['userRateLimitExceeded','Google rate limit exceeded'],['quotaExceeded','Google quota exceeded'],['dailyLimitExceeded','Google quota exceeded'],['calendarUsageLimitsExceeded','Google calendar usage limit exceeded'],['forbiddenForNonOrganizer','Event organizer permission required']]);
function errorLabel(error){
 if(error?.message==='Google Calendar is not writable.')return 'Google Calendar is not writable.';
 if(error?.message==='Google Calendar event ownership mismatch.')return 'Calendar event ownership mismatch.';
 const code=statusCode(error);
 const body=error?.response?.data?.error;
 if(!code)return 'Google Calendar synchronization failed.';
 for(const entries of [body?.errors,body?.details]){
  if(!Array.isArray(entries))continue;
  for(const entry of entries){
   const reason=googleReasons.get(entry?.reason);
   if(reason)return reason+' ('+code+').';
  }
 }
 return 'Google Calendar request failed ('+code+').';
}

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

async function verifyCalendarAccess(request){
 const access=await request('GET',null);
 if(!['writer','owner'].includes(access?.accessRole))throw Error('Google Calendar is not writable.');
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
 const unspecified=row.ends_at==null;
 const marked=existing.extendedProperties?.private?.tmcPortalEndUnspecified==='true';
 const nativeUnspecified=existing.endTimeUnspecified===true;
 const description=typeof existing.description==='string'?existing.description:'';
 const hasNote=description.split('\n').includes(END_NOTE);
 const matchingEnd=Date.parse(existing.end?.dateTime)===Date.parse(data.end.dateTime);
 if(existing.summary===data.summary&&(existing.location||'')===data.location&&
  Date.parse(existing.start?.dateTime)===Date.parse(data.start.dateTime)&&
  (unspecified?(nativeUnspecified||(marked&&hasNote&&matchingEnd)):(!nativeUnspecified&&!marked&&matchingEnd)))return;
 const {id:unused,...patch}=data;
 if(unspecified){
  patch.endTimeUnspecified=false;
  patch.description=hasNote?description:[description,END_NOTE].filter(Boolean).join('\n\n');
 }else if(marked){
  patch.extendedProperties.private.tmcPortalEndUnspecified=null;
  // Remove only our exact trailing note, preserving calendar-editor text.
  if(description===END_NOTE)patch.description='';
  else if(description.endsWith('\n\n'+END_NOTE))patch.description=description.slice(0,-END_NOTE.length-2);
 }
 await request('PATCH',id,patch,existing.etag);
}

// Keep the advisory lock only around the short reconciliation transaction.
// Queue rows are claimed with a lease, then all Google requests run after COMMIT.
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
   AND (COALESCE(a.ends_at,a.starts_at)>=NOW() OR EXISTS(SELECT 1 FROM hub_google_calendar_sync q
    WHERE q.calendar_id=$1 AND q.item_id=a.id AND q.active))
   ON CONFLICT(calendar_id,item_id) WHERE active DO UPDATE SET
    desired_revision=EXCLUDED.desired_revision,retry_at=NOW()
   WHERE hub_google_calendar_sync.desired_revision<>EXCLUDED.desired_revision`,[id]);
 });
}

async function claimPending(pool,id){
 const token=randomUUID();
 // The single UPDATE statement atomically claims the locked rows.
 const {rows}=await pool.query(`WITH candidates AS (
    SELECT q.item_id,q.publication_revision
    FROM hub_google_calendar_sync q JOIN hub_activities a ON a.id=q.item_id
    WHERE q.calendar_id=$1 AND q.desired_revision<>q.synced_revision AND q.retry_at<=NOW()
     AND (q.lease_until IS NULL OR q.lease_until<=NOW())
     AND (NOT q.active OR (a.kind='event' AND a.published AND a.audience='all' AND a.archived_at IS NULL
      AND a.revision=q.desired_revision AND NOT EXISTS(SELECT 1 FROM hub_google_calendar_sync older
       WHERE older.calendar_id=q.calendar_id AND older.item_id=q.item_id AND NOT older.active
        AND older.desired_revision<>older.synced_revision)))
    ORDER BY q.active,q.retry_at,q.item_id
    LIMIT 5 FOR UPDATE OF q SKIP LOCKED
   )
   UPDATE hub_google_calendar_sync q
   SET claim_token=$2,lease_until=NOW()+INTERVAL '5 minutes'
   FROM candidates c JOIN hub_activities a ON a.id=c.item_id
   WHERE q.calendar_id=$1 AND q.item_id=c.item_id AND q.publication_revision=c.publication_revision
   RETURNING q.item_id::text,q.publication_revision,q.desired_revision,q.active,
    CASE WHEN q.active THEN a.title END AS title,a.starts_at,a.ends_at,
     CASE WHEN q.active THEN a.location END AS location`,[id,token]);
 return {token,rows};
}

async function updateSyncStatus(pool,id,{success=false,error=null}={}){
 await pool.query(`INSERT INTO hub_google_calendar_sync_status(calendar_id,last_attempt_at,last_success_at,last_error)
  VALUES($1,NOW(),CASE WHEN $2 THEN NOW() END,$3)
  ON CONFLICT(calendar_id) DO UPDATE SET last_attempt_at=NOW(),
   last_success_at=CASE WHEN $2 THEN NOW() ELSE hub_google_calendar_sync_status.last_success_at END,
   last_error=$3,updated_at=NOW()`,[id,success,error]);
}

async function calendarSyncStatus(pool,env=process.env){
 let settings;
 try{settings=config(env);}catch{return {configured:false,configurationError:true};}
 if(!settings)return {configured:false,configurationError:false};
 const {rows:[queue]}=await pool.query(`SELECT COUNT(*) FILTER (WHERE desired_revision<>synced_revision)::int AS pending,
  COUNT(*) FILTER (WHERE desired_revision<>synced_revision AND last_error IS NOT NULL)::int AS failed,
  MIN(CASE WHEN lease_until>NOW() THEN lease_until WHEN retry_at>NOW() THEN retry_at END) FILTER (WHERE desired_revision<>synced_revision) AS next_retry_at
  FROM hub_google_calendar_sync WHERE calendar_id=$1`,[settings.id]);
 const {rows:[status]}=await pool.query(`SELECT last_attempt_at,last_success_at,last_error
  FROM hub_google_calendar_sync_status WHERE calendar_id=$1`,[settings.id]);
 return {configured:true,...queue,lastAttemptAt:status?.last_attempt_at??null,
  lastSuccessAt:status?.last_success_at??null,lastError:status?.last_error??null};
}

async function syncPending(pool,id,request,log=console.error,backoff={failures:0}){
 if(!await reconcile(pool,id))return false;
 const {token,rows}=await claimPending(pool,id);
 // An empty or leased queue does not prove the Google credentials work.
 // Avoid redundant status writes and preserve the last real sync result.
 if(!rows.length)return true;
 // Verify access after the claim transaction has committed. A missing event can
 // also mean the calendar is inaccessible, so never acknowledge a 404 blindly.
 try{
  await verifyCalendarAccess(request);
  backoff.failures=0;
 }catch(error){
  const label=errorLabel(error);
  backoff.failures=Math.min(backoff.failures+1,6);
  const delay=Math.min(1800,60*2**(backoff.failures-1));
  await pool.query(`UPDATE hub_google_calendar_sync SET claim_token=NULL,lease_until=NULL,last_error=$3,
   retry_at=NOW()+$4::int*INTERVAL '1 second'
   WHERE calendar_id=$1 AND claim_token=$2`,[id,token,label,delay]);
  await updateSyncStatus(pool,id,{success:false,error:label});
  throw error;
 }
 let failed=false,processed=false,firstError=null;
 for(const row of rows){
  const keys=[id,row.item_id,row.publication_revision,token,row.desired_revision,row.active];
  try{
   // Events may have been changed while checking access or processing earlier rows.
   // Recheck publication, revision, and lease immediately before sending data.
   const {rows:[current]}=await pool.query(`SELECT 1 FROM hub_google_calendar_sync q
    JOIN hub_activities a ON a.id=q.item_id
    WHERE q.calendar_id=$1 AND q.item_id=$2 AND q.publication_revision=$3
     AND q.claim_token=$4 AND q.desired_revision=$5 AND q.active=$6 AND q.lease_until>NOW()
     AND (NOT q.active OR (a.kind='event' AND a.published AND a.audience='all'
      AND a.archived_at IS NULL AND a.revision=$5))`,keys);
   if(!current){
    await pool.query(`UPDATE hub_google_calendar_sync SET claim_token=NULL,lease_until=NULL
     WHERE calendar_id=$1 AND item_id=$2 AND publication_revision=$3 AND claim_token=$4`,keys.slice(0,4));
    continue;
   }
   await syncEvent(request,id,row);
   processed=true;
   await pool.query(`UPDATE hub_google_calendar_sync SET
    synced_revision=CASE WHEN desired_revision=$5 AND active=$6 THEN $5 ELSE synced_revision END,
    last_error=NULL,claim_token=NULL,lease_until=NULL
    WHERE calendar_id=$1 AND item_id=$2 AND publication_revision=$3 AND claim_token=$4`,keys);
  }catch(error){
   failed=true;
   const label=errorLabel(error);
   firstError??=label;
   // Never print API request details or credentials. Retry without blocking event saves.
   log('Google Calendar synchronization failed:',label);
   await pool.query(`UPDATE hub_google_calendar_sync SET
    retry_at=CASE WHEN desired_revision=$5 AND active=$6 THEN NOW()+INTERVAL '2 minutes' ELSE retry_at END,
    last_error=CASE WHEN desired_revision=$5 AND active=$6 THEN $7 ELSE NULL END,
    claim_token=NULL,lease_until=NULL
    WHERE calendar_id=$1 AND item_id=$2 AND publication_revision=$3 AND claim_token=$4`,
   [...keys,label]);
  }
 }
 let success=false;
 if(processed&&!failed){
  const {rows:[{drained}]}=await pool.query(`SELECT NOT EXISTS(
   SELECT 1 FROM hub_google_calendar_sync
   WHERE calendar_id=$1 AND desired_revision<>synced_revision) AS drained`,[id]);
  success=drained;
 }
 await updateSyncStatus(pool,id,{success,error:firstError});
 return true;
}

function startGoogleCalendarSync(pool){
 let settings;
 try{settings=config();}catch(error){console.error(error.message);return ()=>{};}
 if(!settings)return ()=>{};
 let request;
 try{request=calendarClient(settings);}catch{console.error('Google Calendar authentication could not initialize.');return ()=>{};}
 let running=false,stopped=false;
 const backoff={failures:0};
 const tick=async()=>{
  if(running||stopped)return;
  running=true;
  try{await syncPending(pool,settings.id,request,console.error,backoff);}
  catch(error){console.error('Google Calendar synchronization check failed:',errorLabel(error));}
  finally{running=false;}
 };
 const timer=setInterval(tick,30000);
 timer.unref();
 void tick();
 return ()=>{stopped=true;clearInterval(timer);};
}

module.exports={schema,config,calendarClient,verifyCalendarAccess,eventId,eventData,syncEvent,calendarSyncStatus,syncPending,startGoogleCalendarSync};
