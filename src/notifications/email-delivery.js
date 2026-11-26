'use strict';
const crypto=require('node:crypto');

// No secrets are bundled into client assets or logged.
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
 const url=new URL(process.env.PUBLIC_BASE_URL||'https://tmc-leadership-portal.onrender.com');
 if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw Error('PUBLIC_BASE_URL must be an HTTPS origin');
 return url.origin;
}
async function sendEmail({to,subject,text,idempotencyKey}){
 if(!emailAvailable())throw Error('Email delivery is not configured.');
 const response=await fetch('https://api.resend.com/emails',{
  method:'POST',headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':idempotencyKey},
  body:JSON.stringify({from:process.env.EMAIL_FROM,to:[to],subject,text}),signal:AbortSignal.timeout(10000)
 });
 // Delivery only uses the HTTP status. Release the unread response stream.
 if(response.body)void response.body.cancel().catch(()=>{});
 if(!response.ok){const error=Error('Email provider rejected the request.');error.status=503;throw error;}
}

let processing=false;
async function sendPendingEmails(pool){
 if(!emailAvailable()||processing)return;
 processing=true;
 try{
  // Claim rows atomically. Multiple app instances cannot send the same job concurrently.
  for(let i=0;i<20;i++){
   const claim=await pool.query(`WITH next AS (
    SELECT r.notification_id,r.person_id FROM notification_recipients r
    JOIN task_notifications n ON n.id=r.notification_id
    JOIN tasks t ON t.id=n.task_id JOIN people owner ON owner.id=t.person_id
    JOIN people p ON p.id=r.person_id
    WHERE p.is_active=TRUE AND p.password_hash IS NOT NULL
      AND p.email_enabled AND p.email_address IS NOT NULL AND n.created_at>=p.email_enabled_at
      AND (p.is_admin OR owner.portal_type=p.portal_type OR n.kind='unassigned')
      AND r.email_sent_at IS NULL AND r.email_attempts<5
      AND (r.email_next_retry_at IS NULL OR r.email_next_retry_at<=NOW())
      AND (r.email_claimed_at IS NULL OR r.email_claimed_at<NOW()-INTERVAL '90 seconds')
    ORDER BY r.notification_id LIMIT 1 FOR UPDATE OF r SKIP LOCKED
   ), claimed AS (
    UPDATE notification_recipients r SET email_claimed_at=NOW(),email_attempts=r.email_attempts+1
    FROM next WHERE r.notification_id=next.notification_id AND r.person_id=next.person_id
    RETURNING r.notification_id,r.person_id
   ) SELECT c.notification_id::text AS notification_id,c.person_id::text AS person_id,p.email_address,n.task_title,n.kind,
      CASE WHEN actor.portal_type=p.portal_type OR p.is_admin THEN n.actor_name ELSE 'Administrator' END AS actor_name
   FROM claimed c JOIN people p ON p.id=c.person_id
    JOIN task_notifications n ON n.id=c.notification_id JOIN people actor ON actor.id=n.actor_id`);
   if(!claim.rows.length)break;
   const item=claim.rows[0];
   try{
    const verb=EMAIL_VERBS[item.kind]||'Task update';
    await sendEmail({to:item.email_address,subject:`TMC Portal: ${verb}`,text:`${verb}\nTask: ${item.task_title}\nFrom: ${item.actor_name}\n\nOpen your portal: ${publicPortalOrigin()}/#notice-${item.notification_id}\n\nManage or disable these emails in your portal account menu.`,idempotencyKey:`tmc-notice-${item.notification_id}-${item.person_id}`});
    await pool.query('UPDATE notification_recipients SET email_sent_at=NOW(),email_claimed_at=NULL WHERE notification_id=$1 AND person_id=$2',[item.notification_id,item.person_id]);
   }catch(error){
    console.error('Email delivery attempt failed:',error.name||'Error');
    await pool.query(`UPDATE notification_recipients SET email_claimed_at=NULL,
      email_next_retry_at=NOW()+LEAST(3600,POWER(3,LEAST(email_attempts,7))*30)*INTERVAL '1 second'
      WHERE notification_id=$1 AND person_id=$2`,[item.notification_id,item.person_id]);
   }
  }
  // Separate preferences and retry state keep announcement mail opt-in only.
  for(let i=0;i<20;i++){
   const claim=await pool.query(`WITH next AS (
    SELECT r.announcement_id,r.person_id,r.revision FROM portal_announcement_email_recipients r
    JOIN portal_announcements a ON a.id=r.announcement_id AND a.archived=FALSE
    JOIN people p ON p.id=r.person_id
    WHERE p.is_active=TRUE AND p.password_hash IS NOT NULL
      AND p.email_announcements_enabled=TRUE AND p.email_address IS NOT NULL
      AND a.created_at>=p.email_announcements_enabled_at
      AND (p.is_admin=TRUE OR a.audience='all' OR a.audience=p.portal_type)
      AND r.email_sent_at IS NULL AND r.email_attempts<5
      AND (r.email_next_retry_at IS NULL OR r.email_next_retry_at<=NOW())
      AND (r.email_claimed_at IS NULL OR r.email_claimed_at<NOW()-INTERVAL '90 seconds')
    ORDER BY r.announcement_id,r.revision LIMIT 1 FOR UPDATE OF r SKIP LOCKED
   ), claimed AS (
    UPDATE portal_announcement_email_recipients r
    SET email_claimed_at=NOW(),email_attempts=r.email_attempts+1
    FROM next WHERE r.announcement_id=next.announcement_id AND r.person_id=next.person_id AND r.revision=next.revision
    RETURNING r.announcement_id,r.person_id,r.revision
   ) SELECT c.announcement_id::text AS announcement_id,c.person_id::text AS person_id,c.revision,
     p.email_address,a.title,a.body,a.creator_name
   FROM claimed c JOIN people p ON p.id=c.person_id
     JOIN portal_announcements a ON a.id=c.announcement_id`);
   if(!claim.rows.length)break;
   const item=claim.rows[0];
   try{
    await sendEmail({to:item.email_address,subject:'TMC Portal announcement: '+item.title,
     text:item.title+'\nFrom: '+item.creator_name+'\n\n'+item.body+'\n\nOpen your portal: '+publicPortalOrigin()+'/#announcement-'+item.announcement_id+'\n\nChange announcement emails in Settings > Email alerts.',
     idempotencyKey:'tmc-announcement-'+item.announcement_id+'-'+item.person_id+'-'+item.revision});
    await pool.query('UPDATE portal_announcement_email_recipients SET email_sent_at=NOW(),email_claimed_at=NULL WHERE announcement_id=$1 AND person_id=$2 AND revision=$3',[item.announcement_id,item.person_id,item.revision]);
   }catch(error){
    console.error('Announcement email delivery failed:',error.name||'Error');
    await pool.query(`UPDATE portal_announcement_email_recipients SET email_claimed_at=NULL,
     email_next_retry_at=NOW()+LEAST(3600,POWER(3,LEAST(email_attempts,7))*30)*INTERVAL '1 second'
     WHERE announcement_id=$1 AND person_id=$2 AND revision=$3`,[item.announcement_id,item.person_id,item.revision]);
   }
  }
 }catch(error){console.error('Email queue processing failed:',error.code||error.name||'Error');}
 finally{processing=false;}
}
module.exports={emailAvailable,emailAddress,tokenHash,publicPortalOrigin,sendEmail,sendPendingEmails};
