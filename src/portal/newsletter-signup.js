'use strict';

const {createHash,createHmac,randomUUID,timingSafeEqual}=require('node:crypto');
const {productionMain}=require('./deployment-env');
const {independentContacts}=require('./newsletter-consent');
const {withTransaction}=require('../data/transaction');
const {emailAddress,publicPortalOrigin,sendEmail}=require('../notifications/email-delivery');
const {renderEmail}=require('../notifications/email-template');
const {analyticsReceipt,allowAnalyticsReceipt}=require('./membership-intake');

const api='/api/newsletter/website-signup';
const confirm='/newsletter/verify';
const tokenPattern=/^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.([a-f0-9]{64})$/;
const hash=value=>createHash('sha256').update(value).digest();
const newsletterSignupEnabled=env=>Boolean(productionMain(env)&&independentContacts(env)&&env.TMC_NEWSLETTER_SIGNUP_ENABLED==='true'&&
 env.TMC_WEBSITE_EDITOR_KEY?.length>=32&&env.RESEND_API_KEY&&env.EMAIL_FROM);
const schema=`
 CREATE TABLE IF NOT EXISTS newsletter_verification (
  id UUID PRIMARY KEY, email VARCHAR(254) UNIQUE NOT NULL, requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW()+INTERVAL '1 hour', sent_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ, attempts INTEGER NOT NULL DEFAULT 0, retry_at TIMESTAMPTZ,
  claimed_until TIMESTAMPTZ
 );
 CREATE INDEX IF NOT EXISTS newsletter_verification_pending ON newsletter_verification(requested_at)
  WHERE sent_at IS NULL AND completed_at IS NULL;
`;

const signature=(key,record)=>createHmac('sha256',key)
 .update('newsletter-signup-v1:'+record.id+':'+new Date(record.expires_at).toISOString()).digest();

async function requestSignup(db,email){
 await db.query(`INSERT INTO newsletter_verification(id,email)
  SELECT $1,$2::text WHERE NOT EXISTS(SELECT 1 FROM newsletter_consent WHERE lower(email)=$2 AND status IN ('subscribed','suppressed'))
  ON CONFLICT(email) DO UPDATE SET id=EXCLUDED.id,requested_at=NOW(),expires_at=EXCLUDED.expires_at,
   sent_at=NULL,completed_at=NULL,attempts=0,retry_at=NULL,claimed_until=NULL
  WHERE newsletter_verification.expires_at<=NOW()`,[randomUUID(),email]);
}
async function verifySignup(pool,key,token){
 const parts=typeof token==='string'&&token.match(tokenPattern);
 if(!parts)return false;
 return withTransaction(pool,async db=>{
  const {rows:[record]}=await db.query(`SELECT *,requested_at::text AS requested_precise FROM newsletter_verification
   WHERE id=$1 AND expires_at>NOW() AND completed_at IS NULL FOR UPDATE`,[parts[1]]);
  if(!record||!timingSafeEqual(signature(key,record),Buffer.from(parts[2],'hex')))return false;
  const changed=await db.query(`INSERT INTO newsletter_consent(email,status,source,recorded_at)
   SELECT $1::text,'subscribed','verified_website_signup',NOW() WHERE NOT EXISTS(
    SELECT 1 FROM newsletter_consent n WHERE lower(n.email)=$1
     AND (n.status='suppressed' OR (n.status='unsubscribed' AND n.recorded_at>=$2))
   ) ON CONFLICT(email) DO UPDATE
   SET status='subscribed',source=EXCLUDED.source,recorded_at=EXCLUDED.recorded_at
   WHERE newsletter_consent.status='unsubscribed' AND newsletter_consent.recorded_at<$2`,[record.email,record.requested_precise]);
  if(changed.rowCount)await db.query(`UPDATE newsletter_consent SET status='subscribed',source='verified_website_signup',recorded_at=NOW()
   WHERE lower(email)=$1 AND email<>$1 AND status='unsubscribed' AND recorded_at<$2`,[record.email,record.requested_precise]);
  await db.query('UPDATE newsletter_verification SET completed_at=NOW(),claimed_until=NULL WHERE id=$1',[record.id]);
  return {completed:true,subscribed:changed.rowCount===1};
 });
}

