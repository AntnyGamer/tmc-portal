'use strict';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='onboarding-isolated-cookie-signing-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
const crypto=require('node:crypto');
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const hashPassword=password=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(password,salt,64).toString('hex');};
let database;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){await database.exec(sql);return {rows:[],rowCount:0};}
 const r=await database.query(sql,params);return {...r,rowCount:r.affectedRows||r.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app,initializeDatabase}=require('../server');
const {generateKeys}=require('../src/notifications/push-alerts');

test('admins invite, members self-activate, and inactive accounts lose access without losing work',async()=>{
 database=await PGlite.create();const server=app.listen(0);
 const base='http://127.0.0.1:'+server.address().port;
 const request=async(url,method='GET',body,cookie,forwarded)=>{
  const r=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{}),
   ...(forwarded?{'X-Forwarded-For':forwarded}:{})},
   body:body===undefined?undefined:JSON.stringify(body)});
  let result={};try{result=await r.json();}catch{}
  return {status:r.status,body:result,cookie:r.headers.get('set-cookie')?.split(';')[0]};
 };
 const volunteerSignIn=()=>request('/api/member','POST',{entry_type:'other',person_id:'2',password:'NEW_MEMBER_PASSWORD'});
 const activate=(code,area='other')=>request('/api/activate','POST',{entry_type:area,person_id:'2',code,password:'NEW_MEMBER_PASSWORD'});
 try{
  await initializeDatabase();
  await database.query('ALTER TABLE people ADD CONSTRAINT people_name_rank_key UNIQUE(name,rank)');
  await initializeDatabase();
  const adminHash=hashPassword('ADMIN_PASSWORD');
  await database.query(`INSERT INTO people(name,rank,roles,is_admin,portal_type,password_hash)
   VALUES('Test Admin','President',ARRAY['President'],TRUE,'leadership',$1),
   ('New Volunteer','Volunteer','{}',FALSE,'other',NULL)`,[adminHash]);
  const admin=await request('/api/member','POST',{entry_type:'leadership',person_id:'1',password:'ADMIN_PASSWORD'});
  assert.equal(admin.status,200);
  const initial=await request('/api/people-options?entry_type=other');
  assert.deepEqual(initial.body.people,[{id:'2',name:'New Volunteer'}]);
  const noCode=await activate('notvalid');
  assert.equal(noCode.status,400);
  assert.equal((await request('/api/people/2/activation','POST',{})).status,401);
  const issued=await request('/api/people/2/activation','POST',{},admin.cookie);
  assert.equal(issued.status,201);
  assert.match(issued.body.code,/^[0-9]{6}$/);
  assert.ok(issued.body.expiresAt);
  assert.ok(Date.parse(issued.body.expiresAt)-Date.now()<=24*60*60_000);
  assert.ok(Date.parse(issued.body.expiresAt)-Date.now()>23*60*60_000);
  const persisted=await database.query('SELECT activation_hash,activation_expires_at,password_hash FROM people WHERE id=2');
  assert.notEqual(persisted.rows[0].activation_hash,issued.body.code);
  assert.equal(persisted.rows[0].activation_hash,crypto.createHmac('sha256',process.env.SESSION_KEY).update(issued.body.code).digest('hex'));
  assert.equal(persisted.rows[0].password_hash,null);
  const wrong=await activate('000000'===issued.body.code?'999999':'000000');
  assert.equal(wrong.status,401);
  const malformed=await activate('12345');
  assert.equal(malformed.status,400);
  const wrongArea=await activate(issued.body.code,'leadership');
  assert.equal(wrongArea.status,401);
  const activated=await activate(issued.body.code);
  const digest=code=>crypto.createHmac('sha256',process.env.SESSION_KEY).update(code).digest('hex');
  const {rows:[first,second]}=await database.query(`INSERT INTO people(name,rank,portal_type,other_label,email_address,activation_hash,activation_expires_at)
   VALUES('Shared Name','Other','other','member',$1,$2,NOW()+INTERVAL '1 hour'),
         ('Shared Name','Other','other','member',$3,$4,NOW()+INTERVAL '1 hour') RETURNING id::text`,
  ['member-intake@example.invalid',digest('654321'),'another-intake@example.invalid',digest('456789')]);
  await database.query(`INSERT INTO membership_applications(id,email,details,status,person_id,verify_expires_at)
   VALUES($1,$2,'{}','approved',$3,NOW()),($4,$5,'{}','approved',$6,NOW())`,
  [crypto.randomUUID(),'member-intake@example.invalid',first.id,crypto.randomUUID(),'another-intake@example.invalid',second.id]);
  const publicNames=await request('/api/people-options?entry_type=other');
  assert.deepEqual(publicNames.body.people.filter(person=>person.name==='Shared Name'),
   [{id:first.id,name:'Shared Name'},{id:second.id,name:'Shared Name'}]);
  const intakeActivation={entry_type:'other',code:'654321',password:'TMC_INTAKE_PASSWORD'};
  const activateIntake=identity=>request('/api/activate','POST',{...intakeActivation,...identity},undefined,'192.0.2.31');
  assert.equal((await activateIntake({email:'member-intake@example.invalid'})).status,400);
  assert.equal((await activateIntake({name:'Shared Name'})).status,401);
  assert.equal((await activateIntake({name:'Shared Name',account_number:second.id})).status,401);
  const intakeMember=await activateIntake({name:' shared NAME ',account_number:first.id});
  assert.equal(intakeMember.status,200);
  assert.equal(intakeMember.body.personId,first.id);
  assert.equal((await activateIntake({person_id:first.id})).status,401);
  const intakeSignIn=await request('/api/member','POST',{entry_type:'other',name:'Shared Name',account_number:first.id,password:intakeActivation.password});
  assert.equal(intakeSignIn.status,200);
  const otherIntake=await activateIntake({person_id:second.id,code:'456789',password:'OTHER_INTAKE_PASSWORD'});
  assert.equal(otherIntake.status,200);
  assert.equal(otherIntake.body.personId,second.id);
  assert.equal(activated.status,200);
  assert.equal(activated.body.personName,'New Volunteer');
  assert.equal((await request('/api/settings/tour','PATCH',{step:'events'})).status,401);
  assert.equal((await request('/api/settings/tour','PATCH',{step:'unknown'},activated.cookie)).status,400);
  assert.equal((await request('/api/settings/tour','PATCH',{step:'events'},activated.cookie)).body.step,'events');
  const secondDevice=await volunteerSignIn();
  assert.equal((await request('/api/settings','GET',undefined,secondDevice.cookie)).body.portalTour,'events');
  assert.equal((await request('/api/settings/tour','PATCH',{step:'install'},activated.cookie)).body.step,'install');
  assert.equal((await request('/api/settings','GET',undefined,secondDevice.cookie)).body.portalTour,'install');
  assert.equal((await request('/api/settings','PATCH',{appearance:'dark',timeFormat:'24h',dateFormat:'short'},secondDevice.cookie)).status,200);
  assert.equal((await request('/api/settings/tour','PATCH',{step:'complete'},activated.cookie)).body.step,'complete');
  assert.equal((await request('/api/settings/tour','PATCH',{step:'tasks'},secondDevice.cookie)).body.step,'complete');
  const settings=(await request('/api/settings','GET',undefined,secondDevice.cookie)).body;
  assert.equal(settings.portalTour,'complete');assert.equal(settings.preferences.appearance,'dark');
  assert.equal((await request('/api/settings','GET',undefined,admin.cookie)).body.portalTour,undefined);
  assert.equal((await database.query('SELECT activation_hash FROM people WHERE id=2')).rows[0].activation_hash,null);
  assert.ok((await request('/api/people-options?entry_type=other')).body.people.some(person=>person.id==='2'));
  const listing=await request('/api/overview','GET',undefined,activated.cookie);
  assert.equal(listing.status,200);
  assert.equal((await request('/api/people/2/activation','POST',{},admin.cookie)).status,409);
  const replay=await activate(issued.body.code);
  assert.equal(replay.status,401);
  const task=await request('/api/tasks','POST',{person_id:'2',title:'Keep this assignment',status:'current',notes:''},admin.cookie);
  assert.equal(task.status,201);
  const suspended=await request('/api/people/2/active','PATCH',{active:false},admin.cookie);
  assert.equal(suspended.status,200);
  assert.equal((await request('/api/overview','GET',undefined,activated.cookie)).status,401);
  assert.equal((await database.query('SELECT COUNT(*)::int AS count FROM tasks WHERE person_id=2')).rows[0].count,1);
  assert.equal((await request('/api/people/1/active','PATCH',{active:false},admin.cookie)).status,400);
  assert.ok((await request('/api/people-options?entry_type=other')).body.people.every(person=>person.id!=='2'));
  assert.equal((await volunteerSignIn()).status,403);
  const overview=await request('/api/overview','GET',undefined,admin.cookie);
  assert.equal(overview.status,200);
  assert.equal(overview.body.people.find(p=>p.id==='2').is_active,false);
  assert.equal((await request('/api/people/2/active','PATCH',{active:true},admin.cookie)).status,200);
  const restored=await volunteerSignIn();
  assert.equal(restored.status,200);
  assert.equal((await request('/api/overview','GET',undefined,restored.cookie)).status,200);
  assert.equal((await database.query('SELECT COUNT(*)::int AS count FROM tasks WHERE person_id=2')).rows[0].count,1);
  for(let n=0;n<4;n++){
   const denied=await activate('123456');
   assert.equal(denied.status,401);
  }
  const limited=await activate('123456');
  assert.equal(limited.status,429,'The sixth activation guess is blocked after five attempts');
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});

