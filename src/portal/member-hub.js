'use strict';
const {overview}=require('./responsibilities');
const {allowed}=require('./permissions');
const {schema:activitiesSchema, registerActivities, listActivities, queueEventReminders,pendingEventRecap} = require('./member-activities');
const {schema:profileSchema, registerMemberProfile,onboardingSteps} = require('./member-profile');
const {schema:engagementSchema, registerEngagement} = require('./member-engagement');
const {registerCalendar} = require('./member-calendar');
const {schema:googleCalendarSchema,calendarSyncStatus} = require('./google-calendar-sync');
const {problem, requiredId, transaction, canManage} = require('./member-hub-common');
const {settings:membershipIntakeSettings} = require('./membership-intake');

const schema = activitiesSchema + googleCalendarSchema + profileSchema + engagementSchema + `
 CREATE TABLE IF NOT EXISTS hub_resource_shortcuts (
  person_id BIGINT REFERENCES people(id) ON DELETE CASCADE,
  scope TEXT CHECK(scope IN ('member','admin')),
  file_id VARCHAR(120),
  favorited_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(person_id,scope,file_id)
 );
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
  const [upcoming,opportunities,{rows:[onboarding]},recap,pendingApplicationCount,attention] = await Promise.all([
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
    : null,overview(pool,user)
  ]);
  // Keep the event list compact. Only the featured event needs a venue and introduction.
  const events=upcoming.map(({id,title,mode,starts_at,deadline,event_tag,response})=>({id,title,mode,starts_at,deadline,event_tag,response}));
  const first=upcoming[0];
  const nextEvent=first&&{id:first.id,ends_at:first.ends_at,location:first.location,summary:first.summary};
  res.json({events,nextEvent,opportunities,...(attention.length?{attention}:{}),...(recap?{recap}:{}),onboarding:Boolean(onboarding?.show),onboardingCompleted:onboarding?.completed??0,
   ...(pendingApplicationCount!==null?{pendingApplicationCount}:{})});
 });
 app.get('/api/hub/notices', ...member, async (req,res) => {
  const before = req.query.before === undefined ? null : requiredId(req.query.before,safeId);
  const {rows} = await pool.query(`SELECT n.id::text,n.kind,n.reason,n.created_at,n.read_at,
   CASE WHEN n.kind='integration' THEN n.target_id END AS integration_name,COALESCE(j.content,CASE WHEN n.reason='weekly' AND
    (($4 AND NULLIF(n.summary->>'tasks','') IS NOT NULL) OR ($5 AND NULLIF(n.summary->>'events','') IS NOT NULL)) THEN
    concat_ws(' · ','Weekly review',CASE WHEN $4 THEN NULLIF(n.summary->>'tasks','') END,
     CASE WHEN $5 THEN NULLIF(n.summary->>'events','') END) END) AS automation_message
   FROM hub_notices n LEFT JOIN website_automation_job j ON n.kind='automation' AND n.target_id=j.id::text AND j.recipient=n.person_id
   WHERE n.person_id=$1 AND ($2::bigint IS NULL OR n.id<$2) AND ($3 OR n.kind<>'integration') ORDER BY n.id DESC LIMIT 16`,[req.user.personId,before,req.user.level==='admin',allowed(req.user,'assignments'),canManage(req.user,'events')]);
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
  if (!drive.enabled()) return res.json({favorites:[]});
  const page=req.query.offset ?? '0';
  if (typeof page !== 'string' || !/^(0|8|16|24|32|40|48)$/.test(page)) throw problem('Invalid favorites page.');
  const offset=Number(page);
  const {rows} = await pool.query(`SELECT file_id FROM hub_resource_shortcuts
   WHERE person_id=$1 AND scope=$2 AND favorited_at IS NOT NULL ORDER BY favorited_at DESC,file_id LIMIT 9 OFFSET $3`,[req.user.personId,scope,offset]);
  const paths = new Map();
  const items = {favorites:[],...(rows.length>8?{nextOffset:offset+8}:{})};
  const pageRows=rows.slice(0,8);
  for (let index=0;index<pageRows.length;index+=4) {
   const files=await Promise.all(pageRows.slice(index,index+4).map(async ({file_id})=>{
    try { return (await drive.locate(file_id,paths)).file; }
    catch(error) { if(error.status!==404)throw error; }
   }));
   items.favorites.push(...files.filter(Boolean));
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
  if (typeof body.favorite !== 'boolean') throw problem('Choose a resource action.');
  if (!drive.enabled()) throw problem('This resource is unavailable.',404);
  if (body.favorite) await drive.locate(id);
  else if (!/^[A-Za-z0-9_-]{10,120}$/.test(id)) throw problem('Invalid resource ID.');
  await transaction(pool,req.user,async (db,actor) => {
   if (scope === 'admin' && actor.level !== 'admin') throw problem('Administrator access required.',403);
   await db.query('SELECT pg_advisory_xact_lock(216,hashtext($1))',[actor.personId]);
   if (body.favorite) {
    await db.query(`INSERT INTO hub_resource_shortcuts(person_id,scope,file_id,favorited_at)
     VALUES($1,$2,$3,NOW()) ON CONFLICT(person_id,scope,file_id) DO UPDATE SET favorited_at=EXCLUDED.favorited_at`,[actor.personId,scope,id]);
    const {rows:[result]} = await db.query(`SELECT COUNT(*)::int AS count FROM hub_resource_shortcuts
     WHERE person_id=$1 AND scope=$2 AND favorited_at IS NOT NULL`,[actor.personId,scope]);
    if (result.count > 50) throw problem('Remove a favorite before saving another.',409);
   } else await db.query('DELETE FROM hub_resource_shortcuts WHERE person_id=$1 AND scope=$2 AND file_id=$3',[actor.personId,scope,id]);
  });
  res.json({ok:true});
 });
}

module.exports = {schema,registerMemberHub,queueEventReminders};
