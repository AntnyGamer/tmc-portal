'use strict';
const builtins=require('./builtin-automations');
const crypto=require('node:crypto');
const {schema:NEWSLETTER_CONSENT_SCHEMA,independentContacts,recordApplicationConsent}=require('./newsletter-consent');
const {productionMain,isPreview}=require('./deployment-env');
const {withTransaction}=require('../data/transaction');
const {problem,field,isoDate}=require('./member-hub-common');
const {emailAddress,emailAvailable}=require('../notifications/email-delivery');

const APPLY='/api/public/membership-application';
const CONFIRM='/membership-application/verify';
const TERMS='2026-11-28-v8';
const PRIVACY_POLICY='2026-11-28';
const ORIGINS=new Set(['https://www.themoralcoalition.org','https://themoralcoalition.org']);
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const PAGE_SIZE=10;
const schema=`
 CREATE TABLE IF NOT EXISTS membership_applications (
  id UUID PRIMARY KEY,
  email VARCHAR(254) UNIQUE NOT NULL,
  details JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'unverified' CHECK(status IN ('unverified','pending','approved','rejected','blocked')),
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verify_expires_at TIMESTAMPTZ NOT NULL,
  verified_at TIMESTAMPTZ,
  person_id BIGINT UNIQUE REFERENCES people(id) ON DELETE SET NULL,
  decided_at TIMESTAMPTZ,
  decided_by BIGINT REFERENCES people(id) ON DELETE SET NULL,
  parental_permission_confirmed_at TIMESTAMPTZ,
  wix_contact_id UUID
 );
 ALTER TABLE membership_applications ADD COLUMN IF NOT EXISTS dismissed_at TIMESTAMPTZ;
 ALTER TABLE membership_applications DROP CONSTRAINT IF EXISTS membership_applications_status_check;
 ALTER TABLE membership_applications ADD CONSTRAINT membership_applications_status_check CHECK(status IN ('unverified','pending','approved','rejected','blocked'));
 CREATE INDEX IF NOT EXISTS membership_pending_review ON membership_applications(verified_at,id) WHERE status='pending';
 CREATE INDEX IF NOT EXISTS membership_unverified_review ON membership_applications(submitted_at DESC,id) WHERE status='unverified';
 CREATE TABLE IF NOT EXISTS membership_delivery (
  application_id UUID NOT NULL REFERENCES membership_applications(id),
  kind TEXT NOT NULL CHECK(kind IN ('verify','acknowledge','activate','onboarding','contact','newsletter')),
  generation UUID NOT NULL,
  run_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  claimed_until TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  last_error TEXT,
  PRIMARY KEY(application_id,kind)
 );
 ALTER TABLE membership_delivery ADD COLUMN IF NOT EXISTS admin_resend_at TIMESTAMPTZ;
 CREATE INDEX IF NOT EXISTS membership_delivery_due ON membership_delivery(run_at,application_id,(kind='contact'),kind)
  WHERE sent_at IS NULL AND failed_at IS NULL;
 CREATE TABLE IF NOT EXISTS membership_delivery_history (
  id BIGSERIAL PRIMARY KEY,
  application_id UUID NOT NULL REFERENCES membership_applications(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('verify','acknowledge','activate','onboarding')),
  recipient VARCHAR(254) NOT NULL,
  generation UUID NOT NULL,
  sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(application_id,kind,generation)
 );
 CREATE INDEX IF NOT EXISTS membership_delivery_history_recent ON membership_delivery_history(sent_at DESC,id DESC);
 INSERT INTO membership_delivery_history(application_id,kind,recipient,generation,sent_at)
 SELECT d.application_id,d.kind,a.email,d.generation,d.sent_at
 FROM membership_delivery d JOIN membership_applications a ON a.id=d.application_id
 WHERE d.sent_at IS NOT NULL AND d.kind IN ('verify','acknowledge','activate','onboarding')
 ON CONFLICT(application_id,kind,generation) DO NOTHING;
 ${NEWSLETTER_CONSENT_SCHEMA}
`;

function settings(){
 const live=process.env.NODE_ENV==='production'&&productionMain();
 const secret=live&&process.env.TMC_APPLICATION_TURNSTILE_SECRET;
 const siteKey=live&&process.env.TMC_APPLICATION_TURNSTILE_SITE_KEY;
 const wixKey=live&&process.env.WIX_CONTACT_SYNC_API_KEY;
 const requested=live&&process.env.TMC_PORTAL_APPLICATIONS_ENABLED==='true';
 const enabled=Boolean(requested&&secret&&siteKey&&(wixKey||independentContacts())&&emailAvailable());
 return {secret,siteKey,wixKey,review:live||isPreview(),enabled};
}

