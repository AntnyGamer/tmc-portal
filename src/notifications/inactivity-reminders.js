'use strict';
const {emailAvailable,sendEmail,publicPortalOrigin,tokenHash}=require('./email-delivery');
const schema=`
 ALTER TABLE people ADD COLUMN IF NOT EXISTS email_inactivity_enabled BOOLEAN NOT NULL DEFAULT FALSE;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS email_pending_inactivity BOOLEAN NOT NULL DEFAULT FALSE;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS portal_last_visit_at TIMESTAMPTZ;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS portal_activity_at TIMESTAMPTZ;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS portal_visit_count INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS inactivity_reminder_for TIMESTAMPTZ;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS inactivity_first_attempt_at TIMESTAMPTZ;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS inactivity_attempted_at TIMESTAMPTZ;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS inactivity_attempts INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS inactivity_sent_at TIMESTAMPTZ;
`;
async function recordPortalVisit(pool,personId){
 await pool.query(`UPDATE people SET portal_activity_at=NOW(),
  portal_visit_count=portal_visit_count+CASE WHEN portal_activity_at IS NULL OR portal_activity_at<=NOW()-INTERVAL '30 minutes' THEN 1 ELSE 0 END,
  portal_last_visit_at=CASE WHEN email_inactivity_enabled THEN NOW() ELSE portal_last_visit_at END
  WHERE id=$1 AND is_active
  AND (portal_activity_at IS NULL OR portal_activity_at<=NOW()-INTERVAL '1 minute'
   OR (email_inactivity_enabled AND (portal_last_visit_at IS NULL OR portal_last_visit_at<=NOW()-INTERVAL '1 minute')))`,[personId]);
}
const escapeHtml=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let processing=false;
async function sendInactivityReminders(pool){
 if(!emailAvailable()||processing)return;
 processing=true;
 try{
  for(let i=0;i<20;i++){
   const {rows:[item]}=await pool.query(`WITH next AS (
    SELECT id FROM people WHERE is_active AND password_hash IS NOT NULL
     AND email_inactivity_enabled AND email_address IS NOT NULL AND (email_pending IS NULL OR email_verify_expires<=NOW())
     AND portal_last_visit_at<=NOW()-INTERVAL '7 days'
     AND (inactivity_reminder_for IS DISTINCT FROM portal_last_visit_at OR
      (inactivity_sent_at IS NULL AND inactivity_attempts<3
       AND inactivity_first_attempt_at>NOW()-INTERVAL '12 hours'
       AND inactivity_attempted_at<=NOW()-INTERVAL '30 minutes'))
    ORDER BY portal_last_visit_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
   ) UPDATE people p SET
    inactivity_attempts=CASE WHEN inactivity_reminder_for=portal_last_visit_at THEN inactivity_attempts+1 ELSE 1 END,
    inactivity_first_attempt_at=CASE WHEN inactivity_reminder_for=portal_last_visit_at THEN inactivity_first_attempt_at ELSE NOW() END,
    inactivity_reminder_for=portal_last_visit_at,inactivity_attempted_at=NOW(),inactivity_sent_at=NULL
   FROM next WHERE p.id=next.id
   RETURNING p.id::text,p.name,p.email_address,p.portal_last_visit_at::text AS visit`);
   if(!item)break;
   // Recheck preferences, address and activity immediately before delivery.
   const current=await pool.query(`SELECT 1 FROM people WHERE id=$1 AND is_active AND password_hash IS NOT NULL
    AND email_inactivity_enabled AND email_address=$2 AND (email_pending IS NULL OR email_verify_expires<=NOW()) AND portal_last_visit_at=$3`,[item.id,item.email_address,item.visit]);
   if(!current.rows.length)continue;
   const portal=publicPortalOrigin()+'/';
   const greeting='Hi '+item.name+',';
   const message='It has been a week since your last visit to the TMC Portal. Check in whenever you have a chance to see new announcements, upcoming events, and ways to get involved with The Moral Coalition.';
   const help='If you need help getting involved or accessing the portal, email themoralcoalition@gmail.com. You can turn off these reminders in Settings > Email alerts.';
   try{
    await sendEmail({to:item.email_address,subject:'A reminder from The Moral Coalition',
     text:[greeting,message,'Open the TMC Portal: '+portal,help,'-The Moral Coalition'].join('\n\n'),
     html:'<div style="font:16px Arial,sans-serif;line-height:1.6;color:#25212b;max-width:600px;margin:auto"><img src="https://static.wixstatic.com/media/341bf8_5da41766a9864e7c8802bc6522c5ac0f~mv2.png" width="100" alt="The Moral Coalition logo"><p>'+escapeHtml(greeting)+'</p><p>'+escapeHtml(message)+'</p><p><a href="'+escapeHtml(portal)+'" style="color:#633780;font-weight:bold">Open TMC Portal</a></p><p>'+escapeHtml(help)+'</p><p>-The Moral Coalition</p></div>',
     idempotencyKey:'tmc-inactivity-'+item.id+'-'+tokenHash(item.visit)});
    await pool.query('UPDATE people SET inactivity_sent_at=NOW() WHERE id=$1 AND inactivity_reminder_for=$2',[item.id,item.visit]);
   }catch(error){console.error('Portal inactivity reminder failed:',error.code||error.name||'Error');}
  }
 }catch(error){console.error('Portal inactivity reminder check failed:',error.code||error.name||'Error');}
 finally{processing=false;}
}
module.exports={schema,recordPortalVisit,sendInactivityReminders};
