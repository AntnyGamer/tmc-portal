'use strict';
const {productionMain}=require('./deployment-env');
const crypto=require('node:crypto');
const {emailAvailable,emailAddress,publicPortalOrigin,sendEmail}=require('../notifications/email-delivery');

const REFERRAL_FIELD='custom.tmc-referral-code-ycwpgzebelmbqrizy';
const SITE_ID='68de9035-aaf3-48d0-93b5-844476b75552';
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const schema=`
 CREATE TABLE IF NOT EXISTS wix_member_provisioning (
  wix_id UUID PRIMARY KEY,
  person_id BIGINT UNIQUE REFERENCES people(id) ON DELETE SET NULL,
  referral_code VARCHAR(8),
  email VARCHAR(254) NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  sent_at TIMESTAMPTZ
 );
`;

const referralCode=value=>typeof value==='string'&&/^[2-9A-HJ-NP-Z]{8}$/i.test(value)?value.toUpperCase():null;

function approvedApplicant(member,from){
 if(member?.status!=='APPROVED'||!uuid.test(member.id||'')||!(Date.parse(member.createdDate)>=Date.parse(from)))return null;
 const email=emailAddress(member.loginEmail);
 const first=typeof member.contact?.firstName==='string'?member.contact.firstName.trim():'';
 const last=typeof member.contact?.lastName==='string'?member.contact.lastName.trim():'';
 const name=first+' '+last;
 if(!email||!first||!last||name.length>100||/[\x00-\x1f\x7f]/.test(name))return null;
 const referral=referralCode(member.contact?.customFields?.[REFERRAL_FIELD]?.value);
 return {id:member.id,email,name,referral,contactId:uuid.test(member.contactId||'')?member.contactId:null};
}
function activationCode(key,id,expires){
 const bytes=crypto.createHmac('sha256',key).update('wix-portal-activation:'+id+':'+new Date(expires).toISOString()).digest();
 return String(bytes.readUInt32BE()%1000000).padStart(6,'0');
}
const digest=(key,code)=>crypto.createHmac('sha256',key).update(code).digest('hex');

async function listApproved(apiKey,from,request=fetch){
 const applicants=[];
 for(let offset=0;;offset+=100){
  const response=await request('https://www.wixapis.com/members/v1/members/query',{
   method:'POST',headers:{Authorization:apiKey,'wix-site-id':SITE_ID,'Content-Type':'application/json'},
   body:JSON.stringify({query:{filter:{status:'APPROVED',createdDate:{$gte:from}},paging:{limit:100,offset}},fieldsets:['FULL']}),
   redirect:'error',signal:AbortSignal.timeout(15000)
  });
  if(!response.ok)throw Error('Wix membership query failed.');
  const data=await response.json();
  if(!Array.isArray(data.members)||!Number.isSafeInteger(data.metadata?.total)||data.metadata.total<0)throw Error('Invalid Wix membership response.');
  for(const member of data.members){
   const applicant=approvedApplicant(member,from);
   if(applicant)applicants.push(applicant);
  }
  if(offset+data.members.length>=data.metadata.total||!data.members.length)break;
 }
 return applicants;
}

async function recoverContactReferral(pool,applicant,apiKey,request){
 if(applicant.referral||!applicant.contactId)return applicant;
 // A contact-only field may not be included in the Members API response.
 // Existing accounts already have a stored snapshot; do not reread their contacts.
 const existing=await pool.query(`SELECT w.sent_at IS NOT NULL AS sent FROM (VALUES ($1::uuid)) applicant(id)
  LEFT JOIN wix_member_provisioning w ON w.wix_id=applicant.id
  WHERE w.wix_id IS NOT NULL OR EXISTS (SELECT 1 FROM people WHERE lower(name)=lower($2) OR lower(email_address)=lower($3))`,
  [applicant.id,applicant.name,applicant.email]);
 if(existing.rowCount)return existing.rows[0].sent?null:applicant;
 const response=await request('https://www.wixapis.com/contacts/v4/contacts/'+applicant.contactId+'?fields=info.extendedFields',{
  headers:{Authorization:apiKey,'wix-site-id':SITE_ID},redirect:'error',signal:AbortSignal.timeout(15000)
 });
 if(!response.ok)throw Error('Wix contact query failed.');
 const data=await response.json();
 if(!data.contact||data.contact.id!==applicant.contactId)throw Error('Unexpected Wix contact response.');
 return {...applicant,referral:referralCode(data.contact.info?.extendedFields?.items?.[REFERRAL_FIELD])};
}

