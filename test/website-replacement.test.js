'use strict';
const {PGlite,withServer,createPool,signSvixWebhook}=require('./helpers/server-harness');

const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {test}=require('node:test');
const express=require('express');
const {withTransaction}=require('../src/data/transaction');
const campaigns=require('../src/portal/email-campaigns');
const consent=require('../src/portal/newsletter-consent');
const signup=require('../src/portal/newsletter-signup');
const subscribers=require('../src/portal/subscriber-management');
const registration=require('../src/portal/public-event-registration');
const workflows=require('../src/portal/website-automations');
const {registerNewsletterExclusions}=require('../src/portal/resend-newsletter');
const {buildReport,reportDates,registerWebsiteAnalytics}=require('../src/portal/website-analytics');

const webhookKey=Buffer.alloc(32,7);
const env={
 NODE_ENV:'production',TMC_DEPLOYMENT_PREVIEW:'false',TMC_DEPLOYMENT_BRANCH:'main',TMC_EMAIL_CAMPAIGNS_ENABLED:'true',
 TMC_CAMPAIGN_POSTAL_ADDRESS:'Synthetic address',RESEND_API_KEY:'fixture',EMAIL_FROM:'TMC <sender@example.test>',
 TMC_RESEND_NEWSLETTER_WEBHOOK_SECRET:'whsec_'+webhookKey.toString('base64')
};
const profiles=`CREATE TABLE people (
 id BIGINT PRIMARY KEY,name TEXT,email_address TEXT,roles TEXT[] DEFAULT '{}',participation_mode TEXT,password_hash TEXT,
 is_active BOOLEAN DEFAULT TRUE,is_admin BOOLEAN DEFAULT FALSE,extra_permissions TEXT[],email_announcements_enabled BOOLEAN DEFAULT FALSE,portal_activity_at TIMESTAMPTZ,
 portal_type TEXT DEFAULT 'other',credential_version INTEGER DEFAULT 1,activated_at TIMESTAMPTZ
 );
 CREATE TABLE membership_applications(id UUID PRIMARY KEY,verified_at TIMESTAMPTZ,status TEXT,decided_at TIMESTAMPTZ,person_id BIGINT);
 CREATE TABLE hub_activities(id BIGINT PRIMARY KEY,kind TEXT,published BOOLEAN,audience TEXT,review_status TEXT, archived_at TIMESTAMPTZ,
  starts_at TIMESTAMPTZ,ends_at TIMESTAMPTZ,time_zone TEXT,capacity INTEGER,staff_required INTEGER,title TEXT,schedule_revision INTEGER DEFAULT 1,mode TEXT,location TEXT,meeting_url TEXT,updated_at TIMESTAMPTZ DEFAULT NOW(), registration_enabled BOOLEAN NOT NULL DEFAULT FALSE,registration_required BOOLEAN NOT NULL DEFAULT FALSE,registration_deadline TIMESTAMPTZ);
 CREATE TABLE hub_participation(item_id BIGINT,person_id BIGINT,response TEXT,attended_at TIMESTAMPTZ,staff BOOLEAN DEFAULT FALSE);
 CREATE TABLE hub_notices(id BIGSERIAL PRIMARY KEY,person_id BIGINT,kind TEXT,target_id TEXT,reason TEXT,UNIQUE(person_id,kind,target_id,reason));
 `;
async function fixture(t){
 const db=await PGlite.create();
 t.after(()=>db.close());
 await db.exec(profiles+consent.schema+campaigns.schema+signup.schema+registration.schema+workflows.schema);
 const pool=createPool(db);
 return {db,pool};
}
const path='/api/website-management/';
const access=[(req,res,next)=>{
 if(req.get('x-fixture-role')!=='admin')return res.sendStatus(403);
 req.user={personId:'1',level:'admin'};
 next();
}];
const campaign={subject:'News from TMC',blocks:[{type:'text',text:'<script>stay text</script>'},{type:'button',text:'Read',url:'https://example.test/article'}],
 audience:{member:'active',participation:'remote'}};

