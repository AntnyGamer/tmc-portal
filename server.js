'use strict';
const {liveDeployment,isolateIntegrations,releaseCommit,isPreview}=require('./src/portal/deployment-env');
if(require.main===module||(process.env.NODE_ENV!=='test'&&!process.env.NODE_TEST_CONTEXT))isolateIntegrations(process.env);
const finance=require('./src/portal/finance');
const responsibilities=require('./src/portal/responsibilities');
const express = require('express');
const {schema:POS_SCHEMA}=require('./src/portal/pos-store');
const {registerPos}=require('./src/portal/pos');
const {squareConfig}=require('./src/portal/pos-square');
const {gmailConfig}=require('./src/portal/pos-gmail');
const {plaidConfig}=require('./src/portal/pos-plaid');
const {startPollingWorker}=require('./src/process-utils');
const {schema:DISCORD_SCHEMA,registerDiscord,startDiscord,configuration:discordConfiguration}=require('./src/portal/discord');
const {schema:WHATSAPP_SCHEMA,registerWhatsApp,configuration:whatsappConfiguration}=require('./src/portal/whatsapp');
const {integrationSchema:BOT_INTEGRATION_SCHEMA,registerBotIntegrations,commandSettingsSchema:BOT_COMMAND_SCHEMA}=require('./src/portal/bot-commands');
const {registerPublicApi}=require('./src/portal/public-api');
const pg = require('pg');
const crypto = require('node:crypto');
const path = require('node:path');
const {schema:BAILEYS_SESSION_SCHEMA,createBaileysManager,registerBaileysAdmin}=require('./src/portal/baileys-session');
const {schema:BAILEYS_COMMAND_SCHEMA,createBaileysCommandHandler,registerBaileysAccount}=require('./src/portal/baileys-commands');
const {Transform}=require('node:stream');
const {pipeline}=require('node:stream/promises');
const {promisify}=require('node:util');
const scrypt=promisify(crypto.scrypt);
const {databaseUrl}=require('./src/data/database-url');
const {withTransaction}=require('./src/data/transaction');
const {activeAccountSql,canDelegate,delegable,allowed,requirePermission,validPermissions,sessionAccess,isOwner:isHostOwner,ownerId:hostOwnerId}=require('./src/portal/permissions');
const {createDonationSheet,SPREADSHEET_ID}=require('./src/data/donation-sheet');
const {createResourceDrive,resourceUploadMetadata}=require('./src/data/drive-resources');
const {createPreviewResourceDrive}=require('./src/data/preview-resources');
const {UPLOAD_TIMEOUT,uploadPolicy,checkUploadSize,withResourceUpload,reapAbandonedUploads}=require('./src/data/resource-upload');
const {schema:RESOURCE_RECENCY_SCHEMA,createRecentResourceCounter}=require('./src/data/resource-recency');
const {registerWebsiteManagement}=require('./src/portal/website-management');
const {registerNewsletterExclusions}=require('./src/portal/resend-newsletter');
const {schema:CAMPAIGN_SCHEMA,registerCampaigns,registerCampaignUnsubscribe,startCampaignDelivery}=require('./src/portal/email-campaigns');
const {registerSubscribers}=require('./src/portal/subscriber-management');
const {registerReportExports}=require('./src/portal/report-exports');
const {registerWebsiteAnalytics}=require('./src/portal/website-analytics');
const {schema:NEWSLETTER_SIGNUP_SCHEMA,newsletterSignupEnabled,checkNewsletterQueue,registerNewsletterSignup,startNewsletterVerification}=require('./src/portal/newsletter-signup');
const {registerPublicEvents,startPublicEventDelivery}=require('./src/portal/public-event-registration');
const {schema:AUTOMATION_SCHEMA,registerAutomations,startAutomations}=require('./src/portal/website-automations');
const {schema:FEATURES_SCHEMA,registerPortalFeatures,scopeFrom}=require('./src/portal/portal-features');
const {schema:MEMBER_HUB_SCHEMA,registerMemberHub,queueEventReminders}=require('./src/portal/member-hub');
const {problem,transaction,canManage}=require('./src/portal/member-hub-common');
const {recordActivationReferral,membershipChanges,saveMembershipDetails}=require('./src/portal/member-profile');
const {APPLY,schema:MEMBERSHIP_INTAKE_SCHEMA,settings:membershipIntakeSettings,registerMembershipIntake,activationCode}=require('./src/portal/membership-intake');
const builtins=require('./src/portal/builtin-automations');
const {applicationEmail,checkMembershipDelivery,startMembershipDelivery}=require('./src/portal/membership-delivery');
const {startGoogleCalendarSync,config:calendarConfig,calendarClient,verifyCalendarAccess,calendarSyncStatus}=require('./src/portal/google-calendar-sync');
const {createIntegrationHealth,schema:INTEGRATION_HEALTH_SCHEMA,startIntegrationMonitor}=require('./src/portal/integration-health');
const {createPreviewCache}=require('./src/data/resource-preview-cache');
const {available:videoPosterAvailable,renderVideoPoster}=require('./src/video/video-poster');
const {available:pdfRendererAvailable,renderPdfThumbnail}=require('./src/data/pdf-thumbnail');
const {createServerMetrics}=require('./src/portal/server-metrics');

const {createMemoryReservation}=require('./src/portal/memory-reservation');
const {backupStatus}=require('./src/portal/backup-status');
const {advanceTaskCycles}=require('./src/portal/task-cycles');
const {completeTask,saveTaskProgress,queueDeadlineReminders}=require('./src/portal/task-notifications');
const {emailAvailable,emailAddress,tokenHash,publicPortalOrigin,sendEmail,sendPendingEmails,checkEmailQueue}=require('./src/notifications/email-delivery');
const {renderEmail,renderPortalPage}=require('./src/notifications/email-template');
const {peopleColumns:INACTIVITY_COLUMNS,recordPortalVisit,sendInactivityReminders,sendReminderEmail}=require('./src/notifications/inactivity-reminders');
const {vapidKey,available:pushAvailable,generateKeys:generatePushKeys,validEndpoint,validEncryptionKeys,sendPendingPushes,checkPushQueue}=require('./src/notifications/push-alerts');
const {isVideo,workerOrigin,ready:videoReady,signTicket,verifyTicket,
 previewAssetSource}=require('./src/video/video-tickets');
const {MAX_SOURCE_BYTES,createVideoPreparationQueue}=require('./src/video/video-preparation');
const {createVideoViewRegistry,validViewId}=require('./src/video/video-viewing');
const {serveVideo}=require('./video-worker/index.mjs');
const {createLocalVideoStore,sendLocalVideo}=require('./src/video/local-video-store');

const RANKS=Object.freeze(require('./content/roles.json').roles.map(role=>role.name));
const ROLE_POSITION=new Map(RANKS.map((role,index)=>[role,index]));
const validParticipationMode=value=>value===null||value==='in_person'||value==='remote';
const VIDEO_WORKER_ORIGIN=workerOrigin(process.env.VIDEO_WORKER_ORIGIN);
const workerSecret=process.env.VIDEO_WORKER_SHARED_SECRET||'';
const VIDEO_WORKER_AUTH_KEY=videoReady(VIDEO_WORKER_ORIGIN,workerSecret)?Buffer.from(workerSecret):null;
const apiPath=/^\/api(?:\/|$)/i;
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req,res,next)=>{
 res.setHeader('X-Robots-Tag','noindex');
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'none'; form-action 'self'; frame-src 'self'; media-src 'self'"+(VIDEO_WORKER_ORIGIN?' '+VIDEO_WORKER_ORIGIN:'')+"; frame-ancestors 'none'");
 if(process.env.NODE_ENV==='production')res.setHeader('Strict-Transport-Security','max-age=31536000; includeSubDomains');
 if(apiPath.test(req.path))res.setHeader('Cache-Control','no-store');
 next();
});
const portalPagePath=/^\/(?:(?:assignments|deadlines|announcements|events|opportunities|resources|saved-files|recruitment|polls-feedback|membership|getting-started|account|settings|donations|notifications|applications|website-management|member-roster|member-rules|offers|socials|diagnostics|more|pos|fundraisers|financials)\/?)?$/;
app.use('/api',(req,res,next)=>(req.baseUrl+req.path).toLowerCase()===APPLY?next():restrictOrigin(req,res,next),(req,res,next)=>{
 const hasBody=Number(req.headers['content-length'])>0||req.headers['transfer-encoding'];
 const websiteUpload=req.method==='POST'&&/^\/website\/upload$/i.test(req.path)&&req.is(['image/png','image/jpeg','image/webp','image/avif','video/mp4']);
 if(hasBody&&['POST','PUT','PATCH','DELETE'].includes(req.method)&&!req.is('application/json')&&!websiteUpload&&!(req.method==='POST'&&/^\/resources\/?$/i.test(req.path)&&req.is('application/octet-stream')))return res.status(415).json({error:'Send request bodies as application/json.'});
 next();
});
registerNewsletterExclusions(app,{getDatabase:async()=>{
 await initDb();
 return pool;
}});
const discordConfig=liveDeployment()?discordConfiguration():null,whatsappConfig=liveDeployment()?whatsappConfiguration():null;
registerDiscord(app,{getPool:()=>pool,session,requireMember,requireAdmin,initDb,config:discordConfig});
const whatsappService=registerWhatsApp(app,{getPool:()=>pool,session,requireMember,requireAdmin,initDb,config:whatsappConfig});
registerPublicApi(app,{getPool:()=>pool,initDb});
// Signature verification must receive the exact bytes, before JSON parsing.
app.post('/api/pos/square-webhook',express.raw({type:'application/json',limit:'256kb'}),
 (req,res)=>posServices?.square?posServices.square.webhook(req,res,initDb):res.sendStatus(404));
const eventWritePath=/^\/api\/hub\/events(?:\/[1-9][0-9]{0,17}(?:\/recap)?)?\/?$/i;
const eventJson=express.json({limit:'420kb'});
const applicationJson=express.json({limit:'32kb'});
const websiteJson=express.json({limit:'512kb'});
const campaignJson=express.json({limit:'96kb'});
const standardJson=express.json({limit:'12kb'});
app.use((req,res,next)=>req.path.toLowerCase()===APPLY&&req.method==='POST'?applicationJson(req,res,next):
 /^\/api\/website-management\/(?:campaigns|automations\/builtin)(?:\/|$)/i.test(req.path)&&req.method==='POST'?campaignJson(req,res,next):
 /^\/api\/website\/(?:page|draft|discard|publish|restore|templates|media-library|media-batch|crop|site-settings)$/i.test(req.path)&&req.method==='POST'?websiteJson(req,res,next):
 eventWritePath.test(req.path)&&['POST','PATCH'].includes(req.method)?
 eventJson(req,res,next):req.method==='PATCH'&&/^\/api\/hub\/(?:rules|offers)\/?$/i.test(req.path)?next():standardJson(req,res,next));
