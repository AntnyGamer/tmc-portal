'use strict';
const {permissionSql}=require('./permissions');

const {createHash,randomUUID}=require('node:crypto');
const {setTimeout:delay}=require('node:timers/promises');
const express=require('express');
const {productionMain}=require('./deployment-env');
const {independentContacts}=require('./newsletter-consent');
const {emailAddress,publicPortalOrigin,sendEmail}=require('../notifications/email-delivery');
const {escapeHtml,lines,renderEmail}=require('../notifications/email-template');

const schema=`
 CREATE TABLE IF NOT EXISTS newsletter_campaign (
  id UUID PRIMARY KEY, subject TEXT NOT NULL, content JSONB NOT NULL, audience JSONB NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('draft','template','queued','cancelled','finished')),
  author BIGINT REFERENCES people(id) ON DELETE SET NULL, revision INTEGER NOT NULL DEFAULT 1,
  scheduled_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE TABLE IF NOT EXISTS newsletter_delivery (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(), campaign UUID NOT NULL REFERENCES newsletter_campaign(id),
  email VARCHAR(254) NOT NULL, state TEXT NOT NULL DEFAULT 'pending'
    CHECK(state IN ('pending','accepted','skipped','failed','attention')),
  attempts INTEGER NOT NULL DEFAULT 0, first_attempt TIMESTAMPTZ, attempted_payload TEXT,
  retry_at TIMESTAMPTZ, claim UUID, claim_until TIMESTAMPTZ, provider_id TEXT UNIQUE,
  delivered_at TIMESTAMPTZ, bounced_at TIMESTAMPTZ, failed_at TIMESTAMPTZ,
  opened_at TIMESTAMPTZ, clicked_at TIMESTAMPTZ, provider_status INTEGER,
  UNIQUE(campaign,email)
 );
 CREATE INDEX IF NOT EXISTS newsletter_delivery_pending ON newsletter_delivery(campaign,retry_at) WHERE state='pending';
 ALTER TABLE newsletter_campaign ADD COLUMN IF NOT EXISTS article JSONB;
 CREATE UNIQUE INDEX IF NOT EXISTS newsletter_campaign_one_article ON newsletter_campaign((article->>'id'))
  WHERE article IS NOT NULL AND status IN ('queued','finished');
`;

const UUID=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAX_RECIPIENTS=1000;
const bad=(message,status=400)=>Object.assign(Error(message),{status});
const campaignEnabled=env=>productionMain(env)&&independentContacts(env)&&env.TMC_EMAIL_CAMPAIGNS_ENABLED==='true'&&
 Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM&&env.TMC_CAMPAIGN_POSTAL_ADDRESS&&/^whsec_[A-Za-z0-9+/]{22,128}={0,2}$/.test(env.TMC_RESEND_NEWSLETTER_WEBHOOK_SECRET??''));
const address=(value,type)=>{
 const url=typeof value==='string'&&value.length<=1000?URL.parse(value):null;
 if(!url||url.protocol!=='https:'||url.username||url.password||url.port||!url.hostname.includes('.'))throw bad('Use a public HTTPS address.');
 if(type==='image'&&(url.origin!=='https://www.themoralcoalition.org'||!/^\/(?:media|uploads)\/[a-z0-9_~.-]+$/i.test(url.pathname))){
  throw bad('Use a public image from the TMC website media library.');
 }
 return url.href;
};
const field=(value,max)=>{
 if(typeof value!=='string'||!value.trim()||value.trim().length>max||value.includes('\0'))throw bad('Complete the required fields within their character limits.');
 return value.trim();
};

function campaignContent(body){
 const subject=field(body?.subject,150);
 if(/[\r\n\x00-\x1f]/.test(subject))throw bad('Use one line for the subject.');
 if(!Array.isArray(body.blocks)||body.blocks.length<1||body.blocks.length>20)throw bad('Add between one and twenty content blocks.');
 const blocks=body.blocks.map(block=>{
  if(!['text','heading','bold','italic','button','link','image'].includes(block?.type))throw bad('Choose a supported content block.');
  return {type:block.type,text:field(block.text,block.type==='text'?2400:200),
   ...(['image','link','button'].includes(block.type)?{url:address(block.url,block.type)}:{})};
 });
 return {subject,blocks};
}

