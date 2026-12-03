'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {schema,config,verifyCalendarAccess,eventId,eventData,syncEvent,calendarSyncStatus,syncPending}=require('../src/portal/google-calendar-sync');
const {PGlite}=require('@electric-sql/pglite');
const calendar='example@group.calendar.google.com';
const row={item_id:'42',publication_revision:1,desired_revision:1,active:true,title:'Trivia night',location:'Meeting hall',
 starts_at:'2026-12-01T23:30:00Z',ends_at:'2026-12-02T01:00:00Z',description:'PRIVATE',meeting_url:'PRIVATE'};
const error=status=>Object.assign(Error('synthetic API error'),{response:{status}});

test('calendar configuration accepts trailing whitespace and requires dedicated service credentials',()=>{
 assert.equal(config({}),null);
 assert.throws(()=>config({GOOGLE_CALENDAR_ID:calendar}),/incomplete/);
 assert.throws(()=>config({GOOGLE_CALENDAR_ID:'primary@example.com',GOOGLE_CALENDAR_CREDENTIALS:'{}'}),/secondary/);
 const raw=JSON.stringify({type:'service_account',client_email:'test@example.com',private_key:'fake'})+'\n';
 assert.equal(config({GOOGLE_CALENDAR_ID:calendar,GOOGLE_CALENDAR_CREDENTIALS:raw}).id,calendar);
 assert.throws(()=>config({GOOGLE_CALENDAR_ID:calendar,GOOGLE_CALENDAR_CREDENTIALS:'{}'}),/credentials/);
});
test('deterministic Google IDs and public-only payload',()=>{
 const id=eventId(calendar,row);
 assert.match(id,/^[a-v0-9]{5,1024}$/);
 assert.equal(eventId(calendar,{...row,desired_revision:2}),id);
 assert.notEqual(eventId(calendar,{...row,publication_revision:3}),id);
 const body=eventData(id,row);
 assert.deepEqual(body.start,{dateTime:'2026-12-01T23:30:00.000Z'});
 assert.equal(body.summary,'Trivia night');
 assert.equal(body.location,'Meeting hall');
 assert.doesNotMatch(JSON.stringify(body),/PRIVATE/);
});
test('creates, updates and cancels only portal-owned Google events',async()=>{
 let stored;
 const calls=[];
 const request=async(method,id,body,etag)=>{
  calls.push(method);
  if(method==='GET'){if(!stored)throw error(404);return stored;}
  if(method==='POST'){assert.notEqual(body.endTimeUnspecified,true);stored={...body,etag:'v1'};return stored;}
  assert.equal(id,stored.id);assert.equal(etag,stored.etag);
  if(method==='PATCH'){assert.notEqual(body.endTimeUnspecified,true);stored={...stored,...body,etag:'v2'};return stored;}
  if(method==='DELETE')stored=null;
 };
 await syncEvent(request,calendar,row);
 assert.deepEqual(calls,['GET','POST']);
 await syncEvent(request,calendar,{...row,title:'Updated event',desired_revision:2});
 assert.equal(stored.summary,'Updated event');
 assert.deepEqual(calls.slice(-2),['GET','PATCH']);
 await syncEvent(request,calendar,{...row,ends_at:null});
 assert.equal(stored.extendedProperties.private.tmcPortalEndUnspecified,'true');
 assert.match(stored.description,/placeholder/);
 assert.equal(stored.end.dateTime,'2026-12-02T00:30:00.000Z');
 await syncEvent(request,calendar,{...row,ends_at:null});
 assert.equal(calls.at(-1),'GET');
 stored.description='Existing calendar editor note\n\n'+stored.description;
 await syncEvent(request,calendar,row);
 assert.equal(stored.endTimeUnspecified,false);
 assert.equal(stored.extendedProperties.private.tmcPortalEndUnspecified,null);
 assert.equal(stored.description,'Existing calendar editor note');
 assert.equal(stored.end.dateTime,'2026-12-02T01:00:00.000Z');
 await syncEvent(request,calendar,{...row,active:false,desired_revision:3,title:'Private'});
 assert.equal(stored,null);
 assert.deepEqual(calls.slice(-2),['GET','DELETE']);
 await syncEvent(request,calendar,{...row,active:false});
 assert.equal(calls.at(-1),'GET');
});
test('an ambiguous insert retry recovers owned event without duplicates',async()=>{
 const id=eventId(calendar,row);
 let gets=0;
 const methods=[];
 await syncEvent(async(method,remoteId,data)=>{
  methods.push(method);
  if(method==='GET'){if(!gets++)throw error(404);return {...eventData(id,row),etag:'v1'};}
  if(method==='POST')throw error(409);
  assert.equal(remoteId,id);assert.equal(data.summary,row.title);
 },calendar,row);
 assert.deepEqual(methods,['GET','POST','GET']);
});
test('unrelated entries are never overwritten or deleted and API errors are retriable',async()=>{
 for(const active of [true,false]){
  const calls=[];
  await assert.rejects(syncEvent(async(method,id)=>{calls.push(method);return {id,summary:'Unrelated'};},calendar,{...row,active}),/ownership/);
  assert.deepEqual(calls,['GET']);
 }
 await assert.rejects(syncEvent(async()=>{throw error(403);},calendar,row),/synthetic API error/);
});

