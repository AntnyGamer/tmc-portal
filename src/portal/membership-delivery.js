'use strict';
const crypto=require('node:crypto');
const {sendEmail,publicPortalOrigin,emailAvailable,emailAddress}=require('../notifications/email-delivery');
const {renderEmail}=require('../notifications/email-template');
const {discardResponseBody}=require('../notifications/provider-response');
const {productionMain}=require('./deployment-env');
const {CONFIRM,verificationToken,activationCode,activationDigest}=require('./membership-intake');
const SITE='68de9035-aaf3-48d0-93b5-844476b75552';
const {independentContacts}=require('./newsletter-consent');
const CONTACTS='https://www.wixapis.com/contacts/v4/contacts';
const NEWSLETTER_FORM='https://www.wixapis.com/form-submission-service/v4/submissions';
const NEWSLETTER_FORM_ID='95f40b82-2583-4126-878c-25cf28b7573a';
const APPLICATION_LABEL='custom.tmc-membership-application-jCMMp';
const MEMBER_LABEL='custom.tmc-member-mM2sS';
const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

class DeliveryError extends Error {
 constructor(code,permanent=false){super(code);this.code=code;this.permanent=permanent;}
}

async function wixContactRequest(request,key,path,method,body){
 const response=await request(CONTACTS+path,{method,headers:{
  Authorization:key,'wix-site-id':SITE,'Content-Type':'application/json'
 },...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(8000)});
 if(!response.ok){
  discardResponseBody(response);
  throw new DeliveryError('wix_http_'+response.status,[400,401,403,404,422].includes(response.status));
 }
 return response.status===204?{}:response.json();
}

// Populate missing CRM fields only; the portal remains the application record.
function missingContactInfo(details,existing={}){
 const info={};
 const name={...existing.name};
 if(!name.first&&details.first)name.first=details.first;
 if(!name.last&&details.last)name.last=details.last;
 if(name.first!==existing.name?.first||name.last!==existing.name?.last)info.name=name;
 if(details.phone&&!existing.phones?.items?.length)info.phones={items:[{phone:details.phone,tag:'UNTAGGED'}]};
 if(details.birthdate&&!existing.birthdate)info.birthdate=details.birthdate;
 if(details.address&&!existing.addresses?.items?.length)
  info.addresses={items:[{tag:'UNTAGGED',address:{addressLine:details.address}}]};
 const fields=existing.extendedFields?.items||{};
 const reasonKey='custom.membership-application-reaso-qaxmne',referralKey='custom.tmc-referral-code-ycwpgzebelmbqrizy';
 const extra={};
 if(details.reason&&!fields[reasonKey])extra[reasonKey]=details.reason;
 if(details.referral&&!fields[referralKey])extra[referralKey]=details.referral;
 if(Object.keys(extra).length)info.extendedFields={items:{
  ...Object.fromEntries(Object.entries(fields).filter(([key])=>key.startsWith('custom.'))),...extra
 }};
 return info;
}

