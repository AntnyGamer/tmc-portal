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
  if(event?.type!=='contact.updated'||event.data?.unsubscribed!==true)return res.sendStatus(200);
  const email=emailAddress(event.data.email);
  const time=typeof event.created_at==='string'?Date.parse(event.created_at):NaN;
  if(!email||!Number.isFinite(time))return res.sendStatus(400);
  try{
   await (await getDatabase()).query(
    "INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES ($1,'unsubscribed','resend_contact_updated',$2) "+
    "ON CONFLICT(email) DO UPDATE SET status=EXCLUDED.status,source=EXCLUDED.source,recorded_at=EXCLUDED.recorded_at "+
    "WHERE newsletter_consent.status='subscribed'",[email,new Date(time).toISOString()]
   );
  }catch(error){
   console.error('Newsletter withdrawal could not be stored:',error.code||error.name);
   return res.sendStatus(503);
  }
  return res.sendStatus(200);
 });
}

module.exports={registerNewsletterExclusions};