function audience(input={}){
 if(!input||Array.isArray(input)||typeof input!=='object')throw bad('Choose a valid audience.');
 const member=input.member??'', role=input.role??'', participation=input.participation??'', query=input.query??'';
 if(!['','active','inactive','no_account'].includes(member)||typeof role!=='string'||role.length>100||
    !['','in_person','remote'].includes(participation)||typeof query!=='string'||query.length>254)throw bad('Choose valid recipient filters.');
 const selected=input.selected??[];
 if(!Array.isArray(selected)||selected.length>MAX_RECIPIENTS||selected.some(item=>!emailAddress(item)))throw bad('Select valid recipients.');
 return {includeNonSubscribers:input.includeNonSubscribers===true,member,role,participation,query:query.trim().toLowerCase(),selected:[...new Set(selected.map(emailAddress))].sort()};
}

async function eligible(db,filters,{email=null,limit=MAX_RECIPIENTS+1,after=''}={}){
 return (await db.query(`SELECT DISTINCT lower(n.email) AS email FROM (
   SELECT email FROM newsletter_consent WHERE status='subscribed'
   UNION SELECT email_address AS email FROM people WHERE $9::boolean AND email_address IS NOT NULL
  ) n
  WHERE lower(n.email)>$6 AND length(n.email)<=254
   AND lower(n.email) ~ $10 AND strpos(n.email,'..')=0 AND ($7::text IS NULL OR lower(n.email)=$7)
   AND NOT EXISTS(SELECT 1 FROM newsletter_consent excluded WHERE lower(excluded.email)=lower(n.email) AND excluded.status<>'subscribed')
   AND (cardinality($4::text[])=0 OR lower(n.email)=ANY($4::text[]))
   AND ($5='' OR strpos(lower(n.email),$5)>0 OR EXISTS(SELECT 1 FROM people p WHERE lower(p.email_address)=lower(n.email) AND strpos(lower(p.name),$5)>0))
   AND (($1='' AND $2='' AND $3='') OR ($1='no_account' AND $2='' AND $3='' AND
     NOT EXISTS(SELECT 1 FROM people p WHERE lower(p.email_address)=lower(n.email) AND p.password_hash IS NOT NULL))
    OR EXISTS(SELECT 1 FROM people p WHERE lower(p.email_address)=lower(n.email) AND p.password_hash IS NOT NULL
      AND ($1='' OR ($1='active' AND p.is_active) OR ($1='inactive' AND NOT p.is_active))
      AND ($2='' OR $2=ANY(p.roles)) AND ($3='' OR $3=p.participation_mode)))
  ORDER BY email LIMIT $8`,[filters.member,filters.role,filters.participation,filters.selected,filters.query,after,email,limit,filters.includeNonSubscribers===true,"^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9]([a-z0-9.-]*[a-z0-9])?\\.[a-z]{2,}$"])).rows.map(row=>row.email);
}

function articleTarget(value){
 if(value==null)return null;
 const website='https://www.themoralcoalition.org';
 if(!value||typeof value.id!=='string'||!(/^(?:new-page-[0-9a-f-]{36}|\/blog\/post\/[a-z0-9-]{1,170})$/).test(value.id)||
  typeof value.canonical!=='string'||!value.canonical.startsWith(website+'/blog/post/')||
  !/^\/blog\/post\/[a-z0-9-]{1,160}$/.test(value.canonical.slice(website.length))||
  !/^[a-f0-9]{64}$/.test(value.digest??''))throw bad('Choose a valid public article.');
 return {id:value.id,canonical:value.canonical,digest:value.digest};
}

