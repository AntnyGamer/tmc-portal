'use strict';
const {activeAccountSql}=require('../portal/permissions');
const {emailAvailable,sendEmail,publicPortalOrigin,tokenHash}=require('./email-delivery');
const builtins=require('../portal/builtin-automations');
const peopleColumns=`
 email_inactivity_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 email_pending_inactivity BOOLEAN NOT NULL DEFAULT FALSE,
 portal_last_visit_at TIMESTAMPTZ,
 portal_activity_at TIMESTAMPTZ,
 portal_visit_count INTEGER NOT NULL DEFAULT 0,
 inactivity_reminder_for TIMESTAMPTZ,
 inactivity_first_attempt_at TIMESTAMPTZ,
 inactivity_attempted_at TIMESTAMPTZ,
 inactivity_attempts INTEGER NOT NULL DEFAULT 0,
 inactivity_manual_attempted_at TIMESTAMPTZ,
 inactivity_sent_at TIMESTAMPTZ
`;
async function recordPortalVisit(pool,personId){
 await pool.query(`UPDATE people SET portal_activity_at=NOW(),
  portal_visit_count=portal_visit_count+CASE WHEN portal_activity_at IS NULL OR portal_activity_at<=NOW()-INTERVAL '30 minutes' THEN 1 ELSE 0 END,
  portal_last_visit_at=CASE WHEN email_inactivity_enabled THEN NOW() ELSE portal_last_visit_at END
  WHERE id=$1 AND is_active
  AND (portal_activity_at IS NULL OR portal_activity_at<=NOW()-INTERVAL '1 minute'
   OR (email_inactivity_enabled AND (portal_last_visit_at IS NULL OR portal_last_visit_at<=NOW()-INTERVAL '1 minute')))`,[personId]);
}
async function sendReminderEmail(item,idempotencyKey){
 const message=builtins.email('inactivity',item.content,{origin:publicPortalOrigin(),name:item.name});
 await sendEmail({to:item.email_address,...message,idempotencyKey});
}
let processing=false;
async function sendInactivityReminders(pool){
 if(!emailAvailable()||processing)return;
 processing=true;
 try{
  for(let i=0;i<20;i++){
   const {rows:[item]}=await pool.query(`WITH next AS (
    SELECT id FROM people WHERE ${activeAccountSql()}
     AND email_inactivity_enabled AND email_address IS NOT NULL AND (email_pending IS NULL OR email_verify_expires<=NOW())
     AND ${builtins.enabled('inactivity')} AND portal_last_visit_at<=NOW()-${builtins.timing('inactivity')}*INTERVAL '1 day' AND (inactivity_manual_attempted_at IS NULL OR inactivity_manual_attempted_at<=NOW()-INTERVAL '5 minutes')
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
   const current=await pool.query(`SELECT ${builtins.content('inactivity')} AS content FROM people WHERE id=$1 AND is_active AND ${builtins.enabled('inactivity')} AND password_hash IS NOT NULL
    AND email_inactivity_enabled AND email_address=$2 AND (email_pending IS NULL OR email_verify_expires<=NOW()) AND portal_last_visit_at=$3`,[item.id,item.email_address,item.visit]);
   if(!current.rows.length)continue;
   try{
    await sendReminderEmail({...item,content:current.rows[0].content},'tmc-inactivity-'+item.id+'-'+tokenHash(item.visit));
    await pool.query('UPDATE people SET inactivity_sent_at=NOW() WHERE id=$1 AND inactivity_reminder_for=$2',[item.id,item.visit]);
   }catch(error){console.error('Portal inactivity reminder failed:',error.code||error.name||'Error');}
  }
 }catch(error){console.error('Portal inactivity reminder check failed:',error.code||error.name||'Error');}
 finally{processing=false;}
}
module.exports={peopleColumns,recordPortalVisit,sendInactivityReminders,sendReminderEmail};
