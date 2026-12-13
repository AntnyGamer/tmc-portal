'use strict';
process.env.NODE_ENV='test';
process.env.TMC_OWNER_PERSON_ID='1';
process.env.SESSION_KEY='local-only-session-key-for-automated-tests';
process.env.DATABASE_URL='postgres://test:test@localhost:5432/mock';
delete process.env.GOOGLE_DRIVE_CREDENTIALS_JSON;
delete process.env.GOOGLE_SHEETS_CREDENTIALS_JSON;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;
delete process.env.VIDEO_WORKER_ORIGIN;
delete process.env.VIDEO_WORKER_SHARED_SECRET;
delete process.env.WIX_CONTACT_SYNC_API_KEY;
delete process.env.RESEND_API_KEY;
delete process.env.EMAIL_FROM;
delete process.env.GOOGLE_CALENDAR_ID;
delete process.env.GOOGLE_CALENDAR_CREDENTIALS;
const crypto=require('node:crypto');
const pg=require('pg');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const pass=p=>{const salt=crypto.randomBytes(16).toString('hex');return salt+':'+crypto.scryptSync(p,salt,64).toString('hex');};
const people=[
 {id:'1',name:'Person One',rank:'President',roles:['President','Treasurer'],portal_type:'leadership',is_admin:true,password_hash:pass('USER_ONE_PASSWORD'),credential_version:1},
 {id:'2',name:'Person Two',rank:'Secretary',roles:['Secretary'],portal_type:'leadership',is_admin:false,password_hash:pass('USER_TWO_PASSWORD'),credential_version:1}
];
const tasks=[{id:'101',person_id:'1',title:'Own task',status:'current'}, {id:'102',person_id:'2',title:'Other task',status:'current'}];
const sessions=new Map();
let hostReservationEnabled=false;
pg.Pool.prototype.connect=async function(){return {query:this.query.bind(this),release(){}};};
pg.Pool.prototype.query=async function(sql,params=[]){
 const q=String(sql).replace(/\s+/g,' ').trim();
 if(q.startsWith('SELECT s.memory_reservation_enabled FROM portal_host_settings'))return {rows:[{memory_reservation_enabled:hostReservationEnabled}]};
 if(q.startsWith('INSERT INTO portal_host_settings')){assert.equal(params[0],'1');hostReservationEnabled=params[1];return {rowCount:1,rows:[]};}
 if(q.startsWith('CREATE TABLE IF NOT EXISTS people'))return {rowCount:0,rows:[]};
 if(q.startsWith('WITH due AS MATERIALIZED'))return {rowCount:0,rows:[]};
 if(['BEGIN','COMMIT','ROLLBACK','SELECT pg_advisory_xact_lock(214,1)'].includes(q))return {rowCount:0,rows:[]};
 if(q==='SELECT is_admin,is_active,(password_hash IS NOT NULL) AS has_password,credential_version,extra_permissions FROM people WHERE id=$1 FOR SHARE'){
  const p=people.find(x=>x.id===String(params[0]));return {rowCount:p?1:0,rows:p?[{is_admin:p.is_admin,is_active:p.is_active!==false,has_password:!!p.password_hash,credential_version:p.credential_version}]:[]};
 }
 if(q==='SELECT 1 FROM people WHERE is_admin=TRUE AND is_active=TRUE AND password_hash IS NOT NULL AND id<>$1 LIMIT 1'){
  const others=people.filter(p=>p.id!==String(params[0])&&p.is_admin&&p.is_active!==false&&p.password_hash);
  return {rowCount:others.length?1:0,rows:others.length?[{'?column?':1}]:[]};
 }

 if(q.startsWith('WITH previous AS (DELETE FROM portal_sessions')){
  const [previousId,id,person_id,expires_at]=params;
  if(previousId)sessions.delete(previousId);
  sessions.set(id,{id,person_id,expires_at});return {rowCount:1,rows:[{id}]};
 }
 if(q.startsWith('UPDATE people SET portal_activity_at=NOW(),'))return {rowCount:1,rows:[]};
 if(q.startsWith('SELECT s.id,p.id::text AS person_id')){
  const s=sessions.get(params[0]);if(!s||s.expires_at<=new Date())return {rowCount:0,rows:[]};
  const p=people.find(x=>x.id===String(s.person_id));return {rowCount:1,rows:[{id:s.id,person_id:p?.id||null,name:p?.name,credential_version:p?.credential_version,is_admin:p?.is_admin,portal_type:p?.portal_type}]};
 }
 if(q==='DELETE FROM portal_sessions WHERE id=$1'){const deleted=sessions.delete(params[0]);return {rowCount:Number(deleted),rows:[]};}
 if(q.startsWith('SELECT id::text,name,password_hash,credential_version,is_admin,portal_type,is_active FROM people')){
  const p=people.find(x=>x.id===String(params[0])&&(!params[1]||x.name.toLowerCase()===params[1].toLowerCase()));
  return {rowCount:p?1:0,rows:p?[p]:[]};
 }
 if(q.startsWith('SELECT id::text FROM people WHERE portal_type=$1 AND is_active AND lower(name)')){
  const rows=people.filter(p=>p.portal_type===params[0]&&p.is_active!==false&&p.name.toLowerCase()===params[1].toLowerCase()&&
   (!params[2]||p.id===params[2])).slice(0,2).map(p=>({id:p.id}));
  return {rows,rowCount:rows.length};
 }
 if(q.startsWith('SELECT id::text,name FROM people WHERE portal_type=$1')){
  const rows=people.filter(p=>p.portal_type===params[0]&&p.is_active!==false).map(p=>({id:p.id,name:p.name}));
  return {rows,rowCount:rows.length};
 }
 if(q.startsWith('SELECT id::text,name,rank,roles,')){
  const rows=people.filter(p=>(!params[0]||p.portal_type===params[0])&&(!params[1]||p.id===String(params[1]))).map(p=>{
   const basic={id:p.id,name:p.name,rank:p.rank,roles:p.roles,portal_type:p.portal_type,other_label:p.other_label??null,participation_mode:p.participation_mode??null};
   return q.includes('is_admin,is_active,')?{...basic,is_admin:p.is_admin,is_active:p.is_active!==false,has_password:!!p.password_hash}:basic;
  });
  return {rows};
 }
 if(q.includes("WHERE status='completed' AND")){
  const rows=tasks.filter(x=>x.status==='completed').map(x=>({...x,notes:'',due_date:null,completed_at:x.completed_at||'2026-01-01T00:00:00.000000Z',cursor_at:x.completed_at||'2026-01-01T00:00:00.000000Z'}));
  rows.sort((a,b)=>b.cursor_at.localeCompare(a.cursor_at)||(BigInt(a.id)<BigInt(b.id)?1:-1));
  return {rows:rows.filter(x=>!params[0]||x.cursor_at<params[0]||(x.cursor_at===params[0]&&BigInt(x.id)<BigInt(params[1]))).slice(0,51)};
 }
 if(q.includes('SELECT id::text,person_id::text,title,notes,status,'))return {rows:tasks.filter(x=>!q.includes("status IN ('current','future')")||x.status!=='completed').map(x=>({...x,notes:'',due_date:null,completed_at:null}))};
 if(q.includes("UPDATE tasks SET status='completed'")){
  const t=tasks.find(x=>x.id===String(params[0])&&x.person_id===String(params[1])&&['current','future'].includes(x.status));
  if(t){t.status='completed';return {rows:[{id:t.id}],rowCount:1};}
  return {rows:[],rowCount:0};
 }
 if(q.includes('SELECT id FROM people WHERE lower(name)=lower($1)')){
  const p=people.find(x=>x.name.toLowerCase()===params[0].toLowerCase()&&(!q.includes('AND id<>$2')||x.id!==String(params[1])));return {rows:p?[{id:p.id}]:[],rowCount:p?1:0};
 }
 if(q.startsWith('SELECT a.role,p.name FROM person_role_assignments a JOIN people p')){
  const [roles,excludeId]=params;
  const occupied=people.find(person=>person.id!==String(excludeId)&&(person.roles||[]).some(role=>roles.includes(role)));
  const role=(occupied?.roles||[]).find(role=>roles.includes(role));
  return {rows:occupied?[{role,name:occupied.name}]:[],rowCount:occupied?1:0};
 }
 if(q.startsWith('INSERT INTO activity_log('))return {rowCount:1,rows:[]};
 if(q.startsWith('WITH event AS ( INSERT INTO task_notifications('))return {rowCount:1,rows:[]};
 if(q.includes('SELECT name,roles,is_admin,is_active,portal_type,other_label,participation_mode,extra_permissions,(password_hash IS NOT NULL) AS has_password FROM people WHERE id=$1 FOR UPDATE')){
  const p=people.find(x=>x.id===String(params[0]));
  return {rowCount:p?1:0,rows:p?[{name:p.name,roles:p.roles,is_admin:p.is_admin,is_active:p.is_active!==false,portal_type:p.portal_type,other_label:p.other_label??null,participation_mode:p.participation_mode??null,has_password:!!p.password_hash}]:[]};
 }
 if(q==='SELECT name,is_active FROM people WHERE id=$1 FOR UPDATE'){
  const p=people.find(x=>x.id===String(params[0]));
  return {rowCount:p?1:0,rows:p?[{name:p.name,is_active:p.is_active!==false}]:[]};
 }
 if(q.startsWith('UPDATE people SET is_active=$2,')){
  assert.match(q,/email_enabled_at=CASE WHEN \$2 THEN email_enabled_at ELSE NULL END/);
  assert.match(q,/email_announcements_enabled_at=CASE WHEN \$2 THEN email_announcements_enabled_at ELSE NULL END/);
  assert.match(q,/email_pending=NULL,email_verify_hash=NULL,email_verify_expires=NULL/);
  const p=people.find(x=>x.id===String(params[0]));if(!p)return {rows:[],rowCount:0};
  p.is_active=params[1];p.email_enabled=Boolean(p.email_enabled&&p.is_active);
  p.email_announcements_enabled=Boolean(p.email_announcements_enabled&&p.is_active);
  if(!p.is_active){p.email_enabled_at=null;p.email_announcements_enabled_at=null;}
  p.email_pending=null;p.email_verify_hash=null;p.email_verify_expires=null;p.email_verification_sent_at=null;
  p.credential_version++;
  return {rows:[],rowCount:1};
 }
 if(q==='DELETE FROM web_push_subscriptions WHERE person_id=$1')return {rows:[],rowCount:0};
 if(q.startsWith('UPDATE manual_membership_deliveries SET activation_hash=NULL'))return {rows:[],rowCount:0};
 if(q==='DELETE FROM portal_sessions WHERE person_id=$1'){
  for(const [id,s] of sessions)if(s.person_id===String(params[0]))sessions.delete(id);
  return {rows:[],rowCount:1};
 }
 if(q==='SELECT name FROM people WHERE id=$1'){
  const p=people.find(x=>x.id===String(params[0]));
  return {rowCount:p?1:0,rows:p?[{name:p.name}]:[]};
 }
 if(q.startsWith('SELECT id::text,actor_name,action,subject,detail,created_at'))return {rows:[]};
 if(q.includes('UPDATE people SET name=$1,rank=$2,roles=$3,password_hash=CASE')){
  const [name,rank,roles,password_hash,id,is_admin,portal_type,other_label,participation_mode]=params;
  const p=people.find(x=>x.id===String(id));
  if(!p)return {rows:[],rowCount:0};
  const changed=p.is_admin!==is_admin||!!password_hash;
  p.name=name;p.rank=rank;p.roles=roles;p.is_admin=is_admin;p.portal_type=portal_type;p.other_label=other_label;p.participation_mode=participation_mode;
  if(password_hash)p.password_hash=password_hash;
  if(changed)p.credential_version++;
  return {rows:[{...p,has_password:!!p.password_hash}],rowCount:1};
 }
 if(q.includes('INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label,participation_mode,extra_permissions,member_since)')){
  const [name,rank,roles,password_hash,is_admin,portal_type,other_label,participation_mode]=params;
  const p={id:String(people.length+1),name,rank,roles,password_hash,is_admin,portal_type,other_label,participation_mode,credential_version:1};people.push(p);return {rows:[{...p,has_password:!!p.password_hash}],rowCount:1};
 }
 if(q.startsWith('UPDATE people SET email_address=email_pending,')){
  assert.match(q,/WHERE is_active=TRUE AND email_verify_hash=\$1/);
  const p=people.find(x=>x.is_active!==false&&x.email_verify_hash===params[0]&&x.email_pending&&x.email_verify_expires&&new Date(x.email_verify_expires)>new Date());
  if(!p)return {rowCount:0,rows:[]};
  p.email_address=p.email_pending;p.email_enabled=p.email_pending_tasks!==false;p.email_enabled_at=p.email_enabled?new Date():null;
  p.email_announcements_enabled=p.email_pending_announcements===true;
  p.email_announcements_enabled_at=p.email_announcements_enabled?new Date():null;
  p.email_pending=null;p.email_verify_hash=null;p.email_verify_expires=null;p.email_prompt_dismissed_at=new Date();
  return {rowCount:1,rows:[{id:p.id}]};
 }
 throw Error('Unexpected mock DB query: '+q.slice(0,140));
};
const {app,RANKS,encodePassword,verifyPassword,sign,unsign,sortedRoles,validRoles}=require('../server');
const jsonHeaders={'Content-Type':'application/json'};
async function request(base,path,method='GET',body=null,cookie='',extraHeaders={}){
 const headers={...jsonHeaders,...extraHeaders};if(cookie)headers.cookie=cookie;
 const res=await fetch(base+path,{method,headers,body:body===null?undefined:JSON.stringify(body)});
 let data={};try{data=await res.json();}catch{}return {status:res.status,json:data,cookie:res.headers.get('set-cookie')?.split(';')[0]||'',cookieHeader:res.headers.get('set-cookie')||'',headers:res.headers};
}
async function withServer(work){const server=app.listen(0);try{return await work('http://127.0.0.1:'+server.address().port);}finally{await new Promise(resolve=>server.close(resolve));}}
async function login(base,id='1',password='USER_ONE_PASSWORD',extraHeaders={}){
 return request(base,'/api/member','POST',{entry_type:'leadership',person_id:id,password},'',extraHeaders);
}
test('API responses never allow caching regardless of path capitalization',()=>withServer(async base=>{
 const signedIn=await login(base,'2','USER_TWO_PASSWORD',{'X-Forwarded-For':'198.51.100.219'});
 assert.equal(signedIn.status,200);
 for(const prefix of ['/api','/API','/Api']){
  const session=await request(base,prefix+'/session','GET',null,signedIn.cookie);
  assert.equal(session.status,200);
  assert.equal(session.json.personId,'2');
  assert.equal(session.headers.get('cache-control'),'no-store');
  const denied=await request(base,prefix+'/hub/socials');
  assert.equal(denied.status,401);
  assert.equal(denied.headers.get('cache-control'),'no-store');
  for(const path of [prefix,prefix+'/does-not-exist']){
   const missing=await request(base,path);
   assert.equal(missing.status,404);
   assert.equal(missing.headers.get('cache-control'),'no-store');
  }
 }
}));