function message({subject,content,audience},unsubscribeUrl,env){
 const html=content.map(({type,text,url})=>{
  const value=lines(text), href=escapeHtml(url??'');
  if(type==='heading')return '<h2>'+value+'</h2>';
  if(type==='image')return '<p><img src="'+href+'" alt="'+escapeHtml(text)+'" style="max-width:100%;height:auto"></p>';
  if(type==='link'||type==='button')return '<p><a href="'+href+'"'+(type==='button'?' style="background:#563164;color:white;padding:12px;text-decoration:none;border-radius:8px"':'')+'>'+value+'</a></p>';
  const tag={bold:'strong',italic:'em'}[type];
  return '<p>'+(tag?'<'+tag+'>'+value+'</'+tag+'>':value)+'</p>';
 }).join('');
 const footer=[audience?.includeNonSubscribers?'You are receiving this email from The Moral Coalition. You can unsubscribe from future campaigns below.':'You are receiving this newsletter because you subscribed to updates from The Moral Coalition.',
  env.TMC_CAMPAIGN_POSTAL_ADDRESS||'Organization mailing address will appear here.'];
 return {
  subject,text:[subject,...content.map(block=>block.text+(block.url?' '+block.url:'')),...footer,...(unsubscribeUrl?['Unsubscribe: '+unsubscribeUrl]:[])].join('\n\n'),
  html:renderEmail({title:subject,bodyHtml:html,footer,unsubscribeUrl}),
  ...(unsubscribeUrl?{headers:{'List-Unsubscribe':'<'+unsubscribeUrl+'>','List-Unsubscribe-Post':'List-Unsubscribe=One-Click'}}:{})
 };
}

function publishedArticleCheck(env,fetcher=fetch){
 const checked=new Map();
 return async article=>{
  const {id,canonical,digest}=articleTarget(article);
  const cacheKey=id+':'+digest;
  const cached=checked.get(cacheKey);
  if(cached&&cached.expires>Date.now())return cached.ready;
  let ready=false;
  try{
   if(env.TMC_WEBSITE_EDITOR_KEY?.length>=32){
    const query=new URLSearchParams({path:id,digest});
    const service=await fetcher('http://127.0.0.1:4174/_manage/article-campaign?'+query,{
     headers:{Authorization:'Bearer '+env.TMC_WEBSITE_EDITOR_KEY,'X-TMC-Actor':'0'},redirect:'error',signal:AbortSignal.timeout(2500)
    });
    if(service.ok){
     const data=await service.json();
     if(data.ready===true&&data.canonical===canonical){
      const publicPage=await fetcher(canonical,{method:'HEAD',redirect:'error',signal:AbortSignal.timeout(3000)});
      ready=publicPage.ok&&publicPage.headers.get('content-type')?.startsWith('text/html')&&
       !publicPage.headers.get('x-robots-tag')?.includes('noindex');
     }
    }else await service.body?.cancel();
   }
  }catch{}
  if(checked.size>=40)checked.delete(checked.keys().next().value);
  checked.set(cacheKey,{ready,expires:Date.now()+10_000});
  return ready;
 };
}

function startCampaignDelivery(pool,env=process.env,send=sendEmail){
 if(!campaignEnabled(env))return ()=>{};
 let running=false,stopped=false;
 const articleReady=publishedArticleCheck(env);
 const tick=async()=>{
  if(running||stopped)return;
  running=true;
  let db;
  try{
   db=await pool.connect();
   const {rows:[lock]}=await db.query('SELECT pg_try_advisory_lock(214,19) AS acquired');
   if(!lock.acquired)return;
   for(let i=0;i<8&&!stopped;i++){
    if(!await deliverCampaignRecipient(db,env,send,articleReady))break;
    if(i<7&&!stopped)await delay(650);
   }
  }catch(error){console.error('Newsletter campaign worker:',error.code||error.name);}
  finally{
   if(db){
    // Destroy this connection if its session lock could not be released.
    try{await db.query('SELECT pg_advisory_unlock(214,19)');db.release();}
    catch(error){db.release(error);}
   }
   running=false;
  }
 };
 const timer=setInterval(tick,10_000);
 timer.unref();
 return ()=>{stopped=true;clearInterval(timer);};
}

