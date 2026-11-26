'use strict';
// Runs the application SQL against an isolated PostgreSQL engine in WebAssembly.
// This does not connect to the production database.
process.env.NODE_ENV='test';
process.env.SESSION_KEY='database-integration-test-session-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
const {test}=require('node:test');
const assert=require('node:assert/strict');
let database;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){
  await database.exec(sql);return {rows:[],rowCount:0};
 }
 const result=await database.query(sql,params);
 return {...result,rowCount:result.affectedRows||result.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app,encodePassword,sign,unsign}=require('../server');

test('database initialization, session rotation, admin transactions and archive cursors execute in PostgreSQL',async()=>{
 database=await PGlite.create();const server=app.listen(0);
 const base='http://127.0.0.1:'+server.address().port;
 async function request(url,{method='GET',body,cookie}={}){
  const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
 }
 try{
  assert.equal((await request('/api/people-options?entry_type=leadership')).status,200);
  const indexes=(await database.query("SELECT indexname FROM pg_indexes WHERE schemaname='public' AND tablename='activity_log'")).rows.map(row=>row.indexname);
  assert.ok(indexes.includes('activity_log_pkey'),'Primary key supplies ID ordering');
  assert.ok(indexes.includes('activity_log_chronological'),'Timestamp ordering remains indexed');
  assert.ok(!indexes.includes('activity_log_recent'),'Duplicate ID index is removed');

  const ownerHash=await encodePassword('INTEGRATION_OWNER');
  await database.query("INSERT INTO people(name,rank,roles,password_hash,is_admin) VALUES('Test Owner','President',ARRAY['President'],$1,TRUE)",[ownerHash]);
  const owner=await request('/api/member',{method:'POST',body:{entry_type:'leadership',person_id:'1',password:'INTEGRATION_OWNER'}});assert.equal(owner.status,200);assert.equal(owner.body.admin,true);
  assert.equal((await request('/api/session')).body.stage,'locked');
  assert.equal((await request('/api/settings')).status,401);
  const ownerSession=unsign(owner.cookie.slice('tmc_session='.length));
  const now=Date.now(),week=7*24*60*60_000;
  const legacyExpiry=now+8*60*60_000;
  const legacyCookie='tmc_session='+sign({...ownerSession,exp:legacyExpiry});
  await database.query('UPDATE portal_sessions SET expires_at=$2 WHERE id=$1',[ownerSession.sid,new Date(legacyExpiry)]);
  const renewed=await request('/api/session',{cookie:legacyCookie});
  assert.equal(renewed.body.stage,'admin');
  const renewedSession=unsign(renewed.cookie.slice('tmc_session='.length));
  assert.equal(renewedSession.sid,ownerSession.sid);
  assert.ok(renewedSession.exp>=now+week&&renewedSession.exp<=Date.now()+week);
  const stored=await database.query('SELECT expires_at FROM portal_sessions WHERE id=$1',[ownerSession.sid]);
  assert.equal(stored.rows[0].expires_at.getTime(),renewedSession.exp);
  assert.equal((await request('/api/session',{cookie:renewed.cookie})).cookie,undefined,'fresh cookies are not reissued');
  await database.query('UPDATE portal_sessions SET expires_at=NOW()-INTERVAL \'1 minute\' WHERE id=$1',[ownerSession.sid]);
  assert.equal((await request('/api/session',{cookie:legacyCookie})).body.stage,'locked','an expired database session cannot renew');
  await database.query('UPDATE portal_sessions SET expires_at=$2 WHERE id=$1',[ownerSession.sid,new Date(renewedSession.exp)]);
  const firstSettings=await request('/api/settings',{cookie:owner.cookie});
  assert.deepEqual(firstSettings.body.preferences,{appearance:'light',timeFormat:'12h',dateFormat:'short',timeZone:'auto'});
  for(const invalid of [{appearance:'neon',timeFormat:'24h',dateFormat:'iso'}, {appearance:'dark',timeFormat:'24h',dateFormat:'iso',is_admin:true}, {appearance:'system',timeFormat:'24h',dateFormat:'iso',timeZone:'Invalid/Zone'}, {appearance:'system',timeFormat:'24h',dateFormat:'iso',timeZone:'+05:00'}]){
   assert.equal((await request('/api/settings',{method:'PATCH',body:invalid,cookie:owner.cookie})).status,400);
  }
  const chosen={appearance:'dark',timeFormat:'24h',dateFormat:'dmy',timeZone:'America/New_York'};
  const system=await request('/api/settings',{method:'PATCH',body:{...chosen,appearance:'system'},cookie:owner.cookie});
  assert.equal(system.status,200);assert.equal(system.body.preferences.appearance,'system');
  const legacy=await request('/api/settings',{method:'PATCH',body:{appearance:'dark',timeFormat:'24h',dateFormat:'dmy'},cookie:owner.cookie});
  assert.deepEqual(legacy.body.preferences,chosen);
  // Non-object stored preferences already read as defaults; saving must repair them.
  for(const malformed of ['null','[]','42','"legacy"']){
   await database.query('UPDATE people SET ui_preferences=$2::jsonb WHERE id=$1',[1,malformed]);
   assert.deepEqual((await request('/api/settings',{cookie:owner.cookie})).body.preferences,firstSettings.body.preferences);
   const repaired=await request('/api/settings',{method:'PATCH',body:chosen,cookie:owner.cookie});
   assert.equal(repaired.status,200);assert.deepEqual(repaired.body.preferences,chosen);
   assert.deepEqual((await database.query('SELECT ui_preferences FROM people WHERE id=1')).rows[0].ui_preferences,chosen);
  }
  const changedSettings=await request('/api/settings',{method:'PATCH',body:chosen,cookie:owner.cookie});
  assert.equal(changedSettings.status,200);
  assert.deepEqual(changedSettings.body.preferences,chosen);
  assert.deepEqual((await request('/api/settings',{cookie:owner.cookie})).body.preferences,chosen);
  assert.equal((await request('/api/account/deactivate',{method:'POST',body:{password:'INCORRECT_PASSWORD',confirm:'DEACTIVATE'},cookie:owner.cookie})).status,403);
  assert.equal((await request('/api/account/deactivate',{method:'POST',body:{password:'INTEGRATION_OWNER',confirm:'no'},cookie:owner.cookie})).status,400);
  const lastAdmin=await request('/api/account/deactivate',{method:'POST',body:{password:'INTEGRATION_OWNER',confirm:'DEACTIVATE'},cookie:owner.cookie});
  assert.equal(lastAdmin.status,409,'Last active administrator must remain');
  const placeholder=await request('/api/people',{method:'POST',body:{name:'Pending Admin',roles:['Secretary'],is_admin:true},cookie:owner.cookie});assert.equal(placeholder.status,201);
  const occupied=await request('/api/people',{method:'POST',body:{name:'Not Allowed',roles:['Secretary','Treasurer'],is_admin:false},cookie:owner.cookie});
  assert.equal(occupied.status,409);assert.match(occupied.body.error,/Secretary.*Pending Admin/);
  const occupiedEdit=await request('/api/people/1',{method:'PATCH',body:{name:'Test Owner',roles:['President','Secretary'],is_admin:true},cookie:owner.cookie});
  assert.equal(occupiedEdit.status,409);
  // Database enforces uniqueness even for direct writes that bypass HTTP validation.
  await assert.rejects(database.query("INSERT INTO people(name,rank,roles) VALUES('Direct Dup','President',ARRAY['President'])"),error=>error.code==='23505');
  const duplicate=await request('/api/people',{method:'POST',body:{name:'pending admin',roles:['Treasurer'],is_admin:false},cookie:owner.cookie});assert.equal(duplicate.status,409);
  const blocked=await request('/api/people/1',{method:'PATCH',body:{name:'Test Owner',roles:['President'],is_admin:false},cookie:owner.cookie});assert.equal(blocked.status,400);
  const created=await request('/api/tasks',{method:'POST',body:{person_id:'1',title:'Integration task',notes:'Synthetic notes',status:'current',due_date:'2026-11-30'},cookie:owner.cookie});assert.equal(created.status,201);
  const done=await request(`/api/tasks/${created.body.id}/complete`,{method:'POST',cookie:owner.cookie});assert.equal(done.status,200);
  await database.exec("INSERT INTO tasks(person_id,title,status,completed_at) SELECT 1,'Synthetic archive '||i,'completed','2026-11-14T01:00:00.999000Z'::timestamptz+i*interval '1 microsecond' FROM generate_series(1,53) AS i");
  const overview=await request('/api/overview?active=1',{cookie:owner.cookie});assert.equal(overview.status,200);assert.equal(overview.body.tasks.length,0);
  const first=await request('/api/archive',{cookie:owner.cookie});assert.equal(first.status,200);assert.equal(first.body.tasks.length,50);assert.ok(first.body.nextCursor);
  const decoded=JSON.parse(Buffer.from(first.body.nextCursor,'base64url').toString('utf8'));assert.match(decoded.at,/\.\d{6}Z$/);
  const second=await request('/api/archive?before='+first.body.nextCursor,{cookie:owner.cookie});assert.equal(second.status,200);assert.equal(second.body.tasks.length,4);assert.equal(second.body.nextCursor,null);
  assert.equal(new Set([...first.body.tasks,...second.body.tasks].map(t=>t.id)).size,54);
  const activated=await request('/api/people/'+placeholder.body.id,{method:'PATCH',body:{name:'Pending Admin',roles:['Secretary'],is_admin:true,password:'INTEGRATION_OTHER'},cookie:owner.cookie});assert.equal(activated.status,200);
  // An inactive administrator cannot stand in for the last usable admin.
  const paused=await request('/api/people/'+placeholder.body.id+'/active',{method:'PATCH',body:{active:false},cookie:owner.cookie});
  assert.equal(paused.status,200);
  const unsafeDemotion=await request('/api/people/1',{method:'PATCH',
   body:{name:'Test Owner',roles:['President'],is_admin:false},cookie:owner.cookie});
  assert.equal(unsafeDemotion.status,400,'An inactive admin does not count as a usable replacement');
  assert.match(unsafeDemotion.body.error,/active administrator/i);
  const resumed=await request('/api/people/'+placeholder.body.id+'/active',{method:'PATCH',body:{active:true},cookie:owner.cookie});
  assert.equal(resumed.status,200);
  // An administrator can delete a different administrator without a second
  // last-admin query: the authenticated requester remains active and passworded.
  const temporary=await request('/api/people',{method:'POST',body:{
   name:'Temporary Admin',roles:['Treasurer'],is_admin:true,password:'TEMPORARY_ADMIN_PASSWORD'
  },cookie:owner.cookie});
  assert.equal(temporary.status,201);
  assert.equal((await request('/api/people/1',{method:'DELETE',cookie:owner.cookie})).status,400,
   'The currently logged-in administrator cannot delete their own account');
  const removed=await request('/api/people/'+temporary.body.id,{method:'DELETE',cookie:owner.cookie});
  assert.equal(removed.status,200);
  const usableAdmins=await database.query('SELECT COUNT(*)::int AS count FROM people WHERE is_admin=TRUE AND is_active=TRUE AND password_hash IS NOT NULL');
  assert.equal(usableAdmins.rows[0].count,2,'Deleting another admin retains the owner and pending admin');
  // A secondary active administrator may self-deactivate because the owner remains available.
  const selfRemoval=await request('/api/people',{method:'POST',body:{
   name:'Departing Admin',roles:[],is_admin:true,password:'DEPARTING_ADMIN_PASSWORD'
  },cookie:owner.cookie});
  assert.equal(selfRemoval.status,201);
  const departingLogin=await request('/api/member',{method:'POST',body:{
   entry_type:'leadership',person_id:selfRemoval.body.id,password:'DEPARTING_ADMIN_PASSWORD'
  }});
  assert.equal(departingLogin.status,200);
  assert.equal(departingLogin.body.admin,true);
  const departed=await request('/api/account/deactivate',{method:'POST',body:{
   confirm:'DEACTIVATE',password:'DEPARTING_ADMIN_PASSWORD'
  },cookie:departingLogin.cookie});
  assert.equal(departed.status,200,'Admin may self-deactivate when an active replacement exists');
  assert.equal((await request('/api/overview',{cookie:departingLogin.cookie})).status,401);
  // Roles can be transferred, but only after their previous owner releases them.
  const released=await request('/api/people/1',{method:'PATCH',body:{name:'Test Owner',roles:['Treasurer'],is_admin:true},cookie:owner.cookie});
  assert.equal(released.status,200);
  const transferred=await request('/api/people/'+placeholder.body.id,{method:'PATCH',body:{name:'Pending Admin',roles:['President','Secretary'],is_admin:true},cookie:owner.cookie});
  assert.equal(transferred.status,200);assert.deepEqual(transferred.body.roles,['President','Secretary']);
  const roleOwner=await database.query("SELECT person_id FROM person_role_assignments WHERE role='President'");
  assert.equal(String(roleOwner.rows[0].person_id),placeholder.body.id);
  await assert.rejects(database.query("UPDATE people SET roles=ARRAY['President'] WHERE id=1"),error=>error.code==='23505');
  const demoted=await request('/api/people/1',{method:'PATCH',body:{name:'Test Owner',roles:['Treasurer'],is_admin:false},cookie:owner.cookie});assert.equal(demoted.status,200);
  assert.equal((await request('/api/overview',{cookie:owner.cookie})).status,401);
  assert.equal((await request('/api/overview',{cookie:renewed.cookie})).status,401,'a renewed cookie is revoked by permission changes');
  let member=await request('/api/member',{method:'POST',body:{entry_type:'leadership',person_id:'1',password:'INTEGRATION_OWNER'}});assert.equal(member.status,200);assert.equal(member.body.admin,false);
  assert.deepEqual((await request('/api/settings',{cookie:member.cookie})).body.preferences,
   chosen,'preferences survive account permission changes');
  const passwordRoute='/api/account/password',newPassword='INTEGRATION_NEW_PASSWORD';
  assert.equal((await request(passwordRoute,{method:'POST',body:{currentPassword:'INTEGRATION_OWNER',newPassword}})).status,401);
  const secondDevice=await request('/api/member',{method:'POST',body:{entry_type:'leadership',person_id:'1',password:'INTEGRATION_OWNER'}});
  assert.equal(secondDevice.status,200);
  for(const body of [{currentPassword:'INTEGRATION_OWNER',newPassword:'short'},{currentPassword:'INTEGRATION_OWNER',newPassword:'INTEGRATION_OWNER'}]){
   assert.equal((await request(passwordRoute,{method:'POST',body,cookie:member.cookie})).status,400);
  }
  assert.equal((await request(passwordRoute,{method:'POST',body:{currentPassword:'WRONG_PASSWORD',newPassword},cookie:member.cookie})).status,403);
  await database.query("UPDATE people SET email_address='member@example.test',email_enabled=TRUE WHERE id=1");
  await database.query("INSERT INTO web_push_subscriptions(person_id,endpoint) VALUES(1,'https://push.example.test/one'),($1,'https://push.example.test/two')",[placeholder.body.id]);
  const changed=await request(passwordRoute,{method:'POST',body:{currentPassword:'INTEGRATION_OWNER',newPassword},cookie:member.cookie});
  assert.equal(changed.status,200);assert.equal(changed.body.ok,true);assert.equal(changed.cookie,'tmc_session=');
  assert.deepEqual((await database.query('SELECT endpoint FROM web_push_subscriptions ORDER BY endpoint')).rows,[{endpoint:'https://push.example.test/two'}]);
  assert.deepEqual((await database.query('SELECT email_address,email_enabled FROM people WHERE id=1')).rows,[{email_address:'member@example.test',email_enabled:true}]);
  for(const cookie of [member.cookie,secondDevice.cookie])assert.equal((await request('/api/overview',{cookie})).status,401);
  assert.equal((await request('/api/member',{method:'POST',body:{entry_type:'leadership',person_id:'1',password:'INTEGRATION_OWNER'}})).status,401);
  member=await request('/api/member',{method:'POST',body:{entry_type:'leadership',person_id:'1',password:newPassword}});
  assert.equal(member.status,200);assert.equal(member.body.admin,false);
  assert.deepEqual((await request('/api/settings',{cookie:member.cookie})).body.preferences,chosen);
  const audit=await database.query("SELECT detail FROM activity_log WHERE actor_id=1 AND action='person_edited' ORDER BY id DESC LIMIT 1");
  assert.equal(audit.rows[0].detail,'Personal password changed');
  for(let i=0;i<10;i++)assert.equal((await request(passwordRoute,{method:'POST',body:{currentPassword:'WRONG_PASSWORD',newPassword:'ANOTHER_PASSWORD'},cookie:member.cookie})).status,403);
  assert.equal((await request(passwordRoute,{method:'POST',body:{currentPassword:newPassword,newPassword:'ANOTHER_PASSWORD'},cookie:member.cookie})).status,429);
  const selfDeactivate=await request('/api/account/deactivate',{method:'POST',body:{password:newPassword,confirm:'DEACTIVATE'},cookie:member.cookie});
  assert.equal(selfDeactivate.status,200);
  assert.equal(selfDeactivate.body.ok,true);
  assert.equal((await request('/api/overview',{cookie:member.cookie})).status,401);
  const disabled=await database.query('SELECT is_active,is_admin,ui_preferences FROM people WHERE id=1');
  assert.equal(disabled.rows[0].is_active,false);
  assert.deepEqual(disabled.rows[0].ui_preferences,chosen);
  const denied=await request('/api/member',{method:'POST',body:{entry_type:'leadership',person_id:'1',password:'INTEGRATION_OWNER'}});
  assert.equal(denied.status,403,'deactivated users cannot sign back in');
  const retained=await database.query('SELECT COUNT(*)::int AS count FROM tasks WHERE person_id=1');
  assert.ok(retained.rows[0].count>0,'deactivation retains the user\'s work history');
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});
