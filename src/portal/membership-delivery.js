'use strict';
const {sendEmail,publicPortalOrigin,emailAvailable}=require('../notifications/email-delivery');
const {renderEmail}=require('../notifications/email-template');
const {onboardingSteps}=require('./member-profile');
const builtins=require('./builtin-automations');
const socialLinks=require('./social-links');
const {productionMain}=require('./deployment-env');
const {CONFIRM,verificationToken,activationCode,activationDigest}=require('./membership-intake');
function applicationEmail(item,key,origin){
 switch(item.kind){
  case 'verify': {
   const link=origin+CONFIRM+'#'+verificationToken(key,item.id,item.verify_expires_at);
   const intro='Thank you for your interest in The Moral Coalition!\n\nConfirm your email address so our leadership team can review your membership application.';
   const expiry='This link expires in 24 hours.';
   const note='If you did not apply, you can ignore this message.';
   return {subject:'Verify your TMC membership application',text:[intro,expiry,link,note].join('\n\n'),
    html:renderEmail({title:'Verify your membership application',paragraphs:[...intro.split('\n\n'),{bold:expiry}],action:{label:'Confirm my email',url:link},footer:[note]})};
  }
  case 'acknowledge':
  case 'onboarding': return builtins.email(item.kind,item.content,{origin});
  case 'activate': {
   const code=item.manualCode??activationCode(key,item.id);
   const activationExpiry=item.activation_expires_at&&new Date(item.activation_expires_at).toISOString().replace('T',' ').slice(0,16)+' UTC';
   const message=item.manualCode?'Your TMC Portal account is ready to activate.':'Your membership application has been approved.';
   const security='Keep your activation code and password private. Once activated, sign in to explore the portal and complete your onboarding checklist.';
   const steps=[item.portal_type==='leadership'?'Choose Leadership.':'Choose Members & volunteers.','Type your full registered name. Your account number is #'+item.person_id+'; enter it if another member has the same name.',
    'Choose “Activate your account”, then enter the six-digit code and create your membership password.'];
   const expiry='The code expires on '+activationExpiry+'.';
   const help=(item.manualCode?'':'An eligible referral from your application will be applied when you activate. ')+'For help, contact themoralcoalition@gmail.com.';
   const links=item.manualCode?[]:socialLinks.filter(([name])=>name==='Discord'||name==='WhatsApp').map(([name,url])=>({label:'Join '+name,url}));
   return {subject:'Your TMC Portal activation code',
    text:'Your one-time activation code:\n'+code+'\n\n'+message+'\n\nOpen '+origin+'/\n'+steps.join(' ')+' '+expiry+(links.length?'\n\n'+links.map(({label,url})=>label+': '+url).join('\n'):'')+'\n\n'+security+'\n\n'+help,
    html:renderEmail({title:'Welcome to The Moral Coalition!',paragraphs:[message],code,steps,
     action:{label:'Activate your account',url:origin+'/'},links,footer:[{bold:expiry},security,help]})};
  }
 }
}

const enabledDelivery=`kind IN ('verify','acknowledge','activate','onboarding')
 AND (kind<>'acknowledge' OR ${builtins.enabled('acknowledge')})
 AND (kind<>'onboarding' OR admin_resend_at IS NOT NULL OR ${builtins.enabled('onboarding')})`;

async function checkMembershipDelivery(pool){
 const {rowCount}=await pool.query(`SELECT 1 FROM membership_delivery WHERE sent_at IS NULL
  AND ${enabledDelivery}
  AND (failed_at IS NOT NULL OR (run_at<NOW()-INTERVAL '10 minutes'
   AND (claimed_until IS NULL OR claimed_until<=NOW()))) LIMIT 1`);
 if(rowCount)throw Error('Membership delivery needs attention.');
}

