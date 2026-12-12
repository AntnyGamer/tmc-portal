'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const intake=require('../src/portal/membership-intake');
const {processMembershipDelivery,syncContact,syncNewsletter}=require('../src/portal/membership-delivery');
const SITE='https://www.themoralcoalition.org';
const KEY='synthetic-membership-integration-secret';
const CONTACT='d380eeac-cbb7-4828-a25f-e4bdf822ccfb';
const candidate={firstName:'Example',lastName:'Member',email:' Example@Example.invalid ',
 birthdate:'2000-10-11',reason:'I would like to volunteer.',acceptTerms:'2026-11-28-v8',
 subscribe:true,referral:'abcdefgh',captcha:'synthetic-token'};
const ok=data=>({ok:true,json:async()=>data});

test('preview and nonproduction processes cannot enable public membership intake',()=>{
 const fixture={TMC_DEPLOYMENT_BRANCH:'main',NODE_ENV:'production',TMC_PORTAL_APPLICATIONS_ENABLED:'true',
  TMC_APPLICATION_TURNSTILE_SITE_KEY:'site',TMC_APPLICATION_TURNSTILE_SECRET:'turnstile',
  WIX_CONTACT_SYNC_API_KEY:'contacts',RESEND_API_KEY:'resend',EMAIL_FROM:'test@example.invalid',TMC_DEPLOYMENT_PREVIEW:'false'};
 const previous=Object.fromEntries(Object.keys(fixture).map(k=>[k,process.env[k]]));
 try{
  Object.assign(process.env,fixture);
  assert.equal(intake.settings().enabled,true);
  process.env.TMC_PORTAL_APPLICATIONS_ENABLED='false';
  assert.equal(intake.settings().enabled,false);
  assert.equal(intake.settings().review,true);
  process.env.TMC_PORTAL_APPLICATIONS_ENABLED='true';
  process.env.TMC_DEPLOYMENT_PREVIEW='true';
  assert.equal(intake.settings().enabled,false);
  assert.equal(intake.settings().wixKey,false);
  process.env.TMC_DEPLOYMENT_PREVIEW='false';
  process.env.NODE_ENV='test';
  assert.equal(intake.settings().enabled,false);
 }finally{
  for(const [key,value] of Object.entries(previous)){
   if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
 }
});

test('verifies, reviews, approves and provisions exactly one portal member with durable work',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`
  CREATE TABLE people(id BIGSERIAL PRIMARY KEY,name TEXT,rank TEXT,roles TEXT[],portal_type TEXT,other_label TEXT,
   email_address TEXT,activation_hash TEXT,activation_expires_at TIMESTAMPTZ,is_active BOOLEAN DEFAULT TRUE,password_hash TEXT,member_since DATE);
  ${require('../src/portal/builtin-automations').schema}
  ${intake.schema}
 `);
 const pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
 const posted=intake.parseApplication(candidate);
 assert.equal(posted.email,'example@example.invalid');
 assert.equal(posted.details.referral,'ABCDEFGH');
 assert.equal(posted.details.newsletter,true);
 assert.equal(posted.details.privacyPolicyVersion,'2026-11-28');
 assert.throws(()=>intake.parseApplication({...candidate,acceptTerms:'2026-11-27'}),/current Terms/);
 const minor={...candidate,birthdate:'2010-12-15'};
 const reviewedAt=new Date('2026-12-03T18:00:00Z');
 assert.throws(()=>intake.parseApplication(minor,reviewedAt),/parent or guardian/);
 assert.equal(intake.parseApplication({...minor,parentalPermissionAttested:true},reviewedAt).details.parentalPermissionAttested,true);
 await intake.saveApplication(pool,posted);
 await intake.saveApplication(pool,intake.parseApplication({...candidate,reason:'A duplicate must not replace the first submission.'}));
 assert.deepEqual((await intake.listPortalApplications(pool)).items,[]);
 const {rows:[application]}=await db.query('SELECT * FROM membership_applications');
 assert.equal(application.details.reason,candidate.reason);
 const mails=[];
 await processMembershipDelivery(pool,{key:KEY,deliver:async()=>{throw Error('Synthetic provider outage');}});
 const {rows:[retry]}=await db.query("SELECT attempts,last_error,sent_at,run_at,generation FROM membership_delivery WHERE kind='verify'");
 assert.equal(retry.attempts,1);
 assert.equal(retry.last_error,'delivery_failed');
 assert.equal(retry.sent_at,null);
 assert.ok(retry.run_at>Date.now());
 await db.query("UPDATE membership_delivery SET failed_at=NOW() WHERE kind='verify'");
 const repeated=intake.parseApplication({...candidate,reason:'A retry must not replace the application.'});
 await intake.saveApplication(pool,repeated);
 const {rows:[recentFailure]}=await db.query("SELECT failed_at FROM membership_delivery WHERE kind='verify'");
 assert.ok(recentFailure.failed_at);
 await db.query("UPDATE membership_delivery SET failed_at=NOW()-INTERVAL '11 minutes' WHERE kind='verify'");
 await intake.saveApplication(pool,repeated);
 const {rows:[rescheduled]}=await db.query(`SELECT a.details,d.failed_at,d.generation FROM membership_delivery d
  JOIN membership_applications a ON a.id=d.application_id WHERE d.kind='verify'`);
 assert.equal(rescheduled.failed_at,null);
 assert.equal(rescheduled.generation,retry.generation);
 assert.equal(rescheduled.details.reason,candidate.reason);
 await processMembershipDelivery(pool,{key:KEY,deliver:async mail=>mails.push(mail)});
 assert.equal(mails.length,1);
 let adminView=await intake.listPortalApplications(pool);
 assert.equal(adminView.unverified.length,1);
 assert.equal(adminView.unverified[0].email,posted.email);
 assert.equal(adminView.unverified[0].verifyStatus,'Sent');
 await db.query("UPDATE membership_delivery_history SET sent_at=NOW()-INTERVAL '6 minutes'");
 await intake.resendPortalApplicationEmail({id:application.id,kind:'verify',user:{personId:99},key:KEY,
  adminWrite:async(user,work)=>db.transaction(work),recordActivity:async()=>{}});
 await assert.rejects(intake.resendPortalApplicationEmail({id:application.id,kind:'verify',user:{personId:99},key:KEY,
  adminWrite:async(user,work)=>db.transaction(work),recordActivity:async()=>{}}),{status:429},'a queued resend is rate-limited before the worker sends it');
 assert.equal((await intake.listPortalApplications(pool)).unverified[0].verifyStatus,'Queued for resend');
 const {rows:[resentDelivery]}=await db.query("SELECT generation FROM membership_delivery WHERE application_id=$1 AND kind='verify'",[application.id]);
 assert.notEqual(resentDelivery.generation,retry.generation,'a manual resend gets a fresh provider idempotency key');
 await processMembershipDelivery(pool,{key:KEY,deliver:async mail=>mails.push(mail)});
 assert.equal(mails.length,2);
 adminView=await intake.listPortalApplications(pool);
 assert.equal(adminView.unverified[0].verifyStatus,'Sent');
 await assert.rejects(intake.resendPortalApplicationEmail({id:application.id,kind:'verify',user:{personId:99},key:KEY,
  adminWrite:async(user,work)=>db.transaction(work),recordActivity:async()=>{}}),{status:429},'a recent resend is rate-limited');
 const {rows:[currentApplication]}=await db.query('SELECT * FROM membership_applications WHERE id=$1',[application.id]);
 const token=intake.verificationToken(KEY,application.id,currentApplication.verify_expires_at);
 assert.ok(mails[1].text.includes('#'+token));
 assert.ok(mails[1].html.includes('href="'+mails[1].text.match(/https:\/\/[^\s]+/)[0]+'"'));
 assert.equal(await intake.verifyApplication(pool,KEY,token.slice(0,-1)+(token.endsWith('a')?'b':'a')),false);
 const dismiss={id:application.id,body:{decision:'dismiss'},user:{personId:99},key:KEY,
  adminWrite:async(user,work)=>db.transaction(work),recordActivity:async()=>{}};
 assert.deepEqual(await intake.decidePortalApplication(dismiss),{status:200,body:{ok:true}});
 assert.equal((await intake.listPortalApplications(pool)).unverified.length,0);
 assert.equal(await intake.verifyApplication(pool,KEY,token),true);
 assert.equal(await intake.verifyApplication(pool,KEY,token),true);
 assert.equal((await intake.listPortalApplications(pool)).unverified.length,0);
 await assert.rejects(intake.resendPortalApplicationEmail({id:application.id,kind:'verify',user:{personId:99},key:KEY,
  adminWrite:async(user,work)=>db.transaction(work),recordActivity:async()=>{}}),{status:409},'verified applications cannot receive another verification link');
 assert.equal((await intake.listPortalApplications(pool)).items.length,1);
 assert.equal((await db.query("SELECT count(*)::int AS count FROM membership_delivery WHERE kind='newsletter'")).rows[0].count,1);
 const crmCalls=[];
 const contact={id:CONTACT,info:{name:{first:posted.details.first,last:posted.details.last},
  emails:{items:[{email:posted.email}]},birthdate:posted.details.birthdate,extendedFields:{items:{
   'emailSubscriptions.subscriptionStatus':'SUBSCRIBED',
   'custom.membership-application-reaso-qaxmne':posted.details.reason,
   'custom.tmc-referral-code-ycwpgzebelmbqrizy':posted.details.referral
  }}}};
 const request=async(url,options)=>{
  assert.ok(url.startsWith('https://www.wixapis.com/contacts/v4/contacts'),'delivery uses only Contacts for this applicant');
  crmCalls.push([options.method,url,options.body&&JSON.parse(options.body)]);
  if(url.endsWith('/query'))return ok({contacts:[contact],pagingMetadata:{total:1}});
  if(options.method==='GET')return ok({contact});
  return ok({});
 };
 await processMembershipDelivery(pool,{key:KEY,wixKey:'contacts',request,deliver:null});
 const {rows:pendingJobs}=await db.query("SELECT kind,sent_at FROM membership_delivery WHERE kind IN ('contact','newsletter')");
 assert.equal(pendingJobs.length,2);
 assert.ok(pendingJobs.every(job=>job.sent_at));
 assert.ok(crmCalls.some(([method,url,body])=>method==='POST'&&url.endsWith('/labels')&&body.labelKeys.includes('custom.tmc-membership-application-jCMMp')));
 assert.equal((await db.query('SELECT wix_contact_id FROM membership_applications WHERE id=$1',[application.id])).rows[0].wix_contact_id,CONTACT);
 const input={id:application.id,key:KEY,body:{decision:'approve'},user:{personId:null},
  adminWrite:async(user,work)=>db.transaction(work),recordActivity:async()=>{}};
 assert.equal((await db.query('SELECT * FROM people')).rows.length,0);
 await db.query("UPDATE membership_applications SET details=jsonb_set(details,'{minor}','true') WHERE id=$1",[application.id]);
 await assert.rejects(intake.decidePortalApplication(input),{status:400});
 await db.query("UPDATE membership_applications SET details=jsonb_set(details,'{parentalPermissionAttested}','true') WHERE id=$1",[application.id]);
 const pendingConsent=(await intake.listPortalApplications(pool)).items[0].consent;
 assert.match(pendingConsent,/applicant attests parental permission/);
 assert.doesNotMatch(pendingConsent,/unverified/);
 const approval=input;
 assert.deepEqual(await intake.decidePortalApplication(approval),{status:200,body:{ok:true}});
 await assert.rejects(intake.decidePortalApplication(approval),{status:409});
 const {rows:[person]}=await db.query('SELECT * FROM people');
 assert.equal(person.email_address,posted.email);
 assert.equal(person.password_hash,null);
 const {rows:[membership]}=await db.query(`SELECT p.member_since=(a.decided_at AT TIME ZONE 'America/New_York')::date AS correct
  FROM people p JOIN membership_applications a ON a.person_id=p.id WHERE a.id=$1`,[application.id]);
 assert.equal(membership.correct,true);
 assert.equal((await db.query('SELECT parental_permission_confirmed_at FROM membership_applications WHERE id=$1',[application.id])).rows[0].parental_permission_confirmed_at,null);
 assert.equal(person.activation_hash,crypto.createHmac('sha256',KEY).update(intake.activationCode(KEY,application.id)).digest('hex'));
 assert.deepEqual((await intake.listPortalApplications(pool)).items,[]);
 await processMembershipDelivery(pool,{key:KEY,deliver:async mail=>mails.push(mail)});
 assert.equal(mails.length,4);
 assert.equal(new Set(mails.map(m=>m.idempotencyKey)).size,mails.length);
 assert.ok(mails[3].text.includes(`#${person.id}`));
 const code=intake.activationCode(KEY,application.id);
 assert.match(code,/^[0-9]{6}$/);
 assert.match(mails[3].text,new RegExp('\\b'+code+'\\b'));
 const readableHtml=mails[3].html.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ');
 assert.match(readableHtml,new RegExp('\\b'+code+'\\b'));
 assert.ok(!mails[3].subject.includes(code),'Do not expose the code in the subject');
 assert.ok(mails[3].html.includes(`#${person.id}`));
 assert.ok(mails[3].html.includes('href="'+mails[3].text.match(/Open (https:\/\/[^\n]+)/)[1]+'"'));
 const {rows:[followUp]}=await db.query("SELECT run_at,sent_at FROM membership_delivery WHERE kind='onboarding'");
 assert.ok(followUp.run_at-Date.now()>2*24*3600_000);
 assert.equal(followUp.sent_at,null);
 await db.query("UPDATE membership_delivery SET run_at=NOW() WHERE kind='onboarding'");
 await processMembershipDelivery(pool,{key:KEY,deliver:async mail=>mails.push(mail)});
 const {publicPortalOrigin}=require('../src/notifications/email-delivery');
 for(const url of [publicPortalOrigin()+'/getting-started',...require('../src/portal/social-links').filter(([name])=>name==='Discord'||name==='WhatsApp').map(([,url])=>url)]){
  assert.ok(mails[4].text.includes(url));
  assert.ok(mails[4].html.includes('href="'+url.replace(/&/g,'&amp;')+'"'));
 }
 crmCalls.length=0;
 await processMembershipDelivery(pool,{key:KEY,wixKey:'contacts',request,deliver:null});
 assert.ok(crmCalls.some(([method,url,body])=>method==='POST'&&url.endsWith('/labels')&&body.labelKeys.includes('custom.tmc-member-mM2sS')));
 assert.ok(crmCalls.some(([method,url])=>method==='DELETE'&&url.includes('custom.tmc-membership-application-jCMMp')));
 assert.ok((await db.query("SELECT sent_at FROM membership_delivery WHERE application_id=$1 AND kind='contact'",[application.id])).rows[0].sent_at);

 const {email,details}=intake.parseApplication({...candidate,email:'another@example.invalid'});
 await intake.saveApplication(pool,{email,details});
 const {rows:[sameName]}=await db.query('SELECT id,verify_expires_at FROM membership_applications WHERE email=$1',[email]);
 assert.equal(await intake.verifyApplication(pool,KEY,intake.verificationToken(KEY,sameName.id,sameName.verify_expires_at)),true);
 assert.equal((await intake.decidePortalApplication({...approval,id:sameName.id})).status,200);
 const {rows:[native]}=await db.query("SELECT wix_contact_id,details->>'referral' AS referral FROM membership_applications WHERE id=$1",[sameName.id]);
 assert.deepEqual(native,{wix_contact_id:null,referral:'ABCDEFGH'});
 const matching=await db.query('SELECT id,email_address FROM people WHERE name=$1 ORDER BY id',[person.name]);
 assert.deepEqual(matching.rows.map(row=>row.email_address),[posted.email,email]);
 assert.equal(new Set(matching.rows.map(row=>row.id)).size,2);
 const existing=intake.parseApplication({...candidate,email:'existing@example.invalid'});
 await db.query('INSERT INTO people(name,email_address) VALUES($1,$2)',['Existing account','EXISTING@EXAMPLE.INVALID']);
 await intake.saveApplication(pool,existing);
 assert.equal((await db.query('SELECT id FROM membership_applications WHERE email=$1',[existing.email])).rows.length,0);
 const conflicting=intake.parseApplication({...candidate,email:'conflict@example.invalid'});
 await intake.saveApplication(pool,conflicting);
 const {rows:[pending]}=await db.query('SELECT id,verify_expires_at FROM membership_applications WHERE email=$1',[conflicting.email]);
 assert.equal(await intake.verifyApplication(pool,KEY,intake.verificationToken(KEY,pending.id,pending.verify_expires_at)),true);
 await db.query('INSERT INTO people(name,email_address) VALUES($1,$2)',['New portal account','CONFLICT@EXAMPLE.INVALID']);
 await assert.rejects(intake.decidePortalApplication({...approval,id:pending.id}),{status:409});
 assert.equal((await db.query('SELECT status FROM membership_applications WHERE id=$1',[pending.id])).rows[0].status,'pending');
 assert.equal((await db.query('SELECT id FROM people WHERE lower(email_address)=$1',[conflicting.email])).rows.length,1);
 const resendAdmin={id:'1',personId:'1',level:'admin'},noopWrite=(user,fn)=>fn(db);
 const resend=(id,kind)=>intake.resendPortalApplicationEmail({id,kind,user:resendAdmin,key:KEY,adminWrite:noopWrite,recordActivity:async()=>{}});
 await assert.rejects(resend('not-a-uuid','verify'),{status:400});
 await assert.rejects(resend(pending.id,'acknowledge'),{status:400});
 await db.query("UPDATE people SET password_hash='hash' WHERE id=$1",[person.id]);
 await assert.rejects(resend(application.id,'activate'),{status:409});
});