test('push enrollment keeps the five-device limit and rechecks revoked sessions',async t=>{
 database=await PGlite.create();
 const server=app.listen(0);
 t.after(async()=>{await new Promise(resolve=>server.close(resolve));await database.close();});
 const originalQuery=pg.Pool.prototype.query,originalConnect=pg.Pool.prototype.connect;
 const keys=generateKeys();
 const previousKeys=[process.env.VAPID_PUBLIC_KEY,process.env.VAPID_PRIVATE_KEY];
 process.env.VAPID_PUBLIC_KEY=keys.publicKey;
 process.env.VAPID_PRIVATE_KEY=keys.privateKey;
 t.after(()=>{
  pg.Pool.prototype.query=originalQuery;pg.Pool.prototype.connect=originalConnect;
  for(const [name,value] of [['VAPID_PUBLIC_KEY',previousKeys[0]],['VAPID_PRIVATE_KEY',previousKeys[1]]]){
   if(value===undefined)delete process.env[name];
   else process.env[name]=value;
  }
 });
 await initializeDatabase();
 await database.query("INSERT INTO people(name,rank,roles,password_hash) VALUES('Device Member','Secretary',ARRAY['Secretary'],$1)",
  [hashPassword('DEVICE_MEMBER_PASSWORD')]);
 const base='http://127.0.0.1:'+server.address().port;
 const request=(url,body,cookie)=>fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:JSON.stringify(body)});
 const login=await request('/api/member',{entry_type:'leadership',person_id:'1',password:'DEVICE_MEMBER_PASSWORD'});
 assert.equal(login.status,200);
 const cookie=login.headers.get('set-cookie').split(';')[0];
 const endpoint=id=>'https://fcm.googleapis.com/fcm/send/test-device-'+id;
 const enroll=id=>request('/api/push/subscription',{endpoint:endpoint(id),tasksEnabled:true,announcementsEnabled:false},cookie);
 for(let i=1;i<=4;i++)assert.equal((await enroll(i)).status,200);

 // A read on the pool outside a transaction can observe the same count twice.
 let unsafeReads=0,openGate;
 const gate=new Promise(resolve=>{openGate=resolve;});
 pg.Pool.prototype.query=async function(sql,params){
  const result=await originalQuery.call(this,sql,params);
  if(sql.includes('SELECT COUNT(*)::int AS count FROM web_push_subscriptions')){
   if(++unsafeReads===2)openGate();
   await gate;
  }
  return result;
 };
 // PGlite has one connection. Queue transaction clients while allowing pool
 // queries to interleave so the old count-then-insert path can fail this test.
 let pending=Promise.resolve(),revokeBeforeWrite=false;
 pg.Pool.prototype.connect=async function(){
  const previous=pending;
  let release;
  pending=new Promise(resolve=>{release=resolve;});
  await previous;
  if(revokeBeforeWrite)await database.query('DELETE FROM portal_sessions WHERE person_id=1');
  return {query:originalQuery.bind(this),release};
 };
 const results=await Promise.all([enroll(5),enroll(6)]);
 assert.deepEqual(results.map(result=>result.status).sort(),[200,400]);
 assert.equal(unsafeReads,0);
 const updated=await enroll(1);
 assert.equal(updated.status,200);
 revokeBeforeWrite=true;
 assert.equal((await enroll(1)).status,401);
 const {rows:[count]}=await database.query('SELECT COUNT(*)::int AS count FROM web_push_subscriptions');
 assert.equal(count.count,5);
});