const publicRoot=path.join(__dirname,'public');
const servePublic=express.static(publicRoot,{index:false,redirect:false,dotfiles:'deny',maxAge:'1h',setHeaders:(res,file)=>{
 if(file.endsWith('.html'))res.setHeader('Cache-Control','no-cache');
 else if(/\.[a-f0-9]{12}\.(?:js|css|png|webp)$/.test(file))res.setHeader('Cache-Control','public, max-age=31536000, immutable');
}});
app.use((req,res,next)=>{
 const pathname=req.path;
 if(apiPath.test(pathname))return next();
 servePublic(req,res,next);
});
const PORT=Number(process.env.PORT)||3000;
const PREVIEW_SOCKET=process.env.TMC_PREVIEW_SOCKET||'';
const SESSION_KEY=process.env.SESSION_KEY||'';
const HOUR=60*60_000;
const PERSONAL_SESSION_DURATION=7*24*HOUR;
const donationSheet=createDonationSheet({credentialJson:process.env.GOOGLE_SHEETS_CREDENTIALS_JSON,signingKey:SESSION_KEY});
const driveCredentials=process.env.GOOGLE_DRIVE_CREDENTIALS_JSON||process.env.GOOGLE_SHEETS_CREDENTIALS_JSON;
const resourcePreviewCache=createPreviewCache();
const sharedDriveOptions={
 previewCache:resourcePreviewCache,
 videoPoster:videoPosterAvailable?renderVideoPoster:null,
 pdfThumbnail:pdfRendererAvailable?renderPdfThumbnail:null,
 credentialJson:driveCredentials
};
const emailConfigured=()=>emailAvailable()||isPreview();
const pushConfigured=()=>pushAvailable()||isPreview();
const previewEmailSimulated=()=>isPreview()&&!emailAvailable();
const previewPushSimulated=()=>isPreview()&&!pushAvailable();
let cachedPreviewPushKey=null;
const previewPushPublicKey=()=>(cachedPreviewPushKey??=generatePushKeys().publicKey);
const driveFor=(scope,folderId)=>isPreview()&&!driveCredentials?createPreviewResourceDrive({scope}):createResourceDrive({...sharedDriveOptions,folderId});
const resourceDrives=Object.freeze({
 member:driveFor('member',process.env.GOOGLE_DRIVE_FOLDER_ID||undefined),
 admin:driveFor('admin',process.env.GOOGLE_DRIVE_ADMIN_FOLDER_ID||'1hnKUVn4jG0bbIiTbDIwS0KpD2_d7RysV')
});
const DATABASE_URL=databaseUrl(process.env.DATABASE_URL||'');
const TEST_MODE=process.env.NODE_ENV==='test';
if(!TEST_MODE&&(!SESSION_KEY||!DATABASE_URL)){
 console.error('Missing a required secret or DATABASE_URL');process.exit(1);
}
const pool=DATABASE_URL?new pg.Pool({connectionString:DATABASE_URL,max:5,connectionTimeoutMillis:8000,idleTimeoutMillis:30000,statement_timeout:10000,query_timeout:12000,idle_in_transaction_session_timeout:15000}):null;
if(pool)pool.on('error',error=>console.error('Database connection error:',error.code||error.name));
const botAccess={getPool:()=>pool,session,requireMember,requireAdmin};
const BAILEYS_AUTH_KEY=process.env.BAILEYS_AUTH_KEY||SESSION_KEY;
const baileysLeaseClientFactory=DATABASE_URL?()=>new pg.Client({connectionString:DATABASE_URL,connectionTimeoutMillis:8000,statement_timeout:10000,query_timeout:12000,idle_in_transaction_session_timeout:15000}):null;
const baileysManager=createBaileysManager({getPool:()=>pool,initDb,signingKey:BAILEYS_AUTH_KEY,preview:!liveDeployment()||TEST_MODE,leaseClientFactory:baileysLeaseClientFactory});
baileysManager.setMessageHandler(createBaileysCommandHandler({getPool:()=>pool,signingKey:BAILEYS_AUTH_KEY,manager:baileysManager}));
registerBaileysAdmin(app,{...botAccess,manager:baileysManager});
registerBaileysAccount(app,{...botAccess,manager:baileysManager,signingKey:BAILEYS_AUTH_KEY});
registerBotIntegrations(app,{...botAccess,configured:{discord:!!discordConfig,whatsapp:!!whatsappConfig}});
const newResourcePreviews=new Map();
const resourceRecency=createRecentResourceCounter({pool,drives:resourceDrives});
const unknownPasswordHash='0'.repeat(32)+':'+'0'.repeat(128);
let passwordJobs=0;
async function hashPassword(password,salt){
 if(passwordJobs>=4){const error=Error('Password service busy. Try again shortly.');error.status=503;throw error;}
 passwordJobs++;
 try{return (await scrypt(password,salt,64)).toString('hex');}finally{passwordJobs--;}
}
async function encodePassword(password){const salt=crypto.randomBytes(16).toString('hex');return `${salt}:${await hashPassword(password,salt)}`;}
async function verifyPassword(password,encoded){
 if(typeof password!=='string'||password.length>400||!encoded||typeof encoded!=='string')return false;
 const [salt,expected]=encoded.split(':');
 if(!/^[a-f0-9]{32}$/.test(salt||'')||!/^[a-f0-9]{128}$/.test(expected||''))return false;
 return crypto.timingSafeEqual(Buffer.from(await hashPassword(password,salt),'hex'),Buffer.from(expected,'hex'));
}
function cookies(req){const out={};for(const part of(req.headers.cookie||'').split(';')){const i=part.indexOf('=');if(i>0)out[part.slice(0,i).trim()]=part.slice(i+1).trim();}return out;}
function sign(payload){const raw=Buffer.from(JSON.stringify(payload)).toString('base64url');const sig=crypto.createHmac('sha256',SESSION_KEY).update(raw).digest('base64url');return `${raw}.${sig}`;}
function unsign(token){try{
 if(typeof token!=='string'||token.length>2000)return null;
 const parts=token.split('.');if(parts.length!==2)return null;
 const [raw,sig]=parts;
 const want=crypto.createHmac('sha256',SESSION_KEY).update(raw).digest();
 const got=Buffer.from(sig,'base64url');if(got.length!==want.length||!crypto.timingSafeEqual(got,want))return null;
 const p=JSON.parse(Buffer.from(raw,'base64url').toString('utf8'));
 if(!['member','admin'].includes(p.level)||!Number.isSafeInteger(p.exp)||p.exp<=Date.now())return null;
 if(!/^[a-f0-9]{64}$/.test(p.sid||''))return null;
 if(!validPortalType(p.gateType))return null;
 if(!/^[0-9]+$/.test(String(p.personId))||!Number.isSafeInteger(p.version))return null;
 return p;
}catch{return null;}}
function sessionDevice(req){
 const agent=(req.get('User-Agent')||'').slice(0,512);
 const browser=/Edg(?:e|A|iOS)?\//i.test(agent)?'Edge':/OPR\/|OPiOS\//i.test(agent)?'Opera':/SamsungBrowser\//i.test(agent)?'Samsung Internet':/Firefox\/|FxiOS\//i.test(agent)?'Firefox':/Chrome\/|CriOS\//i.test(agent)?'Chrome':/Safari\//i.test(agent)?'Safari':'Unknown browser';
 const device=/Android/i.test(agent)?'Android':/iPhone|iPad|iPod/i.test(agent)?'iOS':/Windows/i.test(agent)?'Windows':/CrOS/i.test(agent)?'ChromeOS':/Macintosh|Mac OS X/i.test(agent)?'macOS':/Linux/i.test(agent)?'Linux':'Unknown device';
 return browser+' on '+device;
}
function sessionReference(id){return crypto.createHmac('sha256',SESSION_KEY).update('portal-session-reference:'+id).digest('hex');}
async function setSession(req,res,person){
 const payload={level:person.is_admin?'admin':'member',exp:Date.now()+PERSONAL_SESSION_DURATION,
  sid:crypto.randomBytes(32).toString('hex'),personId:person.id,version:person.credential_version,gateType:person.portal_type};
 await pool.query(`WITH previous AS (DELETE FROM portal_sessions WHERE id=$1)
 INSERT INTO portal_sessions(id,person_id,expires_at,device_label,last_active_at) VALUES($2,$3,$4,$5,NOW())`,
 [currentUser(req)?.sid||null,payload.sid,person.id,new Date(payload.exp),sessionDevice(req)]);
 writeSessionCookie(res,payload);
 await recordPortalVisit(pool,person.id).catch(error=>console.error('Portal activity update failed:',error.code||error.name));
}
function setSessionCookie(res,value,maxAge){
 const secure=process.env.NODE_ENV==='production'?'; Secure':'';
 res.setHeader('Set-Cookie',`tmc_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${secure}`);
}
function writeSessionCookie(res,payload){
 setSessionCookie(res,sign(payload),Math.max(0,Math.ceil((payload.exp-Date.now())/1000)));
}
function clearSession(res){
 setSessionCookie(res,'',0);
}
function currentUser(req){return unsign(cookies(req).tmc_session||'');}
const attempts=new Map();
let nextAttemptCleanup=0;
function typedSignInName(value){
 if(typeof value!=='string')return null;
 const name=value.trim();
 return name.length&&name.length<=100&&!/[\x00-\x1f\x7f]/.test(name)?name:null;
}
function limitAttempts(scope,keys,res){
 const now=Date.now(),activation=scope==='activation';
 const maxAttempts=activation?5:10,period=activation?60*60_000:15*60_000;
 let missing=0;
 for(const key of keys){if(attempts.get(key)?.until<=now)attempts.delete(key);if(!attempts.has(key))missing++;}
 if(now>=nextAttemptCleanup||attempts.size+missing>10000){
  for(const [key,value] of attempts)if(now>=value.until)attempts.delete(key);
  nextAttemptCleanup=now+60_000;
 }
 const blocked=keys.find(key=>attempts.get(key)?.count>=maxAttempts);
 if(blocked||attempts.size+missing>10000){
  res.setHeader('Retry-After',String(blocked?Math.max(1,Math.ceil((attempts.get(blocked).until-now)/1000)):60));
  res.status(429).json({error:'Too many attempts. Try again later.'});
  return false;
 }
 for(const key of keys){const value=attempts.get(key)||{count:0,until:now+period};value.count++;attempts.set(key,value);}
 return true;
}
function throttle(scope){return(req,res,next)=>{
 const keys=[`${scope}:ip:${req.ip||'unknown'}`];
 if((scope==='password-change'||scope==='deactivate')&&req.user?.personId)keys.push(`${scope}:person:${req.user.personId}`);
 if(limitAttempts(scope,keys,res)){
  req.loginAttempt=keys;
  if(scope==='member')req.memberIpBucket=attempts.get(keys[0]);
  next();
 }
};}
function recordMemberAttempt(req,id){
 const bucket=req.memberIpBucket;
 if(!bucket)return;
 const accounts=bucket.accounts??=new Map();
 accounts.set(id,(accounts.get(id)||0)+1);
 req.memberAttemptId=id;
}
function throttleTypedAccount(scope,req,res,id){
 if(!id)return true;
 const key=`${scope}:person:${id}`;
 if(scope==='member')recordMemberAttempt(req,id);
 if(!limitAttempts(scope,[key],res))return false;
 req.loginAttempt.push(key);
 return true;
}
function correctLogin(req){
 // Successful password authentication resets failures for that account only, not unrelated IP failures.
 for(const key of req.loginAttempt||[]){
  if(!key.startsWith('member:ip:')){attempts.delete(key);continue;}
  const bucket=req.memberIpBucket;
  if(!bucket||attempts.get(key)!==bucket)continue;
  bucket.count-=bucket.accounts?.get(req.memberAttemptId)||0;
  bucket.accounts?.delete(req.memberAttemptId);
  if(bucket.count<=0)attempts.delete(key);
 }
}
function restrictOrigin(req,res,next){
 if(['POST','PUT','PATCH','DELETE'].includes(req.method)){
  const origin=req.headers.origin;
  if(origin){
   try{
    const received=new URL(origin).origin;
    const host=String(req.headers.host||'').toLowerCase();
    const direct=`${req.protocol}://${host}`;
    // Allow the configured public HTTPS host behind the reverse proxy.
    const publicHost=new URL(publicPortalOrigin()).host.toLowerCase();
    const proxiedHttps=host===publicHost&&received===`https://${host}`;
    if(received!==direct&&!proxiedHttps)return res.status(403).json({error:'Invalid request origin.'});
   }catch{return res.status(403).json({error:'Invalid request origin.'});}
  }else if(req.headers['sec-fetch-site']==='cross-site')return res.status(403).json({error:'Invalid request origin.'});
 }next();
}
let databaseInitialization=null;
async function initDb(){
 if(!pool)throw Error('Missing database connection');
 if(!databaseInitialization)databaseInitialization=initializeDatabase().catch(error=>{databaseInitialization=null;throw error;});
 return databaseInitialization;
}
async function initializeDatabase(){await pool.query(`
 CREATE TABLE IF NOT EXISTS people (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  rank VARCHAR(100) NOT NULL,
  roles TEXT[] NOT NULL DEFAULT '{}',
  password_hash TEXT,
  credential_version INTEGER NOT NULL DEFAULT 1,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  extra_permissions TEXT[],
  portal_type VARCHAR(12) NOT NULL DEFAULT 'leadership' CHECK(portal_type IN ('leadership','other')),
  other_label VARCHAR(9),
  participation_mode VARCHAR(9) CHECK(participation_mode IN ('in_person','remote')),
  member_since DATE,
  ${INACTIVITY_COLUMNS},
  email_address VARCHAR(254),
  email_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  email_enabled_at TIMESTAMPTZ,
  email_announcements_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  email_announcements_enabled_at TIMESTAMPTZ,
  email_pending_tasks BOOLEAN NOT NULL DEFAULT TRUE,
  email_pending_announcements BOOLEAN NOT NULL DEFAULT FALSE,
  email_pending VARCHAR(254),
  email_verify_hash VARCHAR(64),
  email_verify_expires TIMESTAMPTZ,
  email_verification_sent_at TIMESTAMPTZ,
  email_prompt_dismissed_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  ui_preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
  activation_hash VARCHAR(64),
  activation_expires_at TIMESTAMPTZ,
  activated_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT people_other_label_check CHECK(
   (portal_type='leadership' AND other_label IS NULL) OR
   (portal_type='other' AND (other_label IS NULL OR other_label IN ('member','volunteer')))
  )
 );
 CREATE INDEX IF NOT EXISTS people_sign_in_name_idx ON people(portal_type,lower(name),id) WHERE is_active;
 -- Keep each leadership title exclusive to one person, including for direct SQL writes.
 -- A primary key on the individual role prevents concurrent assignments to two people.
 CREATE TABLE IF NOT EXISTS person_role_assignments (
  role VARCHAR(100) PRIMARY KEY,
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE
 );
 CREATE OR REPLACE FUNCTION sync_person_role_assignments()
 RETURNS trigger LANGUAGE plpgsql AS $sync_roles$
 BEGIN
  IF TG_OP='UPDATE' THEN
   DELETE FROM person_role_assignments WHERE person_id=NEW.id;
  END IF;
  INSERT INTO person_role_assignments(role,person_id)
  SELECT assigned.role,NEW.id FROM unnest(NEW.roles) AS assigned(role);
  RETURN NEW;
 END;
 $sync_roles$;
 CREATE OR REPLACE TRIGGER enforce_unique_person_roles
 AFTER INSERT OR UPDATE OF roles ON people
 FOR EACH ROW EXECUTE FUNCTION sync_person_role_assignments();
 CREATE TABLE IF NOT EXISTS tasks (
  id BIGSERIAL PRIMARY KEY,
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  title VARCHAR(180) NOT NULL,
  notes VARCHAR(1200) NOT NULL DEFAULT '',
  status VARCHAR(12) NOT NULL CHECK(status IN ('current','future','completed')),
  due_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  goal_count INTEGER CHECK(goal_count BETWEEN 1 AND 1000000),
  due_at TIMESTAMPTZ,
  progress_count INTEGER NOT NULL DEFAULT 0 CHECK(progress_count BETWEEN 0 AND 1000000),
  repeat_days INTEGER CHECK(repeat_days BETWEEN 1 AND 3650),
  cycle_started_at TIMESTAMPTZ,
  repeat_at TIMESTAMPTZ,
  progress_version INTEGER NOT NULL DEFAULT 1,
  completion_notified BOOLEAN NOT NULL DEFAULT FALSE,
  blocked_at TIMESTAMPTZ,
  blocked_reason VARCHAR(500),
  completed_from VARCHAR(12) CHECK(completed_from IN ('current','future')),
  progress_before_completion INTEGER CHECK(progress_before_completion>=0),
  deleted_at TIMESTAMPTZ,
  deleted_by_id BIGINT REFERENCES people(id) ON DELETE SET NULL,
  response_status VARCHAR(16) NOT NULL DEFAULT 'accepted' CHECK(response_status IN ('accepted','need_help','cant_do')),
  response_updated_at TIMESTAMPTZ,
  response_note VARCHAR(500)
 );
 CREATE INDEX IF NOT EXISTS tasks_person_status ON tasks(person_id,status);
 CREATE INDEX IF NOT EXISTS tasks_deleted_order ON tasks(deleted_at DESC,id DESC) WHERE deleted_at IS NOT NULL;
 CREATE INDEX IF NOT EXISTS tasks_repeat_due ON tasks(repeat_at) WHERE repeat_days IS NOT NULL AND status='current';
 CREATE TABLE IF NOT EXISTS task_cycle_history (
  id BIGSERIAL PRIMARY KEY,
  task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  title VARCHAR(180) NOT NULL,
  notes VARCHAR(1200) NOT NULL DEFAULT '',
  goal_count INTEGER NOT NULL,
  progress_count INTEGER NOT NULL,
  cycle_started_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ NOT NULL,
  UNIQUE(task_id,cycle_started_at)
 );
 CREATE TABLE IF NOT EXISTS task_notifications (
  id BIGSERIAL PRIMARY KEY,
  task_id BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  actor_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  actor_name VARCHAR(100) NOT NULL,
  task_title VARCHAR(180) NOT NULL,
  goal_count INTEGER,
  progress_count INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  kind VARCHAR(24) NOT NULL DEFAULT 'completed',
  reminder_key VARCHAR(120)
 );
 CREATE UNIQUE INDEX IF NOT EXISTS one_reminder_per_deadline ON task_notifications(task_id,kind,reminder_key) WHERE reminder_key IS NOT NULL;
 CREATE TABLE IF NOT EXISTS activity_log (
  id BIGSERIAL PRIMARY KEY,
  actor_id BIGINT REFERENCES people(id) ON DELETE SET NULL,
  actor_name VARCHAR(100) NOT NULL,
  action VARCHAR(32) NOT NULL,
  subject VARCHAR(180) NOT NULL,
  detail VARCHAR(450) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE INDEX IF NOT EXISTS activity_log_chronological ON activity_log(created_at DESC,id DESC);
 CREATE TABLE IF NOT EXISTS manual_membership_deliveries (
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('activate','onboarding')),
  generation UUID NOT NULL,
  recipient VARCHAR(254) NOT NULL,
  activation_hash VARCHAR(64),
  activation_expires_at TIMESTAMPTZ,
  claimed_until TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  last_error TEXT,
  PRIMARY KEY(person_id,kind)
 );
 CREATE TABLE IF NOT EXISTS notification_recipients (
  notification_id BIGINT NOT NULL REFERENCES task_notifications(id) ON DELETE CASCADE,
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  read_at TIMESTAMPTZ,
  email_sent_at TIMESTAMPTZ,
  email_claimed_at TIMESTAMPTZ,
  email_next_retry_at TIMESTAMPTZ,
  email_attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(notification_id,person_id)
 );
 CREATE INDEX IF NOT EXISTS task_email_unsent ON notification_recipients(notification_id,person_id) WHERE email_sent_at IS NULL;
 CREATE INDEX IF NOT EXISTS notifications_by_person ON notification_recipients(person_id,notification_id DESC);
 CREATE INDEX IF NOT EXISTS unread_notifications_by_person ON notification_recipients(person_id) WHERE read_at IS NULL;
 CREATE TABLE IF NOT EXISTS web_push_subscriptions (
  id BIGSERIAL PRIMARY KEY,
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  endpoint VARCHAR(2048) NOT NULL UNIQUE,
  tasks_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  announcements_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  task_cursor BIGINT NOT NULL DEFAULT 0,
  announcement_cursor BIGINT NOT NULL DEFAULT 0,
  hub_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  hub_cursor BIGINT NOT NULL DEFAULT 0,
  push_p256dh VARCHAR(87) NOT NULL,
  push_auth VARCHAR(22) NOT NULL,
  claimed_at TIMESTAMPTZ,
  retry_after TIMESTAMPTZ,
  failure_count INTEGER NOT NULL DEFAULT 0,
  last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE INDEX IF NOT EXISTS push_by_person ON web_push_subscriptions(person_id);
 CREATE INDEX IF NOT EXISTS tasks_archive_order ON tasks(COALESCE(completed_at,created_at) DESC,id DESC) WHERE status='completed';
 ${POS_SCHEMA}
 ${finance.schema}
 ${DISCORD_SCHEMA}
 ${WHATSAPP_SCHEMA}
 ${BOT_COMMAND_SCHEMA}
 ${FEATURES_SCHEMA}
 ${RESOURCE_RECENCY_SCHEMA}
 ${MEMBER_HUB_SCHEMA}
 ${INTEGRATION_HEALTH_SCHEMA}
 ${MEMBERSHIP_INTAKE_SCHEMA}
 ${CAMPAIGN_SCHEMA}
 ${NEWSLETTER_SIGNUP_SCHEMA}
 ${AUTOMATION_SCHEMA}
 ${responsibilities.schema}
 CREATE TABLE IF NOT EXISTS portal_host_settings (
  owner_person_id BIGINT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  memory_reservation_enabled BOOLEAN NOT NULL DEFAULT FALSE
 );
 CREATE TABLE IF NOT EXISTS portal_sessions (
  id VARCHAR(64) PRIMARY KEY,
  person_id BIGINT REFERENCES people(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  device_label VARCHAR(80),
  last_active_at TIMESTAMPTZ
 );
 ALTER TABLE portal_sessions ADD COLUMN IF NOT EXISTS device_label VARCHAR(80);
 ALTER TABLE portal_sessions ADD COLUMN IF NOT EXISTS last_active_at TIMESTAMPTZ;
 CREATE INDEX IF NOT EXISTS portal_sessions_expiry ON portal_sessions(expires_at);
 ${BOT_INTEGRATION_SCHEMA}
 ${BAILEYS_SESSION_SCHEMA}
 ${BAILEYS_COMMAND_SCHEMA}
 `);
}
async function ensureDatabase(req,res,next){try{if(pool)await initDb();else if(!TEST_MODE)throw Error('Missing pool');next();}catch(err){console.error('Database unavailable:',err.code||err.name);res.status(503).json({error:'Database temporarily unavailable.'});}}
async function session(req,res,next){
 const u=currentUser(req);
 if(!u){req.user=null;return next();}
 try{
  await initDb();
  const {rows}=await pool.query(`SELECT s.id,p.id::text AS person_id,p.name,p.credential_version,p.is_admin,p.portal_type,p.email_pending,p.email_prompt_dismissed_at,p.email_inactivity_enabled,p.is_active,p.other_label,p.roles,p.extra_permissions
   FROM portal_sessions s LEFT JOIN people p ON p.id=s.person_id
   WHERE s.id=$1 AND s.expires_at>NOW()`,[u.sid]);
  const row=rows[0];
  if(row&&sameId(row.person_id,u.personId)&&row.credential_version===u.version&&row.portal_type===u.gateType&&row.is_active!==false){
   const newExpiry=Date.now()+PERSONAL_SESSION_DURATION;
   // Renew at most hourly during normal use. Keep the same database row so sign-out still revokes every copy.
   if(u.exp<=newExpiry-HOUR){
    const {rows:[renewed]}=await pool.query(`UPDATE portal_sessions SET expires_at=GREATEST(expires_at,$2),
     device_label=COALESCE(device_label,$3),last_active_at=NOW()
     WHERE id=$1 AND expires_at>NOW() RETURNING expires_at`,[u.sid,new Date(newExpiry),sessionDevice(req)]);
    if(!renewed){clearSession(res);req.user=null;return next();}
    u.exp=renewed.expires_at.getTime();
    writeSessionCookie(res,u);
   }
   req.user={...u,level:row.is_admin?'admin':'member',personName:row.name,otherLabel:row.other_label,roles:row.roles,extra_permissions:row.extra_permissions,inactivityEnabled:row.email_inactivity_enabled,emailPrompt:!row.email_pending&&!row.email_prompt_dismissed_at};
   return next();
  }
  clearSession(res);req.user=null;next();
 }catch(e){console.error('Session validation failed:',e.code||e.name);res.status(503).json({error:'Unable to validate login.'});}
}
function requireMember(req,res,next){
 if(!req.user)return res.status(401).json({error:'Please sign in to continue.'});
 const expected=req.get('X-TMC-Expected-Account');
 if(expected!==undefined&&expected!==req.user.personId)
  return res.status(409).json({code:'account_changed',error:'The signed-in account changed. Review your choices and try again.'});
 next();
}
function requireAdmin(req,res,next){if(req.user?.level!=='admin')return res.status(403).json({error:'Administrator access required.'});next();}
function cleanString(v,n){return typeof v==='string'?v.trim().slice(0,n):'';}
function validRoles(roles,allowEmpty=false){return Array.isArray(roles)&&(allowEmpty||roles.length>=1)&&roles.length<=RANKS.length&&roles.every(r=>typeof r==='string'&&ROLE_POSITION.has(r))&&new Set(roles).size===roles.length;}
function validPortalType(type){return type==='leadership'||type==='other';}
function validOtherLabel(label){return label==null||label==='member'||label==='volunteer';}
function labelRank(roles,type){return roles[0]||(type==='leadership'?'Leadership':'Other');}
function visibleGroup(user){return user.level==='admin'||allowed(user,'assignments')?null:user.gateType;}
function personalProfileId(user){return user.gateType==='other'&&user.level!=='admin'&&!allowed(user,'assignments')?user.personId:null;}
function sortedRoles(roles){return [...roles].sort((a,b)=>ROLE_POSITION.get(a)-ROLE_POSITION.get(b));}
function validNewPassword(password){return typeof password==='string'&&password.length>=8&&password.length<=128;}
async function hasOtherAdmin(client,id){
 const result=await client.query(`SELECT 1 FROM people WHERE is_admin=TRUE AND ${activeAccountSql()} AND id<>$1 LIMIT 1`,[id]);
 return result.rowCount>0;
}
function safeId(v){if(typeof v!=='string'&&!(typeof v==='number'&&Number.isSafeInteger(v)))return null;const s=String(v);if(!/^[0-9]{1,18}$/.test(s))return null;const id=s.replace(/^0+/,'');return id||null;}
function sameId(a,b){return a!=null&&b!=null&&String(a)===String(b);}

function parseTimestampCursor(encoded){
 if(encoded===undefined)return {beforeDate:null,beforeId:null};
 if(typeof encoded!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(encoded))throw Error('Invalid cursor');
 const cursor=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
 if(!safeId(cursor.id)||typeof cursor.at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(cursor.at)||new Date(cursor.at).toISOString()!==cursor.at.replace(/(\.\d{3})\d{3}Z$/,'$1Z'))throw Error('Invalid cursor');
 return {beforeDate:cursor.at,beforeId:cursor.id};
}
function makeTimestampCursor(last){
 return Buffer.from(JSON.stringify({id:last.id,at:last.cursor_at})).toString('base64url');
}


async function findRoleConflict(client,roles,ignoreId=null){
 if(!roles.length)return null;
 const {rows}=await client.query(`SELECT a.role,p.name FROM person_role_assignments a
  JOIN people p ON p.id=a.person_id
  WHERE a.role=ANY($1::text[]) AND ($2::bigint IS NULL OR a.person_id<>$2::bigint)
  ORDER BY array_position($1::text[],a.role) LIMIT 1`,[roles,ignoreId]);
 if(!rows.length)return null;
 return {status:409,body:{error:`${rows[0].role} is already assigned to ${rows[0].name}. Remove it from that person before assigning it to someone else.`}};
}
async function recordActivity(client,user,action,subject,detail=''){
 await client.query(`INSERT INTO activity_log(actor_id,actor_name,action,subject,detail)
  SELECT id,name,$2,$3,$4 FROM people WHERE id=$1`,
  [user.personId,action,String(subject).slice(0,180),String(detail).slice(0,450)]);
}
async function sendAssignmentNotice(client,user,taskId,recipientId,title,kind){
 await client.query(`WITH event AS (
  INSERT INTO task_notifications(task_id,actor_id,actor_name,task_title,kind)
  SELECT $1,p.id,p.name,$3,$4 FROM people p WHERE p.id=$2 RETURNING id
 ) INSERT INTO notification_recipients(notification_id,person_id)
 SELECT id,$5::bigint FROM event`,[taskId,user.personId,title,kind,recipientId]);
}
const permissionWrite=permission=>(user,work)=>{
 return withTransaction(pool,async client=>{
  await client.query('SELECT pg_advisory_xact_lock(214,1)');
  const {rows:[actor]}=await client.query('SELECT is_admin,is_active,(password_hash IS NOT NULL) AS has_password,credential_version,extra_permissions FROM people WHERE id=$1 FOR SHARE',[user.personId]);
  const current={...actor,personId:user.personId};
  if(!actor?.is_active||!actor.has_password||actor.credential_version!==user.version||
     !(permission==='owner'?isHostOwner(current):allowed(current,permission)))
   return {status:403,body:{error:'Permission denied.'}};
  return work(client,current);
 });
};
const releaseInfo=(()=>{
 const commit=releaseCommit();
 const version=/^[a-f0-9]{40}$/i.test(commit)?commit.slice(0,12):null;
 let builtAt=null;
 try{
  const build=JSON.parse(require('node:fs').readFileSync(path.join(__dirname,'.portal-release.json'),'utf8'));
  if(version&&build.commit===commit&&typeof build.builtAt==='string'&&Number.isFinite(Date.parse(build.builtAt)))builtAt=build.builtAt;
 }catch{}
 return {version,builtAt};
})();
app.get('/health',(req,res)=>res.json({ok:true}));
const socialLinks=require('./src/portal/social-links');
app.get('/api/hub/socials',session,requireMember,(req,res)=>res.json({items:socialLinks}));
const serverMetrics=createServerMetrics(pool);
const memoryReservation=createMemoryReservation();
let reservationSync=Promise.resolve();
function syncMemoryReservation(){
 reservationSync=reservationSync.catch(()=>{}).then(async()=>{
  if(!hostOwnerId){memoryReservation.setEnabled(false);return;}
  try{
   const {rows}=await pool.query(`SELECT s.memory_reservation_enabled FROM portal_host_settings s
    JOIN people p ON p.id=s.owner_person_id
    WHERE p.id=$1 AND p.is_admin AND ${activeAccountSql('p')}`,[hostOwnerId]);
   memoryReservation.setEnabled(rows[0]?.memory_reservation_enabled===true);
  }catch(error){
   memoryReservation.setEnabled(false);
   console.error('Memory reservation setting unavailable:',error.code||error.name);
  }
 });
 return reservationSync;
}

