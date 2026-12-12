'use strict';
const {allowed}=require('./permissions');
const {schema:activitiesSchema, registerActivities, listActivities, queueEventReminders,pendingEventRecap} = require('./member-activities');
const {schema:profileSchema, registerMemberProfile,onboardingSteps} = require('./member-profile');
const {schema:engagementSchema, registerEngagement} = require('./member-engagement');
const {registerCalendar} = require('./member-calendar');
const {schema:googleCalendarSchema,calendarSyncStatus} = require('./google-calendar-sync');
const {problem, requiredId, transaction} = require('./member-hub-common');
const {settings:membershipIntakeSettings} = require('./membership-intake');

const schema = activitiesSchema + googleCalendarSchema + profileSchema + engagementSchema + `
 CREATE TABLE IF NOT EXISTS hub_resource_shortcuts (
  person_id BIGINT REFERENCES people(id) ON DELETE CASCADE,
  scope TEXT CHECK(scope IN ('member','admin')),
  file_id VARCHAR(120),
  viewed_at TIMESTAMPTZ,
  favorited_at TIMESTAMPTZ,
  PRIMARY KEY(person_id,scope,file_id)
 );
 CREATE INDEX IF NOT EXISTS hub_resource_viewed ON hub_resource_shortcuts(person_id,viewed_at DESC) WHERE viewed_at IS NOT NULL;
 CREATE INDEX IF NOT EXISTS hub_resource_favorites ON hub_resource_shortcuts(person_id,favorited_at DESC) WHERE favorited_at IS NOT NULL;
`;

