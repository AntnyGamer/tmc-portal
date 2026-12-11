'use strict';

const {createHmac,timingSafeEqual}=require('node:crypto');
const express=require('express');
const {productionMain}=require('./deployment-env');
const {independentContacts}=require('./newsletter-consent');
const {emailAddress}=require('../notifications/email-delivery');

function validSignature(req,key){
 const id=req.get('svix-id')??'';
 const timestamp=req.get('svix-timestamp')??'';
 const signatures=req.get('svix-signature')??'';
 if(!Buffer.isBuffer(req.body)||!/^[A-Za-z0-9_-]{1,128}$/.test(id)||!/^\d{10}$/.test(timestamp)||
    Math.abs(Date.now()/1000-Number(timestamp))>300||signatures.length>1024)return false;
 const expected=createHmac('sha256',key).update(id+'.'+timestamp+'.').update(req.body).digest();
 return signatures.split(' ').some(value=>{
  if(!/^v1,[A-Za-z0-9+/]{43}=$/.test(value))return false;
  return timingSafeEqual(expected,Buffer.from(value.slice(3),'base64'));
 });
}

function registerNewsletterExclusions(app,{getDatabase,env=process.env}){
 const secret=env.TMC_RESEND_NEWSLETTER_WEBHOOK_SECRET??'';
 if(!productionMain(env)||!independentContacts(env)||!/^whsec_[A-Za-z0-9+/]{22,128}={0,2}$/.test(secret))return;
 const key=Buffer.from(secret.slice(6),'base64');
 if(key.length<16)return;
 app.post('/api/newsletter/resend-events',express.raw({type:'application/json',limit:'12kb',inflate:false}),async(req,res)=>{
  res.set('Cache-Control','no-store');
  if(!validSignature(req,key))return res.sendStatus(401);
  let event;
  try{event=JSON.parse(req.body.toString('utf8'));}
  catch{return res.sendStatus(400);}
  const type=event?.type;
  const withdrawing=type==='contact.updated'&&event.data?.unsubscribed===true;
  const suppressing=type==='suppression.added';
  const columns={'email.delivered':'delivered_at','email.bounced':'bounced_at','email.failed':'failed_at',
   'email.suppressed':'failed_at','email.complained':'failed_at','email.opened':'opened_at','email.clicked':'clicked_at'};
  const column=Object.hasOwn(columns,type)?columns[type]:null;
  if(!withdrawing&&!suppressing&&!column)return res.sendStatus(200);
  if(['opened_at','clicked_at'].includes(column)&&env.TMC_CAMPAIGN_ENGAGEMENT_EVENTS!=='true')return res.sendStatus(200);
  const email=emailAddress(event.data?.email??event.data?.to?.[0]);
  const time=typeof event.created_at==='string'?Date.parse(event.created_at):NaN;
  if(!email||!Number.isFinite(time))return res.sendStatus(400);
  try{
   const db=await getDatabase();
   if(column){
    const provider=event.data.email_id;
    if(typeof provider!=='string'||!/^[a-z0-9-]{1,100}$/i.test(provider))return res.sendStatus(400);
    const tag=event.data.tags?.tmc_campaign_delivery;
    const id=typeof tag==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(tag)?tag:null;
    const result=await db.query(`UPDATE newsletter_delivery SET ${column}=COALESCE(${column},$4),provider_id=COALESCE(provider_id,$1)
     WHERE (provider_id=$1 OR (provider_id IS NULL AND id=$2)) AND email=$3`,[provider,id,email,new Date(time)]);
    if(!result.rowCount||!['email.complained','email.suppressed'].includes(type))return res.sendStatus(200);
   }
   const suppressed=suppressing||type==='email.complained'||type==='email.suppressed';
   if(suppressed){
    await db.query(`INSERT INTO newsletter_consent(email,status,source,recorded_at)
     VALUES ($1,'suppressed','resend_suppression',$2) ON CONFLICT(email) DO UPDATE
     SET status='suppressed',source=EXCLUDED.source,recorded_at=GREATEST(newsletter_consent.recorded_at,EXCLUDED.recorded_at)
     WHERE newsletter_consent.status<>'suppressed'`,[email,new Date(time)]);
   }else await db.query(
    "INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES ($1,'unsubscribed','resend_contact_updated',$2) "+
    "ON CONFLICT(email) DO UPDATE SET status=EXCLUDED.status,source=EXCLUDED.source,recorded_at=EXCLUDED.recorded_at "+
    "WHERE newsletter_consent.status='subscribed' AND newsletter_consent.recorded_at<=EXCLUDED.recorded_at",[email,new Date(time).toISOString()]
   );
  }catch(error){
   console.error('Newsletter withdrawal could not be stored:',error.code||error.name);
   return res.sendStatus(503);
  }
  return res.sendStatus(200);
 });
}

module.exports={registerNewsletterExclusions};