function parseApplication(body,now=new Date()){
 const email=emailAddress(body?.email);
 if(!email)throw problem('Enter a valid email address.');
 const first=field(body.firstName,'your first name',99,true);
 const last=field(body.lastName,'your last name',99,true);
 if((first+' '+last).length>100||/[\x00-\x1f\x7f]/.test(first+last))throw problem('Enter a valid first and last name.');
 const birthdate=isoDate(body.birthdate,'birthday');
 const today=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/New_York',dateStyle:'short'}).format(now);
 const cutoff=age=>String(Number(today.slice(0,4))-age)+today.slice(4);
 if(birthdate>cutoff(13))throw problem('You must be at least 13 years old to apply.');
 if(body.acceptTerms!==TERMS)throw problem('Read and accept the current Terms & Conditions and Privacy Policy.');
 const minor=birthdate>cutoff(18);
 if(minor&&body.parentalPermissionAttested!==true)throw problem('Confirm that you have permission from your parent or guardian.');
 const phone=field(body.phone,'a phone number',16);
 if(phone&&!/^\+[1-9]\d{6,14}$/.test(phone))throw problem('Enter a valid international phone number.');
 const referral=typeof body.referral==='string'&&/^[2-9A-HJ-NP-Z]{8}$/i.test(body.referral)?body.referral.toUpperCase():null;
 const address=field(body.address,'your address',500),reason=field(body.reason,'your reason for applying',4900,true);
 if((address+reason).includes('\0'))throw problem('Enter a valid address and reason.');
 return {email,details:{first,last,birthdate,phone,referral,address,reason,termsVersion:TERMS,
  privacyAcknowledged:true,privacyPolicyVersion:PRIVACY_POLICY,minor,parentalPermissionAttested:minor,newsletter:body.subscribe===true}};
}

function keyed(key,purpose,value){
 return crypto.createHmac('sha256',key).update(purpose+':'+value).digest('hex');
}
function verificationToken(key,id,expires){
 return id+'.'+keyed(key,'membership-email',id+':'+new Date(expires).toISOString());
}
function activationCode(key,id){
 const n=Number.parseInt(keyed(key,'membership-activation',id).slice(0,8),16);
 return String(n%1_000_000).padStart(6,'0');
}
function activationDigest(key,id){
 return crypto.createHmac('sha256',key).update(activationCode(key,id)).digest('hex');
}

async function queue(db,id,kind,delaySeconds=0,lifetimeSeconds=null){
 await db.query(`INSERT INTO membership_delivery(application_id,kind,generation,run_at,expires_at)
  VALUES($1,$2,$3,NOW()+$4::int*INTERVAL '1 second',NOW()+($4::int+$5::int)*INTERVAL '1 second')
  ON CONFLICT(application_id,kind) DO UPDATE SET generation=EXCLUDED.generation,run_at=EXCLUDED.run_at,
   expires_at=EXCLUDED.expires_at,attempts=0,claimed_until=NULL,sent_at=NULL,failed_at=NULL,last_error=NULL`,
 [id,kind,crypto.randomUUID(),delaySeconds,lifetimeSeconds]);
}

async function saveApplication(pool,{email,details}){
 await withTransaction(pool,async db=>{
  const {rows:[item]}=await db.query(`
   INSERT INTO membership_applications(id,email,details,verify_expires_at)
   SELECT $1,$2::text,$3,NOW()+INTERVAL '24 hours'
   WHERE NOT EXISTS(SELECT 1 FROM people WHERE lower(email_address)=$2)
   ON CONFLICT(email) DO UPDATE SET details=EXCLUDED.details,status='unverified',submitted_at=NOW(),
    verify_expires_at=EXCLUDED.verify_expires_at,verified_at=NULL,person_id=NULL,decided_at=NULL,decided_by=NULL,
    parental_permission_confirmed_at=NULL,dismissed_at=NULL
   WHERE (membership_applications.status='unverified' AND membership_applications.verify_expires_at<=NOW())
    OR membership_applications.status='rejected'
   RETURNING id`,[crypto.randomUUID(),email,details]);
  if(item){
   await db.query('DELETE FROM membership_delivery WHERE application_id=$1',[item.id]);
   await queue(db,item.id,'verify',0,23*3600);
   return;
  }
  // Reuse the same verification link and provider idempotency key on a retry.
  // A repeated submit cannot replace the application or restart a live delivery.
  await db.query(`UPDATE membership_delivery d
   SET run_at=NOW(),attempts=0,claimed_until=NULL,failed_at=NULL,last_error=NULL
   FROM membership_applications a
   WHERE d.application_id=a.id AND a.email=$1 AND a.status='unverified'
    AND d.kind='verify' AND d.sent_at IS NULL AND d.expires_at>NOW()
    AND d.failed_at<=NOW()-INTERVAL '10 minutes'`,[email]);
 });
}

