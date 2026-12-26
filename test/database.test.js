'use strict';
process.env.TMC_OWNER_PERSON_ID='1';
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
const {app,encodePassword,sign,unsign,initializeDatabase}=require('../server');
const {withTransaction}=require('../src/data/transaction');

test('a failed rollback discards the client and preserves the original error',async()=>{
 const original=Error('Write failed'),rollback=Error('Connection lost');
 const statements=[],released=[];
 const pool={connect:async()=>({
  async query(sql){statements.push(sql);if(sql==='ROLLBACK')throw rollback;},
  release(error){released.push(error);}
 })};
 await assert.rejects(withTransaction(pool,async()=>{throw original;}),error=>error===original);
 assert.deepEqual(statements,['BEGIN','ROLLBACK']);
 assert.deepEqual(released,[rollback]);
});

test('database initialization, session rotation, admin transactions and archive cursors execute in PostgreSQL',async()=>{
 database=await PGlite.create();const server=app.listen(0);
 const base='http://127.0.0.1:'+server.address().port;
 async function request(url,{method='GET',body,cookie}={}){
  const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};
 }
 try{
  await initializeDatabase();

  const ownerHash=await encodePassword('INTEGRATION_OWNER');
  await database.query("INSERT INTO people(name,rank,roles,password_hash,is_admin) VALUES('Test Owner','President',ARRAY['President'],$1,TRUE)",[ownerHash]);
  const owner=await request('/api/member',{method:'POST',body:{entry_type:'leadership',name:'Test Owner',password:'INTEGRATION_OWNER'}});assert.equal(owner.status,200);assert.equal(owner.body.admin,true);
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
  assert.equal((await request('/api/settings',{method:'PATCH',body:{appearance:'dark',timeFormat:'24h',dateFormat:'dmy'},cookie:owner.cookie})).status,400);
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
  await assert.rejects(database.query("INSERT INTO people(name,rank,roles) VALUES('Direct Dup','President',ARRAY['President'])"),error=>error.code==='23505');
  const duplicate=await request('/api/people',{method:'POST',body:{name:'pending admin',roles:['Treasurer'],is_admin:false},cookie:owner.cookie});assert.equal(duplicate.status,409);
  const blocked=await request('/api/people/1',{method:'PATCH',body:{name:'Test Owner',roles:['President'],is_admin:false},cookie:owner.cookie});assert.equal(blocked.status,400);
  const created=await request('/api/tasks',{method:'POST',body:{person_id:'1',title:'Integration task',notes:'Synthetic notes',status:'current',due_date:'2026-11-30'},cookie:owner.cookie});assert.equal(created.status,201);
  const done=await request(`/api/tasks/${created.body.id}/complete`,{method:'POST',cookie:owner.cookie});assert.equal(done.status,200);
  await database.exec("INSERT INTO tasks(person_id,title,status,completed_at) SELECT 1,'Synthetic archive '||i,'completed','2026-11-14T01:00:00.999000Z'::timestamptz+i*interval '1 microsecond' FROM generate_series(1,53) AS i");
  const overview=await request('/api/overview?active=1',{cookie:owner.cookie});assert.equal(overview.status,200);assert.equal(overview.body.tasks.length,0);
  const first=await request('/api/archive',{cookie:owner.cookie});assert.equal(first.status,200);assert.equal(first.body.tasks.length,50);assert.ok(first.body.nextCursor);
  const second=await request('/api/archive?before='+first.body.nextCursor,{cookie:owner.cookie});assert.equal(second.status,200);assert.equal(second.body.tasks.length,4);assert.equal(second.body.nextCursor,null);
  assert.equal(new Set([...first.body.tasks,...second.body.tasks].map(t=>t.id)).size,54);
  const activated=await request('/api/people/'+placeholder.body.id,{method:'PATCH',body:{name:'Pending Admin',roles:['Secretary'],is_admin:true,password:'INTEGRATION_OTHER'},cookie:owner.cookie});assert.equal(activated.status,200);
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
  const selfRemoval=await request('/api/people',{method:'POST',body:{
   name:'Departing Admin',roles:[],is_admin:true,password:'DEPARTING_ADMIN_PASSWORD'
  },cookie:owner.cookie});
  assert.equal(selfRemoval.status,201);
  const departingLogin=await request('/api/member',{method:'POST',body:{
   entry_type:'leadership',name:'Departing Admin',password:'DEPARTING_ADMIN_PASSWORD'
  }});
  assert.equal(departingLogin.status,200);
  assert.equal(departingLogin.body.admin,true);
  const departed=await request('/api/account/deactivate',{method:'POST',body:{
   confirm:'DEACTIVATE',password:'DEPARTING_ADMIN_PASSWORD'
  },cookie:departingLogin.cookie});
  assert.equal(departed.status,200,'Admin may self-deactivate when an active replacement exists');
  assert.equal((await request('/api/overview',{cookie:departingLogin.cookie})).status,401);
  const released=await request('/api/people/1',{method:'PATCH',body:{name:'Test Owner',roles:['Treasurer'],is_admin:true},cookie:owner.cookie});
  assert.equal(released.status,200);
  const transferred=await request('/api/people/'+placeholder.body.id,{method:'PATCH',body:{name:'Pending Admin',roles:['President','Secretary'],is_admin:true},cookie:owner.cookie});
  assert.equal(transferred.status,200);assert.deepEqual(transferred.body.roles,['President','Secretary']);
  const roleOwner=await database.query("SELECT person_id FROM person_role_assignments WHERE role='President'");
  assert.equal(String(roleOwner.rows[0].person_id),placeholder.body.id);
  await assert.rejects(database.query("UPDATE people SET roles=ARRAY['President'] WHERE id=1"),error=>error.code==='23505');
  const blockedOwner=await request('/api/people/1',{method:'PATCH',body:{name:'Test Owner',roles:['Treasurer'],is_admin:false},cookie:owner.cookie});
  assert.equal(blockedOwner.status,400,'the owner retains access even with a second administrator');
  const target=placeholder.body.id;
  const signIn=()=>request('/api/member',{method:'POST',body:{entry_type:'leadership',name:'Pending Admin',account_number:target,password:'INTEGRATION_OTHER'}});
  const delegated=await signIn();
  const editTarget=permissions=>request('/api/people/'+target,{method:'PATCH',cookie:owner.cookie,
   body:{name:'Pending Admin',roles:['President','Secretary'],is_admin:true,extra_permissions:permissions}});
  const asDelegate=(path,method='GET',body)=>request(path,{method,body,cookie:delegated.cookie});
  const automations='/api/website-management/automations';
  assert.equal((await asDelegate(automations)).status,200,'existing administrators inherit access');
  assert.equal((await asDelegate('/api/people','POST',{name:'Another admin',roles:[],is_admin:true})).status,403);
  assert.equal((await asDelegate('/api/people/1','PATCH',{name:'Test Owner',roles:[],is_admin:false,password:'REPLACEMENT'})).status,403);
  assert.equal((await asDelegate('/api/people/1/active','PATCH',{active:false})).status,403);
  assert.equal((await asDelegate('/api/people/1','DELETE')).status,403);
  assert.equal((await editTarget(['unknown'])).status,400);
  assert.equal((await editTarget(['members','automations'])).status,200);
  assert.equal((await asDelegate('/api/people/'+target,'PATCH',{name:'Pending Admin',roles:[],is_admin:true,extra_permissions:null})).status,403);
  assert.equal((await asDelegate('/api/people','POST',{name:'Elevated',roles:['Events Director'],extra_permissions:['activities']})).status,403);
  assert.equal((await asDelegate(automations+'/builtin/inactivity','POST',{email:{subject:'Not authorized'}})).status,403);
  for(const path of ['/api/trash','/api/activity','/api/admin/export','/api/website/status','/api/website-management/campaigns','/api/hub/events/locations'])
   assert.equal((await asDelegate(path)).status,403,path);
  assert.equal((await editTarget([])).status,200);
  assert.equal((await asDelegate(automations)).status,403,'revocation applies to the same admin cookie');
  assert.equal((await asDelegate('/api/settings','PATCH',chosen)).status,200);
  const demoted=await request('/api/people/'+target,{method:'PATCH',body:{name:'Pending Admin',roles:['President','Secretary'],is_admin:false},cookie:owner.cookie});
  assert.equal(demoted.status,200);
  assert.equal((await request('/api/overview',{cookie:delegated.cookie})).status,401);
  assert.equal((await request('/api/overview',{cookie:renewed.cookie})).status,200);
  await database.query("INSERT INTO tasks(person_id,title,status) VALUES($1,'Keep this task','current')",[target]);
  let member=await request('/api/member',{method:'POST',body:{entry_type:'leadership',name:'Pending Admin',account_number:target,password:'INTEGRATION_OTHER'}});assert.equal(member.status,200);assert.equal(member.body.admin,false);
  assert.deepEqual((await request('/api/settings',{cookie:member.cookie})).body.preferences,
   chosen,'preferences survive account permission changes');
  const updatePermissions=extra_permissions=>request('/api/people/'+target,{method:'PATCH',cookie:owner.cookie,
   body:{name:'Pending Admin',roles:['President','Secretary'],is_admin:false,extra_permissions}});
  assert.equal((await updatePermissions(['announcements','automationEmail'])).status,200);
  const post=(path,body)=>request(path,{method:'POST',cookie:member.cookie,body});
  assert.equal((await post('/api/announcements',{title:'Test',body:'Hello',requires_ack:false,pinned:false})).status,201);
  assert.equal((await post('/api/tasks',{title:'Denied',person_id:'1',status:'current'})).status,403);
  assert.equal((await post(automations+'/builtin/onboarding',{enabled:false})).status,403);
  const path=automations+'/builtin/acknowledge';
  const email={subject:'Application update',message:'Hello <team>'};
  const preview=await post(path,{preview:true,email});
  assert.equal(preview.status,200);
  assert.match(preview.body.html,/Hello &lt;team&gt;/);
  const settings=async()=> (await request(automations,{cookie:owner.cookie})).body.builtin.find(item=>item.kind==='acknowledge');
  const original=await settings();
  assert.notEqual(original.email.subject,email.subject);
  assert.equal((await post(path,{email})).status,200);
  assert.equal((await post(automations+'/builtin/verify',{enabled:false})).status,404);
  const save=body=>request(path,{method:'POST',cookie:owner.cookie,body});
  await database.exec(`WITH application AS (INSERT INTO membership_applications(id,email,details,status,verify_expires_at)
    VALUES(gen_random_uuid(),'application@example.invalid','{}','pending',NOW()) RETURNING id)
   INSERT INTO membership_delivery(application_id,kind,generation) SELECT id,'acknowledge',gen_random_uuid() FROM application`);
  const sent=[];
  const run=()=>require('../src/portal/membership-delivery').processMembershipDelivery(database,{deliver:async message=>sent.push(message)});
  await save({enabled:false});
  await run();
  assert.equal(sent.length,0);
  await save({enabled:true});
  await run();
  assert.equal(sent[0].subject,email.subject);
  assert.equal(sent[0].html,preview.body.html);
  await save({enabled:false});
  await save({restore:true});
  await run();
  assert.equal(sent.length,1);
  assert.deepEqual(await settings(),original);
  assert.equal((await updatePermissions(null)).status,200);
  assert.equal((await post(path,{email})).status,403);
  const passwordRoute='/api/account/password',newPassword='INTEGRATION_NEW_PASSWORD';
  assert.equal((await request(passwordRoute,{method:'POST',body:{currentPassword:'INTEGRATION_OTHER',newPassword}})).status,401);
  const secondDevice=await request('/api/member',{method:'POST',body:{entry_type:'leadership',name:'Pending Admin',account_number:target,password:'INTEGRATION_OTHER'}});
  assert.equal(secondDevice.status,200);
  for(const body of [{currentPassword:'INTEGRATION_OTHER',newPassword:'short'},{currentPassword:'INTEGRATION_OTHER',newPassword:'INTEGRATION_OTHER'}]){
   assert.equal((await request(passwordRoute,{method:'POST',body,cookie:member.cookie})).status,400);
  }
  assert.equal((await request(passwordRoute,{method:'POST',body:{currentPassword:'WRONG_PASSWORD',newPassword},cookie:member.cookie})).status,403);
  await database.query("UPDATE people SET email_address='member@example.test',email_enabled=TRUE WHERE id=$1",[target]);
  await database.query("INSERT INTO web_push_subscriptions(person_id,endpoint,push_p256dh,push_auth) VALUES($1,'https://push.example.test/one',$2,$3),(1,'https://push.example.test/two',$2,$3)",[placeholder.body.id,require('../src/notifications/push-alerts').generateKeys().publicKey,require('node:crypto').randomBytes(16).toString('base64url')]);
  const changed=await request(passwordRoute,{method:'POST',body:{currentPassword:'INTEGRATION_OTHER',newPassword},cookie:member.cookie});
  assert.equal(changed.status,200);assert.equal(changed.body.ok,true);assert.equal(changed.cookie,'tmc_session=');
  assert.deepEqual((await database.query('SELECT endpoint FROM web_push_subscriptions ORDER BY endpoint')).rows,[{endpoint:'https://push.example.test/two'}]);
  assert.deepEqual((await database.query('SELECT email_address,email_enabled FROM people WHERE id=$1',[target])).rows,[{email_address:'member@example.test',email_enabled:true}]);
  for(const cookie of [member.cookie,secondDevice.cookie])assert.equal((await request('/api/overview',{cookie})).status,401);
  assert.equal((await request('/api/member',{method:'POST',body:{entry_type:'leadership',name:'Pending Admin',account_number:target,password:'INTEGRATION_OTHER'}})).status,401);
  member=await request('/api/member',{method:'POST',body:{entry_type:'leadership',name:'Pending Admin',account_number:target,password:newPassword}});
  assert.equal(member.status,200);assert.equal(member.body.admin,false);
  assert.deepEqual((await request('/api/settings',{cookie:member.cookie})).body.preferences,chosen);
  const audit=await database.query("SELECT detail FROM activity_log WHERE actor_id=$1 AND action='person_edited' ORDER BY id DESC LIMIT 1",[target]);
  assert.equal(audit.rows[0].detail,'Personal password changed');
  for(let i=0;i<10;i++)assert.equal((await request(passwordRoute,{method:'POST',body:{currentPassword:'WRONG_PASSWORD',newPassword:'ANOTHER_PASSWORD'},cookie:member.cookie})).status,403);
  assert.equal((await request(passwordRoute,{method:'POST',body:{currentPassword:newPassword,newPassword:'ANOTHER_PASSWORD'},cookie:member.cookie})).status,429);
  const selfDeactivate=await request('/api/account/deactivate',{method:'POST',body:{password:newPassword,confirm:'DEACTIVATE'},cookie:member.cookie});
  assert.equal(selfDeactivate.status,200);
  assert.equal(selfDeactivate.body.ok,true);
  assert.equal((await request('/api/overview',{cookie:member.cookie})).status,401);
  const disabled=await database.query('SELECT is_active,is_admin,ui_preferences FROM people WHERE id=$1',[target]);
  assert.equal(disabled.rows[0].is_active,false);
  assert.deepEqual(disabled.rows[0].ui_preferences,chosen);
  const denied=await request('/api/member',{method:'POST',body:{entry_type:'leadership',name:'Pending Admin',account_number:target,password:'INTEGRATION_OTHER'}});
  assert.equal(denied.status,401,'deactivated users cannot sign back in');
  const retained=await database.query('SELECT COUNT(*)::int AS count FROM tasks WHERE person_id=$1',[target]);
  assert.ok(retained.rows[0].count>0,'deactivation retains the user\'s work history');
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});
