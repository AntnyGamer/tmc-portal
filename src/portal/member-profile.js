'use strict';
const crypto = require('node:crypto');
const qrcode = require('qrcode-generator');
const {problem, requiredId, field, choice, amount, canManage, requireManager, transaction, webUrl, isoDate} = require('./member-hub-common');

const schema = `
 CREATE TABLE IF NOT EXISTS hub_profiles (
  person_id BIGINT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  interests VARCHAR(400) NOT NULL DEFAULT '',
  skills VARCHAR(400) NOT NULL DEFAULT '',
  participation TEXT CHECK(participation IN ('in_person','remote','hybrid')),
  onboarding_steps TEXT[] NOT NULL DEFAULT '{}',
  onboarding_dismissed BOOLEAN NOT NULL DEFAULT FALSE,
  recognition_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  recognition_note VARCHAR(400) NOT NULL DEFAULT ''
 );
 CREATE TABLE IF NOT EXISTS hub_member_codes (
  person_id BIGINT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  membership_id VARCHAR(8) NOT NULL UNIQUE CHECK(length(membership_id)=8),
  referral_code VARCHAR(8) NOT NULL UNIQUE CHECK(length(referral_code)=8)
 );
 CREATE TABLE IF NOT EXISTS hub_recruitment_campaigns (
  id BIGSERIAL PRIMARY KEY,
  title VARCHAR(160) NOT NULL,
  reward VARCHAR(500) NOT NULL DEFAULT '',
  starts_on DATE NOT NULL,
  ends_on DATE NOT NULL CHECK(ends_on>=starts_on),
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  minimum_days INTEGER NOT NULL DEFAULT 0 CHECK(minimum_days BETWEEN 0 AND 3650),
  minimum_visits INTEGER NOT NULL DEFAULT 0 CHECK(minimum_visits BETWEEN 0 AND 3650)
 );
 CREATE TABLE IF NOT EXISTS hub_referrals (
  referred_id BIGINT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  referrer_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  campaign_id BIGINT REFERENCES hub_recruitment_campaigns(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('pending','approved','qualifying','rejected')),
  reviewed_by BIGINT REFERENCES people(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  rewarded_by BIGINT REFERENCES people(id) ON DELETE SET NULL,
  rewarded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  visit_days INTEGER NOT NULL DEFAULT 0 CHECK(visit_days>=0),
  last_visit_day DATE,
  CHECK(referred_id<>referrer_id)
 );
 CREATE INDEX IF NOT EXISTS hub_referrers ON hub_referrals(referrer_id,created_at DESC);
`;

const onboardingSteps = ['rules','resources','notifications','communication','participation'];
const codeAlphabet = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
const shortCodePattern = new RegExp('^[' + codeAlphabet + ']{8}$');

function shortCode() {
 return Array.from(crypto.randomBytes(8),byte => codeAlphabet[byte & 31]).join('');
}

async function codesFor(db, id) {
 const lookup = 'SELECT membership_id,referral_code FROM hub_member_codes WHERE person_id=$1';
 for (let attempt=0;attempt<8;attempt++) {
  const {rows:[existing]} = await db.query(lookup,[id]);
  if (existing) return existing;
  const {rows:[created]} = await db.query(`INSERT INTO hub_member_codes(person_id,membership_id,referral_code)
   VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING membership_id,referral_code`,[id,shortCode(),shortCode()]);
  if (created) return created;
 }
 throw problem('Membership codes are temporarily unavailable. Please try again.',503);
}

function referralCode(value) {
 if (typeof value!=='string' || value.length>50) return null;
 const short=value.toUpperCase().replace(/[\s-]/g,'');
 return shortCodePattern.test(short) ? short : null;
}

async function recordActivationReferral(db,id,value,optional=false) {
 const code=referralCode(value);
 if(!code){if(optional)return;throw problem('Enter a valid referral code.');}
 const {rowCount}=await db.query(`INSERT INTO hub_referrals(referred_id,referrer_id,status,visit_days,last_visit_day,campaign_id)
  SELECT applicant.id,sponsor.person_id,'approved',1,(NOW() AT TIME ZONE 'UTC')::date,
   (SELECT CASE WHEN COUNT(*)=1 THEN MIN(id) END FROM hub_recruitment_campaigns
    WHERE NOT archived AND CURRENT_DATE BETWEEN starts_on AND ends_on)
  FROM hub_member_codes sponsor JOIN people p ON p.id=sponsor.person_id
  JOIN people applicant ON applicant.id=$1 WHERE sponsor.referral_code=$2 AND p.is_active
   AND p.password_hash IS NOT NULL AND sponsor.person_id<>applicant.id
   AND COALESCE(applicant.member_since,applicant.created_at::date) BETWEEN CURRENT_DATE-90 AND CURRENT_DATE
   AND (p.email_address IS NULL OR applicant.email_address IS NULL OR lower(p.email_address)<>lower(applicant.email_address))
  ON CONFLICT DO NOTHING`,[id,code]);
 if(!rowCount&&!optional) throw problem('This referral code is ineligible or already recorded.',409);
}