async function verifyApplication(pool,key,token,{includeOutcome=false}={}){
 if(typeof token!=='string'||token.length!==101||!UUID.test(token.slice(0,36))||!/^\.[0-9a-f]{64}$/.test(token.slice(36)))return false;
 return withTransaction(pool,async db=>{
  const {rows:[item]}=await db.query(`SELECT id,email,submitted_at,status,details,verify_expires_at,verify_expires_at>NOW() AS current
   FROM membership_applications WHERE id=$1 FOR UPDATE`,[token.slice(0,36)]);
  if(!item?.current||!['unverified','pending','approved'].includes(item.status)||!crypto.timingSafeEqual(Buffer.from(token),Buffer.from(verificationToken(key,item.id,item.verify_expires_at))))return false;
  const completed=item.status==='unverified';
  let subscribed=false;
  if(completed){
   await db.query("UPDATE membership_applications SET status='pending',verified_at=NOW() WHERE id=$1",[item.id]);
   await queue(db,item.id,'acknowledge',0,23*3600);
   if(independentContacts())subscribed=await recordApplicationConsent(db,item);
   else{
    await queue(db,item.id,'contact');
    if(item.details.newsletter===true)await queue(db,item.id,'newsletter',0,3600);
   }
  }
  return includeOutcome?{completed,subscribed}:true;
 });
}

async function listPortalApplications(pool,before=null){
 // Decisions leave the application row in place, keeping the cursor stable.
 const [{rows},unverifiedResult]=await Promise.all([
  pool.query(`SELECT a.id,a.email,a.details,a.submitted_at FROM membership_applications a
   WHERE a.status='pending' AND ($2::uuid IS NULL OR
    (a.verified_at IS NULL,COALESCE(a.verified_at,'infinity'::timestamptz),a.id) > (
     SELECT verified_at IS NULL,COALESCE(verified_at,'infinity'::timestamptz),id FROM membership_applications WHERE id=$2
    ))
   ORDER BY a.verified_at NULLS LAST,a.id LIMIT $1`,[PAGE_SIZE+1,before]),
  pool.query(`SELECT a.id,a.email,a.details,a.submitted_at,a.verify_expires_at,d.sent_at AS verify_current_sent_at,
    COALESCE(d.sent_at,(SELECT MAX(h.sent_at) FROM membership_delivery_history h WHERE h.application_id=a.id AND h.kind='verify')) AS verify_sent_at,
    d.failed_at AS verify_failed_at,d.last_error AS verify_error,d.attempts AS verify_attempts,d.claimed_until AS verify_claimed_until
   FROM membership_applications a LEFT JOIN membership_delivery d ON d.application_id=a.id AND d.kind='verify'
   WHERE a.status='unverified' AND a.dismissed_at IS NULL ORDER BY a.submitted_at DESC,a.id`)
 ]);
 const more=rows.length>PAGE_SIZE;
 const mapApplication=row=>{
  const d=row.details;
  return {id:row.id,name:d.first+' '+d.last,email:row.email,phone:d.phone,birthdate:d.birthdate,
   address:d.address,reason:d.reason,referral:d.referral,minor:d.minor,submitted:row.submitted_at,
   consent:'Terms '+d.termsVersion+(d.privacyPolicyVersion?' · Privacy Policy '+d.privacyPolicyVersion:'')+
    (d.minor?(d.parentalPermissionAttested?' · applicant attests parental permission':''):' · adult applicant'),
   subscription:d.newsletter?'Opt-in requested':'No newsletter opt-in recorded'};
 };
 const unverified=unverifiedResult.rows.map(row=>({...mapApplication(row),
  verifyExpiresAt:row.verify_expires_at,verifySentAt:row.verify_sent_at,
  verifyStatus:row.verify_failed_at?'Delivery failed':row.verify_claimed_until&&new Date(row.verify_claimed_until)>new Date()?'Sending':
   row.verify_attempts>0&&!row.verify_current_sent_at?'Retrying':row.verify_current_sent_at?'Sent':
   row.verify_sent_at?'Queued for resend':'Not sent yet',
  verifyError:row.verify_error||null
 }));
 return {items:rows.slice(0,PAGE_SIZE).map(mapApplication),unverified,
  nextCursor:more?rows[PAGE_SIZE-1].id:null};
}

