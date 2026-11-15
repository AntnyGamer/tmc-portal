'use strict';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='isolated-portal-test-session-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
process.env.BOOTSTRAP_OWNER_PASSWORD_HASH='';
const crypto=require('node:crypto');
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const encoded=password=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(password,salt,64).toString('hex');};
process.env.VIEW_PASSWORD_HASH=encoded('LEADERSHIP_TEST');
process.env.OTHER_PASSWORD_HASH=encoded('OTHER_TEST');
let database;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){await database.exec(sql);return {rows:[],rowCount:0};}
 const r=await database.query(sql,params);return {...r,rowCount:r.affectedRows||r.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app,initializeDatabase}=require('../server');

test('Leadership and Other gates, migration preservation and server isolation',async t=>{
 database=await PGlite.create();
 const legacyHash=encoded('LEGACY_PERSONAL');
 await database.exec(`CREATE TABLE people(id BIGSERIAL PRIMARY KEY,name VARCHAR(100) NOT NULL,rank VARCHAR(100) NOT NULL,roles TEXT[] NOT NULL DEFAULT '{}',password_hash TEXT,credential_version INTEGER NOT NULL DEFAULT 1,is_admin BOOLEAN NOT NULL DEFAULT FALSE,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(name,rank));`);
 await database.query("INSERT INTO people(name,rank,roles,password_hash,is_admin) VALUES('Legacy Owner','President',ARRAY['President','Treasurer'],$1,TRUE),('Legacy Leader','Secretary',ARRAY['Secretary'],$1,FALSE)",[legacyHash]);
 const before=(await database.query('SELECT * FROM people ORDER BY id')).rows;
 const server=app.listen(0),base='http://127.0.0.1:'+server.address().port;
 async function request(url,method='GET',body,cookie){const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,body:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};}
 async function gate(area,password){return request('/api/login','POST',{entry_type:area,password});}
 async function login(area,id,password='LEGACY_PERSONAL'){const g=await gate(area,area==='leadership'?'LEADERSHIP_TEST':'OTHER_TEST');assert.equal(g.status,200);const r=await request('/api/member','POST',{person_id:id,password},g.cookie);assert.equal(r.status,200);return r.cookie;}
 let admin,leader,other,otherTwo,otherId,otherTwoId,ownTask,leadTask,repeatTask;
 const taskBody=(person_id,title)=>({person_id,title,status:'current',notes:'Private '+title});
 try{
  await t.test('legacy accounts, hashes and roles stay in Leadership; migration is repeatable',async()=>{
   assert.equal((await gate('leadership','LEADERSHIP_TEST')).status,200);
   const after=(await database.query('SELECT * FROM people ORDER BY id')).rows;
   assert.deepEqual(after.map(({portal_type,other_label,email_address,email_enabled,email_enabled_at,email_pending,email_verify_hash,email_verify_expires,email_verification_sent_at,email_prompt_dismissed_at,is_active,activation_hash,activation_expires_at,ui_preferences,...row})=>row),before);
   assert.ok(after.every(p=>p.portal_type==='leadership'&&p.other_label===null));
   await initializeDatabase();assert.deepEqual((await database.query('SELECT * FROM people ORDER BY id')).rows,after);
   assert.equal((await database.query('SELECT COUNT(*)::int AS n FROM person_role_assignments')).rows[0].n,3);
   admin=await login('leadership','1');leader=await login('leadership','2');
  });
  await t.test('only the selected shared password unlocks its area',async()=>{
   for(const area of ['leadership','other']){
    assert.equal((await gate(area,area==='leadership'?'OTHER_TEST':'LEADERSHIP_TEST')).status,401);
   }
   for(const area of ['member','volunteer','invalid'])assert.equal((await gate(area,'OTHER_TEST')).status,400);
   assert.equal((await request('/api/donation-log')).status,401);
   assert.equal((await request('/api/donation-sheet')).status,401);
   assert.equal((await request('/api/donation-sheet','PATCH',{address:'A1'})).status,401);
  });
  await t.test('admins create role-free Other accounts and manage both groups',async()=>{
   for(const [name,label] of [['Other One','member'],['Other Two','volunteer']]){
    const r=await request('/api/people','POST',{name,roles:[],portal_type:'other',other_label:label,password:'OTHER_PERSONAL',is_admin:false},admin);
    assert.equal(r.status,201);assert.deepEqual(r.body.roles,[]);assert.equal(r.body.other_label,label);
    if(!otherId)otherId=r.body.id;else otherTwoId=r.body.id;
   }
   other=await login('other',otherId,'OTHER_PERSONAL');otherTwo=await login('other',otherTwoId,'OTHER_PERSONAL');
   const all=await request('/api/overview','GET',undefined,admin);assert.equal(all.body.people.length,4);
   assert.deepEqual(all.body.people.filter(p=>p.portal_type==='other').map(p=>p.other_label).sort(),['member','volunteer']);
   assert.equal((await request('/api/donation-log','GET',undefined,admin)).status,200);
   for(const [person,title] of [[otherId,'Other private'],['2','Leadership private']]){
    const r=await request('/api/tasks','POST',taskBody(person,title),admin);assert.equal(r.status,201);
    if(person===otherId)ownTask=r.body.id;else leadTask=r.body.id;
   }
   const r=await request('/api/tasks','POST',{...taskBody('2','Leadership cycle'),goal_count:4,repeat_days:7},admin);assert.equal(r.status,201);repeatTask=r.body.id;
   await database.query("UPDATE tasks SET cycle_started_at=NOW()-INTERVAL '8 days',repeat_at=NOW()-INTERVAL '1 day',progress_count=3 WHERE id=$1",[repeatTask]);
  });
  await t.test('gates list only their people and reject cross-area personal sign-in',async()=>{
   for(const [area,allowed,denied] of [['leadership',['1','2'],otherId],['other',[otherId,otherTwoId],'1']]){
    const g=await gate(area,area==='leadership'?'LEADERSHIP_TEST':'OTHER_TEST');
    const options=await request('/api/people-options','GET',undefined,g.cookie);assert.deepEqual(options.body.people.map(p=>p.id).sort(),allowed.sort());
    assert.equal((await request('/api/member','POST',{person_id:denied,password:'LEGACY_PERSONAL'},g.cookie)).status,403);
    assert.equal((await request('/api/overview','GET',undefined,g.cookie)).status,401);
    assert.equal((await request('/api/donation-sheet','GET',undefined,g.cookie)).status,401);
    assert.equal((await request('/api/donation-sheet','PATCH',{},g.cookie)).status,401);
   }
   assert.equal((await request('/api/member','POST',{person_id:'1',password:'LEGACY_PERSONAL'},other)).status,403);
  });
  await t.test('both overview variants and task history enforce group scope',async()=>{
   for(const [cookie,ids,hidden] of [[other,[otherId,otherTwoId],leadTask],[leader,['1','2'],ownTask]]){
    for(const endpoint of ['/api/overview','/api/overview?active=1']){
     const r=await request(endpoint,'GET',undefined,cookie);assert.equal(r.status,200);
     assert.deepEqual(r.body.people.map(p=>p.id).sort(),ids.sort());assert.ok(r.body.tasks.every(task=>ids.includes(task.person_id)));
    }
    assert.equal((await request(`/api/tasks/${hidden}/history`,'GET',undefined,cookie)).status,404);
   }
   // Other reads did not advance a Leadership cycle; a Leadership read did.
   const history=await request(`/api/tasks/${repeatTask}/history`,'GET',undefined,leader);assert.equal(history.body.cycles.length,1);assert.equal(history.body.cycles[0].progress_count,3);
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
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});

test('adding Other labels does not rewrite existing account records',async()=>{
 database=await PGlite.create();
 try{
  await database.exec(`CREATE TABLE people(id BIGSERIAL PRIMARY KEY,name VARCHAR(100) NOT NULL,rank VARCHAR(100) NOT NULL,roles TEXT[] NOT NULL DEFAULT '{}',portal_type VARCHAR(12) NOT NULL DEFAULT 'leadership',password_hash TEXT,credential_version INTEGER NOT NULL DEFAULT 1,is_admin BOOLEAN NOT NULL DEFAULT FALSE,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),UNIQUE(name,rank));
   INSERT INTO people(name,rank,portal_type) VALUES('Current Other','Other','other'),('Current Leader','Leadership','leadership');`);
  const before=(await database.query('SELECT id,name,rank,roles,portal_type,credential_version FROM people ORDER BY id')).rows;
  await initializeDatabase();
  const after=(await database.query('SELECT id,name,rank,roles,portal_type,credential_version FROM people ORDER BY id')).rows;
  assert.deepEqual(after,before);
  assert.deepEqual((await database.query('SELECT other_label FROM people ORDER BY id')).rows,[{other_label:null},{other_label:null}]);
  await initializeDatabase();
  assert.deepEqual((await database.query('SELECT id,name,rank,roles,portal_type,credential_version FROM people ORDER BY id')).rows,before);
 }finally{await database.close();}
});

test('unfinished member/volunteer schema upgrades once without losing people or assignments',async()=>{
 database=await PGlite.create();
 try{
  await database.exec(`CREATE TABLE people(id BIGSERIAL PRIMARY KEY,name VARCHAR(100) NOT NULL,rank VARCHAR(100) NOT NULL,roles TEXT[] NOT NULL DEFAULT '{}',portal_type VARCHAR(12) NOT NULL DEFAULT 'member' CHECK(portal_type IN ('member','volunteer')),credential_version INTEGER NOT NULL DEFAULT 1);
   INSERT INTO people(name,rank,roles,portal_type) VALUES('Old Leader','President',ARRAY['President'],'member'),('New Member','Member','{}','member'),('New Volunteer','Volunteer','{}','volunteer'),('Volunteer Role Holder','Secretary',ARRAY['Secretary'],'volunteer');`);
  await initializeDatabase();
  const people=(await database.query('SELECT id,name,roles,portal_type,other_label,credential_version FROM people ORDER BY id')).rows;
  assert.deepEqual(people.map(p=>p.portal_type),['leadership','other','other','leadership']);
  assert.deepEqual(people.map(p=>p.other_label),[null,null,null,null]);
  assert.deepEqual(people.map(p=>p.credential_version),[2,2,2,2]);
  assert.deepEqual(people.map(p=>p.roles),[['President'],[],[],['Secretary']]);
  await initializeDatabase();assert.deepEqual((await database.query('SELECT id,name,roles,portal_type,other_label,credential_version FROM people ORDER BY id')).rows,people);
 }finally{await database.close();}
});