test('persistent calendar queue backfills, retries, withdraws and republishes without leaking restricted events',async t=>{
 const db=await PGlite.create();
 t.after(()=>db.close());
 let transactionOpen=false;
 const pool={
  query:(sql,params)=>db.query(sql,params),
  connect:async()=>({query:async(sql,params)=>{
   if(sql==='BEGIN')transactionOpen=true;
   const result=await db.query(sql,params);
   if(sql==='COMMIT'||sql==='ROLLBACK')transactionOpen=false;
   return result;
  },release(){}})
 };
 await db.exec(`CREATE TABLE hub_activities (
  id BIGINT PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,audience TEXT NOT NULL,
  published BOOLEAN NOT NULL,revision INTEGER NOT NULL,archived_at TIMESTAMPTZ,
  starts_at TIMESTAMPTZ,ends_at TIMESTAMPTZ,location TEXT NOT NULL DEFAULT '');
 `+schema);
 await db.exec(`INSERT INTO hub_activities(id,kind,title,audience,published,revision,archived_at,starts_at,ends_at) VALUES
  (1,'event','Public original','all',TRUE,1,NULL,NOW()+INTERVAL '1 day',NULL),
  (2,'event','Restricted title','leadership',FALSE,1,NULL,NOW()+INTERVAL '1 day',NOW()+INTERVAL '2 days'),
  (3,'event','Unpublished title','all',FALSE,1,NULL,NOW()+INTERVAL '1 day',NOW()+INTERVAL '2 days'),
  (4,'opportunity','Opportunity','all',FALSE,1,NULL,NOW()+INTERVAL '1 day',NOW()+INTERVAL '2 days')`);
 await db.exec("UPDATE hub_activities SET location='Private staff room' WHERE id=2");
 const remote=new Map(),calls=[];
 let fail=true,access='writer';
 const request=async(method,id,data)=>{
  assert.equal(transactionOpen,false,'Google Calendar API requests must run outside database transactions');
  calls.push({method,id,data});
  if(method==='GET'&&!id)return {accessRole:access};
  if(method==='GET'){if(!remote.has(id))throw error(404);return remote.get(id);}
  if(method==='POST'){
   if(fail){fail=false;throw error(503);}
   assert.equal(remote.has(data.id),false);
   remote.set(data.id,{...data,etag:'1'});return remote.get(data.id);
  }
  if(method==='PATCH'){remote.set(id,{...remote.get(id),...data});return remote.get(id);}
  if(method==='DELETE')remote.delete(id);
 };
 const tick=()=>syncPending(pool,calendar,request,()=>{});
 await tick();
 assert.equal(remote.size,0);
 let {rows}=await db.query('SELECT * FROM hub_google_calendar_sync');
 assert.equal(rows.length,1);assert.equal(rows[0].synced_revision,0);
 assert.equal(rows[0].claim_token,null);
 assert.match(rows[0].last_error,/503/);
 const credentials={GOOGLE_CALENDAR_ID:calendar,
  GOOGLE_CALENDAR_CREDENTIALS:JSON.stringify({type:'service_account',client_email:'test@example.com',private_key:'fake'})};
 assert.equal((await calendarSyncStatus(pool,credentials)).failed,1);
 await db.exec('UPDATE hub_google_calendar_sync SET retry_at=NOW()');
 await tick();
 const oldId=[...remote.keys()][0];
 assert.equal(remote.get(oldId).summary,'Public original');
 assert.equal(remote.get(oldId).extendedProperties.private.tmcPortalEndUnspecified,'true');
 assert.match(remote.get(oldId).description,/placeholder/);
 assert.equal(remote.get(oldId).location,'');
 const writesBefore=calls.filter(call=>['POST','PATCH','DELETE'].includes(call.method)).length;
 await db.exec("UPDATE hub_activities SET revision=2 WHERE id=1");
 await tick();
 assert.equal(calls.filter(call=>['POST','PATCH','DELETE'].includes(call.method)).length,writesBefore);
 await db.exec("UPDATE hub_activities SET title='Public edit',location='New hall',revision=3 WHERE id=1");
 await tick();
 assert.equal(remote.get(oldId).summary,'Public edit');
 assert.equal(remote.get(oldId).location,'New hall');
 await db.exec("UPDATE hub_activities SET title='New private title',audience='leadership',published=FALSE,revision=4 WHERE id=1");
 access='reader';
 await assert.rejects(tick(),/not writable/);
 assert.equal(remote.size,1);
 assert.equal((await calendarSyncStatus(pool,credentials)).failed,1);
 assert.ok(new Date((await calendarSyncStatus(pool,credentials)).next_retry_at)>new Date());
 const beforeRetry=calls.length;await tick();assert.equal(calls.length,beforeRetry);
 await db.exec('UPDATE hub_google_calendar_sync SET retry_at=NOW()');
 const forbidden=Object.assign(Error('PRIVATE_RAW_ERROR'),{response:{status:403,data:{error:{errors:[{reason:'unknown'},{reason:'accessNotConfigured',message:'PRIVATE_RAW_ERROR'}],details:[{reason:'forbidden'}]}}}});
 const backoff={failures:1};
 await assert.rejects(syncPending(pool,calendar,async()=>{throw forbidden;},()=>{},backoff),/PRIVATE_RAW_ERROR/);
 const status403=await calendarSyncStatus(pool,credentials);
 assert.equal(status403.lastError,'Calendar API not enabled (403).');
 assert.ok(new Date(status403.next_retry_at)-Date.now()>90000);
 assert.equal(backoff.failures,2);
 await db.exec('UPDATE hub_google_calendar_sync SET retry_at=NOW()');
 access='writer';await syncPending(pool,calendar,request,()=>{},backoff);
 assert.equal(backoff.failures,0);
 assert.equal(remote.size,0);
 await db.exec("UPDATE hub_activities SET title='Published again',audience='all',published=TRUE,revision=5 WHERE id=1");
 await tick();
 const newId=[...remote.keys()][0];
 assert.notEqual(newId,oldId);assert.equal(remote.get(newId).summary,'Published again');
 await db.exec("UPDATE hub_activities SET archived_at=NOW(),revision=6 WHERE id=1");
 await tick();
 assert.equal(remote.size,0);
 assert.doesNotMatch(JSON.stringify(calls),/New private title|Restricted title|Unpublished title|Opportunity|Private staff room/);
 ({rows}=await db.query('SELECT active,desired_revision,synced_revision,claim_token,lease_until,last_error FROM hub_google_calendar_sync ORDER BY publication_revision'));
 assert.equal(rows.length,2);
 assert.ok(rows.every(row=>!row.active&&row.desired_revision===row.synced_revision&&row.claim_token===null&&row.lease_until===null&&!row.last_error));
 const status=await calendarSyncStatus(pool,credentials);
 assert.equal(status.pending,0);assert.equal(status.failed,0);assert.ok(status.lastSuccessAt);
 const callCount=calls.length;
 await tick();
 assert.equal(calls.length,callCount,'an idle queue must not send unnecessary Google requests');
 assert.deepEqual(await calendarSyncStatus(pool,credentials),status,'an idle queue must not record a fictitious successful sync');
});