function page(title,content,script=''){
 return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
  '<title>'+title+' · The Moral Coalition</title><link rel="stylesheet" href="/verify-email.css">'+script+'</head>'+
  '<body><main><h1>'+title+'</h1>'+content+'<a href="https://www.themoralcoalition.org/">Visit The Moral Coalition</a></main></body></html>';
}
function registerNewsletterSignup(app,{pool,key,throttle,urlencoded,env=process.env}){
 app.post(api,async(req,res)=>{
  if(!newsletterSignupEnabled(env))return res.status(503).json({error:'Newsletter signup is temporarily unavailable.'});
  if(!timingSafeEqual(hash(req.get('authorization')??''),hash('Bearer '+env.TMC_WEBSITE_EDITOR_KEY)))return res.sendStatus(401);
  const email=emailAddress(req.body?.email);
  if(!email||req.body.consent!==true)return res.status(400).json({error:'Enter your email and confirm your subscription choice.'});
  await requestSignup(pool,email);
  return res.status(202).json({accepted:true});
 });
 app.get(confirm,(_req,res)=>res.set('Cache-Control','no-store').send(page('Confirm your newsletter subscription',
  '<p id="verificationInstructions">Confirm that you want to receive email updates from The Moral Coalition.</p>'+
  '<form method="post"><input type="hidden" name="token"><button type="submit" class="button" disabled>Confirm subscription</button></form>',
  '<script src="/confirm-membership-email.js" defer></script>')));
 app.post(confirm,urlencoded,throttle('newsletter-verification'),async(req,res)=>{
  res.set('Cache-Control','no-store');
  const outcome=newsletterSignupEnabled(env)?await verifySignup(pool,key,req.body?.token):false;
  if(!outcome)return res.status(400).send(page('Verification link unavailable','<p>Use the latest verification email or submit the newsletter form again.</p>'));
  const receipt=outcome.subscribed&&env.TMC_WEBSITE_ANALYTICS_ENABLED==='true'?analyticsReceipt(env.TMC_WEBSITE_EDITOR_KEY,true,true):'';
  if(receipt)allowAnalyticsReceipt(res);
  return res.send(page('Subscription request verified',
   '<p>Your email address has been verified. If it is eligible for delivery, you can receive newsletter updates.</p>',
   receipt?'<meta name="website-analytics-receipt" content="'+receipt+'"><script src="/membership-analytics.js" defer></script>':''));
 });
}

async function checkNewsletterQueue(db){
 // The worker increments attempts when it claims a message, before the send finishes.
 const {rowCount}=await db.query(`SELECT 1 FROM newsletter_verification v
  WHERE v.sent_at IS NULL AND v.completed_at IS NULL AND v.expires_at>NOW()
   AND (v.claimed_until IS NULL OR v.claimed_until<NOW())
   AND (v.attempts>=5 OR v.requested_at<NOW()-INTERVAL '10 minutes')
   AND NOT EXISTS(SELECT 1 FROM newsletter_consent n WHERE lower(n.email)=v.email AND n.status IN ('suppressed','subscribed'))
  LIMIT 1`);
 if(rowCount)throw Error('Newsletter confirmation needs attention.');
}

async function sendVerification(db,key,env,send){
 const {rows:[item]}=await db.query(`WITH next AS (
  SELECT id FROM newsletter_verification WHERE sent_at IS NULL AND completed_at IS NULL AND expires_at>NOW()
   AND attempts<5 AND (claimed_until IS NULL OR claimed_until<NOW()) AND (retry_at IS NULL OR retry_at<=NOW())
  ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED
 ) UPDATE newsletter_verification v SET claimed_until=NOW()+INTERVAL '45 seconds',attempts=attempts+1
 FROM next WHERE v.id=next.id RETURNING v.*`);
 if(!item)return;
 const link=publicPortalOrigin()+confirm+'#'+item.id+'.'+signature(key,item).toString('hex');
 const intro='Confirm that you want to receive newsletters from The Moral Coalition. This link expires in one hour.';
 try{
  const {rowCount:alreadyExcluded}=await db.query("SELECT 1 FROM newsletter_consent WHERE lower(email)=$1 AND status IN ('suppressed','subscribed') LIMIT 1",[item.email]);
  if(!alreadyExcluded){
   await send({to:item.email,subject:'Confirm your TMC newsletter subscription',text:intro+'\n\n'+link,
    html:renderEmail({title:'Confirm your newsletter subscription',paragraphs:[intro],action:{label:'Confirm subscription',url:link},
     footer:['You can ignore this message if you did not request it.']}),idempotencyKey:'tmc-newsletter-verify-'+item.id},env);
  }
  await db.query('UPDATE newsletter_verification SET sent_at=NOW(),claimed_until=NULL WHERE id=$1',[item.id]);
 }catch(error){
  const seconds=Math.max(error.retryAfter??0,60*2**item.attempts);
  await db.query(`UPDATE newsletter_verification SET claimed_until=NULL,retry_at=NOW()+$2::integer*INTERVAL '1 second',
    attempts=CASE WHEN $3 THEN 5 ELSE attempts END WHERE id=$1`,
   [item.id,seconds,[400,401,403,422].includes(error.providerStatus)]);
 }
}
function startNewsletterVerification(pool,key,env=process.env,send=sendEmail){
 if(!newsletterSignupEnabled(env))return ()=>{};
 let active=false;
 let cleanedAt=0;
 const timer=setInterval(async()=>{
  if(active)return;
  active=true;
  try{
   if(Date.now()-cleanedAt>3600_000){
    await pool.query("DELETE FROM newsletter_verification WHERE expires_at<NOW()-INTERVAL '1 day'");
    cleanedAt=Date.now();
   }
   await sendVerification(pool,key,env,send);
  }catch(error){console.error('Newsletter verification worker:',error.code||error.name);}
  finally{active=false;}
 },5000);
 timer.unref();
 return ()=>clearInterval(timer);
}

module.exports={schema,newsletterSignupEnabled,checkNewsletterQueue,registerNewsletterSignup,startNewsletterVerification,requestSignup,verifySignup,sendVerification};