const financialReviewStartedAt=Date.now();
let lastResponsibilityScan=Date.now(),financialReviewState='pending';
const integrationHealth=createIntegrationHealth(()=>{
 const env=process.env;
 const calendarConfigured=Boolean(env.GOOGLE_CALENDAR_ID||env.GOOGLE_CALENDAR_CREDENTIALS);
 const intake=membershipIntakeSettings();
 const live=liveDeployment(env);
 const previewResources=isPreview()&&!driveCredentials;
 const checked=async(probe,result)=>{await probe();return result;};
 return [
  ...Object.entries(resourceDrives).map(([scope,drive])=>[scope==='member'?'Member resources':'Administrator resources',Boolean(previewResources||driveCredentials),
   ()=>previewResources?'Simulated':checked(drive.checkAccess,'Access verified')]),
  ['Square POS',Boolean(posServices.square),()=>checked(posServices.square.checkAccess,'Access verified')],
  ['Transfer email monitor',Boolean(posServices.gmail),()=>checked(posServices.gmail.checkAccess,'Access verified')],
  ['Fulton Bank (Plaid)',Boolean(posServices.plaid),()=>checked(posServices.plaid.checkAccess,'Access verified')],
  ['Administrative automation',liveDeployment(),async()=>{
   if(financialReviewState==='failed'||Date.now()-lastResponsibilityScan>15*60_000)return 'Unavailable';
   const pending=financialReviewState==='pending';
   if(pending&&Date.now()-financialReviewStartedAt>45*60_000)return 'Unavailable';
   const {rowCount}=await pool.query(`SELECT 1 FROM website_automation_job WHERE state='pending' AND run_at<NOW()-INTERVAL '15 minutes'
    OR state IN ('failed','attention')
    AND finished_at>NOW()-INTERVAL '7 days' UNION ALL
    SELECT 1 FROM pos_financial_review WHERE NOT $3 AND (unavailable OR checked_at<NOW()-INTERVAL '45 minutes')
     AND (source='Register' OR source='Donation log' AND $1 OR source='Current ledger' AND $2)
    UNION ALL SELECT 1 FROM pos_donation_sync WHERE ack_review LIMIT 1`,[Boolean(env.GOOGLE_SHEETS_CREDENTIALS_JSON),Boolean(env.TMC_FINANCIAL_LEDGER_ID),pending]);
   return rowCount?'Unavailable':pending?'Configured':'No queue issues';
  },true],
  ['Donation log',Boolean(env.GOOGLE_SHEETS_CREDENTIALS_JSON),()=>checked(donationSheet.checkAccess,'Access verified')],
  ['Google Calendar',calendarConfigured,async()=>{
   await verifyCalendarAccess(calendarClient(calendarConfig()));
   const sync=await calendarSyncStatus(pool);
   if(!sync.configured)throw Error('Calendar synchronization configuration unavailable.');
   if(sync.failed>0||sync.overdue>0)return {status:'Unavailable',detail:{failed:sync.failed,overdue:sync.overdue}};
   return 'Access verified';
  }],
  ['Membership applications',Boolean(live&&env.TMC_PORTAL_APPLICATIONS_ENABLED==='true'),async()=>{
   if(!intake.enabled)throw Error('Membership application configuration is incomplete.');
   return checked(()=>checkMembershipDelivery(pool),'No queue issues');
  }],
  ['Video worker',Boolean(env.VIDEO_WORKER_ORIGIN||workerSecret),async()=>{
   if(!VIDEO_WORKER_AUTH_KEY)throw Error('Video worker configuration is incomplete.');
   const response=await fetch(VIDEO_WORKER_ORIGIN+'/health',{redirect:'error',signal:AbortSignal.timeout(4500)});
   if(response.status!==200){await response.body?.cancel();throw Error('Video worker did not respond as expected');}
   if((await response.json())?.ok!==true)throw Error('Video worker did not respond as expected');
   return 'Reachable';
  }],
  ['Newsletter confirmation queue',Boolean(live&&env.TMC_NEWSLETTER_SIGNUP_ENABLED==='true'),async()=>{
   if(!newsletterSignupEnabled(env))throw Error('Newsletter configuration is incomplete.');
   return checked(()=>checkNewsletterQueue(pool),'No queue issues');
  }],
  ['WhatsApp linked device',Boolean(live&&!TEST_MODE),async()=>{
   const status=await baileysManager.getStatus();
   if(!status.available||(!status.enabled&&status.status==='disabled'))return 'Configured';
   if(status.status==='needs_pairing')return 'Unavailable';
   return status.connected?'Reachable':'Configured';
  }],
  // These providers may not grant read-only health-check scopes. Inspect
  // persistent delivery failures without sending test messages or declaring
  // a configured credential operational merely because no jobs are pending.
  ['Email alerts',Boolean(env.RESEND_API_KEY||env.EMAIL_FROM||previewEmailSimulated()),async()=>{
   if(previewEmailSimulated())return 'Simulated';
   if(!emailAvailable())throw Error('Email configuration is incomplete.');
   return checkEmailQueue(pool);
  }],
  ['Push alerts',Boolean(env.VAPID_PUBLIC_KEY||env.VAPID_PRIVATE_KEY||previewPushSimulated()),async()=>{
   if(previewPushSimulated())return 'Simulated';
   if(!pushAvailable())throw Error('Push configuration is invalid.');
   await checkPushQueue(pool);
   return 'No queue issues';
  }]
 ];
});
app.get('/api/hub/diagnostics',session,requireMember,async(req,res)=>{
 const body={...releaseInfo};
 if(req.user.level==='admin'){
  const [integrations,metrics,backup]=await Promise.all([integrationHealth.snapshot(),serverMetrics.snapshot(),backupStatus()]);
  body.integrationHealth=integrations.data;
  body.integrationCheckedAt=integrations.checkedAt;
  body.integrationDetails=integrations.details;
  body.serverMetrics=metrics;
  body.databaseBackup=backup;
  if(isHostOwner(req.user))body.memoryReservation=memoryReservation.snapshot();
 }
 res.json(body);
});
app.patch('/api/hub/diagnostics/memory-reservation',session,requireMember,requireAdmin,async(req,res)=>{
 if(!isHostOwner(req.user))return res.status(403).json({error:'Portal owner access required.'});
 const enabled=req.body?.enabled;
 if(typeof enabled!=='boolean')return res.status(400).json({error:'Choose on or off.'});
 if(enabled&&!memoryReservation.snapshot().supported)return res.status(503).json({error:'RAM reservation is not supported on this host.'});
 const result=await permissionWrite('owner')(req.user,async client=>{
  await client.query(`INSERT INTO portal_host_settings(owner_person_id,memory_reservation_enabled) VALUES($1,$2)
   ON CONFLICT(owner_person_id) DO UPDATE SET memory_reservation_enabled=EXCLUDED.memory_reservation_enabled`,[hostOwnerId,enabled]);
  await recordActivity(client,req.user,'Server settings','Artificial RAM reservation',enabled?'Enabled':'Disabled');
  return {status:200,body:{ok:true}};
 });
 if(result.status===200)await syncMemoryReservation();
 res.status(result.status).json(result.status===200?{...result.body,memoryReservation:memoryReservation.snapshot()}:result.body);
});
app.get('/api/session',session,async(req,res)=>{
 let portalVisitRecorded;
 if(req.user&&req.get('X-TMC-Portal-Visit')==='1'){
  portalVisitRecorded=true;
  try{await recordPortalVisit(pool,req.user.personId);}catch(error){portalVisitRecorded=false;console.error('Portal activity update failed:',error.code||error.name);}
 }
 res.json({...sessionAccess(req.user),...(isPreview()?{preview:true}:{}),canAccessRoster:Boolean(req.user&&canManage(req.user,'membership')),stage:req.user?.level||'locked',admin:req.user?.level==='admin',personId:req.user?.personId||null,personName:req.user?.personName||null,gateType:req.user?.gateType||null,...(req.user?.otherLabel?{otherLabel:req.user.otherLabel}:{}),emailPrompt:Boolean(req.user?.emailPrompt),inactivityEnabled:Boolean(req.user?.inactivityEnabled),portalVisitRecorded});
});
function signInIdentity(body){
 const name=typedSignInName(body?.name);
 const number=body?.account_number==null?null:safeId(body.account_number);
 if(!name||(body?.account_number!=null&&!number))return null;
 return {name,number};
}
async function findTypedAccount(area,{name,number}){
 const {rows}=await pool.query(`SELECT id::text FROM people WHERE portal_type=$1 AND is_active
  AND lower(name)=lower($2) AND ($3::bigint IS NULL OR id=$3) ORDER BY id LIMIT 2`,[area,name,number]);
 return rows.length===1?rows[0].id:null;
}
app.post('/api/member',throttle('member'),ensureDatabase,async(req,res)=>{
 const area=req.body?.entry_type;
 if(!validPortalType(area))return res.status(400).json({error:'Choose Leadership or Members & volunteers.'});
 const identity=signInIdentity(req.body),password=req.body?.password;
 if(!identity||typeof password!=='string')return res.status(400).json({error:'Enter your name and personal password.'});
 const {name}=identity,id=await findTypedAccount(area,identity);
 if(!throttleTypedAccount('member',req,res,id))return;
 const {rows}=id?await pool.query(`SELECT id::text,name,password_hash,credential_version,is_admin,portal_type,is_active FROM people WHERE id=$1
  AND lower(name)=lower($2)`,[id,name]):{rows:[]};
 const p=rows[0];
 const eligible=p&&p.portal_type===area&&p.is_active!==false;
 const match=await verifyPassword(password,eligible&&p.password_hash||unknownPasswordHash);
 if(!eligible||!p.password_hash||!match)return res.status(401).json({error:'Could not sign in. Check your name and password. If another account has the same name, enter your account number. If this is your first time, use Activate your account.'});
 await setSession(req,res,p);
 correctLogin(req);res.json({ok:true,admin:p.is_admin,personId:p.id,personName:p.name,gateType:p.portal_type});
});
const DEFAULT_UI_PREFERENCES=Object.freeze({appearance:'light',timeFormat:'12h',dateFormat:'short',timeZone:'auto'});
const VALID_UI_PREFERENCES=Object.freeze({
 appearance:['light','dark','system'],timeFormat:['12h','24h'],dateFormat:['short','mdy','dmy','iso'],landingPage:["home","tasks","events","opportunities","announcements","library","recruitment","engagement","profile","onboarding","account","settings","donations","notifications","applications","website","roster","rules","offers","socials","diagnostics"]
});
function validDisplayZone(value){
 if(value==='auto')return true;
 if(typeof value!=='string'||value.length>80||!/^[A-Za-z_][A-Za-z0-9_+./-]*$/.test(value))return false;
 try{new Intl.DateTimeFormat('en-US',{timeZone:value});return true;}catch{return false;}
}
function validUiPreference(key,value){return key==='timeZone'?validDisplayZone(value):VALID_UI_PREFERENCES[key]?.includes(value);}
function normalizedPreferences(value){
 const raw=value&&typeof value==='object'&&!Array.isArray(value)?value:{};
 const normalized=Object.fromEntries(Object.entries(DEFAULT_UI_PREFERENCES).map(([key,fallback])=>
  [key,validUiPreference(key,raw[key])?raw[key]:fallback]));
 if(raw.landingPage!=='home'&&validUiPreference('landingPage',raw.landingPage))normalized.landingPage=raw.landingPage;
 return normalized;
}
function validPreferencePatch(value){
 return value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(DEFAULT_UI_PREFERENCES).every(key=>Object.hasOwn(value,key))&&
  Object.keys(value).every(key=>(Object.hasOwn(DEFAULT_UI_PREFERENCES,key)||key==='landingPage')&&validUiPreference(key,value[key]));
}
app.get('/api/settings',session,requireMember,async(req,res)=>{
 const {rows}=await pool.query('SELECT ui_preferences FROM people WHERE id=$1',[req.user.personId]);
 if(!rows.length)return res.status(401).json({error:'Session expired.'});
 const {ui_preferences:preferences}=rows[0];
 const portalTour=preferences?.portalTour;
 res.json({preferences:normalizedPreferences(preferences),...(portalTourSteps.has(portalTour)?{portalTour}:{})});
});
app.patch('/api/settings',session,requireMember,async(req,res)=>{
 if(!validPreferencePatch(req.body))return res.status(400).json({error:'Choose valid display preferences and a landing page.'});
 const {rows}=await pool.query('UPDATE people SET ui_preferences=(CASE WHEN jsonb_typeof(ui_preferences)=\'object\' THEN ui_preferences ELSE \'{}\'::jsonb END)||$2::jsonb WHERE id=$1 AND is_active=TRUE AND credential_version=$3 RETURNING ui_preferences',
  [req.user.personId,JSON.stringify(req.body),req.user.version]);
 if(!rows.length)return res.status(401).json({error:'Session expired.'});
 res.json({preferences:normalizedPreferences(rows[0].ui_preferences)});
});
const portalTourSteps=new Set(['welcome','organization','home','tasks','events','opportunities','announcements','library','notifications','recruitment','profile','card','applications','onboarding','install','complete']);
app.patch('/api/settings/tour',session,requireMember,async(req,res)=>{
 const step=req.body?.step;
 if(!portalTourSteps.has(step))return res.status(400).json({error:'Invalid tour step.'});
 const {rows:[account]}=await pool.query(`UPDATE people SET ui_preferences=
  CASE WHEN ui_preferences->>'portalTour'='complete' OR ($2::text='welcome' AND ui_preferences->>'portalTour'<>'welcome') THEN ui_preferences
   ELSE (CASE WHEN jsonb_typeof(ui_preferences)='object' THEN ui_preferences ELSE '{}'::jsonb END)
    || jsonb_build_object('portalTour',$2::text) END
  WHERE id=$1 AND is_active AND credential_version=$3 RETURNING ui_preferences->>'portalTour' AS step`,
 [req.user.personId,step,req.user.version]);
 if(!account)return res.status(401).json({error:'Session expired.'});
 res.json(account);
});
app.get('/api/account/sessions',session,requireMember,async(req,res)=>{
 const {rows}=await pool.query(`SELECT id,device_label,last_active_at,expires_at FROM portal_sessions
  WHERE person_id=$1 AND expires_at>NOW() ORDER BY (id=$2) DESC,expires_at DESC,id`,[req.user.personId,req.user.sid]);
 if(!rows.some(row=>row.id===req.user.sid))return res.status(401).json({error:'Session expired.'});
 res.json({sessions:rows.map(row=>{
  const current=row.id===req.user.sid;
  return {reference:current?null:sessionReference(row.id),current,device:row.device_label||(current?sessionDevice(req):'Unknown device'),
   last_active_at:row.last_active_at||new Date(new Date(row.expires_at).getTime()-PERSONAL_SESSION_DURATION)};
 })});
});
app.delete('/api/account/sessions/others',session,requireMember,async(req,res)=>{
 const {rowCount}=await pool.query(`DELETE FROM portal_sessions WHERE person_id=$1 AND id<>$2 AND expires_at>NOW()
  AND EXISTS(SELECT 1 FROM portal_sessions current_session WHERE current_session.id=$2 AND current_session.person_id=$1 AND current_session.expires_at>NOW())`,[req.user.personId,req.user.sid]);
 res.json({revoked:rowCount});
});
app.delete('/api/account/sessions/:reference',session,requireMember,async(req,res)=>{
 if(!/^[a-f0-9]{64}$/.test(req.params.reference))return res.status(400).json({error:'Invalid session reference.'});
 const {rows}=await pool.query('SELECT id FROM portal_sessions WHERE person_id=$1 AND id<>$2 AND expires_at>NOW()',[req.user.personId,req.user.sid]);
 const target=rows.find(row=>sessionReference(row.id)===req.params.reference);
 if(!target)return res.status(404).json({error:'Session not found.'});
 const {rowCount}=await pool.query(`DELETE FROM portal_sessions WHERE person_id=$1 AND id=$2 AND id<>$3 AND expires_at>NOW()
  AND EXISTS(SELECT 1 FROM portal_sessions current_session WHERE current_session.id=$3 AND current_session.person_id=$1 AND current_session.expires_at>NOW())`,[req.user.personId,target.id,req.user.sid]);
 if(!rowCount)return res.status(404).json({error:'Session not found.'});
 res.json({revoked:rowCount});
});
app.post('/api/account/password',session,requireMember,throttle('password-change'),async(req,res)=>{
 const {currentPassword,newPassword}=req.body||{};
 if(!validNewPassword(currentPassword)||!validNewPassword(newPassword)||currentPassword===newPassword)
  return res.status(400).json({error:'Enter your current password and a different new password of 8 to 128 characters.'});
 const {rows:[account]}=await pool.query('SELECT password_hash,credential_version FROM people WHERE id=$1 AND is_active=TRUE',[req.user.personId]);
 if(!account||account.credential_version!==req.user.version)return res.status(401).json({error:'Session expired.'});
 if(!await verifyPassword(currentPassword,account.password_hash))return res.status(403).json({error:'Incorrect personal password.'});
 const hash=await encodePassword(newPassword);
 const updated=await withTransaction(pool,async client=>{
  await client.query('SELECT pg_advisory_xact_lock(214,1)');
  const result=await client.query(`UPDATE people SET password_hash=$2,credential_version=credential_version+1,
   activation_hash=NULL,activation_expires_at=NULL WHERE id=$1 AND is_active=TRUE AND credential_version=$3
   AND password_hash=$4 AND EXISTS(SELECT 1 FROM portal_sessions WHERE id=$5 AND person_id=$1 AND expires_at>NOW())
   RETURNING name`,[req.user.personId,hash,req.user.version,account.password_hash,req.user.sid]);
  if(!result.rowCount)return false;
  await client.query('DELETE FROM discord_oauth_states WHERE session_id IN (SELECT id FROM portal_sessions WHERE person_id=$1)',[req.user.personId]);
  await client.query('DELETE FROM portal_sessions WHERE person_id=$1',[req.user.personId]);
  await client.query('DELETE FROM web_push_subscriptions WHERE person_id=$1',[req.user.personId]);
  await client.query('UPDATE discord_links SET person_id=NULL,checked_at=NULL WHERE person_id=$1',[req.user.personId]);
  await recordActivity(client,req.user,'person_edited',result.rows[0].name,'Personal password changed');
  return true;
 });
 if(!updated)return res.status(401).json({error:'Session expired. Sign in again.'});
 correctLogin(req);clearSession(res);res.json({ok:true});
});
app.post('/api/account/deactivate',session,requireMember,throttle('deactivate'),async(req,res)=>{
 if(req.body?.confirm!=='DEACTIVATE'||!validNewPassword(req.body?.password))
  return res.status(400).json({error:'Enter your personal password and type DEACTIVATE to confirm.'});
 const response=await withTransaction(pool,async client=>{
  // Match administrator changes, preventing two admins from retiring together.
  await client.query('SELECT pg_advisory_xact_lock(214,1)');
  const {rows}=await client.query('SELECT name,is_admin,is_active,password_hash FROM people WHERE id=$1 FOR UPDATE',[req.user.personId]);
  const account=rows[0];
  if(!account?.is_active)return {status:401,error:'Account is no longer active.'};
  if(!await verifyPassword(req.body.password,account.password_hash))return {status:403,error:'Incorrect personal password.'};
  if(isHostOwner(req.user))return {status:409,error:'The Portal owner must remain active.'};
  if(account.is_admin){
   if(!await hasOtherAdmin(client,req.user.personId))return {status:409,error:'Another active administrator with a password is required before you can deactivate your account.'};
  }
  await client.query(`UPDATE people SET is_active=FALSE,email_enabled=FALSE,email_enabled_at=NULL,
    email_announcements_enabled=FALSE,email_announcements_enabled_at=NULL,email_inactivity_enabled=FALSE,email_pending_inactivity=FALSE,portal_last_visit_at=NULL,email_pending=NULL,email_verify_hash=NULL,email_verify_expires=NULL,
    activation_hash=NULL,activation_expires_at=NULL,credential_version=credential_version+1
    WHERE id=$1`,[req.user.personId]);
  await client.query('DELETE FROM portal_sessions WHERE person_id=$1',[req.user.personId]);
  await client.query('DELETE FROM web_push_subscriptions WHERE person_id=$1',[req.user.personId]);
  await client.query('UPDATE discord_links SET checked_at=NULL WHERE person_id=$1',[req.user.personId]);
  await recordActivity(client,req.user,'person_deactivated',account.name,'Self-deactivated; tasks and history retained');
 });
 if(response)return res.status(response.status).json({error:response.error});
 correctLogin(req);
 clearSession(res);
 res.json({ok:true});
});

