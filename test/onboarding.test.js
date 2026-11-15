'use strict';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='onboarding-isolated-cookie-signing-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
process.env.BOOTSTRAP_OWNER_PASSWORD_HASH='';
const crypto=require('node:crypto');
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const hashPassword=password=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(password,salt,64).toString('hex');};
process.env.VIEW_PASSWORD_HASH=hashPassword('LEADERSHIP_GATE');
process.env.OTHER_PASSWORD_HASH=hashPassword('OTHER_GATE');
let database;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){await database.exec(sql);return {rows:[],rowCount:0};}
 const r=await database.query(sql,params);return {...r,rowCount:r.affectedRows||r.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app,initializeDatabase}=require('../server');

test('admins invite, members self-activate, and inactive accounts lose access without losing work',async()=>{
 database=await PGlite.create();const server=app.listen(0);
 const base='http://127.0.0.1:'+server.address().port;
 const request=async(url,method='GET',body,cookie)=>{
  const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},
   body:body===undefined?undefined:JSON.stringify(body)});
  let result={};try{result=await r.json();}catch{}
  return {status:r.status,body:result,cookie:r.headers.get('set-cookie')?.split(';')[0]};
 };
 const gate=async(type)=>request('/api/login','POST',{entry_type:type,password:type==='other'?'OTHER_GATE':'LEADERSHIP_GATE'});
 try{
  await initializeDatabase();
  const adminHash=hashPassword('ADMIN_PASSWORD');
  await database.query(`INSERT INTO people(name,rank,roles,is_admin,portal_type,password_hash)
   VALUES('Test Admin','President',ARRAY['President'],TRUE,'leadership',$1),
   ('New Volunteer','Volunteer','{}',FALSE,'other',NULL)`,[adminHash]);
  const first=await gate('leadership');assert.equal(first.status,200);
  const admin=await request('/api/member','POST',{person_id:'1',password:'ADMIN_PASSWORD'},first.cookie);
  assert.equal(admin.status,200);
  const memberGate=await gate('other');assert.equal(memberGate.status,200);
  const initial=await request('/api/people-options','GET',undefined,memberGate.cookie);
  assert.deepEqual(initial.body.people.map(p=>p.name),['New Volunteer']);
  const noCode=await request('/api/activate','POST',{person_id:'2',code:'notvalid',password:'NEW_MEMBER_PASSWORD'},memberGate.cookie);
  assert.equal(noCode.status,400);
  assert.equal((await request('/api/people/2/activation','POST',{},memberGate.cookie)).status,401);
  const issued=await request('/api/people/2/activation','POST',{},admin.cookie);
  assert.equal(issued.status,201);
  assert.match(issued.body.code,/^[0-9]{6}$/);
  assert.ok(issued.body.expiresAt);
  const persisted=await database.query('SELECT activation_hash,activation_expires_at,password_hash FROM people WHERE id=2');
  assert.notEqual(persisted.rows[0].activation_hash,issued.body.code);
  assert.equal(persisted.rows[0].activation_hash,crypto.createHmac('sha256',process.env.SESSION_KEY).update(issued.body.code).digest('hex'));
  assert.equal(persisted.rows[0].password_hash,null);
  const wrong=await request('/api/activate','POST',{person_id:'2',code:'000000'===issued.body.code?'999999':'000000',password:'NEW_MEMBER_PASSWORD'},memberGate.cookie);
  assert.equal(wrong.status,401);
  const malformed=await request('/api/activate','POST',{person_id:'2',code:'12345',password:'NEW_MEMBER_PASSWORD'},memberGate.cookie);
  assert.equal(malformed.status,400);
  const wrongArea=await request('/api/activate','POST',{person_id:'2',code:issued.body.code,password:'NEW_MEMBER_PASSWORD'},first.cookie);
  assert.notEqual(wrongArea.status,200);
  const activated=await request('/api/activate','POST',{person_id:'2',code:issued.body.code,password:'NEW_MEMBER_PASSWORD'},memberGate.cookie);
  assert.equal(activated.status,200);
  assert.equal(activated.body.personName,'New Volunteer');
  assert.equal((await database.query('SELECT activation_hash FROM people WHERE id=2')).rows[0].activation_hash,null);
  const listing=await request('/api/overview','GET',undefined,activated.cookie);
  assert.equal(listing.status,200);
  assert.equal((await request('/api/people/2/activation','POST',{},admin.cookie)).status,409);
  const replayGate=await gate('other');
  const replay=await request('/api/activate','POST',{person_id:'2',code:issued.body.code,password:'NEW_MEMBER_PASSWORD'},replayGate.cookie);
  assert.equal(replay.status,401);
  // Keep previously issued 32-character invitations functional until expiry.
  const legacyCode=crypto.randomBytes(24).toString('base64url');
  const legacyDigest=crypto.createHash('sha256').update(legacyCode).digest('hex');
  await database.query(`INSERT INTO people(name,rank,roles,is_admin,portal_type,password_hash,activation_hash,activation_expires_at)
   VALUES('Legacy Volunteer','Volunteer','{}',FALSE,'other',NULL,$1,NOW()+INTERVAL '1 day')`,[legacyDigest]);
  const legacyGate=await gate('other');
  const legacy=await request('/api/activate','POST',{person_id:'3',code:legacyCode,password:'LEGACY_PASSWORD'},legacyGate.cookie);
  assert.equal(legacy.status,200,'Unexpired legacy invitation must still activate');
  assert.equal((await database.query('SELECT activation_hash FROM people WHERE id=3')).rows[0].activation_hash,null);
  await database.query('DELETE FROM people WHERE id=3');
  const task=await request('/api/tasks','POST',{person_id:'2',title:'Keep this assignment',status:'current',notes:''},admin.cookie);
  assert.equal(task.status,201);
  const suspended=await request('/api/people/2/active','PATCH',{active:false},admin.cookie);
  assert.equal(suspended.status,200);
  assert.equal((await request('/api/overview','GET',undefined,activated.cookie)).status,401);
  assert.equal((await database.query('SELECT COUNT(*)::int AS count FROM tasks WHERE person_id=2')).rows[0].count,1);
  assert.equal((await request('/api/people/1/active','PATCH',{active:false},admin.cookie)).status,400);
  const otherGate=await gate('other');
  assert.equal((await request('/api/people-options','GET',undefined,otherGate.cookie)).body.people.length,0);
  assert.equal((await request('/api/member','POST',{person_id:'2',password:'NEW_MEMBER_PASSWORD'},otherGate.cookie)).status,403);
  const overview=await request('/api/overview','GET',undefined,admin.cookie);
  assert.equal(overview.status,200);
  assert.equal(overview.body.people.find(p=>p.id==='2').is_active,false);
  assert.equal((await request('/api/people/2/active','PATCH',{active:true},admin.cookie)).status,200);
  const restoredGate=await gate('other');
  const restored=await request('/api/member','POST',{person_id:'2',password:'NEW_MEMBER_PASSWORD'},restoredGate.cookie);
  assert.equal(restored.status,200);
  assert.equal((await request('/api/overview','GET',undefined,restored.cookie)).status,200);
  assert.equal((await database.query('SELECT COUNT(*)::int AS count FROM tasks WHERE person_id=2')).rows[0].count,1);
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});