async function resendPortalApplicationEmail({id,kind,user,key,adminWrite,recordActivity}){
 const kinds=['verify','activate','onboarding'];
 if(!UUID.test(id)||!kinds.includes(kind))throw problem('Invalid email resend request.');
 return adminWrite(user,async db=>{
  const {rows:[item]}=await db.query(`SELECT a.email,a.status,a.verify_expires_at,a.person_id,
    p.is_active AS person_active,p.email_address AS person_email,p.password_hash IS NOT NULL AS activated
   FROM membership_applications a LEFT JOIN people p ON p.id=a.person_id
   WHERE a.id=$1 FOR UPDATE OF a`,[id]);
  if(!item)throw problem('This application is no longer available.',404);
  const allowed=kind==='verify'?item.status==='unverified':
   kind==='activate'?item.status==='approved'&&!item.activated:item.status==='approved';
  if(!allowed)throw problem('This email can no longer be resent for this application.',409);
  if((kind==='activate'||kind==='onboarding')&&(!item.person_active||item.person_email!==item.email))
   throw problem('The member account is inactive or no longer uses this email address.',409);
  const {rows:[delivery]}=await db.query(`SELECT sent_at,failed_at,claimed_until,attempts,admin_resend_at FROM membership_delivery
   WHERE application_id=$1 AND kind=$2 FOR UPDATE`,[id,kind]);
  if(!delivery)throw problem('There is no email delivery to resend.',409);
  if(delivery.claimed_until&&new Date(delivery.claimed_until)>new Date())throw problem('This email is already being processed.',409);
  const {rows:[recent]}=await db.query(`SELECT sent_at FROM membership_delivery_history
   WHERE application_id=$1 AND kind=$2 ORDER BY sent_at DESC LIMIT 1`,[id,kind]);
  if([recent?.sent_at,delivery.failed_at,delivery.admin_resend_at].some(at=>at&&Date.now()-new Date(at).getTime()<5*60_000))
   throw problem('This email was sent or attempted recently. Try again in five minutes.',429);
  if(!delivery.sent_at&&!delivery.failed_at&&delivery.attempts>0)
   throw problem('This email is still being retried automatically. Check back after delivery completes.',409);
  if(kind==='verify')await db.query(`UPDATE membership_applications SET verify_expires_at=NOW()+INTERVAL '24 hours' WHERE id=$1`,[id]);
  if(kind==='activate')await db.query(`UPDATE people SET activation_hash=$2,activation_expires_at=NOW()+INTERVAL '24 hours' WHERE id=$1`,
   [item.person_id,activationDigest(key,id)]);
  await queue(db,id,kind,0,23*3600);
  await db.query('UPDATE membership_delivery SET admin_resend_at=NOW() WHERE application_id=$1 AND kind=$2',[id,kind]);
  await recordActivity(db,user,'membership_email_resent',kind+' email · '+item.email);
  return {status:200,body:{ok:true,...(isPreview()&&!emailAvailable()?{simulated:true}:{})}};
 });
}
async function decidePortalApplication({id,body,user,key,adminWrite,recordActivity}){
 if(!UUID.test(id)||!['approve','reject','block','dismiss'].includes(body?.decision))throw problem('Invalid application decision.');
 return adminWrite(user,async db=>{
  if(body.decision==='dismiss'){
   const {rows:[item]}=await db.query("UPDATE membership_applications SET dismissed_at=NOW() WHERE id=$1 AND status='unverified' AND dismissed_at IS NULL RETURNING email",[id]);
   if(!item)throw problem('This application is no longer awaiting dismissal. Refresh the list.',409);
   await recordActivity(db,user,'membership_application_dismissed',item.email);
   return {status:200,body:{ok:true}};
  }
  const {rows:[item]}=await db.query("SELECT email,details FROM membership_applications WHERE id=$1 AND status='pending' FOR UPDATE",[id]);
  if(!item)throw problem('This application is no longer pending. Refresh the list.',409);
  const name=item.details.first+' '+item.details.last;
  const approved=body.decision==='approve';
  let personId=null;
  if(approved){
   if(item.details.minor&&item.details.parentalPermissionAttested!==true)
    throw problem('This application does not include the required parental permission attestation.');
   const conflict=await db.query('SELECT 1 FROM people WHERE lower(email_address)=$1 LIMIT 1',[item.email]);
   if(conflict.rows.length)throw problem('An existing portal account uses this email. Review the existing account before approving.',409);
   const {rows:[person]}=await db.query(`INSERT INTO people(name,rank,roles,portal_type,other_label,email_address,activation_hash,activation_expires_at,member_since)
    VALUES($1,'Other','{}','other','member',$2,$3,NOW()+INTERVAL '24 hours',(NOW() AT TIME ZONE 'America/New_York')::date) RETURNING id`,
   [name,item.email,activationDigest(key,id)]);
   personId=person.id;
   await queue(db,id,'activate',0,23*3600);
   const {rows:[{days}]}=await db.query(`SELECT ${builtins.timing('onboarding')} AS days`);
   await queue(db,id,'onboarding',days*24*3600,23*3600);
   if(!independentContacts())await queue(db,id,'contact');
  }
  if(!approved){
   await db.query('DELETE FROM membership_delivery WHERE application_id=$1 AND sent_at IS NULL',[id]);
  }
  const outcomes={approve:['approved','membership_approved'],reject:['rejected','membership_rejected'],block:['blocked','membership_blocked']};
  const [nextStatus,activityEvent]=outcomes[body.decision];
  await db.query(`UPDATE membership_applications SET status=$2,person_id=$3,decided_at=NOW(),decided_by=$4 WHERE id=$1`,
  [id,nextStatus,personId,user.personId]);
  await recordActivity(db,user,activityEvent,name);
  return {status:200,body:{ok:true}};
 });
}