async function syncContact(pool,item,key,request){
 const call=(path,method,body)=>wixContactRequest(request,key,path,method,body);
 const matches=contact=>UUID.test(contact?.id||'')&&contact.info?.emails?.items?.some(e=>emailAddress(e.email)===item.email);
 let contact;
 if(item.wix_contact_id){
  ({contact}=await call('/'+item.wix_contact_id,'GET'));
  if(contact?.id!==item.wix_contact_id||!matches(contact))throw new DeliveryError('wix_contact_email_changed',true);
 }else{
  const {contacts,pagingMetadata}=await call('/query','POST',{query:{filter:{'info.emails.email':{$eq:item.email}},paging:{limit:2,offset:0}}});
  if(!Array.isArray(contacts)||pagingMetadata?.total!==contacts.length)throw new DeliveryError('wix_contact_lookup');
  if(contacts.length>1)throw new DeliveryError('wix_duplicate_contact',true);
  [contact]=contacts;
  if(!contact){
   // Wix rejects duplicate emails even when another writer wins the create race.
   // Retrying starts with an email lookup and adopts the winning contact ID.
   ({contact}=await call('','POST',{allowDuplicates:false,info:{
    name:{first:item.details.first,last:item.details.last},emails:{items:[{email:item.email,primary:true}]}
   }}));
  }
  if(!matches(contact))throw new DeliveryError('wix_unexpected_contact',true);
  await pool.query('UPDATE membership_applications SET wix_contact_id=$2 WHERE id=$1 AND wix_contact_id IS NULL',[item.id,contact.id]);
 }
 const path='/'+contact.id+'/labels';
 const approved=item.status==='approved';
 await call(path,'POST',{labelKeys:[approved?MEMBER_LABEL:APPLICATION_LABEL]});
 if(approved)await call(path+'?labelKeys='+encodeURIComponent(APPLICATION_LABEL),'DELETE');
 if(!Object.keys(missingContactInfo(item.details,contact.info)).length)return;
 const contactId=contact.id;
 ({contact}=await call('/'+contactId,'GET'));
 if(!matches(contact)||contact.id!==contactId)throw new DeliveryError('wix_unexpected_contact',true);
 const info=missingContactInfo(item.details,contact.info);
 if(!Object.keys(info).length)return;
 if(!Number.isInteger(contact.revision))throw new DeliveryError('wix_contact_revision');
 const updated=await call('/'+contact.id,'PATCH',{info,revision:contact.revision,allowDuplicates:false});
 if(!matches(updated.contact)||updated.contact.id!==contact.id)throw new DeliveryError('wix_unexpected_contact',true);
}

// A fresh, verified checkbox is the only source of newsletter consent. Never replay
// an ambiguous submission: Wix may already have accepted it, and an unsubscribe
// may have occurred since the original request.
async function syncNewsletter(item,key,request){
 if(item.details.newsletter!==true||!item.verified_at)return;
 if(item.attempts>1)throw new DeliveryError('newsletter_delivery_uncertain',true);
 const {contacts,pagingMetadata}=await wixContactRequest(request,key,'/query','POST',{
  query:{filter:{'info.emails.email':{$eq:item.email}},paging:{limit:2,offset:0}}
 });
 if(!Array.isArray(contacts)||pagingMetadata?.total!==contacts.length||contacts.length>1)
  throw new DeliveryError('newsletter_contact_lookup',true);
 const contact=contacts[0];
 if(contact&&!contact.info?.emails?.items?.some(e=>emailAddress(e.email)===item.email))
  throw new DeliveryError('newsletter_contact_mismatch',true);
 const status=contact?.info?.extendedFields?.items?.['emailSubscriptions.subscriptionStatus'];
 if(status==='SUBSCRIBED')return;
 // A newer or undated unsubscribe takes precedence over the recorded opt-in.
 if(status==='UNSUBSCRIBED'&&(!contact.updatedDate||!Number.isFinite(Date.parse(contact.updatedDate))||
   Date.parse(contact.updatedDate)>=new Date(item.submitted_at).getTime()))return;
 try{
  const response=await request(NEWSLETTER_FORM,{method:'POST',headers:{
   Authorization:key,'wix-site-id':SITE,'Content-Type':'application/json'
  },body:JSON.stringify({submission:{formId:NEWSLETTER_FORM_ID,
   submissions:{email_18d21:item.email,subscribe_873f2:true}}}),redirect:'error',signal:AbortSignal.timeout(8000)});
  if(!response.ok){
   discardResponseBody(response);
   throw new DeliveryError('newsletter_http_'+response.status,true);
  }
  const result=await response.json();
  if(!UUID.test(result.submission?.id||'')||result.submission.formId!==NEWSLETTER_FORM_ID)
   throw new DeliveryError('newsletter_unexpected_response',true);
 }catch(error){
  if(error instanceof DeliveryError)throw error;
  throw new DeliveryError('newsletter_delivery_uncertain',true);
 }
}