test('campaign confirmation freezes the audience, skips withdrawals, and safely resumes provider attempts',async t=>{
 const {db,pool}=await fixture(t);
 await db.exec(`INSERT INTO people(id,name,email_address,participation_mode,password_hash,is_admin) VALUES
  (1,'Editor','editor@example.test','remote','fixture',TRUE),
  (2,'Remote member','member@example.test','remote','fixture',FALSE),
  (3,'Suppressed member','blocked@example.test','remote','fixture',FALSE);
  INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES
  ('editor@example.test','subscribed','test',NOW()),('member@example.test','subscribed','test',NOW()),('blocked@example.test','suppressed','test',NOW());`);
 await db.exec("INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES('EDITOR@example.test','subscribed','legacy',NOW())");
 const app=express();
 registerNewsletterExclusions(app,{env,getDatabase:async()=>pool});
 app.use(express.json());
 campaigns.registerCampaigns(app,{pool,access,adminWrite:(_user,work)=>withTransaction(pool,work),env});
 campaigns.registerCampaignUnsubscribe(app,{pool,env});
 subscribers.registerSubscribers(app,{pool,access,env});
 app.use((error,_req,res,_next)=>res.status(error.status??500).json({error:error.message}));
 const url=await withServer(t,app);
 const request=(suffix,body,role='admin')=>fetch(url+path+suffix,{
  method:body===undefined?'GET':'POST',headers:{'x-fixture-role':role,'Content-Type':'application/json'},
  body:body===undefined?undefined:JSON.stringify(body)
 });
 assert.equal((await request('campaigns',undefined,'member')).status,403);
 assert.equal((await request('subscribers',undefined,'member')).status,403);
 const preview=await (await request('campaigns/preview',campaign)).json();
 assert.match(preview.html,/&lt;script&gt;/);
 assert.doesNotMatch(preview.html,/<script>/);
 assert.equal((await request('campaigns/preview',{...campaign,blocks:[{type:'link',text:'Unsafe',url:'javascript:alert(1)'}]})).status,400);
 const audience=await (await request('campaigns/audience',{audience:{...campaign.audience,selected:['MEMBER@example.test','member@example.test']}})).json();
 assert.equal(audience.count,1);
 const saved=await request('campaigns',campaign);
 assert.equal(saved.status,201,await saved.clone().text());
 const {id,revision}=await saved.json();
 const updated=await request('campaigns/'+id,{...campaign,subject:'Updated newsletter',revision});
 assert.equal(updated.status,200);
 assert.equal((await request('campaigns/'+id+'/confirmation?revision='+revision)).status,409);
 const {revision:latest}=await updated.json();
 const confirmed=await (await request('campaigns/'+id+'/confirmation?revision='+latest)).json();
 assert.equal(confirmed.count,2);
 const queue='campaigns/'+id+'/queue';
 assert.equal((await request(queue,{...confirmed,confirm:1})).status,409);
 assert.equal((await request(queue,{...confirmed,confirm:2})).status,202);
 assert.equal((await request(queue,{...confirmed,confirm:2})).status,409);
 await db.exec("UPDATE newsletter_consent SET status='unsubscribed' WHERE email='member@example.test'");
 const sent=[];
 async function deliver(item){
  sent.push(item);
  if(sent.length===1)throw Error('provider response lost');
  return 'fixture-provider-id';
 }
 await campaigns.deliverCampaignRecipient(pool,env,deliver);
 await campaigns.deliverCampaignRecipient(pool,env,deliver);
 await db.exec("UPDATE newsletter_delivery SET retry_at=NOW() WHERE state='pending'");
 await campaigns.deliverCampaignRecipient(pool,env,deliver);
 await campaigns.deliverCampaignRecipient(pool,env,deliver);
 assert.equal(sent.length,2);
 assert.equal(sent[0].to,'editor@example.test');
 assert.equal(sent[0].idempotencyKey,sent[1].idempotencyKey);
 assert.deepEqual(sent[0],sent[1]);
 assert.match(sent[0].headers['List-Unsubscribe'],/newsletter\/unsubscribe/);
 const hook={type:'email.delivered',created_at:new Date().toISOString(),data:{email_id:'fixture-provider-id',to:['editor@example.test']}};
 const payload=JSON.stringify(hook),headers=signSvixWebhook(webhookKey,payload);
 const report=()=>fetch(url+'/api/newsletter/resend-events',{method:'POST',headers,body:payload});
 assert.equal((await report()).status,200);
 assert.equal((await report()).status,200);
 const listing=await (await request('campaigns')).json();
 assert.equal(listing.rows[0].status,'finished');
 assert.equal(listing.rows[0].stats.accepted,1);
 assert.equal(listing.rows[0].stats.delivered,1);
 assert.equal(listing.rows[0].stats.skipped,1);
 const unsubscribe=new URL(sent[0].headers['List-Unsubscribe'].slice(1,-1));
 const stop=()=>fetch(url+unsubscribe.pathname,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'List-Unsubscribe=One-Click'});
 assert.equal((await stop()).status,200);
 await signup.requestSignup(pool,'editor@example.test');
 const verification=[];
 await signup.sendVerification(pool,'test-secret',env,async payload=>verification.push(payload));
 assert.equal(verification.length,1);
 assert.equal((await stop()).status,200);
 const token=verification[0].text.match(/#([a-f0-9.-]+)/)[1];
 assert.deepEqual(await signup.verifySignup(pool,'test-secret',token),{completed:true,subscribed:false});
 const excluded=await (await request('subscribers?status=suppressed')).json();
 assert.equal(excluded.rows.length,1);
 assert.match(await (await request('subscribers/export?status=unsubscribed')).text(),/member@example\.test/);
 assert.equal(subscribers.csvField('=1+1'),"\"'=1+1\"");
});