async function verifyCaptcha(token,secret,origin,request=fetch){
 if(typeof token!=='string'||!token||token.length>2048)throw problem('Complete the security check.');
 let result;
 try{
  const response=await request('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret,response:token}),
   signal:AbortSignal.timeout(6000),redirect:'error'
  });
  if(!response.ok)throw Error('Turnstile unavailable');
  result=await response.json();
 }catch{throw problem('The security check is temporarily unavailable. Please try again.',503);}
 if(!result.success||result.action!=='membership_apply'||result.hostname!==new URL(origin).hostname)
  throw problem('Complete a new security check and try again.');
}

function applicationOrigin(req,res,next){
 res.vary('Origin');
 const origin=req.get('Origin');
 if(!ORIGINS.has(origin))return res.status(403).json({error:'Invalid request origin.'});
 res.set('Access-Control-Allow-Origin',origin);
 if(req.method==='OPTIONS'){
  return res.set({'Access-Control-Allow-Methods':'GET, POST','Access-Control-Allow-Headers':'Content-Type'}).sendStatus(204);
 }
 next();
}

function analyticsReceipt(key,subscribed,newsletterOnly=false){
 const data=['v1',Date.now(),crypto.randomUUID(),newsletterOnly?'3':subscribed?'2':'1'].join('.');
 const signature=crypto.createHmac('sha256',key).update('tmc-analytics-verification-v1\n'+data).digest('hex');
 return data+'.'+signature;
}
function allowAnalyticsReceipt(res){
 const policy=res.get('Content-Security-Policy');
 if(typeof policy==='string')res.set('Content-Security-Policy',policy.replace(/(?:form-action|frame-src)[^;]*/g,'$& https://www.themoralcoalition.org'));
 res.set('Referrer-Policy','strict-origin');
}