app.post('/api/lock',async(req,res)=>{
 const user=currentUser(req);
 if(user){await initDb();await pool.query('DELETE FROM portal_sessions WHERE id=$1',[user.sid]);}
 clearSession(res);res.json({ok:true});
});
const ROSTER_DELIVERY_LABELS=Object.freeze({
 verify:'Email verification',
 activate:'Account activation',
 onboarding:'Getting started'
});
const timestampMs=value=>value instanceof Date?value.getTime():value?Date.parse(value):NaN;
function paginateTimestampRows(rows,limit,omitId=false){
 const page=rows.slice(0,limit);
 const nextCursor=rows.length>limit?makeTimestampCursor(page[limit-1]):null;
 const items=page.map(({id,cursor_at,...rest})=>omitId?rest:{id,...rest});
 return {items,nextCursor};
}
app.get('/api/hub/roster',session,requireMember,async(req,res)=>{
 if(!canManage(req.user,'membership'))return res.status(403).json({error:'Membership management access required.'});
 const admin=allowed(req.user,'members');
 const personId=req.query.person===undefined?null:safeId(req.query.person);
 if(req.query.person!==undefined&&(!admin||!personId))return res.status(400).json({error:'Invalid person.'});
 const {rows}=await pool.query(`SELECT people.id::text,name,roles,portal_type,other_label,is_admin,COALESCE(cardinality(extra_permissions)>0,FALSE) AS has_extra_permissions,to_char(member_since,'YYYY-MM-DD') AS member_since${admin?`,is_active,participation_mode,email_address,(inactivity_sent_at IS NOT NULL AND inactivity_reminder_for IS NOT DISTINCT FROM portal_last_visit_at) AS inactivity_sent_for_visit,(password_hash IS NOT NULL) AS has_password,
  (mo.sent_at IS NOT NULL) AS onboarding_sent,(mo.claimed_until>NOW()) AS onboarding_sending,(mo.failed_at IS NOT NULL AND (mo.sent_at IS NULL OR mo.failed_at>mo.sent_at)) AS onboarding_failed,mo.generation::text AS onboarding_generation,
  (ma.sent_at IS NOT NULL) AS activation_sent,(ma.claimed_until>NOW()) AS activation_sending,(ma.failed_at IS NOT NULL AND (ma.sent_at IS NULL OR ma.failed_at>ma.sent_at)) AS activation_failed,(ma.sent_at>NOW()-INTERVAL '5 minutes') AS activation_recent`:''}
  FROM people${admin?" LEFT JOIN manual_membership_deliveries mo ON mo.person_id=people.id AND mo.kind='onboarding' LEFT JOIN manual_membership_deliveries ma ON ma.person_id=people.id AND ma.kind='activate'":''} ${personId?'WHERE people.id=$1::bigint':admin?'':"WHERE is_active AND (portal_type='leadership' OR other_label='member')"} ORDER BY lower(name),people.id`,personId?[personId]:[]);
 if(!admin)return res.json({items:rows});
 const applicationFilter=personId?' AND a.person_id=$1::bigint':'';
 const {rows:applications}=await pool.query(`
  SELECT a.id::text AS application_id,a.person_id::text,a.email,a.details,a.submitted_at,a.status,
   d.kind,d.generation::text,d.sent_at,d.failed_at,d.claimed_until,d.attempts,d.admin_resend_at,
   h.sent_at AS last_sent_at
  FROM membership_applications a LEFT JOIN people p ON p.id=a.person_id
  JOIN membership_delivery d ON d.application_id=a.id
   AND ((a.status='unverified' AND d.kind='verify')
    OR (a.status='approved' AND a.person_id IS NOT NULL AND p.is_active AND p.email_address=a.email
     AND (d.kind='onboarding' OR (d.kind='activate' AND p.password_hash IS NULL))))
  LEFT JOIN LATERAL (SELECT sent_at FROM membership_delivery_history
   WHERE application_id=a.id AND kind=d.kind ORDER BY sent_at DESC,id DESC LIMIT 1) h ON TRUE
  WHERE (a.status='approved' OR (a.status='unverified' AND a.dismissed_at IS NULL))${applicationFilter}
  ORDER BY a.submitted_at DESC,a.id,d.kind`,personId?[personId]:[]);
 const emailOptions=new Map(),applicantOptions=new Map(),appGenerations=new Map();
 const now=Date.now();
 for(const item of applications){
  let reason='';
  if(timestampMs(item.claimed_until)>now)reason='Already sending';
  else if(!item.sent_at&&!item.failed_at&&item.attempts>0)reason='Automatic retry in progress';
  else if(now-timestampMs(item.last_sent_at)<300000||now-timestampMs(item.failed_at)<300000||now-timestampMs(item.admin_resend_at)<300000)
   reason='Try again in five minutes';
  const option={kind:item.kind,label:ROSTER_DELIVERY_LABELS[item.kind],sent:Boolean(item.last_sent_at||item.sent_at),deliveryFailed:Boolean(item.failed_at),disabled:Boolean(reason),reason};
  const key=item.person_id||'application:'+item.application_id;
  if(item.person_id&&item.kind==='onboarding')appGenerations.set(key,item.generation);
  const collection=item.person_id?emailOptions:applicantOptions;
  let current=collection.get(key);
  if(!current){
   current=item.person_id
    ?{applicationId:item.application_id,email:item.email,options:[]}
    :{applicationId:item.application_id,email:item.email,name:item.details.first+' '+item.details.last,status:item.status,submitted_at:item.submitted_at,options:[]};
   collection.set(key,current);
  }
  if(!current.options.some(existing=>existing.kind===option.kind))current.options.push(option);
 }
 const items=[],otherAccounts=[];
 for(const row of rows){
  const email=emailOptions.get(row.id);
  if(email){row.applicationId=email.applicationId;row.email=email.email;row.emailOptions=email.options;}
  if(row.email_address){
   row.email=row.email_address;
   const options=row.emailOptions??=[];
   for(const kind of ['activate','onboarding']){
    if(kind==='activate'&&(!row.is_active||row.has_password))continue;
    const existing=options.find(o=>o.kind===kind);
    if(existing&&kind==='activate')continue;
    const sending=kind==='activate'?row.activation_sending:row.onboarding_sending;
    const manualSent=kind==='activate'?row.activation_sent:row.onboarding_sent;
    const clearedByApp=kind==='onboarding'&&existing?.sent&&!existing.deliveryFailed&&appGenerations.get(row.id)===row.onboarding_generation;
    const manualFailed=(kind==='activate'?row.activation_failed:row.onboarding_failed)&&!clearedByApp;
    const reason=sending||existing?.reason==='Already sending'?'Already sending':existing?.reason==='Automatic retry in progress'?'Automatic retry in progress':kind==='activate'&&row.activation_recent?'Try again in five minutes':'';
    const option={kind,label:ROSTER_DELIVERY_LABELS[kind],manual:true,sent:Boolean(existing?.sent||manualSent),deliveryFailed:Boolean(manualFailed||(!manualSent&&existing?.deliveryFailed)),disabled:Boolean(reason),reason};
    if(existing)Object.assign(existing,option);else options.push(option);
   }
   options.push({kind:'reminder',label:'Inactivity reminder',sent:Boolean(row.inactivity_sent_for_visit),disabled:false,reason:''});
  }
  delete row.email_address;delete row.inactivity_sent_for_visit;delete row.onboarding_sent;delete row.onboarding_sending;delete row.onboarding_failed;delete row.onboarding_generation;delete row.activation_sent;delete row.activation_sending;delete row.activation_failed;delete row.activation_recent;
  if(row.is_active&&(row.portal_type==='leadership'||row.other_label==='member')){
   const {is_active,...member}=row;
   items.push(member);
  }else otherAccounts.push(row);
 }
 res.json({items,otherAccounts,applicants:[...applicantOptions.values()]});
});
const manualAttemptUnresolved=m=>Boolean(m&&(m.claimed_until||(m.failed_at&&(!m.sent_at||timestampMs(m.failed_at)>timestampMs(m.sent_at))&&m.last_error==='ambiguous'))&&timestampMs(m.claimed_until||m.failed_at)>Date.now()-23*3600_000);
app.post('/api/people/:id/membership-email',session,requireMember,requirePermission('members'),async(req,res,next)=>{try{
 const id=safeId(req.params.id),kind=req.body?.kind;
 if(!id||!['activate','onboarding'].includes(kind))return res.status(400).json({error:'Invalid email request.'});
 if(!emailConfigured())return res.status(503).json({error:'Email delivery is unavailable.'});
 const simulated=previewEmailSimulated();
 const origin=publicPortalOrigin();
 const result=await permissionWrite('members')(req.user,async db=>{
  const {rows:[item]}=await db.query(`SELECT id::text,name,email_address,portal_type,password_hash,is_active,${builtins.content('onboarding')} AS content FROM people WHERE id=$1 AND email_address IS NOT NULL FOR UPDATE`,[id]);
  if(!item||(kind==='activate'&&(!item.is_active||item.password_hash)))return null;
  const {rows:[delivery]}=await db.query(`SELECT d.application_id,d.generation,d.claimed_until,d.sent_at,d.failed_at,d.attempts FROM membership_applications a JOIN membership_delivery d ON d.application_id=a.id WHERE a.person_id=$1 AND a.status='approved' AND a.email=$2 AND d.kind=$3 LIMIT 1 ${kind==='onboarding'?'FOR UPDATE OF d':''}`,[id,item.email_address,kind]);
  if(delivery&&(kind==='activate'||timestampMs(delivery.claimed_until)>Date.now()||(!delivery.sent_at&&!delivery.failed_at&&delivery.attempts>0)))return {status:409,body:{error:kind==='activate'?'Use the application activation email action.':'This email is already being processed.'}};
  const {rows:[manual]}=await db.query('SELECT generation::text,recipient,activation_hash,activation_expires_at,claimed_until,sent_at,failed_at,last_error FROM manual_membership_deliveries WHERE person_id=$1 AND kind=$2 FOR UPDATE',[id,kind]);
  if(timestampMs(manual?.claimed_until)>Date.now())return {status:409,body:{error:'This email is already being processed.'}};
  if(kind==='activate'&&manual?.sent_at&&Date.now()-timestampMs(manual.sent_at)<5*60_000)return {status:429,body:{error:'Try again in five minutes.'}};
  const pendingApp=Boolean(kind==='onboarding'&&delivery&&!delivery.sent_at&&!delivery.failed_at);
  let generation,expires=null,code=null,digest=null;
  if(pendingApp){
   generation=delivery.generation;
   await db.query('UPDATE membership_delivery SET claimed_until=NOW()+INTERVAL \'90 seconds\' WHERE application_id=$1 AND kind=$2 AND generation=$3',[delivery.application_id,kind,generation]);
  }else{
   const reuse=Boolean(manual&&manual.recipient===item.email_address&&!(delivery?.sent_at&&manual.generation===delivery.generation)&&manualAttemptUnresolved(manual)&&(kind!=='activate'||(manual.activation_hash&&timestampMs(manual.activation_expires_at)>Date.now()+5*60_000)));
   generation=reuse?manual.generation:crypto.randomUUID();
   if(kind==='activate'){
    expires=reuse?new Date(manual.activation_expires_at):new Date(Date.now()+24*60*60_000);
    code=activationCode(SESSION_KEY,generation);
    digest=activationDigest(code);
   }
  }
  await db.query(`INSERT INTO manual_membership_deliveries(person_id,kind,generation,recipient,activation_hash,activation_expires_at,claimed_until)
   VALUES($1,$2,$3,$4,$5,$6,NOW()+INTERVAL '90 seconds')
   ON CONFLICT(person_id,kind) DO UPDATE SET generation=EXCLUDED.generation,recipient=EXCLUDED.recipient,
    activation_hash=EXCLUDED.activation_hash,activation_expires_at=EXCLUDED.activation_expires_at,claimed_until=EXCLUDED.claimed_until,failed_at=NULL,last_error=NULL`,
   [id,kind,generation,item.email_address,digest,expires]);
  return {claim:{name:item.name,email:item.email_address,content:item.content,portalType:item.portal_type,generation,code,expires,applicationId:pendingApp?delivery.application_id:null,idempotencyKey:(pendingApp?'tmc-membership-':'tmc-manual-membership-')+generation}};
 });
 if(!result)return res.status(409).json({error:'This email is not applicable to this account.'});
 if(!result.claim)return res.status(result.status).json(result.body);
 const {claim}=result;
 try{
  if(!simulated){
   await sendEmail({to:claim.email,...applicationEmail({kind,content:claim.content,person_id:id,portal_type:claim.portalType,manualCode:claim.code,activation_expires_at:claim.expires},SESSION_KEY,origin),idempotencyKey:claim.idempotencyKey});
  }
 }catch(error){
  const definite=error?.providerStatus>=400&&error.providerStatus<500;
  await withTransaction(pool,async db=>{
   if(claim.applicationId){
    await db.query(definite?"UPDATE membership_delivery SET claimed_until=NULL,generation=gen_random_uuid() WHERE application_id=$1 AND kind='onboarding' AND generation=$2":"UPDATE membership_delivery SET claimed_until=NULL,run_at=LEAST(run_at,NOW()+INTERVAL '2 minutes') WHERE application_id=$1 AND kind='onboarding' AND generation=$2",[claim.applicationId,claim.generation]);
   }
   await db.query(`UPDATE manual_membership_deliveries SET claimed_until=NULL,failed_at=NOW(),last_error=$4,
    activation_hash=CASE WHEN $5 THEN NULL ELSE activation_hash END,
    activation_expires_at=CASE WHEN $5 THEN NULL ELSE activation_expires_at END
    WHERE person_id=$1 AND kind=$2 AND generation=$3`,[id,kind,claim.generation,definite?'provider_'+error.providerStatus:'ambiguous',definite]);
  }).catch(()=>{});
  throw error;
 }
 await withTransaction(pool,async db=>{
  if(kind==='activate'){
   await db.query('UPDATE people SET activation_hash=$2,activation_expires_at=$3 WHERE id=$1 AND is_active=TRUE AND password_hash IS NULL',[id,activationDigest(claim.code),claim.expires]);
  }
  if(claim.applicationId){
   await db.query('INSERT INTO membership_delivery_history(application_id,kind,recipient,generation) VALUES($1,$2,$3,$4) ON CONFLICT(application_id,kind,generation) DO NOTHING',[claim.applicationId,kind,claim.email,claim.generation]);
   await db.query('UPDATE membership_delivery SET sent_at=NOW(),last_error=NULL,claimed_until=NULL WHERE application_id=$1 AND kind=$2 AND generation=$3',[claim.applicationId,kind,claim.generation]);
  }
  await db.query(`UPDATE manual_membership_deliveries SET claimed_until=NULL,sent_at=NOW(),failed_at=NULL,last_error=NULL,
   activation_hash=NULL,activation_expires_at=NULL WHERE person_id=$1 AND kind=$2 AND generation=$3`,[id,kind,claim.generation]);
  await recordActivity(db,req.user,'manual_membership_'+kind,claim.name,id);
 });
 res.json({ok:true,...(simulated?{simulated:true}:{})});
}catch(error){if(error.status===503)return res.status(503).json({error:'Unable to send email. Try again later.'});next(error);}});
app.post('/api/people/:id/reminder',session,requireMember,requirePermission('members'),async(req,res,next)=>{try{
 const id=safeId(req.params.id);if(!id)return res.status(400).json({error:'Invalid person.'});
 if(!emailConfigured())return res.status(503).json({error:'Email delivery is unavailable.'});
 const simulated=previewEmailSimulated();
 const result=await permissionWrite('members')(req.user,async db=>{
  const {rows:[item]}=await db.query(`UPDATE people SET inactivity_manual_attempted_at=NOW()
   WHERE id=$1 AND email_address IS NOT NULL
   RETURNING id::text,name,email_address,portal_last_visit_at::text AS visit,inactivity_manual_attempted_at::text AS attempt,${builtins.content('inactivity')} AS content`,[id]);
  return item?{status:200,body:{ok:true,...(simulated?{simulated:true}:{})},item}:{status:409,body:{error:'No email address available for this person.'}};
 });
 if(result.item){
  if(!simulated)await sendReminderEmail(result.item,'tmc-manual-inactivity-'+result.item.id+'-'+tokenHash(result.item.attempt));
  await pool.query('UPDATE people SET inactivity_reminder_for=portal_last_visit_at,inactivity_sent_at=NOW() WHERE id=$1 AND inactivity_manual_attempted_at=$2 AND portal_last_visit_at IS NOT DISTINCT FROM $3::timestamptz',[result.item.id,result.item.attempt,result.item.visit]);
  await recordActivity(pool,req.user,'manual_inactivity_reminder',result.item.name);
 }
 res.status(result.status).json(result.body);
}catch(error){if(error.status===503)return res.status(503).json({error:'Unable to send a reminder email. Try again later.'});next(error);}});
app.get('/api/overview',session,requireMember,async(req,res)=>{
 const activeOnly=req.query.active==='1',group=visibleGroup(req.user),self=personalProfileId(req.user);
 const manageAccounts=allowed(req.user,'members'),owner=isHostOwner(req.user);
 // History has a non-null people FK. Only group-scoped reads need to
 // look up the original assignee, who may differ from today's assignee.
 const history=group===null?'task_cycle_history h':'task_cycle_history h JOIN people hp ON hp.id=h.person_id AND hp.portal_type=$1';
 const personFields=manageAccounts
  ? `id::text,name,roles,is_admin,is_active,extra_permissions,portal_type,other_label,participation_mode,to_char(member_since,'YYYY-MM-DD') AS member_since,portal_visit_count,portal_activity_at,(password_hash IS NOT NULL) AS has_password`
  : 'id::text,name,roles,portal_type,other_label,participation_mode';
 await advanceTaskCycles(pool,null,group,self);
 const [p,t]=await Promise.all([
  pool.query('SELECT '+personFields+' FROM people WHERE ($1::text IS NULL OR portal_type=$1) AND ($2::bigint IS NULL OR id=$2::bigint) ORDER BY name',[manageAccounts?null:group,manageAccounts?null:self]),
  pool.query(`SELECT id::text,person_id::text,title,notes,status,to_char(due_date,'YYYY-MM-DD') AS due_date,completed_at,due_at,
   goal_count,progress_count,repeat_days,repeat_months,document_url,cycle_started_at,repeat_at,progress_version,blocked_at,
   EXISTS(SELECT 1 FROM portal_task_origins o WHERE o.task_id=tasks.id AND o.source LIKE 'compliance:%') AS obligation,blocked_reason,response_status,
   CASE WHEN response_status<>'accepted' THEN response_note END AS response_note,response_updated_at,
   EXISTS(SELECT 1 FROM ${history} WHERE h.task_id=tasks.id
    AND ($2::bigint IS NULL OR h.person_id=$2::bigint)) AS has_history
   FROM tasks WHERE deleted_at IS NULL AND ($1::text IS NULL OR person_id IN (SELECT id FROM people WHERE portal_type=$1))
   ${activeOnly?"AND status IN ('current','future')":''} AND ($2::bigint IS NULL OR person_id=$2::bigint) ORDER BY created_at DESC`,[group,self])
 ]);
 if(manageAccounts)for(const person of p.rows){
  person.has_extra_permissions=Boolean(person.extra_permissions?.length);
  person.owner=person.id===hostOwnerId;
  person.protected=!owner&&protectedAccount(person,req.user);
  if(!owner&&(!canDelegate(req.user)||person.protected))delete person.extra_permissions;
 }
 res.json({ranks:RANKS,people:p.rows,tasks:t.rows});
});
app.get('/api/archive',session,requireMember,async(req,res)=>{
 let cursor;
 try{cursor=parseTimestampCursor(req.query.before);}catch{return res.status(400).json({error:'Invalid archive cursor.'});}
 const result=await pool.query(`SELECT id::text,person_id::text,title,notes,status,to_char(due_date,'YYYY-MM-DD') AS due_date,
 COALESCE(completed_at,created_at) AS completed_at,due_at,goal_count,progress_count,repeat_days,repeat_months,document_url,
 EXISTS(SELECT 1 FROM portal_task_origins o WHERE (o.task_id=tasks.id AND o.source LIKE 'compliance:%')
  OR o.source='next:'||tasks.id) AS retained,
 to_char(COALESCE(completed_at,created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM tasks
 WHERE status='completed' AND deleted_at IS NULL AND ($3::text IS NULL OR person_id IN (SELECT id FROM people WHERE portal_type=$3)) AND ($4::bigint IS NULL OR person_id=$4::bigint) AND ($1::timestamptz IS NULL OR (COALESCE(completed_at,created_at),id)<($1::timestamptz,$2::bigint))
 ORDER BY COALESCE(completed_at,created_at) DESC,id DESC LIMIT 51`,[cursor.beforeDate,cursor.beforeId,visibleGroup(req.user),personalProfileId(req.user)]);
 const {items:tasks,nextCursor}=paginateTimestampRows(result.rows,50);
 res.json({tasks,nextCursor});
});
// A password reset, activation code or leadership role can confer access
// just as effectively as changing an administrator checkbox.
const protectedAccount=(person,user)=>person.id===hostOwnerId||person.is_admin||
 (canDelegate(user)?(person.extra_permissions?.some(key=>!delegable(user,key))||person.extra_permissions==null&&person.roles?.length>0&&['members','activities','engagement'].some(key=>!delegable(user,key))):person.extra_permissions?.length>0||person.roles?.length>0);
const permittedDelegation=(user,permissions)=>isHostOwner(user)||canDelegate(user)&&
 (permissions===undefined||Array.isArray(permissions)&&permissions.every(key=>delegable(user,key)));