async function deliverCampaignRecipient(db,env,send,articleReady=publishedArticleCheck(env)){
 await db.query(`UPDATE newsletter_campaign c SET status=CASE WHEN c.article IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM newsletter_delivery d WHERE d.campaign=c.id AND d.first_attempt IS NOT NULL
 ) THEN 'cancelled' ELSE 'finished' END,updated_at=NOW()
  WHERE c.status='queued' AND NOT EXISTS(SELECT 1 FROM newsletter_delivery d WHERE d.campaign=c.id AND d.state='pending')`);
 const claim=randomUUID();
 const {rows:[recipient]}=await db.query(`WITH next AS (
  SELECT d.id FROM newsletter_delivery d JOIN newsletter_campaign c ON c.id=d.campaign
  WHERE c.status='queued' AND c.scheduled_at<=NOW() AND d.state='pending'
   AND NOT EXISTS(SELECT 1 FROM newsletter_delivery paused WHERE paused.state='pending' AND paused.provider_status IN (401,403,429) AND paused.retry_at>NOW())
   AND (d.retry_at IS NULL OR d.retry_at<=NOW()) AND (d.claim_until IS NULL OR d.claim_until<=NOW())
  ORDER BY c.scheduled_at, d.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
 ), claimed AS (
  UPDATE newsletter_delivery d SET claim=$1,claim_until=NOW()+INTERVAL '45 seconds'
  FROM next WHERE d.id=next.id RETURNING d.*
 ) SELECT d.*,c.subject,c.content,c.audience,c.article,c.scheduled_at,
    (d.first_attempt<NOW()-INTERVAL '23 hours') AS expired
  FROM claimed d JOIN newsletter_campaign c ON c.id=d.campaign`,[claim]);
 if(!recipient)return false;
 const settle=(state,status=null,id=null)=>db.query(`UPDATE newsletter_delivery SET state=$3,
  provider_status=$4,provider_id=COALESCE($5,provider_id),claim=NULL,claim_until=NULL WHERE id=$1 AND claim=$2`,
 [recipient.id,claim,state,status,id]);
 if(recipient.provider_id){await settle('accepted',null,recipient.provider_id);return true;}
 if(recipient.expired||recipient.attempts>=10){await settle('attention');return true;}
 if(recipient.article&&!await articleReady(recipient.article)){
  if(Date.now()-Date.parse(recipient.scheduled_at)>48*3600_000){
   await db.query(`UPDATE newsletter_delivery SET state='attention',claim=NULL,claim_until=NULL
    WHERE campaign=$1 AND state='pending'`,[recipient.campaign]);
  }else await db.query(`UPDATE newsletter_delivery SET claim=NULL,claim_until=NULL,retry_at=NOW()+INTERVAL '1 minute'
   WHERE campaign=$1 AND state='pending' AND (claim IS NULL OR claim=$2)`,[recipient.campaign,claim]);
  return true;
 }
 const origin=publicPortalOrigin();
 const unsubscribe=origin+'/newsletter/unsubscribe/'+recipient.id;
 const payload={to:recipient.email,...message(recipient,unsubscribe,env),
  tags:[{name:'tmc_campaign_delivery',value:recipient.id}],idempotencyKey:'tmc-campaign-'+recipient.id,returnId:true};
 const digest=createHash('sha256').update(JSON.stringify([env.EMAIL_FROM,env.RESEND_API_KEY,payload])).digest('hex');
 if(recipient.attempted_payload&&recipient.attempted_payload!==digest){await settle('attention');return true;}
 const [email]=await eligible(db,recipient.audience,{email:recipient.email,limit:1});
 if(!email){await settle(recipient.attempts?'attention':'skipped');return true;}
 const marked=await db.query(`WITH active AS (
  SELECT id FROM newsletter_campaign WHERE id=$4 AND status='queued' FOR UPDATE
 ) UPDATE newsletter_delivery d SET first_attempt=COALESCE(first_attempt,NOW()),attempts=attempts+1,attempted_payload=$3
  FROM active WHERE d.campaign=active.id AND d.id=$1 AND d.claim=$2 AND d.state='pending'
  AND (EXISTS(SELECT 1 FROM newsletter_consent n WHERE lower(n.email)=d.email AND n.status='subscribed')
   OR ($5::boolean AND EXISTS(SELECT 1 FROM people p WHERE lower(p.email_address)=d.email)))
  AND NOT EXISTS(SELECT 1 FROM newsletter_consent n WHERE lower(n.email)=d.email AND n.status<>'subscribed')`,
 [recipient.id,claim,digest,recipient.campaign,recipient.audience.includeNonSubscribers===true]);
 if(!marked.rowCount){await settle(recipient.attempts?'attention':'skipped');return true;}
 try{
  const id=await send(payload,env);
  await settle('accepted',null,id);
 }catch(error){
  const status=error.providerStatus??null;
  if([400,422].includes(status)){
   await settle(recipient.attempts?'attention':'failed',status);
   return true;
  }
  const paused=[401,403,429].includes(status);
  const seconds=Math.max([401,403].includes(status)?600:paused?60:30,error.retryAfter??0,Math.min(3600,30*3**recipient.attempts));
  await db.query(`UPDATE newsletter_delivery SET claim=NULL,claim_until=NULL,provider_status=$3,
   retry_at=NOW()+$4::integer*INTERVAL '1 second' WHERE id=$1 AND claim=$2`,[recipient.id,claim,status,seconds]);
  return !paused;
 }
 return true;
}