test('public intake has scoped CORS and rejects missing or mismatched Turnstile claims',async t=>{
 const app=express();
 app.use(express.json());
 let captures=0,enabled=true;
 const next=(req,res,callback)=>callback();
 const denied=(req,res)=>res.sendStatus(401);
 intake.registerMembershipIntake(app,{pool:null,key:KEY,ensureDatabase:next,throttle:()=>next,session:denied,
  requireMember:next,requireAdmin:next,urlencoded:express.urlencoded({extended:false}),
  config:()=>({enabled,secret:'test-secret',siteKey:'public-key'}),
  request:async(url,options)=>{
   captures++;
   assert.equal(JSON.parse(options.body).response,candidate.captcha);
   return ok({success:true,hostname:'example.invalid',action:'membership_apply'});
  }});
 app.use((error,req,res,next)=>res.status(error.status||500).json({error:error.message}));
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin='http://127.0.0.1:'+server.address().port;
 const endpoint=origin+intake.APPLY;
 const options=await fetch(endpoint,{method:'OPTIONS',headers:{Origin:SITE}});
 assert.equal(options.status,204);
 assert.equal(options.headers.get('access-control-allow-origin'),SITE);
 assert.equal(options.headers.get('access-control-allow-credentials'),null);
 assert.equal((await fetch(endpoint,{headers:{Origin:'https://example.invalid'}})).status,403);
 assert.deepEqual(await (await fetch(endpoint,{headers:{Origin:SITE}})).json(),{enabled:true,siteKey:'public-key'});
 enabled=false;
 assert.equal((await fetch(endpoint,{headers:{Origin:SITE}})).status,503);
 enabled=true;
 const invalid=await fetch(endpoint,{method:'POST',headers:{Origin:SITE,'Content-Type':'application/json'},body:JSON.stringify(candidate)});
 assert.equal(invalid.status,400);
 assert.equal(captures,1);
 assert.equal((await fetch(origin+'/api/hub/portal-applications')).status,401);
 const confirmation=await fetch(origin+intake.CONFIRM);
 assert.equal(confirmation.status,200);
 const confirmationHtml=await confirmation.text();
 assert.match(confirmationHtml,/<form\b[^>]*\bmethod=["']post["']/i);
 assert.match(confirmationHtml,/<input\b[^>]*\bname=["']token["']/i);
 const badVerify=await fetch(origin+intake.CONFIRM,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:'token=invalid'});
 assert.equal(badVerify.status,400);
});

test('expired delivery claims are not shown as currently sending',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`CREATE TABLE people (id BIGSERIAL PRIMARY KEY,password_hash TEXT,is_active BOOLEAN,email_address TEXT);
  ${intake.schema}
  INSERT INTO membership_applications(id,email,details,status,verify_expires_at)
   VALUES('11111111-1111-4111-8111-111111111111','applicant@example.invalid',
    '{"first":"Applicant","last":"Example"}','unverified',NOW()+INTERVAL '24 hours');
  INSERT INTO membership_delivery(application_id,kind,generation,attempts,claimed_until)
   VALUES('11111111-1111-4111-8111-111111111111','verify','22222222-2222-4222-8222-222222222222',1,NOW()-INTERVAL '2 minutes')`);
 const view=await intake.listPortalApplications({query:db.query.bind(db)});
 assert.equal(view.unverified[0].verifyStatus,'Retrying');
 assert.notEqual(view.unverified[0].verifyStatus,'Sending');
});

test('application review keeps its place when another reviewer clears earlier applications',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`CREATE TABLE people (id BIGSERIAL PRIMARY KEY,password_hash TEXT,is_active BOOLEAN,email_address TEXT); ${intake.schema}
  INSERT INTO membership_applications(id,email,details,status,verify_expires_at,verified_at)
  SELECT ('11111111-1111-4111-8111-'||lpad(n::text,12,'0'))::uuid,
   n||'@example.invalid','{"first":"Applicant","last":"Example"}','pending',NOW(),
   CASE WHEN n<=18 THEN '2026-12-03T21:00:00.123456Z'::timestamptz END
  FROM generate_series(1,23) n`);
 const app=express(),pass=(req,res,next)=>next();
 intake.registerMembershipIntake(app,{pool:{query:db.query.bind(db)},key:KEY,ensureDatabase:pass,
  throttle:()=>pass,session:pass,requireMember:pass,requireAdmin:pass,urlencoded:express.urlencoded({extended:false}),
  config:()=>({review:true})});
 app.use((error,req,res,next)=>res.sendStatus(error.status||500));
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const endpoint='http://127.0.0.1:'+server.address().port+'/api/hub/portal-applications';
 const request=query=>fetch(endpoint+query);
 const lastNumber=({id})=>Number(id.slice(-12));
 const first=await (await request('')).json();
 assert.deepEqual(first.items.map(lastNumber),Array.from({length:10},(_,i)=>i+1));
 assert.equal(first.canDecide,true);
 assert.equal(first.nextCursor,first.items.at(-1).id);
 assert.equal((await request('?offset=10')).status,400);
 assert.equal((await request('?before=bad')).status,400);
 assert.equal((await request('?before='+first.nextCursor+'&offset=1')).status,400);
 await db.query("UPDATE membership_applications SET status='blocked' WHERE id IN ($1,$2)",[first.items[0].id,first.nextCursor]);
 const second=await (await request('?before='+first.nextCursor)).json();
 assert.deepEqual(second.items.map(lastNumber),Array.from({length:10},(_,i)=>i+11));
 const last=await (await request('?before='+second.nextCursor)).json();
 assert.deepEqual(last.items.map(lastNumber),[21,22,23]);
 assert.equal(last.nextCursor,null);
});