function applicationEmail(item,key,origin){
 switch(item.kind){
  case 'verify': {
   const link=origin+CONFIRM+'#'+verificationToken(key,item.id,item.verify_expires_at);
   const intro='Thank you for your interest in The Moral Coalition. Confirm your email address to submit your TMC membership application for review by our leadership team. Your application will not be reviewed until you complete this step. This link expires in 24 hours.';
   const note='If you did not apply, you can ignore this message.';
   return {subject:'Verify your TMC membership application',text:intro+'\n\n'+link+'\n\n'+note,
    html:renderEmail({title:'Verify your membership application',paragraphs:[intro],action:{label:'Confirm my email',url:link},footer:[note]})};
  }
  case 'acknowledge': {
   const message='Thank you for applying to The Moral Coalition. Your email is verified and your TMC application is ready for review by our leadership team. No further action is needed at this time. If approved, we’ll email instructions to activate your TMC Portal account. Please keep an eye on your inbox and spam folder. If you have questions, contact themoralcoalition@gmail.com.';
   return {subject:'TMC membership application received',text:message,
    html:renderEmail({title:'Application received',paragraphs:[message]})};
  }
  case 'activate': {
   const code=item.manualCode??activationCode(key,item.id);
   const activationExpiry=item.activation_expires_at&&new Date(item.activation_expires_at).toISOString().replace('T',' ').slice(0,16)+' UTC';
   const message=item.manualCode?'Your TMC Portal account is ready to activate.':'Your membership application has been approved.';
   const security='Keep your activation code and password private. Once activated, sign in to explore the portal and complete your onboarding checklist.';
   const steps=[item.portal_type==='leadership'?'Choose Leadership.':'Choose Members & volunteers.','Type your name, then choose your account (#'+item.person_id+') from the matching names.',
    'Choose “Activate your account”, then enter the six-digit code and create your membership password.'];
   const expiry='The code expires on '+activationExpiry+'.';
   const help=(item.manualCode?'':'An eligible referral from your application will be applied when you activate. ')+'For help, contact themoralcoalition@gmail.com.';
   return {subject:'Your TMC Portal activation code',
    text:'Your one-time activation code:\n'+code+'\n\n'+message+'\n\nOpen '+origin+'/\n'+steps.join(' ')+' '+expiry+'\n\n'+security+'\n\n'+help,
    html:renderEmail({title:'Welcome to The Moral Coalition!',paragraphs:[message],code,steps,
     action:{label:'Activate your account',url:origin+'/'},footer:[expiry,security,help]})};
  }
  case 'onboarding': {
   const paragraphs=['Welcome to The Moral Coalition! We are a Christian-based organization working to promote faith, fidelity, responsibility and moral renewal in our communities. We are glad to have you involved.','Start by completing your onboarding checklist and reviewing the member rules. Explore upcoming events, volunteer opportunities, member offers and announcements in the portal.','Stay connected with other members by joining our Discord server or WhatsApp community.','For quick access on your phone, open the portal and use Add to Home Screen in your browser or portal settings.'];
   const links=[{label:'Join Discord',url:'https://www.discord.com/invite/bQ99756CaE'},{label:'Join WhatsApp',url:'https://chat.whatsapp.com/H9Igoy6KmlAADMaSZzxLV0?s=cl&p=a&iam=2'}];
   const link=origin+'/getting-started',help='Need help accessing your account? Contact themoralcoalition@gmail.com.';
   return {subject:'Getting started with The Moral Coalition',text:[...paragraphs,'Get started: '+link,...links.map(({label,url})=>label+': '+url),help].join('\n\n'),
    html:renderEmail({title:'Getting started',paragraphs,action:{label:'Get started',url:link},links,footer:[help]})};
  }
 }
}