function registerCampaigns(app,{pool,access,adminWrite,env=process.env}){
 const base='/api/website-management/campaigns';
 const router=express.Router();
 app.use(base,...access,router);
 const identify=req=>{
  if(!UUID.test(req.params.id))throw bad('Invalid campaign.');
  return req.params.id;
 };
 const change=work=>async(req,res)=>{
  const result=await adminWrite(req.user,db=>work(req,db));
  res.status(result.status??200).json(result.body??result);
 };
 const checkReady=()=>{if(!campaignEnabled(env))throw bad('Campaign delivery is unavailable. Check the production sender, webhook and mailing address.',503);};

 router.get('/',async(_req,res)=>{
  const {rows}=await pool.query(`SELECT c.id,c.subject,c.status,c.revision,c.scheduled_at,c.updated_at,c.article,
    (c.status='queued' AND count(d.first_attempt)=0) AS can_cancel,
    jsonb_build_object('recipients',count(d.id),'accepted',count(d.id) FILTER(WHERE d.state='accepted'),
      'delivered',count(d.delivered_at),'bounced',count(d.bounced_at),'failed',count(d.id) FILTER(WHERE d.state='failed' OR d.failed_at IS NOT NULL),
      'skipped',count(d.id) FILTER(WHERE d.state='skipped'),'attention',count(d.id) FILTER(WHERE d.state='attention'),
      'opened',count(d.opened_at),'clicked',count(d.clicked_at)) AS stats
    FROM (SELECT * FROM newsletter_campaign ORDER BY updated_at DESC LIMIT 60) c
    LEFT JOIN newsletter_delivery d ON d.campaign=c.id GROUP BY c.id,c.subject,c.status,c.revision,c.scheduled_at,c.updated_at,c.article
    ORDER BY c.updated_at DESC`);
  res.json({rows,enabled:campaignEnabled(env),tracking:env.TMC_CAMPAIGN_ENGAGEMENT_EVENTS==='true'});
 });
 router.post('/audience',async(req,res)=>{
  const filters=audience(req.body?.audience);
  const after=req.body?.after?emailAddress(req.body.after):'';
  if(after===null)throw bad('Invalid recipient cursor.');
  const emails=await eligible(pool,filters);
  const page=emails.filter(email=>email>after).slice(0,51);
  res.json({emails:page.slice(0,50),count:emails.length,overLimit:emails.length>MAX_RECIPIENTS,
   next:page.length===51?page[49]:null});
 });
 router.post('/preview',(req,res)=>{
  const {subject,blocks}=campaignContent(req.body);
  res.json(message({subject,content:blocks,audience:audience(req.body.audience)},null,env));
 });
 router.post('/test',async(req,res)=>{
  checkReady();
  const {subject,blocks}=campaignContent(req.body);
  const key=req.body.key;
  if(!UUID.test(key??''))throw bad('Invalid test request.');
  const {rows:[person]}=await pool.query(`SELECT email_address FROM people WHERE id=$1 AND is_active AND ${permissionSql('campaigns')} AND credential_version=$2`,[req.user.personId,req.user.version]);
  const to=emailAddress(person?.email_address);
  if(!to)throw bad('Verify your own portal email address before sending a test.');
  await sendEmail({...message({subject:'[Test] '+subject,content:blocks,audience:audience(req.body.audience)},null,env),to,idempotencyKey:'tmc-campaign-test-'+req.user.personId+'-'+key},env);
  res.json({sent:true});
 });
 router.get('/:id',async(req,res)=>{
  const {rows:[row]}=await pool.query('SELECT id,subject,content AS blocks,audience,status,revision,scheduled_at,article FROM newsletter_campaign WHERE id=$1',[identify(req)]);
  if(!row)throw bad('Campaign not found.',404);
  res.json(row);
 });
 router.post('/',change(async(req,db)=>{
  const {subject,blocks}=campaignContent(req.body);
  const {rows:[row]}=await db.query(`INSERT INTO newsletter_campaign(id,subject,content,audience,status,author,article)
   VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,revision`,
  [randomUUID(),subject,JSON.stringify(blocks),JSON.stringify(audience(req.body.audience)),req.body.template===true?'template':'draft',req.user.personId,
   req.body.template===true?null:articleTarget(req.body.article)]);
  return {status:201,body:row};
 }));
 router.post('/:id',change(async(req,db)=>{
  const {subject,blocks}=campaignContent(req.body);
  const revision=req.body.revision;
  if(!Number.isSafeInteger(revision)||revision<1)throw bad('Reload the draft before saving.');
  const {rows:[row]}=await db.query(`UPDATE newsletter_campaign SET subject=$2,content=$3,audience=$4,revision=revision+1,updated_at=NOW()
   WHERE id=$1 AND revision=$5 AND status IN ('draft','template') RETURNING id,revision`,
  [identify(req),subject,JSON.stringify(blocks),JSON.stringify(audience(req.body.audience)),revision]);
  if(!row)throw bad('The campaign changed. Reload it before saving.',409);
  return row;
 }));
 router.post('/:id/queue',change(async(req,db)=>{
  checkReady();
  const id=identify(req);
  const input=req.body?.scheduledAt;
  const when=input?Date.parse(input):Date.now();
  if((input&&!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(input))||!Number.isFinite(when)||
    (input&&new Date(when).toISOString().slice(0,19)!==input.slice(0,19))||
    when<Date.now()-60_000||when>Date.now()+366*86400_000)throw bad('Choose a valid publication time within the next year.');
  const {rows:[row]}=await db.query("SELECT audience,status,revision FROM newsletter_campaign WHERE id=$1 FOR UPDATE",[id]);
  if(!row||row.status!=='draft'||req.body?.revision!==row.revision)throw bad('Reload the current draft before confirming.',409);
  const emails=await eligible(db,row.audience);
  const fingerprint=createHash('sha256').update(emails.join('\n')).digest('hex');
  if(!emails.length||emails.length>MAX_RECIPIENTS||req.body.confirm!==emails.length||req.body.audienceFingerprint!==fingerprint){
   throw bad('The recipient list changed or exceeds the limit. Recheck and confirm the audience.',409);
  }
  await db.query('INSERT INTO newsletter_delivery(campaign,email) SELECT $1, unnest($2::text[])',[id,emails]);
  try{await db.query("UPDATE newsletter_campaign SET status='queued',scheduled_at=$2,updated_at=NOW() WHERE id=$1",[id,new Date(when)]);}
  catch(error){
   if(error.code==='23505'&&error.constraint==='newsletter_campaign_one_article')throw bad('This article already has a queued or completed email campaign.',409);
   throw error;
  }
  return {status:202,body:{id,count:emails.length}};
 }));
 router.get('/:id/confirmation',async(req,res)=>{
  const {rows:[row]}=await pool.query("SELECT audience,revision FROM newsletter_campaign WHERE id=$1 AND status='draft'",[identify(req)]);
  if(!row)throw bad('Save the campaign as a draft before confirming.',409);
  if(req.query.revision!==undefined&&req.query.revision!==String(row.revision)){
   throw bad('The campaign changed after you saved it. Reopen the latest draft before confirming.',409);
  }
  const emails=await eligible(pool,row.audience);
  res.json({count:emails.length,limit:MAX_RECIPIENTS,revision:row.revision,
   audienceFingerprint:createHash('sha256').update(emails.join('\n')).digest('hex')});
 });
 router.post('/:id/cancel',change(async(req,db)=>{
  const id=identify(req);
  const locked=await db.query("SELECT 1 FROM newsletter_campaign WHERE id=$1 AND status='queued' FOR UPDATE",[id]);
  if(!locked.rowCount)throw bad('Only campaigns that have not started can be cancelled.',409);
  const started=await db.query('SELECT 1 FROM newsletter_delivery WHERE campaign=$1 AND first_attempt IS NOT NULL LIMIT 1',[id]);
  if(started.rowCount)throw bad('Only campaigns that have not started can be cancelled.',409);
  await db.query("UPDATE newsletter_campaign SET status='cancelled',updated_at=NOW() WHERE id=$1",[id]);
  await db.query("UPDATE newsletter_delivery SET state='skipped',claim=NULL,claim_until=NULL WHERE campaign=$1 AND state='pending'",[id]);
  return {cancelled:true};
 }));
}