test('unchanged public event data avoids a redundant calendar write',async()=>{
 const id=eventId(calendar,row),methods=[];
 const existing={...eventData(id,row),start:{dateTime:'2026-12-01T18:30:00-05:00'},end:{dateTime:'2026-12-01T20:00:00-05:00'}};
 await syncEvent(async(method,remoteId)=>{
  methods.push(method);assert.equal(remoteId,id);return existing;
 },calendar,{...row,desired_revision:2,description:'New private notes'});
 assert.deepEqual(methods,['GET']);
});

test('queue leases prevent duplicates and stale publications after an event becomes private',async t=>{
 const db=await PGlite.create();
 t.after(()=>db.close());
 let transactionOpen=false;
 const pool={
  query:(...args)=>db.query(...args),
  connect:async()=>({query:async(sql,params)=>{
   if(sql==='BEGIN')transactionOpen=true;
   const result=await db.query(sql,params);
   if(sql==='COMMIT'||sql==='ROLLBACK')transactionOpen=false;
   return result;
  },release(){}})
 };
 await db.exec(`CREATE TABLE hub_activities (
  id BIGINT PRIMARY KEY,kind TEXT NOT NULL,title TEXT NOT NULL,audience TEXT NOT NULL,
  published BOOLEAN NOT NULL,revision INTEGER NOT NULL,archived_at TIMESTAMPTZ,
  starts_at TIMESTAMPTZ,ends_at TIMESTAMPTZ,location TEXT NOT NULL DEFAULT '');
 `+schema);
 await db.exec(`INSERT INTO hub_activities(id,kind,title,audience,published,revision,archived_at,starts_at,ends_at) VALUES
  (1,'event','One public event','all',TRUE,1,NULL,NOW()+INTERVAL '1 day',NOW()+INTERVAL '2 days')`);
 let beginAccess,releaseAccess;
 const accessStarted=new Promise(resolve=>{beginAccess=resolve;});
 const accessGate=new Promise(resolve=>{releaseAccess=resolve;});
 const remote=new Map(),calls=[];
 const request=async(method,id,data)=>{
  assert.equal(transactionOpen,false);
  calls.push(method);
  if(method==='GET'&&!id){beginAccess();await accessGate;return {accessRole:'writer'};}
  if(method==='GET')throw error(404);
  if(method==='POST'){remote.set(data.id,data);return data;}
 };
 const first=syncPending(pool,calendar,request,()=>{});
 await accessStarted;
 await syncPending(pool,calendar,async()=>{throw Error('A leased row must not be requested twice.');},()=>{});
 await db.exec("UPDATE hub_activities SET title='Private revision',published=FALSE,revision=2 WHERE id=1");
 releaseAccess();
 await first;
 assert.equal(calls.filter(method=>method==='POST').length,0);
 assert.equal(remote.size,0);
 const credentials={GOOGLE_CALENDAR_ID:calendar,
  GOOGLE_CALENDAR_CREDENTIALS:JSON.stringify({type:'service_account',client_email:'test@example.com',private_key:'fake'})};
 assert.equal((await calendarSyncStatus(pool,credentials)).lastSuccessAt,null);
 await db.exec("UPDATE hub_activities SET title='Public again',published=TRUE,revision=3 WHERE id=1");
 await syncPending(pool,calendar,request,()=>{});
 assert.equal(calls.filter(method=>method==='POST').length,1);
 assert.equal(remote.size,1);
 assert.equal([...remote.values()][0].summary,'Public again');
 const {rows:[row]}=await db.query('SELECT synced_revision,desired_revision,claim_token,lease_until FROM hub_google_calendar_sync');
 assert.equal(row.synced_revision,row.desired_revision);
 assert.equal(row.claim_token,null);
 assert.equal(row.lease_until,null);
});