async function processMembershipDelivery(pool,{key,wixKey,request=fetch,deliver=sendEmail}){
 const expired=await pool.query(`UPDATE membership_delivery SET failed_at=NOW(),last_error='expired'
  WHERE sent_at IS NULL AND failed_at IS NULL AND expires_at<=NOW()
  AND (claimed_until IS NULL OR claimed_until<=NOW())`);
 if(expired.rowCount)console.error('Membership delivery expired:',expired.rowCount);
 let origin;
 for(let i=0;i<15;i++){
  const {rows:[item]}=await pool.query(`WITH next AS (
   SELECT application_id,kind FROM membership_delivery WHERE sent_at IS NULL AND failed_at IS NULL AND run_at<=NOW()
    AND (expires_at IS NULL OR expires_at>NOW()) AND (claimed_until IS NULL OR claimed_until<=NOW())
    AND (CASE WHEN kind IN ('contact','newsletter') THEN $1::boolean ELSE $2::boolean END)
   ORDER BY run_at,application_id,(kind='contact'),kind LIMIT 1 FOR UPDATE SKIP LOCKED
  ), claimed AS (
   UPDATE membership_delivery j SET claimed_until=NOW()+INTERVAL '90 seconds',attempts=j.attempts+1
   FROM next WHERE j.application_id=next.application_id AND j.kind=next.kind
   RETURNING j.application_id,j.kind,j.generation,j.attempts
  ) SELECT a.id,a.email,a.details,a.status,a.submitted_at,a.verify_expires_at,a.verified_at,a.person_id,a.wix_contact_id,
    c.kind,c.generation,c.attempts,p.activation_expires_at,p.is_active AS person_active,
    p.email_address AS person_email,p.password_hash IS NOT NULL AS activated,p.activation_hash
   FROM claimed c JOIN membership_applications a ON a.id=c.application_id LEFT JOIN people p ON p.id=a.person_id`,
  [Boolean(wixKey),Boolean(deliver)]);
  if(!item)break;
  const identity=[item.id,item.kind,item.generation];
  try{
   const active=['pending','approved'].includes(item.status);
   if(item.kind==='contact'){
    if(active)await syncContact(pool,item,wixKey,request);
   }else if(item.kind==='newsletter'){
    if(active)await syncNewsletter(item,wixKey,request);
   }else{
    const matchesAccount=item.person_active&&item.person_email===item.email;
    const validCode=matchesAccount&&!item.activated&&item.activation_expires_at>Date.now()&&item.activation_hash===activationDigest(key,item.id);
    if((item.kind==='verify'&&item.status==='unverified')||(item.kind==='acknowledge'&&active)||
     (item.kind==='activate'&&validCode)||(item.kind==='onboarding'&&matchesAccount)){
     origin??=publicPortalOrigin();
     await deliver({to:item.email,...applicationEmail(item,key,origin),idempotencyKey:'tmc-membership-'+item.generation});
     await pool.query(`INSERT INTO membership_delivery_history(application_id,kind,recipient,generation)
      VALUES($1,$2,$3,$4) ON CONFLICT(application_id,kind,generation) DO NOTHING`,[item.id,item.kind,item.email,item.generation]);
    }
   }
   await pool.query(`UPDATE membership_delivery SET sent_at=NOW(),last_error=NULL,claimed_until=NULL
    WHERE application_id=$1 AND kind=$2 AND generation=$3`,identity);
  }catch(error){
   const code=error instanceof DeliveryError?error.code:'delivery_failed';
   const terminal=Boolean(error.permanent)||item.kind==='newsletter'||item.attempts>=12;
   console.error('Membership delivery failed:',item.kind,code,terminal?'terminal':'retrying');
   await pool.query(`UPDATE membership_delivery SET claimed_until=NULL,failed_at=CASE WHEN $4 THEN NOW() ELSE NULL END,
     last_error=$5,run_at=NOW()+LEAST(21600,POWER(2,LEAST(attempts,10))*60)*INTERVAL '1 second'
     WHERE application_id=$1 AND kind=$2 AND generation=$3`,[...identity,terminal,code]);
  }
 }
}

function startMembershipDelivery(pool,key){
 if(process.env.NODE_ENV!=='production'||!productionMain())return ()=>{};
 let busy=false;
 const tick=async()=>{
  if(busy)return;
  busy=true;
  try{
   await processMembershipDelivery(pool,{key,wixKey:independentContacts()?null:process.env.WIX_CONTACT_SYNC_API_KEY,
    deliver:emailAvailable()?sendEmail:null});
  }catch(error){console.error('Membership queue processing failed:',error.code||error.name);}
  finally{busy=false;}
 };
 const timer=setInterval(tick,30_000),initial=setTimeout(tick,5000);
 timer.unref();initial.unref();
 return ()=>{clearInterval(timer);clearTimeout(initial);};
}

module.exports={applicationEmail,processMembershipDelivery,startMembershipDelivery,syncContact,syncNewsletter};
