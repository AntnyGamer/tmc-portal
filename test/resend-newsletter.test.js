'use strict';
const {PGlite,withServer,signSvixWebhook}=require('./helpers/server-harness');

const assert=require('node:assert/strict');
const {test}=require('node:test');
const express=require('express');
const {registerNewsletterExclusions}=require('../src/portal/resend-newsletter');
const {schema,recordApplicationConsent}=require('../src/portal/newsletter-consent');

test('signed Resend withdrawals are sticky, idempotent and confined to approved production configuration',async t=>{
 const key=Buffer.alloc(32,5);
 const env={TMC_DEPLOYMENT_BRANCH:'main',
  TMC_RESEND_NEWSLETTER_WEBHOOK_SECRET:'whsec_'+key.toString('base64')};
 const db=new PGlite();
 t.after(()=>db.close());
 await db.exec('CREATE TABLE membership_applications(id UUID PRIMARY KEY);'+schema);
 const id='605a71a3-9bd3-46b0-b61c-3f1bde21f954';
 await db.query('INSERT INTO membership_applications VALUES($1)',[id]);
 const recipient='fixture@example.test';
 const filtered='suppressed@example.test';
 const time='2026-12-07T18:00:00Z';
 const application={id,email:recipient,submitted_at:'2026-12-07T17:00:00Z',details:{newsletter:true}};
 await recordApplicationConsent(db,application);
 await db.query("INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES($1,'suppressed','fixture',$2)",[filtered,time]);
 const app=express();
 const live=express(), preview=express(), disabled=express();
 registerNewsletterExclusions(live,{env,getDatabase:async()=>db});
 registerNewsletterExclusions(preview,{env:{...env,TMC_DEPLOYMENT_PREVIEW:'true'},getDatabase:async()=>db});
 registerNewsletterExclusions(disabled,{env:{...env,TMC_RESEND_NEWSLETTER_WEBHOOK_SECRET:''},getDatabase:async()=>db});
 app.use('/live',live);
 app.use('/preview',preview);
 app.use('/disabled',disabled);
 const base=await withServer(t,app);

 const payload={type:'contact.updated',created_at:time,data:{email:'Fixture@Example.test',unsubscribed:true}};
 function submit(event,{scope='live',age=0,modify=false}={}){
  const body=JSON.stringify(event);
  const headers=signSvixWebhook(key,body,{message:'msg_newsletter_fixture',age});
  return fetch(base+'/'+scope+'/api/newsletter/resend-events',{
   method:'POST',headers,
   body:modify?body+' ':body
  });
 }
 const status=async email=>(await db.query('SELECT status,source,recorded_at FROM newsletter_consent WHERE email=$1',[email])).rows[0];
 for(const scope of ['preview','disabled'])assert.equal((await submit(payload,{scope})).status,404);
 assert.equal((await submit(payload,{modify:true})).status,401);
 assert.equal((await submit(payload,{age:301})).status,401);
 assert.equal((await status(recipient)).status,'subscribed');
 assert.equal((await submit(payload)).status,200);
 const later='2026-12-07T19:00:00Z';
 assert.equal((await submit({...payload,created_at:later})).status,200);
 assert.equal((await submit(payload)).status,200);
 assert.equal((await submit({...payload,data:{email:recipient,unsubscribed:false}})).status,200);
 assert.equal((await submit({...payload,data:{email:filtered,unsubscribed:true}})).status,200);
 assert.equal((await submit({...payload,data:{email:'malformed',unsubscribed:true}})).status,400);
 assert.equal(await recordApplicationConsent(db,{...application,submitted_at:'2026-12-07T20:00:00Z'}),false);
 assert.deepEqual(await status(recipient),{status:'unsubscribed',source:'resend_contact_updated',recorded_at:new Date(later)});
 assert.equal((await status(filtered)).status,'suppressed');
 assert.equal((await db.query('SELECT count(*)::int AS count FROM newsletter_consent')).rows[0].count,2);
});