test('a due article campaign can be cancelled before the first attempt, including after a worker claim',async t=>{
 const {db,pool}=await fixture(t);
 const id=randomUUID();
 await db.exec("INSERT INTO people(id,name,is_admin,password_hash) VALUES(1,'Admin',TRUE,'fixture');"+
  "INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES('subscriber@example.test','subscribed','fixture',NOW())");
 const article={id:'new-page-'+randomUUID(),canonical:'https://www.themoralcoalition.org/blog/post/fixture',digest:'a'.repeat(64)};
 await db.query(`INSERT INTO newsletter_campaign(id,subject,content,audience,article,status,scheduled_at)
  VALUES($1,'Article fixture',$2,$3,$4,'queued',NOW()-INTERVAL '1 minute')`,
 [id,JSON.stringify(campaign.blocks),{member:'',role:'',participation:'',selected:[],query:''},article]);
 await db.query("INSERT INTO newsletter_delivery(campaign,email) VALUES($1,'subscriber@example.test')",[id]);
 const app=express();
 app.use(express.json());
 campaigns.registerCampaigns(app,{pool,access,adminWrite:(_user,work)=>withTransaction(pool,work),env});
 const base=await withServer(t,app);
 const cancel=()=>fetch(base+path+'campaigns/'+id+'/cancel',{
  method:'POST',headers:{'x-fixture-role':'admin','Content-Type':'application/json'},body:'{}'
 });
 await campaigns.deliverCampaignRecipient(pool,env,()=>assert.fail('A cancelled campaign cannot send'),async()=>{
  const response=await cancel();
  assert.equal(response.status,200,await response.clone().text());
  return true;
 });
 const {rows:[row]}=await db.query("SELECT c.status,d.state,d.first_attempt FROM newsletter_campaign c JOIN newsletter_delivery d ON d.campaign=c.id");
 assert.deepEqual(row,{status:'cancelled',state:'skipped',first_attempt:null});
});

test('blog email readiness requires the pinned publication and a public HTML response',async()=>{
 const id='new-page-'+randomUUID(),dig='a'.repeat(64),canonical='https://www.themoralcoalition.org/blog/post/fixture';
 const article={id,digest:dig,canonical};
 const config={TMC_WEBSITE_EDITOR_KEY:'synthetic-auth-website-editor-fixture'};
 let requests=[];
 const pending=campaigns.publishedArticleCheck(config,async url=>{
  requests.push(url);
  return Response.json({ready:false});
 });
 assert.equal(await pending(article),false);
 assert.equal(requests.length,1);
 requests=[];
 const available=campaigns.publishedArticleCheck(config,async (url,options)=>{
  requests.push(url);
  if(url.startsWith('http://127.0.0.1:4174/')){
   assert.equal(new URL(url).searchParams.get('digest'),dig);
   return Response.json({ready:true,canonical});
  }
  assert.equal(url,canonical);
  assert.equal(options.method,'HEAD');
  return new Response(null,{headers:{'Content-Type':'text/html'}});
 });
 assert.equal(await available(article),true);
 assert.equal(requests.length,2);
});