test('API body limits and upload content types match case-insensitive routes',()=>withServer(async base=>{
 const payload={photo_data:'x'.repeat(13000)};
 for(const path of ['/api/hub/events','/API/HUB/Events/']){
  assert.equal((await request(base,path,'POST',payload)).status,401);
  assert.equal((await request(base,path,'POST',{photo_data:'x'.repeat(440000)})).status,413);
 }
 for(const path of ['/api/hub/rules','/API/HUB/Rules/','/api/hub/offers','/API/HUB/Offers/']){
  assert.equal((await request(base,path,'PATCH',payload)).status,401);
  assert.equal((await request(base,path,'PATCH',payload,'',{Origin:'https://untrusted.example'})).status,403);
 }
 for(const path of ['/api/resources','/API/Resources/']){
  const response=await fetch(base+path,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:Buffer.from('test')});
  assert.equal(response.status,401);
 }
 assert.equal((await request(base,'/API/member','POST',payload)).status,413);
}));

test('diagnostics is authenticated and exposes integration health only to administrators',()=>withServer(async base=>{
 const path='/api/hub/diagnostics';
 assert.equal((await request(base,path)).status,401);
 const member=await login(base,'2','USER_TWO_PASSWORD',{'X-Forwarded-For':'198.51.100.243'});
 assert.equal(member.status,200);
 const user=await request(base,path,'GET',null,member.cookie);assert.equal(user.status,200);assert.deepEqual(Object.keys(user.json).sort(),['builtAt','version']);
 const socials='/api/hub/socials';assert.equal((await request(base,socials)).status,401);
 const links=await request(base,socials,'GET',null,member.cookie);assert.equal(links.status,200);
 assert.deepEqual(links.json.items.map(item=>item[0]),['Website','Discord','WhatsApp','Facebook Group','Facebook Page','Instagram','TikTok','YouTube','X / Twitter','Reddit']);
 assert.ok(links.json.items.every(item=>new URL(item[1]).protocol==='https:'));
 const admin=await login(base,'1','USER_ONE_PASSWORD',{'X-Forwarded-For':'198.51.100.244'});
 assert.equal(admin.status,200);
 const result=await request(base,path,'GET',null,admin.cookie);assert.equal(result.status,200);assert.equal(Object.hasOwn(result.json,'integrations'),false);assert.ok(Object.values(result.json.integrationHealth).every(v=>v==='Not configured'));
 assert.equal(result.json.integrationHealth['Wix contact integration'],'Not configured');
 const metrics=result.json.serverMetrics;
 assert.ok(metrics.cores>=1);assert.ok(metrics.memoryTotalBytes>0);assert.ok(metrics.processRssBytes>0);
 assert.ok(metrics.memoryAvailableBytes>=0&&metrics.memoryAvailableBytes<=metrics.memoryTotalBytes);
 assert.equal(metrics.cpuSampleCount,0,'test server does not run background sampling');
}));


