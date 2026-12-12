'use strict';
process.env.TMC_OWNER_PERSON_ID='1';

process.env.NODE_ENV = 'test';
process.env.SESSION_KEY = 'synthetic-member-hub-testing-key';
process.env.DATABASE_URL = 'postgres://unused:unused@localhost/mock';

const assert = require('node:assert/strict');
const {test} = require('node:test');
const {PGlite} = require('@electric-sql/pglite');
const pg = require('pg');
const driveModule = require('../src/data/drive-resources');
const files = new Map([
 ['shared-file-123',{id:'shared-file-123',name:'Member guide.pdf',mimeType:'application/pdf'}],
 ['secret-file-123',{id:'secret-file-123',name:'Private leadership file.pdf',mimeType:'application/pdf'}]
]);
const missing = () => Object.assign(Error('Resource not found.'),{status:404});
const resourceLookups=[];
driveModule.createResourceDrive = ({folderId}) => ({
 enabled:()=>true,
 async locate(id) {
  resourceLookups.push(id);
  const restricted = Boolean(folderId);
  if (!files.has(id) || restricted !== id.startsWith('secret')) throw missing();
  return {file:files.get(id),path:[{id:'portal-root',name:'Resources'},{id:'child-folder-123',name:'Guides'}]};
 }
});

let database;
pg.Pool.prototype.query = async function(sql,params=[]) {
 if (sql.trim().startsWith('CREATE TABLE IF NOT EXISTS people')) {
  await database.exec(sql);
  return {rows:[],rowCount:0};
 }
 const result=await database.query(sql,params);
 return {...result,rowCount:result.affectedRows || result.rows.length};
};
pg.Pool.prototype.connect = async function() {return {query:this.query.bind(this),release(){}};};
const {app,encodePassword,initializeDatabase} = require('../server');
const {zonedInstant,webUrl} = require('../src/portal/member-hub-common');
const {renderCalendar,calendarEntry} = require('../src/portal/member-calendar');
const {cardToken,verifyCard} = require('../src/portal/member-profile');
const shortCode = /^[2-9A-HJ-NP-Z]{8}$/;

const tomorrow = new Date(Date.now()+36*3600000).toISOString().slice(0,16);
const reminderTime = new Date(Date.now()+3*3600000).toISOString().slice(0,16);
const tomorrowEnd = new Date(Date.parse(tomorrow+'Z')+3600000).toISOString().slice(0,16);
const date = ts => new Date(ts).toISOString().slice(0,10);
const event = {
 title:'Public service day',description:'Please bring a packed lunch.',audience:'all',mode:'hybrid',
 location:'Meeting hall',meeting_url:'https://meet.example/secret',time_zone:'UTC',
 starts:tomorrow,ends:tomorrowEnd,capacity:1,published:false
};
const opportunity = {
 title:'Help prepare materials',description:'Prepare reading materials.',audience:'other',mode:'remote',
 time_zone:'UTC',deadline:tomorrow,capacity:1,approval_required:true,make_assignment:true
};

test('membership cards are valid through the next calendar anniversary including leap-day issues', () => {
 const key='test-signing-key',person={credential_version:1},profile={membership_id:'ABCDEF23'};
 for(const [issued,expires] of [['2026-11-26T13:20:00Z','2027-11-27'],['2028-02-29T23:59:59Z','2029-03-01'],['2027-03-01T00:00:00Z','2028-03-02']]){
  const token=cardToken(key,person,profile,Date.parse(issued));
  const expiration=Number(token.split('.')[2])*86400000;
  assert.equal(date(expiration),expires);
  assert.deepEqual(verifyCard(key,token,expiration-1),{id:profile.membership_id,version:1});
  assert.equal(verifyCard(key,token,expiration),null);
 }
});

test('meeting links accept a missing HTTPS scheme without weakening URL validation',()=>{
 assert.equal(webUrl('meet.example/room','meeting link'),'https://meet.example/room');
 assert.equal(webUrl('www.meet.example/room','meeting link'),'https://www.meet.example/room');
 assert.equal(webUrl('https://meet.example/room','meeting link'),'https://meet.example/room');
 assert.equal(webUrl('', 'meeting link'),'');
 assert.throws(()=>webUrl('http://meet.example/room','meeting link'),/valid HTTPS/);
 assert.throws(()=>webUrl('javascript:alert(1)','meeting link'),/valid HTTPS/);
 assert.throws(()=>webUrl('https://user:pass@meet.example','meeting link'),/valid HTTPS/);
});

test('calendar UIDs survive the custom domain change while links use the new domain',()=>{
 const legacy='https://tmc-leadership-portal.onrender.com',current='https://portal.themoralcoalition.org';
 const event={id:'42',title:'Event',starts_at:'2026-12-01T18:00:00Z',ends_at:'2026-12-01T19:00:00Z',updated_at:'2026-11-26T12:00:00Z'};
 const task={id:'42',title:'Task',due_date:'2026-12-01',updated_at:event.updated_at};
 for(const [kind,item] of [['event',event],['task',task]]){
  const oldEntry=calendarEntry(kind,item,legacy),newEntry=calendarEntry(kind,item,current);
  assert.equal(oldEntry.uid,'tmc-'+kind+'-42@tmc-leadership-portal.onrender.com');
  assert.equal(newEntry.uid,oldEntry.uid);
  assert.equal(newEntry.url,current+'/#'+kind+'-42');
  assert.deepEqual(newEntry,{...oldEntry,url:newEntry.url});
 }
});

test('calendar handles DST gaps and folds, preserves wall-clock time across DST, date-only deadlines and UTF-8 safe iCalendar', () => {
 assert.throws(()=>zonedInstant('2026-03-08T02:30','America/New_York'),/does not exist/);
 const beforeDst=zonedInstant('2026-03-07T01:30','America/New_York');
 const afterDst=zonedInstant('2026-03-09T01:30','America/New_York');
 assert.equal(beforeDst.toISOString(),'2026-03-07T06:30:00.000Z');
 assert.equal(afterDst.toISOString(),'2026-03-09T05:30:00.000Z');
 const wallTime=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
 assert.equal(wallTime.format(beforeDst),wallTime.format(afterDst),'the local event time must remain 1:30 across the DST change');
 assert.equal(zonedInstant('2026-11-01T01:30','America/New_York').toISOString(),'2026-11-01T05:30:00.000Z');
 assert.equal(zonedInstant('2026-11-01T01:30','America/New_York','later').toISOString(),'2026-11-01T06:30:00.000Z');
 assert.equal(zonedInstant('2026-04-05T01:45','Australia/Lord_Howe','later')-
  zonedInstant('2026-04-05T01:45','Australia/Lord_Howe','earlier'),1800000);
 assert.throws(()=>zonedInstant('2026-02-31T02:30','UTC'),/valid date/);
 assert.throws(()=>zonedInstant('2026-11-01T01:30','Bad/Zone'),/time zone/);
 const entry=calendarEntry('task',{id:'4',title:'One, two; three\nATTENDEE:ignored '+ '😀'.repeat(100),due_date:'2026-11-26',
  updated_at:'2026-11-25T23:00:00Z'},'https://portal.example');
 const text=renderCalendar([entry]);
 assert.match(text,/DTSTART;VALUE=DATE:20261126\r\nDTEND;VALUE=DATE:20261127/);
 const eventText=renderCalendar([calendarEntry('event',{id:'5',title:'TMC event',
  starts_at:'2026-11-27T15:00:00Z',ends_at:'2026-11-27T16:00:00Z',location:'Hall, Room 2',
  updated_at:'2026-11-26T12:00:00Z'},'https://portal.example')]);
 assert.match(eventText,/LOCATION:Hall\\, Room 2/);
 assert.match(text,/SUMMARY:One\\, two\\; three\\nATTENDEE:ignored/);
 assert.doesNotMatch(text,/\r\nATTENDEE:/);
 assert.ok(text.split('\r\n').every(line=>Buffer.byteLength(line)<=75));
});