const ownerRequired={status:403,body:{error:'You do not have permission to change this account or grant that access.'}};
async function guardAccount(db,user,id){
 if(isHostOwner(user))return;
 const {rows:[person]}=await db.query('SELECT id::text,is_admin,extra_permissions,roles FROM people WHERE id=$1 FOR UPDATE',[id]);
 if(person&&protectedAccount(person,user))throw problem(ownerRequired.body.error,403);
}
function parsePersonRequest(body,{isCreate=false}={}){
 const permissions=body?.extra_permissions;
 const requested=isCreate?(permissions??null):permissions;
 if((isCreate||requested!==undefined)&&!validPermissions(requested))return {error:'Invalid extra permissions.',status:400};
 const name=cleanString(body?.name,100),roles=body?.roles,password=body?.password,isAdmin=isCreate?body?.is_admin===true:body?.is_admin;
 const portalType=isCreate?(body?.portal_type||'leadership'):body?.portal_type,otherLabel=body?.other_label,participationMode=body?.participation_mode??null;
 if(!name||(portalType!==undefined&&!validPortalType(portalType))||!validRoles(roles,true)||(!isCreate&&typeof isAdmin!=='boolean'))
  return {error:isCreate?'Enter a name, login area and valid roles. A personal password is optional, but must be 8 to 128 characters if provided.':'Provide a name, valid roles, login area and admin access setting.',status:400};
 if(password!==undefined&&password!==''&&!validNewPassword(password))return {error:isCreate?'Enter a name, login area and valid roles. A personal password is optional, but must be 8 to 128 characters if provided.':'Personal passwords must be 8 to 128 characters long.',status:400};
 if(isCreate&&portalType==='other'&&roles.length)return {error:'Leadership roles belong in the Leadership area.',status:400};
 if(!validOtherLabel(otherLabel)||(isCreate&&portalType==='leadership'&&otherLabel!=null))return {error:'Choose Member or Volunteer for accounts in Members & volunteers.',status:400};
 if(!validParticipationMode(participationMode))return {error:'Choose In-person, Remote, or Not specified.',status:400};
 return {name,roles,password,isAdmin,portalType,otherLabel,participationMode,requested,ranks:sortedRoles(roles)};
}
function roleConflictResponse(err,res,next,fallback){
 if(err.code==='23505')return res.status(409).json({error:err.constraint==='person_role_assignments_pkey'?'That leadership role is already assigned to another person.':fallback});
 return next(err);
}
app.post('/api/people',session,requireMember,requirePermission('members'),async(req,res,next)=>{try{
 const p=parsePersonRequest(req.body,{isCreate:true});if(p.error)return res.status(p.status).json({error:p.error});
 let permissions=p.requested;
 if(!isHostOwner(req.user)&&(p.isAdmin||((permissions!==null||p.roles.length)&&!permittedDelegation(req.user,permissions??undefined))))return res.status(403).json(ownerRequired.body);
 const {name,ranks,isAdmin,portalType,otherLabel,participationMode}=p;
 const savedLabel=portalType==='other'?otherLabel??'member':null;
 const passwordHash=p.password?await encodePassword(p.password):null;
 const result=await permissionWrite('members')(req.user,async (client,current)=>{
  if(!isHostOwner(current)&&(isAdmin||((permissions!==null||ranks.length)&&!permittedDelegation(current,permissions??undefined))))return ownerRequired;
  if(!isHostOwner(current)&&ranks.length&&permissions===null)permissions=[];
  const conflict=await client.query('SELECT id FROM people WHERE lower(name)=lower($1) LIMIT 1',[name]);
  if(conflict.rowCount)return {status:409,body:{error:'A person with that name already exists. Review the existing account or approve a separate verified application.'}};
  const roleConflict=await findRoleConflict(client,ranks);
  if(roleConflict)return roleConflict;
  const {rows}=await client.query('INSERT INTO people(name,rank,roles,password_hash,is_admin,portal_type,other_label,participation_mode,extra_permissions,member_since) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,(NOW() AT TIME ZONE \'America/New_York\')::date) RETURNING id::text,name,roles,is_admin,portal_type,other_label,participation_mode,(password_hash IS NOT NULL) AS has_password',[name,labelRank(ranks,portalType),ranks,passwordHash,isAdmin,portalType,savedLabel,participationMode,permissions]);
  await recordActivity(client,req.user,'person_added',name,'Roles: '+(ranks.join(', ')||'none')+'; Permissions: '+(permissions?.join(', ')??'defaults')+'; '+portalType+(savedLabel?' ('+savedLabel+')':''));
  return {status:201,body:rows[0]};
 });
 res.status(result.status).json(result.body);
}catch(err){roleConflictResponse(err,res,next,'That person already exists.');}});
app.patch('/api/people/:id',session,requireMember,requirePermission('members'),async(req,res,next)=>{try{
 const id=safeId(req.params.id);
 if(!id)return res.status(400).json({error:'Provide a name, valid roles, login area and admin access setting.'});
 const p=parsePersonRequest(req.body);if(p.error)return res.status(p.status).json({error:p.error});
 const {name,ranks,isAdmin,otherLabel,participationMode,requested}=p;
 let portalType=p.portalType;
 if(!isHostOwner(req.user)&&(isAdmin||((requested!==undefined||p.roles.length)&&!permittedDelegation(req.user,requested))))return res.status(403).json(ownerRequired.body);
 const membership=req.body?.membership===undefined?null:membershipChanges(req.body.membership);
 const passwordHash=p.password?await encodePassword(p.password):null;
 const result=await permissionWrite('members')(req.user,async (client,current)=>{
  if(!isHostOwner(current)&&(isAdmin||((requested!==undefined||ranks.length)&&!permittedDelegation(current,requested))))return ownerRequired;
  const roleConflict=await findRoleConflict(client,ranks,id);
  if(roleConflict)return roleConflict;
  // The row lock doubles as the authorization snapshot. Avoid a separate
  // unlocked lookup when checking whether this edit demotes the last admin.
  const previousResult=await client.query('SELECT name,roles,is_admin,is_active,portal_type,other_label,participation_mode,extra_permissions,(password_hash IS NOT NULL) AS has_password FROM people WHERE id=$1 FOR UPDATE',[id]);
  if(!previousResult.rowCount)return {status:404,body:{error:'Person not found.'}};
  const previous=previousResult.rows[0];
  if(!isHostOwner(current)&&protectedAccount({...previous,id},current))return ownerRequired;
  if(id===hostOwnerId&&(!isAdmin||requested!==undefined))return {status:400,body:{error:'The owner must remain an active administrator with a password and full access.'}};
  let permissions=requested===undefined?previous.extra_permissions??null:requested;
  if(!isHostOwner(current)&&permissions===null&&(JSON.stringify(previous.roles)!==JSON.stringify(ranks)||(portalType!==undefined&&portalType!==previous.portal_type)))permissions=[];
  if(previous.name.toLowerCase()!==name.toLowerCase()){
   const conflict=await client.query('SELECT id FROM people WHERE lower(name)=lower($1) AND id<>$2 LIMIT 1',[name,id]);
   if(conflict.rowCount)return {status:409,body:{error:'Another person already uses that name. Verify the account before renaming it.'}};
  }
  if(!isAdmin&&previous.is_admin&&previous.is_active&&previous.has_password){
   if(!await hasOtherAdmin(client,id))return {status:400,body:{error:'At least one active administrator with a password must remain.'}};
  }
  portalType=portalType??previous.portal_type;
  if(portalType==='other'&&ranks.length)return {status:400,body:{error:'Leadership roles belong in the Leadership area.'}};
  if(portalType==='leadership'&&otherLabel!=null)return {status:400,body:{error:'Only accounts in Members & volunteers can have a Member or Volunteer label.'}};
  const savedLabel=portalType==='other'?otherLabel??previous.other_label??'member':null;
  const {rows}=await client.query(`UPDATE people SET name=$1,rank=$2,roles=$3,password_hash=CASE WHEN $4::text IS NULL THEN password_hash ELSE $4 END,credential_version=CASE WHEN $4::text IS NULL AND is_admin=$6 AND portal_type=$7 THEN credential_version ELSE credential_version+1 END,is_admin=$6,portal_type=$7,other_label=$8,participation_mode=$9,extra_permissions=$10 WHERE id=$5 RETURNING id::text,name,roles,is_admin,portal_type,other_label,participation_mode,(password_hash IS NOT NULL) AS has_password`,[name,labelRank(ranks,portalType),ranks,passwordHash,id,isAdmin,portalType,savedLabel,participationMode,permissions]);
  const changes=[];
  if(previous.name!==name)changes.push('Renamed from '+previous.name);
  if(JSON.stringify(previous.roles)!==JSON.stringify(ranks))changes.push('Roles: '+(previous.roles||[]).join(', ')+' → '+ranks.join(', '));
  if(JSON.stringify(previous.extra_permissions??null)!==JSON.stringify(permissions))changes.push('Extra permissions: '+(permissions?.join(', ')??'defaults'));
  if(previous.is_admin!==isAdmin)changes.push('Administrator access '+(isAdmin?'granted':'revoked'));
  if(previous.portal_type!==portalType)changes.push('Login category changed to '+portalType);
  if(previous.other_label!==savedLabel)changes.push('Other label changed to '+(savedLabel||'none'));
  if((previous.participation_mode??null)!==participationMode)changes.push('Participation changed to '+(participationMode==='in_person'?'In-person':participationMode==='remote'?'Remote':'Not specified'));
  if(passwordHash)await client.query('DELETE FROM discord_oauth_states WHERE session_id IN (SELECT id FROM portal_sessions WHERE person_id=$1)',[id]);
  if(passwordHash||previous.is_admin!==isAdmin||previous.portal_type!==portalType)await client.query('DELETE FROM portal_sessions WHERE person_id=$1',[id]);
  if(passwordHash){
   await client.query('DELETE FROM web_push_subscriptions WHERE person_id=$1',[id]);
   await client.query('UPDATE discord_links SET person_id=NULL,checked_at=NULL WHERE person_id=$1',[id]);
   changes.push('Personal password changed');
  }else if(JSON.stringify(previous.roles)!==JSON.stringify(ranks)||previous.portal_type!==portalType||previous.other_label!==savedLabel){
   await client.query('UPDATE discord_links SET checked_at=NULL WHERE person_id=$1',[id]);
  }
  if(membership)await saveMembershipDetails(client,id,membership,req.user,recordActivity);
  if(changes.length)await recordActivity(client,req.user,'person_edited',name,changes.join('; '));
  return rows.length?{status:200,body:rows[0]}:{status:404,body:{error:'Person not found.'}};
 });
 res.status(result.status).json(result.body);
}catch(err){roleConflictResponse(err,res,next,'Person already exists.');}});
app.patch('/api/people/:id/active',session,requireMember,requirePermission('members'),async(req,res)=>{
 const id=safeId(req.params.id),active=req.body?.active;
 if(!id||typeof active!=='boolean')return res.status(400).json({error:'Choose an account and its active status.'});
 if(id===req.user.personId&&!active)return res.status(400).json({error:'You cannot deactivate your own account.'});
 const result=await permissionWrite('members')(req.user,async (client,current)=>{
  await guardAccount(client,current,id);
  const previous=await client.query('SELECT name,is_active FROM people WHERE id=$1 FOR UPDATE',[id]);
  if(!previous.rowCount)return {status:404,body:{error:'Person not found.'}};
  if(previous.rows[0].is_active===active)return {status:200,body:{ok:true,active}};
  await client.query('UPDATE people SET is_active=$2,email_enabled=CASE WHEN $2 THEN email_enabled ELSE FALSE END,email_enabled_at=CASE WHEN $2 THEN email_enabled_at ELSE NULL END,email_announcements_enabled=CASE WHEN $2 THEN email_announcements_enabled ELSE FALSE END,email_announcements_enabled_at=CASE WHEN $2 THEN email_announcements_enabled_at ELSE NULL END,email_inactivity_enabled=CASE WHEN $2 THEN email_inactivity_enabled ELSE FALSE END,email_pending_inactivity=FALSE,portal_last_visit_at=CASE WHEN $2 THEN portal_last_visit_at ELSE NULL END,email_pending=NULL,email_verify_hash=NULL,email_verify_expires=NULL,email_verification_sent_at=NULL,credential_version=credential_version+1,activation_hash=NULL,activation_expires_at=NULL WHERE id=$1',[id,active]);
  await client.query('DELETE FROM portal_sessions WHERE person_id=$1',[id]);
  if(!active){
   await client.query('DELETE FROM web_push_subscriptions WHERE person_id=$1',[id]);
   await client.query("UPDATE manual_membership_deliveries SET activation_hash=NULL,activation_expires_at=NULL WHERE person_id=$1 AND kind='activate'",[id]);
  }
  await client.query('UPDATE discord_links SET checked_at=NULL WHERE person_id=$1',[id]);
  await recordActivity(client,req.user,active?'person_reactivated':'person_deactivated',previous.rows[0].name,'Member history and assigned tasks retained');
  return {status:200,body:{ok:true,active}};
 });
 res.status(result.status).json(result.body);
});

// Six-digit activation codes are stored as keyed hashes. Elevated targets require the owner.
const activationDigest=code=>crypto.createHmac('sha256',SESSION_KEY).update(code).digest('hex');
app.post('/api/people/:id/activation',session,requireMember,requirePermission('members'),async(req,res)=>{
 const id=safeId(req.params.id);if(!id)return res.status(400).json({error:'Invalid account.'});
 const code=String(crypto.randomInt(1_000_000)).padStart(6,'0');
 const digest=activationDigest(code);
 const expires=new Date(Date.now()+24*60*60_000);
 const result=await permissionWrite('members')(req.user,async (client,current)=>{
  await guardAccount(client,current,id);
  const {rows}=await client.query(`UPDATE people SET activation_hash=$2,activation_expires_at=$3
   WHERE id=$1 AND is_active=TRUE AND password_hash IS NULL
   RETURNING name,portal_type`,[id,digest,expires]);
  if(!rows.length)return {status:409,body:{error:'Activation codes can only be generated for active accounts that have not been activated.'}};
  await client.query("UPDATE manual_membership_deliveries SET activation_hash=NULL,activation_expires_at=NULL WHERE person_id=$1 AND kind='activate' AND (claimed_until IS NULL OR claimed_until<=NOW())",[id]);
  await recordActivity(client,req.user,'activation_issued',rows[0].name,'One-time code valid for 24 hours');
  return {status:201,body:{code,expiresAt:expires.toISOString(),personName:rows[0].name,gateType:rows[0].portal_type}};
 });
 res.status(result.status).json(result.body);
});