test('RAM reservation is restricted to the fixed owner account, including against other admins',()=>withServer(async base=>{
 const path='/api/hub/diagnostics/memory-reservation';
 assert.equal((await request(base,path,'PATCH',{enabled:false})).status,401);
 const member=await login(base,'2','USER_TWO_PASSWORD',{'X-Forwarded-For':'198.51.100.217'});
 assert.equal(member.status,200);
 assert.equal((await request(base,path,'PATCH',{enabled:false},member.cookie)).status,403);
 const owner=await login(base,'1','USER_ONE_PASSWORD',{'X-Forwarded-For':'198.51.100.218'});
 assert.equal(owner.status,200);
 try{
  people[1].is_admin=true;
  assert.equal((await request(base,path,'PATCH',{enabled:false},member.cookie)).status,403);
  assert.equal((await request(base,'/api/hub/diagnostics','GET',null,member.cookie)).json.memoryReservation,undefined);
 }finally{people[1].is_admin=false;}
 assert.equal((await request(base,path,'PATCH',{enabled:'false'},owner.cookie)).status,400);
 const result=await request(base,path,'PATCH',{enabled:false},owner.cookie);
 assert.equal(result.status,200);assert.equal(result.json.memoryReservation.enabled,false);
 assert.equal(hostReservationEnabled,false);
 const diagnostics=await request(base,'/api/hub/diagnostics','GET',null,owner.cookie);
 assert.equal(diagnostics.json.memoryReservation.enabled,false);
 assert.ok(['Unknown','Current','Overdue'].includes(diagnostics.json.databaseBackup.status));
}));