test('schema initialization preserves existing delivery history idempotently',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`CREATE TABLE people (id BIGSERIAL PRIMARY KEY,password_hash TEXT,is_active BOOLEAN,email_address TEXT);
  ${intake.schema}
  INSERT INTO membership_applications(id,email,details,status,verify_expires_at)
   VALUES('11111111-1111-4111-8111-111111111111','applicant@example.invalid',
    '{"first":"Applicant","last":"Example"}','unverified',NOW()+INTERVAL '24 hours')`);
 const generation=crypto.randomUUID();
 await db.query(`INSERT INTO membership_delivery(application_id,kind,generation,sent_at)
  VALUES($1,'verify',$2,NOW()-INTERVAL '3 minutes')`,['11111111-1111-4111-8111-111111111111',generation]);
 await db.query(`INSERT INTO membership_delivery_history(application_id,kind,recipient,generation)
  VALUES($1,'verify','applicant@example.invalid',$2)`,['11111111-1111-4111-8111-111111111111',generation]);
 await db.exec(intake.schema);
 const {rows:[history]}=await db.query("SELECT recipient,sent_at FROM membership_delivery_history WHERE application_id=$1",['11111111-1111-4111-8111-111111111111']);
 assert.equal(history.recipient,'applicant@example.invalid');
 assert.ok(history.sent_at);
 await db.exec(intake.schema);
 assert.equal((await db.query("SELECT count(*)::int AS count FROM membership_delivery_history WHERE application_id=$1",['11111111-1111-4111-8111-111111111111'])).rows[0].count,1,
  'schema initialization does not duplicate the recorded delivery');
});