test('repeated calendar queue initialization preserves publication state',async t=>{
 const db=await PGlite.create();
 t.after(()=>db.close());
 await db.exec('CREATE TABLE hub_activities(id BIGINT PRIMARY KEY);'+schema);
 await db.exec(`INSERT INTO hub_activities VALUES(7);
  INSERT INTO hub_google_calendar_sync(calendar_id,item_id,publication_revision,desired_revision,synced_revision,active)
   VALUES('legacy@group.calendar.google.com',7,1,2,1,TRUE);`);
 await db.exec(schema);
 const {rows:[columns]}=await db.query(`SELECT
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='hub_google_calendar_sync' AND column_name='claim_token') AS has_claim,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='hub_google_calendar_sync' AND column_name='lease_until') AS has_lease,
  EXISTS(SELECT 1 FROM information_schema.columns WHERE table_name='hub_google_calendar_sync' AND column_name='last_error') AS has_error`);
 assert.deepEqual(columns,{has_claim:true,has_lease:true,has_error:true});
 const {rows}=await db.query('SELECT item_id::text AS item_id,desired_revision,synced_revision FROM hub_google_calendar_sync');
 assert.deepEqual(rows,[{item_id:'7',desired_revision:2,synced_revision:1}]);
});

test('calendar health verifies writer or owner access without changing events',async()=>{
 for(const accessRole of ['writer','owner']){
  await verifyCalendarAccess(async(method,id)=>{assert.equal(method,'GET');assert.equal(id,null);return {accessRole};});
 }
 for(const accessRole of ['reader','freeBusyReader',undefined])
  await assert.rejects(verifyCalendarAccess(async()=>({accessRole})),/not writable/);
});