test('membership applications are administrator-only and disabled without production credentials',()=>withServer(async base=>{
 const path='/api/hub/portal-applications';
 const id='11111111-1111-4111-8111-111111111111';
 assert.equal((await request(base,path)).status,401);
 assert.equal((await request(base,path+'/'+id,'POST',{decision:'approve'})).status,401);
 assert.equal((await request(base,path+'/'+id+'/resend','POST',{kind:'verify'})).status,401);
 const member=await login(base,'2','USER_TWO_PASSWORD',{'X-Forwarded-For':'198.51.100.241'});
 assert.equal(member.status,200);
 assert.equal((await request(base,path,'GET',null,member.cookie)).status,403);
 assert.equal((await request(base,path+'/'+id,'POST',{decision:'block'},member.cookie)).status,403);
 assert.equal((await request(base,path+'/'+id+'/resend','POST',{kind:'verify'},member.cookie)).status,403);
 const admin=await login(base,'1','USER_ONE_PASSWORD',{'X-Forwarded-For':'198.51.100.242'});
 assert.equal(admin.status,200);
 assert.deepEqual((await request(base,path,'GET',null,admin.cookie)).json,{configured:false,canDecide:false,items:[],nextCursor:null});
 assert.equal((await request(base,path+'/'+id,'POST',{decision:'approve'},admin.cookie)).status,503);
 assert.equal((await request(base,path+'/'+id+'/resend','POST',{kind:'verify'},admin.cookie)).status,503);
}));

test('email confirmation accepts valid tokens behind proxies without weakening API origin checks',()=>withServer(async base=>{
 const http=require('node:http');
 const endpoint=new URL(base+'/email/verify');
 const post=(origin,token)=>new Promise((resolve,reject)=>{
  const headers={Host:'portal.example.org','Content-Type':'application/x-www-form-urlencoded'};
  if(origin)headers.Origin=origin;
  const req=http.request({hostname:endpoint.hostname,port:endpoint.port,path:endpoint.pathname,method:'POST',headers},response=>{
   let body='';response.setEncoding('utf8');response.on('data',chunk=>body+=chunk);
   response.on('end',()=>resolve({status:response.statusCode,body}));
  });
  req.on('error',reject);req.end(new URLSearchParams({token}).toString());
 });
 const previousBase=process.env.PUBLIC_BASE_URL;
 const person=people[1],fields=['email_address','email_enabled','email_enabled_at','email_announcements_enabled','email_announcements_enabled_at','email_pending_tasks','email_pending_announcements','email_pending','email_verify_hash','email_verify_expires','email_prompt_dismissed_at'];
 const before=Object.fromEntries(fields.map(k=>[k,person[k]]));
 const token=crypto.randomBytes(32).toString('hex');
 process.env.PUBLIC_BASE_URL='https://portal.example.org';
 try{
  person.email_pending='person@example.org';
  person.email_verify_hash=crypto.createHash('sha256').update(token).digest('hex');
  person.email_verify_expires=new Date(Date.now()+60_000);
  const landing=await fetch(base+'/email/verify?token='+token);
  assert.equal(landing.status,200);
  assert.equal(person.email_pending,'person@example.org','GET must never consume the token');
  const confirmed=await post('https://different-proxy.example',token);
  assert.equal(confirmed.status,200,'A valid token must not be blocked by an Origin mismatch');
  assert.equal(person.email_address,'person@example.org');
  assert.equal(person.email_enabled,true);
  assert.equal(person.email_announcements_enabled,false);
  assert.equal(person.email_pending,null);
  const replay=await post('https://portal.example.org',token);
  assert.equal(replay.status,400,'A used verification token must not be accepted twice');
  const malformed=await post('https://another.example','not-a-real-token');
  assert.equal(malformed.status,400);
  const apiResponse=await request(base,'/api/lock','POST',null,'',{Origin:'https://another.example'});
  assert.equal(apiResponse.status,403);
  assert.ok(apiResponse.json.error);
 }finally{
  Object.assign(person,before);
  if(previousBase===undefined)delete process.env.PUBLIC_BASE_URL;
  else process.env.PUBLIC_BASE_URL=previousBase;
 }
}));

test('canonical portal pages preserve routing and cache policy',()=>withServer(async base=>{
 for(const path of ['/','/assignments','/announcements','/events','/opportunities','/resources','/saved-files','/recruitment','/polls-feedback','/membership','/getting-started','/account','/settings','/donations','/notifications','/more','/events/']){
  const result=await fetch(base+path);
  assert.equal(result.status,200,path);
  assert.equal(result.headers.get('cache-control'),'no-cache');
 }
 assert.equal((await fetch(base+'/membership-card')).status,404);
 assert.equal((await fetch(base+'/not-a-workspace')).status,404);
}));

test('rank hierarchy, multiple roles and hashing',async()=>{
 assert.equal(RANKS[0],'President');assert.equal(RANKS.at(-1),'Standards Director');
 assert.deepEqual(sortedRoles(['Secretary','President']),['President','Secretary']);
 assert.equal(validRoles(['President','Secretary']),true);
 assert.equal(validRoles(['President','President']),false);
 const encoded=await encodePassword('one-time-test-pass');assert.equal(await verifyPassword('one-time-test-pass',encoded),true);assert.equal(await verifyPassword('incorrect',encoded),false);
});
test('signed sessions expire and cannot be modified',()=>{
 const payload={level:'member',gateType:'leadership',personId:'1',version:1,exp:Date.now()+360000,sid:crypto.randomBytes(32).toString('hex')};
 const token=sign(payload);
 assert.equal(unsign(token).level,'member');assert.equal(unsign(token+'t'),null);
 assert.equal(unsign(sign({...payload,exp:Date.now()-1000})),null);
 assert.equal(unsign(sign({...payload,level:'gate'})),null,'retired entry cookies cannot authenticate');
});

test('typing a name signs in without exposing the member directory',()=>withServer(async base=>{
 const person={id:'920',name:'Application Member',portal_type:'other',is_admin:false,email_address:'new@example.invalid',
  password_hash:pass('PORTAL_INTAKE_PASSWORD'),credential_version:1};
 people.push(person);
 try{
  const list=await request(base,'/api/people-options?entry_type=other');
  assert.equal(list.status,200);
  assert.deepEqual(list.json.people,[]);
  assert.ok(!JSON.stringify(list.json).includes(person.email_address));
  const body={entry_type:'other',password:'PORTAL_INTAKE_PASSWORD'};
  const picked=await request(base,'/api/member','POST',{...body,person_id:person.id});
  assert.equal(picked.status,200);
  assert.equal((await request(base,'/api/member','POST',{...body,email:person.email_address})).status,400);
  const unknown=await request(base,'/api/member','POST',{...body,name:'Unknown Member'});
  const wrong=await request(base,'/api/member','POST',{...body,name:person.name,password:'incorrect'});
  assert.equal(unknown.status,401);
  assert.deepEqual(wrong.json,unknown.json);
  const wrongId=await request(base,'/api/member','POST',{...body,person_id:person.id,password:'incorrect'});
  const missingId=await request(base,'/api/member','POST',{...body,person_id:'9876543219'});
  assert.equal(wrongId.status,401);assert.equal(missingId.status,401);
  assert.deepEqual(wrongId.json,unknown.json);assert.deepEqual(missingId.json,unknown.json);
  const valid=await request(base,'/api/member','POST',{...body,name:' application MEMBER '});
  assert.equal(valid.status,200);
  assert.equal(valid.json.personId,person.id);
 }finally{people.splice(people.indexOf(person),1);}
}));