test('contact sync adopts the existing Wix ID and changes only membership labels',async()=>{
 const calls=[];
 const pool={query:async(sql,values)=>calls.push(['cache',values])};
 const contact={id:CONTACT,info:{emails:{items:[{email:' Example@Example.invalid '}]},
  labelKeys:['custom.unrelated'],'extendedFields':{items:{'emailSubscriptions.subscriptionStatus':'UNSUBSCRIBED'}}}};
 const item={id:crypto.randomUUID(),email:'example@example.invalid',status:'approved',details:{}};
 await syncContact(pool,item,'synthetic-wix-key',async(url,options)=>{
  calls.push([options.method,url,options.body&&JSON.parse(options.body)]);
  if(url.endsWith('/query'))return ok({contacts:[contact],pagingMetadata:{total:1}});
  return ok({});
 });
 assert.deepEqual(calls.map(([method])=>method),['POST','cache','POST','DELETE']);
 assert.deepEqual(calls[2][2],{labelKeys:['custom.tmc-member-mM2sS']});
 assert.match(calls[3][1],/labels\?labelKeys=custom\.tmc-membership-application-jCMMp$/);
 assert.equal(contact.info.extendedFields.items['emailSubscriptions.subscriptionStatus'],'UNSUBSCRIBED');
});