function referralQR(link) {
 // QR byte mode at level M supports up to 2331 bytes. Keep sharing available
 // even if an unusually long configured application URL cannot be encoded.
 if(Buffer.byteLength(link)>2331)return null;
 const qr=qrcode(0,'M');
 qr.addData(link,'Byte');
 qr.make();
 const size=qr.getModuleCount();
 return Array.from({length:size},(_,row)=>Array.from({length:size},(_,col)=>qr.isDark(row,col)?'1':'0').join(''));
}

async function profileFor(db, id) {
 const lookup = 'SELECT * FROM hub_profiles WHERE person_id=$1';
 const {rows:[existing]} = await db.query(lookup, [id]);
 if (existing) return existing;
 const {rows:[created]} = await db.query('INSERT INTO hub_profiles(person_id) VALUES($1) ON CONFLICT DO NOTHING RETURNING *', [id]);
 return created ?? (await db.query(lookup, [id])).rows[0];
}

function cardSignature(key, data) {
 return crypto.createHmac('sha256', key).update('tmc-membership-card:' + data).digest('base64url');
}

function cardToken(key, person, profile, now = Date.now()) {
 // Valid through the same calendar date next year (UTC). February 29
 // renews through February 28 in a non-leap year; the token expires the next day.
 const anniversary = new Date(Math.floor(now / 86400000) * 86400000);
 const month = anniversary.getUTCMonth();
 anniversary.setUTCFullYear(anniversary.getUTCFullYear() + 1);
 if (anniversary.getUTCMonth() !== month) anniversary.setUTCDate(0);
 const expiration = Math.floor(+anniversary / 86400000) + 1;
 const payload = [profile.membership_id, person.credential_version, expiration].join('.');
 return payload + '.' + cardSignature(key, payload);
}

function verifyCard(key, token, now = Date.now()) {
 if (typeof token !== 'string' || token.length > 150) return null;
 const [id, version, expiration, signature, ...extra] = token.split('.');
 if (!shortCodePattern.test(id || '') || !/^\d{1,10}$/.test(version || '') || !/^\d{1,8}$/.test(expiration || '') ||
  Number(expiration) <= Math.floor(now / 86400000) || !/^[\w-]{43}$/.test(signature || '') || extra.length) return null;
 const expected = cardSignature(key, [id,version,expiration].join('.'));
 if (!crypto.timingSafeEqual(Buffer.from(expected),Buffer.from(signature))) return null;
 return {id, version:Number(version)};
}

const referralEligible = `p.is_active AND p.password_hash IS NOT NULL AND sponsor.is_active AND sponsor.password_hash IS NOT NULL
 AND (p.email_address IS NULL OR sponsor.email_address IS NULL OR lower(p.email_address)<>lower(sponsor.email_address))`;
const rewardDate = "r.created_at+c.minimum_days*INTERVAL '24 hours'";
const rewardReady = `COALESCE(c.reward<>'' AND r.status<>'rejected' AND ${referralEligible}
 AND ${rewardDate}<=NOW() AND r.visit_days>=c.minimum_visits,FALSE)`;

