'use strict';
// Integration tests use an isolated local PostgreSQL engine and a stub email provider.
process.env.NODE_ENV='test';
process.env.SESSION_KEY='synthetic-feature-test-session-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const pg=require('pg');
const {PGlite}=require('@electric-sql/pglite');
let database;
pg.Pool.prototype.query=async function(sql,params=[]){
 if(String(sql).trim().startsWith('CREATE TABLE IF NOT EXISTS people')){await database.exec(sql);return {rows:[],rowCount:0};}
 const result=await database.query(sql,params);return {...result,rowCount:result.affectedRows||result.rows.length};
};
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
const {app,encodePassword,initializeDatabase}=require('../server');

test('task responses default Accepted, restrict changes to assignee, and reset on reassignment',async()=>{
 database=await PGlite.create();await initializeDatabase();const server=app.listen(0);const base='http://127.0.0.1:'+server.address().port;
 async function request(url,method='GET',body,cookie){const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});return {status:response.status,body:await response.json(),cookie:response.headers.get('set-cookie')?.split(';')[0]};}
 async function signIn(id,password){const r=await request('/api/member','POST',{entry_type:'leadership',person_id:id,password});assert.equal(r.status,200);return r.cookie;}
 try{
  await database.query('SELECT 1');await database.exec('CREATE TABLE IF NOT EXISTS dummy(x INT)');
  const a=await encodePassword('OWNER_PASSWORD'),b=await encodePassword('MEMBER_PASSWORD');
  await database.query("INSERT INTO people(name,rank,roles,is_admin,portal_type,password_hash) VALUES('Portal Admin','President',ARRAY['President'],TRUE,'leadership',$1),('Portal Member','Secretary',ARRAY['Secretary'],FALSE,'leadership',$2)",[a,b]);
  const admin=await signIn('1','OWNER_PASSWORD'),member=await signIn('2','MEMBER_PASSWORD');
  const made=await request('/api/tasks','POST',{person_id:'2',title:'A new task',notes:'Take notes',status:'current'},admin);assert.equal(made.status,201);
  const id=made.body.id;
  assert.equal((await database.query('SELECT response_status FROM tasks WHERE id=$1',[id])).rows[0].response_status,'accepted');
  const overview=await request('/api/overview','GET',undefined,member);
  assert.equal(overview.body.tasks.find(t=>t.id===id).response_status,'accepted');
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'need_help'},admin)).status,409);
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'wrong'},member)).status,400);
  const response=await request(`/api/tasks/${id}/response`,'POST',{status:'need_help',note:'Please confirm who should handle outreach.'},member);assert.equal(response.status,200);assert.equal(response.body.response_status,'need_help');
  assert.equal(response.body.response_note,'Please confirm who should handle outreach.');
  assert.equal((await database.query('SELECT response_note FROM tasks WHERE id=$1',[id])).rows[0].response_note,'Please confirm who should handle outreach.');
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'need_help',note:'Please confirm who should handle outreach.'},member)).status,409);
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'need_help',note:'I need a contact name.'},member)).status,200);
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'need_help',note:'x'.repeat(501)},member)).status,400);
  assert.equal((await request('/api/overview','GET',undefined,admin)).body.tasks.find(t=>t.id===id).response_status,'need_help');
  const notifications=await request('/api/notifications','GET',undefined,admin);
  assert.equal(notifications.status,200);assert.ok(notifications.body.notifications.some(n=>n.kind==='need_help'));
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'cant_do'},member)).status,200);
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'accepted'},member)).status,200);
  assert.equal((await database.query('SELECT response_note FROM tasks WHERE id=$1',[id])).rows[0].response_note,null);
  const update=await request(`/api/tasks/${id}`,'PATCH',{person_id:'1',title:'A new task',notes:'Take notes',status:'current',due_date:null,goal_count:null,repeat_days:null},admin);
  assert.equal(update.status,200);
  assert.equal((await database.query('SELECT response_status,response_updated_at FROM tasks WHERE id=$1',[id])).rows[0].response_status,'accepted');
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'need_help'},member)).status,409);
  assert.equal((await request(`/api/tasks/${id}/response`,'POST',{status:'cant_do'},admin)).status,200);
 }finally{await new Promise(resolve=>server.close(resolve));await database.close();}
});