test('standalone signup needs verification, preserves suppression and rejects a withdrawal after the request',async t=>{
 const {db,pool}=await fixture(t);
 const signing='synthetic-signing-secret';
 const mail=[];
 await signup.requestSignup(pool,'new@example.test');
 await signup.requestSignup(pool,'new@example.test');
 assert.equal((await db.query('SELECT * FROM newsletter_verification')).rows.length,1);
 assert.equal((await db.query('SELECT * FROM newsletter_consent')).rows.length,0);
 await signup.sendVerification(pool,signing,env,async item=>mail.push(item));
 assert.equal(mail.length,1);
 const token=mail[0].text.match(/#([a-f0-9.-]+)/)[1];
 assert.deepEqual(await signup.verifySignup(pool,signing,token),{completed:true,subscribed:true});
 assert.equal(await signup.verifySignup(pool,signing,token),false);
 await db.exec(`INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES
  ('SUPPRESSED@example.test','suppressed','fixture',NOW()),('left@example.test','unsubscribed','fixture',NOW()-INTERVAL '1 day'),
  ('RETURNING@example.test','unsubscribed','fixture',NOW()-INTERVAL '1 day');`);
 await signup.requestSignup(pool,'suppressed@example.test');
 assert.equal((await db.query("SELECT * FROM newsletter_verification WHERE email='suppressed@example.test'")).rows.length,0);
 await signup.requestSignup(pool,'left@example.test');
 await signup.sendVerification(pool,signing,env,async item=>mail.push(item));
 const withdrawn=mail[1].text.match(/#([a-f0-9.-]+)/)[1];
 await db.exec("UPDATE newsletter_consent SET recorded_at=NOW() WHERE email='left@example.test'");
 assert.deepEqual(await signup.verifySignup(pool,signing,withdrawn),{completed:true,subscribed:false});
 assert.equal((await db.query("SELECT status FROM newsletter_consent WHERE email='left@example.test'")).rows[0].status,'unsubscribed');
 await signup.requestSignup(pool,'returning@example.test');
 await signup.sendVerification(pool,signing,env,async item=>mail.push(item));
 const fresh=mail[2].text.match(/#([a-f0-9.-]+)/)[1];
 assert.deepEqual(await signup.verifySignup(pool,signing,fresh),{completed:true,subscribed:true});
 assert.deepEqual((await db.query("SELECT DISTINCT status FROM newsletter_consent WHERE lower(email)='returning@example.test'")).rows,
  [{status:'subscribed'}]);
});

test('confirmed public registrations share capacity, protect private events and support cancellation',async t=>{
 const {db,pool}=await fixture(t);
 const first=randomUUID(),second=randomUUID(),privateId=randomUUID();
 await db.exec(`INSERT INTO hub_activities(id,kind,published,audience,review_status,starts_at,time_zone,capacity,title,registration_enabled)
  VALUES(10,'event',TRUE,'all','approved',NOW()+INTERVAL '2 hours','UTC',1,'Service day',TRUE),
  (11,'event',FALSE,'all','approved',NOW()+INTERVAL '2 hours','UTC',1,'Private fixture',TRUE);`);
 await db.query("INSERT INTO hub_event_guest(id,item_id,email,name,status) VALUES($1,10,'one@example.test','One','pending'),($2,10,'two@example.test','Two','pending'),($3,11,'three@example.test','Three','pending')",[first,second,privateId]);
 const key='event-key';
 const token=(action,id,event='10')=>registration.makeToken(key,action,id,event);
 const confirm=(id,event='10')=>registration.confirmRegistration(pool,event,'confirm',key,token('confirm',id,event));
 await assert.rejects(confirm(privateId,'11'),error=>error.status===409);
 await db.exec("INSERT INTO hub_participation(item_id,person_id,response) VALUES(10,99,'going')");
 await assert.rejects(confirm(first),/filled/);
 await db.exec('DELETE FROM hub_participation');
 assert.equal(await confirm(first),'Registration confirmed');
 assert.equal(await confirm(first),'Registration confirmed');
 await assert.rejects(confirm(second),/filled/);
 assert.equal(await registration.confirmRegistration(pool,'10','cancel',key,token('cancel',first)),'Registration cancelled');
 assert.equal(await confirm(second),'Registration confirmed');
 const sent=[];
 await registration.eventRegistrationDelivery(pool,key,env,async item=>sent.push(item));
 await registration.eventRegistrationDelivery(pool,key,env,async item=>sent.push(item));
 assert.equal(sent.length,1);
 assert.equal(sent[0].to,'two@example.test');
 assert.match(sent[0].text,/Service day/);
});

test('event management authorizes the roster and settings, preserves deadline folds, and supports guest check-in',async t=>{
 const {db,pool}=await fixture(t);
 const guest=randomUUID();
 await db.exec(`INSERT INTO people(id,name,is_admin,password_hash) VALUES(1,'Organizer',TRUE,'fixture'),(2,'Portal member',FALSE,'fixture');
  INSERT INTO hub_activities(id,kind,published,audience,review_status,starts_at,time_zone,title)
   VALUES(10,'event',TRUE,'all','approved','2099-11-02T20:00:00Z','America/New_York','Upcoming'),
   (11,'event',TRUE,'all','approved',NOW()-INTERVAL '1 hour','UTC','Check-in');
  INSERT INTO hub_participation(item_id,person_id,response) VALUES(11,2,'going');
  INSERT INTO hub_event_guest(id,item_id,email,name,status)
   SELECT gen_random_uuid(),11,n||'@example.test','Registrant '||n,'pending' FROM generate_series(1,51) AS n;`);
 await db.query("INSERT INTO hub_event_guest(id,item_id,email,name,status) VALUES($1,11,'guest@example.test','Guest with a long name','going')",[guest]);
 const app=express();
 app.use(express.json());
 const pass=(_req,_res,next)=>next();
 registration.registerPublicEvents(app,{pool,key:'fixture-key',env,session:(req,_res,next)=>{
  const admin=req.get('x-fixture-role')==='admin';
  req.user={personId:admin?'1':'2',version:1,level:admin?'admin':'member',gateType:'other'};
  next();
 },requireMember:pass,safeId:id=>/^\d+$/.test(id)?id:null,throttle:()=>pass,restrictOrigin:pass});
 app.use((error,_req,res,_next)=>res.status(error.status??500).json({error:error.message}));
 const base=await withServer(t,app);
 const route=(id=11)=>'/api/hub/events/'+id+'/registration';
 const get=(path,role='admin')=>fetch(base+path,{headers:{'x-fixture-role':role},redirect:'manual'});
 const patch=(path,body)=>fetch(base+path,{method:'PATCH',headers:{'x-fixture-role':'admin','Content-Type':'application/json'},body:JSON.stringify(body)});
 assert.equal((await get(route(),'member')).status,403);
 assert.equal((await get('/event-registration/11/manage')).headers.get('location'),'/events#event-registration-11');
 const first=await (await get(route())).json();
 assert.equal(first.items.length,50);
 assert.equal(first.next,50);
 const second=await (await get(route()+'?offset=50')).json();
 assert.equal(second.items.length,3);
 assert.equal(second.next,null);
 const filtered=await (await get(route()+'?q='+encodeURIComponent('guest@example.test'))).json();
 assert.deepEqual(filtered.items.map(item=>item.guest),[guest]);
 assert.equal(filtered.settings.attendance,true);
 assert.ok((await (await patch(route()+'/guests/'+guest,{attended:true})).json()).attended_at);
 assert.equal((await (await patch(route()+'/guests/'+guest,{attended:false})).json()).attended_at,null);
 const csv=await (await get('/event-registration/11/manage/export')).text();
 assert.match(csv,/guest@example\.test/);
 assert.match(csv,/Portal member/);
 assert.doesNotMatch(csv,/Registrant/);
 const wall='2099-11-01T01:30';
 const result=await patch(route(10),{enabled:true,required:true,deadline:wall,occurrence:'later'});
 assert.equal(result.status,200,await result.clone().text());
 const upcoming=await (await get(route(10))).json();
 assert.equal(upcoming.settings.required,true);
 assert.equal(upcoming.settings.deadline,'2099-11-01T06:30:00.000Z');
 assert.equal(upcoming.settings.publicUrl,null);
 assert.equal((await patch(route(10),{enabled:true,required:true,deadline:'2099-11-03T01:30'})).status,400);
 assert.equal((await patch(route(),{enabled:false,required:false,deadline:''})).status,409);
});

test('rules enqueue once, respect delay and disable switches, and write one existing portal notice',async t=>{
 const {db,pool}=await fixture(t);
 const rule=randomUUID(),skipped=randomUUID();
 await db.exec(`INSERT INTO people(id,name,is_admin,password_hash) VALUES(1,'Admin',TRUE,'fixture');
  INSERT INTO membership_applications(id,verified_at,status) VALUES(gen_random_uuid(),NOW(),'pending');`);
 const insert="INSERT INTO website_automation_rule(id,name,event,action,audience,content,delay_minutes,enabled_at) VALUES($1,'Fixture','application_submitted','portal','admins','Check pending forms',$2,NOW()-INTERVAL '1 minute')";
 await db.query(insert,[rule,0]);
 await db.query(insert,[skipped,10]);
 await workflows.scanAutomationRules(pool,env,fetch);
 await workflows.scanAutomationRules(pool,env,fetch);
 assert.equal((await db.query('SELECT * FROM website_automation_job')).rows.length,2);
 await workflows.deliverAutomation(pool,env,()=>assert.fail('Portal notices do not use email'));
 assert.equal((await db.query('SELECT * FROM hub_notices')).rows.length,1);
 assert.equal(await workflows.deliverAutomation(pool,env,()=>{}),false);
 await db.query("UPDATE website_automation_rule SET enabled_at=NULL WHERE id=$1",[skipped]);
 await db.query("UPDATE website_automation_job SET run_at=NOW() WHERE rule=$1",[skipped]);
 await workflows.deliverAutomation(pool,env,()=>assert.fail('Disabled automation must remain silent'));
 assert.equal((await db.query("SELECT state FROM website_automation_job WHERE rule=$1",[skipped])).rows[0].state,'skipped');
});

test('disabled rule edits persist and a job from an older revision cannot send a notice',async t=>{
 const {db,pool}=await fixture(t);
 const id=randomUUID();
 await db.exec("INSERT INTO people(id,name,is_admin,password_hash) VALUES(1,'Admin',TRUE,'fixture')");
 await db.query(`INSERT INTO website_automation_rule(id,name,event,action,audience,content,delay_minutes)
  VALUES($1,'Original','application_submitted','portal','admins','First message',0)`,[id]);
 const app=express();
 app.use(express.json());
 workflows.registerAutomations(app,{pool,access,adminWrite:(_user,work)=>withTransaction(pool,work),permissionWrite:()=>(_user,work)=>withTransaction(pool,work),env});
 const base=await withServer(t,app);
 const change=await fetch(base+path+'automations',{
  method:'POST',headers:{'x-fixture-role':'admin','Content-Type':'application/json'},
  body:JSON.stringify({id,name:'Edited rule',event:'application_submitted',action:'portal',audience:'admins',
   content:'Updated while disabled',delayMinutes:15,enabled:false})
 });
 assert.equal(change.status,200);
 const {rows:[rule]}=await db.query('SELECT name,enabled_at,content FROM website_automation_rule WHERE id=$1',[id]);
 assert.deepEqual(rule,{name:'Edited rule',enabled_at:null,content:'Updated while disabled'});
 await db.query("UPDATE website_automation_rule SET enabled_at=NOW()-INTERVAL '1 minute' WHERE id=$1",[id]);
 await db.query(`INSERT INTO website_automation_job(rule,event_key,recipient,event,name,action,content,run_at)
  VALUES($1,'fixture',1,'application_submitted','Original','portal','First message',NOW())`,[id]);
 await workflows.deliverAutomation(pool,env,()=>assert.fail('Stale automation must remain silent'));
 assert.equal((await db.query('SELECT state FROM website_automation_job')).rows[0].state,'skipped');
 assert.equal((await db.query('SELECT * FROM hub_notices')).rows.length,0);
});

test('automations editor without automationEmail cannot alter trigger, delay, predicate or enable an email rule',async t=>{
 const {db,pool}=await fixture(t);
 const id=randomUUID();
 await db.exec("INSERT INTO people(id,name,is_admin,password_hash,portal_type,extra_permissions) VALUES(2,'Editor',FALSE,'fixture','leadership',ARRAY['automations'])");
 await db.query(`INSERT INTO website_automation_rule(id,name,event,action,audience,content,delay_minutes,predicate)
  VALUES($1,'Email rule','application_submitted','portal_email','admins','Notice text',60,'always')`,[id]);
 const app=express();app.use(express.json());
 const editor={personId:'2',level:'member',gateType:'leadership',extraPermissions:['automations']};
 const editorAccess=[(req,_res,next)=>{req.user=editor;next();}];
 workflows.registerAutomations(app,{pool,access:editorAccess,adminWrite:(_u,work)=>withTransaction(pool,async db=>work(db,editor)),permissionWrite:()=>(_u,work)=>withTransaction(pool,async db=>work(db,editor)),env:{...env,TMC_AUTOMATION_EMAIL_ENABLED:'true'}});
 const base=await withServer(t,app);
 for(const patch of [{event:'account_activated'},{delayMinutes:0},{predicate:'overdue'},{enabled:true}]){
  const res=await fetch(base+path+'automations',{method:'POST',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({id,name:'Email rule',event:'application_submitted',action:'portal_email',audience:'admins',content:'Notice text',delayMinutes:60,predicate:'always',enabled:false,...patch})});
  assert.equal(res.status,403,JSON.stringify(patch));
 }
});

test('website automation email treats an uncertain attempt as reviewable after sender credentials change',async t=>{
 const {db,pool}=await fixture(t);
 const id=randomUUID(), signal={id:'form:'+randomUUID(),event:'website_form',occurred:new Date().toISOString()};
 const config={...env,TMC_AUTOMATION_EMAIL_ENABLED:'true',TMC_WEBSITE_EDITOR_KEY:'synthetic-automation-website-shared-key'};
 await db.exec(`INSERT INTO people(id,name,is_admin,password_hash,email_address,email_announcements_enabled)
  VALUES(1,'Admin',TRUE,'fixture','admin@example.test',TRUE)`);
 await db.query(`INSERT INTO website_automation_rule(id,name,event,action,audience,content,delay_minutes,enabled_at)
  VALUES($1,'Website form','website_form','email','admins','Check the submission inbox',0,NOW()-INTERVAL '1 minute')`,[id]);
 const read=async(url,options)=>{
  assert.equal(url,'http://127.0.0.1:4174/_manage/automation-events');
  assert.equal(options.headers['X-TMC-Actor'],'0');
  return Response.json([signal]);
 };
 await workflows.scanAutomationRules(pool,config,read);
 await workflows.scanAutomationRules(pool,config,read);
 assert.equal((await db.query('SELECT * FROM website_automation_job')).rows.length,1);
 await workflows.deliverAutomation(pool,config,async mail=>{
  assert.equal(mail.to,'admin@example.test');
  throw Error('Response lost');
 });
 await db.exec('UPDATE website_automation_job SET run_at=NOW()');
 await workflows.deliverAutomation(pool,{...config,RESEND_API_KEY:'changed-synthetic-credential'},
  ()=>assert.fail('A changed provider credential cannot retry an ambiguous send'));
 assert.equal((await db.query('SELECT state FROM website_automation_job')).rows[0].state,'attention');
});

test('GA4 reports compare equivalent periods and handle missing permissions without inventing data',async t=>{
 assert.equal(reportDates({from:'2026-02-29',through:'2026-03-01'}),null);
 const dates=reportDates({from:'2026-11-28',through:'2026-12-02'});
 assert.deepEqual(dates[1],{startDate:'2026-11-23',endDate:'2026-11-27',name:'previous'});
 const requests=[];
 const client={getAccessToken:async()=>({token:'fixture'})};
 const mocked=async (url,request)=>{
  const data=JSON.parse(request.body);
  requests.push(data.requests);
  assert.ok(data.requests.length<=5);
  return Response.json({reports:data.requests.map(()=>({rows:[]}))});
 };
 const result=await buildReport(client,'123456',dates,mocked);
 assert.equal(result.available,true);
 assert.equal(requests.length,4);
 const dimensions=requests.flat().map(job=>job.dimensions.map(d=>d.name));
 assert.deepEqual(dimensions.find(names=>names[0]==='region'),['region','country']);
 assert.deepEqual(dimensions.find(names=>names[0]==='city'),['city','region','country']);
 assert.deepEqual(result.reports.summary.rows,[]);
 assert.equal((await buildReport(client,'123456',dates,async()=>new Response(null,{status:403}))).available,false);
 const app=express();
 registerWebsiteAnalytics(app,{access,env:{},client:null});
 const base=await withServer(t,app);
 const origin=base+path;
 const response=await fetch(origin+'analytics?from=2026-11-28&through=2026-12-02',{headers:{'x-fixture-role':'admin'}});
 assert.equal((await response.json()).available,false);
 const realtime=await fetch(origin+'analytics/realtime',{headers:{'x-fixture-role':'admin'}});
 assert.equal((await realtime.json()).available,false);
});
