'use strict';

const {emailAddress}=require('../notifications/email-delivery');
const {discardResponseBody}=require('../notifications/provider-response');
const {productionMain}=require('./deployment-env');
const {independentContacts}=require('./newsletter-consent');

const schema=`
 CREATE TABLE IF NOT EXISTS newsletter_contact_sync (
  email VARCHAR(254) PRIMARY KEY REFERENCES newsletter_consent(email) ON DELETE CASCADE,
  status TEXT NOT NULL, checked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), provider_status INTEGER
 );
`;
const order={newest:'n.recorded_at DESC,n.email',oldest:'n.recorded_at,n.email',email:'n.email'};
const statuses=['subscribed','unsubscribed','suppressed'];
const bad=(message,status=400)=>Object.assign(Error(message),{status});

function subscriberFilters(query){
 const status=query.status??'';
 const search=query.q??'';
 const offset=Number(query.offset??0);
 const sort=query.sort??'newest';
 if((status&&!statuses.includes(status))||typeof search!=='string'||search.length>254||
   !Object.hasOwn(order,sort)||!Number.isSafeInteger(offset)||offset<0||offset>100_000)throw bad('Invalid subscriber filters.');
 return {status,search:search.trim().toLowerCase(),offset,sort};
}
async function subscribers(pool,{status,search,offset,sort},limit){
 return (await pool.query(`SELECT n.email,n.status,n.source,n.recorded_at,
  s.status AS sync_status,s.checked_at AS synced_at,s.provider_status
  FROM newsletter_consent n LEFT JOIN newsletter_contact_sync s ON s.email=n.email
  WHERE ($1='' OR n.status=$1) AND ($2='' OR strpos(lower(n.email),$2)>0)
  ORDER BY ${order[sort]} LIMIT $3 OFFSET $4`,[status,search,limit,offset])).rows;
}
function csvField(value){
 const text=String(value instanceof Date?value.toISOString():value??'').replace(/^([\s\uFEFF]*[=+@-]|[\r\n\t])/u,"'$1");
 return '"'+text.replaceAll('"','""')+'"';
}

function registerSubscribers(app,{pool,access,env=process.env,fetcher=fetch}){
 // This optional integration credential is distinct from the domain-scoped sending key.
 const key=productionMain(env)&&independentContacts(env)?env.TMC_RESEND_CONTACTS_KEY:null;
 const base='/api/website-management/subscribers';
 const request=(endpoint,body)=>fetcher('https://api.resend.com'+endpoint,{
  method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
  body:body?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(6000)
 });
 app.get(base,...access,async(req,res)=>{
  const rows=await subscribers(pool,subscriberFilters(req.query),51);
  res.json({rows:rows.slice(0,50),more:rows.length>50,syncAvailable:Boolean(key)});
 });
 app.get(base+'/export',...access,async(req,res)=>{
  const rows=await subscribers(pool,{...subscriberFilters(req.query),offset:0},10001);
  if(rows.length>10000)throw bad('Filter the export to at most 10,000 subscribers.',409);
  const keys=['email','status','source','recorded_at','sync_status','synced_at','provider_status'];
  res.attachment('tmc-newsletter-subscribers.csv').type('text/csv')
   .send([keys.join(','),...rows.map(row=>keys.map(name=>csvField(row[name])).join(','))].join('\r\n'));
 });
 app.post(base+'/sync',...access,async(req,res)=>{
  if(!key)throw bad('Resend contact synchronization is unavailable.',503);
  const email=emailAddress(req.body?.email);
  if(!email)throw bad('Choose a subscriber.');
  const db=await pool.connect();
  let locked=false;
  try{
   const {rows:[lock]}=await db.query('SELECT pg_try_advisory_lock(214,20) AS acquired');
   locked=lock.acquired;
   if(!locked)throw bad('A contact is already being synchronized. Try again shortly.',409);
   const record=async(status,code=null)=>{
    await db.query(`INSERT INTO newsletter_contact_sync(email,status,provider_status) VALUES($1,$2,$3)
     ON CONFLICT(email) DO UPDATE SET status=$2,provider_status=$3,checked_at=NOW()`,[email,status,code]);
    return res.json({status,providerStatus:code});
   };
   const eligible=async()=> (await db.query(`SELECT 1 FROM newsletter_consent n WHERE n.email=$1 AND n.status='subscribed'
    AND NOT EXISTS(SELECT 1 FROM newsletter_consent x WHERE lower(x.email)=$1 AND x.status<>'subscribed')`,[email])).rowCount>0;
   if(!await eligible())throw bad('Only currently subscribed contacts can be synchronized.',409);
   const encoded=encodeURIComponent(email);
   try{
    const suppression=await request('/suppressions/'+encoded);
    discardResponseBody(suppression);
    if(suppression.ok){
     await db.query("UPDATE newsletter_consent SET status='suppressed',source='resend_suppression',recorded_at=NOW() WHERE email=$1",[email]);
     return await record('suppressed');
    }
    if(suppression.status!==404)return await record('error',suppression.status);
    const contact=await request('/contacts/'+encoded);
    if(contact.ok){
     const data=await contact.json();
     if(typeof data.unsubscribed!=='boolean')return await record('error',contact.status);
     if(data.unsubscribed){
      await db.query("UPDATE newsletter_consent SET status='unsubscribed',source='resend_contact_sync',recorded_at=NOW() WHERE email=$1 AND status='subscribed'",[email]);
      return await record('unsubscribed');
     }
     return await record('present');
    }
    discardResponseBody(contact);
    if(contact.status!==404)return await record('error',contact.status);
    if(!await eligible())return await record('excluded');
    // Omitting unsubscribed prevents an update from reactivating an existing contact.
    const created=await request('/contacts',{email});
    discardResponseBody(created);
    return await record(created.ok?'created':'error',created.ok?null:created.status);
   }catch(error){
    if(error.code&&/^[0-9A-Z]{5}$/.test(error.code))throw error;
    return await record('error');
   }
  }finally{
   let failure;
   if(locked)try{await db.query('SELECT pg_advisory_unlock(214,20)');}catch(error){failure=error;}
   db.release(failure);
  }
 });
}

module.exports={schema,registerSubscribers,csvField};