test('contact enrichment fills only missing CRM fields and never writes subscription status',async()=>{
 const email='example@example.invalid';
 const contact={id:CONTACT,revision:3,info:{name:{first:'Existing'},emails:{items:[{email}]},phones:{items:[{phone:'+12025550123'}]},
  extendedFields:{items:{'emailSubscriptions.subscriptionStatus':'SUBSCRIBED','custom.other':'preserve'}}}};
 const item={id:crypto.randomUUID(),email,status:'pending',details:{first:'Application',last:'Person',phone:'+12025550124',
  birthdate:'2000-01-01',address:'Example address',reason:'Help the community',referral:'ABCDEFGH',newsletter:true}};
 const calls=[];
 await syncContact({query:async()=>{}},item,'test',async(url,options)=>{
  const body=options.body&&JSON.parse(options.body);
  calls.push([options.method,body]);
  if(url.endsWith('/query'))return ok({contacts:[contact],pagingMetadata:{total:1}});
  if(options.method==='GET')return ok({contact});
  if(options.method==='PATCH')return ok({contact:{...contact,info:{...contact.info,...body.info}}});
  return ok({});
 });
 assert.deepEqual(calls.map(([method])=>method),['POST','POST','GET','PATCH']);
 assert.deepEqual(calls[3][1],{info:{name:{first:'Existing',last:'Person'},birthdate:'2000-01-01',
  addresses:{items:[{tag:'UNTAGGED',address:{addressLine:'Example address'}}]},extendedFields:{items:{'custom.other':'preserve',
  'custom.membership-application-reaso-qaxmne':'Help the community','custom.tmc-referral-code-ycwpgzebelmbqrizy':'ABCDEFGH'}}},revision:3,allowDuplicates:false});
});