test('the role descriptions page is public without unlocking private API data',()=>withServer(async base=>{
 const response=await fetch(base+'/roles');assert.equal(response.status,200);assert.match(response.headers.get('content-type'),/text\/html/);assert.equal(response.headers.get('set-cookie'),null);
 const html=await response.text();
 for(const rank of RANKS)assert.ok(html.includes(rank),rank+' is published');
 assert.equal((await request(base,'/api/overview')).status,401);
}));
test('the public sign-in options expose no accounts and completion is owner-only',async()=>{
 const server=app.listen(0);
 try{
  const base='http://127.0.0.1:'+server.address().port;
  assert.equal((await request(base,'/api/overview')).status,401);
  const options=await request(base,'/api/people-options?entry_type=leadership');
  assert.equal(options.status,200);assert.equal(options.cookie,'');
  assert.deepEqual(options.json.people,[]);
  const unknown=await login(base,'2','bad');assert.equal(unknown.status,401);assert.equal(unknown.cookie,'');
  const member=await login(base,'2','USER_TWO_PASSWORD');assert.equal(member.status,200);assert.equal(member.json.admin,false);
  assert.equal((await request(base,'/api/people','POST',{name:'X'},member.cookie)).status,403);
  assert.equal((await request(base,'/api/activity','GET',null,member.cookie)).status,403);
  assert.equal((await request(base,'/api/tasks/101/complete','POST',{},member.cookie)).status,403);
  assert.equal((await request(base,'/api/tasks/102/complete','POST',{},member.cookie)).status,200);
  const owner=await login(base);assert.equal(owner.status,200);assert.equal(owner.json.admin,true);
  assert.equal((await request(base,'/api/tasks/101/complete','POST',{},owner.cookie)).status,200);
  assert.equal((await request(base,'/api/activity','GET',null,owner.cookie)).status,200);
  assert.equal((await request(base,'/api/tasks/102/complete','POST',{},owner.cookie)).status,403);
  const roleTaken=await request(base,'/api/people','POST',{name:'Role Clash',roles:['Treasurer','Events Director'],is_admin:false},owner.cookie);
  assert.equal(roleTaken.status,409);assert.match(roleTaken.json.error,/Treasurer.*Person One/);
  const created=await request(base,'/api/people','POST',{name:'Person Three',roles:['Chief Outreach Officer','Vice President'],password:'another-pass-123',is_admin:true},owner.cookie);
  assert.equal(created.status,201);assert.deepEqual(created.json.roles,['Vice President','Chief Outreach Officer']);assert.equal(created.json.is_admin,true);
  const pending=await request(base,'/api/people','POST',{name:'Person Four',roles:['Events Director'],is_admin:false},owner.cookie);
  assert.equal(pending.status,201);assert.equal(pending.json.has_password,false);
  assert.equal((await login(base,pending.json.id,'random guess')).status,401);
  const tooShort=await request(base,'/api/people','POST',{name:'Person Five',roles:['Secretary'],password:'short'},owner.cookie);
  assert.equal(tooShort.status,400);
  const editClash=await request(base,`/api/people/${pending.json.id}`,'PATCH',{name:'Person Four',roles:['Secretary'],is_admin:false},owner.cookie);
  assert.equal(editClash.status,409);assert.match(editClash.json.error,/Secretary.*Person Two/);
  const activated=await request(base,`/api/people/${pending.json.id}`,'PATCH',{name:'Person Four',roles:['Events Director'],password:'PERSON_FOUR_PASSWORD',is_admin:false},owner.cookie);
  assert.equal(activated.status,200);assert.equal(activated.json.has_password,true);
  const newLogin=await request(base,'/api/member','POST',{entry_type:'leadership',person_id:pending.json.id,password:'PERSON_FOUR_PASSWORD'},member.cookie);
  assert.equal(newLogin.status,200);assert.equal(newLogin.json.admin,false);
  assert.equal((await request(base,'/api/session','GET',null,member.cookie)).json.stage,'locked','a new sign-in rotates the previous session');
  assert.equal((await request(base,'/api/lock','POST',null,newLogin.cookie)).status,200);
  assert.equal((await request(base,'/api/overview','GET',null,newLogin.cookie)).status,401);
  assert.equal((await request(base,'/api/lock','POST',null,newLogin.cookie)).status,200);
  assert.equal((await request(base,'/api/lock','POST')).status,200);
  const missing=await request(base,'/api/not-a-route');assert.equal(missing.status,404);assert.ok(missing.json.error);
  const badDate=await request(base,'/api/tasks','POST',{person_id:'1',title:'Bad date',status:'current',due_date:'2026-02-31'},owner.cookie);assert.equal(badDate.status,400);
 }finally{await new Promise(resolve=>server.close(resolve));}
});

test('malformed, oversized, cross-origin and non-JSON requests fail with useful status codes',()=>withServer(async base=>{
 const malformed=await fetch(base+'/api/member',{method:'POST',headers:jsonHeaders,body:'{'});assert.equal(malformed.status,400);
 const oversized=await request(base,'/api/member','POST',{password:'x'.repeat(13000)});assert.equal(oversized.status,413);
 const wrongType=await request(base,'/api/member','POST',{password:'synthetic'},'',{'Content-Type':'text/plain'});assert.equal(wrongType.status,415);
 const crossOrigin=await request(base,'/api/lock','POST',null,'',{Origin:'https://unrelated.example'});assert.equal(crossOrigin.status,403);
 const differentScheme=await request(base,'/api/lock','POST',null,'',{Origin:base.replace('http:','https:')});assert.equal(differentScheme.status,403);
 const missing=await fetch(base+'/.env');assert.equal(missing.status,404);
}));