function verificationPage(state,receipt=''){
 const eyebrow={confirm:'Email verification',done:'Verification complete',invalid:'Verification issue'}[state];
 const title={confirm:'Verify your email',done:'Email verified',invalid:'This link is invalid or expired'}[state];
 const content={
  confirm:'<p id="verificationInstructions">Confirm your email address to send your TMC membership application for review.</p><div class="note">After you confirm, TMC leadership will review your application and follow up by email.</div><form method="post"><input type="hidden" name="token"><button type="submit" class="button" disabled>Confirm my email</button></form><noscript><p class="note">Enable JavaScript and reopen the link from your email.</p></noscript>',
  done:'<p>Your application is ready for review. If approved, you’ll receive an email with instructions to activate your TMC Portal account.</p><a class="button" href="https://www.themoralcoalition.org/apply">Back to the application</a>',
  invalid:'<p>Check the most recent message or return to the application form to request a new link.</p><a class="button" href="https://www.themoralcoalition.org/apply">Request a new link</a>'
 }[state];
 const script=state==='confirm'?'<script defer src="/confirm-membership-email.js"></script>':
  (receipt?'<meta name="website-analytics-receipt" content="'+receipt+'"><script defer src="/membership-analytics.js"></script>':'');
 return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><meta name="color-scheme" content="light dark"><title>${title} · The Moral Coalition</title><link rel="stylesheet" href="/verify-email.css">${script}</head><body><main><div class="brand"><img src="/assets/tmc-logo-74.3e213b97ea2f.webp" width="44" height="44" alt="">The Moral Coalition</div><p class="eyebrow">${eyebrow}</p><h1>${title}</h1>${content}${state==='confirm'?'<a class="return-link" href="https://www.themoralcoalition.org/apply">Back to the application</a>':''}</main></body></html>`;
}

function registerMembershipIntake(app,{pool,key,ensureDatabase,throttle,session,requireMember,requireAdmin,
 adminWrite,recordActivity,config=settings,request=fetch,urlencoded,analyticsKey=process.env.TMC_WEBSITE_EDITOR_KEY??'',
 productionAnalytics=productionMain()&&process.env.TMC_WEBSITE_ANALYTICS_ENABLED==='true'}){
 app.options(APPLY,applicationOrigin);
 app.get(APPLY,applicationOrigin,(req,res)=>{
  const {enabled,siteKey}=config();
  if(!enabled)throw problem('Membership applications are temporarily unavailable.',503);
  res.json({enabled,siteKey});
 });
 app.post(APPLY,applicationOrigin,throttle('membership-application'),ensureDatabase,async(req,res)=>{
  const {enabled,secret}=config();
  if(!enabled)throw problem('Membership applications are temporarily unavailable. Please try again later.',503);
  const application=parseApplication(req.body);
  await verifyCaptcha(req.body.captcha,secret,req.get('Origin'),request);
  await saveApplication(pool,application);
  res.status(202).json({ok:true});
 });
 app.get(CONFIRM,(req,res)=>res.set('Cache-Control','no-store').send(verificationPage('confirm')));
 app.post(CONFIRM,urlencoded,throttle('membership-verification'),ensureDatabase,async(req,res)=>{
  const result=await verifyApplication(pool,key,req.body?.token,{includeOutcome:true});
  const receipt=productionAnalytics&&result?.completed&&analyticsKey.length>=32?analyticsReceipt(analyticsKey,result.subscribed):'';
  if(receipt)allowAnalyticsReceipt(res);
  // The receipt form needs a real Origin header. Strict origin sends only the portal host.
  res.set({'Cache-Control':'no-store','Referrer-Policy':receipt?'strict-origin':'no-referrer'})
   .status(result?200:400).send(verificationPage(result?'done':'invalid',receipt));
 });
 const admin=[session,requireMember,requireAdmin];
 app.get('/api/hub/portal-applications',...admin,async(req,res)=>{
  const {review}=config();
  if(!review)return res.json({configured:false,canDecide:false,items:[],nextCursor:null});
  const before=req.query.before??null;
  if(req.query.offset!==undefined||(before!==null&&(typeof before!=='string'||!UUID.test(before))))throw problem('Invalid application page.');
  res.json({configured:true,canDecide:true,...await listPortalApplications(pool,before)});
 });
 app.post('/api/hub/portal-applications/:id',...admin,async(req,res)=>{
  const {review}=config();
  if(!review)throw problem('Portal application decisions are temporarily unavailable.',503);
  const result=await decidePortalApplication({id:req.params.id,body:req.body,user:req.user,key,adminWrite,recordActivity});
  res.status(result.status).json(result.body);
 });
 app.post('/api/hub/portal-applications/:id/resend',...admin,async(req,res)=>{
  const {review}=config();
  if(!review)throw problem('Portal application email management is temporarily unavailable.',503);
  const result=await resendPortalApplicationEmail({id:req.params.id,kind:req.body?.kind,user:req.user,key,adminWrite,recordActivity});
  res.status(result.status).json(result.body);
 });
}

module.exports={APPLY,CONFIRM,schema,settings,parseApplication,saveApplication,verifyApplication,verificationToken,
 activationCode,activationDigest,listPortalApplications,resendPortalApplicationEmail,decidePortalApplication,registerMembershipIntake,
 analyticsReceipt,allowAnalyticsReceipt};
