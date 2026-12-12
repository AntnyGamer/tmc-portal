'use strict';
const builtins=require('../portal/builtin-automations');
const crypto=require('node:crypto');
const {discardResponseBody,retryAfterSeconds}=require('./provider-response');
const {renderEmail}=require('./email-template');

const emailAvailable=()=>Boolean(process.env.RESEND_API_KEY&&process.env.EMAIL_FROM);
const emailAddress=value=>{
 if(typeof value!=='string')return null;
 const address=value.trim().toLowerCase();
 if(address.length>254||!(/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z]{2,}$/).test(address)||address.includes('..'))return null;
 return address;
};
const tokenHash=token=>crypto.createHash('sha256').update(token).digest('hex');
const EMAIL_VERBS=Object.freeze({
 assigned:'New task assigned',reassigned:'Task reassigned to you',unassigned:'Task reassigned away',
 deadline:'Task deadline changed',reminder:'Task deadline approaching',completed:'Task completed',
 blocked:'Task reported blocked',unblocked:'Task unblocked',need_help:'Member needs help',
 cant_do:'Member cannot complete task'
});
function publicPortalOrigin(){
 const url=new URL(process.env.PUBLIC_BASE_URL||'https://portal.themoralcoalition.org');
 if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('PUBLIC_BASE_URL must be an HTTPS origin');
 return url.origin;
}
async function sendEmail({to,subject,text,html,idempotencyKey,headers,tags,returnId=false},env=process.env){
 if(!env.RESEND_API_KEY||!env.EMAIL_FROM)throw Error('Email delivery is not configured.');
 let response;
 try{
  response=await fetch('https://api.resend.com/emails',{
   method:'POST',headers:{Authorization:`Bearer ${env.RESEND_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':idempotencyKey},
   body:JSON.stringify({from:env.EMAIL_FROM,to:[to],subject,text,...(html?{html}:{}),headers,tags}),signal:AbortSignal.timeout(10000)
  });
 }catch(error){
  throw Object.assign(Error('Email provider request failed.'),{status:503,code:error.code||error.name,cause:error});
 }
 if(response.ok&&returnId){
  const result=await response.json().catch(()=>null);
  if(!/^[a-z0-9-]{1,100}$/i.test(result?.id??''))throw Error('Email provider acceptance could not be confirmed.');
  return result.id;
 }
 discardResponseBody(response);
 if(!response.ok){
  const retryAfter=retryAfterSeconds(response,86400);
  throw Object.assign(Error('Email provider rejected the request.'),{status:503,providerStatus:response.status,retryAfter});
 }
}

let processing=false,providerRetryUntil=0;
function emailRetryArgs(error){
 return [error.retryAfter||0,[400,422].includes(error.providerStatus)];
}
function applyRateLimitPause(error){
 if(error.providerStatus!==429)return false;
 providerRetryUntil=Date.now()+Math.max(30,error.retryAfter||0)*1000;
 return true;
}
async function sendPendingEmails(pool){
 if(!emailAvailable()||processing||Date.now()<providerRetryUntil)return;
 processing=true;
 try{
  let origin;
  const {taskFooter}=builtins;
  const announcementFooter='Open the portal to view this announcement and other updates from The Moral Coalition. Change announcement emails in Settings > Email alerts.';
  // Claim rows atomically. Multiple app instances cannot send the same job concurrently.
  for(let i=0;i<20;i++){
   const {rows:[item]}=await pool.query(`WITH next AS (
    SELECT r.notification_id,r.person_id FROM notification_recipients r
    JOIN task_notifications n ON n.id=r.notification_id
    JOIN tasks t ON t.id=n.task_id JOIN people owner ON owner.id=t.person_id
    JOIN people p ON p.id=r.person_id
    WHERE p.is_active=TRUE AND p.password_hash IS NOT NULL
      AND p.email_enabled AND p.email_address IS NOT NULL AND n.created_at>=p.email_enabled_at
      AND (p.is_admin OR owner.portal_type=p.portal_type OR n.kind='unassigned')
      AND (n.kind<>'reminder' OR ${builtins.enabled('deadline')})
      AND r.email_sent_at IS NULL AND r.email_attempts<10 AND (r.email_attempts=0 OR n.created_at>NOW()-INTERVAL '23 hours')
      AND (r.email_next_retry_at IS NULL OR r.email_next_retry_at<=NOW())
      AND (r.email_claimed_at IS NULL OR r.email_claimed_at<NOW()-INTERVAL '90 seconds')
    ORDER BY r.notification_id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
   ), claimed AS (
    UPDATE notification_recipients r SET email_claimed_at=NOW(),email_attempts=r.email_attempts+1
    FROM next WHERE r.notification_id=next.notification_id AND r.person_id=next.person_id
    RETURNING r.notification_id,r.person_id,r.email_claimed_at::text AS claim
   ) SELECT c.notification_id::text AS notification_id,c.person_id::text AS person_id,c.claim,p.email_address,n.task_title,n.kind,
      CASE WHEN n.kind='reminder' THEN ${builtins.content('deadline')} END AS content,
      CASE WHEN actor.portal_type=p.portal_type OR p.is_admin THEN n.actor_name ELSE 'Administrator' END AS actor_name
   FROM claimed c JOIN people p ON p.id=c.person_id
    JOIN task_notifications n ON n.id=c.notification_id JOIN people actor ON actor.id=n.actor_id`);
   if(!item)break;
   try{
    origin??=publicPortalOrigin();
    const verb=EMAIL_VERBS[item.kind]||'Task update';
    const link=origin+'/#notice-'+item.notification_id;
    const details=[['Task',item.task_title],['From',item.actor_name]];
    const message=item.kind==='reminder'?builtins.email('deadline',item.content,{details,link}):{
     subject:`TMC Portal: ${verb}`,text:`${verb}\nTask: ${item.task_title}\nFrom: ${item.actor_name}\n\nOpen your portal: ${link}\n\n${taskFooter}`,
     html:renderEmail({title:verb,details,action:{label:'View task',url:link},footer:[taskFooter]})};
    await sendEmail({to:item.email_address,...message,
     idempotencyKey:`tmc-notice-${item.notification_id}-${item.person_id}`});
    await pool.query('UPDATE notification_recipients SET email_sent_at=NOW(),email_claimed_at=NULL WHERE notification_id=$1 AND person_id=$2 AND email_claimed_at=$3::timestamptz',[item.notification_id,item.person_id,item.claim]);
   }catch(error){
    console.error('Email delivery attempt failed:',error.name||'Error');
    await pool.query(`UPDATE notification_recipients SET email_claimed_at=NULL,
      email_attempts=CASE WHEN $5 THEN 10 ELSE email_attempts END,
      email_next_retry_at=NOW()+GREATEST($4::double precision,LEAST(3600,POWER(3,LEAST(email_attempts,7))*30))*INTERVAL '1 second'
      WHERE notification_id=$1 AND person_id=$2 AND email_claimed_at=$3::timestamptz`,[item.notification_id,item.person_id,item.claim,...emailRetryArgs(error)]);
    if(applyRateLimitPause(error))return;
   }
  }
  for(let i=0;i<20;i++){
   const {rows:[item]}=await pool.query(`WITH next AS (
    SELECT r.announcement_id,r.person_id,r.revision FROM portal_announcement_email_recipients r
    JOIN portal_announcements a ON a.id=r.announcement_id AND a.archived=FALSE
    JOIN people p ON p.id=r.person_id
    WHERE p.is_active=TRUE AND p.password_hash IS NOT NULL
      AND p.email_announcements_enabled=TRUE AND p.email_address IS NOT NULL
      AND a.created_at>=p.email_announcements_enabled_at
      AND (p.is_admin=TRUE OR a.audience='all' OR a.audience=p.portal_type)
      AND r.email_sent_at IS NULL AND r.email_attempts<10 AND (r.email_attempts=0 OR a.created_at>NOW()-INTERVAL '23 hours')
      AND (r.email_next_retry_at IS NULL OR r.email_next_retry_at<=NOW())
      AND (r.email_claimed_at IS NULL OR r.email_claimed_at<NOW()-INTERVAL '90 seconds')
    ORDER BY r.announcement_id,r.revision LIMIT 1 FOR UPDATE OF r SKIP LOCKED
   ), claimed AS (
    UPDATE portal_announcement_email_recipients r
    SET email_claimed_at=NOW(),email_attempts=r.email_attempts+1
    FROM next WHERE r.announcement_id=next.announcement_id AND r.person_id=next.person_id AND r.revision=next.revision
    RETURNING r.announcement_id,r.person_id,r.revision,r.email_claimed_at::text AS claim
   ) SELECT c.announcement_id::text AS announcement_id,c.person_id::text AS person_id,c.revision,c.claim,
     p.email_address,a.title,a.body,a.creator_name
   FROM claimed c JOIN people p ON p.id=c.person_id
     JOIN portal_announcements a ON a.id=c.announcement_id`);
   if(!item)break;
   try{
    origin??=publicPortalOrigin();
    const link=origin+'/#announcement-'+item.announcement_id;
    await sendEmail({to:item.email_address,subject:'TMC Portal announcement: '+item.title,
     text:item.title+'\nFrom: '+item.creator_name+'\n\n'+item.body+'\n\nOpen your portal: '+link+'\n\n'+announcementFooter,
     html:renderEmail({title:item.title,paragraphs:['From: '+item.creator_name,item.body],action:{label:'View announcement',url:link},footer:[announcementFooter]}),
     idempotencyKey:'tmc-announcement-'+item.announcement_id+'-'+item.person_id+'-'+item.revision});
    await pool.query('UPDATE portal_announcement_email_recipients SET email_sent_at=NOW(),email_claimed_at=NULL WHERE announcement_id=$1 AND person_id=$2 AND revision=$3 AND email_claimed_at=$4::timestamptz',[item.announcement_id,item.person_id,item.revision,item.claim]);
   }catch(error){
    console.error('Announcement email delivery failed:',error.name||'Error');
    await pool.query(`UPDATE portal_announcement_email_recipients SET email_claimed_at=NULL,
     email_attempts=CASE WHEN $6 THEN 10 ELSE email_attempts END,
     email_next_retry_at=NOW()+GREATEST($5::double precision,LEAST(3600,POWER(3,LEAST(email_attempts,7))*30))*INTERVAL '1 second'
     WHERE announcement_id=$1 AND person_id=$2 AND revision=$3 AND email_claimed_at=$4::timestamptz`,[item.announcement_id,item.person_id,item.revision,item.claim,...emailRetryArgs(error)]);
    if(applyRateLimitPause(error))return;
   }
  }
 }catch(error){console.error('Email queue processing failed:',error.code||error.name||'Error');}
 finally{processing=false;}
}
module.exports={emailAvailable,emailAddress,tokenHash,publicPortalOrigin,sendEmail,sendPendingEmails};