test('newsletter delivers only explicit fresh verified opt-in and never replays an uncertain request',async()=>{
 const email='example@example.invalid',formId='95f40b82-2583-4126-878c-25cf28b7573a';
 const item={email,details:{newsletter:true},verified_at:new Date(),submitted_at:new Date('2026-12-03T12:00:00Z'),attempts:1};
 const calls=[];
 const contact=(status,updatedDate)=>({id:CONTACT,updatedDate,info:{emails:{items:[{email}]},
  extendedFields:{items:{'emailSubscriptions.subscriptionStatus':status}}}});
 const send=(contacts=[],fail=false)=>async(url,options)=>{
  calls.push([url,JSON.parse(options.body)]);
  if(url.endsWith('/query'))return ok({contacts,pagingMetadata:{total:contacts.length}});
  if(fail)throw Error('ambiguous network failure');
  return ok({submission:{id:CONTACT,formId}});
 };
 await syncNewsletter({...item,details:{newsletter:false}},'test',send());
 assert.equal(calls.length,0);
 await syncNewsletter(item,'test',send());
 assert.equal(calls.length,2);
 assert.deepEqual(calls[1][1],{submission:{formId,submissions:{email_18d21:email,subscribe_873f2:true}}});
 calls.length=0;
 await syncNewsletter(item,'test',send([contact('SUBSCRIBED')]));
 await syncNewsletter(item,'test',send([contact('UNSUBSCRIBED','2026-12-03T13:00:00Z')]));
 await syncNewsletter(item,'test',send([contact('UNSUBSCRIBED')]));
 assert.equal(calls.length,3);
 calls.length=0;
 await syncNewsletter(item,'test',send([contact('UNSUBSCRIBED','2026-12-02T12:00:00Z')]));
 assert.equal(calls.length,2);
 await assert.rejects(syncNewsletter(item,'test',send([],true)),{code:'newsletter_delivery_uncertain',permanent:true});
 calls.length=0;
 await assert.rejects(syncNewsletter({...item,attempts:2},'test',send()),{code:'newsletter_delivery_uncertain',permanent:true});
 assert.equal(calls.length,0);
});

