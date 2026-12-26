'use strict';
const {activeAccountSql}=require('../portal/permissions');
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
// Preserve per-worker hash field order so persisted attempt digests never invalidate across upgrades.
const emailAttemptDigest=(payload,env,{senderFirst=false}={})=>
 crypto.createHash('sha256').update(JSON.stringify(senderFirst?[env.EMAIL_FROM,env.RESEND_API_KEY,payload]:[env.RESEND_API_KEY,env.EMAIL_FROM,payload])).digest('hex');
const emailBackoffSeconds=(attempts,retryAfter,{base=120,factor=2,max=Infinity,floor=0}={})=>
 Math.max(floor,retryAfter||0,Math.min(max,base*factor**attempts));
const EMAIL_VERBS=Object.freeze({
 automatic:'New assignment',missed:'Previous assignment cycle incomplete',overdue:'Assignment overdue',escalated:'Assignment needs follow-up',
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
// Only these two internal queue definitions supply identifiers to the SQL below.
const taskQueue={
 table:'notification_recipients',keys:['notification_id','person_id'],created:'n.created_at',updated:'n.created_at',
 eligible:`JOIN task_notifications n ON n.id=r.notification_id
    JOIN tasks t ON t.id=n.task_id JOIN people owner ON owner.id=t.person_id
    JOIN people p ON p.id=r.person_id
    WHERE ${activeAccountSql('p')}
      AND p.email_enabled AND p.email_address IS NOT NULL AND n.created_at>=p.email_enabled_at
      AND (p.is_admin OR owner.portal_type=p.portal_type OR n.kind='unassigned')
      AND (n.kind NOT IN ('reminder','overdue','escalated','missed','automatic') OR EXISTS(
       SELECT 1 FROM current_task_recipients valid WHERE valid.notification_id=r.notification_id AND valid.person_id=r.person_id))`,
 details:`c.notification_id::text AS notification_id,c.person_id::text AS person_id,c.claim,p.email_address,n.task_title,n.kind,
      CASE WHEN n.kind='reminder' THEN ${builtins.content('deadline')} END AS content,
      CASE WHEN actor.portal_type=p.portal_type OR p.is_admin THEN n.actor_name ELSE 'Administrator' END AS actor_name
   FROM claimed c JOIN people p ON p.id=c.person_id
    JOIN task_notifications n ON n.id=c.notification_id JOIN people actor ON actor.id=n.actor_id`,
 error:'Email delivery attempt failed:',
 deliver(item,origin){
  const {taskFooter}=builtins;
  const verb=EMAIL_VERBS[item.kind]||'Task update';
  const link=origin+'/#notice-'+item.notification_id;
  const details=[['Task',item.task_title],['From',item.actor_name]];
  const message=item.kind==='reminder'?builtins.email('deadline',item.content,{details,link}):{
   subject:`TMC Portal: ${verb}`,text:`${verb}\nTask: ${item.task_title}\nFrom: ${item.actor_name}\n\nOpen your portal: ${link}\n\n${taskFooter}`,
   html:renderEmail({title:verb,details,action:{label:'View task',url:link},footer:[taskFooter]})};
  return sendEmail({to:item.email_address,...message,
   idempotencyKey:`tmc-notice-${item.notification_id}-${item.person_id}`});
 }
};
const announcementQueue={
 table:'portal_announcement_email_recipients',keys:['announcement_id','person_id','revision'],created:'a.created_at',updated:'a.updated_at',
 eligible:`JOIN portal_announcements a ON a.id=r.announcement_id AND a.archived=FALSE
    JOIN people p ON p.id=r.person_id
    WHERE ${activeAccountSql('p')}
      AND p.email_announcements_enabled=TRUE AND p.email_address IS NOT NULL
      AND a.created_at>=p.email_announcements_enabled_at
      AND (p.is_admin=TRUE OR a.audience='all' OR a.audience=p.portal_type)`,
 details:`c.announcement_id::text AS announcement_id,c.person_id::text AS person_id,c.revision,c.claim,
     p.email_address,a.title,a.body,a.creator_name
   FROM claimed c JOIN people p ON p.id=c.person_id
     JOIN portal_announcements a ON a.id=c.announcement_id`,
 error:'Announcement email delivery failed:',
 deliver(item,origin){
  const announcementFooter='Open the portal to view this announcement and other updates from The Moral Coalition. Change announcement emails in Settings > Email alerts.';
  const link=origin+'/#announcement-'+item.announcement_id;
  return sendEmail({to:item.email_address,subject:'TMC Portal announcement: '+item.title,
   text:item.title+'\nFrom: '+item.creator_name+'\n\n'+item.body+'\n\nOpen your portal: '+link+'\n\n'+announcementFooter,
   html:renderEmail({title:item.title,paragraphs:['From: '+item.creator_name,item.body],action:{label:'View announcement',url:link},footer:[announcementFooter]}),
   idempotencyKey:'tmc-announcement-'+item.announcement_id+'-'+item.person_id+'-'+item.revision});
 }
};
const queues=[taskQueue,announcementQueue];
function eligibleRows({table,eligible,created}){
 return `FROM ${table} r ${eligible}
  AND r.email_sent_at IS NULL AND (r.email_attempts=0 OR ${created}>NOW()-INTERVAL '23 hours')
  AND (r.email_claimed_at IS NULL OR r.email_claimed_at<NOW()-INTERVAL '90 seconds')`;
}
async function checkEmailQueue(pool){
 const queries=queues.map(queue=>`SELECT 1 ${eligibleRows(queue)}
  AND (r.email_attempts>=3 OR COALESCE(r.email_next_retry_at,${queue.updated})<NOW()-INTERVAL '10 minutes')`);
 const {rowCount}=await pool.query(queries.join(' UNION ALL ')+' LIMIT 1');
 if(rowCount)throw Error('Email delivery needs attention.');
 return 'No queue issues';
}
function claimSql(queue){
 const keys=queue.keys.map(key=>'r.'+key).join(',');
 const join=queue.keys.map(key=>'r.'+key+'=next.'+key).join(' AND ');
 const order=queue.keys.filter(key=>key!=='person_id').map(key=>'r.'+key).join(',');
 return `WITH next AS (
  SELECT ${keys} ${eligibleRows(queue)}
   AND r.email_attempts<10 AND (r.email_next_retry_at IS NULL OR r.email_next_retry_at<=NOW())
  ORDER BY ${order} LIMIT 1 FOR UPDATE OF r SKIP LOCKED
 ), claimed AS (
  UPDATE ${queue.table} r SET email_claimed_at=NOW(),email_attempts=r.email_attempts+1
  FROM next WHERE ${join}
  RETURNING ${keys},r.email_claimed_at::text AS claim
 ) SELECT ${queue.details}`;
}
async function sendPendingEmails(pool){
 if(!emailAvailable()||processing||Date.now()<providerRetryUntil)return;
 processing=true;
 try{
  let origin;
  for(const queue of queues){
   const sql=claimSql(queue),update='UPDATE '+queue.table+' SET email_claimed_at=NULL,';
   const claim=queue.keys.length+1;
   const where=queue.keys.map((key,i)=>key+'=$'+(i+1)).concat('email_claimed_at=$'+claim+'::timestamptz').join(' AND ');
   for(let i=0;i<20;i++){
    const {rows:[item]}=await pool.query(sql);
    if(!item)break;
    const params=[...queue.keys.map(key=>item[key]),item.claim];
    try{
     origin??=publicPortalOrigin();
     await queue.deliver(item,origin);
     await pool.query(update+'email_sent_at=NOW() WHERE '+where,params);
    }catch(error){
     console.error(queue.error,error.name||'Error');
     await pool.query(`${update}email_attempts=CASE WHEN $${claim+2} THEN 10 ELSE email_attempts END,
      email_next_retry_at=NOW()+GREATEST($${claim+1}::double precision,LEAST(3600,POWER(3,LEAST(email_attempts,7))*30))*INTERVAL '1 second'
      WHERE ${where}`,[...params,...emailRetryArgs(error)]);
     if(applyRateLimitPause(error))return;
    }
   }
  }
 }catch(error){console.error('Email queue processing failed:',error.code||error.name||'Error');}
 finally{processing=false;}
}
module.exports={emailAvailable,emailAddress,tokenHash,emailAttemptDigest,emailBackoffSeconds,publicPortalOrigin,sendEmail,sendPendingEmails,checkEmailQueue};