test('members cannot call any administrator mutation',()=>withServer(async base=>{
 const member=await login(base,'2','USER_TWO_PASSWORD');assert.equal(member.status,200);
 for(const [method,url] of [['POST','/api/people'],['PATCH','/api/people/1'],['DELETE','/api/people/1'],['POST','/api/tasks'],['PATCH','/api/tasks/101'],['DELETE','/api/tasks/101']]){
  assert.equal((await request(base,url,method,{},member.cookie)).status,403,method+' '+url);
 }
}));

test('phone notification endpoints require personal sign-in and a configured VAPID key',()=>withServer(async base=>{
 assert.equal((await request(base,'/api/push')).status,401);
 const member=await login(base,'2','USER_TWO_PASSWORD');
 assert.equal((await request(base,'/api/push','GET',null,member.cookie)).json.configured,false);
 assert.equal((await request(base,'/api/push/subscription','POST',{
  endpoint:'https://fcm.googleapis.com/fcm/send/example',tasksEnabled:true,announcementsEnabled:true
 },member.cookie)).status,503);
 assert.equal((await request(base,'/api/push/status','POST',{
  endpoint:'https://fcm.googleapis.com/fcm/send/example'
 },member.cookie)).json.subscribed,false);
}));

test('Drive resource library requires portal login and restricts resource changes by role',()=>withServer(async base=>{
 assert.equal((await request(base,'/api/resources')).status,401);
 const member=await login(base,'2','USER_TWO_PASSWORD');
 assert.equal(member.status,200);
 const listing=await request(base,'/api/resources','GET',null,member.cookie);
 assert.equal(listing.status,200);
 const id='1saPzq4v1GdKX6T23bYT';
 for(const suffix of ['/thumbnail','/preview']){
  assert.equal((await request(base,'/api/resources/'+id+suffix)).status,401,
   'Preview bytes must not be available without a personal sign-in');
  assert.equal((await request(base,'/api/resources/'+id+suffix+'?scope=admin','GET',null,member.cookie)).status,403,
   'Members must not preview the administrator folder');
  assert.equal((await request(base,'/api/resources/'+id+suffix,'GET',null,member.cookie)).status,503,
   'Unconfigured Drive credentials must not expose previews');
 }
 assert.deepEqual(listing.json,{configured:false,files:[],canManage:false,scope:'member'});
 for(const [method,url] of [['PATCH','/api/resources/1saPzq4v1GdKX6T23bYT'],['DELETE','/api/resources/1saPzq4v1GdKX6T23bYT']]){
  assert.equal((await request(base,url,method,{name:'Changed.pdf'},member.cookie)).status,403);
 }
 const upload=await fetch(base+'/api/resources',{method:'POST',headers:{Cookie:member.cookie,'Content-Type':'application/octet-stream','X-Resource-Name':encodeURIComponent('Guide.pdf')},body:Buffer.from('file data')});
 assert.equal(upload.status,403);
 const video=await fetch(base+'/api/resources',{method:'POST',headers:{Cookie:member.cookie,'Content-Type':'application/octet-stream','X-Resource-Name':'Clip.mp4'},body:Buffer.from('file data')});
 assert.equal(video.status,503,'Leadership video uploads reach the Drive connection check');
 const admin=await login(base);
 assert.equal(admin.status,200);
 const adminList=await request(base,'/api/resources','GET',null,admin.cookie);
 assert.equal(adminList.status,200);
 assert.equal(adminList.json.configured,false);
 const adminUpload=await fetch(base+'/api/resources',{method:'POST',headers:{Cookie:admin.cookie,'Content-Type':'application/octet-stream','X-Resource-Name':encodeURIComponent('Guide.pdf')},body:Buffer.from('file data')});
 assert.equal(adminUpload.status,503);
}));

test('session cookies are restricted and password changes revoke existing member sessions',()=>withServer(async base=>{
 const admin=await login(base);const member=await login(base,'2','USER_TWO_PASSWORD');
 assert.match(member.cookieHeader,/HttpOnly/);assert.match(member.cookieHeader,/SameSite=Strict/);assert.match(member.cookieHeader,/Path=\//);
 for(const signedIn of [admin,member]){
  const seconds=Number(/Max-Age=(\d+)/.exec(signedIn.cookieHeader)?.[1]);
  assert.ok(seconds>=604795&&seconds<=604800,'personal sign-in sets a seven-day cookie');
 }
 const originalHash=people[1].password_hash,originalVersion=people[1].credential_version;
 try{
  const updated=await request(base,'/api/people/2','PATCH',{name:'Person Two',roles:['Secretary'],is_admin:false,password:'RESET_TEST_PASSWORD'},admin.cookie);assert.equal(updated.status,200);
  assert.equal((await request(base,'/api/overview','GET',null,member.cookie)).status,401);
  assert.equal((await login(base,'2','RESET_TEST_PASSWORD')).status,200);
 }finally{people[1].password_hash=originalHash;people[1].credential_version=originalVersion;}
 const environment=process.env.NODE_ENV;process.env.NODE_ENV='production';
 try{
  const secured=await login(base);
  assert.match(secured.cookieHeader,/; Secure/);
 }finally{process.env.NODE_ENV=environment;}
}));

test('a passwordless administrator placeholder cannot replace the last usable administrator',()=>withServer(async base=>{
 const admin=await login(base);const flags=people.map(p=>p.is_admin);
 people.forEach(p=>{p.is_admin=p.id==='1';});
 people.push({id:'99',name:'Pending Administrator',rank:'Volunteer Coordinator',roles:['Volunteer Coordinator'],portal_type:'leadership',is_admin:true,password_hash:null,credential_version:1});
 try{
  const result=await request(base,'/api/people/1','PATCH',{name:'Person One',roles:['President'],is_admin:false},admin.cookie);
  assert.equal(result.status,400);assert.match(result.json.error,/administrator with a password/);
 }finally{people.pop();people.forEach((p,i)=>{p.is_admin=flags[i];});}
}));

test('completed history is paginated without losing PostgreSQL timestamp precision',()=>withServer(async base=>{
 const admin=await login(base);const start=tasks.length;
 for(let i=0;i<53;i++)tasks.push({id:String(1000+i),person_id:'1',title:'Archived '+i,status:'completed',completed_at:`2026-11-14T01:00:00.${String(999999-i).padStart(6,'0')}Z`});
 try{
  const active=await request(base,'/api/overview?active=1','GET',null,admin.cookie);assert.equal(active.status,200);assert.equal(active.json.tasks.some(t=>t.status==='completed'),false);
  const first=await request(base,'/api/archive','GET',null,admin.cookie);assert.equal(first.status,200);assert.equal(first.json.tasks.length,50);
  assert.ok(first.json.nextCursor);
  const second=await request(base,'/api/archive?before='+first.json.nextCursor,'GET',null,admin.cookie);assert.equal(second.status,200);assert.equal(second.json.nextCursor,null);
  const ids=[...first.json.tasks,...second.json.tasks].map(t=>t.id);assert.equal(new Set(ids).size,ids.length);assert.equal(ids.length,tasks.filter(t=>t.status==='completed').length);
  assert.equal((await request(base,'/api/archive?before=bad-cursor','GET',null,admin.cookie)).status,400);
  assert.equal((await request(base,'/api/archive')).status,401);
 }finally{tasks.splice(start);}
}));

test('admin deactivation clears stale task and announcement opt-in dates',()=>withServer(async base=>{
 const p=people[1],keys=['is_active','email_enabled','email_enabled_at','email_announcements_enabled','email_announcements_enabled_at','email_pending','email_verify_hash','email_verify_expires','email_verification_sent_at','credential_version'];
 const before=Object.fromEntries(keys.map(key=>[key,p[key]]));
 try{
  p.is_active=true;p.email_enabled=true;p.email_announcements_enabled=true;
  p.email_enabled_at=new Date('2026-01-01T00:00:00Z');
  p.email_announcements_enabled_at=new Date('2026-01-01T00:00:00Z');
  const token=crypto.randomBytes(32).toString('hex');
  p.email_pending='pending@example.org';p.email_verify_hash=crypto.createHash('sha256').update(token).digest('hex');
  p.email_verify_expires=new Date(Date.now()+600_000);p.email_verification_sent_at=new Date();
  const attemptVerify=()=>fetch(base+'/email/verify',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token})});
  const session=await login(base,'1','USER_ONE_PASSWORD',{'X-Forwarded-For':'198.51.100.171'});
  assert.equal(session.status,200,'Admin login: '+JSON.stringify(session.json));
  const off=await request(base,'/api/people/2/active','PATCH',{active:false},session.cookie);
  assert.equal(off.status,200,'Deactivate: '+JSON.stringify(off.json));
  assert.equal(p.is_active,false);
  assert.equal(p.email_enabled,false);
  assert.equal(p.email_announcements_enabled,false);
  assert.equal(p.email_enabled_at,null);
  assert.equal(p.email_announcements_enabled_at,null);
  assert.equal(p.email_pending,null);
  assert.equal(p.email_verify_hash,null);
  assert.equal(p.email_verify_expires,null);
  assert.equal((await attemptVerify()).status,400,'deactivated accounts cannot confirm pending email subscriptions');
  const on=await request(base,'/api/people/2/active','PATCH',{active:true},session.cookie);
  assert.equal(on.status,200);
  assert.equal(p.is_active,true);
  assert.equal(p.email_announcements_enabled,false,'reactivation cannot restore an old opt-in');
  assert.equal((await attemptVerify()).status,400,'the old verification link stays revoked after reactivation');
 }finally{Object.assign(p,before);}
}));