test('rejected applicants can reapply with fresh verification while blocked applicants remain blocked',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec(`
  CREATE TABLE people(id BIGSERIAL PRIMARY KEY,name TEXT,rank TEXT,roles TEXT[],portal_type TEXT,other_label TEXT,
   email_address TEXT,activation_hash TEXT,activation_expires_at TIMESTAMPTZ,is_active BOOLEAN DEFAULT TRUE,password_hash TEXT,member_since DATE);
  ${require('../src/portal/builtin-automations').schema}
  ${intake.schema}
 `);
 const pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
 const events=[];
 const admin={id:'1',personId:null,level:'admin'};
 const adminWrite=(user,fn)=>fn(db);
 const recordActivity=async(_db,_user,action,subject)=>{events.push({action,subject});};

 const first=intake.parseApplication({...candidate,email:'reapply@example.invalid'});
 await intake.saveApplication(pool,first);
 const {rows:[app1]}=await db.query('SELECT id,verify_expires_at FROM membership_applications WHERE email=$1',[first.email]);
 const oldToken=intake.verificationToken(KEY,app1.id,app1.verify_expires_at);
 assert.equal(await intake.verifyApplication(pool,KEY,oldToken),true);

 const rejectRes=await intake.decidePortalApplication({id:app1.id,body:{decision:'reject'},user:admin,key:KEY,adminWrite,recordActivity});
 assert.equal(rejectRes.status,200);
 assert.deepEqual(events,[{action:'membership_rejected',subject:'Example Member'}]);
 assert.equal((await intake.listPortalApplications(pool)).items.length,0);
 assert.equal(await intake.verifyApplication(pool,KEY,oldToken),false);

 const second=intake.parseApplication({...candidate,email:'reapply@example.invalid',reason:'Updated application reason'});
 await intake.saveApplication(pool,second);
 const listed=await intake.listPortalApplications(pool);
 assert.equal(listed.items.length,0);
 assert.equal(listed.unverified.length,1);
 assert.equal(listed.unverified[0].reason,'Updated application reason');

 const {rows:[app2]}=await db.query('SELECT id,verify_expires_at FROM membership_applications WHERE email=$1',[second.email]);
 assert.equal(await intake.verifyApplication(pool,KEY,oldToken),false);
 const newToken=intake.verificationToken(KEY,app2.id,app2.verify_expires_at);
 assert.equal(await intake.verifyApplication(pool,KEY,newToken),true);
 assert.equal((await intake.listPortalApplications(pool)).items.length,1);
 assert.equal((await intake.decidePortalApplication({id:app2.id,body:{decision:'approve'},user:admin,key:KEY,adminWrite,recordActivity})).status,200);

 const blockedApp=intake.parseApplication({...candidate,email:'blocked@example.invalid'});
 await intake.saveApplication(pool,blockedApp);
 const {rows:[bApp]}=await db.query('SELECT id,verify_expires_at FROM membership_applications WHERE email=$1',[blockedApp.email]);
 assert.equal(await intake.verifyApplication(pool,KEY,intake.verificationToken(KEY,bApp.id,bApp.verify_expires_at)),true);
 const blockRes=await intake.decidePortalApplication({id:bApp.id,body:{decision:'block'},user:admin,key:KEY,adminWrite,recordActivity});
 assert.equal(blockRes.status,200);
 assert.equal(events.at(-1).action,'membership_blocked');

 await intake.saveApplication(pool,intake.parseApplication({...candidate,email:'blocked@example.invalid',reason:'Second try'}));
 const afterBlocked=await intake.listPortalApplications(pool);
 assert.equal(afterBlocked.unverified.some(item=>item.email==='blocked@example.invalid'),false);
 assert.equal(afterBlocked.items.some(item=>item.email==='blocked@example.invalid'),false);
});