test('admin backup excludes secrets; email setup is skippable and requires address confirmation',async()=>{
 database=await PGlite.create();await initializeDatabase();const server=app.listen(0);const base='http://127.0.0.1:'+server.address().port;
 const nativeFetch=global.fetch,deliveries=[];
 global.fetch=async(url,opts)=>{
  if(String(url).startsWith('https://api.resend.com/')){deliveries.push(JSON.parse(opts.body));return new Response(JSON.stringify({id:'synthetic'}),{status:200,headers:{'Content-Type':'application/json'}});}
  return nativeFetch(url,opts);
 };
 async function request(url,method='GET',body,cookie){const response=await fetch(base+url,{method,headers:{'Content-Type':'application/json',...(cookie?{Cookie:cookie}:{})},body:body===undefined?undefined:JSON.stringify(body)});const txt=await response.text();let data;try{data=JSON.parse(txt);}catch{data=txt;}return {status:response.status,body:data,cookie:response.headers.get('set-cookie')?.split(';')[0],headers:response.headers};}
 try{
  process.env.RESEND_API_KEY='test-only-key';process.env.EMAIL_FROM='TMC <notifications@example.org>';process.env.PUBLIC_BASE_URL='https://portal.example.org';
  const pass1=await encodePassword('ADMIN_PASSWORD'),pass2=await encodePassword('MEMBER_PASSWORD');
  await database.query("INSERT INTO people(name,rank,roles,is_admin,portal_type,password_hash) VALUES('Example Admin','President',ARRAY['President'],TRUE,'leadership',$1),('Example Member','Secretary',ARRAY['Secretary'],FALSE,'leadership',$2)",[pass1,pass2]);
  async function login(id,password){const r=await request('/api/member','POST',{entry_type:'leadership',person_id:id,password});assert.equal(r.status,200);return r.cookie;}
  const admin=await login('1','ADMIN_PASSWORD'),member=await login('2','MEMBER_PASSWORD');
  assert.equal((await request('/api/session','GET',undefined,member)).body.emailPrompt,true);
  assert.equal((await request('/api/admin/export','GET',undefined,member)).status,403);
  const backup=await request('/api/admin/export','GET',undefined,admin);assert.equal(backup.status,200);
  assert.equal(backup.body.format,'tmc-portal-backup');
  assert.ok(backup.headers.get('content-disposition').includes('attachment;'));
  assert.equal(backup.body.data.people.length,2);
  assert.ok(!JSON.stringify(backup.body).includes(pass1));
  assert.ok(!JSON.stringify(backup.body).includes('password_hash'));
  assert.ok(!JSON.stringify(backup.body).includes('portal_sessions'));
  assert.equal((await request('/api/email-preferences/skip','POST',{},member)).status,200);
  assert.equal((await request('/api/session','GET',undefined,member)).body.emailPrompt,false);
  assert.equal((await request('/api/email-preferences','POST',{enabled:true,announcementsEnabled:false,email:'invalid'},member)).status,400);
  const changed=await request('/api/email-preferences','POST',{enabled:true,announcementsEnabled:false,inactivityEnabled:true,email:'person@example.org'},member);
  assert.equal(changed.status,200);assert.equal(changed.body.pending,'person@example.org');assert.equal(changed.body.pendingInactivity,true);assert.equal(deliveries.length,1);
  assert.ok(deliveries[0].text.includes('https://portal.example.org/email/verify?token='));
  assert.equal((await database.query('SELECT email_enabled FROM people WHERE id=2')).rows[0].email_enabled,false);
  const match=/\/email\/verify\?token=([a-f0-9]{64})/.exec(deliveries[0].text);assert.ok(match);
  const token=match[1];
  assert.ok(deliveries[0].html.includes('href="https://portal.example.org/email/verify?token='+token+'"'));
  assert.match(deliveries[0].html,/>Confirm my email<\/a>/);
  const link=await request('/email/verify?token='+token);assert.equal(link.status,200);assert.ok(link.body.includes('Confirm email alerts'));
  assert.ok(link.body.includes('/verify-email.css'),'Confirmation page must use a CSP-approved external stylesheet');
  assert.ok(link.body.includes('This confirmation link expires 24 hours'));
  assert.ok(link.body.includes('The Moral Coalition'));
  assert.equal((await database.query('SELECT email_enabled FROM people WHERE id=2')).rows[0].email_enabled,false);
  const verify=await fetch(base+'/email/verify',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token})});assert.equal(verify.status,200);
  assert.match(await verify.text(),/Email confirmed/,'Successful verification must show a styled result, not plain text');
  assert.equal((await database.query('SELECT email_enabled,email_address FROM people WHERE id=2')).rows[0].email_address,'person@example.org');
  assert.equal((await request('/api/email-preferences','GET',undefined,member)).body.enabled,true);
  assert.equal((await request('/api/email-preferences','GET',undefined,member)).body.inactivityEnabled,true);
  assert.ok((await database.query('SELECT portal_last_visit_at FROM people WHERE id=2')).rows[0].portal_last_visit_at);
  await database.query("UPDATE people SET portal_last_visit_at=NOW()-INTERVAL '8 days' WHERE id=2");
  await request('/api/session','GET',undefined,member);
  assert.ok((await database.query('SELECT portal_last_visit_at FROM people WHERE id=2')).rows[0].portal_last_visit_at<Date.now()-7*86400000,'background session requests do not count as visits');
  const visit=await fetch(base+'/api/session',{headers:{Cookie:member,'X-TMC-Portal-Visit':'1'}});
  assert.equal((await visit.json()).portalVisitRecorded,true);
  assert.ok((await database.query('SELECT portal_last_visit_at FROM people WHERE id=2')).rows[0].portal_last_visit_at>Date.now()-60000);
  assert.equal((await request('/api/email-preferences','POST',{enabled:false,announcementsEnabled:false,inactivityEnabled:true,email:'person@example.org'},member)).body.inactivityEnabled,true);
  assert.equal((await request('/api/email-preferences','POST',{enabled:false,announcementsEnabled:false},member)).status,200);
  assert.equal((await request('/api/email-preferences','GET',undefined,member)).body.inactivityEnabled,true,'legacy clients preserve an existing opt-in');
  assert.equal((await request('/api/admin/export','GET',undefined,admin)).body.data.people.find(p=>p.id==='2').email_inactivity_enabled,true);
  assert.equal((await request('/api/email-preferences','POST',{enabled:false,announcementsEnabled:false,inactivityEnabled:false},member)).status,200);
  assert.equal((await request('/api/email-preferences','GET',undefined,member)).body.enabled,false);
  assert.equal((await request('/api/email-preferences','GET',undefined,member)).body.inactivityEnabled,false);
  assert.equal((await database.query('SELECT portal_last_visit_at FROM people WHERE id=2')).rows[0].portal_last_visit_at,null);
 }finally{
  global.fetch=nativeFetch;delete process.env.RESEND_API_KEY;delete process.env.EMAIL_FROM;delete process.env.PUBLIC_BASE_URL;
  await new Promise(resolve=>server.close(resolve));await database.close();
 }
});
