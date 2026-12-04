'use strict';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='task-progress-test-session-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const {test}=require('node:test');
const assert=require('node:assert/strict');
let database,expireBeforeUpdate=null,revokeAfterValidation=false;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){await database.exec(sql);return {rows:[],rowCount:0};}
 if(expireBeforeUpdate&&String(sql).startsWith('WITH before_update AS MATERIALIZED')){const id=expireBeforeUpdate;expireBeforeUpdate=null;await database.query("UPDATE tasks SET repeat_at=NOW()-INTERVAL '1 second' WHERE id=$1",[id]);}
 const result=await database.query(sql,params);
 if(revokeAfterValidation&&String(sql).startsWith('SELECT s.id,p.id::text')){revokeAfterValidation=false;await database.query('UPDATE people SET is_admin=FALSE,credential_version=credential_version+1 WHERE id=1');}
 return {...result,rowCount:result.affectedRows||result.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app,encodePassword}=require('../server');
const {queueDeadlineReminders}=require('../src/portal/task-notifications');
const {advanceTaskCycles}=require('../src/portal/task-cycles');

test('recurring tasks and owner progress work in PostgreSQL',async t=>{
 database=await PGlite.create();const server=app.listen(0);const base='http://127.0.0.1:'+server.address().port;
 async function request(url,method='GET',body,cookie){const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(id,password){const r=await request('/api/member','POST',{entry_type:'leadership',person_id:id,password});assert.equal(r.status,200);return r.cookie;}
 async function row(id){return (await database.query('SELECT * FROM tasks WHERE id=$1',[id])).rows[0];}
 let admin,member,id;
 try{
  assert.equal((await request('/api/people-options?entry_type=leadership')).status,200);
  await database.query("INSERT INTO people(name,rank,roles,password_hash,is_admin) VALUES('Task Admin','President',ARRAY['President'],$1,TRUE),('Task Member','Secretary',ARRAY['Secretary'],$2,FALSE)",[await encodePassword('TASK_ADMIN_PASSWORD'),await encodePassword('TASK_MEMBER_PASSWORD')]);
  admin=await login('1','TASK_ADMIN_PASSWORD');member=await login('2','TASK_MEMBER_PASSWORD');
  await t.test('administrators assign a seven-day task with a goal of 35',async()=>{
   assert.deepEqual((await request('/api/notifications','GET',undefined,member)).body,{notifications:[],next_cursor:null,unread_count:0});
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Post Reddit comments',status:'current',goal_count:35,repeat_days:7},admin);assert.equal(created.status,201);id=created.body.id;
   const task=await row(id);assert.equal(task.goal_count,35);assert.equal(task.progress_count,0);assert.equal(task.repeat_days,7);assert.ok(task.repeat_at>new Date());assert.equal(new Date(task.repeat_at)-new Date(task.cycle_started_at),7*86400000);
   const forbidden=await request('/api/tasks','POST',{person_id:'2',title:'Forbidden',status:'current',goal_count:35,repeat_days:7},member);assert.equal(forbidden.status,403);
  });
  await t.test('only the assigned person can update the count',async()=>{
   const current=await row(id);
   assert.equal((await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:18,progress_version:current.progress_version},admin)).status,403);
   const saved=await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:18,progress_version:current.progress_version},member);assert.equal(saved.status,200);assert.equal(saved.body.progress_count,18);assert.equal(saved.body.goal_count,35);assert.equal(saved.body.status,'current');
   assert.equal((await request(`/api/tasks/${id}/complete`,'POST',undefined,member)).status,403);
   assert.equal((await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:19,progress_version:current.progress_version},member)).status,409);
   assert.equal((await row(id)).progress_count,18);
  });
  await t.test('goals and counts reject invalid values',async()=>{
   for(const values of [{repeat_days:0},{repeat_days:1.5},{repeat_days:3651},{goal_count:0},{goal_count:'35'},{goal_count:1000001}]){
    const result=await request('/api/tasks','POST',{person_id:'2',title:'Invalid settings',status:'current',...values},admin);assert.equal(result.status,400,JSON.stringify(values));
   }
   for(const count of [-1,1.5,'18',1000001])assert.equal((await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:count,progress_version:(await row(id)).progress_version},member)).status,400);
  });
  await t.test('finishing early keeps the original reset date and allows corrections',async()=>{
   const before=await row(id);
   const finished=await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:35,progress_version:before.progress_version},member);assert.equal(finished.status,200);assert.equal(finished.body.status,'current');
   assert.equal(new Date((await row(id)).repeat_at).getTime(),new Date(before.repeat_at).getTime());
   assert.equal((await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:18,progress_version:finished.body.progress_version},member)).status,200);
  });
  await t.test('the scheduled reset archives the total exactly once and rejects old counts',async()=>{
   const oldVersion=(await row(id)).progress_version;
   await database.query("UPDATE tasks SET cycle_started_at=NOW()-INTERVAL '7 days 1 second',repeat_at=NOW()-INTERVAL '1 second' WHERE id=$1",[id]);
   await advanceTaskCycles(database);
   const background=await row(id);assert.equal(background.progress_count,0);assert.equal(background.progress_version,oldVersion+1);
   assert.ok(new Date(background.repeat_at)>new Date(),'maintenance advances the cycle without a page request');
   const reset=await request('/api/overview?active=1','GET',undefined,member);assert.equal(reset.status,200);const task=reset.body.tasks.find(task=>task.id===id);assert.equal(task.progress_count,0);assert.equal(task.progress_version,oldVersion+1);assert.ok(new Date(task.repeat_at)>new Date());assert.equal(task.has_history,true);
   assert.equal((await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:20,progress_version:oldVersion},member)).status,409);
   await Promise.all(Array.from({length:3},()=>request('/api/overview?active=1','GET',undefined,member)));
   const history=await request(`/api/tasks/${id}/history`,'GET',undefined,member);assert.equal(history.status,200);assert.equal(history.body.cycles.length,1);assert.equal(history.body.cycles[0].progress_count,18);assert.equal(history.body.cycles[0].goal_count,35);assert.equal((await row(id)).progress_version,oldVersion+1);
   assert.equal((await request(`/api/tasks/${id}/history`)).status,401);
  });
  await t.test('long idle periods archive each elapsed cycle with the recorded goal',async()=>{
   await database.query("UPDATE tasks SET progress_count=12,cycle_started_at=NOW()-INTERVAL '29 days',repeat_at=NOW()-INTERVAL '22 days' WHERE id=$1",[id]);
   await request('/api/overview?active=1','GET',undefined,member);const task=await row(id);assert.equal(task.progress_count,0);assert.ok(new Date(task.repeat_at)>new Date());assert.ok(new Date(task.repeat_at)-Date.now()<7*86400000);
   const {cycles}=(await request(`/api/tasks/${id}/history`,'GET',undefined,member)).body;
   assert.deepEqual(cycles.map(c=>c.progress_count),[18,0,0,0,12]);
   assert.ok(cycles.every(c=>c.goal_count===35));
   for(let i=1;i<4;i++)assert.equal(new Date(cycles[i].ended_at)-new Date(cycles[i].cycle_started_at),7*86400000);
  });
  await t.test('goal edits preserve the count; interval changes and reassignments reset it',async()=>{
   let current=await row(id);await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:18,progress_version:current.progress_version},member);const before=await row(id);
   const edited=await request(`/api/tasks/${id}`,'PATCH',{person_id:'2',title:'Post Reddit comments',status:'current',goal_count:40,repeat_days:7},admin);assert.equal(edited.status,200);current=await row(id);assert.equal(current.progress_count,18);assert.equal(new Date(current.repeat_at).getTime(),new Date(before.repeat_at).getTime());
   assert.equal((await request(`/api/tasks/${id}`,'PATCH',{person_id:'2',title:'Post Reddit comments',status:'current',goal_count:40,repeat_days:14},admin)).status,200);current=await row(id);assert.equal(current.progress_count,0);assert.equal(new Date(current.repeat_at)-new Date(current.cycle_started_at),14*86400000);
   assert.equal((await request(`/api/tasks/${id}`,'PATCH',{person_id:'1',title:'Post Reddit comments',status:'current'},admin)).status,200);current=await row(id);assert.equal(current.repeat_days,14);assert.equal(current.goal_count,40);
   assert.equal((await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:1,progress_version:current.progress_version},member)).status,403);
  });
  await t.test('older cycles are paginated and retain their recorded goal after configuration changes',async()=>{
   const added=await request('/api/tasks','POST',{person_id:'2',title:'Old cycles',status:'current',goal_count:5,repeat_days:1},admin);
   const taskId=added.body.id;
   await database.query("UPDATE tasks SET progress_count=8,cycle_started_at=NOW()-INTERVAL '15 days',repeat_at=NOW()-INTERVAL '14 days 1 hour' WHERE id=$1",[taskId]);
   const update=await request(`/api/tasks/${taskId}`,'PATCH',{person_id:'2',title:'Old cycles',status:'current',goal_count:10,repeat_days:7},admin);
   assert.equal(update.status,200);
   const first=(await request(`/api/tasks/${taskId}/history`,'GET',undefined,member)).body;
   assert.equal(first.cycles.length,12);assert.ok(first.nextCursor);
   const older=(await request(`/api/tasks/${taskId}/history?before=${first.nextCursor}`,'GET',undefined,member)).body;
   assert.deepEqual(older.cycles.map(c=>c.progress_count),[0,0,8]);assert.equal(older.nextCursor,null);
   assert.ok([...first.cycles,...older.cycles].every(cycle=>cycle.goal_count===5));
   assert.equal((await row(taskId)).goal_count,10);
  });
  await t.test('future repeats start when current and default to one completion',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Attend meeting',status:'future',repeat_days:7},admin);assert.equal(created.status,201);const nextId=created.body.id;let task=await row(nextId);assert.equal(task.goal_count,1);assert.equal(task.repeat_at,null);
   assert.equal((await request(`/api/tasks/${nextId}/progress`,'PATCH',{progress_count:1,progress_version:task.progress_version},member)).status,409);
   assert.equal((await request(`/api/tasks/${nextId}`,'PATCH',{person_id:'2',title:'Attend meeting',status:'current'},admin)).status,200);task=await row(nextId);assert.ok(task.repeat_at);assert.equal(task.progress_count,0);
  });
  await t.test('one-time goals archive on completion and restore at zero',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Prepare flyers',status:'current',goal_count:10},admin);const nextId=created.body.id;let task=await row(nextId);
   const finished=await request(`/api/tasks/${nextId}/progress`,'PATCH',{progress_count:10,progress_version:task.progress_version},member);assert.equal(finished.status,200);assert.equal(finished.body.status,'completed');assert.ok((await row(nextId)).completed_at);
   assert.equal((await request(`/api/tasks/${nextId}`,'PATCH',{person_id:'2',title:'Prepare flyers',status:'current'},admin)).status,200);task=await row(nextId);assert.equal(task.progress_count,0);assert.equal(task.goal_count,10);
  });
  await t.test('concurrent updates cannot silently overwrite one another',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Concurrent count',status:'current',goal_count:35,repeat_days:7},admin);const nextId=created.body.id,task=await row(nextId);
   const results=await Promise.all([18,19].map(count=>request(`/api/tasks/${nextId}/progress`,'PATCH',{progress_count:count,progress_version:task.progress_version},member)));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal((await row(nextId)).progress_version,2);
  });
  await t.test('a cycle ending between the reset check and the write rejects stale progress',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Boundary count',status:'current',goal_count:35,repeat_days:7},admin);const nextId=created.body.id,task=await row(nextId);expireBeforeUpdate=nextId;
   assert.equal((await request(`/api/tasks/${nextId}/progress`,'PATCH',{progress_count:18,progress_version:task.progress_version},member)).status,409);assert.equal((await row(nextId)).progress_count,0);
  });
  await t.test('one-time deadlines preserve the instant and older date-only assignments',async()=>{
   const values={person_id:'2',title:'Submit meeting notes',status:'current'};
   const created=await request('/api/tasks','POST',{...values,due_at:'2026-12-04T17:30:00-05:00'},admin);assert.equal(created.status,201);const deadlineId=created.body.id;
   assert.equal(new Date((await row(deadlineId)).due_at).toISOString(),'2026-12-04T22:30:00.000Z');assert.equal((await row(deadlineId)).due_date,null);
   assert.equal((await request(`/api/tasks/${deadlineId}`,'PATCH',{...values,title:'Updated notes'},admin)).status,200);
   assert.equal(new Date((await row(deadlineId)).due_at).toISOString(),'2026-12-04T22:30:00.000Z');
   const overview=(await request('/api/overview?active=1','GET',undefined,member)).body;assert.equal(overview.tasks.find(task=>task.id===deadlineId).due_at,'2026-12-04T22:30:00.000Z');
   const old=await request('/api/tasks','POST',{...values,due_date:'2026-12-05'},admin);assert.equal(old.status,201);assert.equal((await row(old.body.id)).due_at,null);
   assert.equal((await request('/api/overview?active=1','GET',undefined,member)).body.tasks.find(task=>task.id===old.body.id).due_date,'2026-12-05');
   for(const due_at of ['2026-02-30T12:00:00Z','2026-12-04T24:00:00Z','2026-12-04T17:30','0001-01-01T00:00:00+14:00','9999-12-31T23:59:00-14:00','invalid',123])assert.equal((await request('/api/tasks','POST',{...values,due_at},admin)).status,400,String(due_at));
   assert.equal((await request(`/api/tasks/${deadlineId}`,'PATCH',{...values,due_at:null,due_date:'2026-12-06'},admin)).status,200);assert.equal((await row(deadlineId)).due_at,null);
  });
  await t.test('assignment, deadline, reassignment and administrator history alerts',async()=>{
   const assigned=await request('/api/tasks','POST',{person_id:'2',title:'Assignment flow',status:'current',due_date:'2026-12-15'},admin);
   assert.equal(assigned.status,201);const taskId=assigned.body.id;
   const notices=async cookie=>(await request('/api/notifications','GET',undefined,cookie)).body.notifications.filter(n=>n.task_title==='Assignment flow');
   assert.equal((await notices(member))[0].kind,'assigned');
   assert.equal((await notices(admin)).some(n=>n.kind==='assigned'),false);
   const changed=await request(`/api/tasks/${taskId}`,'PATCH',{person_id:'2',title:'Assignment flow',status:'current',due_date:'2026-12-16'},admin);
   assert.equal(changed.status,200);assert.equal((await notices(member))[0].kind,'deadline');
   await request(`/api/tasks/${taskId}`,'PATCH',{person_id:'2',title:'Assignment flow',status:'current',due_date:'2026-12-16'},admin);
   assert.equal((await notices(member)).filter(n=>n.kind==='deadline').length,1);
   const shifted=await request(`/api/tasks/${taskId}`,'PATCH',{person_id:'1',title:'Assignment flow',status:'current',due_date:'2026-12-16'},admin);
   assert.equal(shifted.status,200);
   assert.equal((await notices(member))[0].kind,'unassigned');
   assert.equal((await notices(admin))[0].kind,'reassigned');
   const history=await request('/api/activity','GET',undefined,admin);
   assert.equal(history.status,200);
   assert.ok(history.body.items.some(x=>x.action==='task_added'&&x.subject==='Assignment flow'));
   assert.ok(history.body.items.some(x=>x.action==='task_edited'&&x.detail.includes('Deadline changed')));
   assert.ok(history.body.items.some(x=>x.action==='task_reassigned'&&x.subject==='Assignment flow'));
   assert.equal((await request('/api/activity','GET',undefined,member)).status,403);
   assert.equal((await request('/api/activity?before=bogus','GET',undefined,admin)).status,400);
  });
  await t.test('activity history pages are ordered by creation time, not ID',async()=>{
   await database.exec(`INSERT INTO activity_log(actor_id,actor_name,action,subject,detail,created_at)
    SELECT 1,'Task Admin','task_edited','Chronological event '||i,'',
     TIMESTAMPTZ '2099-01-01T00:00:00Z' - i*INTERVAL '1 microsecond'
    FROM generate_series(1,35) AS i`);
   const expected=(await database.query("SELECT id::text FROM activity_log WHERE subject LIKE 'Chronological event %' ORDER BY created_at DESC,id DESC")).rows.map(x=>x.id);
   const first=await request('/api/activity','GET',undefined,admin);
   assert.equal(first.status,200);
   assert.deepEqual(first.body.items.map(x=>x.id),expected.slice(0,30));
   assert.equal(first.body.items.some(x=>Object.hasOwn(x,'cursor_at')),false);
   assert.ok(first.body.nextCursor);
   const second=await request('/api/activity?before='+encodeURIComponent(first.body.nextCursor),'GET',undefined,admin);
   assert.equal(second.status,200);
   assert.deepEqual(second.body.items.slice(0,5).map(x=>x.id),expected.slice(30));
   assert.equal(new Set([...first.body.items,...second.body.items].map(x=>x.id)).size,first.body.items.length+second.body.items.length);
   assert.equal((await request('/api/activity?before=not-a-cursor','GET',undefined,admin)).status,400);
   await database.exec(`INSERT INTO activity_log(actor_id,actor_name,action,subject,detail,created_at)
    SELECT 1,'Task Admin','task_edited','Tied activity '||i,'',
     TIMESTAMPTZ '2100-01-01T00:00:00Z' FROM generate_series(1,35) AS i`);
   const tieIds=(await database.query("SELECT id::text FROM activity_log WHERE subject LIKE 'Tied activity %' ORDER BY created_at DESC,id DESC")).rows.map(x=>x.id);
   const tiedFirst=await request('/api/activity','GET',undefined,admin);
   const tiedSecond=await request('/api/activity?before='+encodeURIComponent(tiedFirst.body.nextCursor),'GET',undefined,admin);
   assert.deepEqual(tiedFirst.body.items.map(x=>x.id),tieIds.slice(0,30));
   assert.deepEqual(tiedSecond.body.items.slice(0,5).map(x=>x.id),tieIds.slice(30));
   assert.equal(new Set([...tiedFirst.body.items,...tiedSecond.body.items].slice(0,35).map(x=>x.id)).size,35);
  });
  await t.test('completion reaches every member once and read status is personal',async()=>{
   const before=Number((await database.query('SELECT COUNT(*) AS total FROM task_notifications')).rows[0].total);
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Notify the team',status:'current'},admin);assert.equal(created.status,201);const notificationTask=created.body.id;
   assert.equal((await request(`/api/tasks/${notificationTask}/complete`,'POST',undefined,admin)).status,403);
   assert.equal((await request(`/api/tasks/${notificationTask}/complete`,'POST',undefined,member)).status,200);
   assert.equal((await request(`/api/tasks/${notificationTask}/complete`,'POST',undefined,member)).status,403);
   assert.equal(Number((await database.query('SELECT COUNT(*) AS total FROM task_notifications')).rows[0].total),before+2);
   const forAdmin=(await request('/api/notifications','GET',undefined,admin)).body,forMember=(await request('/api/notifications','GET',undefined,member)).body;
   assert.equal(forAdmin.notifications[0].task_title,'Notify the team');assert.equal(forAdmin.notifications[0].actor_name,'Task Member');assert.equal(forAdmin.notifications[0].id,forMember.notifications[0].id);assert.equal(forAdmin.notifications[0].read_at,null);
   assert.equal((await request('/api/notifications/read','POST',{person_id:'2'},admin)).status,200);
   const read=(await request('/api/notifications','GET',undefined,admin)).body,unread=(await request('/api/notifications','GET',undefined,member)).body;
   assert.equal(read.unread_count,0);assert.ok(read.notifications[0].read_at);assert.ok(unread.unread_count>0);assert.equal(unread.notifications[0].read_at,null);
   assert.equal((await request('/api/notifications')).status,401);assert.equal((await request('/api/notifications/read','POST')).status,401);
  });
  await t.test('edited announcements return to the unread badge and can be marked read in bulk',async()=>{
   const bulletin={title:'Team bulletin',body:'Original guidance.',audience:'all',pinned:false,requires_ack:true};
   const created=await request('/api/announcements','POST',bulletin,admin);
   assert.equal(created.status,201);
   const {id,revision}=created.body.item;
   const announcementPath='/api/announcements/'+id;
   const announceCount=async cookie=>(await request('/api/notifications','GET',undefined,cookie)).body.announcement_unread??0;
   assert.equal(await announceCount(member),1);
   assert.equal((await request('/api/notifications/read','POST',undefined,member)).status,200);
   assert.equal(await announceCount(member),0);
   const updated=await request(announcementPath,'PATCH',{...bulletin,body:'Updated guidance.'},admin);
   assert.equal(updated.status,200);
   assert.equal(await announceCount(member),1);
   assert.equal((await request(announcementPath+'/read','POST',{revision},member)).status,409);
   assert.equal(await announceCount(member),1);
   assert.equal((await request('/api/notifications/read','POST',undefined,member)).status,200);
   assert.equal(await announceCount(member),0);
   assert.equal(await announceCount(admin),1);
   const latest=(await request('/api/announcements','GET',undefined,member)).body.items.find(item=>item.id===id);
   assert.equal(latest.is_read,true);
   assert.equal(latest.is_acknowledged,false);
   assert.equal((await database.query('SELECT revision FROM portal_announcement_reads WHERE announcement_id=$1 AND person_id=2',[id])).rows[0].revision,updated.body.item.revision);
   assert.equal((await request(announcementPath,'DELETE',undefined,admin)).status,200);
  });
  await t.test('a repeating goal notifies once per cycle even with corrections and concurrent writes',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Weekly notification target',status:'current',goal_count:35,repeat_days:7},admin);const nextId=created.body.id;
   async function countNotices(){return Number((await database.query('SELECT COUNT(*) AS total FROM task_notifications WHERE task_id=$1',[nextId])).rows[0].total);}
   async function progress(count){return request(`/api/tasks/${nextId}/progress`,'PATCH',{progress_count:count,progress_version:(await row(nextId)).progress_version},member);}
   assert.equal((await progress(18)).status,200);assert.equal(await countNotices(),1);
   const version=(await row(nextId)).progress_version;
   const simultaneous=await Promise.all([35,36].map(count=>request(`/api/tasks/${nextId}/progress`,'PATCH',{progress_count:count,progress_version:version},member)));assert.deepEqual(simultaneous.map(r=>r.status).sort(),[200,409]);assert.equal(await countNotices(),2);
   await progress(18);await progress(35);assert.equal(await countNotices(),2);
   await database.query("UPDATE tasks SET cycle_started_at=NOW()-INTERVAL '7 days 1 second',repeat_at=NOW()-INTERVAL '1 second' WHERE id=$1",[nextId]);
   await request('/api/overview?active=1','GET',undefined,member);assert.equal((await row(nextId)).completion_notified,false);
   assert.equal((await progress(35)).status,200);assert.equal(await countNotices(),3);
   const recipients=(await database.query('SELECT COUNT(*) AS total FROM notification_recipients r JOIN task_notifications n ON n.id=r.notification_id WHERE n.task_id=$1',[nextId])).rows[0].total;assert.equal(Number(recipients),5);
  });
  await t.test('deadline reminders are personal and deduplicated per exact deadline',async()=>{
   const due=new Date(Date.now()+6*3600_000).toISOString();
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Timed reminder scenario',status:'current',due_at:due},admin);
   assert.equal(created.status,201);const taskId=created.body.id;
   const notices=async()=>(await request('/api/notifications','GET',undefined,member)).body.notifications.filter(n=>n.task_title==='Timed reminder scenario');
   assert.equal((await notices()).filter(n=>n.kind==='reminder').length,1);
   await notices();await notices();
   assert.equal(Number((await database.query("SELECT COUNT(*) AS n FROM task_notifications WHERE task_id=$1 AND kind='reminder'",[taskId])).rows[0].n),1);
   assert.equal((await request('/api/notifications','GET',undefined,admin)).body.notifications.some(n=>n.task_title==='Timed reminder scenario'),false);
   const changed=await request(`/api/tasks/${taskId}`,'PATCH',{person_id:'2',title:'Timed reminder scenario',status:'current',due_at:new Date(Date.now()+7*3600_000).toISOString()},admin);
   assert.equal(changed.status,200);await notices();
   assert.equal(Number((await database.query("SELECT COUNT(*) AS n FROM task_notifications WHERE task_id=$1 AND kind='reminder'",[taskId])).rows[0].n),2);
  });
  await t.test('the reminder batch includes email-only assignees and checks each assignee once',async()=>{
   const {rows:fixtures}=await database.query(`INSERT INTO people(name,rank,is_active,password_hash) VALUES
    ('Push eligible','Leadership',TRUE,'fixture'),
    ('Push announcements only','Leadership',TRUE,'fixture'),
    ('Push inactive','Leadership',FALSE,'fixture'),
    ('Push unactivated','Leadership',TRUE,NULL),
    ('Email only','Leadership',TRUE,'fixture'),
    ('Email inactive','Leadership',FALSE,'fixture'),
    ('Email unactivated','Leadership',TRUE,NULL) RETURNING id::text`);
   const ids=fixtures.map(row=>row.id);
   try{
    await database.query(`INSERT INTO web_push_subscriptions(person_id,endpoint,tasks_enabled)
     SELECT id,'https://fcm.googleapis.com/fcm/send/fixture-'||id,id<>$2::bigint
     FROM people WHERE id=ANY($1::bigint[])
     UNION ALL SELECT $3::bigint,'https://fcm.googleapis.com/fcm/send/fixture-second-device',TRUE`,[ids.slice(0,4),ids[1],ids[0]]);
    await database.query("UPDATE people SET email_enabled=TRUE,email_address='fixture@example.invalid',email_enabled_at=NOW() WHERE id=ANY($1::bigint[])",[ids.slice(4)]);
    await database.query(`INSERT INTO tasks(person_id,title,status,due_at)
     SELECT id,'Batch reminder fixture','current',NOW()+INTERVAL '6 hours' FROM people WHERE id=ANY($1::bigint[])`,[ids]);
    await Promise.all([queueDeadlineReminders(database),queueDeadlineReminders(database,ids[0])]);
    await queueDeadlineReminders(database);
    const recipients=async()=>(await database.query(`SELECT r.person_id::text FROM notification_recipients r
     JOIN task_notifications n ON n.id=r.notification_id WHERE n.kind='reminder' AND n.task_title='Batch reminder fixture'
     ORDER BY r.person_id`)).rows.map(row=>row.person_id);
    assert.deepEqual(await recipients(),[ids[0],ids[4]]);
    await queueDeadlineReminders(database,ids[1]);
    assert.deepEqual(await recipients(),[ids[0],ids[1],ids[4]],'turning off task push does not disable in-portal reminders');
   }finally{
    await database.query('DELETE FROM people WHERE id=ANY($1::bigint[])',[ids]);
   }
  });
  await t.test('only assignees may mark tasks blocked and unblock before completion',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Blocked scenario',status:'current'},admin);
   assert.equal(created.status,201);const taskId=created.body.id;
   assert.equal((await request(`/api/tasks/${taskId}/blocked`,'POST',{blocked:true,reason:'Waiting for approval'},admin)).status,409);
   const blocked=await request(`/api/tasks/${taskId}/blocked`,'POST',{blocked:true,reason:'Waiting for approval'},member);
   assert.equal(blocked.status,200);assert.equal(blocked.body.blocked_reason,'Waiting for approval');
   assert.equal((await request(`/api/tasks/${taskId}/complete`,'POST',undefined,member)).status,403);
   assert.equal((await request(`/api/tasks/${taskId}/blocked`,'POST',{blocked:true,reason:'again'},member)).status,409);
   assert.equal((await request('/api/notifications','GET',undefined,admin)).body.notifications[0].kind,'blocked');
   const current=(await request('/api/overview?active=1','GET',undefined,member)).body.tasks.find(t=>t.id===taskId);
   assert.equal(current.blocked_reason,'Waiting for approval');
   assert.equal((await request(`/api/tasks/${taskId}/blocked`,'POST',{blocked:false},member)).status,200);
   assert.equal((await request(`/api/tasks/${taskId}/complete`,'POST',undefined,member)).status,200);
  });
  await t.test('recent owners can undo completed tasks, preserving original future status and goal safety',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Undo future completion',status:'future'},admin);assert.equal(created.status,201);
   const id=created.body.id;
   assert.equal((await request(`/api/tasks/${id}/complete`,'POST',undefined,member)).status,200);
   assert.equal((await row(id)).completed_from,'future');
   assert.equal((await request(`/api/tasks/${id}/undo`,'POST',undefined,admin)).status,409);
   assert.equal((await request(`/api/tasks/${id}/undo`,'POST',undefined,member)).status,200);
   assert.equal((await row(id)).status,'future');
   assert.equal((await request(`/api/tasks/${id}/undo`,'POST',undefined,member)).status,409);
   const goal=await request('/api/tasks','POST',{person_id:'2',title:'Undo goal completion',status:'current',goal_count:10},admin);assert.equal(goal.status,201);
   const goalId=goal.body.id;
   assert.equal((await request(`/api/tasks/${goalId}/progress`,'PATCH',{progress_count:7,progress_version:(await row(goalId)).progress_version},member)).status,200);
   assert.equal((await request(`/api/tasks/${goalId}/progress`,'PATCH',{progress_count:10,progress_version:(await row(goalId)).progress_version},member)).status,200);
   assert.equal((await row(goalId)).status,'completed');
   assert.equal((await request(`/api/tasks/${goalId}`,'PATCH',
    {person_id:'2',title:'Edited title after completion',status:'completed',goal_count:10},admin)).status,200);
   assert.equal((await row(goalId)).progress_before_completion,7);
   assert.equal((await request(`/api/tasks/${goalId}/undo`,'POST',undefined,member)).status,200);
   assert.equal((await row(goalId)).status,'current');assert.equal((await row(goalId)).progress_count,7);
   assert.equal((await row(goalId)).progress_before_completion,null);
   await request(`/api/tasks/${id}/complete`,'POST',undefined,member);
   await database.query("UPDATE tasks SET completed_at=NOW()-INTERVAL '6 minutes' WHERE id=$1",[id]);
   assert.equal((await request(`/api/tasks/${id}/undo`,'POST',undefined,member)).status,409);
  });
  await t.test('reassigning an assignment clears the former assignee response note',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Handoff',status:'current'},admin);
   const id=created.body.id;
   assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'need_help',note:'Former response'},member)).status,200);
   assert.equal((await request(`/api/tasks/${id}`,'PATCH',{person_id:'2',title:'Edited handoff',status:'current'},admin)).status,200);
   assert.equal((await row(id)).response_note,'Former response');
   assert.equal((await request(`/api/tasks/${id}`,'PATCH',{person_id:'1',title:'Edited handoff',status:'current'},admin)).status,200);
   const updated=await row(id);
   assert.equal(updated.response_status,'accepted');
   assert.equal(updated.response_note,null);
   assert.equal(updated.response_updated_at,null);
   await database.query('UPDATE tasks SET response_note=$2 WHERE id=$1',[id,'Stale note from an older handoff']);
   const {tasks}=(await request('/api/overview?active=1','GET',undefined,admin)).body;
   assert.equal(tasks.find(task=>task.id===id).response_note,null);
  });
  await t.test('deleted tasks are hidden, admin-only recoverable, and purged after 30 days',async()=>{
   const created=await request('/api/tasks','POST',{person_id:'2',title:'Recoverable trash test',status:'current'},admin);assert.equal(created.status,201);
   const id=created.body.id;
   assert.equal((await request(`/api/tasks/${id}`,'DELETE',undefined,member)).status,403);
   assert.equal((await request(`/api/tasks/${id}`,'DELETE',undefined,admin)).status,200);
   assert.equal((await request('/api/overview?active=1','GET',undefined,member)).body.tasks.some(x=>x.id===id),false);
   assert.equal((await request('/api/trash','GET',undefined,member)).status,403);
   const trash=await request('/api/trash','GET',undefined,admin);
   assert.equal(trash.status,200);assert.ok(trash.body.items.some(x=>x.id===id));
   assert.equal((await request('/api/trash?before=invalid','GET',undefined,admin)).status,400);
   assert.equal((await request(`/api/tasks/${id}/complete`,'POST',undefined,member)).status,403);
   assert.equal((await request(`/api/tasks/${id}/recover`,'POST',undefined,member)).status,403);
   assert.equal((await request(`/api/tasks/${id}/recover`,'POST',undefined,admin)).status,200);
   assert.ok((await request('/api/overview?active=1','GET',undefined,member)).body.tasks.some(x=>x.id===id));
   assert.equal((await request(`/api/tasks/${id}`,'DELETE',undefined,admin)).status,200);
   await database.query("UPDATE tasks SET deleted_at=NOW()-INTERVAL '31 days' WHERE id=$1",[id]);
   assert.equal((await request('/api/trash','GET',undefined,admin)).status,200);
   assert.equal((await database.query('SELECT id FROM tasks WHERE id=$1',[id])).rows.length,0);
  });
  await t.test('trash pages preserve deletion order and microsecond cursor precision',async()=>{
   await database.exec("INSERT INTO tasks(person_id,title,status,deleted_at) SELECT 2,'Old deleted task '||i,'current',NOW()-INTERVAL '1 hour'+i*INTERVAL '1 microsecond' FROM generate_series(1,33) AS i");
   const first=await request('/api/trash','GET',undefined,admin);
   assert.equal(first.status,200);assert.equal(first.body.items.length,30);assert.ok(first.body.nextCursor);
   assert.equal(first.body.items[0].title,'Old deleted task 33');
   const cursor=JSON.parse(Buffer.from(first.body.nextCursor,'base64url').toString('utf8'));
   assert.match(cursor.at,/\.\d{6}Z$/);
   const second=await request('/api/trash?before='+first.body.nextCursor,'GET',undefined,admin);
   assert.equal(second.status,200);assert.equal(second.body.nextCursor,null);
   assert.equal(second.body.items.length,3);
   const all=[...first.body.items,...second.body.items];
   assert.equal(new Set(all.map(x=>x.id)).size,33);
   for(let i=1;i<all.length;i++)assert.ok(new Date(all[i-1].deleted_at)>=new Date(all[i].deleted_at));
  });
  await t.test('revoking an administrator during validation prevents every task-management write',async()=>{
   const original=(await database.query('SELECT credential_version FROM people WHERE id=1')).rows[0];const before=await row(id);
   for(const [method,url,body] of [['POST','/api/tasks',{person_id:'2',title:'Revoked admin assignment',status:'current'}],['PATCH',`/api/tasks/${id}`,{person_id:'2',title:'Revoked admin edit',status:'current'}],['DELETE',`/api/tasks/${id}`,undefined]]){
    revokeAfterValidation=true;
    try{assert.equal((await request(url,method,body,admin)).status,403,method);}
    finally{revokeAfterValidation=false;await database.query('UPDATE people SET is_admin=TRUE,credential_version=$1 WHERE id=1',[original.credential_version]);}
   }
   assert.equal((await row(id)).title,before.title);assert.equal(Number((await database.query("SELECT COUNT(*) AS total FROM tasks WHERE title='Revoked admin assignment'")).rows[0].total),0);
  });
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});