test('the first email verification relays a signed outcome without applicant details',async t=>{
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec('CREATE TABLE people(id BIGSERIAL PRIMARY KEY,email_address TEXT);'+intake.schema);
 const pool={query:db.query.bind(db),connect:async()=>({query:db.query.bind(db),release(){}})};
 const app=express();
 app.use((_req,res,next)=>{res.set('Content-Security-Policy',"default-src 'none'; connect-src 'self'; script-src 'self'; frame-src 'self'; form-action 'self'");next();});
 const noop=(_req,_res,next)=>next();
 intake.registerMembershipIntake(app,{pool,key:KEY,urlencoded:express.urlencoded({extended:false}),ensureDatabase:noop,
  throttle:()=>noop,session:noop,requireMember:noop,requireAdmin:noop,productionAnalytics:true,analyticsKey:KEY});
 const server=app.listen(0,'127.0.0.1');
 await require('node:events').once(server,'listening');
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const origin='http://127.0.0.1:'+server.address().port;
 const confirm=body=>fetch(origin+intake.CONFIRM,{method:'POST',body:new URLSearchParams({token:body})});
 const before=process.env.TMC_WEBSITE_CONTACTS_MODE;
 process.env.TMC_WEBSITE_CONTACTS_MODE='portal';
 try{
  const scenarios=[{email:'new@example.invalid',state:null,flag:'2'},{email:'blocked@example.invalid',state:'suppressed',flag:'1'},
   {email:'existing@example.invalid',state:'subscribed',flag:'1'}];
  for(const {email,state,flag} of scenarios){
   await intake.saveApplication(pool,intake.parseApplication({...candidate,email}));
   if(state)await db.query("INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES($1,$2,'fixture',NOW())",[email,state]);
   const {rows:[stored]}=await db.query('SELECT id,verify_expires_at FROM membership_applications WHERE email=$1',[email]);
   const verification=intake.verificationToken(KEY,stored.id,stored.verify_expires_at);
   const response=await confirm(verification);
   assert.equal(response.status,200);
   assert.match(response.headers.get('content-security-policy'),/frame-src 'self' https:\/\/www.themoralcoalition.org/);
   assert.match(response.headers.get('content-security-policy'),/form-action 'self' https:\/\/www.themoralcoalition.org/);
   assert.equal(response.headers.get('referrer-policy'),'strict-origin');
   const body=await response.text();
   assert.ok(!body.includes(email)&&!body.includes(stored.id)&&!body.includes(verification));
   const [whole,receipt]=body.match(/name="website-analytics-receipt" content="([^"]+)"/)||[];
   assert.ok(whole);
   const parts=receipt.split('.');
   assert.equal(parts[3],flag);
   assert.equal(parts[4],crypto.createHmac('sha256',KEY).update('tmc-analytics-verification-v1\n'+parts.slice(0,4).join('.')).digest('hex'));
   const repeat=await confirm(verification);
   assert.equal(repeat.status,200);
   assert.doesNotMatch(await repeat.text(),/website-analytics-receipt|membership-analytics/);
  }
 }finally{
  if(before===undefined)delete process.env.TMC_WEBSITE_CONTACTS_MODE;
  else process.env.TMC_WEBSITE_CONTACTS_MODE=before;
 }
});