async function provision(pool,applicant,key,now=Date.now()){
 const db=await pool.connect();
 try{
  await db.query('BEGIN');
  // Serialize with the existing administrator account-creation transaction.
  await db.query('SELECT pg_advisory_xact_lock(214,1)');
  const {rows:[existing]}=await db.query(`
   SELECT w.*,p.name,p.email_address,p.is_active,p.password_hash,p.activation_hash
   FROM wix_member_provisioning w LEFT JOIN people p ON p.id=w.person_id WHERE w.wix_id=$1
  `,[applicant.id]);
  let pending=null;
  if(existing){
   // Do not revive a removed account, reset an administrator's code, or send
   // activation instructions to a changed email address.
   const oldCode=existing.sent_at?null:activationCode(key,applicant.id,existing.expires_at);
   if(oldCode!==null&&existing.person_id&&existing.is_active&&!existing.password_hash&&
    existing.email===applicant.email&&existing.email_address===applicant.email&&existing.activation_hash===digest(key,oldCode)){
    let expires=new Date(existing.expires_at),code=oldCode;
    if(+expires<=now){
     expires=new Date(now+86400000);
     code=activationCode(key,applicant.id,expires);
     await db.query('UPDATE people SET activation_hash=$2,activation_expires_at=$3 WHERE id=$1',[existing.person_id,digest(key,code),expires]);
     await db.query('UPDATE wix_member_provisioning SET expires_at=$2 WHERE wix_id=$1',[applicant.id,expires]);
    }
    pending={name:existing.name,code,expires};
   }
  }else{
   const conflict=await db.query(`SELECT 1 FROM people WHERE lower(name)=lower($1) OR lower(email_address)=lower($2)
    UNION ALL SELECT 1 FROM membership_applications WHERE legacy_wix_id=$3 LIMIT 1`,[applicant.name,applicant.email,applicant.id]);
   if(!conflict.rowCount){
    const expires=new Date(now+86400000),code=activationCode(key,applicant.id,expires);
    const {rows:[person]}=await db.query(`INSERT INTO people(name,rank,roles,portal_type,other_label,email_address,activation_hash,activation_expires_at)
     VALUES($1,'Other','{}','other','member',$2,$3,$4) RETURNING id`,[applicant.name,applicant.email,digest(key,code),expires]);
    await db.query('INSERT INTO wix_member_provisioning(wix_id,person_id,referral_code,email,expires_at) VALUES($1,$2,$3,$4,$5)',
     [applicant.id,person.id,applicant.referral,applicant.email,expires]);
    pending={name:applicant.name,code,expires};
   }
  }
  await db.query('COMMIT');
  return pending;
 }catch(error){await db.query('ROLLBACK');throw error;}
 finally{db.release();}
}

async function syncApproved(pool,{apiKey,from,key,request=fetch,deliver=sendEmail}){
 const applicants=await listApproved(apiKey,from,request);
 for(const applicant of applicants){
  try{
   const recovered=await recoverContactReferral(pool,applicant,apiKey,request);
   if(!recovered)continue;
   const pending=await provision(pool,recovered,key);
   if(!pending)continue;
   const url=publicPortalOrigin();
   await deliver({to:applicant.email,subject:'Activate your TMC Portal account',
    text:`Your membership application has been approved.\n\nOpen ${url}/\nChoose Members & volunteers, select ${pending.name}, then find and click "Activate your account".\nEnter the one-time code ${pending.code} and create a portal password. Your code is valid for 24 hours and expires on ${pending.expires.toISOString().slice(0,10)} at ${pending.expires.toISOString().slice(11,16)} UTC.\n\nIf you applied with a referral link, we’ll apply an eligible referral when you activate. You do not need to enter it again.\n\nFor help or a replacement code, contact TMC at themoralcoalition@gmail.com.`,
    idempotencyKey:'wix-activation-'+applicant.id+'-'+(+pending.expires)});
   await pool.query('UPDATE wix_member_provisioning SET sent_at=NOW() WHERE wix_id=$1 AND expires_at=$2 AND sent_at IS NULL',[applicant.id,pending.expires]);
  }catch(error){console.error('Wix member provisioning failed:',error.code||error.name);}
 }
}
function startWixMembershipSync(pool,key){
 // Explicit opt-in, forward-only cutoff, and main branch only. Preview
 // environments must never provision actual members or send activation emails.
 const apiKey=process.env.WIX_MEMBERSHIP_API_KEY,from=process.env.WIX_MEMBERSHIP_SYNC_FROM;
 if(!productionMain()||!apiKey||!from||!Number.isFinite(Date.parse(from))||!emailAvailable())return ()=>{};
 let running=false,stopped=false;
 const tick=async()=>{
  if(running||stopped)return;
  running=true;
  try{await syncApproved(pool,{apiKey,from:new Date(from).toISOString(),key});}
  catch(error){console.error('Wix membership sync failed:',error.code||error.name);}
  finally{running=false;}
 };
 const timer=setInterval(tick,5*60_000);timer.unref();
 const initial=setTimeout(tick,5000);initial.unref();
 return ()=>{stopped=true;clearTimeout(initial);clearInterval(timer);};
}
module.exports={schema,approvedApplicant,syncApproved,startWixMembershipSync};
