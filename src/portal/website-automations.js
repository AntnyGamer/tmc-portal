'use strict';
const builtins=require('./builtin-automations');

const {createHash,randomUUID}=require('node:crypto');
const {productionMain}=require('./deployment-env');
const {withTransaction}=require('../data/transaction');
const {sendEmail,publicPortalOrigin}=require('../notifications/email-delivery');
const {renderEmail}=require('../notifications/email-template');

const {allowed,requirePermission}=require('./permissions');
const schema=builtins.schema+`
 ALTER TABLE people ADD COLUMN IF NOT EXISTS activated_at TIMESTAMPTZ;
 DO $automation_notice$ BEGIN
  IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='hub_notices'::regclass AND conname='hub_notices_kind_check'
   AND pg_get_constraintdef(oid) ILIKE '%automation%') THEN
   ALTER TABLE hub_notices DROP CONSTRAINT IF EXISTS hub_notices_kind_check;
   ALTER TABLE hub_notices ADD CONSTRAINT hub_notices_kind_check
    CHECK(kind IN ('event','opportunity','resource','integration','automation'));
  END IF;
 END $automation_notice$;
 CREATE TABLE IF NOT EXISTS website_automation_rule (
  id UUID PRIMARY KEY, name TEXT NOT NULL, event TEXT NOT NULL, action TEXT NOT NULL,
  audience TEXT NOT NULL, content TEXT NOT NULL, delay_minutes INTEGER NOT NULL CHECK(delay_minutes BETWEEN 0 AND 43200),
  enabled_at TIMESTAMPTZ, changed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE TABLE IF NOT EXISTS website_automation_job (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), rule UUID NOT NULL REFERENCES website_automation_rule(id),
  event_key TEXT NOT NULL, recipient BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE, event TEXT NOT NULL,
  name TEXT NOT NULL, action TEXT NOT NULL, content TEXT NOT NULL, subject_ref TEXT,
  run_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), first_attempt TIMESTAMPTZ,
  claim_until TIMESTAMPTZ, claim UUID, attempts INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','complete','skipped','failed','attention')),
  attempted_address TEXT, finished_at TIMESTAMPTZ, UNIQUE(rule,event_key,recipient)
 );
 CREATE INDEX IF NOT EXISTS website_automation_job_due ON website_automation_job(run_at) WHERE state='pending';
 ALTER TABLE website_automation_rule ADD COLUMN IF NOT EXISTS revision INTEGER NOT NULL DEFAULT 1;
 ALTER TABLE website_automation_job ADD COLUMN IF NOT EXISTS rule_revision INTEGER NOT NULL DEFAULT 1;
 ALTER TABLE website_automation_job ADD COLUMN IF NOT EXISTS attempted_payload TEXT;
`;
const events={
 application_submitted:`SELECT id::text AS id,verified_at AS occurred,NULL::bigint AS target FROM membership_applications WHERE verified_at IS NOT NULL`,
 application_approved:`SELECT id::text AS id,decided_at AS occurred,person_id AS target FROM membership_applications WHERE status='approved'`,
 account_activated:`SELECT id::text AS id,activated_at AS occurred,id AS target FROM people WHERE is_active AND activated_at IS NOT NULL`,
 member_inactive:`SELECT id::text||':'||extract(epoch from portal_activity_at)::text AS id,portal_activity_at+INTERVAL '7 days' AS occurred,id AS target
  FROM people WHERE is_active AND password_hash IS NOT NULL AND portal_activity_at<=NOW()-INTERVAL '7 days'`,
 newsletter_subscribed:`SELECT md5(email)||':'||extract(epoch from recorded_at)::text AS id,recorded_at AS occurred,NULL::bigint AS target
  FROM newsletter_consent WHERE status='subscribed'`,
 upcoming_event:`SELECT id::text||':'||schedule_revision::text AS id, GREATEST(updated_at,starts_at-INTERVAL '24 hours') AS occurred,NULL::bigint AS target
  FROM hub_activities WHERE kind='event' AND audience='all' AND published AND archived_at IS NULL AND starts_at>NOW() AND starts_at<=NOW()+INTERVAL '24 hours'`
};
const websiteEvents=['website_form','article_published'];
const memberEvents=['application_approved','account_activated','member_inactive'];
const labels={
 application_submitted:'Email verified',application_approved:'Membership application approved',
 account_activated:'Member account activated',member_inactive:'Member inactive for seven days',
 newsletter_subscribed:'Newsletter subscription recorded',upcoming_event:'Public event within 24 hours',
 website_form:'Website form submitted',article_published:'Blog article published'
};
const bad=(message,status=400)=>Object.assign(Error(message),{status});
const bounded=(value,min,max)=>{
 if(typeof value!=='string'||value.includes('\0'))return false;
 const length=value.trim().length;
 return length>=min&&length<=max;
};
const validId=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const emailAllowed=env=>productionMain(env)&&env.TMC_AUTOMATION_EMAIL_ENABLED==='true'&&Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM);
const stopPending=(db,id)=>db.query(`UPDATE website_automation_job
 SET state=CASE WHEN first_attempt IS NULL THEN 'skipped' ELSE 'attention' END,finished_at=NOW()
 WHERE rule=$1 AND state='pending' AND claim_until IS NULL`,[id]);