function contributionHistory(db,personId,limit){
 return db.query(`SELECT kind,title,at,minutes FROM (
  SELECT 'assignment' AS kind,title,COALESCE(completed_at,created_at) AS at,NULL::integer AS minutes
  FROM tasks WHERE person_id=$1 AND status='completed' AND deleted_at IS NULL
  UNION ALL
  SELECT 'assignment',title,ended_at,NULL FROM task_cycle_history WHERE person_id=$1 AND progress_count>=goal_count
  UNION ALL
  SELECT a.kind,a.title,COALESCE(p.attended_at,p.verified_at,p.updated_at),p.verified_minutes
  FROM hub_participation p JOIN hub_activities a ON a.id=p.item_id WHERE p.person_id=$1
   AND (p.attended_at IS NOT NULL OR p.verified_minutes IS NOT NULL)
  UNION ALL
  SELECT 'referral','Approved referral',created_at,NULL FROM hub_referrals WHERE referrer_id=$1 AND status<>'rejected'
 ) contributions ORDER BY at DESC,kind,title LIMIT $2`,[personId,limit]);
}
function membershipChanges(body){
 const rawDate=body?.member_since;
 const date=rawDate===undefined||rawDate===''?null:isoDate(rawDate,'membership start date');
 const recognition=Object.hasOwn(body||{},'recognition_note')?field(body.recognition_note,'a recognition note',400):null;
 if(!date&&recognition===null)throw problem('Enter a membership start date or recognition note.');
 if(date&&date>new Date().toISOString().slice(0,10))throw problem('The membership start date cannot be in the future.');
 return {date,recognition};
}
async function saveMembershipDetails(db,id,{date,recognition},actor,recordActivity){
 const {rows:[person]}=await db.query('UPDATE people SET member_since=COALESCE($2,member_since) WHERE id=$1 AND is_active RETURNING name',[id,date]);
 if(!person)throw problem('Active member not found.',404);
 if(recognition!==null)await db.query(`INSERT INTO hub_profiles(person_id,recognition_note) VALUES($1,$2)
  ON CONFLICT(person_id) DO UPDATE SET recognition_note=EXCLUDED.recognition_note`,[id,recognition]);
 await recordActivity(db,actor,'membership_profile_updated',person.name);
}
function registerMemberProfile(app, {pool, session, requireMember, requireAdmin, safeId, signingKey, recordActivity}) {
 const member = [session,requireMember];
 const manager = [...member,requireManager('membership')];
 app.get('/api/hub/admin/members/:id/overview', ...member,requireAdmin,async(req,res)=>{
  const id=requiredId(req.params.id,safeId);
  const {rows}=await contributionHistory(pool,id,8);
  res.json({history:rows});
 });
 app.get('/api/hub/profile', ...member, async (req,res) => {
  const personId = req.user.personId;
  const [profile, {rows:[person]}, {rows:history}] = await Promise.all([
   profileFor(pool,personId),
   pool.query(`SELECT p.name,to_char(p.member_since,'YYYY-MM-DD') AS member_since,p.other_label,p.portal_type,
    p.participation_mode,c.membership_id FROM people p LEFT JOIN hub_member_codes c ON c.person_id=p.id
    WHERE p.id=$1 AND p.is_active AND p.password_hash IS NOT NULL AND p.credential_version=$2`,[personId,req.user.version]),
   contributionHistory(pool,personId,100)
  ]);
  if (!person) throw problem('Please sign in again.',401);
  const {interests,skills,participation,onboarding_steps,onboarding_dismissed,recognition_enabled,recognition_note} = profile;
  const membership_id=person.other_label==='volunteer'?null:(person.membership_id ?? (await codesFor(pool,personId)).membership_id);
  res.json({person:{name:person.name,member_since:person.member_since,participation_mode:person.participation_mode,
   category:person.other_label || (person.portal_type === 'leadership' ? 'Leadership' : 'Member'), membership_id},
   profile:{interests,skills,participation,onboarding_steps,onboarding_dismissed,recognition_enabled,
    recognition_note:recognition_enabled?recognition_note:''}, history,
   canManage:canManage(req.user,'membership')});
 });
 app.patch('/api/hub/profile', ...member, async (req,res) => {
  const body = req.body || {};
  const updates = [];
  if (Object.hasOwn(body,'interests')) updates.push(['interests',field(body.interests,'interests',400)]);
  if (Object.hasOwn(body,'skills')) updates.push(['skills',field(body.skills,'skills',400)]);
  if (Object.hasOwn(body,'participation')) updates.push(['participation',body.participation === null ? null : choice(body.participation,['in_person','remote','hybrid'],'participation preference')]);
  if (Object.hasOwn(body,'onboarding_steps')) {
   if (!Array.isArray(body.onboarding_steps) || body.onboarding_steps.some(step => !onboardingSteps.includes(step))) throw problem('Invalid onboarding step.');
   updates.push(['onboarding_steps',[...new Set(body.onboarding_steps)]]);
  }
  for (const flag of ['onboarding_dismissed','recognition_enabled']) {
   if (!Object.hasOwn(body,flag)) continue;
   if (typeof body[flag] !== 'boolean') throw problem('Invalid profile setting.');
   updates.push([flag,body[flag]]);
  }
  if (!updates.length) throw problem('No profile changes were provided.');
  await transaction(pool,req.user,async (db,actor) => {
   // SQL identifiers come only from the validated field allowlist.
   const columns=updates.map(([name])=>name);
   const placeholders=columns.map((_,index)=>'$'+(index+2));
   const fields=columns.map(name=>name+'=EXCLUDED.'+name);
   await db.query('INSERT INTO hub_profiles(person_id,'+columns.join(',')+') VALUES($1,'+
    placeholders.join(',')+') ON CONFLICT(person_id) DO UPDATE SET '+fields.join(','),
    [actor.personId,...updates.map(([,value])=>value)]);
  });
  res.json({ok:true});
 });
 app.patch('/api/hub/onboarding/:step', ...member, async (req,res) => {
  const step=choice(req.params.step,onboardingSteps,'checklist item');
  const complete=req.body?.complete;
  if (typeof complete!=='boolean') throw problem('Choose a checklist status.');
  const steps=await transaction(pool,req.user,async (db,actor) => {
   const {rows:[profile]}=await db.query(`INSERT INTO hub_profiles(person_id,onboarding_steps)
    VALUES($1,CASE WHEN $3 THEN ARRAY[$2::text] ELSE '{}'::text[] END)
    ON CONFLICT(person_id) DO UPDATE SET onboarding_steps=CASE
     WHEN $3 THEN array_append(array_remove(hub_profiles.onboarding_steps,$2),$2)
     ELSE array_remove(hub_profiles.onboarding_steps,$2) END RETURNING onboarding_steps`,[actor.personId,step,complete]);
   return profile.onboarding_steps;
  });
  res.json({steps});
 });
 app.get('/api/hub/card', ...member, async (req,res) => {
  const {rows:[person]} = await pool.query(`SELECT p.name,p.credential_version,to_char(p.member_since,'YYYY-MM-DD') AS member_since,c.membership_id,
   CASE WHEN p.portal_type='leadership' THEN 'Leadership' ELSE COALESCE(p.other_label,'member') END AS category
   FROM people p LEFT JOIN hub_member_codes c ON c.person_id=p.id
   WHERE p.id=$1 AND p.is_active AND p.password_hash IS NOT NULL AND p.credential_version=$2`,[req.user.personId,req.user.version]);
  if (!person) throw problem('Please sign in again.',401);
  if (person.category==='volunteer') throw problem('Membership cards are available only to members and leadership.',403);
   const codes = person.membership_id ? person : await codesFor(pool,req.user.personId);
  const token = cardToken(signingKey,person,codes);
  const expiration = Number(token.split('.')[2]);
  res.json({name:person.name,member_since:person.member_since,category:person.category,membership_id:codes.membership_id,
   expires_on:new Date(expiration*86400000).toISOString().slice(0,10), verification:'/verify-membership?card=' + token});
 });
 app.get('/verify-membership', async (req,res) => {
  res.set('Cache-Control','no-store');
  const card = verifyCard(signingKey,req.query.card);
  if (!card) return res.status(404).type('text').send('This TMC membership card is invalid or expired.');
  const {rowCount} = await pool.query(`SELECT 1 FROM hub_member_codes h JOIN people p ON p.id=h.person_id
   WHERE h.membership_id=$1 AND p.credential_version=$2 AND p.is_active AND p.password_hash IS NOT NULL
    AND p.other_label IS DISTINCT FROM 'volunteer'`,[card.id,card.version]);
  if (!rowCount) return res.status(404).type('text').send('This TMC membership card is invalid or expired.');
  res.type('text').send('Verified active TMC membership.\nMembership ID: ' + card.id);
 });
 app.get('/api/hub/members', ...manager, async (req,res) => {
  const query = field(req.query.q,'a name',100,true);
  const {rows} = await pool.query(`SELECT p.id::text,p.name,to_char(p.member_since,'YYYY-MM-DD') AS member_since,
   COALESCE(h.recognition_note,'') AS recognition_note FROM people p LEFT JOIN hub_profiles h ON h.person_id=p.id
   WHERE p.is_active AND position(lower($1) in lower(p.name))>0 ORDER BY p.name LIMIT 20`,[query]);
  res.json({items:rows});
 });
 app.get('/api/hub/members/:id', ...manager, async(req,res)=>{
  const id=requiredId(req.params.id,safeId);
  const {rows:[item]}=await pool.query(`SELECT p.id::text,p.name,to_char(p.member_since,'YYYY-MM-DD') AS member_since,
   COALESCE(h.recognition_note,'') AS recognition_note FROM people p LEFT JOIN hub_profiles h ON h.person_id=p.id
   WHERE p.id=$1 AND p.is_active`,[id]);
  if(!item)throw problem('Active member not found.',404);
  res.json(item);
 });
 app.patch('/api/hub/members/:id', ...manager, async (req,res) => {
  const id = requiredId(req.params.id,safeId);
  const changes=membershipChanges(req.body);
  await transaction(pool,req.user,(db,actor)=>saveMembershipDetails(db,id,changes,actor,recordActivity),'membership');
  res.json({ok:true});
 });
 app.get('/api/hub/recruitment', ...member, async (req,res) => {
  const id = req.user.personId;
  const manages = canManage(req.user,'membership');
  const [codes, campaigns, referrals] = await Promise.all([
   codesFor(pool,id),
   pool.query(`SELECT id::text,title,reward,to_char(starts_on,'YYYY-MM-DD') AS starts_on,
    to_char(ends_on,'YYYY-MM-DD') AS ends_on,archived,minimum_days,minimum_visits FROM hub_recruitment_campaigns
    WHERE $1 OR (NOT archived AND CURRENT_DATE BETWEEN starts_on AND ends_on) ORDER BY id DESC LIMIT 50`,[manages]),
   pool.query(`SELECT r.created_at,CASE WHEN r.status='rejected' THEN 'rejected' ELSE 'approved' END AS status,r.rewarded_at,c.title AS campaign,
    ${rewardReady} AS reward_ready,CASE WHEN c.reward<>'' THEN ${rewardDate} END AS reward_eligible_at,
    r.visit_days,c.minimum_visits,
    CASE WHEN $2 THEN r.referred_id::text END AS referred_id,
    CASE WHEN $2 THEN to_char(r.created_at::date,'YYYY-MM-DD') END AS referral_date,
    CASE WHEN $2 THEN p.name END AS referred_name,
    CASE WHEN $2 THEN sponsor.name END AS referrer_name
    FROM hub_referrals r LEFT JOIN hub_recruitment_campaigns c ON c.id=r.campaign_id
    JOIN people p ON p.id=r.referred_id JOIN people sponsor ON sponsor.id=r.referrer_id
    WHERE r.referrer_id=$1 OR $2 ORDER BY r.created_at DESC LIMIT 100`,[id,manages])
  ]);
  let application = 'https://www.themoralcoalition.org/apply-to-join';
  try { application = webUrl(process.env.TMC_MEMBERSHIP_APPLICATION_URL, 'application link') || application; } catch {}
  const share = new URL(application);
  share.searchParams.set('ref',codes.referral_code);
  const link = share.href;
  const rows = manages ? referrals.rows : referrals.rows.map(({created_at,status,campaign,rewarded_at,reward_ready,reward_eligible_at,visit_days,minimum_visits}) =>
   ({created_at,status,campaign,...(rewarded_at?{rewarded_at}:{}),
    ...(reward_eligible_at?{reward_ready,reward_eligible_at,visit_days,minimum_visits}:{})}));
  res.json({code:codes.referral_code,link,qr:referralQR(link),campaigns:campaigns.rows,referrals:rows,canManage:manages,canDisqualify:req.user.level==='admin'});
 });
 app.patch('/api/hub/recruitment/referrals/:id', ...manager, async (req,res) => {
  const id = requiredId(req.params.id,safeId);
  const status = choice(req.body?.status,['approved','rejected'],'referral action');
  const campaign = req.body?.campaign_id == null ? null : requiredId(req.body.campaign_id,safeId);
  if((status==='approved')!==Boolean(campaign)) throw problem('Select a campaign or disqualify the referral.');
  await transaction(pool,req.user,async (db,actor) => {
   const {rows:[record]} = await db.query(`SELECT r.status,r.referrer_id::text,r.referred_id::text,r.campaign_id::text,r.rewarded_at,
    ${referralEligible} AS eligible
    FROM hub_referrals r JOIN people p ON p.id=r.referred_id JOIN people sponsor ON sponsor.id=r.referrer_id
    WHERE r.referred_id=$1 FOR UPDATE OF r`,[id]);
   if (!record) throw problem('Referral not found.',404);
   if(status==='rejected'){
    if(actor.level!=='admin') throw problem('Only administrators can disqualify referrals.',403);
    if(record.status==='rejected') return;
   }else{
    if([record.referrer_id,record.referred_id].includes(actor.personId)) throw problem('Another reviewer must assign your campaign.',403);
    if(record.status==='rejected'||record.rewarded_at||!record.eligible) throw problem('This referral cannot be assigned a campaign.',409);
    if(record.campaign_id===campaign) return;
    if(record.campaign_id) throw problem('This referral already has a campaign.',409);
    const {rowCount}=await db.query(`SELECT 1 FROM hub_recruitment_campaigns c JOIN hub_referrals r ON r.referred_id=$2
     WHERE c.id=$1 AND r.created_at::date BETWEEN c.starts_on AND c.ends_on FOR SHARE OF c`,[campaign,id]);
    if(!rowCount) throw problem('This campaign did not cover the referral date.',409);
   }
   await db.query('UPDATE hub_referrals SET status=$2,reviewed_by=$3,reviewed_at=NOW(),campaign_id=COALESCE(campaign_id,$4) WHERE referred_id=$1',[id,status,actor.personId,campaign]);
   await recordActivity(db,actor,'referral_reviewed','Recruitment referral',status);
  },'membership');
  res.json({ok:true});
 });
 app.post('/api/hub/recruitment/referrals/:id/reward', ...manager, async (req,res) => {
  const id = requiredId(req.params.id,safeId);
  await transaction(pool,req.user,async (db,actor) => {
   const {rows:[referral]} = await db.query(`SELECT referrer_id::text,referred_id::text,rewarded_at
    FROM hub_referrals WHERE referred_id=$1 FOR UPDATE`,[id]);
   if (!referral) throw problem('Referral not found.',404);
   if ([referral.referrer_id,referral.referred_id].includes(actor.personId)) throw problem('Another reviewer must record your reward.',403);
   if (referral.rewarded_at) return;
   const {rowCount}=await db.query(`SELECT 1 FROM hub_referrals r
    JOIN people p ON p.id=r.referred_id JOIN people sponsor ON sponsor.id=r.referrer_id
    JOIN hub_recruitment_campaigns c ON c.id=r.campaign_id
    WHERE r.referred_id=$1 AND ${rewardReady} FOR SHARE OF c,p,sponsor`,[id]);
   if (!rowCount) throw problem('This referral does not qualify for a campaign reward.',409);
   await db.query('UPDATE hub_referrals SET rewarded_at=NOW(),rewarded_by=$2 WHERE referred_id=$1',[id,actor.personId]);
   await recordActivity(db,actor,'referral_rewarded','Recruitment reward');
  },'membership');
  res.json({ok:true});
 });
 async function saveCampaign(req,res) {
  const body = req.body || {};
  const id = req.params.id === undefined ? null : requiredId(req.params.id,safeId);
  const title = field(body.title,'a campaign name',160,true);
  const reward = field(body.reward,'reward criteria',500);
  const starts = isoDate(body.starts_on,'start date');
  const ends = isoDate(body.ends_on,'end date');
  const days=amount(body.minimum_days,3650,'minimum membership days',0);
  const visits=amount(body.minimum_visits,3650,'minimum visit days',0);
  if (ends < starts) throw problem('The campaign must end on or after its start date.');
  await transaction(pool,req.user,async (db,actor) => {
   const values = [title,reward,starts,ends,body.archived === true,days,visits];
   const result = id ? await db.query(`UPDATE hub_recruitment_campaigns SET title=$1,reward=$2,
    starts_on=$3,ends_on=$4,archived=$5,minimum_days=COALESCE($6,minimum_days),minimum_visits=COALESCE($7,minimum_visits) WHERE id=$8`,[...values,id]) :
    await db.query('INSERT INTO hub_recruitment_campaigns(title,reward,starts_on,ends_on,archived,minimum_days,minimum_visits) VALUES($1,$2,$3,$4,$5,COALESCE($6,0),COALESCE($7,0))',values);
   if (!result.rowCount) throw problem('Campaign not found.',404);
   await recordActivity(db,actor,'campaign_saved',title);
  },'membership');
  res.status(id ? 200 : 201).json({ok:true});
 }
 app.post('/api/hub/recruitment/campaigns', ...manager, saveCampaign);
 app.patch('/api/hub/recruitment/campaigns/:id', ...manager, saveCampaign);
}

module.exports = {schema,registerMemberProfile,cardToken,verifyCard,onboardingSteps,recordActivationReferral,membershipChanges,saveMembershipDetails};