test('member hub supports authenticated member and organizer workflows',async t => {
 database=await PGlite.create();
 t.after(()=>database.close());
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin='http://127.0.0.1:'+server.address().port;
 const credentials={};
 const call=async (url,account,method='GET',body)=>{
  const result=await fetch(origin+url,{method,redirect:'manual',headers:{'Content-Type':'application/json',
   ...(credentials[account]?{Cookie:credentials[account]}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:result.status,body:result.headers.get('content-type')?.includes('application/json')?await result.json():await result.text(),
   location:result.headers.get('location'),cookie:result.headers.get('set-cookie')?.split(';')[0]};
 };
 const hub=(url,...args)=>call('/api/hub/'+url,...args);
 await initializeDatabase();
 const password=await encodePassword('Synthetic hub password');
 await database.query(`INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label,member_since) VALUES
  ('Administrator','President',ARRAY['President'],$1,true,'leadership',NULL,'2000-01-01'),
  ('Events Organiser','Events Director',ARRAY['Events Director'],$1,false,'leadership',NULL,NULL),
  ('Volunteer Organiser','Volunteer Coordinator',ARRAY['Volunteer Coordinator'],$1,false,'leadership',NULL,NULL),
  ('Member A','Other','{}',$1,false,'other','member',CURRENT_DATE),
  ('Member B','Other','{}',$1,false,'other','volunteer',CURRENT_DATE),
  ('Membership Organiser','Membership Director',ARRAY['Membership Director'],$1,false,'leadership',NULL,NULL),
  ('Communications Organiser','Communications Director',ARRAY['Communications Director'],$1,false,'leadership',NULL,NULL)`,[password]);
 for (const [index,account] of ['admin','events','volunteer','member','peer','membership','engagement'].entries()) {
  const loggedIn=await call('/api/member',null,'POST',{person_id:String(index+1),password:'Synthetic hub password',
   entry_type:['member','peer'].includes(account)?'other':'leadership'});
  assert.equal(loggedIn.status,200);
  credentials[account]=loggedIn.cookie;
 }

 await t.test('existing users survive a repeatable additive initialization',async()=>{
  await initializeDatabase();
  assert.equal((await database.query('SELECT count(*)::int AS total FROM people')).rows[0].total,7);
  assert.equal((await hub('dashboard')).status,401);
  const result=await hub('dashboard','member');
  assert.deepEqual(result.body.events,[]);
  assert.equal(result.body.onboarding,true);
  assert.equal(Object.hasOwn(result.body,'canManageEvents'),false);
  assert.equal(Object.hasOwn(result.body,'canManageOpportunities'),false);
 });

 await t.test('dashboard counts all pending applications only for administrators when review is available',async()=>{
  const {rows}=await database.query(`INSERT INTO membership_applications(id,email,details,status,verify_expires_at)
   SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,
   'count-test-'||i||'@example.invalid','{}'::jsonb,
   CASE WHEN i<=12 THEN 'pending' WHEN i=13 THEN 'unverified' WHEN i=14 THEN 'approved' ELSE 'blocked' END,
   NOW()+INTERVAL '1 day' FROM generate_series(1,15) i RETURNING id`);
  const previous={NODE_ENV:process.env.NODE_ENV,TMC_DEPLOYMENT_BRANCH:process.env.TMC_DEPLOYMENT_BRANCH,TMC_DEPLOYMENT_PREVIEW:process.env.TMC_DEPLOYMENT_PREVIEW};
  try{
   assert.equal(Object.hasOwn((await hub('dashboard','admin')).body,'pendingApplicationCount'),false);
   Object.assign(process.env,{NODE_ENV:'production',TMC_DEPLOYMENT_BRANCH:'main',TMC_DEPLOYMENT_PREVIEW:'false'});
   assert.equal((await hub('dashboard','admin')).body.pendingApplicationCount,12);
   for(const account of ['member','peer','events','volunteer','membership','engagement']){
    const result=await hub('dashboard',account);assert.equal(result.status,200);
    assert.equal(Object.hasOwn(result.body,'pendingApplicationCount'),false);
   }
   await database.query("UPDATE membership_applications SET status='approved' WHERE id=$1",[rows[0].id]);
   assert.equal((await hub('dashboard','admin')).body.pendingApplicationCount,11);
   await database.query("UPDATE membership_applications SET status='blocked' WHERE status='pending' AND id=ANY($1::uuid[])",[rows.map(row=>row.id)]);
   assert.equal((await hub('dashboard','admin')).body.pendingApplicationCount,0);
   process.env.TMC_DEPLOYMENT_PREVIEW='true';
   assert.equal((await hub('dashboard','admin')).body.pendingApplicationCount,0);
   process.env.TMC_DEPLOYMENT_PREVIEW='false';
   process.env.TMC_DEPLOYMENT_BRANCH='staging';
   assert.equal(Object.hasOwn((await hub('dashboard','admin')).body,'pendingApplicationCount'),false);
  }finally{
   for(const [key,value] of Object.entries(previous)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
   await database.query('DELETE FROM membership_applications WHERE id=ANY($1::uuid[])',[rows.map(row=>row.id)]);
  }
 });

 await t.test('member roster is restricted to membership managers and contains no private contact data',async()=>{
  assert.equal((await hub('roster')).status,401);
  for(const account of ['member','peer','events','volunteer','engagement'])
   assert.equal((await hub('roster',account)).status,403);
  for(const account of ['admin','membership']){
   const result=await hub('roster',account);
   assert.equal(result.status,200);
   assert.deepEqual(result.body.items.map(row=>row.name),['Administrator','Communications Organiser','Events Organiser','Member A','Membership Organiser','Volunteer Organiser']);
   for(const row of result.body.items)assert.deepEqual(Object.keys(row).sort(),account==='admin'?['has_extra_permissions','has_password','id','is_admin','member_since','name','other_label','participation_mode','portal_type','roles']:['has_extra_permissions','id','is_admin','member_since','name','other_label','portal_type','roles']);
   if(account==='admin'){assert.deepEqual(result.body.otherAccounts.map(row=>row.name),['Member B']);assert.equal(result.body.otherAccounts[0].is_active,true);assert.equal(result.body.otherAccounts[0].has_password,true);}
   else assert.equal(result.body.otherAccounts,undefined);
  }
  await database.query("UPDATE people SET is_active=false WHERE id=4");
  try{assert.ok(!(await hub('roster','membership')).body.items.some(row=>row.id==='4'));const admin=await hub('roster','admin');assert.ok(admin.body.otherAccounts.some(row=>row.id==='4'&&row.is_active===false));}
  finally{await database.query("UPDATE people SET is_active=true WHERE id=4");}
  assert.equal((await hub('applications','admin')).status,404);
 });

 await t.test('membership editor protects private fields and combines administrator changes atomically',async()=>{
  assert.equal((await hub('members/4')).status,401);
  for(const account of ['member','peer','events','volunteer','engagement'])assert.equal((await hub('members/4',account)).status,403);
  const original=(await hub('members/4','membership')).body;
  assert.deepEqual(Object.keys(original).sort(),['id','member_since','name','recognition_note']);
  assert.equal(original.name,'Member A');
  assert.equal((await hub('members/4','admin')).body.id,'4');
  assert.equal((await hub('members/999','membership')).status,404);
  const body={name:'Member A Edited',roles:[],is_admin:false,portal_type:'other',other_label:'member',participation_mode:null,membership:{member_since:'2026-01-01',recognition_note:'Private test recognition'}};
  assert.equal((await call('/api/people/4','membership','PATCH',body)).status,403);
  assert.equal((await call('/api/people/4','admin','PATCH',{...body,membership:{member_since:'2099-01-01'}})).status,400);
  assert.deepEqual((await hub('members/4','admin')).body,original);
  assert.equal((await call('/api/people/4','admin','PATCH',body)).status,200);
  assert.deepEqual((await hub('members/4','membership')).body,{id:'4',name:body.name,...body.membership});
  assert.equal((await hub('members/4','membership','PATCH',{recognition_note:'',name:'Unauthorized rename',is_admin:true})).status,200);
  assert.equal((await hub('members/4','admin')).body.name,body.name);
  assert.equal((await hub('members/4','admin')).body.recognition_note,'');
  const {rows:[person]}=await database.query('SELECT is_admin FROM people WHERE id=4');
  assert.equal(person.is_admin,false);
  await database.query('UPDATE people SET is_active=false WHERE id=4');
  try{
   assert.equal((await hub('members/4','membership')).status,404);
   assert.equal((await call('/api/people/4','admin','PATCH',{...body,name:'Must roll back'})).status,404);
   assert.equal((await database.query('SELECT name FROM people WHERE id=4')).rows[0].name,body.name);
  }finally{await database.query('UPDATE people SET is_active=true WHERE id=4');}
  assert.equal((await call('/api/people/4','admin','PATCH',{...body,name:original.name,membership:{member_since:original.member_since,recognition_note:original.recognition_note}})).status,200);
 });

 await t.test('Google Calendar synchronization health is restricted to administrators',async()=>{
  const previousId=process.env.GOOGLE_CALENDAR_ID,previousCredentials=process.env.GOOGLE_CALENDAR_CREDENTIALS;
  process.env.GOOGLE_CALENDAR_ID='test@group.calendar.google.com';
  process.env.GOOGLE_CALENDAR_CREDENTIALS=JSON.stringify({type:'service_account',client_email:'test@example.com',private_key:'not-used-in-status-check'});
  try{
   const admin=await hub('calendar-sync','admin');
   assert.equal(admin.status,200);
   assert.equal(admin.body.configured,true);
   assert.equal(admin.body.pending,0);
   assert.equal(admin.body.failed,0);
   assert.equal(Object.hasOwn(admin.body,'credentials'),false);
   assert.equal((await hub('calendar-sync','member')).status,403);
  }finally{
   if(previousId===undefined)delete process.env.GOOGLE_CALENDAR_ID;else process.env.GOOGLE_CALENDAR_ID=previousId;
   if(previousCredentials===undefined)delete process.env.GOOGLE_CALENDAR_CREDENTIALS;else process.env.GOOGLE_CALENDAR_CREDENTIALS=previousCredentials;
  }
 });

 await t.test('events enforce scope, capacity, RSVP changes and attendance',async()=>{
  assert.equal((await hub('events','member','POST',event)).status,403);
  assert.equal((await hub('events','volunteer','POST',event)).status,403);
  const made=await hub('events','events','POST',event);
  assert.equal(made.status,201,JSON.stringify(made.body));
  const id=made.body.item.id;
  const locations=await hub('events/locations?q=Meet','events');
  assert.equal(locations.status,200);
  assert.ok(locations.body.items.includes('Meeting hall'));
  assert.equal((await hub('events/locations?q=Meet','member')).status,403);
  const summary=(await hub('dashboard','member')).body.events.find(item=>item.id===id);
  assert.deepEqual(Object.keys(summary).sort(),['deadline','event_tag','id','mode','response','starts_at','title']);
  const rsvp=(account,response)=>hub('events/'+id+'/response',account,'POST',{response});
  assert.equal((await rsvp('member','going')).status,200);
  assert.equal((await rsvp('peer','going')).status,409);
  assert.equal((await rsvp('peer','maybe')).status,200);
  assert.equal((await rsvp('member','declined')).status,200);
  assert.equal((await rsvp('peer','going')).status,200);
  assert.equal((await hub('events/'+id+'/participants','member')).status,403);
  assert.equal((await hub('events/'+id+'/participants/5','events','PATCH',{attended:true})).status,409);
  const stale=await hub('events/'+id,'events','PATCH',{...event,revision:0});
  assert.equal(stale.status,409);
  const privateEvent=await hub('events','events','POST',{...event,audience:'leadership',title:'Private staff meeting'});
  assert.equal(privateEvent.status,201);
  const privateId=privateEvent.body.item.id;
  assert.equal((await hub('events/'+privateId,'member')).status,404);
  assert.equal((await hub('events/'+privateId+'/response','member','POST',{response:'going'})).status,404);
  assert.equal((await hub('calendar/event/'+privateId,'member')).status,404);
  await database.query("UPDATE hub_activities SET starts_at=NOW()-INTERVAL '1 hour' WHERE id=$1",[id]);
  assert.equal((await hub('events/'+id+'/participants/5','events','PATCH',{attended:true})).status,200);
  const history=(await hub('profile','peer')).body.history;
  assert.ok(history.some(item=>item.kind==='event'&&item.title===event.title));
  assert.equal((await hub('profile','member')).body.history.length,0);
 });
 await t.test('event edits enforce participation restrictions only when applicable',async t=>{
  const made=await hub('events','events','POST',{...event,capacity:2});
  assert.equal(made.status,201);
  const {id}=made.body.item;
  t.after(()=>database.query('DELETE FROM hub_activities WHERE id=$1',[id]));
  const path='events/'+id;
  for (const account of ['member','peer']) {
   assert.equal((await hub(path+'/response',account,'POST',{response:'going'})).status,200);
  }
  const edit={...event,revision:1};
  const tooSmall=await hub(path,'events','PATCH',edit);
  assert.equal(tooSmall.status,409);
  assert.match(tooSmall.body.error,/Capacity cannot be below/);
  const excluded=await hub(path,'events','PATCH',{...edit,audience:'leadership',capacity:null});
  assert.equal(excluded.status,409);
  assert.match(excluded.body.error,/excludes confirmed participants/);

  assert.equal((await hub(path,'events','PATCH',{...edit,capacity:null})).status,200);
 });

 await t.test('notifications open just one item, protect recipients and deduplicate event reminders',async()=>{
  const made=await hub('events','events','POST',{...event,capacity:null,starts:reminderTime,ends:tomorrowEnd});
  assert.equal(made.status,201);
  const id=made.body.item.id;
  assert.equal((await hub('events/'+id+'/response','member','POST',{response:'going'})).status,200);
  const first=await call('/api/notifications','member');
  assert.ok(first.body.hub_unread>=1);
  await call('/api/notifications','member');
  let reminders=(await hub('notices','member')).body.items.filter(row=>row.reason.startsWith('reminder'));
  assert.equal(reminders.length,1);
  const noticeId=reminders[0].id;
  assert.equal((await hub('notices/'+noticeId+'/open','peer','POST')).status,404);
  const opened=await hub('notices/'+noticeId+'/open','member','POST');
  assert.deepEqual(opened.body,{kind:'event',id,reason:'reminder-1'});
  assert.ok((await hub('notices','member')).body.items[0].read_at);
  assert.equal((await hub('events/'+id,'events','PATCH',{...event,capacity:null,starts:reminderTime,ends:tomorrowEnd,
   description:'Edited description',revision:1})).status,200);
  assert.equal((await call('/api/notifications','member')).body.hub_unread,undefined);
  const reschedule=new Date(Date.now()+4*3600000).toISOString().slice(0,16);
  assert.equal((await hub('events/'+id,'events','PATCH',{...event,capacity:null,starts:reschedule,ends:tomorrowEnd,revision:2})).status,200);
  await call('/api/notifications','member');
  reminders=(await hub('notices','member')).body.items.filter(row=>row.reason.startsWith('reminder'));
  assert.equal(reminders.length,2);
  assert.equal((await hub('events/'+id,'events','DELETE')).status,200);
  assert.ok((await hub('events/'+id,'member')).body.item.archived_at);
  assert.equal((await hub('events/'+id,'peer')).status,404);
  assert.equal((await call('/api/notifications/read','member','POST')).status,200);
  assert.equal((await call('/api/notifications','member')).body.unread_count,0);
 });

 await t.test('public feeds automatically publish Everyone events and keep cancellation UID stable',async()=>{
  const previous=process.env.TMC_PUBLIC_CALENDAR;
  t.after(()=>{if(previous===undefined)delete process.env.TMC_PUBLIC_CALENDAR;else process.env.TMC_PUBLIC_CALENDAR=previous;});
  process.env.TMC_PUBLIC_CALENDAR='false';
  assert.equal((await call('/tmc-events.ics')).status,404);
  const disabledFeed=await fetch(origin+'/tmc-events.json');
  assert.equal(disabledFeed.status,404);
  assert.equal(disabledFeed.headers.get('cache-control'),'no-store');
  assert.equal((await hub('events','member')).body.publicCalendar,null);
  delete process.env.TMC_PUBLIC_CALENDAR;
  const emptyFeed=await call('/tmc-events.ics');
  assert.equal(emptyFeed.status,200);
  assert.doesNotMatch(emptyFeed.body,/BEGIN:VEVENT/);
  const eventsResponse=(await hub('events','member')).body;
  assert.equal(eventsResponse.publicCalendar,'/tmc-events.ics');
  assert.equal(Object.hasOwn(eventsResponse,'isAdmin'),false);
  const {published:optOut,...automatic}=event;
  assert.equal((await hub('events','events','POST',{...automatic,photo_data:'/9j/AP/Z'})).status,400);
  assert.equal((await hub('events','member','POST',{...automatic,photo_data:'/9j/AP/Z'})).status,403);
  const photoData='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALMAD//Z';
  const item=await hub('events','events','POST',{...automatic,title:'Public TMC workshop',photo_data:photoData});
  assert.equal(item.status,201);
  const id=item.body.item.id;
  const detail=(await hub('events/'+id,'events')).body;
  assert.equal(detail.item.published,true);
  assert.equal(Object.hasOwn(detail,'publicCalendar'),false);
  const privateByChoice=await hub('events','events','POST',{...automatic,title:'Private by choice',location:'Private meeting address',published:false});
  assert.equal(privateByChoice.status,201);
  assert.equal((await hub('events/'+privateByChoice.body.item.id,'events')).body.item.published,false);
  const privateId=privateByChoice.body.item.id;
  assert.equal((await hub('events/'+privateId,'events','PATCH',{...automatic,title:'Private by choice',location:'Private meeting address',revision:1})).status,200);
  assert.equal((await hub('events/'+privateId,'events')).body.item.published,false);
  const privateGoogle=await hub('calendar/event/'+privateId+'?format=google','member');
  assert.equal(privateGoogle.status,303);
  const privateDestination=new URL(privateGoogle.location);
  assert.equal(privateDestination.searchParams.get('text'),'TMC event');
  assert.equal(privateDestination.searchParams.has('location'),false);
  const privateAuto=await hub('events','events','POST',{...automatic,audience:'leadership',title:'Private automatic event'});
  assert.equal(privateAuto.status,201);
  assert.equal((await hub('events/'+privateAuto.body.item.id,'events')).body.item.published,false);
  assert.equal((await hub('events','events','POST',{...event,audience:'leadership',published:true})).status,400);
  const feed=await call('/tmc-events.ics');
  assert.equal(feed.status,200);
  assert.match(feed.body,/SUMMARY:Public TMC workshop/);
  const website=await call('/tmc-events.json');
  assert.equal(website.status,200);
  const visible=website.body.items.find(x=>x.id===id);
  assert.equal(visible.description,event.description);
  assert.equal(visible.photo_url,'/tmc-event-photo/'+id+'?v='+detail.item.revision);
  assert.equal(Object.hasOwn(visible,'photo_data'),false);
  const image=await fetch(origin+visible.photo_url);
  assert.equal(image.status,200);
  assert.equal(image.headers.get('content-type'),'image/jpeg');
  assert.equal(image.headers.get('cache-control'),'no-store');
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'),photoData);
  assert.equal(Object.hasOwn(visible,'meeting_url'),false);
  assert.equal(Object.hasOwn(visible,'creator_id'),false);
  assert.ok(!website.body.items.some(x=>x.title.includes('Private')));
  assert.match(feed.body,/LOCATION:Meeting hall/);
  assert.doesNotMatch(feed.body,/Private by choice|Private meeting address/);
  assert.doesNotMatch(feed.body,/Private staff meeting|Private automatic event|meet\.example|packed lunch|VALARM/);
  const uid=feed.body.match(/UID:([^\r]+)/)[1];
  const previousOrigin=process.env.PUBLIC_BASE_URL;
  try {
   for(const origin of ['https://tmc-leadership-portal.onrender.com','https://portal.themoralcoalition.org']){
    process.env.PUBLIC_BASE_URL=origin;
    const subscription=await call('/tmc-events.ics');
    assert.equal(subscription.status,200);
    assert.ok(subscription.body.includes('UID:'+uid));
    assert.ok(subscription.body.includes('URL:'+origin+'/#event-'+id));
   }
  } finally {
   if(previousOrigin===undefined)delete process.env.PUBLIC_BASE_URL;
   else process.env.PUBLIC_BASE_URL=previousOrigin;
  }
  const google=await hub('calendar/event/'+id+'?format=google','member');
  assert.equal(google.status,303);
  const destination=new URL(google.location);
  assert.equal(destination.origin,'https://calendar.google.com');
  assert.equal(destination.searchParams.get('text'),'Public TMC workshop');
  assert.equal(destination.searchParams.get('location'),'Meeting hall');
  assert.doesNotMatch(google.location,/meet\.example/);
  process.env.TMC_PUBLIC_CALENDAR='false';
  const {published,...edit}=event;
  assert.equal((await hub('events/'+id,'events','PATCH',{...edit,title:'Rescheduled public TMC workshop',revision:1})).status,200);
  assert.equal((await hub('events/'+id,'events')).body.item.published,true);
  delete process.env.TMC_PUBLIC_CALENDAR;
  const changed=(await call('/tmc-events.ics')).body;
  assert.ok(changed.includes('UID:'+uid));
  assert.match(changed,/SUMMARY:Rescheduled public TMC workshop/);
  const movedPrivate={...edit,title:'New private title',audience:'leadership',published:false,revision:2};
  assert.equal((await hub('events/'+id,'events','PATCH',movedPrivate)).status,200);
  const withdrawn=(await call('/tmc-events.ics')).body;
  assert.ok(withdrawn.includes('UID:'+uid));
  assert.match(withdrawn,/STATUS:CANCELLED/);
  assert.doesNotMatch(withdrawn,/New private title|LOCATION:Meeting hall/);
  const hiddenPhoto=await fetch(origin+'/tmc-event-photo/'+id);
  assert.equal(hiddenPhoto.status,404);
  assert.equal(hiddenPhoto.headers.get('cache-control'),'no-store');
  assert.ok(!(await call('/tmc-events.json')).body.items.some(x=>x.id===id));
  for(const published of ['false','true',null,0]){
   assert.equal((await hub('events/'+id,'events','PATCH',{...edit,title:'Keep this private',published,revision:3})).status,400);
  }
  assert.ok(!(await call('/tmc-events.json')).body.items.some(x=>x.id===id));
  assert.equal((await hub('events/'+id,'events','PATCH',{...edit,title:'Public again',published:true,revision:3})).status,200);
  const republished=(await call('/tmc-events.ics')).body;
  assert.match(republished,/SUMMARY:Public again/);
  assert.equal((await call('/tmc-event-photo/'+id)).status,200);
  assert.doesNotMatch(republished,/STATUS:CANCELLED/);
  assert.equal((await hub('events/'+id,'events','PATCH',{...edit,title:'Public again',published:true,revision:4,photo_data:''})).status,200);
  assert.equal((await call('/tmc-events.json')).body.items.find(x=>x.id===id).photo_url,null);
  assert.equal((await hub('events/'+id,'events')).body.item.has_photo,false);
  assert.equal((await call('/tmc-event-photo/'+id)).status,404);
  assert.equal((await hub('events/'+id,'events','PATCH',{...edit,title:'Public again',published:true,revision:5,photo_data:photoData})).status,200);
  assert.equal((await call('/tmc-events.json')).body.items.find(x=>x.id===id).photo_url,'/tmc-event-photo/'+id+'?v=6');
  await hub('events/'+id,'events','DELETE');
  const cancelled=(await call('/tmc-events.ics')).body;
  assert.ok(cancelled.includes('UID:'+uid));
  assert.match(cancelled,/STATUS:CANCELLED/);
  const cancelledEvent=cancelled.split('BEGIN:VEVENT').find(item=>item.includes('UID:'+uid));
  assert.match(cancelledEvent,/SUMMARY:TMC event removed from public calendar/);
  assert.doesNotMatch(cancelledEvent,/Public again|LOCATION:Meeting hall/);
   assert.ok(!(await call('/tmc-events.json')).body.items.some(x=>x.id===id));
   assert.equal((await call('/tmc-event-photo/'+id)).status,404);
 });

 await t.test('completed events use separate recaps, with manager-only reminders and photos',async()=>{
  const photoData='/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAoHBwgHBgoICAgLCgoLDhgQDg0NDh0VFhEYIx8lJCIfIiEmKzcvJik0KSEiMEExNDk7Pj4+JS5ESUM8SDc9Pjv/2wBDAQoLCw4NDhwQEBw7KCIoOzs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozs7Ozv/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/ALMAD//Z';
  const made=await hub('events','events','POST',{...event,title:'Recap test',audience:'all',published:true,photo_data:photoData});
  assert.equal(made.status,201);
  const id=made.body.item.id;
  const path='events/'+id+'/recap';
  const previewPath=path+'-photo';
  assert.equal((await hub(previewPath,'events')).status,404);
  assert.equal((await hub(previewPath,'member')).status,403);
  assert.equal((await hub(path,'events','PATCH',{description:'Too early',revision:1})).status,409);
  await database.query(`UPDATE hub_activities SET starts_at=NOW()-INTERVAL '2 hours',ends_at=NOW()-INTERVAL '1 minute' WHERE id=$1`,[id]);
  assert.equal((await hub(path,'member','PATCH',{description:'Unauthorized',revision:1})).status,403);
  assert.equal((await hub('dashboard','events')).body.recap.id,id);
  assert.equal((await hub('dashboard','member')).body.recap,undefined);
  assert.equal((await hub(path,'events','PATCH',{snooze:true})).status,200);
  assert.notEqual((await hub('dashboard','events')).body.recap?.id,id);
  assert.equal((await hub('dashboard','admin')).body.recap.id,id);
  await database.query(`UPDATE hub_event_recap_snoozes SET remind_at=NOW()-INTERVAL '1 second' WHERE item_id=$1`,[id]);
  assert.equal((await hub('dashboard','events')).body.recap.id,id);
  assert.equal((await hub(path,'events','PATCH',{description:'x'.repeat(121),revision:1})).status,400);
  assert.equal((await hub(path,'events','PATCH',{description:'Recap',revision:0})).status,409);
  assert.equal((await hub(path,'events','PATCH',{description:'A successful gathering.',revision:1,photo_data:photoData})).status,200);
  const detail=(await hub('events/'+id,'events')).body.item;
  assert.equal(detail.description,event.description);
  assert.equal(detail.recap_description,'A successful gathering.');
  assert.equal(detail.has_photo,true);
  assert.equal(detail.has_recap_photo,true);
  const preview=await fetch(origin+'/api/hub/'+previewPath,{headers:{Cookie:credentials.events}});
  assert.equal(preview.status,200);
  assert.equal(preview.headers.get('content-type'),'image/jpeg');
  assert.equal(preview.headers.get('cache-control'),'private, no-store');
  assert.equal(Buffer.from(await preview.arrayBuffer()).toString('base64'),photoData);
  assert.equal((await hub(previewPath,'member')).status,403);
  assert.equal((await hub(previewPath)).status,401);
  await database.query('UPDATE hub_activities SET published=FALSE WHERE id=$1',[id]);
  assert.equal((await hub(previewPath,'events')).status,200);
  assert.equal((await fetch(origin+'/tmc-event-recap-photo/'+id)).status,404);
  await database.query('UPDATE hub_activities SET published=TRUE WHERE id=$1',[id]);
  assert.notEqual((await hub('dashboard','events')).body.recap?.id,id);
  const publicItem=(await call('/tmc-events.json')).body.items.find(x=>x.id===id);
  assert.equal(publicItem.recap_description,detail.recap_description);
  assert.equal(publicItem.recap_photo_url,'/tmc-event-recap-photo/'+id+'?v=2');
  assert.equal((await fetch(origin+publicItem.recap_photo_url)).status,200);
  assert.equal((await hub(path,'events','PATCH',{snooze:true})).status,200);
  assert.equal((await database.query('SELECT item_id FROM hub_event_recap_snoozes WHERE item_id=$1',[id])).rowCount,0);
  assert.equal((await hub(path,'events','PATCH',{description:'Updated recap',revision:2,photo_data:''})).status,200);
  assert.equal((await fetch(origin+publicItem.recap_photo_url)).status,404);
  assert.equal((await hub(previewPath,'events')).status,404);
  assert.equal((await fetch(origin+publicItem.recap_photo_url.replace('tmc-event-recap-photo','TMC-EVENT-RECAP-PHOTO'))).status,404);
  assert.equal((await fetch(origin+publicItem.photo_url)).status,200);
  await hub('events/'+id,'events','DELETE');
  assert.ok(!(await call('/tmc-events.json')).body.items.some(x=>x.id===id));
  assert.equal((await hub(path,'events','PATCH',{description:'Cancelled',revision:4})).status,409);
 });

 await t.test('event tags are validated, visible and editable',async()=>{
  for(const tag of ['tmc_hosted','outside_event','member_hosted']){
   const made=await hub('events','events','POST',{...event,event_tag:tag});
   assert.equal(made.status,201);
   const path='events/'+made.body.item.id;
   assert.equal((await hub(path,'member')).body.item.event_tag,tag);
   assert.equal((await hub(path,'events','PATCH',{...event,revision:1})).status,200);
   assert.equal((await hub(path,'member')).body.item.event_tag,tag);
   assert.equal((await hub(path,'events','PATCH',{...event,event_tag:'invalid',revision:2})).status,400);
   assert.equal((await hub(path,'events','PATCH',{...event,event_tag:'',revision:2})).status,200);
   assert.equal((await hub(path,'member')).body.item.event_tag,null);
   await hub(path,'events','DELETE');
  }
 });

 await t.test('events can omit, add and clear an end time, including calendar publication',async()=>{
  const {ends,published,...base}=event;
  const title='Event without an end';
  const body={...base,title,capacity:null};
  const made=await hub('events','events','POST',body);
  assert.equal(made.status,201,JSON.stringify(made.body));
  const id=made.body.item.id,path='events/'+id,cal='calendar/event/'+id;
  assert.equal((await hub(path,'member')).body.item.ends_at,null);
  assert.ok((await hub('events','member')).body.items.some(item=>item.id===id));
  assert.ok((await hub('dashboard','member')).body.events.some(item=>item.id===id));
  const ics=(await hub(cal,'member')).body;
  assert.match(ics,/DTSTART:/);
  assert.doesNotMatch(ics,/DTEND:|19700101/);
  const google=await hub(cal+'?format=google','member');
  assert.equal(google.status,303);
  const dates=new URL(google.location).searchParams.get('dates').split('/');
  assert.equal(dates[0],dates[1]);
  const feed=(await call('/tmc-events.ics')).body;
  const entry=feed.split('BEGIN:VEVENT').find(value=>value.includes('SUMMARY:'+title));
  assert.ok(entry);
  assert.doesNotMatch(entry,/DTEND:/);
  assert.equal((await hub(path,'events','PATCH',{...body,ends:body.starts,revision:1})).status,400);
  assert.equal((await hub(path,'events','PATCH',{...body,ends:tomorrowEnd,revision:1})).status,200);
  assert.match((await hub(cal,'member')).body,/DTEND:/);
  assert.equal((await hub(path,'events','PATCH',{...body,ends:'',revision:2})).status,200);
  assert.equal((await hub(path,'member')).body.item.ends_at,null);
  assert.equal((await hub(path,'events','PATCH',{...body,ends:null,published:false,revision:3})).status,200);
  const withdrawal=(await call('/tmc-events.ics')).body.split('BEGIN:VEVENT').find(value=>value.includes('UID:tmc-event-'+id+'@'));
  assert.ok(withdrawal);
  assert.match(withdrawal,/STATUS:CANCELLED/);
  assert.doesNotMatch(withdrawal,/DTEND:/);
  await hub(path,'events','DELETE');
 });

 await t.test('opportunity submissions require review unless the poster is an existing manager',async t=>{
  const payload={...opportunity, title:'Community submission',audience:'all'};
  assert.equal((await hub('opportunities','member','POST',{...payload,deadline:'2000-01-01T00:00'})).status,400);
  const made=await hub('opportunities','member','POST',{...payload,review_status:'approved'});
  assert.equal(made.status,201);
  assert.equal(made.body.item.review_status,'pending');
  const id=made.body.item.id,base='opportunities/'+id;
  t.after(()=>database.query('DELETE FROM hub_activities WHERE id=$1',[id]));
  const author=await hub('opportunities','member');
  assert.ok(author.body.submissions.some(item=>item.id===id&&item.review_status==='pending'));
  assert.ok(!author.body.items.some(item=>item.id===id));
  assert.deepEqual((await hub('opportunities?past=1&archived=1','member')).body.submissions,[]);
  const reviewer=await hub('opportunities','volunteer');
  assert.ok(reviewer.body.submissions.some(item=>item.id===id&&item.creator_name==='Member A'));
  assert.ok(!reviewer.body.items.some(item=>item.id===id));
  assert.ok(!(await hub('dashboard','admin')).body.opportunities.some(item=>item.id===id));
  assert.equal((await hub(base,'peer')).status,404);
  assert.equal((await hub(base+'/response','member','POST',{response:'join'})).status,404);
  assert.equal((await hub(base+'/response','admin','POST',{response:'join'})).status,404);
  assert.equal((await hub(base+'/review','member','PATCH',{decision:'approved',revision:1})).status,403);
  assert.equal((await hub(base+'/review','events','PATCH',{decision:'approved',revision:1})).status,403);
  assert.equal((await hub(base,'member','PATCH',{...payload,revision:1})).status,403);
  assert.ok((await hub('notices','volunteer')).body.items.some(item=>item.reason==='submission_pending'));
  assert.equal((await hub(base+'/review','volunteer','PATCH',{decision:'approved',revision:0})).status,409);
  assert.equal((await hub(base,'volunteer','PATCH',{...payload,deadline:'2000-01-01T00:00',revision:1})).status,200);
  assert.equal((await hub(base+'/review','volunteer','PATCH',{decision:'approved',revision:2})).status,409);
  assert.equal((await hub(base,'volunteer','PATCH',{...payload,revision:2})).status,200);
  assert.equal((await hub(base+'/review','volunteer','PATCH',{decision:'approved',revision:2})).status,409);
  const decisions=await Promise.all([hub(base+'/review','volunteer','PATCH',{decision:'approved',revision:3}),hub(base+'/review','admin','PATCH',{decision:'approved',revision:3})]);
  assert.deepEqual(decisions.map(result=>result.status).sort(),[200,409]);
  assert.equal((await hub(base,'peer')).body.item.review_status,'approved');
  const notices=(await database.query("SELECT read_at FROM hub_notices WHERE kind='opportunity' AND target_id=$1 AND reason='submission_pending'",[id])).rows;
  assert.ok(notices.length>0&&notices.every(notice=>notice.read_at));
  assert.ok((await hub('opportunities','peer')).body.items.some(item=>item.id===id));
  assert.equal((await hub(base+'/review','volunteer','PATCH',{decision:'denied',revision:2})).status,409);
  assert.ok((await hub('notices','member')).body.items.some(item=>item.reason.startsWith('submission_approved-')));
  const rejected=await hub('opportunities','peer','POST',{...payload,title:'Volunteer submission'});
  assert.equal(rejected.status,201);
  const rejectedId=rejected.body.item.id,rejectedPath='opportunities/'+rejectedId;
  t.after(()=>database.query('DELETE FROM hub_activities WHERE id=$1',[rejectedId]));
  assert.equal((await hub(rejectedPath+'/review','admin','PATCH',{decision:'denied',revision:1})).status,200);
  assert.equal((await hub(rejectedPath,'peer')).body.item.review_status,'denied');
  assert.equal((await hub(rejectedPath,'member')).status,404);
  assert.ok(!(await hub('opportunities','admin')).body.items.some(item=>item.id===rejectedId));
  assert.ok((await hub('notices','peer')).body.items.some(item=>item.reason.startsWith('submission_denied-')));
  const privateSubmission=await hub('opportunities','member','POST',{...payload,title:'Leadership opportunity',audience:'leadership'});
  assert.equal(privateSubmission.status,201);
  const privateId=privateSubmission.body.item.id,privatePath='opportunities/'+privateId;
  t.after(()=>database.query('DELETE FROM hub_activities WHERE id=$1',[privateId]));
  assert.equal((await hub(privatePath+'/review','volunteer','PATCH',{decision:'approved',revision:1})).status,200);
  assert.deepEqual((await hub(privatePath,'member')).body,{item:{id:privateId,kind:'opportunity',review_status:'approved',restricted:true},canManage:false});
  assert.equal((await hub(privatePath,'peer')).status,404);
  assert.equal((await hub(privatePath,'events')).body.item.title,'Leadership opportunity');
  const leadership=await hub('opportunities','events','POST',payload);
  assert.equal(leadership.body.item.review_status,'pending');
  t.after(()=>database.query('DELETE FROM hub_activities WHERE id=$1',[leadership.body.item.id]));
  const {rows:seeded}=await database.query(`INSERT INTO hub_activities(kind,title,description,audience,mode,time_zone,deadline,creator_id,review_status)
   SELECT 'opportunity','Synthetic quota item','Test only','all','remote','UTC',$1,4,'denied' FROM generate_series(1,7) RETURNING id::text`,[tomorrow+'Z']);
  t.after(()=>database.query('DELETE FROM hub_activities WHERE id=ANY($1::bigint[])',[seeded.map(row=>row.id)]));
  const last=await hub('opportunities','member','POST',payload);
  assert.equal(last.status,201);
  t.after(()=>database.query('DELETE FROM hub_activities WHERE id=$1',[last.body.item.id]));
  assert.equal((await hub('opportunities','member','POST',payload)).status,429);
  const independent=await hub('opportunities','peer','POST',payload);
  assert.equal(independent.status,201);
  t.after(()=>database.query('DELETE FROM hub_activities WHERE id=$1',[independent.body.item.id]));

 });

 await t.test('volunteer approvals enforce capacity, generate one assignment and verify time',async()=>{
  const made=await hub('opportunities','volunteer','POST',opportunity);
  assert.equal(made.status,201);
  const id=made.body.item.id,base='opportunities/'+id;
  assert.equal(made.body.item.review_status,'approved');
  assert.equal((await hub(base,'events','PATCH',{...opportunity,revision:1})).status,403);
  assert.equal((await hub(base+'/response','member','POST',{response:'join'})).body.response,'pending');
  assert.equal((await hub(base+'/response','peer','POST',{response:'join'})).body.response,'pending');
  assert.equal((await hub(base+'/participants/4','volunteer','PATCH',{response:'approved'})).status,200);
  assert.equal((await hub(base+'/participants/4','volunteer','PATCH',{response:'approved'})).status,200);
  assert.equal((await hub(base+'/participants/5','volunteer','PATCH',{response:'approved'})).status,409);
  const personal=(await hub(base,'member')).body.item;
  assert.equal(personal.response,'approved');
  assert.ok(personal.task_id);
  assert.equal((await call('/api/tasks/'+personal.task_id+'/detail','peer')).status,404);
  assert.equal((await call('/api/tasks/'+personal.task_id+'/detail','member')).body.task.title,opportunity.title);
  const count=(await database.query('SELECT COUNT(*)::int AS count FROM tasks WHERE person_id=4 AND title=$1',[opportunity.title])).rows[0].count;
  assert.equal(count,1);
  assert.equal((await hub(base+'/participants/4','member','PATCH',{minutes:90})).status,403);
  assert.equal((await hub(base+'/participants/4','volunteer','PATCH',{minutes:90})).status,200);
  assert.ok((await hub('profile','member')).body.history.some(row=>row.minutes===90));
  assert.ok((await call('/api/notifications','member')).body.notifications.some(row=>row.task_id===personal.task_id&&row.kind==='assigned'));
  assert.equal((await hub(base+'/participants/4','volunteer','PATCH',{response:'withdrawn'})).status,200);
  assert.equal((await hub(base+'/response','member','POST',{response:'join'})).body.task_id,personal.task_id);
  assert.equal((await hub(base+'/participants/4','volunteer','PATCH',{response:'approved'})).status,200);
  assert.equal((await hub(base,'member')).body.item.task_id,personal.task_id);
  const repeated=(await database.query("SELECT reason FROM hub_notices WHERE person_id=4 AND kind='opportunity' AND target_id=$1",[id])).rows;
  assert.equal(repeated.filter(row=>row.reason.startsWith('approved-')).length,2);
  assert.equal((await database.query('SELECT COUNT(*)::int AS count FROM tasks WHERE person_id=4 AND title=$1',[opportunity.title])).rows[0].count,1);
  assert.equal((await hub(base,'volunteer','DELETE')).status,200);
  assert.ok((await hub(base,'member')).body.item.archived_at);
 });

 await t.test('task deep links and calendar URLs recheck ownership and current availability',async()=>{
  const assigned=await call('/api/tasks','admin','POST',{person_id:'4',title:'My private task',status:'current',due_date:date(Date.now()+86400000)});
  assert.equal(assigned.status,201);
  const id=assigned.body.id;
  const recipient=await call('/api/notifications','member');
  const record=recipient.body.notifications.find(item=>item.task_id===id);
  assert.ok(record);
  assert.equal((await call('/api/notifications/'+record.id+'/open','peer','POST')).status,404);
  const openPath='/api/notifications/'+record.id+'/open';
  assert.deepEqual((await call(openPath,'member','POST')).body,{id,status:'current',personId:'4'});
  assert.equal((await call('/api/notifications','member')).body.notifications.find(item=>item.id===record.id).read_at!==null,true);
  assert.equal((await hub('calendar/task/'+id,'peer')).status,404);
  assert.match((await hub('calendar/task/'+id,'member')).body,/DTSTART;VALUE=DATE/);
  assert.equal(new URL((await hub('calendar/task/'+id+'?format=google','member')).location).searchParams.get('text'),'TMC assignment deadline');
  assert.equal((await call('/api/tasks/'+id+'/complete','member','POST')).status,200);
  const completed=(await call(openPath,'member','POST')).body;
  assert.equal(completed.status,'completed');
  assert.equal(completed.completedTask.id,id);
  assert.equal(completed.completedTask.title,'My private task');
  assert.equal((await call('/api/tasks/'+id,'admin','DELETE')).status,200);
  assert.equal((await call('/api/tasks/'+id+'/detail','member')).status,404);
  assert.deepEqual((await call(openPath,'member','POST')).body,{id,status:null});
 });

 await t.test('recruitment links preserve parameters and fall back safely when QR encoding is unavailable',async()=>{
  const previous=process.env.TMC_MEMBERSHIP_APPLICATION_URL;
  try {
   process.env.TMC_MEMBERSHIP_APPLICATION_URL='http://invalid.example';
   const fallback=(await hub('recruitment','member')).body;
   assert.equal(new URL(fallback.link).origin,'https://www.themoralcoalition.org');
   assert.equal(new URL(fallback.link).pathname,'/apply');
   assert.equal(new URL(fallback.link).searchParams.get('ref'),fallback.code);
   process.env.TMC_MEMBERSHIP_APPLICATION_URL='https://apply.example/join?source=campaign&ref=old#form';
   const custom=(await hub('recruitment','member')).body;
   assert.equal(custom.link,'https://apply.example/join?source=campaign&ref='+custom.code+'#form');
   assert.notDeepEqual(custom.qr,fallback.qr);
   process.env.TMC_MEMBERSHIP_APPLICATION_URL='https://apply.example/'+'\u00e9'.repeat(400);
   const oversized=(await hub('recruitment','member')).body;
   assert.ok(oversized.link.length>2331);
   assert.equal(new URL(oversized.link).searchParams.get('ref'),oversized.code);
   assert.equal(oversized.qr,null);
  } finally {
   if(previous===undefined)delete process.env.TMC_MEMBERSHIP_APPLICATION_URL;
   else process.env.TMC_MEMBERSHIP_APPLICATION_URL=previous;
  }
 });

 await t.test('recruitment automatically approves eligible referrals and restricts disqualification to administrators',async()=>{
  const recruitment=(await hub('recruitment','member')).body;
  const code=recruitment.code;
  assert.match(code,shortCode);
  assert.equal(new URL(recruitment.link).searchParams.get('ref'),code);
  assert.ok(recruitment.qr?.length);
  assert.equal((await hub('recruitment',null)).status,401);
  assert.equal((await hub('recruitment','member')).body.code,code);
  assert.notEqual((await hub('recruitment','peer')).body.code,code);
  assert.equal((await hub('recruitment/claim','member','POST',{code})).status,404);
  const campaign={title:'Fall recruiting',reward:'Recruitment reward',minimum_days:7,minimum_visits:2,
   starts_on:date(Date.now()-86400000),ends_on:date(Date.now()+86400000)};
  assert.equal((await hub('recruitment/campaigns','membership','POST',campaign)).status,201);
  const item=(await hub('recruitment','peer')).body.campaigns[0];
  assert.equal(item.minimum_days,7);
  assert.equal(item.minimum_visits,2);
  const {minimum_days,minimum_visits,...oldCampaign}=campaign;
  assert.equal((await hub('recruitment/campaigns/'+item.id,'membership','PATCH',oldCampaign)).status,200);
  const unchanged=(await hub('recruitment','peer')).body.campaigns[0];
  assert.equal(unchanged.minimum_days,7);
  assert.equal(unchanged.minimum_visits,2);
  for(const invalid of [{minimum_days:-1},{minimum_visits:1.5},{minimum_days:'7'},{minimum_visits:3651}]){
   assert.equal((await hub('recruitment/campaigns','membership','POST',{...campaign,...invalid})).status,400);
  }
  const {rows:[applicant]}=await database.query(`INSERT INTO people(name,rank,roles,portal_type,other_label)
   VALUES('New Applicant','Other','{}','other','member') RETURNING id::text`);
  const id=applicant.id;
  const issued=await call('/api/people/'+id+'/activation','admin','POST',{});
  assert.equal(issued.status,201);
  const activate=referral_code=>call('/api/activate',null,'POST',{entry_type:'other',person_id:id,code:issued.body.code,password:'New applicant password',referral_code});
  assert.equal((await activate('INVALID')).status,400);
  assert.equal((await database.query('SELECT password_hash FROM people WHERE id=$1',[id])).rows[0].password_hash,null);
  const unknown=code==='ZZZZZZZZ'?'YYYYYYYY':'ZZZZZZZZ';
  assert.equal((await activate(unknown)).status,409);
  assert.equal((await database.query('SELECT password_hash FROM people WHERE id=$1',[id])).rows[0].password_hash,null);
  const grouped=code.slice(0,4).toLowerCase()+'-'+code.slice(4).toLowerCase();
  const activation=await activate(grouped);
  assert.equal(activation.status,200);
  credentials.recruit=activation.cookie;
  assert.equal((await activate(code)).status,401);
  const {rows:[approved]}=await database.query('SELECT campaign_id::text,status,reviewed_by FROM hub_referrals WHERE referred_id=$1',[id]);
  assert.equal(approved.campaign_id,item.id);
  assert.equal(approved.status,'approved');
  assert.equal(approved.reviewed_by,null);
  assert.equal((await hub('recruitment','member')).body.canDisqualify,false);
  assert.equal((await hub('recruitment','membership')).body.canDisqualify,false);
  assert.equal((await hub('recruitment','admin')).body.canDisqualify,true);
  assert.ok((await hub('profile','member')).body.history.some(row=>row.kind==='referral'&&row.title==='Approved referral'&&row.at));
  assert.equal((await hub('recruitment/claim','peer','POST',{code,campaign_id:item.id})).status,404);
  assert.equal((await hub('recruitment/referrals/'+id,'member','PATCH',{status:'approved'})).status,403);
  assert.equal((await hub('recruitment/referrals/'+id,'membership','PATCH',{status:'rejected'})).status,403);
  assert.equal((await hub('recruitment/referrals/'+id,'membership','PATCH',{status:'qualifying'})).status,400);
  const result=(await hub('recruitment','member')).body;
  assert.equal(result.referrals[0].status,'approved');
  assert.equal(Object.hasOwn(result.referrals[0],'referred_id'),false);
  assert.equal(result.referrals[0].visit_days,1);
  assert.equal(result.referrals[0].minimum_visits,2);
  assert.equal(result.referrals[0].reward_ready,false);
  assert.equal((await hub('recruitment/referrals/'+id+'/reward','membership','POST')).status,409);
  const visitCount=async()=> (await database.query('SELECT visit_days FROM hub_referrals WHERE referred_id=$1',[id])).rows[0].visit_days;
  await hub('dashboard','recruit');await hub('dashboard','recruit');
  assert.equal(await visitCount(),1);
  await database.query("UPDATE hub_referrals SET created_at=NOW()-INTERVAL '7 days' WHERE referred_id=$1",[id]);
  assert.equal((await hub('recruitment/referrals/'+id+'/reward','membership','POST')).status,409);
  await database.query("UPDATE hub_referrals SET created_at=NOW() WHERE referred_id=$1",[id]);
  await database.query("UPDATE hub_referrals SET last_visit_day=(NOW() AT TIME ZONE 'UTC')::date-1 WHERE referred_id=$1",[id]);
  assert.equal((await hub('dashboard','recruit')).status,200);
  assert.equal((await hub('dashboard','recruit')).status,200);
  assert.equal(await visitCount(),2);
  assert.equal((await hub('recruitment/referrals/'+id+'/reward','membership','POST')).status,409);
  await database.query("UPDATE hub_referrals SET created_at=NOW()-INTERVAL '7 days' WHERE referred_id=$1",[id]);
  assert.equal((await hub('recruitment','member')).body.referrals[0].reward_ready,true);
  assert.equal((await hub('recruitment/campaigns/'+item.id,'membership','PATCH',{...campaign,minimum_visits:3})).status,200);
  assert.equal((await hub('recruitment','member')).body.referrals[0].reward_ready,false);
  assert.equal((await hub('recruitment/referrals/'+id+'/reward','membership','POST')).status,409);
  assert.equal((await hub('recruitment/campaigns/'+item.id,'membership','PATCH',campaign)).status,200);
  await database.query('UPDATE people SET is_active=FALSE WHERE id=$1',[id]);
  assert.equal((await hub('recruitment/referrals/'+id+'/reward','membership','POST')).status,409);
  await database.query('UPDATE people SET is_active=TRUE WHERE id=$1',[id]);
  assert.match(JSON.stringify(result),/"code":/);
  assert.doesNotMatch(JSON.stringify(result),/New Applicant|email_address/);
  assert.equal((await hub('recruitment/referrals/'+id+'/reward','member','POST')).status,403);
  assert.equal((await hub('recruitment/referrals/'+id+'/reward','membership','POST')).status,200);
  const delivered=(await hub('recruitment','member')).body.referrals[0];
  assert.ok(delivered.rewarded_at);
  assert.equal((await hub('recruitment/referrals/'+id+'/reward','membership','POST')).status,200);
  assert.equal((await hub('recruitment','member')).body.referrals[0].rewarded_at,delivered.rewarded_at);
  assert.equal((await hub('recruitment/claim','events','POST',{code:'12345678-1234-1234-1234-123456789abc'})).status,404);
  assert.equal((await hub('recruitment/campaigns','membership','POST',{...campaign,title:'Overlapping campaign'})).status,201);
  assert.equal((await hub('recruitment/campaigns','membership','POST',{...campaign,title:'Past campaign',starts_on:date(Date.now()-86400000*10),ends_on:date(Date.now()-86400000*5)})).status,201);
  const campaigns=(await hub('recruitment','membership')).body.campaigns;
  const overlap=campaigns.find(c=>c.title==='Overlapping campaign');
  const past=campaigns.find(c=>c.title==='Past campaign');
  const {rows:[second]}=await database.query(`INSERT INTO people(name,rank,roles,portal_type,other_label)
   VALUES('Another Applicant','Other','{}','other','member') RETURNING id::text`);
  const secondCode=await call('/api/people/'+second.id+'/activation','admin','POST',{});
  assert.equal((await call('/api/activate',null,'POST',{entry_type:'other',person_id:second.id,code:secondCode.body.code,password:'Another applicant password',referral_code:code})).status,200);
  const path='recruitment/referrals/'+second.id;
  const pending=(await hub('recruitment','membership')).body.referrals.find(r=>r.referred_id===second.id);
  assert.equal(pending.campaign,null);
  assert.equal(pending.status,'approved');
  assert.match(pending.referral_date,/^\d{4}-\d{2}-\d{2}$/);
  assert.equal((await hub(path,'member','PATCH',{status:'approved',campaign_id:overlap.id})).status,403);
  assert.equal((await hub(path,'membership','PATCH',{status:'approved',campaign_id:past.id})).status,409);
  assert.equal((await hub(path,'membership','PATCH',{status:'approved',campaign_id:overlap.id})).status,200);
  assert.equal((await hub(path,'membership','PATCH',{status:'approved',campaign_id:overlap.id})).status,200);
  assert.equal((await hub(path,'membership','PATCH',{status:'approved',campaign_id:item.id})).status,409);
  assert.equal((await database.query('SELECT campaign_id::text FROM hub_referrals WHERE referred_id=$1',[second.id])).rows[0].campaign_id,overlap.id);
  assert.equal((await hub(path,'membership','PATCH',{status:'rejected'})).status,403);
  assert.equal((await hub(path,'admin','PATCH',{status:'rejected'})).status,200);
  assert.equal((await hub(path,'admin','PATCH',{status:'rejected'})).status,200);
  assert.equal((await hub(path,'admin','PATCH',{status:'approved',campaign_id:overlap.id})).status,409);
  assert.equal((await hub(path+'/reward','membership','POST')).status,409);
  const rejected=(await hub('recruitment','admin')).body.referrals.find(r=>r.referred_id===second.id);
  assert.equal(rejected.status,'rejected');
  assert.equal((await hub('profile','member')).body.history.filter(row=>row.kind==='referral').length,1);
  const {rows:[third]}=await database.query(`INSERT INTO people(name,rank,roles,portal_type,other_label,email_address)
   VALUES('Third Applicant','Other','{}','other','member','same@example.org') RETURNING id::text`);
  await database.query("UPDATE people SET email_address='Same@example.org' WHERE id=4");
  await database.query("INSERT INTO hub_member_codes(person_id,membership_id,referral_code) VALUES($1,'ZZZZZZZY','ZZZZZZZX')",[third.id]);
  const thirdCode=await call('/api/people/'+third.id+'/activation','admin','POST',{});
  const thirdActivate=referral_code=>call('/api/activate',null,'POST',{entry_type:'other',person_id:third.id,code:thirdCode.body.code,password:'Third applicant password',referral_code});
  assert.equal((await thirdActivate('ZZZZZZZX')).status,409);
  assert.equal((await thirdActivate(code)).status,409);
  assert.equal((await database.query('SELECT password_hash FROM people WHERE id=$1',[third.id])).rows[0].password_hash,null);
  await database.query("UPDATE people SET email_address=NULL WHERE id=4");
  await database.query('UPDATE hub_recruitment_campaigns SET archived=TRUE');
  assert.equal((await thirdActivate(code)).status,200);
  const thirdReferral=(await database.query('SELECT campaign_id,status FROM hub_referrals WHERE referred_id=$1',[third.id])).rows[0];
  assert.equal(thirdReferral.campaign_id,null);
  assert.equal(thirdReferral.status,'approved');
  assert.equal((await hub('recruitment/referrals/'+third.id+'/reward','membership','POST')).status,409);
  assert.equal((await hub('recruitment/referrals/'+third.id,'admin','PATCH',{status:'rejected'})).status,200);
  assert.equal((await hub('recruitment/referrals/'+id,'admin','PATCH',{status:'rejected'})).status,200);
  const paid=(await hub('recruitment','admin')).body.referrals.find(r=>r.referred_id===id);
  assert.equal(paid.status,'rejected');
  assert.equal(paid.rewarded_at,delivered.rewarded_at);
 });

 await t.test('polls keep anonymous votes private and moderate private feedback',async()=>{
  const poll={question:'Which meeting day?',options:['Monday','Friday'],anonymous:true,audience:'all'};
  assert.equal((await hub('polls','member','POST',poll)).status,403);
  const made=await hub('polls','engagement','POST',poll);
  assert.equal(made.status,201);
  const id=made.body.item.id;
  assert.equal((await hub('polls/'+id+'/vote','member','POST',{option:12})).status,400);
  assert.equal((await hub('polls/'+id+'/vote','member','POST',{option:1})).status,200);
  assert.equal((await hub('polls/'+id+'/vote','member','POST',{option:0})).status,409);
  assert.deepEqual((await hub('polls/'+id+'/responses','engagement')).body.items,[]);
  const visiblePoll=(await hub('engagement','peer')).body.polls[0];
  assert.equal(visiblePoll.id,id);
  assert.equal(typeof visiblePoll.id,'string');
  assert.deepEqual(Object.keys(visiblePoll).sort(),['anonymous','audience','closed','closes_at','id','option_index','options','question','results']);
  assert.equal(visiblePoll.option_index,null);
  assert.equal(visiblePoll.results,null);
  assert.equal((await hub('polls/'+id+'/close','engagement','POST')).status,200);
  assert.equal((await hub('polls/'+id+'/vote','peer','POST',{option:0})).status,409);
  assert.deepEqual((await hub('engagement','peer')).body.polls[0].results,{'1':1});
  const suggestion={kind:'event',title:'Community service',body:'A private event proposal.'};
  assert.equal((await hub('suggestions','member','POST',suggestion)).status,201);
  assert.deepEqual((await hub('engagement','peer')).body.suggestions,[]);
  const reported=(await hub('engagement','engagement')).body.suggestions[0];
  assert.equal(reported.name,'Member A');
  assert.equal((await hub('suggestions/'+reported.id,'engagement','PATCH',{status:'planned'})).status,200);
  assert.equal((await hub('engagement','member')).body.suggestions[0].status,'planned');
  for(const kind of ['suggestion','feedback'])assert.equal((await hub('suggestions','member','POST',{...suggestion,kind})).status,201);
  const blocked=await hub('suggestions','member','POST',suggestion);
  assert.equal(blocked.status,429);assert.match(blocked.body.error,/three messages every 24 hours/);
  assert.equal((await hub('suggestions','peer','POST',suggestion)).status,201);
  await database.query("UPDATE hub_suggestions SET created_at=NOW()-INTERVAL '25 hours' WHERE id=$1",[reported.id]);
  assert.equal((await hub('suggestions','member','POST',suggestion)).status,201);
  assert.equal((await hub('suggestions','member','POST',suggestion)).status,429);
 });

 await t.test('resource shortcuts are personal and recheck scope and Drive location',async()=>{
  const file='shared-file-123';
  assert.equal((await hub('resources/'+file+'?scope=member','member','PATCH',{favorite:'yes',viewed:true})).status,400);
  assert.equal((await hub('resources/'+file+'?scope=member','member','PATCH',{favorite:true,viewed:'yes'})).status,400);
  assert.equal((await hub('resources/'+file+'?scope=member','member','PATCH',{favorite:true,viewed:true})).status,200);
  resourceLookups.length=0;
  const saved=await hub('resources','member');
  assert.deepEqual(resourceLookups,[file],'a favorite that is also recent is checked once per request');
  assert.equal(saved.body.favorites[0].id,file);
  assert.equal(saved.body.recent[0].id,file);
  assert.deepEqual((await hub('resources','peer')).body,{favorites:[],recent:[]});
  assert.equal((await hub('resources/secret-file-123/location?scope=admin','member')).status,403);
  assert.equal((await hub('resources/secret-file-123/location','member')).status,404);
  assert.equal((await hub('resources/'+file+'/location','member')).body.path[1].name,'Guides');
  assert.equal((await hub('resources?offset=400','member')).status,400);
  files.delete(file);
  assert.deepEqual((await hub('resources','member')).body,{favorites:[],recent:[]});
  assert.equal((await hub('resources/'+file,'member','PATCH',{favorite:false})).status,200);
  await database.query(`INSERT INTO hub_resource_shortcuts(person_id,scope,file_id,viewed_at,favorited_at)
   SELECT 4,'member','test-resource-'||i,NOW()-i*INTERVAL '1 minute',CASE WHEN i=31 THEN NOW() END
   FROM generate_series(1,31) i`);
  assert.equal((await hub('resources/test-resource-31','member','PATCH',{favorite:false})).status,200);
  const {rows:[recent]}=await database.query("SELECT count(*)::int AS count FROM hub_resource_shortcuts WHERE person_id=4 AND scope='member' AND favorited_at IS NULL");
  assert.equal(recent.count,30);
 });

 await t.test('onboarding honors member preferences and cards revoke on deactivation',async()=>{
  assert.equal((await hub('onboarding/resources',null,'PATCH',{complete:true})).status,401);
  assert.equal((await hub('onboarding/unknown','member','PATCH',{complete:true})).status,400);
  assert.equal((await hub('onboarding/resources','member','PATCH',{complete:'true'})).status,400);
  assert.deepEqual((await hub('onboarding/notifications','events','PATCH',{complete:false})).body.steps,[]);
  assert.equal((await hub('profile','events','PATCH',{interests:'Planning'})).status,200);
  assert.equal((await hub('profile','events','PATCH',{skills:'Organizing'})).status,200);
  const eventProfile=(await hub('profile','events')).body.profile;
  assert.equal(eventProfile.interests,'Planning');
  assert.equal(eventProfile.skills,'Organizing');
  assert.deepEqual((await hub('onboarding/resources','member','PATCH',{complete:true})).body.steps,['resources']);
  const {body:rules}=await call('/api/rules','member');
  assert.equal((await call('/api/rules/acknowledge','member','POST',{version:rules.version})).status,200);
  assert.deepEqual((await hub('profile','member')).body.profile.onboarding_steps,['resources','rules']);
  assert.equal((await hub('admin/members/4/overview','member')).status,403);
  assert.equal((await hub('admin/members/4/overview','membership')).status,403);
  assert.ok(Array.isArray((await hub('admin/members/4/overview','admin')).body.history));
  assert.deepEqual((await hub('onboarding/resources','member','PATCH',{complete:false})).body.steps,['rules']);
  assert.equal((await hub('dashboard','member')).body.onboardingCompleted,1);
  assert.equal((await hub('profile','member','PATCH',{interests:'Outreach',skills:'Writing',participation:'remote',
   onboarding_steps:['resources','rules'],onboarding_dismissed:true,recognition_enabled:true})).status,200);
  assert.equal((await hub('dashboard','member')).body.onboarding,false);
  assert.equal((await hub('profile','peer')).body.profile.interests,'');
  assert.equal((await hub('profile','member')).body.profile.interests,'Outreach');
  assert.equal((await hub('members/4','membership','PATCH',{recognition_note:'Verified contribution'})).status,200);
  assert.equal((await hub('profile','member','PATCH',{skills:'Editing'})).status,200);
  const preserved=(await hub('profile','member')).body.profile;
  assert.equal(preserved.interests,'Outreach');
  assert.equal(preserved.skills,'Editing');
  assert.equal(preserved.recognition_note,'Verified contribution');
  assert.deepEqual(preserved.onboarding_steps,['resources','rules']);
  assert.equal((await hub('members/4','member','PATCH',{member_since:'2023-10-02'})).status,403);
  assert.equal((await hub('members/4','membership','PATCH',{member_since:'2023-10-02'})).status,200);
  const {body:card}=await hub('card','member');
  assert.equal(card.name,'Member A');
  assert.equal(card.member_since,'2023-10-02');
  assert.match(card.membership_id,shortCode);
  assert.equal((await hub('profile','member')).body.person.membership_id,card.membership_id);
  assert.equal((await hub('card','peer')).status,403);
   assert.equal((await hub('profile','peer')).body.person.membership_id,null);
   assert.notEqual((await hub('card','admin')).body.membership_id,card.membership_id);
  assert.equal((await hub('card','member')).body.membership_id,card.membership_id);
  assert.equal((await call(card.verification)).status,200);
  assert.doesNotMatch((await call(card.verification)).body,/Member A|2023-10-02/);
  assert.equal((await call(card.verification+'bad')).status,404);
  const unsupportedCard=cardToken(process.env.SESSION_KEY,{credential_version:1},{membership_id:'12345678-1234-1234-1234-123456789abc'});
  assert.equal((await call('/verify-membership?card='+unsupportedCard)).status,404);
   await database.query("UPDATE people SET other_label='volunteer' WHERE id=4");
   assert.equal((await hub('card','member')).status,403);
   assert.equal((await call(card.verification)).status,404);
   await database.query("UPDATE people SET other_label='member' WHERE id=4");
  assert.equal((await call('/api/people/4/active','admin','PATCH',{active:false})).status,200);
  assert.equal((await call(card.verification)).status,404);
  assert.equal((await hub('card','member')).status,401);
 });

 await t.test('manual inactivity reminders bypass automatic eligibility and cooldowns but require admin access',async t2=>{
  const env={RESEND_API_KEY:process.env.RESEND_API_KEY,EMAIL_FROM:process.env.EMAIL_FROM,PUBLIC_BASE_URL:process.env.PUBLIC_BASE_URL};
  const originalFetch=global.fetch;
  t2.after(()=>{
   global.fetch=originalFetch;
   for(const [k,v] of Object.entries(env)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  });
  await database.query(`UPDATE people SET is_active=TRUE,other_label='member',email_address='eligible@example.invalid',
   email_inactivity_enabled=TRUE,portal_last_visit_at=NOW()-INTERVAL '8 days',inactivity_reminder_for=NOW()-INTERVAL '30 days',
   inactivity_sent_at=NOW()-INTERVAL '23 days',
   inactivity_attempted_at=NULL,inactivity_manual_attempted_at=NULL,email_pending=NULL,email_verify_expires=NULL WHERE id=4`);
  const before=await hub('roster','admin');
  const memberRow=before.body.items.find(row=>row.id==='4');
  assert.equal(memberRow.emailOptions.find(o=>o.kind==='reminder').sent,false,
   'a prior absence reminder must not mark a new absence as sent');
  const targeted=await hub('roster?person=4','admin');
  assert.equal(targeted.body.items.length+targeted.body.otherAccounts.length,1);
  assert.equal(targeted.body.items[0].id,'4');
  assert.deepEqual(targeted.body.items[0].emailOptions,memberRow.emailOptions);
  assert.equal((await hub('roster?person=invalid','admin')).status,400);
  assert.equal((await hub('roster?person=4','membership')).status,400);
  const membershipView=await hub('roster','membership');
  const nonAdminRow=membershipView.body.items.find(row=>row.id==='4');
  assert.equal(Object.hasOwn(nonAdminRow,'emailOptions'),false);
  assert.equal(Object.hasOwn(nonAdminRow,'email'),false);
  delete process.env.RESEND_API_KEY;
  assert.equal((await call('/api/people/4/reminder','admin','POST')).status,503);
  process.env.RESEND_API_KEY='synthetic-resend-key';
  process.env.EMAIL_FROM='TMC <notifications@example.invalid>';
  process.env.PUBLIC_BASE_URL='https://portal.example';
  assert.equal((await call('/api/people/4/reminder',null,'POST')).status,401);
  assert.equal((await call('/api/people/4/reminder','membership','POST')).status,403);
  for(const bad of ['abc','0','99999999999999999999'])
   assert.equal((await call('/api/people/'+bad+'/reminder','admin','POST')).status,400);
  await database.query("UPDATE people SET email_pending='next@example.invalid',email_verify_expires=NOW()+INTERVAL '1 hour' WHERE id=4");
  assert.equal((await hub('roster','admin')).body.items.find(row=>row.id==='4').emailOptions.find(o=>o.kind==='reminder').disabled,false);
  await database.query("UPDATE people SET email_verify_expires=NOW()-INTERVAL '1 second' WHERE id=4");
  let failMode='network';
  const sentEmails=[];
  global.fetch=async(url,options)=>{
   if(url!=='https://api.resend.com/emails')return originalFetch(url,options);
   if(failMode==='network')throw Object.assign(Error('network failure'),{name:'TypeError'});
   if(failMode==='503')return new Response(null,{status:503});
   sentEmails.push(JSON.parse(options.body));
   return {ok:true};
  };
  const netFail=await call('/api/people/4/reminder','admin','POST');
  assert.equal(netFail.status,503);
  assert.match(netFail.body.error,/Unable to send a reminder email/);
  const {rows:activityAfterFail}=await database.query("SELECT 1 FROM activity_log WHERE action='manual_inactivity_reminder'");
  assert.equal(activityAfterFail.length,0,'failed delivery must not record a sent reminder in activity_log');
  assert.equal((await hub('roster','admin')).body.items.find(row=>row.id==='4').emailOptions.find(o=>o.kind==='reminder').disabled,false);
  await database.query("UPDATE people SET email_inactivity_enabled=FALSE,portal_last_visit_at=NOW(),email_verify_expires=NOW()+INTERVAL '1 hour' WHERE id=4");
  failMode='ok';
  const okRes=await call('/api/people/4/reminder','admin','POST');
  assert.equal(okRes.status,200);
  assert.equal(sentEmails.length,1);
  assert.deepEqual(sentEmails[0].to,['eligible@example.invalid']);
  assert.equal((await database.query("SELECT COUNT(*)::int AS c FROM activity_log WHERE action='manual_inactivity_reminder'")).rows[0].c,1);
  const afterSend=await hub('roster','admin');
  const reminder=afterSend.body.items.find(row=>row.id==='4').emailOptions.find(o=>o.kind==='reminder');
  assert.equal(reminder.sent,true);assert.equal(reminder.disabled,false);
  assert.equal((await call('/api/people/4/reminder','admin','POST')).status,200);
  assert.equal(sentEmails.length,2);
  const sendMembership=(kind,account='admin')=>call('/api/people/4/membership-email',account,'POST',{kind});
  assert.equal((await sendMembership('onboarding','membership')).status,403);
  assert.equal((await sendMembership('onboarding')).status,200);
  assert.equal((await sendMembership('onboarding')).status,200);
  assert.equal(sentEmails.length,4);
  assert.equal((await hub('roster?person=4','admin')).body.items[0].emailOptions.find(o=>o.kind==='onboarding').sent,true);
  await database.query("UPDATE people SET is_active=FALSE WHERE id=4");
  assert.equal((await sendMembership('onboarding')).status,200);
  assert.equal((await sendMembership('activate')).status,409);
  await database.query("UPDATE people SET is_active=TRUE,password_hash=NULL WHERE id=4");
  assert.equal((await sendMembership('activate')).status,200);
  assert.equal((await sendMembership('activate')).status,429);
  assert.equal(sentEmails.length,6);
  assert.deepEqual(sentEmails[5].to,['eligible@example.invalid']);
 });

 await t.test('manual membership email preserves existing codes, deduplicates failures, avoids blocking locks, and coordinates with automatic delivery',async t2=>{
  const env={RESEND_API_KEY:process.env.RESEND_API_KEY,EMAIL_FROM:process.env.EMAIL_FROM,PUBLIC_BASE_URL:process.env.PUBLIC_BASE_URL};
  const originalFetch=global.fetch;
  t2.after(()=>{
   global.fetch=originalFetch;
   for(const [k,v] of Object.entries(env)){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  });
  process.env.RESEND_API_KEY='synthetic-resend-key';
  process.env.EMAIL_FROM='TMC <notifications@example.invalid>';
  process.env.PUBLIC_BASE_URL='https://portal.example';
  const {processMembershipDelivery}=require('../src/portal/membership-delivery');
  const poolAdapter={query:(sql,params)=>pg.Pool.prototype.query.call({query:database.query.bind(database)},sql,params)};
  const makeAccount=async(name,email)=>{
   const {rows:[p]}=await database.query("INSERT INTO people(name,rank,roles,portal_type,other_label,email_address,is_active) VALUES($1,'Other','{}','other','member',$2,TRUE) RETURNING id::text",[name,email]);
   return p.id;
  };
  const idA=await makeAccount('Fail Preserve 422','fail422@example.invalid');
  const idB=await makeAccount('Fail Timeout Ambiguous','timeout@example.invalid');
  const idC=await makeAccount('Concurrent Lockfree','lockfree@example.invalid');
  const issuedA=await call('/api/people/'+idA+'/activation','admin','POST',{});
  assert.equal(issuedA.status,201);
  let fetchHandler=async()=>new Response(null,{status:422});
  global.fetch=async(url,options)=>url==='https://api.resend.com/emails'?fetchHandler(url,options):originalFetch(url,options);
  assert.equal((await call('/api/people/'+idA+'/membership-email','admin','POST',{kind:'activate'})).status,503);
  const rosterA=(await hub('roster?person='+idA,'admin')).body.items[0].emailOptions.find(o=>o.kind==='activate');
  assert.equal(rosterA.deliveryFailed,true);
  assert.equal(rosterA.disabled,false,'failed activation must not trigger 5-minute cooldown');
  assert.equal((await call('/api/activate',null,'POST',{entry_type:'other',person_id:idA,code:issuedA.body.code,password:'Existing code works'})).status,200);

  const issuedB=await call('/api/people/'+idB+'/activation','admin','POST',{});
  const captured=[];
  fetchHandler=async(url,options)=>{
   const body=JSON.parse(options.body);
   captured.push({key:options.headers['Idempotency-Key'],code:body.text.match(/\b([0-9]{6})\b/)[1],body});
   if(captured.length===1)throw Object.assign(Error('network timeout'),{name:'AbortError'});
   return {ok:true};
  };
  assert.equal((await call('/api/people/'+idB+'/membership-email','admin','POST',{kind:'activate'})).status,503);
  assert.equal((await call('/api/people/'+idB+'/membership-email','admin','POST',{kind:'activate'})).status,200);
  assert.equal(captured[1].key,captured[0].key,'retry after ambiguous failure reuses idempotency key');
  assert.equal(captured[1].code,captured[0].code,'retry after ambiguous failure preserves the same activation code');
  assert.equal((await call('/api/people/'+idB+'/membership-email','admin','POST',{kind:'activate'})).status,429);
  assert.equal((await call('/api/activate',null,'POST',{entry_type:'other',person_id:idB,code:issuedB.body.code,password:'Stale password 1'})).status,401);
  assert.equal((await call('/api/activate',null,'POST',{entry_type:'other',person_id:idB,code:captured[0].code,password:'Recovered code works'})).status,200);

  const issuedC=await call('/api/people/'+idC+'/activation','admin','POST',{});
  let releaseFlight,inFlightStarted;
  const flightReady=new Promise(r=>{inFlightStarted=r;});
  fetchHandler=()=>new Promise(resolve=>{releaseFlight=()=>{resolve({ok:true});};inFlightStarted();});
  const pendingSend=call('/api/people/'+idC+'/membership-email','admin','POST',{kind:'activate'});
  await flightReady;
  assert.equal((await call('/api/people/'+idC+'/membership-email','admin','POST',{kind:'activate'})).status,409,'concurrent send rejected without waiting on external request');
  assert.equal((await call('/api/activate',null,'POST',{entry_type:'other',person_id:idC,code:issuedC.body.code,password:'Activated while email in flight'})).status,200);
  releaseFlight();
  assert.equal((await pendingSend).status,200);
  const {rows:[cRow]}=await database.query('SELECT activation_hash,password_hash FROM people WHERE id=$1',[idC]);
  assert.ok(cRow.password_hash);
  assert.equal(cRow.activation_hash,null,'late delivery must not overwrite already-activated account');

  const idE=await makeAccount('Ambiguous Staged Code','staged@example.invalid');
  await call('/api/people/'+idE+'/activation','admin','POST',{});
  let stagedCode;
  fetchHandler=async(url,options)=>{
   stagedCode=JSON.parse(options.body).text.match(/\b([0-9]{6})\b/)[1];
   throw Object.assign(Error('network timeout'),{name:'AbortError'});
  };
  assert.equal((await call('/api/people/'+idE+'/membership-email','admin','POST',{kind:'activate'})).status,503);
  assert.equal((await call('/api/activate',null,'POST',{entry_type:'other',person_id:idE,code:stagedCode,password:'Timed-out email code works'})).status,200);

  const idD=await makeAccount('Approved App Onboarding','app-onboard@example.invalid');
  const appId=crypto.randomUUID(),genId=crypto.randomUUID();
  await database.query("INSERT INTO membership_applications(id,email,details,status,person_id,verify_expires_at,verified_at,decided_at) VALUES($1,'app-onboard@example.invalid','{\"first\":\"App\",\"last\":\"Member\"}','approved',$2,NOW(),NOW(),NOW())",[appId,idD]);
  await database.query("INSERT INTO membership_delivery(application_id,kind,generation,run_at) VALUES($1,'onboarding',$2,NOW()+INTERVAL '3 days')",[appId,genId]);
  const onboardSent=[];
  let failOnboard=true,releaseOnboard,onboardStarted;
  const onboardReady=new Promise(r=>{onboardStarted=r;});
  fetchHandler=(url,options)=>{
   onboardSent.push(options.headers['Idempotency-Key']);
   if(onboardSent.length===1){
    return new Promise(resolve=>{releaseOnboard=()=>resolve(new Response(null,{status:502}));onboardStarted();});
   }
   return Promise.resolve(failOnboard?new Response(null,{status:502}):{ok:true});
  };
  const firstOnboard=call('/api/people/'+idD+'/membership-email','admin','POST',{kind:'onboarding'});
  await onboardReady;
  const workerMails=[];
  await processMembershipDelivery(poolAdapter,{key:process.env.SESSION_KEY,deliver:async mail=>workerMails.push(mail)});
  assert.equal(workerMails.length,0,'automatic delivery skips pending row claimed by manual send');
  releaseOnboard();
  assert.equal((await firstOnboard).status,503);
  assert.equal(onboardSent[0],'tmc-membership-'+genId);
  await database.query("UPDATE membership_delivery SET claimed_until=NOW()+INTERVAL '60 seconds' WHERE application_id=$1 AND kind='onboarding'",[appId]);
  assert.equal((await call('/api/people/'+idD+'/membership-email','admin','POST',{kind:'onboarding'})).status,409);
  await database.query("UPDATE membership_delivery SET claimed_until=NULL WHERE application_id=$1 AND kind='onboarding'",[appId]);
  failOnboard=false;
  assert.equal((await call('/api/people/'+idD+'/membership-email','admin','POST',{kind:'onboarding'})).status,200);
  assert.equal(onboardSent[1],'tmc-membership-'+genId,'retry after ambiguous pending failure reuses pending generation');
  assert.equal((await call('/api/people/'+idD+'/membership-email','admin','POST',{kind:'onboarding'})).status,200,'intentional repeat manual onboarding remains allowed');
  assert.notEqual(onboardSent[2],onboardSent[1],'intentional repeat manual onboarding uses a new idempotency key');
  await database.query("UPDATE membership_delivery SET run_at=NOW() WHERE application_id=$1 AND kind='onboarding'",[appId]);
  await processMembershipDelivery(poolAdapter,{key:process.env.SESSION_KEY,deliver:async mail=>workerMails.push(mail)});
  assert.equal(workerMails.length,0,'completed manual send prevents duplicate automatic onboarding delivery');

  const idF=await makeAccount('Auto Recovery Clears Manual Failure','auto-recover@example.invalid');
  const appF=crypto.randomUUID(),genF=crypto.randomUUID();
  await database.query("INSERT INTO membership_applications(id,email,details,status,person_id,verify_expires_at,verified_at,decided_at) VALUES($1,'auto-recover@example.invalid','{\"first\":\"Auto\",\"last\":\"Recover\"}','approved',$2,NOW(),NOW(),NOW())",[appF,idF]);
  await database.query("INSERT INTO membership_delivery(application_id,kind,generation,run_at) VALUES($1,'onboarding',$2,NOW()+INTERVAL '3 days')",[appF,genF]);
  failOnboard=true;
  assert.equal((await call('/api/people/'+idF+'/membership-email','admin','POST',{kind:'onboarding'})).status,503);
  assert.equal((await hub('roster?person='+idF,'admin')).body.items[0].emailOptions.find(o=>o.kind==='onboarding').deliveryFailed,true);
  await database.query("UPDATE membership_delivery SET run_at=NOW() WHERE application_id=$1 AND kind='onboarding'",[appF]);
  await processMembershipDelivery(poolAdapter,{key:process.env.SESSION_KEY,deliver:async mail=>workerMails.push(mail)});
  assert.equal(workerMails.length,1);
  assert.equal(workerMails[0].idempotencyKey,'tmc-membership-'+genF);
  const fOption=(await hub('roster?person='+idF,'admin')).body.items[0].emailOptions.find(o=>o.kind==='onboarding');
  assert.equal(fOption.sent,true);
  assert.equal(fOption.deliveryFailed,false,'automatic completion clears prior manual failure indicator for that generation');
 });
});

test('initializeDatabase idempotently adds manual reminder columns to legacy people tables',async t=>{
 const legacy=await PGlite.create();
 const previous=database;
 database=legacy;
 t.after(async()=>{database=previous;await legacy.close();});
 await legacy.exec(`CREATE TABLE people(
  id BIGSERIAL PRIMARY KEY,name VARCHAR(100) NOT NULL,rank VARCHAR(100) NOT NULL,roles TEXT[] NOT NULL DEFAULT '{}',
  password_hash TEXT,credential_version INTEGER NOT NULL DEFAULT 1,is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  portal_type VARCHAR(12) NOT NULL DEFAULT 'leadership',other_label VARCHAR(9),participation_mode VARCHAR(9),member_since DATE,
  email_inactivity_enabled BOOLEAN NOT NULL DEFAULT FALSE,email_pending_inactivity BOOLEAN NOT NULL DEFAULT FALSE,
  portal_last_visit_at TIMESTAMPTZ,portal_activity_at TIMESTAMPTZ,portal_visit_count INTEGER NOT NULL DEFAULT 0,
  inactivity_reminder_for TIMESTAMPTZ,inactivity_first_attempt_at TIMESTAMPTZ,inactivity_attempted_at TIMESTAMPTZ,
  inactivity_attempts INTEGER NOT NULL DEFAULT 0,inactivity_sent_at TIMESTAMPTZ,email_address VARCHAR(254),
  email_enabled BOOLEAN NOT NULL DEFAULT FALSE,email_enabled_at TIMESTAMPTZ,email_announcements_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  email_announcements_enabled_at TIMESTAMPTZ,email_pending_tasks BOOLEAN NOT NULL DEFAULT TRUE,email_pending_announcements BOOLEAN NOT NULL DEFAULT FALSE,
  email_pending VARCHAR(254),email_verify_hash VARCHAR(64),email_verify_expires TIMESTAMPTZ,email_verification_sent_at TIMESTAMPTZ,
  email_prompt_dismissed_at TIMESTAMPTZ,is_active BOOLEAN NOT NULL DEFAULT TRUE,ui_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  activation_hash VARCHAR(64),activation_expires_at TIMESTAMPTZ,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 )`);
 await initializeDatabase();
 await initializeDatabase();
 const {rows}=await legacy.query("SELECT column_name FROM information_schema.columns WHERE table_name='people' AND column_name IN ('inactivity_manual_attempted_at','inactivity_manual_sent_at') ORDER BY column_name");
 assert.deepEqual(rows.map(r=>r.column_name),['inactivity_manual_attempted_at']);
 const {rows:idx}=await legacy.query("SELECT 1 FROM pg_indexes WHERE indexname='activity_log_manual_membership'");
 assert.equal(idx.length,0);
});