function registerAutomations(app,{pool,access,adminWrite,permissionWrite,env=process.env}){
 const path='/api/website-management/automations';
 builtins.registerBuiltins(app,{path,access,permissionWrite,publicPortalOrigin});
 app.get(path,...access,async(req,res)=>{
  const builtin=await builtins.listBuiltins(pool);
  if(!allowed(req.user,'automations'))return res.json({builtin,rules:[],jobs:[],events:{}});
  const [rules,jobs]=await Promise.all([
   pool.query('SELECT * FROM website_automation_rule ORDER BY changed_at DESC LIMIT 40'),
   pool.query(`SELECT name,event,action,state,run_at,finished_at,attempts FROM website_automation_job
    ORDER BY created_at DESC LIMIT 75`)
  ]);
  res.json({builtin,rules:rules.rows,jobs:jobs.rows,events:labels,emailAvailable:emailAllowed(env),runner:productionMain(env)});
 });
 app.post(path,...access,requirePermission('automations'),async(req,res)=>{
  const input=req.body??{};
  const id=input.id;
  if(id!==undefined&&!validId.test(id))throw bad('Choose a valid automation.');
  const result=await adminWrite(req.user,async(db,actor)=>{
   if(input.enabled===false&&id&&!Object.hasOwn(input,'name')){
    const row=await db.query('UPDATE website_automation_rule SET enabled_at=NULL,changed_at=NOW(),revision=revision+1 WHERE id=$1',[id]);
    if(!row.rowCount)throw bad('Automation not found.',404);
    await stopPending(db,id);
    return {id};
   }
   const {name,event,action,audience,content,delayMinutes}=input;
   if(action==='email'&&!allowed(actor,'automationEmail')){
    const previous=id&&(await db.query("SELECT name,content FROM website_automation_rule WHERE id=$1 AND action='email' FOR UPDATE",[id])).rows[0];
    if(!previous||previous.name!==name||previous.content!==content)throw bad('Email editing permission required.',403);
   }
   if(!bounded(name,1,100)||!bounded(content,1,1000)||!Object.hasOwn(labels,event)||
      !['portal','email'].includes(action)||!['admins','member'].includes(audience)||
      (audience==='member'&&(!memberEvents.includes(event)||action==='email'))||
      !Number.isSafeInteger(delayMinutes)||delayMinutes<0||delayMinutes>43200)throw bad('Complete the automation settings within their limits.');
   if(input.enabled===true&&action==='email'&&!emailAllowed(env))throw bad('Automated email is disabled for this environment.',503);
   if(!id&&(await db.query('SELECT count(*)::int AS count FROM website_automation_rule')).rows[0].count>=40)throw bad('Edit an existing automation to stay within the 40-rule limit.',409);
   if(id){
    const updated=await db.query(`UPDATE website_automation_rule SET name=$2,event=$3,action=$4,audience=$5,content=$6,delay_minutes=$7,
     changed_at=NOW(),revision=revision+1,enabled_at=CASE WHEN $8 THEN NOW() ELSE NULL END WHERE id=$1`,
    [id,name.trim(),event,action,audience,content.trim(),delayMinutes,input.enabled===true]);
    if(!updated.rowCount)throw bad('Automation not found.',404);
    await stopPending(db,id);
    return {id};
   }
   const created=randomUUID();
   await db.query(`INSERT INTO website_automation_rule(id,name,event,action,audience,content,delay_minutes)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,[created,name.trim(),event,action,audience,content.trim(),delayMinutes]);
   return {id:created};
  });
  res.status(result.status??200).json(result.body??result);
 });
}

async function queueRule(db,rule,source,parameters=[]){
 const revisionParameter=9+parameters.length;
 await db.query(`INSERT INTO website_automation_job(rule,event_key,recipient,event,name,action,content,subject_ref,run_at,rule_revision)
  SELECT $1,signal.id,p.id,$2,$3,$4,$5,signal.id,GREATEST(NOW(),signal.occurred)+$6::integer*INTERVAL '1 minute',r.revision
  FROM (${source}) signal JOIN people p ON p.is_active AND p.password_hash IS NOT NULL
    AND (($7='admins' AND p.is_admin) OR ($7='member' AND p.id=signal.target))
  JOIN website_automation_rule r ON r.id=$1 AND r.revision=$${revisionParameter} AND r.enabled_at IS NOT NULL
  WHERE signal.occurred>=$8 AND signal.occurred<=NOW()
    AND NOT EXISTS(SELECT 1 FROM website_automation_job j WHERE j.rule=$1 AND j.event_key=signal.id AND j.recipient=p.id)
  ORDER BY signal.occurred,signal.id,p.id LIMIT 100 ON CONFLICT(rule,event_key,recipient) DO NOTHING`,
 [rule.id,rule.event,rule.name,rule.action,rule.content,rule.delay_minutes,rule.audience,rule.enabled_at,...parameters,rule.revision]);
}

async function websiteSignals(env,fetcher){
 if(!env.TMC_WEBSITE_EDITOR_KEY||env.TMC_WEBSITE_EDITOR_KEY.length<32)return [];
 const response=await fetcher('http://127.0.0.1:4174/_manage/automation-events',{
  headers:{Authorization:'Bearer '+env.TMC_WEBSITE_EDITOR_KEY,'X-TMC-Actor':'0'},redirect:'error',signal:AbortSignal.timeout(4500)
 });
 if(!response.ok){await response.body?.cancel();return [];}
 const result=await response.json();
 return Array.isArray(result)?result.slice(0,500).filter(item=>websiteEvents.includes(item.event)&&
  typeof item.id==='string'&&item.id.length<=180&&Number.isFinite(Date.parse(item.occurred))):[];
}

async function scanAutomationRules(pool,env,fetcher){
 const {rows:rules}=await pool.query('SELECT * FROM website_automation_rule WHERE enabled_at IS NOT NULL ORDER BY changed_at LIMIT 40');
 if(!rules.length)return;
 const signals=rules.some(rule=>websiteEvents.includes(rule.event))?await websiteSignals(env,fetcher).catch(()=>[]):[];
 for(const rule of rules){
  if(Object.hasOwn(events,rule.event))await queueRule(pool,rule,events[rule.event]);
  else{
   const selected=signals.filter(item=>item.event===rule.event);
   if(selected.length)await queueRule(pool,rule,'SELECT t.id,t.occurred,NULL::bigint AS target FROM jsonb_to_recordset($9) AS t(id text, occurred timestamptz)',[JSON.stringify(selected)]);
  }
 }
}

async function deliverAutomation(pool,env,send){
 const claim=randomUUID();
 const {rows:[job]}=await pool.query(`WITH pending AS (
  SELECT id FROM website_automation_job WHERE state='pending' AND run_at<=NOW()
   AND (claim_until IS NULL OR claim_until<=NOW()) ORDER BY run_at,id LIMIT 1 FOR UPDATE SKIP LOCKED
 ) UPDATE website_automation_job j SET claim_until=NOW()+INTERVAL '60 seconds',claim=$1 FROM pending WHERE j.id=pending.id RETURNING j.*`,[claim]);
 if(!job)return false;
 const finish=state=>pool.query(`UPDATE website_automation_job SET state=$3,finished_at=NOW(),claim_until=NULL WHERE id=$1 AND claim=$2`,[job.id,claim,state]);
 const {rows:[current]}=await pool.query(`SELECT p.email_address,p.email_announcements_enabled,
  EXISTS(SELECT 1 FROM newsletter_consent n WHERE n.email=p.email_address AND n.status='suppressed') AS suppressed
  FROM website_automation_rule r JOIN people p ON p.id=$2 AND p.is_active AND p.password_hash IS NOT NULL
  WHERE r.id=$1 AND r.enabled_at IS NOT NULL AND r.revision=$3 AND r.enabled_at<=$4 AND (r.audience='member' OR p.is_admin)`,
 [job.rule,job.recipient,job.rule_revision,job.created_at]);
 if(!current){await finish(job.first_attempt?'attention':'skipped');return true;}
 if(job.event==='member_inactive'){
  const {rows}=await pool.query(`SELECT 1 FROM people WHERE id=$1 AND id::text||':'||extract(epoch from portal_activity_at)::text=$2
   AND portal_activity_at<=NOW()-INTERVAL '7 days'`,[job.recipient,job.subject_ref]);
  // For an administrative notice, the event's subject can differ from the recipient.
  if(!rows.length){
   const actor=job.subject_ref?.split(':')[0];
   const {rows:inactive}=await pool.query(`SELECT 1 FROM people WHERE id=$1 AND is_active AND
     id::text||':'||extract(epoch from portal_activity_at)::text=$2 AND portal_activity_at<=NOW()-INTERVAL '7 days'`,[actor,job.subject_ref]);
   if(!inactive.length){await finish(job.first_attempt?'attention':'skipped');return true;}
  }
 }
 if(job.event==='upcoming_event'){
  const {rows}=await pool.query(`SELECT 1 FROM hub_activities WHERE id=$1 AND id::text||':'||schedule_revision::text=$2
   AND starts_at>NOW() AND published AND audience='all' AND archived_at IS NULL`,[job.subject_ref?.split(':')[0],job.subject_ref]);
  if(!rows.length){await finish(job.first_attempt?'attention':'skipped');return true;}
 }
 if(job.action==='portal'){
  await withTransaction(pool,async db=>{
   const {rowCount}=await db.query(`SELECT 1 FROM website_automation_rule r JOIN people p ON p.id=$3 AND p.is_active
    AND p.password_hash IS NOT NULL AND (r.audience='member' OR p.is_admin)
    WHERE r.id=$1 AND r.revision=$2 AND r.enabled_at IS NOT NULL FOR SHARE OF r,p`,[job.rule,job.rule_revision,job.recipient]);
   if(!rowCount){
    await db.query("UPDATE website_automation_job SET state='skipped',finished_at=NOW(),claim_until=NULL WHERE id=$1 AND claim=$2",[job.id,claim]);
    return;
   }
   await db.query(`INSERT INTO hub_notices(person_id,kind,target_id,reason)
    SELECT $1,'automation',$2::uuid::text,'configured' WHERE EXISTS(SELECT 1 FROM website_automation_job WHERE id=$2::uuid AND claim=$3 AND state='pending')
    ON CONFLICT DO NOTHING`,[job.recipient,job.id,claim]);
   await db.query("UPDATE website_automation_job SET state='complete',finished_at=NOW(),claim_until=NULL WHERE id=$1 AND claim=$2",[job.id,claim]);
  });
  return true;
 }
 const to=current.email_address;
 if(!emailAllowed(env)||!to||!current.email_announcements_enabled||current.suppressed){
  await finish(job.first_attempt?'attention':'skipped');return true;
 }
 if((job.attempted_address&&job.attempted_address!==to)||job.attempts>=6||
   (job.first_attempt&&Date.now()-Date.parse(job.first_attempt)>23*3600_000)){
  await finish('attention');return true;
 }
 const origin=publicPortalOrigin();
 const mail={to,subject:'TMC Portal: '+job.name,text:job.content+'\n\n'+origin,
  html:renderEmail({title:job.name,paragraphs:[job.content],action:{label:'Open portal',url:origin},
   footer:['You can manage announcement emails in Portal Settings.']}),idempotencyKey:'tmc-automation-'+job.id};
 const digest=createHash('sha256').update(JSON.stringify([env.EMAIL_FROM,env.RESEND_API_KEY,mail])).digest('hex');
 if(job.first_attempt&&job.attempted_payload!==digest){await finish('attention');return true;}
 const marked=await pool.query(`UPDATE website_automation_job j SET first_attempt=COALESCE(first_attempt,NOW()),
  attempted_address=$3,attempted_payload=$4,attempts=attempts+1 WHERE j.id=$1 AND j.claim=$2
  AND EXISTS(SELECT 1 FROM website_automation_rule r JOIN people p ON p.id=j.recipient
   WHERE r.id=j.rule AND r.revision=j.rule_revision AND r.enabled_at IS NOT NULL AND p.is_admin AND p.is_active
    AND p.password_hash IS NOT NULL AND p.email_announcements_enabled AND p.email_address=$3)
  AND NOT EXISTS(SELECT 1 FROM newsletter_consent n WHERE lower(n.email)=lower($3) AND n.status='suppressed')`,[job.id,claim,to,digest]);
 if(!marked.rowCount){await finish(job.first_attempt?'attention':'skipped');return true;}
 try{
  await send(mail,env);
  await finish('complete');
 }catch(error){
  if([400,401,403,422].includes(error.providerStatus))await finish(job.first_attempt?'attention':'failed');
  else await pool.query(`UPDATE website_automation_job SET claim_until=NULL,run_at=NOW()+$3::integer*INTERVAL '1 second'
    WHERE id=$1 AND claim=$2`,[job.id,claim,Math.max(120*2**job.attempts,error.retryAfter??0)]);
 }
 return true;
}
function startAutomations(pool,env=process.env,send=sendEmail,fetcher=fetch){
 if(!productionMain(env))return ()=>{};
 let active=false,stopped=false;
 const timer=setInterval(async()=>{
  if(active||stopped)return;
  active=true;
  try{
   await scanAutomationRules(pool,env,fetcher);
   for(let i=0;i<5&&!stopped;i++)if(!await deliverAutomation(pool,env,send))break;
  }catch(error){console.error('Website automation worker:',error.code||error.name);}
  finally{active=false;}
 },60_000);
 timer.unref();
 return ()=>{stopped=true;clearInterval(timer);};
}

module.exports={schema,registerAutomations,startAutomations,scanAutomationRules,deliverAutomation};