function registerCampaignUnsubscribe(app,{pool,env=process.env}){
 if(!productionMain(env)||!independentContacts(env))return;
 const path='/newsletter/unsubscribe/:id';
 const headers=res=>res.set('Cache-Control','no-store').set('X-Robots-Tag','noindex, nofollow');
 app.get(path,(req,res)=>{
  headers(res);
  if(!UUID.test(req.params.id))return res.sendStatus(404);
  res.type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Unsubscribe from TMC</title><main><h1>Unsubscribe from The Moral Coalition newsletter</h1><form method="post"><button>Confirm unsubscribe</button></form></main></html>');
 });
 app.post(path,express.urlencoded({extended:false,limit:'1kb'}),async(req,res)=>{
  headers(res);
  if(!UUID.test(req.params.id))return res.sendStatus(404);
  if(req.get('origin')&&req.get('origin')!==publicPortalOrigin()&&req.body?.['List-Unsubscribe']!=='One-Click')return res.sendStatus(403);
  await pool.query(`WITH existing AS (
   UPDATE newsletter_consent n SET status='unsubscribed',source='campaign_unsubscribe',recorded_at=NOW()
   FROM newsletter_delivery d WHERE d.id=$1 AND lower(n.email)=d.email AND n.status<>'suppressed'
   RETURNING n.email
  ) INSERT INTO newsletter_consent(email,status,source,recorded_at)
   SELECT email,'unsubscribed','campaign_unsubscribe',NOW() FROM newsletter_delivery d WHERE id=$1 AND NOT EXISTS(SELECT 1 FROM existing e WHERE lower(e.email)=d.email)
   ON CONFLICT(email) DO UPDATE SET status='unsubscribed',source='campaign_unsubscribe',recorded_at=NOW()
   WHERE newsletter_consent.status<>'suppressed'`,[req.params.id]);
  return res.type('html').send('<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Unsubscribed</title><main><h1>Newsletter unsubscribe recorded</h1></main></html>');
 });
}

module.exports={schema,registerCampaigns,registerCampaignUnsubscribe,startCampaignDelivery,deliverCampaignRecipient,publishedArticleCheck};