async function processMembershipDelivery(pool,{key,deliver=sendEmail}){
 const expired=await pool.query(`UPDATE membership_delivery SET failed_at=NOW(),last_error='expired'
  WHERE sent_at IS NULL AND failed_at IS NULL AND expires_at<=NOW()
  AND kind IN ('verify','acknowledge','activate','onboarding')
  AND (claimed_until IS NULL OR claimed_until<=NOW())`);
 if(expired.rowCount)console.error('Membership delivery expired:',expired.rowCount);
 if(!deliver)return;
 let origin;
 for(let i=0;i<15;i++){
  const {rows:[item]}=await pool.query(`WITH next AS (
   SELECT application_id,kind FROM membership_delivery WHERE sent_at IS NULL AND failed_at IS NULL AND run_at<=NOW()
    AND ${enabledDelivery}
    AND (expires_at IS NULL OR expires_at>NOW()) AND (claimed_until IS NULL OR claimed_until<=NOW())
   ORDER BY run_at,application_id,kind LIMIT 1 FOR UPDATE SKIP LOCKED
  ), claimed AS (
   UPDATE membership_delivery j SET claimed_until=NOW()+INTERVAL '90 seconds',attempts=j.attempts+1
   FROM next WHERE j.application_id=next.application_id AND j.kind=next.kind
   RETURNING j.application_id,j.kind,j.generation,j.attempts,j.admin_resend_at
  ) SELECT a.id,a.email,a.status,a.verify_expires_at,a.person_id,
    c.kind,c.generation,c.attempts,c.admin_resend_at,(SELECT content FROM portal_builtin_automation WHERE kind=c.kind) AS content,
    p.activation_expires_at,p.is_active AS person_active,
    p.email_address AS person_email,p.password_hash IS NOT NULL AS activated,p.activation_hash
   FROM claimed c JOIN membership_applications a ON a.id=c.application_id LEFT JOIN people p ON p.id=a.person_id`);
  if(!item)break;
  const identity=[item.id,item.kind,item.generation];
  try{
   const active=['pending','approved'].includes(item.status);
   const matchesAccount=item.person_active&&item.person_email===item.email;
   const setupDone=item.kind==='onboarding'&&!item.admin_resend_at&&(await pool.query(
    'SELECT 1 FROM hub_profiles WHERE person_id=$1 AND (onboarding_dismissed OR cardinality(onboarding_steps)>=$2)',
    [item.person_id,onboardingSteps.length])).rowCount;
   const validCode=matchesAccount&&!item.activated&&item.activation_expires_at>Date.now()&&item.activation_hash===activationDigest(key,item.id);
   if((item.kind==='verify'&&item.status==='unverified')||(item.kind==='acknowledge'&&active)||
    (item.kind==='activate'&&validCode)||(item.kind==='onboarding'&&matchesAccount&&!setupDone)){
    origin??=publicPortalOrigin();
    await deliver({to:item.email,...applicationEmail(item,key,origin),idempotencyKey:'tmc-membership-'+item.generation});
    await pool.query(`INSERT INTO membership_delivery_history(application_id,kind,recipient,generation)
     VALUES($1,$2,$3,$4) ON CONFLICT(application_id,kind,generation) DO NOTHING`,[item.id,item.kind,item.email,item.generation]);
   }
   await pool.query(`UPDATE membership_delivery SET sent_at=NOW(),last_error=NULL,claimed_until=NULL
    WHERE application_id=$1 AND kind=$2 AND generation=$3`,identity);
  }catch(error){
   const code='delivery_failed';
   const terminal=Boolean(error.permanent)||item.attempts>=12;
   console.error('Membership delivery failed:',item.kind,code,terminal?'terminal':'retrying');
   await pool.query(`UPDATE membership_delivery SET claimed_until=NULL,failed_at=CASE WHEN $4 THEN NOW() ELSE NULL END,
     last_error=$5,run_at=NOW()+LEAST(21600,POWER(2,LEAST(attempts,10))*60)*INTERVAL '1 second'
     WHERE application_id=$1 AND kind=$2 AND generation=$3`,[...identity,terminal,code]);
  }
 }
}

const {startPollingWorker}=require('../process-utils');
function startMembershipDelivery(pool,key){
 return startPollingWorker({
  enabled:process.env.NODE_ENV==='production'&&productionMain(),
  intervalMs:30_000,initialDelayMs:5000,
  task:()=>processMembershipDelivery(pool,{key,deliver:emailAvailable()?sendEmail:null}),
  errorLabel:'Membership queue processing failed:'
 });
}

module.exports={applicationEmail,checkMembershipDelivery,processMembershipDelivery,startMembershipDelivery};