test('a successful sign-in does not erase unrelated failures from the same IP',()=>withServer(async base=>{
 const ip={'X-Forwarded-For':'198.51.100.198'};
 for(let i=0;i<9;i++)assert.equal((await login(base,String(9876543100+i),'incorrect',ip)).status,401);
 assert.equal((await login(base,'1','USER_ONE_PASSWORD',ip)).status,200);
 assert.equal((await login(base,'9876543190','incorrect',ip)).status,401);
 assert.equal((await login(base,'9876543191','incorrect',ip)).status,429);
}));

test('browsing the name lists cannot reset personal-password rate limits',()=>withServer(async base=>{
 const ip={'X-Forwarded-For':'198.51.100.42'};
 for(let i=0;i<10;i++)assert.equal((await login(base,'2','incorrect',ip)).status,401);
 assert.equal((await request(base,'/api/people-options?entry_type=other','GET',null,'',ip)).status,200);
 const blocked=await login(base,'2','incorrect',ip);assert.equal(blocked.status,429);assert.ok(Number(blocked.headers.get('retry-after'))>0);
}));

test('alternate spellings of an account ID share one sign-in attempt limit',()=>withServer(async base=>{
 for(let i=0;i<10;i++)assert.equal((await login(base,'0'.repeat(i)+'1','incorrect',{'X-Forwarded-For':'203.0.113.'+(101+i)})).status,401);
 const blocked=await login(base,'000000000000000001','incorrect',{'X-Forwarded-For':'203.0.113.120'});assert.equal(blocked.status,429);assert.ok(Number(blocked.headers.get('retry-after'))>0);
}));

test('expired login counters are reusable without waiting for a full map sweep',()=>withServer(async base=>{
 const ip={'X-Forwarded-For':'198.51.100.253'};
 const attempt=()=>login(base,'9876543210','incorrect',ip);
 for(let i=0;i<10;i++)assert.equal((await attempt()).status,401);
 assert.equal((await attempt()).status,429);
 const clock=Date.now;
 let now=clock();
 Date.now=()=>now;
 try{
  // At 14:59 the counter is still live. Sweep it then, so the next scheduled
  // full sweep is at 15:59, after this counter's 15:00 expiry.
  now+=14*60_000+59_000;
  assert.equal((await login(base,'9876543211','wrong',{'X-Forwarded-For':'198.51.100.252'})).status,401);
  now+=2_000;
  assert.equal((await attempt()).status,401,
   'Expired IP and account counters should reset before the next map-wide sweep');
 }finally{Date.now=clock;}
}));

test('database TLS settings preserve certificate and hostname verification',()=>{
 const {databaseUrl}=require('../src/data/database-url'),{parse}=require('pg-connection-string');
 for(const mode of ['require','prefer','verify-ca']){
  const result=databaseUrl('postgres://test:p%40ss@example.invalid/db?sslmode='+mode+'&channel_binding=require');const url=new URL(result);assert.equal(url.searchParams.get('sslmode'),'verify-full');assert.equal(url.searchParams.get('channel_binding'),'require');assert.equal(url.password,'p%40ss');
  const ssl=parse(result).ssl;assert.ok(ssl);assert.notEqual(ssl.rejectUnauthorized,false);assert.equal(ssl.checkServerIdentity,undefined);
 }
 for(const suffix of ['', '?sslmode=verify-full','?sslmode=disable','?sslmode=require&uselibpqcompat=true']){const raw='postgres://test:unused@localhost/db'+suffix;assert.equal(databaseUrl(raw),raw);}
 const previewUrl='postgres://preview@localhost/preview?host=%2Frun%2Ftmc-preview-109-db';
 assert.equal(databaseUrl(previewUrl),previewUrl);
 assert.equal(parse(previewUrl).host,'/run/tmc-preview-109-db');
 assert.equal(databaseUrl(''),'');assert.throws(()=>databaseUrl('bad secret connection value'),error=>error.message==='Invalid database connection URL');
});