app.post('/api/activate',throttle('activation'),ensureDatabase,async(req,res)=>{
 const area=req.body?.entry_type;
 if(!validPortalType(area))return res.status(400).json({error:'Choose Leadership or Members & volunteers.'});
 const identity=signInIdentity(req.body),code=req.body?.code,password=req.body?.password;
 if(!identity||typeof code!=='string'||!/^[0-9]{6}$/.test(code)||!validNewPassword(password))return res.status(400).json({error:'Enter your name, the activation code, and a new password of 8–128 characters.'});
 const {name}=identity,id=await findTypedAccount(area,identity);
 if(!throttleTypedAccount('activation',req,res,id))return;
 const digest=activationDigest(code);
 const hash=await encodePassword(password);
 const referral=req.body?.referral_code;
 const hasReferral=referral!==undefined&&referral!==null&&referral!=='';
 const activate=async db=>{
  const {rows}=await db.query(`UPDATE people SET password_hash=$3,credential_version=credential_version+1,
   activation_hash=NULL,activation_expires_at=NULL,member_since=COALESCE(member_since,CURRENT_DATE),activated_at=NOW() WHERE id=$1 AND portal_type=$2
   AND lower(name)=lower($5)
   AND is_active=TRUE AND password_hash IS NULL
   AND ((activation_hash=$4 AND activation_expires_at>NOW()) OR EXISTS(SELECT 1 FROM manual_membership_deliveries m WHERE m.person_id=people.id AND m.kind='activate' AND m.activation_hash=$4 AND m.activation_expires_at>NOW()))
   RETURNING id::text,name,credential_version,is_admin,portal_type,other_label,extra_permissions`,[id,area,hash,digest,name]);
  if(!rows.length)return null;
  const activatedId=rows[0].id;
  await db.query("UPDATE manual_membership_deliveries SET activation_hash=NULL,activation_expires_at=NULL WHERE person_id=$1 AND kind='activate'",[activatedId]);
  if(hasReferral)await recordActivationReferral(db,activatedId,referral);
  else{
   const {rows:[application]}=await db.query(`SELECT details->>'referral' AS referral_code FROM membership_applications WHERE person_id=$1`,[activatedId]);
   if(application?.referral_code)await recordActivationReferral(db,activatedId,application.referral_code,true);
  }
  return rows[0];
 };
 const person=await withTransaction(pool,activate);
 if(!person)return res.status(401).json({error:'Check your name and activation code. If another account has the same name, enter your account number. If the code expired, contact The Moral Coalition.'});
 await setSession(req,res,person);
 correctLogin(req);
 res.json({...sessionAccess({...person,personId:person.id}),ok:true,admin:person.is_admin,personId:person.id,personName:person.name,gateType:person.portal_type,otherLabel:person.other_label});
});
app.delete('/api/people/:id',session,requireMember,requirePermission('members'),async(req,res)=>{
 const id=safeId(req.params.id);if(!id)return res.status(400).json({error:'Invalid person.'});
 if(id===req.user.personId)return res.status(400).json({error:'You cannot delete your own logged-in profile.'});
 const result=await permissionWrite('members')(req.user,async (client,current)=>{
  // Match Discord role sync's people -> discord_links lock order, including for the host owner.
  await client.query('SELECT id FROM people WHERE id=$1 FOR UPDATE',[id]);
  await guardAccount(client,current,id);
  const protectedTasks=await client.query(`SELECT 1 FROM tasks t JOIN portal_task_origins o ON o.task_id=t.id
   WHERE t.person_id=$1 AND o.source LIKE 'compliance:%' AND t.deleted_at IS NULL LIMIT 1`,[id]);
  if(protectedTasks.rowCount)return {status:409,body:{error:'Deactivate this account to preserve its filing and governance history.'}};
  await client.query('UPDATE discord_links SET checked_at=NULL WHERE person_id=$1',[id]);
  const deleted=await client.query('DELETE FROM people WHERE id=$1 RETURNING name,roles',[id]);
  if(deleted.rowCount)await recordActivity(client,req.user,'person_removed',deleted.rows[0].name,'Former roles: '+(deleted.rows[0].roles||[]).join(', '));
  return deleted.rowCount?{status:200,body:{ok:true}}:{status:404,body:{error:'Person not found.'}};
 });
 res.status(result.status).json(result.body);
});
function taskId(req){
 const value=safeId(req.params.id);
 if(!value)throw Object.assign(Error('Invalid task.'),{status:400});
 return value;
}
function parseTask(b,existing={}){
 const title=cleanString(b?.title,180),notes=cleanString(b?.notes,1200),status=cleanString(b?.status,12),personId=safeId(b?.person_id),dueDate=b?.due_date||null;
 if(!title||!['current','future','completed'].includes(status)||!personId)return {error:'Provide a title, person, and status.'};
 if(dueDate){const date=typeof dueDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(dueDate)?new Date(dueDate+'T12:00:00Z'):null;if(!date||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==dueDate||dueDate<'0001-01-01')return {error:'Invalid due date.'};}
 const repeatDays=b?.repeat_days===undefined?(existing.repeat_days??null):b.repeat_days;
 let goalCount=b?.goal_count===undefined?(existing.goal_count??null):b.goal_count;
 if(repeatDays!==null&&(!Number.isInteger(repeatDays)||repeatDays<1||repeatDays>3650))return {error:'Repeat days must be a whole number from 1 to 3650.'};
 if(goalCount!==null&&(!Number.isInteger(goalCount)||goalCount<1||goalCount>1000000))return {error:'The goal must be a whole number from 1 to 1,000,000.'};
 if(repeatDays!==null&&goalCount===null)goalCount=1;
 const storedDueAt=existing.due_at instanceof Date?existing.due_at.toISOString():(existing.due_at??null);
 const dueAt=b?.due_at===undefined?storedDueAt:b.due_at;
 let normalizedDueAt=null;
 if(dueAt!==null){
  if(typeof dueAt!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(dueAt))
   return {error:'Choose a valid deadline date and time.'};
  const parsed=new Date(dueAt);
  const datePart=dueAt.slice(0,10);
  const day=new Date(datePart+'T12:00:00Z');
  if(!Number.isFinite(parsed.getTime())||!Number.isFinite(day.getTime())||day.toISOString().slice(0,10)!==datePart||datePart<'0001-01-01')
   return {error:'Choose a valid deadline date and time.'};
  normalizedDueAt=parsed.toISOString();
  if(normalizedDueAt.length!==24||normalizedDueAt.slice(0,10)<'0001-01-01')
   return {error:'Choose a valid deadline date and time.'};
 }
 const months=b?.repeat_months===undefined?existing.repeat_months??null:b.repeat_months;
 if(months!==null&&(![1,3,12].includes(months)||!dueDate||dueAt||repeatDays||goalCount||dueDate>'9998-12-31'))
  return {error:'Calendar repeats need a due date without a time, goal or day interval.'};
 const document=b?.document_url===undefined?existing.document_url??null:(typeof b.document_url==='string'&&!b.document_url.trim()?null:b.document_url);
 if(document!==null&&(typeof document!=='string'||document.length>400||
    !/^https:\/\/(?:drive\.google\.com\/(?:file\/d|drive\/folders)|docs\.google\.com\/(?:document|spreadsheets|presentation)\/d)\/[a-zA-Z0-9_-]{10,150}(?:\/(?:view|edit)?(?:[?#][^\s]*)?|[?#][^\s]*)?$/.test(document)))
  return {error:'Use a Google Drive file, folder, Docs, Sheets or Slides link.'};
 return {months,document,title,notes,status,personId,dueDate:repeatDays===null&&dueAt===null?dueDate:null,dueAt:repeatDays===null?normalizedDueAt:null,repeatDays,goalCount};
}
app.post('/api/tasks',session,requireMember,requirePermission('assignments'),async(req,res,next)=>{try{
 const p=parseTask(req.body);if(p.error)return res.status(400).json({error:p.error});
 if(p.status==='completed')return res.status(400).json({error:'Assign the task first. Only the assigned person can mark it completed.'});
 const result=await permissionWrite('assignments')(req.user,async client=>{
  const r=await client.query(`INSERT INTO tasks(person_id,title,notes,status,due_date,goal_count,repeat_days,cycle_started_at,repeat_at,due_at,repeat_months,document_url)
  VALUES($1,$2,$3,$4::text,$5,$6,$7::int,CASE WHEN $7::int IS NOT NULL AND $4::text='current' THEN NOW() END,
  CASE WHEN $7::int IS NOT NULL AND $4::text='current' THEN NOW()+$7::int*INTERVAL '24 hours' END,$8,$9,$10) RETURNING id::text`,[p.personId,p.title,p.notes,p.status,p.dueDate,p.goalCount,p.repeatDays,p.dueAt,p.months,p.document]);
  const assignee=await client.query('SELECT name FROM people WHERE id=$1',[p.personId]);
  await recordActivity(client,req.user,'task_added',p.title,'Assigned to '+(assignee.rows[0]?.name||'member'));
  await sendAssignmentNotice(client,req.user,r.rows[0].id,p.personId,p.title,'assigned');
  return {status:201,body:r.rows[0]};
 });res.status(result.status).json(result.body);
}catch(err){if(err.code==='23503')return res.status(400).json({error:'Person not found.'});next(err);}});
app.patch('/api/tasks/:id',session,requireMember,requirePermission('assignments'),async(req,res,next)=>{try{
 const id=taskId(req);
 const result=await permissionWrite('assignments')(req.user,async client=>{
  await advanceTaskCycles(client,id);
  const before=await client.query("SELECT person_id::text,title,notes,status,to_char(due_date,'YYYY-MM-DD') AS due_date,due_at,goal_count,progress_count,repeat_days,repeat_months,document_url,cycle_started_at,repeat_at FROM tasks WHERE id=$1 AND deleted_at IS NULL FOR UPDATE",[id]);
  if(!before.rowCount)return {status:404,body:{error:'Task not found.'}};
  const old=before.rows[0],p=parseTask(req.body,old);
  if(p.error)return {status:400,body:{error:p.error}};
  if(p.status==='completed'&&old.status!=='completed')return {status:403,body:{error:'Only the assigned person can complete a task.'}};
  const origin=(await client.query('SELECT source FROM portal_task_origins WHERE task_id=$1',[id])).rows[0];
  if(origin?.source.startsWith('compliance:')&&(p.months||p.repeatDays||p.goalCount||!p.dueDate&&!p.dueAt||old.status==='completed'))
   return {status:409,body:{error:'Keep a deadline on this obligation. Completed records and annual schedules are retained separately.'}};
  if(old.status==='completed'&&(await client.query("SELECT 1 FROM portal_task_origins WHERE source='next:'||$1::text",[id])).rowCount)
   return {status:409,body:{error:'Edit the next occurrence instead.'}};
  const reset=!sameId(old.person_id,p.personId)||(old.status==='completed'&&p.status!=='completed')||(p.repeatDays!==null&&(p.repeatDays!==old.repeat_days||(old.status==='future'&&p.status==='current')));
  const count=reset||p.goalCount===null?0:old.progress_count;
  const newCycle=p.repeatDays!==null&&p.status==='current'&&(reset||!old.repeat_at);
  await client.query(`UPDATE tasks SET person_id=$1,title=$2,notes=$3,status=$4::text,due_date=$5,goal_count=$6,repeat_days=$7::int,
     repeat_months=$13,document_url=$14,anchor_day=CASE WHEN $13::int IS NOT NULL AND due_date IS NOT DISTINCT FROM $5::date THEN anchor_day END,
     blocked_at=CASE WHEN person_id=$1::bigint THEN blocked_at END,blocked_reason=CASE WHEN person_id=$1::bigint THEN blocked_reason END,
     response_status=CASE WHEN person_id<>$1::bigint THEN 'accepted' ELSE response_status END,
     response_note=CASE WHEN person_id<>$1::bigint OR response_status='accepted' THEN NULL ELSE response_note END,
     response_updated_at=CASE WHEN person_id<>$1::bigint THEN NULL ELSE response_updated_at END,
     progress_count=$8,progress_version=progress_version+1,completion_notified=CASE WHEN $11::boolean THEN FALSE ELSE completion_notified END,due_at=$12,
     cycle_started_at=CASE WHEN $7::int IS NULL OR $4<>'current' THEN NULL WHEN $9 THEN NOW() ELSE cycle_started_at END,
     repeat_at=CASE WHEN $7::int IS NULL OR $4<>'current' THEN NULL WHEN $9 THEN NOW()+$7::int*INTERVAL '24 hours' ELSE repeat_at END,
     completed_at=CASE WHEN $4='completed' THEN COALESCE(completed_at,NOW()) ELSE NULL END,
     progress_before_completion=CASE WHEN status='completed' AND $4='completed' AND person_id=$1::bigint
      AND goal_count IS NOT DISTINCT FROM $6::integer THEN progress_before_completion END,
     updated_at=NOW() WHERE id=$10 AND deleted_at IS NULL`,
     [p.personId,p.title,p.notes,p.status,p.dueDate,p.goalCount,p.repeatDays,count,newCycle,id,reset,p.dueAt,p.months,p.document]);
  const reassigned=!sameId(old.person_id,p.personId);
  const previousTime=old.due_at instanceof Date?old.due_at.toISOString():(old.due_at||null);
  const deadlineChanged=(old.due_date||null)!==(p.dueDate||null)||previousTime!==(p.dueAt||null);
  const scheduleChanged=old.repeat_months!==p.months;
  const changed=scheduleChanged||old.document_url!==p.document||reassigned||deadlineChanged||old.title!==p.title||old.notes!==p.notes||old.status!==p.status||old.goal_count!==p.goalCount||old.repeat_days!==p.repeatDays;
  if(changed){
   const changes=[];
   if(origin&&(reassigned||origin.source.startsWith('welcome:')||origin.source.startsWith('rule:')))await client.query('UPDATE portal_task_origins SET managed=false WHERE task_id=$1',[id]);
   if(scheduleChanged)changes.push('Calendar schedule updated');
   if(old.document_url!==p.document)changes.push('Supporting document updated');
   if(reassigned){
    const assignee=await client.query('SELECT name FROM people WHERE id=$1',[p.personId]);
    changes.push('Reassigned to '+(assignee.rows[0]?.name||'member'));
   }
   if(deadlineChanged)changes.push('Deadline changed');
   if(old.status!==p.status)changes.push('Status: '+old.status+' → '+p.status);
   if(old.title!==p.title)changes.push('Renamed from '+old.title);
   if(old.notes!==p.notes)changes.push('Notes updated');
   if(old.goal_count!==p.goalCount||old.repeat_days!==p.repeatDays)changes.push('Goal or repeat schedule updated');
   await recordActivity(client,req.user,reassigned?'task_reassigned':'task_edited',p.title,changes.join('; '));
  }
  if(reassigned){
   await sendAssignmentNotice(client,req.user,id,p.personId,p.title,'reassigned');
   await sendAssignmentNotice(client,req.user,id,old.person_id,p.title,'unassigned');
  }else if(deadlineChanged)await sendAssignmentNotice(client,req.user,id,p.personId,p.title,'deadline');
  return {status:200,body:{ok:true}};
 });
 res.status(result.status).json(result.body);
}catch(err){if(err.code==='23503')return res.status(400).json({error:'Person not found.'});next(err);}});
const taskAdminDelivery=`delivered AS (
  INSERT INTO notification_recipients(notification_id,person_id)
  SELECT e.id,p.id FROM event e CROSS JOIN people p
  WHERE p.is_admin AND p.password_hash IS NOT NULL AND p.id<>$2::bigint
 )`;
app.post('/api/tasks/:id/response',session,requireMember,async(req,res)=>{
 const id=safeId(req.params.id),status=req.body?.status,rawNote=req.body?.note??'';
 if(!id||!['accepted','need_help','cant_do'].includes(status)||typeof rawNote!=='string'||rawNote.length>500)return res.status(400).json({error:'Choose Accepted, Need Help or Can’t Do and an optional note up to 500 characters.'});
 const note=status==='accepted'?'':rawNote.trim();
 const {rows}=await pool.query(`WITH changed AS (
  UPDATE tasks t SET response_status=$3,response_note=NULLIF($4::text,''),response_updated_at=NOW()
  WHERE t.id=$1 AND t.person_id=$2::bigint AND t.status IN ('current','future')
    AND t.deleted_at IS NULL AND (t.response_status<>$3 OR COALESCE(t.response_note,'')<>$4)
  RETURNING t.id,t.title,t.response_status,t.response_note
 ), event AS (
  INSERT INTO task_notifications(task_id,actor_id,actor_name,task_title,kind)
  SELECT c.id,p.id,p.name,c.title,$3::text FROM changed c JOIN people p ON p.id=$2::bigint
  WHERE $3<>'accepted' RETURNING id
 ), ${taskAdminDelivery}, logged AS (
  INSERT INTO activity_log(actor_id,actor_name,action,subject,detail)
  SELECT p.id,p.name,'task_response',c.title,
    LEFT((CASE c.response_status WHEN 'need_help' THEN 'Need Help' WHEN 'cant_do' THEN 'Can’t Do' ELSE 'Accepted' END)
     ||CASE WHEN c.response_note IS NOT NULL THEN ': '||c.response_note ELSE '' END,450)
  FROM changed c JOIN people p ON p.id=$2::bigint
 ) SELECT id::text,response_status,response_note FROM changed`,[id,req.user.personId,status,note]);
 if(!rows.length)return res.status(409).json({error:'Task response is already set, or this task cannot be changed.'});
 res.json({ok:true,...rows[0]});
});
app.post('/api/tasks/:id/blocked',session,requireMember,async(req,res)=>{
 const id=safeId(req.params.id),blocked=req.body?.blocked,reason=req.body?.reason??'';
 if(!id||typeof blocked!=='boolean'||typeof reason!=='string'||reason.length>500)return res.status(400).json({error:'Choose whether the task is blocked and add an optional note (500 characters maximum).'});
 const note=blocked?reason.trim():'';
 const {rows}=await pool.query(`WITH changed AS (
  UPDATE tasks t SET blocked_at=CASE WHEN $3::boolean THEN NOW() ELSE NULL END,
    blocked_reason=CASE WHEN $3::boolean THEN NULLIF($4::text,'') ELSE NULL END,
    updated_at=NOW()
  WHERE t.id=$1 AND t.person_id=$2::bigint AND t.status IN ('current','future')
    AND t.deleted_at IS NULL AND (t.blocked_at IS NULL)=$3::boolean
  RETURNING t.id,t.title,t.blocked_at,t.blocked_reason
 ), event AS (
  INSERT INTO task_notifications(task_id,actor_id,actor_name,task_title,kind)
  SELECT c.id,p.id,p.name,c.title,CASE WHEN $3::boolean THEN 'blocked' ELSE 'unblocked' END
  FROM changed c JOIN people p ON p.id=$2::bigint RETURNING id
 ), ${taskAdminDelivery}, logged AS (
  INSERT INTO activity_log(actor_id,actor_name,action,subject,detail)
  SELECT p.id,p.name,CASE WHEN $3::boolean THEN 'task_blocked' ELSE 'task_unblocked' END,
    c.title,CASE WHEN $3::boolean THEN COALESCE(c.blocked_reason,'No reason provided') ELSE 'Block resolved' END
  FROM changed c JOIN people p ON p.id=$2::bigint
 ) SELECT id::text,title,blocked_at,blocked_reason FROM changed`,[id,req.user.personId,blocked,note]);
 if(!rows.length)return res.status(409).json({error:'This task cannot be changed. Refresh and check its current status.'});
 res.json({ok:true,...rows[0]});
});

app.post('/api/tasks/:id/undo',session,requireMember,async(req,res)=>{
 const id=taskId(req);
 const {rows}=await pool.query(`WITH undone AS (
  UPDATE tasks t SET status=COALESCE(t.completed_from,'current'),completed_from=NULL,
    completed_at=NULL,completion_notified=FALSE,progress_version=t.progress_version+1,
    progress_count=CASE WHEN t.goal_count IS NULL THEN t.progress_count
      ELSE COALESCE(t.progress_before_completion,LEAST(t.progress_count,GREATEST(t.goal_count-1,0))) END,
    progress_before_completion=NULL,updated_at=NOW()
  WHERE t.id=$1 AND t.person_id=$2::bigint AND t.status='completed'
    AND t.deleted_at IS NULL AND t.completed_at>=NOW()-INTERVAL '5 minutes'
  RETURNING t.id,t.title,t.status
 ), logged AS (
  INSERT INTO activity_log(actor_id,actor_name,action,subject,detail)
  SELECT p.id,p.name,'task_undone',u.title,'Undid recent completion'
  FROM undone u JOIN people p ON p.id=$2::bigint
 ) SELECT id::text,title,status FROM undone`,[id,req.user.personId]);
 if(!rows.length)return res.status(409).json({error:'Only the assignee can undo a completion, within five minutes.'});
 res.json({ok:true,...rows[0]});
});

app.patch('/api/tasks/:id/progress',session,requireMember,async(req,res)=>{
 const id=safeId(req.params.id),count=req.body?.progress_count,version=req.body?.progress_version;
 if(!id||!Number.isInteger(count)||count<0||count>1000000||!Number.isSafeInteger(version)||version<1)return res.status(400).json({error:'Enter a whole number from 0 to 1,000,000.'});
 const owned=await pool.query('SELECT id FROM tasks WHERE id=$1 AND person_id=$2 AND deleted_at IS NULL',[id,req.user.personId]);
 if(!owned.rowCount)return res.status(403).json({error:'Only the assigned person can update progress.'});
 await advanceTaskCycles(pool,id,visibleGroup(req.user),req.user.personId);
 const result=await saveTaskProgress(pool,id,req.user.personId,count,version);
 if(result.rowCount)return res.json({ok:true,...result.rows[0]});
 const current=await pool.query('SELECT person_id::text,blocked_at FROM tasks WHERE id=$1 AND deleted_at IS NULL',[id]);
 if(!current.rowCount)return res.status(404).json({error:'Task not found.'});
 if(!sameId(current.rows[0].person_id,req.user.personId))return res.status(403).json({error:'Only the assigned person can update progress.'});
 if(current.rows[0].blocked_at)return res.status(409).json({error:'Unblock the task before updating progress.'});
 res.status(409).json({error:'This task has changed. Check its current progress and try again.'});
});
app.get('/api/tasks/:id/history',session,requireMember,async(req,res)=>{
 const id=taskId(req);
 let cursor;
 try{cursor=parseTimestampCursor(req.query.before);}catch{return res.status(400).json({error:'Invalid history cursor.'});}
 const group=visibleGroup(req.user),self=personalProfileId(req.user);
 const visible=await pool.query('SELECT id FROM tasks WHERE id=$1 AND deleted_at IS NULL AND ($2::text IS NULL OR person_id IN (SELECT id FROM people WHERE portal_type=$2)) AND ($3::bigint IS NULL OR person_id=$3::bigint)',[id,group,self]);
 if(!visible.rowCount)return res.status(404).json({error:'Task not found.'});
 await advanceTaskCycles(pool,id,group,self);
 const {rows}=await pool.query(`SELECT h.id::text,h.cycle_started_at,h.ended_at,h.progress_count,h.goal_count,p.name AS person_name,
  to_char(h.ended_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
  FROM task_cycle_history h JOIN people p ON p.id=h.person_id JOIN tasks t ON t.id=h.task_id AND t.deleted_at IS NULL
  WHERE h.task_id=$1 AND ($2::text IS NULL OR p.portal_type=$2) AND ($3::bigint IS NULL OR p.id=$3::bigint)
   AND ($4::timestamptz IS NULL OR (h.ended_at,h.id)<($4::timestamptz,$5::bigint))
  ORDER BY h.ended_at DESC,h.id DESC LIMIT 13`,[id,group,self,cursor.beforeDate,cursor.beforeId]);
 const {items:cycles,nextCursor}=paginateTimestampRows(rows,12,true);
 res.json({cycles,nextCursor});
});
app.post('/api/tasks/:id/complete',session,requireMember,async(req,res)=>{
 const id=taskId(req);
 const r=await completeTask(pool,id,req.user.personId);
 if(!r.rowCount)return res.status(403).json({error:'Only the assigned person can complete this task, or it has already been completed or blocked.'});
 res.json({ok:true});
});
app.delete('/api/tasks/:id',session,requireMember,requirePermission('assignments'),async(req,res)=>{
 const id=taskId(req);
 const result=await permissionWrite('assignments')(req.user,async client=>{
  const r=await client.query(`UPDATE tasks SET deleted_at=NOW(),deleted_by_id=$2,updated_at=NOW() WHERE id=$1 AND deleted_at IS NULL
   AND NOT (status='completed' AND EXISTS(SELECT 1 FROM portal_task_origins WHERE task_id=$1 AND source LIKE 'compliance:%')) RETURNING title`,[id,req.user.personId]);
  if(r.rowCount){
   await recordActivity(client,req.user,'task_trashed',r.rows[0].title,'Task moved to 30-day trash');
   return {status:200,body:{ok:true}};
  }
  const retained=await client.query("SELECT 1 FROM tasks t JOIN portal_task_origins o ON o.task_id=t.id WHERE t.id=$1 AND t.deleted_at IS NULL AND t.status='completed' AND o.source LIKE 'compliance:%'",[id]);
  return retained.rowCount?{status:409,body:{error:'Completed compliance records cannot be deleted.'}}:{status:404,body:{error:'Task not found.'}};
 });res.status(result.status).json(result.body);
});
app.get('/api/trash',session,requireMember,requirePermission('assignments'),async(req,res)=>{
 let cursor;
 try{cursor=parseTimestampCursor(req.query.before);}catch{return res.status(400).json({error:'Invalid trash cursor.'});}
 await pool.query("DELETE FROM tasks WHERE deleted_at < NOW()-INTERVAL '30 days'");
 const {rows}=await pool.query(`SELECT t.id::text,t.title,t.status,t.deleted_at,p.name AS person_name,
   to_char(t.deleted_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
  FROM tasks t JOIN people p ON p.id=t.person_id
  WHERE t.deleted_at IS NOT NULL AND t.deleted_at>=NOW()-INTERVAL '30 days'
    AND ($1::timestamptz IS NULL OR (t.deleted_at,t.id)<($1::timestamptz,$2::bigint))
  ORDER BY t.deleted_at DESC,t.id DESC LIMIT 31`,[cursor.beforeDate,cursor.beforeId]);
 res.json(paginateTimestampRows(rows,30));
});
app.post('/api/tasks/:id/recover',session,requireMember,requirePermission('assignments'),async(req,res)=>{
 const id=taskId(req);
 const result=await permissionWrite('assignments')(req.user,async client=>{
  const {rows}=await client.query(`UPDATE tasks SET deleted_at=NULL,deleted_by_id=NULL,updated_at=NOW()
   WHERE id=$1 AND deleted_at IS NOT NULL AND deleted_at>=NOW()-INTERVAL '30 days'
   RETURNING id::text,title,status`,[id]);
  if(!rows.length)return {status:404,body:{error:'Task not found in recoverable trash.'}};
  await recordActivity(client,req.user,'task_recovered',rows[0].title,'Recovered from trash');
  return {status:200,body:{ok:true,...rows[0]}};
 });
 res.status(result.status).json(result.body);
});

app.get('/api/tasks/:id/detail',session,requireMember,async(req,res)=>{
 const id=safeId(req.params.id);
 if(!id)return res.status(400).json({error:'Invalid assignment ID.'});
 const {rows:[task]}=await pool.query(`SELECT t.id::text,t.person_id::text,t.title,t.notes,t.status,
  to_char(t.due_date,'YYYY-MM-DD') AS due_date,t.due_at,COALESCE(t.completed_at,t.created_at) AS completed_at,
  t.goal_count,t.progress_count,t.repeat_days,t.repeat_months,t.document_url,p.name AS owner
  FROM tasks t JOIN people p ON p.id=t.person_id WHERE t.id=$1 AND t.deleted_at IS NULL
  AND ($2::text IS NULL OR p.portal_type=$2) AND ($3::bigint IS NULL OR p.id=$3)`,
  [id,visibleGroup(req.user),personalProfileId(req.user)]);
 if(!task)return res.status(404).json({error:'This assignment is unavailable.'});
 res.json({task});
});
app.get('/api/notifications',session,requireMember,async(req,res)=>{
 const before=req.query.before;
 if(before!==undefined&&(typeof before!=='string'||safeId(before)!==before))
  return res.status(400).json({error:'Invalid notification cursor.'});
 if(before===undefined)await Promise.all([queueDeadlineReminders(pool,req.user.personId),
  queueEventReminders(pool,req.user.personId)]);
 // Assignment management does not expand the audience for notices.
 const group=req.user.level==='admin'?null:req.user.gateType;
 const scoped=group!==null;
 // Foreign keys guarantee that each recipient has a notification and task. Only scoped counts need their joins.
 const unreadCountQuery=scoped
  ? `SELECT COUNT(*)::int FROM current_task_recipients unread
     JOIN task_notifications event ON event.id=unread.notification_id
     JOIN tasks task ON task.id=event.task_id JOIN people assignee ON assignee.id=task.person_id
     WHERE unread.person_id=$1 AND unread.read_at IS NULL
       AND (assignee.portal_type=$3 OR event.kind='unassigned')`
  : 'SELECT COUNT(*)::int FROM current_task_recipients WHERE person_id=$1 AND read_at IS NULL';
 const fields='n.task_id::text,n.task_title,n.goal_count,n.progress_count,n.kind,n.created_at,r.read_at';
 const latest=scoped?`
   SELECT n.id::text,CASE WHEN actor.portal_type=$3 THEN n.actor_id::text ELSE NULL END AS actor_id,
    CASE WHEN actor.portal_type=$3 THEN n.actor_name ELSE 'Administrator' END AS actor_name,${fields}
   FROM current_task_recipients r JOIN task_notifications n ON n.id=r.notification_id
   JOIN tasks t ON t.id=n.task_id JOIN people assignee ON assignee.id=t.person_id JOIN people actor ON actor.id=n.actor_id
   WHERE r.person_id=$1 AND (assignee.portal_type=$3 OR n.kind='unassigned') AND ($2::bigint IS NULL OR n.id<$2)
   ORDER BY n.id DESC LIMIT 16`:`
   SELECT r.notification_id::text AS id,n.actor_id::text,n.actor_name,${fields}
   FROM (
    SELECT notification_id,read_at FROM current_task_recipients
    WHERE person_id=$1 AND ($2::bigint IS NULL OR notification_id<$2)
    ORDER BY notification_id DESC LIMIT 16
   ) r JOIN task_notifications n ON n.id=r.notification_id`;
 const result=await pool.query(`WITH latest AS MATERIALIZED (${latest}), hub_counts AS MATERIALIZED (
  SELECT COUNT(*)::int AS unread,MAX(id)::text AS latest_id FROM hub_notices
  WHERE $2::bigint IS NULL AND person_id=$1 AND read_at IS NULL AND ($3::text IS NULL OR kind<>'integration')
 )
  SELECT COALESCE(json_agg(latest ORDER BY latest.id::bigint DESC),'[]'::json) AS notifications,
   CASE WHEN $2::bigint IS NOT NULL THEN 0
    WHEN COUNT(*)<16 THEN COUNT(*) FILTER(WHERE read_at IS NULL)::int
    ELSE (${unreadCountQuery})
   END AS unread_count,
   CASE WHEN $2::bigint IS NULL THEN
    (SELECT unread FROM hub_counts) END AS hub_unread,
   CASE WHEN $2::bigint IS NULL THEN
    (SELECT latest_id FROM hub_counts) END AS hub_latest_id,
   CASE WHEN $2::bigint IS NULL THEN
    (SELECT COUNT(*)::int FROM portal_announcements a WHERE NOT a.archived
     AND ($3::text IS NULL OR a.audience='all' OR a.audience=$3)
     AND NOT EXISTS(SELECT 1 FROM portal_announcement_reads r WHERE r.announcement_id=a.id AND r.person_id=$1))
   END AS announcement_unread FROM latest`,[req.user.personId,before??null,group]);
 const all=result.rows[0].notifications;
 const page={notifications:all.slice(0,15),next_cursor:all.length>15?all[14].id:null};
 if(before===undefined){
  const {unread_count,hub_unread,hub_latest_id,announcement_unread}=result.rows[0];
  page.unread_count=unread_count+hub_unread+announcement_unread;
  if(hub_unread)page.hub_unread=hub_unread;
  if(hub_latest_id)page.hub_latest_id=hub_latest_id;
  if(announcement_unread)page.announcement_unread=announcement_unread;
 }
 res.json(page);
});
// Subscription endpoints are bearer capabilities, never included in public responses.
app.get('/api/push',session,requireMember,(req,res)=>{
 const key=vapidKey();
 if(key)return res.json({configured:true,publicKey:key.publicKey});
 if(isPreview())return res.json({configured:true,publicKey:previewPushPublicKey(),simulated:true});
 res.json({configured:false,publicKey:null});
});
app.post('/api/push/status',session,requireMember,async(req,res)=>{
 if(!pushConfigured())return res.json({configured:false,subscribed:false});
 const endpoint=req.body?.endpoint;
 if(!validEndpoint(endpoint))return res.status(400).json({error:'Invalid device subscription.'});
 const {rows}=await pool.query(`SELECT tasks_enabled,announcements_enabled,hub_enabled,failure_count>0 AS delivery_failed,
  (push_p256dh IS NULL OR push_auth IS NULL) AS needs_repair FROM web_push_subscriptions
  WHERE person_id=$1 AND endpoint=$2`,[req.user.personId,endpoint]);
 res.json({configured:true,subscribed:Boolean(rows.length),
  tasksEnabled:rows[0]?.tasks_enabled??true,announcementsEnabled:rows[0]?.announcements_enabled??false,
  hubEnabled:rows[0]?.hub_enabled??false,needsRepair:rows[0]?.needs_repair??false,deliveryFailed:rows[0]?.delivery_failed??false,...(previewPushSimulated()?{simulated:true}:{})});
});
app.post('/api/push/subscription',session,requireMember,async(req,res)=>{
 if(!pushConfigured())return res.status(503).json({error:'Push notifications are not configured yet.'});
 const {endpoint,tasksEnabled,announcementsEnabled,hubEnabled,keys}=req.body||{};
 if(!validEndpoint(endpoint)||typeof tasksEnabled!=='boolean'||typeof announcementsEnabled!=='boolean'||
  typeof hubEnabled!=='boolean'||!validEncryptionKeys(keys))
  return res.status(400).json({error:'Choose valid device notification settings.'});
 await transaction(pool,req.user,async(db,{personId})=>{
  // Serialize each account's device count and upsert. Recheck the session
  // after waiting so an enrollment cannot start after that session was revoked.
  await db.query('SELECT pg_advisory_xact_lock(217,hashtext($1))',[personId]);
  const {rowCount:activeSession}=await db.query(`SELECT 1 FROM portal_sessions
   WHERE id=$1 AND person_id=$2 AND expires_at>clock_timestamp() FOR KEY SHARE`,[req.user.sid,personId]);
  if(!activeSession)throw problem('Please sign in again.',401);
  const {rows:[devices]}=await db.query(
   'SELECT COUNT(*)::int AS count FROM web_push_subscriptions WHERE person_id=$1 AND endpoint<>$2',[personId,endpoint]);
  if(devices.count>=5)throw problem('You can enable notifications on up to five devices.');
  // Start new and transferred subscriptions at the current event cursors.
  const {rows:[latest]}=await db.query(`SELECT
   COALESCE((SELECT MAX(notification_id) FROM notification_recipients WHERE person_id=$1),0)::text AS task_id,
   COALESCE((SELECT MAX(id) FROM portal_announcements),0)::text AS announcement_id,
   COALESCE((SELECT MAX(id) FROM hub_notices WHERE person_id=$1),0)::text AS hub_id`,[personId]);
  await db.query(`INSERT INTO web_push_subscriptions
  (person_id,endpoint,tasks_enabled,announcements_enabled,task_cursor,announcement_cursor,hub_enabled,hub_cursor,push_p256dh,push_auth)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
  ON CONFLICT(endpoint) DO UPDATE SET
   person_id=EXCLUDED.person_id,
   tasks_enabled=EXCLUDED.tasks_enabled,announcements_enabled=EXCLUDED.announcements_enabled,
   task_cursor=CASE WHEN web_push_subscriptions.person_id=EXCLUDED.person_id AND web_push_subscriptions.tasks_enabled
     THEN web_push_subscriptions.task_cursor ELSE EXCLUDED.task_cursor END,
   announcement_cursor=CASE WHEN web_push_subscriptions.person_id=EXCLUDED.person_id AND web_push_subscriptions.announcements_enabled
     THEN web_push_subscriptions.announcement_cursor ELSE EXCLUDED.announcement_cursor END,
   hub_enabled=EXCLUDED.hub_enabled,
   hub_cursor=CASE WHEN web_push_subscriptions.person_id=EXCLUDED.person_id AND web_push_subscriptions.hub_enabled
     THEN web_push_subscriptions.hub_cursor ELSE EXCLUDED.hub_cursor END,
   push_p256dh=EXCLUDED.push_p256dh,
   push_auth=EXCLUDED.push_auth,
   retry_after=NULL,failure_count=0,claimed_at=NULL`,
  [personId,endpoint,tasksEnabled,announcementsEnabled,latest.task_id,latest.announcement_id,
   hubEnabled,latest.hub_id,keys.p256dh,keys.auth]);
 });
 res.json({subscribed:true,tasksEnabled,announcementsEnabled,...(previewPushSimulated()?{simulated:true}:{})});
});
app.delete('/api/push/subscription',session,requireMember,async(req,res)=>{
 if(!validEndpoint(req.body?.endpoint))return res.status(400).json({error:'Invalid device subscription.'});
 await pool.query('DELETE FROM web_push_subscriptions WHERE person_id=$1 AND endpoint=$2',
  [req.user.personId,req.body.endpoint]);
 res.json({ok:true});
});

registerReportExports(app,{pool,access:[session,requireMember,requirePermission('reports')]});
app.get('/api/admin/export',session,requireMember,requirePermission('reports'),async(req,res)=>{
 const snapshot=await withTransaction(pool,async client=>{
  const auth=await client.query('SELECT is_admin,credential_version,extra_permissions FROM people WHERE id=$1',[req.user.personId]);
  if(!auth.rows[0]||!allowed({...auth.rows[0],personId:req.user.personId},'reports')||auth.rows[0].credential_version!==req.user.version)throw problem('Administrator access required.',403);
  const sets={
   people:'SELECT id::text,name,rank,roles,is_admin,portal_type,other_label,created_at,(password_hash IS NOT NULL) AS has_password,email_address,email_enabled,email_announcements_enabled,email_inactivity_enabled FROM people ORDER BY id',
   role_assignments:'SELECT role,person_id::text FROM person_role_assignments ORDER BY role',
   tasks:'SELECT id::text,person_id::text,title,notes,status,due_date,due_at,goal_count,progress_count,repeat_days,cycle_started_at,repeat_at,completed_at,created_at,updated_at,blocked_at,blocked_reason,deleted_at,deleted_by_id::text,completed_from,progress_before_completion,response_status,response_updated_at FROM tasks ORDER BY id',
   completion_history:'SELECT id::text,task_id::text,person_id::text,title,notes,goal_count,progress_count,cycle_started_at,ended_at FROM task_cycle_history ORDER BY id',
   activity_history:'SELECT id::text,actor_id::text,actor_name,action,subject,detail,created_at FROM activity_log ORDER BY id'
  };
  const snapshot={format:'tmc-portal-backup',version:1,exported_at:new Date().toISOString(),data:{}};
  for(const [name,sql] of Object.entries(sets))snapshot.data[name]=(await client.query(sql)).rows;
  return snapshot;
 },'BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
 res.setHeader('Cache-Control','private, no-store');
 res.setHeader('Content-Disposition',`attachment; filename="tmc-portal-backup-${snapshot.exported_at.slice(0,10)}.json"`);
 res.type('application/json').send(JSON.stringify(snapshot,null,2));
});
app.get('/api/email-preferences',session,requireMember,async(req,res)=>{
 const {rows}=await pool.query('SELECT email_address,email_enabled,email_announcements_enabled,email_inactivity_enabled,email_pending_tasks,email_pending_announcements,email_pending_inactivity,email_pending,email_prompt_dismissed_at,email_verification_sent_at,email_verify_expires FROM people WHERE id=$1',[req.user.personId]);
 const preference=rows[0]||{};
 const pending=preference.email_pending||'';
 const resendAfter=pending&&preference.email_verification_sent_at?new Date(new Date(preference.email_verification_sent_at).getTime()+5*60_000).toISOString():null;
 res.json({configured:emailConfigured(),email:preference.email_address||'',enabled:Boolean(preference.email_enabled),
  announcementsEnabled:Boolean(preference.email_announcements_enabled),inactivityEnabled:Boolean(preference.email_inactivity_enabled),pending,
  pendingTasks:Boolean(preference.email_pending_tasks),pendingAnnouncements:Boolean(preference.email_pending_announcements),pendingInactivity:Boolean(preference.email_pending_inactivity),
  resendAfter,expiresAt:pending?preference.email_verify_expires||null:null,
  prompt:!preference.email_prompt_dismissed_at&&!pending});
});
app.post('/api/email-preferences/skip',session,requireMember,async(req,res)=>{
 await pool.query('UPDATE people SET email_prompt_dismissed_at=NOW() WHERE id=$1',[req.user.personId]);
 res.json({ok:true});
});
app.post('/api/email-preferences',session,requireMember,async(req,res,next)=>{try{
 const enabled=req.body?.enabled,announcementsEnabled=req.body?.announcementsEnabled;
 const inactivityEnabled=req.body?.inactivityEnabled;
 if(typeof enabled!=='boolean'||typeof announcementsEnabled!=='boolean'||typeof inactivityEnabled!=='boolean')
  return res.status(400).json({error:'Choose which email alerts you want.'});
 const current=(await pool.query('SELECT email_address FROM people WHERE id=$1',[req.user.personId])).rows[0]||{};
 const address=emailAddress(req.body?.email);
 const disabled=!enabled&&!announcementsEnabled&&!inactivityEnabled;
 if(!disabled&&!emailConfigured())return res.status(503).json({error:req.user.level==='admin'?'Email delivery is not configured. Check the integration in Diagnostics.':'Email alerts are currently unavailable. Please try again later.'});
 const simulated=previewEmailSimulated();
 if(!disabled&&!address)return res.status(400).json({error:'Enter a valid email address.'});
 if(disabled||current.email_address===address){
  await pool.query('UPDATE people SET email_enabled=$2,email_enabled_at=CASE WHEN $2 THEN COALESCE(email_enabled_at,NOW()) ELSE NULL END,email_announcements_enabled=$3,email_announcements_enabled_at=CASE WHEN $3 THEN COALESCE(email_announcements_enabled_at,NOW()) ELSE NULL END,email_inactivity_enabled=$4,email_pending_inactivity=FALSE,portal_last_visit_at=CASE WHEN $4 THEN COALESCE(portal_last_visit_at,NOW()) ELSE NULL END,email_pending=NULL,email_verify_hash=NULL,email_verify_expires=NULL,email_pending_tasks=TRUE,email_pending_announcements=FALSE,email_prompt_dismissed_at=NOW() WHERE id=$1',[req.user.personId,enabled,announcementsEnabled,inactivityEnabled]);
  const result={ok:true,enabled,announcementsEnabled,inactivityEnabled};
  if(!disabled)result.verified=true;
  return res.json(result);
 }
 const token=crypto.randomBytes(32).toString('hex');
 const hash=tokenHash(token);
 const changed=await pool.query('UPDATE people SET email_pending=$2,email_verify_hash=$3,email_verify_expires=NOW()+INTERVAL \'24 hours\',email_verification_sent_at=NOW(),email_prompt_dismissed_at=NOW(),email_pending_tasks=$4,email_pending_announcements=$5,email_pending_inactivity=$6,email_inactivity_enabled=CASE WHEN $6 THEN email_inactivity_enabled ELSE FALSE END,portal_last_visit_at=CASE WHEN $6 THEN portal_last_visit_at ELSE NULL END WHERE id=$1 AND (email_verification_sent_at IS NULL OR email_verification_sent_at<=NOW()-INTERVAL \'5 minutes\') RETURNING email_verification_sent_at,email_verify_expires',
  [req.user.personId,address,hash,enabled,announcementsEnabled,inactivityEnabled]);
 if(!changed.rowCount)return res.status(429).json({error:'Verification requested recently. Try again in five minutes.'});
 try{
  if(!simulated){
   const link=publicPortalOrigin()+'/email/verify?token='+token;
   const intro='Confirm your email address to receive your selected portal updates.\n\nYou can manage which notifications you receive at any time in Settings > Email alerts.';
   const note='This request expires in 24 hours. If you did not request it, ignore this message.';
   await sendEmail({to:address,subject:'Confirm your TMC Portal email alerts',
    text:intro+'\n'+link+'\n\n'+note,
    html:renderEmail({title:'Confirm your email',paragraphs:intro.split('\n\n'),action:{label:'Confirm my email',url:link},footer:[note]}),
    idempotencyKey:'tmc-verify-'+hash});
  }
 }
 catch(error){await pool.query('UPDATE people SET email_pending=NULL,email_verify_hash=NULL,email_verify_expires=NULL,email_verification_sent_at=NULL WHERE id=$1 AND email_verify_hash=$2',[req.user.personId,hash]).catch(()=>{});throw error;}
 const sentAt=changed.rows[0].email_verification_sent_at;
 res.json({ok:true,pending:address,pendingTasks:enabled,pendingAnnouncements:announcementsEnabled,pendingInactivity:inactivityEnabled,verified:false,
  ...(simulated?{simulated:true}:{}),
  resendAfter:new Date(new Date(sentAt).getTime()+5*60_000).toISOString(),expiresAt:changed.rows[0].email_verify_expires});
}catch(error){if(error.status===503)return res.status(503).json({error:'Unable to send a confirmation email. Try again later.'});next(error);}});
// GET never activates email alerts: link-preview crawlers cannot use the token.
function emailVerifyPage({kind='confirm',token=null}={}){
 const valid=kind==='confirm';
 const success=kind==='success';
 const title=valid?'Confirm your email address':success?'Email confirmed':'Confirmation link unavailable';
 const message=valid?'Confirm that this email address belongs to you. You can manage notifications in Portal settings.':
  success?'Your email address is verified. You can return to the Portal.':
  'This link has expired, has already been used, or is invalid. Open Email alerts in your portal settings to request a new link.';
 const action=valid?`<form action="/email/verify" method="POST"><input type="hidden" name="token" value="${token}"><button class="button" type="submit">Confirm my email</button></form>`:
  '<a class="button" href="/">Return to portal</a>';
 return renderPortalPage({
  title,colorScheme:true,brand:true,
  eyebrow:success?'Verification complete':valid?'Email verification':'Verification issue',
  body:`<p>${message}</p>${valid?'<div class="note">This confirmation link expires 24 hours after it was sent. If you did not request email alerts, you can safely close this page.</div>':''}${action}${valid?'<a class="return-link" href="/">Back to portal</a>':''}`
 });
}
app.get('/email/verify',(req,res)=>{
 const token=typeof req.query.token==='string'&&/^[a-f0-9]{64}$/.test(req.query.token)?req.query.token:null;
 res.setHeader('Cache-Control','no-store');
 res.status(token?200:400).type('html').send(emailVerifyPage({kind:token?'confirm':'invalid',token}));
});
// Email verification requires possession of a random, single-use token and does not
// consume or modify the requester's portal session. Browser Origin headers are
// inconsistent behind forwarded mail-link/proxy domains, so this token-only
// confirmation form is deliberately exempt from the session API's origin guard.
app.post('/email/verify',express.urlencoded({extended:false,limit:'1kb'}),async(req,res)=>{
 const token=req.body?.token;
 res.setHeader('Cache-Control','no-store');
 if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))
  return res.status(400).type('html').send(emailVerifyPage({kind:'invalid'}));
 await initDb();
 const updated=await pool.query(`UPDATE people SET email_address=email_pending,
  email_enabled=email_pending_tasks,email_enabled_at=CASE WHEN email_pending_tasks THEN NOW() ELSE NULL END,
  email_announcements_enabled=email_pending_announcements,
  email_announcements_enabled_at=CASE WHEN email_pending_announcements THEN NOW() ELSE NULL END,
  email_inactivity_enabled=email_pending_inactivity,portal_last_visit_at=CASE WHEN email_pending_inactivity THEN NOW() ELSE NULL END,email_pending_inactivity=FALSE,
  email_pending=NULL,email_verify_hash=NULL,email_verify_expires=NULL,email_prompt_dismissed_at=NOW()
  WHERE is_active=TRUE AND email_verify_hash=$1 AND email_verify_expires>NOW() AND email_pending IS NOT NULL`,[tokenHash(token)]);
 res.status(updated.rowCount?200:400).type('html').send(emailVerifyPage({kind:updated.rowCount?'success':'invalid'}));
});
registerPortalFeatures(app,{
 pool,session,requireMember,safeId,recordActivity,parseTimestampCursor,makeTimestampCursor
});
function resourceContext(req){
 const scope=scopeFrom(req);
 return {scope,drive:resourceDrives[scope]};
}
async function logResourceEvent(user,action,name,scope){
 try{await recordActivity(pool,user,action,name,'Folder: '+(scope==='admin'?'Admin-only':'Shared'));}
 catch(error){console.error('Resource activity could not be recorded:',error.code||error.name);}
}
app.get('/api/resources',session,requireMember,async(req,res)=>{
 const {scope,drive}=resourceContext(req);
 const canManage=allowed(req.user,'resources');
 if(!drive.enabled())return res.json({configured:false,files:[],canManage,scope});
 const [{files,path,nextPageToken},{rows:favorites}]=await Promise.all([
  drive.browse(req.query.folder,{pageToken:req.query.pageToken}),
  req.query.pageToken?Promise.resolve({rows:[]}):pool.query(
   'SELECT file_id FROM hub_resource_shortcuts WHERE person_id=$1 AND scope=$2 AND favorited_at IS NOT NULL',
   [req.user.personId,scope])
 ]);
 res.json({configured:true,files,path,nextPageToken,canManage,scope,upload:uploadPolicy(req.user),favoriteIds:favorites.map(row=>row.file_id)});
});
// Count resources first made available in the shared portal library within
// seven days. The first scan establishes the existing resource baseline.
app.get('/api/resources/recent-count',session,requireMember,async(req,res)=>{
 const {scope,drive}=resourceContext(req);
 if(!drive.enabled())return res.json({configured:false,count:null});
 res.json({configured:true,count:await resourceRecency.recentCount(scope)});
});
async function sendResourceStream(req,res,mode){
 try{
  const {drive}=resourceContext(req);
  const file=mode==='thumbnail'?await drive.thumbnail(req.params.id):
   await drive.download(req.params.id,{preview:mode==='preview'});
  if(mode==='preview'){
   res.setHeader('X-Frame-Options','SAMEORIGIN');
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'");
  }
  if(mode!=='thumbnail')res.setHeader('Content-Disposition',
   `${mode==='preview'?'inline':'attachment'}; filename*=UTF-8''${encodeURIComponent(file.name)}`);
  // Text and CSV must not be interpreted as HTML even with misleading content.
  res.type(mode==='preview'&&['text/plain','text/csv'].includes(file.mimeType)?
   'text/plain; charset=utf-8':file.mimeType);
  let bytes=0;
  const limit=new Transform({transform(chunk,encoding,callback){
   bytes+=chunk.length;
   if(bytes>file.maxBytes)return callback(Error('File exceeds download limit.'));
   callback(null,chunk);
  }});
  await pipeline(file.stream,limit,res);
 }catch(error){if(res.headersSent)res.destroy();else throw error;}
}
// Only members with a live personal session can create a video link.
// Google Drive remains private: no Google account permissions or OAuth tokens
// are ever put into a browser response.
function issueVideoLinks(req,res,scope,file,viewId,{playback,poster},preferCompatible=false){
 const id=encodeURIComponent(file.id),base='/api/resources/'+id;
 const view=encodeURIComponent(viewId);
 const relative=mode=>base+'/video-stream?scope='+scope+'&mode='+mode+'&view='+view;
 const localPath=asset=>base+'/video-local?scope='+scope+'&version='+file.md5Checksum+'&view='+view+'&asset='+asset;
 const compatible=Boolean(playback);
 const directWatchUrl=compatible?localPath('video'):relative('watch');
 const compatibility={compatible,prepareFirst:preferCompatible&&!compatible,
  ...(compatible&&poster?{posterUrl:localPath('poster')}: {})};
 if(!VIDEO_WORKER_AUTH_KEY)
  return res.json({watchUrl:directWatchUrl,downloadUrl:relative('download'),expiresAt:null,...compatibility});
 const options={scope,user:req.user,userAgent:req.get('user-agent')||'',secret:SESSION_KEY};
 const workerPath=VIDEO_WORKER_ORIGIN+'/video/'+id;
 const download=signTicket({...options,file,mode:'download'});
 const watch=compatible?null:signTicket({...options,file,mode:'watch'});
 res.json({
  watchUrl:watch?workerPath+'?mode=watch&ticket='+encodeURIComponent(watch.ticket):directWatchUrl,
  directWatchUrl,
  downloadUrl:workerPath+'?mode=download&ticket='+encodeURIComponent(download.ticket),
  expiresAt:watch?.expiresAt??null,...compatibility
 });
}
const requestVideoPreparation=createVideoPreparationQueue();
const videoViews=createVideoViewRegistry();
const localVideos=createLocalVideoStore();
const reapLocalVideos=()=>localVideos.reapAbandoned().catch(error=>console.error('Abandoned video cleanup failed:',error.code||error.name));
void reapLocalVideos();
const localViewStores=Object.fromEntries(Object.keys(resourceDrives).map(scope=>[scope,{
 deletePreparedVideoAssets:source=>localVideos.remove(scope,source)
}]));
let orphanPurgeAt=0;
async function purgeOldVideoAssets(){
 const now=Date.now();
 if(now<orphanPurgeAt)return;
 orphanPurgeAt=now+15*60_000;
 for(const [scope,drive] of Object.entries(resourceDrives)){
  if(!drive.enabled())continue;
  try{await drive.purgeStaleVideoAssets(videoViews.isActive,scope,now-videoViews.ORPHAN_AGE_MS);}
  catch(error){console.error('Stale video cleanup failed:',error.code||error.name);}
 }
}

function videoRoute(viewIdFrom,serve){
 return async(req,res)=>{
  const viewId=validViewId(viewIdFrom(req));
  if(!viewId)return res.status(400).json({error:'Invalid video view identifier.'});
  const {scope,drive}=resourceContext(req);
  const {source,preferCompatible}=await drive.videoSourceInfo(req.params.id);
  if(!isVideo(source))return res.status(415).json({error:'Video playback is unavailable for this file type.'});
  const key=await videoViews.remember(scope,localViewStores[scope],source,req.user.sid,viewId);
  return serve(req,res,{scope,drive,source,preferCompatible,key,viewId,assets:localVideos.get(scope,source)});
 };
}
app.get('/api/resources/:id/video-ticket',session,requireMember,videoRoute(req=>req.query.view,
 (req,res,{scope,source,viewId,assets,preferCompatible})=>{
  void purgeOldVideoAssets();
  issueVideoLinks(req,res,scope,source,viewId,assets,preferCompatible);
 }));

app.post('/api/resources/:id/video-compatible',session,requireMember,videoRoute(req=>req.body?.view_id,
 async(req,res,{scope,drive,source,key,viewId,assets})=>{
  if(assets.playback)return issueVideoLinks(req,res,scope,source,viewId,assets);
  if(!/^[a-f0-9]{32}$/.test(source.md5Checksum||''))return res.status(503).json({error:'Google Drive is still processing this video. Try again shortly.'});
  if(Number(source.size)>MAX_SOURCE_BYTES)return res.status(415).json({error:'This video is too large for automatic conversion. You can still download the original.'});
  const controller=new AbortController();
  const state=requestVideoPreparation(key,String(req.user.personId),
   async()=>{
    if(!videoViews.hasViewers(key))return;
    const storage=await localVideos.reserve(source.size);
    if(!videoViews.hasViewers(key))return;
    await drive.prepareVideoCopy(source,{
     ...storage,signal:controller.signal,publish:(localPath,extension,signal)=>localVideos.publish(scope,source,localPath,extension,signal)
    });
   },()=>videoViews.finishWork(key),controller.signal);
  if(state==='queued')videoViews.startWork(key,controller);
  if(state==='failed')return res.status(503).json({error:'The playable copy could not be prepared yet. Try again in a minute.'});
  if(state==='busy'||state==='limited')return res.status(429).set('Retry-After',state==='busy'?'20':'3600')
   .json({error:state==='busy'?'Video conversion is busy. Try again shortly.':'Too many conversions for this account. Try again in an hour.'});
  res.status(202).set('Retry-After','3').json({preparing:true});
 }));

app.post('/api/resources/:id/video-keepalive',session,requireMember,(req,res)=>{
 const {scope}=resourceContext(req),viewId=validViewId(req.body?.view_id);
 if(!viewId)return res.status(400).json({error:'Invalid video view identifier.'});
 if(!videoViews.keepAlive(scope,req.params.id,req.user.sid,viewId))return res.status(404).json({error:'Video preview expired.'});
 res.json({ok:true});
});
app.post('/api/resources/:id/video-close',session,requireMember,(req,res)=>{
 const {scope}=resourceContext(req),viewId=validViewId(req.body?.view_id);
 if(!viewId)return res.status(400).json({error:'Invalid video view identifier.'});
 videoViews.close(scope,req.params.id,req.user.sid,viewId);
 res.json({ok:true});
});

app.get('/api/resources/:id/video-local',session,requireMember,async(req,res,next)=>{try{
 const {scope,drive}=resourceContext(req);
 const {asset,version,view}=req.query;
 if(!['video','poster'].includes(asset)||typeof version!=='string'||!/^[a-f0-9]{32}$/.test(version)||!validViewId(view))
  return res.status(400).json({error:'Invalid video preview.'});
 const {source}=await drive.videoSourceInfo(req.params.id);
 if(!isVideo(source)||source.md5Checksum!==version||
  !videoViews.touch(scope,source.id,version,req.user.sid,view))
  return res.status(404).json({error:'This temporary video preview has expired.'});
 const assets=localVideos.get(scope,source);
 await sendLocalVideo(req,res,asset==='video'?assets.playback:assets.poster);
}catch(error){if(res.headersSent)res.destroy();else next(error);}});

app.get('/api/resources/:id/video-stream',session,requireMember,async(req,res,next)=>{try{
 const {scope,drive}=resourceContext(req);
 const mode=req.query.mode;
 if(!['watch','download'].includes(mode))return res.status(400).json({error:'Invalid video mode.'});
 const file=await drive.videoForTicket(req.params.id,mode);
 if(!isVideo(file))return res.status(415).json({error:'Video playback is unavailable for this file type.'});
 const generated=previewAssetSource(file.name);
 if(generated&&!videoViews.touch(scope,generated.id,generated.checksum,req.user.sid,req.query.view))
  return res.status(404).json({error:'This temporary video preview has expired.'});
 const controller=new AbortController();
 res.once('close',()=>controller.abort());
 const headers=new Headers();
 for(const name of ['range','if-range']){
  const value=req.get(name);
  if(value)headers.set(name,value);
 }
 const mediaRequest=new Request('https://portal.invalid/',{method:req.method,headers,signal:controller.signal});
 const accessToken=await drive.accessToken();
 const media=await serveVideo(mediaRequest,file.id,mode,{...file,accessToken});
 res.status(media.status).set(Object.fromEntries(media.headers));
 if(media.body)await pipeline(media.body,res);
 else res.end();
}catch(error){if(res.headersSent)res.destroy();else next(error);}});
// This endpoint accepts only authenticated Worker-to-portal requests. It
// rechecks the original portal session and Drive folder for every new range.
app.post('/api/internal/video-authorize',async(req,res)=>{
 const actual=Buffer.from(req.get('x-tmc-worker-secret')||'');
 if(!VIDEO_WORKER_AUTH_KEY||actual.length!==VIDEO_WORKER_AUTH_KEY.length||
  !crypto.timingSafeEqual(actual,VIDEO_WORKER_AUTH_KEY))
  return res.status(403).json({error:'Unauthorized video service.'});
 const claim=verifyTicket(req.body?.ticket,SESSION_KEY,req.body?.userAgent);
 if(!claim||req.body?.id!==claim.id||req.body?.mode!==claim.mode)
  return res.status(403).json({error:'Video link expired or invalid.'});
 await initDb();
 const {rows}=await pool.query(`SELECT s.id,p.id::text AS person_id,p.credential_version,p.portal_type,p.is_active,p.is_admin
  FROM portal_sessions s JOIN people p ON p.id=s.person_id
  WHERE s.id=$1 AND s.expires_at>NOW()`,[claim.sid]);
 const person=rows[0];
 if(!person||person.is_active===false||!sameId(person.person_id,claim.personId)||
  person.credential_version!==claim.version||person.portal_type!==claim.gateType||
  (claim.scope==='admin'&&!person.is_admin))
  return res.status(403).json({error:'Portal session expired or access revoked.'});
 const drive=resourceDrives[claim.scope];
 const file=await drive.videoForTicket(claim.id,claim.mode);
 if(!isVideo(file))return res.status(415).json({error:'Video no longer available.'});
 const accessToken=await drive.accessToken();
 res.json({accessToken,name:file.name,mimeType:file.mimeType,size:file.size});
});

app.get('/api/resources/:id/file',session,requireMember,(req,res)=>sendResourceStream(req,res,'download'));
app.get('/api/resources/:id/preview',session,requireMember,(req,res)=>sendResourceStream(req,res,'preview'));
app.get('/api/resources/:id/thumbnail',session,requireMember,(req,res)=>sendResourceStream(req,res,'thumbnail'));
app.post('/api/resources',session,requireMember,async(req,res,next)=>{try{
 const {scope,drive}=resourceContext(req);
 const policy=uploadPolicy(req.user);
 if(!policy)return res.status(403).json({error:'Upload access requires a member or leadership account.'});
 if(!req.is('application/octet-stream'))return res.status(415).json({error:'Select a file to upload.'});
 let name;
 try{name=decodeURIComponent(req.get('x-resource-name')||'');}
 catch{return res.status(400).json({error:'Invalid file name.'});}
 resourceUploadMetadata(name,policy.videoOnly);
 const length=req.get('content-length');
 if(length!==undefined)checkUploadSize(Number(length),policy.maxBytes);
 if(!drive.enabled())return res.status(503).json({error:'Member resources are not connected yet.'});
 const file=await withResourceUpload(req,res,policy.maxBytes,(filePath,signal)=>
  drive.upload({name,filePath,folder:req.query.folder,signal,...policy}));
 resourceRecency.invalidate(scope);
 if(newResourcePreviews.size<32)newResourcePreviews.set(scope+':'+file.id,{scope,id:file.id});
 await logResourceEvent(req.user,'resource_added',file.name,scope);
 if(scope==='member')try{
  await pool.query(`INSERT INTO hub_notices(person_id,kind,target_id,reason)
   SELECT id,'resource',$1,'added' FROM people WHERE id<>$2 AND ${activeAccountSql()}
   ON CONFLICT DO NOTHING`,[file.id,req.user.personId]);
 }catch(error){console.error('Resource notification could not be recorded:',error.code||error.name);}
 res.status(201).json({file});
}catch(error){if(!res.destroyed)next(error);}});
app.patch('/api/resources/:id',session,requireMember,requirePermission('resources'),async(req,res)=>{
 const {scope,drive}=resourceContext(req);
 const {previousName,...file}=await drive.rename(req.params.id,req.body?.name);
 await logResourceEvent(req.user,'resource_renamed',file.name,scope);
 res.json({file,previousName});
});
app.delete('/api/resources/:id',session,requireMember,requirePermission('resources'),async(req,res)=>{
 const {scope,drive}=resourceContext(req);
 const result=await drive.trash(req.params.id);
 resourceRecency.invalidate(scope);
 await logResourceEvent(req.user,'resource_trashed',result.previousName,scope);
 res.json({ok:true});
});
app.get('/api/donation-log',session,requireMember,requireAdmin,(req,res)=>res.json({url:'https://docs.google.com/spreadsheets/d/'+SPREADSHEET_ID+'/edit'}));
let donationChange=crypto.randomUUID();
app.get('/api/donation-sheet/status',session,requireMember,(req,res)=>res.json({change:donationChange}));
app.get('/api/donation-sheet',session,requireMember,async(req,res)=>{
 const start=req.query.start===undefined?1:Number(req.query.start);
 if(req.query.sheetId!==undefined&&!/^\d{1,12}$/.test(req.query.sheetId))return res.status(400).json({error:'Invalid donation log tab.'});
 const change=donationChange;res.json({...await donationSheet.read({sheetId:req.query.sheetId,start}),change});
});
app.patch('/api/donation-sheet',session,requireMember,async(req,res)=>{
 const result=await withTransaction(pool,async client=>{
  // Serializes portal edits across processes without storing any sheet content.
  await client.query('SELECT pg_advisory_xact_lock(214,2)');
  const actor=await client.query('SELECT id FROM people WHERE id=$1 AND credential_version=$2 AND portal_type=$3 AND is_active=TRUE AND password_hash IS NOT NULL FOR SHARE',[req.user.personId,req.user.version,req.user.gateType]);
  if(!actor.rowCount)throw problem('Your session ended. Sign in again.',401);
  let result;try{result=await donationSheet.update(req.body);}catch(error){donationChange=crypto.randomUUID();throw error;}
  donationChange=crypto.randomUUID();return {...result,change:donationChange};
 });
 res.json(result);
});
app.post('/api/notifications/read',session,requireMember,async(req,res)=>{
 await pool.query(`WITH task_reads AS (
  UPDATE notification_recipients SET read_at=NOW() WHERE person_id=$1 AND read_at IS NULL
 ), hub_reads AS (
  UPDATE hub_notices SET read_at=NOW() WHERE person_id=$1 AND read_at IS NULL
 ) INSERT INTO portal_announcement_reads(person_id,announcement_id,revision)
 SELECT $1,id,revision FROM portal_announcements WHERE NOT archived AND ($2 OR audience='all' OR audience=$3)
 ON CONFLICT (person_id,announcement_id) DO NOTHING`,[req.user.personId,req.user.level==='admin',req.user.gateType]);
 res.json({ok:true});
});
app.post('/api/notifications/:id/open',session,requireMember,async(req,res)=>{
 const id=safeId(req.params.id);
 if(!id)return res.status(400).json({error:'Invalid notification ID.'});
 const group=visibleGroup(req.user),self=personalProfileId(req.user);
 const {rows:[notice]}=await pool.query(`UPDATE notification_recipients r SET read_at=COALESCE(r.read_at,NOW())
  FROM task_notifications n JOIN tasks t ON t.id=n.task_id JOIN people p ON p.id=t.person_id
  WHERE r.notification_id=n.id AND n.id=$1 AND r.person_id=$2
   AND EXISTS(SELECT 1 FROM current_task_recipients valid WHERE valid.notification_id=n.id AND valid.person_id=$2)
   AND ($3::text IS NULL OR p.portal_type=$3 OR n.kind='unassigned')
  RETURNING n.task_id::text,t.person_id::text,t.status,t.deleted_at,p.portal_type,
   CASE WHEN t.status='completed' THEN json_build_object(
    'id',t.id::text,'person_id',t.person_id::text,'status',t.status,'title',t.title,'notes',t.notes,
    'completed_at',COALESCE(t.completed_at,t.created_at),'goal_count',t.goal_count,'progress_count',t.progress_count,
    'due_date',to_char(t.due_date,'YYYY-MM-DD'),'due_at',t.due_at,'repeat_days',t.repeat_days,'document_url',t.document_url,'owner',p.name) END AS completed_task`,[id,req.user.personId,group]);
 if(!notice)return res.status(404).json({error:'This notification is unavailable.'});
 const visible=!notice.deleted_at&&(group===null||notice.portal_type===group)&&(self===null||sameId(notice.person_id,self));
 res.json({id:notice.task_id,status:visible?notice.status:null,
  ...(visible?{personId:notice.person_id}:{}),
  ...(visible&&notice.completed_task?{completedTask:notice.completed_task}:{})});
});
registerMemberHub(app,{pool,session,requireMember,requireAdmin:requirePermission('members'),safeId,resourceContext,recordActivity,sendAssignmentNotice,signingKey:SESSION_KEY});
const access=(...keys)=>[session,requireMember,requirePermission(...keys)];
registerWebsiteManagement(app,{session,requireMember,requireAdmin:requirePermission('website'),previewAccess:requirePermission('campaigns','automations','automationEmail'),campaignAccess:requirePermission('campaigns')});
const posServices=registerPos(app,{pool,access,permissionWrite,config:squareConfig(process.env,SESSION_KEY),gmailConfig:gmailConfig(),plaidConfig:plaidConfig()});
registerCampaigns(app,{pool,access:access('campaigns'),adminWrite:permissionWrite('campaigns')});
registerCampaignUnsubscribe(app,{pool});
registerSubscribers(app,{pool,access:access('campaigns')});
registerWebsiteAnalytics(app,{pool,access:access('website')});
registerNewsletterSignup(app,{pool,key:SESSION_KEY,throttle,urlencoded:express.urlencoded({extended:false,limit:'1kb'})});
registerPublicEvents(app,{pool,key:SESSION_KEY,session,requireMember,safeId,throttle,restrictOrigin});
registerAutomations(app,{pool,access:access('automations','automationEmail'),adminWrite:permissionWrite('automations'),permissionWrite});
registerMembershipIntake(app,{pool,key:SESSION_KEY,ensureDatabase,throttle,session,requireMember,requireAdmin:requirePermission('members'),
 adminWrite:permissionWrite('members'),recordActivity,urlencoded:express.urlencoded({extended:false,limit:'1kb'})});
app.use('/api',(req,res)=>res.status(404).json({error:'API endpoint not found.'}));
app.get(['/roles','/roles/'],(req,res)=>{res.setHeader('Cache-Control','no-cache');res.sendFile('roles.html',{root:publicRoot});});
app.get(portalPagePath,(req,res)=>{res.setHeader('Cache-Control','no-cache');res.sendFile('index.html',{root:publicRoot});});
app.use((req,res)=>res.status(404).type('text').send('Not found.'));
app.use((err,req,res,next)=>{
 if(res.headersSent)return next(err);
 if(err.type==='entity.parse.failed')return res.status(400).json({error:'Invalid JSON request body.'});
 if(err.type==='entity.too.large')return res.status(413).json({error:'Request body too large.'});
 const status=[400,401,403,404,408,409,413,415,429,503].includes(err.status)?err.status:500;
 if(status===500)console.error('Request error:',err.code||err.name||'Error');
 res.status(status).json({error:status===500?'Something went wrong.':err.message});
});
if(require.main===module&&PREVIEW_SOCKET&&process.env.TMC_DEPLOYMENT_PREVIEW!=='true'){
 console.error('TMC_PREVIEW_SOCKET requires TMC_DEPLOYMENT_PREVIEW=true');process.exit(1);
}
if(require.main===module)initDb().then(()=>{
 const server=PREVIEW_SOCKET
  ?app.listen(PREVIEW_SOCKET,()=>console.log('TMC Portal listening on a Unix socket'))
  :app.listen(PORT,process.env.NODE_ENV==='production'?'127.0.0.1':'0.0.0.0',()=>console.log(`TMC Portal listening on ${PORT}`));
 server.requestTimeout=UPLOAD_TIMEOUT;
 serverMetrics.start();
 const stoppers=[
  startIntegrationMonitor(pool,integrationHealth),
  startGoogleCalendarSync(pool),
  startMembershipDelivery(pool,SESSION_KEY),
  startCampaignDelivery(pool),
  startNewsletterVerification(pool,SESSION_KEY),
  startPublicEventDelivery(pool,SESSION_KEY),
  startAutomations(pool)
 ];
 function poll(intervalMs,task,errorLabel,enabled=true,initialDelayMs=intervalMs){
  stoppers.push(startPollingWorker({intervalMs,initialDelayMs,task,errorLabel,enabled}));
 }
 poll(60_000,()=>syncMemoryReservation(),'Memory reservation failed:',Boolean(hostOwnerId),0);
 async function syncRegisterDonations(){
  // Claim with a short lease so slow Google Sheets HTTP calls never sit inside an open DB transaction.
  const sale=await withTransaction(pool,async db=>{
   const {rows:[row]}=await db.query(`WITH candidate AS (
     SELECT d.sale FROM pos_donation_sync d JOIN pos_sales s ON s.id=d.sale
     WHERE NOT s.sandbox AND d.revision<>s.revision AND d.retry_at<=now()
       AND (d.lease_until IS NULL OR d.lease_until<now())
     ORDER BY d.retry_at,s.id LIMIT 1 FOR UPDATE OF d SKIP LOCKED
    )
    UPDATE pos_donation_sync d SET lease_until=now()+interval '45 seconds',attempts=d.attempts+1
    FROM candidate c JOIN pos_sales s ON s.id=c.sale
    WHERE d.sale=c.sale
    RETURNING s.*,d.attempts AS sync_attempts,d.lease_until::text AS sync_lease`);
   return row||null;
  });
  if(!sale)return;
  try{
   await donationSheet.syncDonation(sale);
   await pool.query(
    'UPDATE pos_donation_sync SET revision=$2,attempts=0,last_error=NULL,retry_at=now(),lease_until=NULL WHERE sale=$1 AND lease_until=$3::timestamptz',
    [sale.id,sale.revision,sale.sync_lease]
   );
   donationChange=crypto.randomUUID();
  }catch(error){
   const delayMins=Math.min(60,2**Math.max(0,(sale.sync_attempts||1)-1));
   await pool.query(
    "UPDATE pos_donation_sync SET retry_at=now()+make_interval(mins=>$2),last_error=$3,lease_until=NULL WHERE sale=$1 AND lease_until=$4::timestamptz",
    [sale.id,delayMins,String(error.message||'Sync failed').slice(0,160),sale.sync_lease]
   );
   console.error('Register donation synchronization failed:',error.code||error.name);
  }
 }
 poll(15*60_000,async()=>{
  try{await finance.refreshFinance(pool,donationSheet);financialReviewState='ready';}
  catch(error){financialReviewState='failed';throw error;}
 },'Financial review failed:',liveDeployment(),15000);
 poll(30_000,()=>finance.acknowledgeDonation(pool),'Donation acknowledgment failed:',finance.acknowledgmentsEnabled(process.env));
 poll(5*60_000,async()=>{
  await responsibilities.runResponsibilities(pool);
  lastResponsibilityScan=Date.now();
 },'Assignment automation failed:',liveDeployment(),5000);
 poll(5000,syncRegisterDonations,'Register donation worker failed:',
  liveDeployment()&&Boolean(process.env.GOOGLE_SHEETS_CREDENTIALS_JSON),0);
 poll(20_000,()=>posServices.gmail.scan(),'Transfer email monitor failed:',Boolean(posServices.gmail));
 poll(5*60_000,()=>posServices.plaid.sync(),'Plaid sync failed:',Boolean(posServices.plaid));
 poll(5*60_000,()=>posServices.square.reconcileOpen(10),'Square reconciliation failed:',Boolean(posServices.square));
 if(liveDeployment()){
  stoppers.push(startDiscord(pool));
  void Promise.resolve().then(()=>baileysManager.start()).catch(error=>console.error('Linked-device startup failed:',error.code||error.name));
 }
 poll(30_000,()=>sendPendingEmails(pool),'Email worker failed:',emailAvailable(),2000);
 poll(30_000,()=>sendInactivityReminders(pool),'Inactivity reminders failed:',emailAvailable(),2000);
 let stopping=false;
 const warmCursor=new Map(),warmChecked=new Map(),warming=new Set();
 async function warmResource(key,drive,id){
  if(stopping||warming.has(key)||Date.now()<(warmChecked.get(key)||0))return;
  warming.add(key);
  let delay=20*60_000;
  try{await drive.warmPreview(id);}
  catch(error){if(error.status!==404){delay=2*60_000;console.error('Background resource preview failed:',error.code||error.name);}}
  finally{
   warming.delete(key);
   warmChecked.delete(key);warmChecked.set(key,Date.now()+delay);
   while(warmChecked.size>4096)warmChecked.delete(warmChecked.keys().next().value);
  }
 }
 poll(15_000,async()=>{
  if(!newResourcePreviews.size)return;
  const [key,job]=newResourcePreviews.entries().next().value;
  newResourcePreviews.delete(key);
  await warmResource(key,resourceDrives[job.scope],job.id);
 },'Upload preview failed:');
 async function warmResources(scope,drive){
  const {rows}=await pool.query(`SELECT file_id FROM portal_resource_seen WHERE scope=$1 AND present
   AND file_id>$2 ORDER BY file_id LIMIT 8`,[scope,warmCursor.get(scope)||'']);
  for(const row of rows){
   if(stopping)break;
   warmCursor.set(scope,row.file_id);
   await warmResource(scope+':'+row.file_id,drive,row.file_id);
  }
  if(rows.length<8)warmCursor.delete(scope);
 }
 // Prewarming is separate from discovery so slow downloads cannot delay
 // first-availability counts or the regular Drive scan.
 function scanDrives(work,label){
  return async()=>{
   for(const [scope,drive] of Object.entries(resourceDrives)){
    if(stopping)break;
    if(!drive.enabled())continue;
    try{await work(scope,drive);}
    catch(error){console.error(label,error.code||error.name);}
   }
  };
 }
 poll(60_000,scanDrives(warmResources,'Background resource warming failed:'));
 poll(5*60_000,scanDrives(scope=>resourceRecency.recentCount(scope),'Background resource scan failed:'),null,true,10_000);
 poll(60_000,async()=>{
  try{
   await advanceTaskCycles(pool);
   const push=pushAvailable();
   if(push||emailAvailable())await Promise.all([queueDeadlineReminders(pool),...(push?[queueEventReminders(pool)]:[])]);
  }catch(error){console.error('Notification reminder check failed:',error.code||error.name||'Error');}
  if(!stopping)await sendPendingPushes(pool);
 },'Reminder delivery failed:',true,5000);
 poll(15_000,()=>sendPendingPushes(pool),'Push delivery failed:',pushAvailable());
 const quarterHour=15*60_000;
 poll(quarterHour,purgeOldVideoAssets,'Stale video cleanup failed:');
 poll(quarterHour,reapLocalVideos,'Local video cleanup failed:');
 poll(quarterHour,()=>reapAbandonedUploads(),'Abandoned upload cleanup failed:',true,0);
 poll(quarterHour,()=>pool.query('DELETE FROM portal_sessions WHERE expires_at<=NOW()'),'Session cleanup failed:');
 poll(quarterHour,()=>pool.query("DELETE FROM tasks WHERE deleted_at < NOW()-INTERVAL '30 days'"),'Trash cleanup failed:');

 function shutdown(){
  if(stopping)return;
  stopping=true;
  for(const stop of stoppers)stop();
  serverMetrics.stop();
  memoryReservation.stop();
  const baileysStopped=Promise.resolve().then(()=>baileysManager.stop())
   .catch(error=>console.error('Linked-device shutdown failed:',error.code||error.name));
  const whatsappDrained=Promise.resolve().then(()=>whatsappService?.drain?.())
   .catch(error=>console.error('WhatsApp shutdown drain failed:',error.code||error.name));
  server.close(()=>Promise.all([baileysStopped,whatsappDrained]).then(()=>pool.end()).then(()=>process.exit(0)));
  setTimeout(()=>process.exit(1),25000).unref();
 }
 process.once('SIGTERM',shutdown);process.once('SIGINT',shutdown);
}).catch(error=>{console.error('Portal initialization failed:',error.code||error.name);process.exit(1);});
module.exports={app,RANKS,encodePassword,verifyPassword,sign,unsign,validRoles,sortedRoles,initializeDatabase};
