'use strict';
const builtins=require('./builtin-automations');

const {createHmac,randomUUID,timingSafeEqual}=require('node:crypto');
const express=require('express');
const {productionMain}=require('./deployment-env');
const {withTransaction}=require('../data/transaction');
const {publicCalendarFeed,problem,requiredId,field,requireManager,transaction,zonedInstant}=require('./member-hub-common');
const {emailAddress,publicPortalOrigin,sendEmail}=require('../notifications/email-delivery');
const {escapeHtml:e,renderEmail}=require('../notifications/email-template');
const {csvField}=require('./subscriber-management');

const schema=`
 CREATE TABLE IF NOT EXISTS hub_event_guest (
  id UUID PRIMARY KEY, item_id BIGINT NOT NULL REFERENCES hub_activities(id) ON DELETE CASCADE,
  email VARCHAR(254) NOT NULL, name VARCHAR(100) NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','going','cancelled','merged')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW()+INTERVAL '1 hour',
  confirmed_at TIMESTAMPTZ, attended_at TIMESTAMPTZ, verification_sent_at TIMESTAMPTZ, confirmation_sent_at TIMESTAMPTZ, reminded_revision INTEGER,
  claim UUID, claim_until TIMESTAMPTZ, retry_at TIMESTAMPTZ, attempts INTEGER NOT NULL DEFAULT 0,
  UNIQUE(item_id,email)
 );
 CREATE INDEX IF NOT EXISTS hub_event_guests_active ON hub_event_guest(item_id,status) WHERE status IN ('pending','going');
`;
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const token=/^([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.([a-f0-9]{64})$/;
const publicEvent="kind='event' AND published AND audience='all' AND review_status='approved' AND archived_at IS NULL";
const registrationOpen=event=>event.starts_at>new Date()&&
 (!event.registration_deadline||event.registration_deadline>new Date());
const canRegister=env=>productionMain(env)&&env.TMC_PUBLIC_EVENT_REGISTRATION==='true'&&
 Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM&&env.TMC_EVENT_TURNSTILE_SITE_KEY&&env.TMC_EVENT_TURNSTILE_SECRET);
function registrationIssues(env){
 if(!productionMain(env))return ['Public registration is available in production.'];
 const issues=[];
 if(!publicCalendarFeed())issues.push('The public events feed is disabled.');
 if(env.TMC_PUBLIC_EVENT_REGISTRATION!=='true')issues.push('Public registration is disabled for this deployment.');
 if(!env.RESEND_API_KEY||!env.EMAIL_FROM)issues.push('The registration email sender needs configuration.');
 if(!env.TMC_EVENT_TURNSTILE_SITE_KEY||!env.TMC_EVENT_TURNSTILE_SECRET)issues.push('The guest security check needs configuration.');
 return issues;
}
const signature=(key,kind,id,item)=>createHmac('sha256',key).update('event-registration-v1:'+kind+':'+item+':'+id).digest();
const makeToken=(key,kind,id,item)=>id+'.'+signature(key,kind,id,item).toString('hex');
const path='/event-registration';

async function publicRecord(db,id,lock=false){
 const {rows:[event]}=await db.query('SELECT id::text,title,starts_at,ends_at,mode,location,time_zone,capacity,registration_deadline,registration_required '+
  'FROM hub_activities WHERE id=$1 AND '+publicEvent+(lock?' FOR UPDATE':''),[id]);
 return event;
}
async function confirmRegistration(pool,id,kind,key,value){
 const parts=typeof value==='string'&&value.match(token);
 if(!parts||!timingSafeEqual(signature(key,kind,parts[1],id),Buffer.from(parts[2],'hex')))throw problem('This registration link is invalid or expired.');
 return withTransaction(pool,async db=>{
  const event=await publicRecord(db,id,true);
  if(!event||event.starts_at<=new Date())throw problem('This event is no longer accepting registration changes.',409);
  const {rows:[item]}=await db.query(`SELECT g.*,EXISTS(SELECT 1 FROM people p WHERE lower(p.email_address)=g.email
    AND p.is_active AND p.password_hash IS NOT NULL) AS member FROM hub_event_guest g WHERE item_id=$1 AND id=$2 FOR UPDATE`,[id,parts[1]]);
  if(!item)throw problem('This registration link is invalid or expired.');
  if(kind==='cancel'){
   if(!['going','cancelled'].includes(item.status))throw problem('This registration link is invalid or expired.');
   await db.query("UPDATE hub_event_guest SET status='cancelled' WHERE id=$1",[item.id]);
   return 'Registration cancelled';
  }
  if(item.status==='going')return 'Registration confirmed';
  if(item.member)throw problem('Use your verified portal account to RSVP for this event.',409);
  if(!registrationOpen(event)||item.status!=='pending'||item.expires_at<=new Date())throw problem('Registration closed or the verification link expired.',409);
  if(event.capacity!==null){
   const {rows:[count]}=await db.query(`SELECT ((SELECT count(*) FROM hub_participation WHERE item_id=$1 AND response='going')+
    (SELECT count(*) FROM hub_event_guest WHERE item_id=$1 AND status='going'))::int AS taken`,[id]);
   if(count.taken>=event.capacity)throw problem('All available places have been filled.',409);
  }
  await db.query(`UPDATE hub_event_guest SET status='going',confirmed_at=NOW(),attempts=0,retry_at=NULL,claim=NULL,claim_until=NULL
   WHERE id=$1`,[item.id]);
  return 'Registration confirmed';
 });
}

function page(title,content,script='',description='Event registration and confirmation for The Moral Coalition.'){
 return [
  '<!doctype html>',
  '<html lang="en">',
  ' <head>',
  '  <meta charset="utf-8">',
  '  <meta name="viewport" content="width=device-width,initial-scale=1">',
  '  <meta name="description" content="'+e(description)+'">',
  '  <meta name="robots" content="noindex,nofollow">',
  '  <title>'+e(title)+' · The Moral Coalition</title>',
  '  <link rel="stylesheet" href="/verify-email.css">',
  '  <link rel="stylesheet" href="/event-registration.css">',
  script,
  ' </head>',
  ' <body>',
  '  <main><h1>'+e(title)+'</h1>'+content+'</main>',
  ' </body>',
  '</html>'
 ].filter(Boolean).join('\n');
}
const button=label=>'<button class="button" type="submit">'+label+'</button>';
const selfForm=body=>'<form method="post">'+body+'</form>';
function ordinalDay(day){
 const n=Number(day);
 if(!Number.isInteger(n))return day;
 const mod100=n%100;
 if(mod100>=11&&mod100<=13)return n+'th';
 return n+({1:'st',2:'nd',3:'rd'}[n%10]||'th');
}
function formatEventDate(value,end,zone){
 let formatter;
 try{formatter=new Intl.DateTimeFormat('en-US',{dateStyle:'full',timeStyle:'short',timeZone:zone||'America/New_York'});}
 catch{formatter=new Intl.DateTimeFormat('en-US',{dateStyle:'full',timeStyle:'short',timeZone:'America/New_York'});}
 const startDate=new Date(value),endDate=end?new Date(end):null;
 const parts=endDate&&endDate>startDate?formatter.formatRangeToParts(startDate,endDate):formatter.formatToParts(startDate);
 return parts.map(part=>part.type==='day'?ordinalDay(part.value):part.value).join('');
}
function eventLocation(event){
 const location=(event.location||'').trim();
 if(event.mode==='remote')return location?'Online · '+location:'Online';
 if(event.mode==='hybrid')return location?location+' & Online':'In-person & Online';
 return location;
}
const managerPath=path+'/:id/manage';
const managementApi='/api/hub/events/:id/registration';
const rosterPageSize=50;
const rosterSource=`FROM (
  SELECT member.name,NULL::text AS email,p.response AS status,p.attended_at,NULL::text AS guest,member.id::text AS member_id
  FROM hub_participation p JOIN people member ON member.id=p.person_id WHERE p.item_id=$1
  UNION ALL SELECT name,CASE WHEN status='pending' THEN NULL ELSE email END,status,attended_at,id::text,NULL FROM hub_event_guest
  WHERE item_id=$1 AND (status IN ('going','cancelled') OR ($3 AND status='pending' AND expires_at>NOW()))
  ) attendees WHERE $2='' OR strpos(lower(name),lower($2))>0 OR strpos(lower(email),lower($2))>0`;
async function roster(db,id,{search='',offset=0,limit=10001,includePending=false}={}){
 return (await db.query(`SELECT name,email,status,attended_at,guest,member_id ${rosterSource}
  ORDER BY lower(name),email,member_id,guest LIMIT $4 OFFSET $5`,[id,search,includePending,limit,offset])).rows;
}
async function authorizedEvent(db,id,lock=false){
 const {rows:[event]}=await db.query(`SELECT id::text,title,published,audience,review_status,starts_at,time_zone,archived_at,registration_deadline,registration_required
  FROM hub_activities WHERE id=$1 AND kind='event'${lock?' FOR UPDATE':''}`,[id]);
 if(!event)throw problem('Event unavailable.',404);
 return event;
}
const publicRegistration=event=>event.published&&event.audience==='all'&&event.review_status==='approved'&&!event.archived_at;
const editableRegistration=event=>publicRegistration(event)&&event.starts_at>new Date();

function registerPublicEvents(app,{pool,key,session,requireMember,safeId,throttle,restrictOrigin,env=process.env,fetcher=fetch}){
 const parser=express.urlencoded({extended:false,limit:'5kb'});
 const manager=[session,requireMember,requireManager('events')];
 const privatePage=(req,res,next)=>{res.set('Cache-Control','no-store');next();};
 const getId=req=>requiredId(req.params.id,safeId);
 app.get(managerPath,privatePage,...manager,async(req,res)=>{
  const id=getId(req);
  await authorizedEvent(pool,id);
  res.redirect(302,'/events#event-registration-'+id);
 });
 app.get(managementApi,...manager,async(req,res)=>{
  const id=getId(req);
  const event=await authorizedEvent(pool,id);
  const search=field(req.query.q,'search',254)||'';
  const offset=Number(req.query.offset??0);
  if(typeof req.query.offset==='object'||!Number.isSafeInteger(offset)||offset<0||offset>=10000)throw problem('Invalid attendee page.');
  const rows=await roster(pool,id,{search,offset,limit:rosterPageSize+1,includePending:true});
  const {rows:[{total}]}=await pool.query(`SELECT count(*)::int AS total ${rosterSource}`,[id,search,true]);
  const issues=registrationIssues(env);
  res.json({settings:{enabled:publicRegistration(event),required:event.registration_required,deadline:event.registration_deadline,
   timeZone:event.time_zone,startsAt:event.starts_at,editable:editableRegistration(event),attendance:!event.archived_at&&event.starts_at<=new Date(),
   issues,publicUrl:publicRegistration(event)&&!issues.length?path+'/'+id:null},
   items:rows.slice(0,rosterPageSize),total,previous:offset>0?Math.max(0,offset-rosterPageSize):null,
   next:rows.length>rosterPageSize&&offset+rosterPageSize<10000?offset+rosterPageSize:null});
 });
 app.patch(managementApi,...manager,restrictOrigin,async(req,res)=>{
  const id=getId(req);
  const {required,deadline,occurrence}=req.body??{};
  if(typeof required!=='boolean'||typeof deadline!=='string')throw problem('Choose valid registration settings.');
  await transaction(pool,req.user,async db=>{
   const event=await authorizedEvent(db,id,true);
   if(!editableRegistration(event))throw problem('Only upcoming public events can accept guest registrations.',409);
   const instant=zonedInstant(deadline,event.time_zone,occurrence,true);
   if(instant&&instant>event.starts_at)throw problem('Choose a deadline on or before the event starts.');
   await db.query('UPDATE hub_activities SET registration_deadline=$2,registration_required=$3 WHERE id=$1',
    [id,instant,required]);
  },'events');
  res.json({ok:true,publicUrl:!registrationIssues(env).length?path+'/'+id:null});
 });
 app.patch(managementApi+'/guests/:guest',...manager,restrictOrigin,async(req,res)=>{
  const id=getId(req),guest=req.params.guest,attended=req.body?.attended;
  if(!uuid.test(guest)||typeof attended!=='boolean')throw problem('Invalid attendance change.');
  const item=await transaction(pool,req.user,async db=>{
   const event=await authorizedEvent(db,id,true);
   if(event.starts_at>new Date()||event.archived_at)throw problem('Attendance is unavailable for this event.',409);
   const {rows:[updated]}=await db.query(`UPDATE hub_event_guest SET attended_at=CASE WHEN $3 THEN COALESCE(attended_at,NOW()) ELSE NULL END
    WHERE item_id=$1 AND id=$2 AND status='going' RETURNING attended_at`,[id,guest,attended]);
   if(!updated)throw problem('This guest registration has changed. Refresh the attendee list.',409);
   return updated;
  },'events');
  res.json(item);
 });
 app.get(managerPath+'/export',privatePage,...manager,async(req,res)=>{
  const id=getId(req);
  await authorizedEvent(pool,id);
  const rows=await roster(pool,id);
  if(rows.length>10000)throw problem('The roster exceeds the export limit.',409);
  res.attachment('tmc-event-'+id+'-attendees.csv').type('text/csv').send([
   'Name,Guest email,Status,Attendance,Type',...rows.map(item=>[item.name,item.email,item.status,item.attended_at,item.guest?'Guest':'Member'].map(csvField).join(','))
  ].join('\r\n'));
 });
 registerGuestRoutes(app,{pool,key,throttle,restrictOrigin,env,fetcher,parser,privatePage,getId});
}

function registerGuestRoutes(app,{pool,key,throttle,restrictOrigin,env,fetcher,parser,privatePage,getId}){
 const publicPath=path+'/:id';
 const check=(_req,res,next)=>canRegister(env)&&publicCalendarFeed()?next():res.sendStatus(404);
 app.get(publicPath,privatePage,check,async(req,res)=>{
  const event=await publicRecord(pool,getId(req));
  if(!event)return res.sendStatus(404);
  res.set('Content-Security-Policy',"default-src 'none'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self'; connect-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
  const location=eventLocation(event);
  res.send(page(event.title,'<p>'+e(formatEventDate(event.starts_at,event.ends_at,event.time_zone))+'</p>'+
   (location?'<p>'+e(location)+'</p>':'')+
   (event.registration_required?'<p>Registration is required to attend.</p>':'')+
   (registrationOpen(event)?'<p>Portal members can <a href="/events">RSVP in the portal</a>. Guests can confirm registration by email.</p>'+
    selfForm('<p><label class="guest-registration-field">Your name: <input maxlength="100" name="name" autocomplete="name" required></label></p>'+
     '<p><label class="guest-registration-field">Email address: <input maxlength="254" name="email" type="email" autocomplete="email" required></label></p>'+
     '<label hidden>Website <input name="website" tabindex="-1" autocomplete="off"></label>'+
     '<p>We use this email for registration and event reminders. <a href="https://www.themoralcoalition.org/privacy-policy">Privacy Policy</a></p>'+
     '<div class="cf-turnstile" data-sitekey="'+e(env.TMC_EVENT_TURNSTILE_SITE_KEY)+'" data-action="event_rsvp"></div>'+button('Request registration')):
     '<p>Registration has closed.</p>'),
   '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" defer></script>',
   'View event registration information for '+event.title+', hosted by The Moral Coalition.'));
 });
 app.post(publicPath,privatePage,check,restrictOrigin,parser,throttle('public-event-registration'),async(req,res)=>{
  const id=getId(req);
  const event=await publicRecord(pool,id);
  if(!event||!registrationOpen(event))return res.sendStatus(404);
  const email=emailAddress(req.body.email),name=field(req.body.name,'your name',100,true),captcha=req.body['cf-turnstile-response'];
  if(!email||req.body.website||/[\x00-\x1f]/.test(name)||typeof captcha!=='string'||!captcha||captcha.length>2048)throw problem('Complete the required fields and the security check.');
  let answer;
  try{
   const response=await fetcher('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret:env.TMC_EVENT_TURNSTILE_SECRET,response:captcha}),
    redirect:'error',signal:AbortSignal.timeout(5000)
   });
   if(response.ok)answer=await response.json();
   else await response.body?.cancel();
  }catch{}
  if(!answer?.success||answer.action!=='event_rsvp'||answer.hostname!==new URL(publicPortalOrigin()).hostname)throw problem('Complete a fresh security check.');
  await pool.query(`INSERT INTO hub_event_guest(id,item_id,email,name,status)
   SELECT $1,a.id,$3,$4,'pending' FROM hub_activities a WHERE a.id=$2 AND ${publicEvent}
    AND LEAST(starts_at,COALESCE(registration_deadline,starts_at))>NOW()
    AND NOT EXISTS(SELECT 1 FROM people p WHERE lower(p.email_address)=$3 AND p.is_active AND p.password_hash IS NOT NULL)
   ON CONFLICT(item_id,email) DO UPDATE SET id=EXCLUDED.id,name=EXCLUDED.name,status='pending',
    requested_at=NOW(),expires_at=EXCLUDED.expires_at,attempts=0,verification_sent_at=NULL,confirmation_sent_at=NULL,reminded_revision=NULL,
    claim=NULL,claim_until=NULL,retry_at=NULL,confirmed_at=NULL,attended_at=NULL
   WHERE (hub_event_guest.status='cancelled' AND hub_event_guest.requested_at<NOW()-INTERVAL '15 minutes')
    OR (hub_event_guest.status='pending' AND hub_event_guest.expires_at<=NOW())`,[randomUUID(),id,email,name]);
  res.status(202).send(page('Check your email','<p>If your address is eligible, we’ll send a link to confirm your registration. Members can use the portal.</p>'));
 });
 app.get(publicPath+'/:action',privatePage,check,(req,res)=>{
  if(!['confirm','cancel'].includes(req.params.action))return res.sendStatus(404);
  const label=req.params.action==='confirm'?'Confirm registration':'Cancel registration';
  res.send(page(label,'<p id="verificationInstructions">Use the button to '+label.toLowerCase()+'.</p>'+
   selfForm('<input type="hidden" name="token"><button class="button" type="submit" disabled>'+label+'</button>'),
  '<script src="/confirm-membership-email.js" defer></script>'));
 });
 app.post(publicPath+'/:action',privatePage,check,restrictOrigin,parser,throttle('public-event-confirmation'),async(req,res)=>{
  const action=req.params.action,id=getId(req);
  if(!['confirm','cancel'].includes(action))return res.sendStatus(404);
  try{
   const title=await confirmRegistration(pool,id,action,key,req.body.token);
   const cancellation=action==='confirm'?'<p><a href="'+path+'/'+id+'/cancel#'+makeToken(key,'cancel',req.body.token.split('.')[0],id)+'">Cancel this registration</a></p>':'';
   res.send(page(title,cancellation+'<p><a href="https://www.themoralcoalition.org/events/'+id+'">Event details</a></p>'));
  }catch(error){
   if(!error.status)throw error;
   res.status(error.status).send(page('Registration unavailable','<p>'+e(error.message)+'</p>'));
  }
 });
}

async function eventRegistrationDelivery(db,key,env,send){
 const claim=randomUUID();
 const {rows:[item]}=await db.query(`WITH next AS (
   SELECT g.id FROM hub_event_guest g JOIN hub_activities a ON a.id=g.item_id
   WHERE a.kind='event' AND a.published AND a.audience='all' AND a.review_status='approved' AND a.archived_at IS NULL AND a.starts_at>NOW()
    AND (g.claim_until IS NULL OR g.claim_until<=NOW()) AND (g.retry_at IS NULL OR g.retry_at<=NOW()) AND g.attempts<6
    AND ((g.status='pending' AND g.verification_sent_at IS NULL AND g.expires_at>NOW()
     AND COALESCE(a.registration_deadline,a.starts_at)>NOW())
    OR (g.status='going' AND (${builtins.enabled('confirmation')} AND g.confirmation_sent_at IS NULL AND g.confirmed_at>NOW()-INTERVAL '22 hours'
     OR (${builtins.enabled('guest')} AND g.reminded_revision IS DISTINCT FROM a.schedule_revision AND a.starts_at<=NOW()+${builtins.timing('guest')}*INTERVAL '1 hour'
         AND g.confirmed_at<=NOW()-INTERVAL '2 hours'))))
   ORDER BY g.requested_at LIMIT 1 FOR UPDATE OF g SKIP LOCKED
  ), claimed AS (
   UPDATE hub_event_guest g SET claim=$1,claim_until=NOW()+INTERVAL '45 seconds',attempts=attempts+1
   FROM next WHERE g.id=next.id RETURNING g.*
  ) SELECT g.*,a.title,a.starts_at,a.ends_at,a.time_zone,a.schedule_revision,a.mode,a.location,a.meeting_url,
   (${builtins.enabled('confirmation')} AND g.confirmation_sent_at IS NULL AND g.confirmed_at>NOW()-INTERVAL '22 hours') AS needs_confirmation
   FROM claimed g JOIN hub_activities a ON a.id=g.item_id`,[claim]);
 if(!item)return;
 const pending=item.status==='pending';
 const confirmed=!pending&&item.needs_confirmation;
 const kind=pending?'confirm':'cancel';
 const link=publicPortalOrigin()+path+'/'+item.item_id+'/'+kind+'#'+makeToken(key,kind,item.id,item.item_id);
 const event='https://www.themoralcoalition.org/events/'+item.item_id;
 const title='Confirm your event registration';
 const location=eventLocation(item);
 const details=pending?[]:[['Event',item.title],['Date & time',formatEventDate(item.starts_at,item.ends_at,item.time_zone)],...(location?[['Location',location]]:[])];
 try{
  const setting=pending?null:confirmed?'confirmation':'guest';
  const valid=await db.query(`SELECT config.content FROM hub_event_guest g JOIN hub_activities a ON a.id=g.item_id
   LEFT JOIN portal_builtin_automation config ON config.kind=$5
   WHERE g.id=$1 AND g.claim=$2 AND g.status=$3 AND COALESCE(config.enabled,TRUE) AND a.published AND a.audience='all' AND a.review_status='approved' AND a.archived_at IS NULL
    AND a.schedule_revision=$4 AND a.starts_at>NOW() AND ($3<>'pending' OR (COALESCE(a.registration_deadline,a.starts_at)>NOW()))`,
   [item.id,claim,item.status,item.schedule_revision,setting]);
  if(!valid.rowCount)return;
  const meeting=URL.parse(item.meeting_url??'');
  const join=pending||meeting?.protocol!=='https:'||meeting.username||meeting.password?null:meeting.href;
  const deliveryType=pending?'verify':confirmed?'confirmation':'reminder-'+item.schedule_revision;
  const message=pending?{subject:title,text:[title,event,link].join('\n\n'),
   html:renderEmail({title,action:{label:'Confirm registration',url:link}})}:
   builtins.email(setting,valid.rows[0].content,{details,event,join,link});
  await send({to:item.email,...message,idempotencyKey:'tmc-event-guest-'+item.id+'-'+deliveryType},env);
  await db.query(`UPDATE hub_event_guest SET verification_sent_at=CASE WHEN $3 THEN NOW() ELSE verification_sent_at END,
   confirmation_sent_at=CASE WHEN $5 THEN NOW() ELSE confirmation_sent_at END,
   reminded_revision=CASE WHEN $3 OR $5 THEN reminded_revision ELSE $4 END,attempts=0,claim=NULL,claim_until=NULL WHERE id=$1 AND claim=$2`,
  [item.id,claim,pending,item.schedule_revision,confirmed]);
 }catch(error){
  await db.query(`UPDATE hub_event_guest SET claim=NULL,claim_until=NULL,retry_at=NOW()+$3::integer*INTERVAL '1 second',
   attempts=CASE WHEN $4 THEN 6 ELSE attempts END WHERE id=$1 AND claim=$2`,
  [item.id,claim,Math.max(60*2**item.attempts,error.retryAfter??0),[400,401,403,422].includes(error.providerStatus)]);
 }
}
function startPublicEventDelivery(pool,key,env=process.env,send=sendEmail){
 if(!canRegister(env))return ()=>{};
 let active=false,cleanedAt=0;
 const timer=setInterval(async()=>{
  if(active)return;
  active=true;
  try{
   if(Date.now()-cleanedAt>3600_000){
    await pool.query("DELETE FROM hub_event_guest WHERE status='pending' AND expires_at<NOW()-INTERVAL '1 day'");
    cleanedAt=Date.now();
   }
   await eventRegistrationDelivery(pool,key,env,send);
  }catch(error){console.error('Event registration worker:',error.code||error.name);}
  finally{active=false;}
 },5000);
 timer.unref();
 return ()=>clearInterval(timer);
}

module.exports={schema,registerPublicEvents,startPublicEventDelivery,canRegister,confirmRegistration,makeToken,eventRegistrationDelivery};