test('member IDs reject ambiguous non-scalar and unsafe numeric input',()=>withServer(async base=>{
 const ip={'X-Forwarded-For':'192.0.2.150'};
 for(const personId of [[1],{id:'1'},1.5,9007199254740992])assert.equal((await login(base,personId,'incorrect',ip)).status,400);
}));

test('email verification can enable announcement alerts without task emails',()=>withServer(async base=>{
 const person=people[1],keys=['email_address','email_enabled','email_enabled_at','email_announcements_enabled','email_announcements_enabled_at','email_pending_tasks','email_pending_announcements','email_pending','email_verify_hash','email_verify_expires'];
 const original=Object.fromEntries(keys.map(k=>[k,person[k]])),token=crypto.randomBytes(32).toString('hex');
 try{
  person.email_pending='announcements@example.org';
  person.email_pending_tasks=false;
  person.email_pending_announcements=true;
  person.email_verify_hash=crypto.createHash('sha256').update(token).digest('hex');
  person.email_verify_expires=new Date(Date.now()+60_000);
  const res=await fetch(base+'/email/verify',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token})});
  assert.equal(res.status,200);
  assert.equal(person.email_address,'announcements@example.org');
  assert.equal(person.email_enabled,false,'announcement-only subscriptions must not enable task mail');
  assert.equal(person.email_announcements_enabled,true);
  assert.ok(person.email_announcements_enabled_at);
 }finally{Object.assign(person,original);}
}));

test('private video endpoints do not expose data when Drive and the Worker are unconfigured',()=>withServer(async base=>{
 const id='1saPzq4v1GdKX6T23bYT';
 assert.equal((await request(base,'/api/resources/'+id+'/video-ticket')).status,401);
 const testPerson={...people[1],id:'9080706050',name:'Video Test Member'};
 people.push(testPerson);
 try{
  const member=await login(base,testPerson.id,'USER_TWO_PASSWORD',{'X-Forwarded-For':'198.51.100.199'});
  assert.equal(member.status,200,'Expected an authenticated video test member');
  for(const query of ['', '?view=legacy', '?view=bad'])assert.equal((await request(base,'/api/resources/'+id+'/video-ticket'+query,'GET',null,member.cookie)).status,400);
  const disabled=await request(base,'/api/resources/'+id+'/video-ticket?view=aaaaaaaaaaaa','GET',null,member.cookie);
  assert.equal(disabled.status,503);
  assert.match(disabled.json.error,/not connected/);
  assert.equal((await request(base,'/api/resources/'+id+'/video-stream?mode=watch','GET',null,member.cookie)).status,503);
  const broker=await request(base,'/api/internal/video-authorize','POST',{id,mode:'watch',ticket:'forged'});
  assert.equal(broker.status,403);
  assert.equal(JSON.stringify(broker.json).includes('accessToken'),false);
 }finally{people.pop();}
}));

test('production entry point starts push delivery even if reminder generation fails',()=>{
 const {spawnSync}=require('node:child_process');
 const cwd=require('node:path').resolve(__dirname,'..');
 const preload=`
  import {createRequire} from 'node:module';
  const require=createRequire(process.cwd()+'/package.json');
  const {Pool}=require('pg');
  const {generateKeys}=require('./src/notifications/push-alerts');
  const keys=generateKeys();
  process.env.VAPID_PUBLIC_KEY=keys.publicKey;
  process.env.VAPID_PRIVATE_KEY=keys.privateKey;
  const http=require('node:http'),listen=http.Server.prototype.listen;
  http.Server.prototype.listen=function(port,...args){return listen.call(this,0,...args);};
  let reminderRan=false,pushRan=false;
  Pool.prototype.query=async function(sql){
   if(sql.startsWith('WITH due AS MATERIALIZED')){
    reminderRan=true;
    throw Error('Synthetic reminder failure');
   }
   if(sql.includes('ORDER BY s.last_checked_at NULLS FIRST,s.id LIMIT 100')){
    pushRan=true;
    setImmediate(()=>{
     if(reminderRan&&pushRan){console.log('Verified independent push sweep');process.exit(0);}
     process.exit(1);
    });
   }
   return {rows:[],rowCount:0};
  };
 `;
 const result=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(preload),'server.js'],{
  cwd,env:{NODE_ENV:'test',SESSION_KEY:'synthetic-startup-test',DATABASE_URL:'postgres://test:test@localhost:5432/mock'},
  encoding:'utf8',timeout:15000
 });
 assert.equal(result.error,undefined);
 assert.equal(result.status,0,result.stderr);
 assert.match(result.stderr,/Notification reminder check failed/);
});

test('server utilization calculations use elapsed CPU and network counters',()=>{
 const {cpuPercent,percentile,networkRate}=require('../src/portal/server-metrics');
 assert.equal(cpuPercent({total:100,idle:50},{total:200,idle:125}),25);
 assert.equal(cpuPercent({total:100,idle:50},{total:100,idle:50}),null);
 assert.equal(cpuPercent({total:100,idle:50},{total:200,idle:170}),null);
 assert.equal(percentile([],0.95),null);
 assert.equal(percentile([...Array(94).fill(0),...Array(6).fill(21)],0.95),21);
 assert.deepEqual(networkRate({received:100,sent:100,at:1000},{received:125100,sent:25100,at:2000}),{receiveMbps:1,sendMbps:0.2});
 assert.equal(networkRate({received:100,sent:100,at:1000},{received:0,sent:0,at:2000}),null);
});

test('account deactivation attempts are limited across changing IP addresses',()=>withServer(async base=>{
 const person={...people[1],id:'87654321',password_hash:pass('DEACTIVATE_TEST_PASSWORD'),credential_version:1,portal_type:'leadership',is_active:true,is_admin:false};
 people.push(person);
 try{
  const session=await login(base,person.id,'DEACTIVATE_TEST_PASSWORD',{'X-Forwarded-For':'198.51.100.244'});
  assert.equal(session.status,200);
  const attempt=i=>request(base,'/api/account/deactivate','POST',{},session.cookie,{'X-Forwarded-For':'192.0.2.'+(100+i)});
  for(let i=0;i<10;i++)assert.equal((await attempt(i)).status,400);
  const blocked=await attempt(10);assert.equal(blocked.status,429);assert.ok(Number(blocked.headers.get('retry-after'))>0);
 }finally{
  people.splice(people.indexOf(person),1);
  for(const [id,session] of sessions)if(String(session.person_id)===person.id)sessions.delete(id);
 }
}));