function registerMemberHub(app, dependencies) {
 const {pool,session,requireMember,safeId,resourceContext} = dependencies;
 const member = [session,requireMember];
 app.get('/api/hub/calendar-sync', ...member, async (req,res) => {
  if(req.user.level!=='admin') throw problem('Administrator access required.',403);
  res.json(await calendarSyncStatus(pool));
 });
 registerActivities(app,dependencies);
 registerMemberProfile(app,dependencies);
 registerCalendar(app,dependencies);
 registerEngagement(app,dependencies);
 app.get('/api/hub/dashboard', ...member, async (req,res) => {
  const user = req.user;
  const now = new Date();
  const [events,opportunities,{rows:[onboarding]},recap,pendingApplicationCount] = await Promise.all([
   listActivities(pool,user,'event',{start:now,limit:3,summary:true}),
   listActivities(pool,user,'opportunity',{start:now,limit:3,summary:true}),
   pool.query(`WITH visit AS (
     UPDATE hub_referrals SET visit_days=visit_days+1,last_visit_day=(NOW() AT TIME ZONE 'UTC')::date
     WHERE referred_id=$1 AND status<>'rejected' AND (last_visit_day IS NULL OR last_visit_day<(NOW() AT TIME ZONE 'UTC')::date)
    ) SELECT COALESCE(p.member_since>=CURRENT_DATE-30 AND NOT COALESCE(h.onboarding_dismissed,FALSE)
    AND COALESCE(cardinality(h.onboarding_steps),0)<$2,FALSE) AS show,
    COALESCE(cardinality(h.onboarding_steps),0) AS completed
    FROM people p LEFT JOIN hub_profiles h ON h.person_id=p.id WHERE p.id=$1`,[user.personId,onboardingSteps.length]),
   pendingEventRecap(pool,user),
   allowed(user,'members')&&membershipIntakeSettings().review
    ? pool.query("SELECT count(*)::int AS count FROM membership_applications WHERE status='pending'").then(({rows:[row]})=>row.count)
    : null
  ]);
  res.json({events,opportunities,...(recap?{recap}:{}),onboarding:Boolean(onboarding?.show),onboardingCompleted:onboarding?.completed??0,
   ...(pendingApplicationCount!==null?{pendingApplicationCount}:{})});
 });
 app.get('/api/hub/notices', ...member, async (req,res) => {
  const before = req.query.before === undefined ? null : requiredId(req.query.before,safeId);
  const {rows} = await pool.query(`SELECT n.id::text,n.kind,n.reason,n.created_at,n.read_at,
   CASE WHEN n.kind='integration' THEN n.target_id END AS integration_name,j.content AS automation_message
   FROM hub_notices n LEFT JOIN website_automation_job j ON n.kind='automation' AND n.target_id=j.id::text AND j.recipient=n.person_id
   WHERE n.person_id=$1 AND ($2::bigint IS NULL OR n.id<$2) AND ($3 OR n.kind<>'integration') ORDER BY n.id DESC LIMIT 16`,[req.user.personId,before,req.user.level==='admin']);
  res.json({items:rows.slice(0,15),nextCursor:rows.length>15?rows[14].id:null});
 });
 app.post('/api/hub/notices/:id/open', ...member, async (req,res) => {
  const id = requiredId(req.params.id,safeId);
  const {rows:[item]} = await pool.query(`UPDATE hub_notices SET read_at=COALESCE(read_at,NOW())
   WHERE id=$1 AND person_id=$2 AND ($3 OR kind<>'integration') RETURNING kind,target_id,reason`,[id,req.user.personId,req.user.level==='admin']);
  if (!item) throw problem('This notification is unavailable.',404);
  res.json({kind:item.kind,id:item.target_id,reason:item.reason});
 });
 app.get('/api/hub/resources', ...member, async (req,res) => {
  const {scope,drive} = resourceContext(req);
  if (!drive.enabled()) return res.json({favorites:[],recent:[]});
  const page=req.query.offset ?? '0';
  if (typeof page !== 'string' || !/^(0|8|16|24|32|40|48)$/.test(page)) throw problem('Invalid favorites page.');
  const offset=Number(page);
  const {rows:storedRows} = await pool.query(`(SELECT file_id,'favorites' AS section,favorited_at AS at FROM hub_resource_shortcuts
   WHERE person_id=$1 AND scope=$2 AND favorited_at IS NOT NULL ORDER BY favorited_at DESC,file_id LIMIT 9 OFFSET $3)
   UNION ALL
   (SELECT file_id,'recent',viewed_at AS at FROM hub_resource_shortcuts
   WHERE person_id=$1 AND scope=$2 AND viewed_at IS NOT NULL AND $3=0 ORDER BY viewed_at DESC,file_id LIMIT 8)
   ORDER BY at DESC,file_id`,[req.user.personId,scope,offset]);
  const favorites=[],recent=[];
  for(const row of storedRows)(row.section==='favorites'?favorites:recent).push(row);
  const rows = [...favorites.slice(0,8),...recent];
  const checked = new Map();
  const paths = new Map();
  const items = {favorites:[],recent:[],...(favorites.length>8?{nextOffset:offset+8}:{})};
  // A favorite may also be recent. Schedule each file only once, with up to
  // four concurrent Google lookups; preserve each section's original order.
  const ids = [...new Set(rows.map(row=>row.file_id))];
  for (let index=0;index<ids.length;index+=4) {
   await Promise.all(ids.slice(index,index+4).map(async id=>{
    try { checked.set(id,await drive.locate(id,paths)); }
    catch(error) { if(error.status!==404)throw error; }
   }));
  }
  for (const row of rows) {
   const result = checked.get(row.file_id);
   if (result) items[row.section].push(result.file);
  }
  res.json(items);
 });
 app.get('/api/hub/resources/:id/location', ...member, async (req,res) => {
  const {drive} = resourceContext(req);
  if (!drive.enabled()) throw problem('This resource is unavailable.',404);
  const item = await drive.locate(req.params.id);
  res.json(item);
 });
 app.patch('/api/hub/resources/:id', ...member, async (req,res) => {
  const {scope,drive} = resourceContext(req);
  const id = req.params.id;
  const body = req.body || {};
  if ((Object.hasOwn(body,'viewed') && typeof body.viewed !== 'boolean') ||
      (Object.hasOwn(body,'favorite') && typeof body.favorite !== 'boolean') ||
      (body.viewed !== true && typeof body.favorite !== 'boolean')) throw problem('Choose a resource action.');
  if (!drive.enabled()) throw problem('This resource is unavailable.',404);
  if (body.favorite !== false || body.viewed === true) await drive.locate(id);
  else if (!/^[A-Za-z0-9_-]{10,120}$/.test(id)) throw problem('Invalid resource ID.');
  await transaction(pool,req.user,async (db,actor) => {
   if (scope === 'admin' && actor.level !== 'admin') throw problem('Administrator access required.',403);
   await db.query('SELECT pg_advisory_xact_lock(216,hashtext($1))',[actor.personId]);
   await db.query(`INSERT INTO hub_resource_shortcuts(person_id,scope,file_id,viewed_at,favorited_at)
    VALUES($1,$2,$3,CASE WHEN $4 THEN NOW() END,CASE WHEN $5 THEN NOW() END)
    ON CONFLICT(person_id,scope,file_id) DO UPDATE SET
    viewed_at=COALESCE(EXCLUDED.viewed_at,hub_resource_shortcuts.viewed_at),
    favorited_at=CASE WHEN $5 IS NULL THEN hub_resource_shortcuts.favorited_at ELSE EXCLUDED.favorited_at END`,
   [actor.personId,scope,id,body.viewed === true,body.favorite ?? null]);
   if (body.viewed === true || body.favorite === false) await db.query(`DELETE FROM hub_resource_shortcuts WHERE person_id=$1 AND scope=$2
    AND favorited_at IS NULL AND (viewed_at IS NULL OR file_id IN (
     SELECT file_id FROM hub_resource_shortcuts WHERE person_id=$1 AND scope=$2 AND viewed_at IS NOT NULL
     AND favorited_at IS NULL ORDER BY viewed_at DESC,file_id OFFSET 30))`,[actor.personId,scope]);
   if (body.favorite === true) {
    const {rows:[result]} = await db.query(`SELECT COUNT(*)::int AS count FROM hub_resource_shortcuts
     WHERE person_id=$1 AND scope=$2 AND favorited_at IS NOT NULL`,[actor.personId,scope]);
    if (result.count > 50) throw problem('Remove a favorite before saving another.',409);
   }
  });
  res.json({ok:true});
 });
}

module.exports = {schema,registerMemberHub,queueEventReminders};
