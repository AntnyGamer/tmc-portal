'use strict';
process.env.TMC_OWNER_PERSON_ID='1';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='isolated-portal-test-session-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
const crypto=require('node:crypto');
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const encoded=password=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(password,salt,64).toString('hex');};
let database;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){await database.exec(sql);return {rows:[],rowCount:0};}
 const r=await database.query(sql,params);return {...r,rowCount:r.affectedRows||r.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app,initializeDatabase}=require('../server');

test('Leadership and member sign-in, current schema and server isolation',async t=>{
 database=await PGlite.create();
 const personalHash=encoded('PERSONAL_TEST_PASSWORD');
 await initializeDatabase();
 await database.query("INSERT INTO people(name,rank,roles,password_hash,is_admin) VALUES('Owner','President',ARRAY['President','Treasurer'],$1,TRUE),('Leader','Secretary',ARRAY['Secretary'],$1,FALSE)",[personalHash]);
 const before=(await database.query('SELECT * FROM people ORDER BY id')).rows;
 const server=app.listen(0),base='http://127.0.0.1:'+server.address().port;
 async function request(url,method='GET',body,cookie){const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function login(area,id,password='PERSONAL_TEST_PASSWORD'){const r=await request('/api/member','POST',{entry_type:area,person_id:id,password});assert.equal(r.status,200);return r.cookie;}
 let admin,leader,other,otherTwo,otherId,otherTwoId,ownTask,leadTask,repeatTask;
 const taskBody=(person_id,title)=>({person_id,title,status:'current',notes:'Private '+title});
 try{
  await t.test('current accounts and role assignments survive repeat initialization',async()=>{
   assert.equal((await request('/api/people-options?entry_type=leadership')).status,200);
   const after=(await database.query('SELECT * FROM people ORDER BY id')).rows;
   assert.deepEqual(after,before);
   assert.ok(after.every(p=>p.portal_type==='leadership'&&p.other_label===null));
   await initializeDatabase();assert.deepEqual((await database.query('SELECT * FROM people ORDER BY id')).rows,after);
   assert.equal((await database.query('SELECT COUNT(*)::int AS n FROM person_role_assignments')).rows[0].n,3);
   admin=await login('leadership','1');leader=await login('leadership','2');
  });
  await t.test('the sign-in list requires a valid area and provides no private access',async()=>{
   for(const area of ['', 'member','volunteer','invalid','leadership&entry_type=other']){
    assert.equal((await request('/api/people-options?entry_type='+area)).status,400);
   }
   assert.equal((await request('/api/session')).body.stage,'locked');
   assert.equal((await request('/api/donation-log')).status,401);
   assert.equal((await request('/api/donation-sheet')).status,401);
   assert.equal((await request('/api/donation-sheet','PATCH',{address:'A1'})).status,401);
  });
  await t.test('admins create role-free Other accounts and manage both groups',async()=>{
   for(const [name,label] of [['Other One','member'],['Other Two','volunteer']]){
    const r=await request('/api/people','POST',{name,roles:[],portal_type:'other',other_label:label,password:'OTHER_PERSONAL',is_admin:false},admin);
    assert.equal(r.status,201);assert.deepEqual(r.body.roles,[]);assert.equal(r.body.other_label,label);
    const {rows:[joined]}=await database.query("SELECT member_since=(NOW() AT TIME ZONE 'America/New_York')::date AS joined_today FROM people WHERE id=$1",[r.body.id]);
    assert.equal(joined.joined_today,true);
    if(!otherId)otherId=r.body.id;else otherTwoId=r.body.id;
   }
   other=await login('other',otherId,'OTHER_PERSONAL');otherTwo=await login('other',otherTwoId,'OTHER_PERSONAL');
   const all=await request('/api/overview','GET',undefined,admin);assert.equal(all.body.people.length,4);
   assert.ok(all.body.people.every(p=>Object.keys(p).sort().join(',')==='extra_permissions,has_extra_permissions,has_password,id,is_active,is_admin,member_since,name,other_label,owner,participation_mode,portal_activity_at,portal_type,portal_visit_count,protected,rank,roles'));
   assert.deepEqual(all.body.people.filter(p=>p.portal_type==='other').map(p=>p.other_label).sort(),['member','volunteer']);
   assert.equal(all.body.people.find(p=>p.id===otherId).portal_visit_count,1,'successful sign-in records the visit without relying on browser follow-up');
   const report=()=>fetch(base+'/api/session',{headers:{Cookie:other,'X-TMC-Portal-Visit':'1'}}).then(r=>r.json());
   assert.equal((await report()).portalVisitRecorded,true);
   assert.equal((await report()).portalVisitRecorded,true);
   const stats=(await request('/api/overview','GET',undefined,admin)).body.people.find(p=>p.id===otherId);
   assert.equal(stats.portal_visit_count,1);
   assert.ok(Date.parse(stats.portal_activity_at)>Date.now()-60000);
   const privateStats=(await request('/api/overview','GET',undefined,other)).body.people[0];
   assert.equal(Object.hasOwn(privateStats,'portal_visit_count'),false);
   assert.equal(Object.hasOwn(privateStats,'portal_activity_at'),false);
   assert.equal(Object.hasOwn(privateStats,'member_since'),false);
   assert.equal((await request('/api/donation-log','GET',undefined,admin)).status,200);
   for(const [person,title] of [[otherId,'Other private'],['2','Leadership private']]){
    const r=await request('/api/tasks','POST',taskBody(person,title),admin);assert.equal(r.status,201);
    if(person===otherId)ownTask=r.body.id;else leadTask=r.body.id;
   }
   const r=await request('/api/tasks','POST',{...taskBody('2','Leadership cycle'),goal_count:4,repeat_days:7},admin);assert.equal(r.status,201);repeatTask=r.body.id;
   await database.query("UPDATE tasks SET cycle_started_at=NOW()-INTERVAL '8 days',repeat_at=NOW()-INTERVAL '1 day',progress_count=3 WHERE id=$1",[repeatTask]);
  });
  await t.test('name lists and personal sign-ins are scoped to the selected area',async()=>{
   for(const [area,allowed,denied] of [['leadership',['1','2'],otherId],['other',[otherId,otherTwoId],'1']]){
    const options=await request('/api/people-options?entry_type='+area);
    assert.equal(options.status,200);assert.equal(options.cookie,undefined);
    assert.deepEqual(options.body.people.map(p=>p.id).sort(),allowed.sort());
    assert.ok(options.body.people.every(person=>
      Object.keys(person).sort().join(',')==='id,name'));
    const password=area==='leadership'?'OTHER_PERSONAL':'PERSONAL_TEST_PASSWORD';
    assert.equal((await request('/api/member','POST',{entry_type:area,person_id:denied,password})).status,403);
   }
   assert.equal((await request('/api/member','POST',{person_id:'1',password:'PERSONAL_TEST_PASSWORD'},other)).status,400);
   assert.equal((await request('/api/overview')).status,401);
  });
  await t.test('both overview variants and task history enforce group scope',async()=>{
   for(const [cookie,ids,hidden] of [[other,[otherId],leadTask],[otherTwo,[otherTwoId],ownTask],[leader,['1','2'],ownTask]]){
    for(const endpoint of ['/api/overview','/api/overview?active=1']){
     const r=await request(endpoint,'GET',undefined,cookie);assert.equal(r.status,200);
     assert.deepEqual(r.body.people.map(p=>p.id).sort(),ids.sort());assert.ok(r.body.tasks.every(task=>ids.includes(task.person_id)));
     assert.ok(r.body.people.every(p=>Object.keys(p).sort().join(',')==='id,name,other_label,participation_mode,portal_type,rank,roles'));
    }
    assert.equal((await request(`/api/tasks/${hidden}/history`,'GET',undefined,cookie)).status,404);
   }
   assert.equal((await request(`/api/tasks/${ownTask}/history`,'GET',undefined,otherTwo)).status,404,'Volunteer cannot read another member’s task history');
   const history=await request(`/api/tasks/${repeatTask}/history`,'GET',undefined,leader);assert.equal(history.body.cycles.length,1);assert.equal(history.body.cycles[0].progress_count,3);
  });
  await t.test('a stale browser account binding cannot use a new session or trigger rollover writes',async()=>{
   const hidden=await request('/api/tasks','POST',{...taskBody(otherTwoId,'Other volunteer repeat'),goal_count:4,repeat_days:7},admin);
   assert.equal(hidden.status,201);
   const id=hidden.body.id;
   await database.query("UPDATE tasks SET cycle_started_at=NOW()-INTERVAL '8 days',repeat_at=NOW()-INTERVAL '1 day',progress_count=3 WHERE id=$1",[id]);
   const count=async()=>Number((await database.query('SELECT COUNT(*) AS n FROM task_cycle_history WHERE task_id=$1',[id])).rows[0].n);
   const conflict=await fetch(base+'/api/overview?active=1',{headers:{Cookie:otherTwo,'X-TMC-Expected-Account':otherId}});
   assert.equal(conflict.status,409);assert.equal((await conflict.json()).code,'account_changed');
   const staleWrite=await fetch(base+'/api/email-preferences/skip',{method:'POST',headers:{Cookie:otherTwo,'X-TMC-Expected-Account':otherId}});
   assert.equal(staleWrite.status,409);
   assert.equal((await database.query('SELECT email_prompt_dismissed_at FROM people WHERE id=$1',[otherTwoId])).rows[0].email_prompt_dismissed_at,null);
   assert.equal((await request('/api/overview?active=1','GET',undefined,other)).status,200);
   assert.equal((await request('/api/tasks/'+id+'/history?before=invalid','GET',undefined,otherTwo)).status,400);
   assert.equal(await count(),0);
   const matched=await fetch(base+'/api/overview?active=1',{headers:{Cookie:otherTwo,'X-TMC-Expected-Account':otherTwoId}});
   assert.equal(matched.status,200);
   assert.equal(await count(),1);
  });
  await t.test('ordinary users cannot manage either group or change another assignee task',async()=>{
   for(const cookie of [other,leader]){
    for(const endpoint of ['/api/donation-log','/api/activity','/api/trash'])assert.equal((await request(endpoint,'GET',undefined,cookie)).status,403);
    for(const [endpoint,method,body] of [['/api/people','POST',{name:'Forbidden'}],['/api/people/1','PATCH',{}],['/api/people/1','DELETE'],['/api/tasks','POST',taskBody('1','Forbidden')],[`/api/tasks/${leadTask}`,'PATCH',taskBody(otherId,'Forbidden')],[`/api/tasks/${leadTask}`,'DELETE'],[`/api/tasks/${leadTask}/recover`,'POST']])assert.equal((await request(endpoint,method,body,cookie)).status,403);
   }
   for(const [cookie,id] of [[other,leadTask],[otherTwo,ownTask],[admin,ownTask]]){
    assert.equal((await request(`/api/tasks/${id}/complete`,'POST',{},cookie)).status,403);
    assert.equal((await request(`/api/tasks/${id}/progress`,'PATCH',{progress_count:1,progress_version:1},cookie)).status,403);
    assert.equal((await request(`/api/tasks/${id}/blocked`,'POST',{blocked:true},cookie)).status,409);
    assert.equal((await request(`/api/tasks/${id}/undo`,'POST',{},cookie)).status,409);
   }
  });
  await t.test('notifications, completion and archives cannot disclose the other group',async()=>{
   const assigned=await request('/api/notifications','GET',undefined,other);
   assert.ok(assigned.body.notifications.length);assert.equal(assigned.body.notifications[0].actor_name,'Administrator');assert.equal(assigned.body.notifications[0].actor_id,null);
   assert.equal((await request(`/api/tasks/${ownTask}/complete`,'POST',{},other)).status,200);
   assert.equal((await request(`/api/tasks/${leadTask}/complete`,'POST',{},leader)).status,200);
   for(const [cookie,id,hidden] of [[other,ownTask,'Leadership private'],[leader,leadTask,'Other private']]){
    const archive=await request('/api/archive','GET',undefined,cookie);assert.deepEqual(archive.body.tasks.map(t=>t.id),[id]);
    const notices=await request('/api/notifications','GET',undefined,cookie);assert.ok(!JSON.stringify(notices.body).includes(hidden));
   }
   assert.equal((await request('/api/archive','GET',undefined,admin)).body.tasks.length,2);
   const recipients=await database.query('SELECT r.person_id::text FROM notification_recipients r JOIN task_notifications n ON n.id=r.notification_id WHERE n.task_id=$1 AND n.kind=\'completed\' ORDER BY r.person_id',[ownTask]);
   assert.deepEqual(recipients.rows.map(p=>p.person_id),['1',otherId,otherTwoId]);
   await request('/api/notifications/read','POST',{},other);assert.equal((await request('/api/notifications','GET',undefined,other)).body.unread_count,0);
  });
  await t.test('notification unread count includes older notifications outside the latest 15',async()=>{
   const leaderUnreadBefore=(await request('/api/notifications','GET',undefined,leader)).body.unread_count;
   await database.query(`INSERT INTO task_notifications(task_id,actor_id,actor_name,task_title,kind)
    SELECT $1::bigint,1,'Owner','Unread test '||n,'assigned' FROM generate_series(1,18) AS n`,[ownTask]);
   await database.query(`INSERT INTO notification_recipients(notification_id,person_id)
    SELECT n.id,$2::bigint FROM task_notifications n WHERE n.task_id=$1 AND n.task_title LIKE 'Unread test %'`,[ownTask,otherId]);
   const result=await request('/api/notifications','GET',undefined,other);
   assert.equal(result.status,200);
   assert.equal(result.body.notifications.length,15,'keep the feed limited for performance');
   assert.equal(result.body.unread_count,18,'count every unread notification for the signed-in person');
   assert.ok(result.body.next_cursor);
   const older=await request('/api/notifications?before='+result.body.next_cursor,'GET',undefined,other);
   assert.equal(older.status,200);
   assert.equal(older.body.notifications.filter(n=>n.task_title.startsWith('Unread test ')).length,3);
   assert.equal(older.body.next_cursor,null,'the final page must not offer another load');
   const allTestNotices=[...result.body.notifications,...older.body.notifications].filter(n=>n.task_title.startsWith('Unread test '));
   assert.equal(new Set(allTestNotices.map(n=>n.id)).size,18);
   assert.equal(older.body.unread_count,undefined,'older pages must not recount unread notifications');
   for(const cursor of ['not-an-id','0','01','18446744073709551616']){
    const invalid=await request('/api/notifications?before='+cursor,'GET',undefined,other);
    assert.equal(invalid.status,400,'reject invalid notification cursor '+cursor);
   }
   const leadership=await request('/api/notifications','GET',undefined,leader);
   const otherCursor=await request('/api/notifications?before='+result.body.next_cursor,'GET',undefined,leader);
   assert.equal(otherCursor.status,200);
   assert.ok(otherCursor.body.notifications.every(n=>!n.task_title.startsWith('Unread test')),
    'older pages must retain their account-category restrictions');
   assert.equal(leadership.body.unread_count,leaderUnreadBefore,
    'do not count another category’s notifications');
   assert.ok(leadership.body.notifications.every(n=>!n.task_title.startsWith('Unread test')));
   await request('/api/notifications/read','POST',{},other);
   assert.equal((await request('/api/notifications','GET',undefined,other)).body.unread_count,0);
  });
  await t.test('former assignee sees reassigned-away notice across login areas',async()=>{
   const created=await request('/api/tasks','POST',taskBody(otherId,'Cross-area handoff'),admin);
   assert.equal(created.status,201);
   const id=created.body.id;
   const changed=await request('/api/tasks/'+id,'PATCH',taskBody('2','Cross-area handoff'),admin);
   assert.equal(changed.status,200);
   const previous=await request('/api/notifications','GET',undefined,other);
   assert.equal(previous.status,200);
   assert.ok(previous.body.notifications.some(n=>n.kind==='unassigned'&&n.task_title==='Cross-area handoff'),
    'former assignee must receive the reassignment notice');
   assert.ok(!previous.body.notifications.some(n=>n.kind==='reassigned'&&n.task_title==='Cross-area handoff'),
    'reassigned-to notice belongs to the new assignee');
   assert.ok(!JSON.stringify(previous.body).includes('Leadership private'));
   const next=await request('/api/notifications','GET',undefined,leader);
   assert.ok(next.body.notifications.some(n=>n.kind==='reassigned'&&n.task_title==='Cross-area handoff'),
    'new assignee receives their own notification');
   const hidden=await request('/api/tasks/'+id+'/history','GET',undefined,other);
   assert.equal(hidden.status,404,'the old assignee still cannot read the other area’s tasks');
  });
  await t.test('role uniqueness, category changes and omitted category edits remain safe',async()=>{
   const conflict=await request('/api/people','POST',{name:'Duplicate role',portal_type:'leadership',roles:['President']},admin);assert.equal(conflict.status,409);
   const badRole=await request('/api/people','POST',{name:'Other role',portal_type:'other',roles:['President']},admin);assert.equal(badRole.status,400);
   const invalidLabel=await request('/api/people','POST',{name:'Bad label',portal_type:'other',other_label:'manager',roles:[],is_admin:false},admin);assert.equal(invalidLabel.status,400);
   const invalidLeaderLabel=await request('/api/people','POST',{name:'Bad leader',portal_type:'leadership',other_label:'volunteer',roles:[],is_admin:false},admin);assert.equal(invalidLeaderLabel.status,400);
   const edited=await request('/api/people/'+otherTwoId,'PATCH',{name:'Other Two',roles:[],is_admin:false},admin);assert.equal(edited.status,200);assert.equal(edited.body.portal_type,'other');assert.equal(edited.body.other_label,'volunteer');
   const relabeled=await request('/api/people/'+otherId,'PATCH',{name:'Other One',roles:[],other_label:'volunteer',is_admin:false},admin);assert.equal(relabeled.status,200);assert.equal(relabeled.body.other_label,'volunteer');
   assert.equal((await request('/api/overview','GET',undefined,other)).body.people.find(p=>p.id===otherId).other_label,'volunteer');
   const invalidEdit=await request('/api/people/'+otherId,'PATCH',{name:'Other One',roles:[],other_label:'wrong',is_admin:false},admin);assert.equal(invalidEdit.status,400);
   const moved=await request('/api/people/'+otherTwoId,'PATCH',{name:'Other Two',roles:[],is_admin:true,portal_type:'leadership'},admin);assert.equal(moved.status,200);assert.equal(moved.body.other_label,null);
   assert.equal((await request('/api/session','GET',undefined,otherTwo)).body.stage,'locked');
   const newAdmin=await login('leadership',otherTwoId,'OTHER_PERSONAL');assert.equal((await request('/api/donation-log','GET',undefined,newAdmin)).status,200);
   assert.equal((await request('/api/lock','POST',{},other)).status,200);assert.equal((await request('/api/archive','GET',undefined,other)).status,401);
  });
  await t.test('in-person and remote labels are optional, persistent, validated, and visible to members',async()=>{
   const created=await request('/api/people','POST',{
    name:'Travel Member',roles:[],portal_type:'other',other_label:'member',
    is_admin:false,password:'OTHER_PERSONAL',participation_mode:'remote'
   },admin);
   assert.equal(created.status,201);
   assert.equal(created.body.participation_mode,'remote');
   const id=created.body.id;
   let row=await database.query('SELECT participation_mode FROM people WHERE id=$1',[id]);
   assert.equal(row.rows[0].participation_mode,'remote');
   await initializeDatabase();
   assert.equal((await database.query('SELECT participation_mode FROM people WHERE id=$1',[id])).rows[0].participation_mode,'remote');
   const otherSession=await login('other',otherId,'OTHER_PERSONAL');
   const overview=await request('/api/overview','GET',undefined,otherSession);
   assert.equal(overview.body.people.some(p=>p.id===id),false,'other members cannot see this profile');
   const selfSession=await login('other',id,'OTHER_PERSONAL');
   const selfOverview=await request('/api/overview','GET',undefined,selfSession);
   assert.equal(selfOverview.body.people.find(p=>p.id===id).participation_mode,'remote');
   assert.equal((await request('/api/overview','GET',undefined,leader)).body.people.some(p=>p.id===id),false);
   const base={name:'Travel Member',roles:[],is_admin:false,portal_type:'other',other_label:'member'};
   const changed=await request('/api/people/'+id,'PATCH',{...base,participation_mode:'in_person'},admin);
   assert.equal(changed.status,200);
   assert.equal(changed.body.participation_mode,'in_person');
   const unchanged=await request('/api/people/'+id,'PATCH',{...base,participation_mode:'in_person'},admin);
   assert.equal(unchanged.status,200);
   assert.equal(unchanged.body.participation_mode,'in_person');
   const cleared=await request('/api/people/'+id,'PATCH',{...base,participation_mode:null},admin);
   assert.equal(cleared.status,200);
   assert.equal(cleared.body.participation_mode,null);
   for(const invalid of ['hybrid','',true,0,{},['remote']]){
    const edit=await request('/api/people/'+id,'PATCH',{...base,participation_mode:invalid},admin);
    assert.equal(edit.status,400,'reject invalid edit label '+JSON.stringify(invalid));
    const insert=await request('/api/people','POST',{...base,name:'Invalid '+JSON.stringify(invalid),participation_mode:invalid},admin);
    assert.equal(insert.status,400,'reject invalid create label '+JSON.stringify(invalid));
   }
   assert.equal((await database.query('SELECT participation_mode FROM people WHERE id=$1',[id])).rows[0].participation_mode,null);
   await initializeDatabase();
   assert.equal((await database.query('SELECT participation_mode FROM people WHERE id=$1',[id])).rows[0].participation_mode,null,
    'cleared labels stay cleared after schema initialization');
   assert.equal((await database.query('SELECT COUNT(*)::int AS n FROM people WHERE id=$1',[id])).rows[0].n,1,
    'removing a label must not delete its account');
  });
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});
