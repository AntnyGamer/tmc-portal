'use strict';
const builtins=require('./builtin-automations');
const {activeAccountSql,permissionSql}=require('./permissions');
const {problem, requiredId, field, choice, amount, webUrl, canManage, requireManager, transaction, zonedInstant, isoDate,
 publicCalendarFeed, managerRoles} = require('./member-hub-common');
const {schema:publicRegistrationSchema}=require('./public-event-registration');

const DAILY_OPPORTUNITY_LIMIT = 10;

const schema = `
 CREATE TABLE IF NOT EXISTS hub_activities (
  id BIGSERIAL PRIMARY KEY,
  kind TEXT NOT NULL CHECK(kind IN ('event','opportunity')),
  title VARCHAR(180) NOT NULL,
  description VARCHAR(3000) NOT NULL,
  audience TEXT NOT NULL CHECK(audience IN ('all','leadership','other')),
  mode TEXT NOT NULL CHECK(mode IN ('in_person','remote','hybrid')),
  location VARCHAR(300) NOT NULL DEFAULT '',
  meeting_url VARCHAR(2000) NOT NULL DEFAULT '',
  time_zone VARCHAR(80) NOT NULL,
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  deadline TIMESTAMPTZ,
  capacity INTEGER CHECK(capacity BETWEEN 1 AND 10000),
  approval_required BOOLEAN NOT NULL DEFAULT FALSE,
  make_assignment BOOLEAN NOT NULL DEFAULT FALSE,
  published BOOLEAN NOT NULL DEFAULT FALSE,
  archived_at TIMESTAMPTZ,
  revision INTEGER NOT NULL DEFAULT 1,
  schedule_revision INTEGER NOT NULL DEFAULT 1,
  creator_id BIGINT REFERENCES people(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  photo_data TEXT NOT NULL DEFAULT '',
  recap_description VARCHAR(120) NOT NULL DEFAULT '',
  recap_dismissed BOOLEAN NOT NULL DEFAULT FALSE,
  recap_photo_data TEXT NOT NULL DEFAULT '',
  event_tag TEXT,
  review_status TEXT NOT NULL DEFAULT 'approved' CHECK(review_status IN ('approved','pending','denied')),
  registration_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  registration_required BOOLEAN NOT NULL DEFAULT FALSE,
  registration_deadline TIMESTAMPTZ,
  CHECK ((kind='event' AND starts_at IS NOT NULL AND (ends_at IS NULL OR ends_at>starts_at))
    OR kind='opportunity'),
  CHECK (NOT published OR (kind='event' AND audience='all')),
  CHECK (event_tag IS NULL OR (event_tag IN ('tmc_hosted','outside_event','member_hosted') AND kind='event'))
 );
 ALTER TABLE hub_activities ADD COLUMN IF NOT EXISTS staff_required INTEGER CHECK(staff_required BETWEEN 1 AND 10000);
 CREATE TABLE IF NOT EXISTS hub_event_recap_snoozes (
  item_id BIGINT REFERENCES hub_activities(id) ON DELETE CASCADE,
  person_id BIGINT REFERENCES people(id) ON DELETE CASCADE,
  remind_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(item_id,person_id)
 );
 CREATE TABLE IF NOT EXISTS hub_calendar_withdrawals (
  item_id BIGINT PRIMARY KEY REFERENCES hub_activities(id) ON DELETE CASCADE,
  starts_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ,
  withdrawn_at TIMESTAMPTZ NOT NULL,
  revision INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS hub_activity_schedule ON hub_activities(kind,COALESCE(starts_at,deadline),id)
  WHERE archived_at IS NULL;
 CREATE INDEX IF NOT EXISTS hub_opportunity_submissions ON hub_activities(creator_id,created_at DESC) WHERE kind='opportunity';
 CREATE TABLE IF NOT EXISTS hub_participation (
  item_id BIGINT REFERENCES hub_activities(id) ON DELETE CASCADE,
  person_id BIGINT REFERENCES people(id) ON DELETE CASCADE,
  response TEXT NOT NULL CHECK(response IN ('going','maybe','declined','pending','approved','withdrawn','denied')),
  attended_at TIMESTAMPTZ,
  verified_minutes INTEGER CHECK(verified_minutes BETWEEN 0 AND 60000),
  verified_at TIMESTAMPTZ,
  task_id BIGINT REFERENCES tasks(id) ON DELETE SET NULL,
  decision_revision INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(item_id,person_id)
 );
 ALTER TABLE hub_participation ADD COLUMN IF NOT EXISTS staff BOOLEAN NOT NULL DEFAULT FALSE;
 CREATE INDEX IF NOT EXISTS hub_participation_person ON hub_participation(person_id,item_id);
 CREATE TABLE IF NOT EXISTS hub_notices (
  id BIGSERIAL PRIMARY KEY,
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK(kind IN ('event','opportunity','resource','integration','automation')),
  target_id VARCHAR(160) NOT NULL,
  reason VARCHAR(80) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  read_at TIMESTAMPTZ,
  UNIQUE(person_id,kind,target_id,reason)
 );
 CREATE INDEX IF NOT EXISTS hub_notices_person ON hub_notices(person_id,id DESC);
 CREATE INDEX IF NOT EXISTS hub_notices_unread ON hub_notices(person_id) WHERE read_at IS NULL;
 ${publicRegistrationSchema}
`;

function eventPhoto(value) {
 if (value == null || value === '') return '';
 if (typeof value !== 'string' || value.length > 400000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) throw problem('Invalid event photo. Choose a smaller image.');
 const photo=Buffer.from(value,'base64');
 if (photo.length<16 || photo[0]!==255 || photo[1]!==216 || photo.at(-2)!==255 || photo.at(-1)!==217 || photo.toString('base64')!==value || !boundedJpeg(photo))
  throw problem('Choose a valid JPEG event photo up to 1000 pixels on each side.');
 return value;
}

// Validate JPEG segment framing and dimensions without a native image dependency.
function boundedJpeg(photo) {
 let frame=false;
 for(let offset=2;offset+4<photo.length;){
  if(photo[offset++]!==255)return false;
  while(photo[offset]===255)offset++;
  const marker=photo[offset++];
  if(offset+2>photo.length)return false;
  const length=photo.readUInt16BE(offset);
  if(length<2||offset+length>photo.length-2)return false;
  if(marker===0xc0||marker===0xc2){
   if(frame||length<8||photo[offset+2]!==8)return false;
   const height=photo.readUInt16BE(offset+3),width=photo.readUInt16BE(offset+5);
   if(!width||!height||width>1000||height>1000)return false;
   frame=true;
  }
  if(marker===0xda)return frame&&offset+length<photo.length-2;
  offset+=length;
 }
 return false;
}

function activityInput(body, kind) {
 const isEvent = kind === 'event';
 const {time_zone: zone, occurrence} = body;
 const title = field(body.title, 'a title', 180, true);
 const description = field(body.description, 'a description', 3000, true);
 const audience = choice(body.audience, ['all','leadership','other'], 'audience');
 const mode = choice(body.mode, ['in_person','remote','hybrid'], 'participation type');
 const location = field(body.location, 'a location', 300, isEvent && mode !== 'remote');
 const meetingUrl = webUrl(body.meeting_url, 'meeting link');
 const starts = isEvent ? zonedInstant(body.starts, zone, occurrence) : null;
 const ends = isEvent && body.ends != null && body.ends !== '' ? zonedInstant(body.ends, zone, body.end_occurrence ?? occurrence) : null;
 const deadline = isEvent ? null : zonedInstant(body.deadline, zone, occurrence, true);
 if (ends && ends <= starts) throw problem('The event must end after it starts.');
 const capacity = amount(body.capacity, 10000, 'a capacity');
 const staff = isEvent ? amount(body.staff_required,10000,'a staff minimum') : null;
 if(capacity && staff>capacity)throw problem('Required staff cannot exceed capacity.');
 if (isEvent && body.published !== undefined && typeof body.published !== 'boolean')
  throw problem('Choose whether to publish this event.');
 if (isEvent && body.published === true && audience !== 'all') throw problem('Public calendar listings require the Everyone audience.');
 const published = isEvent && audience === 'all' && body.published !== false;
 const tag = isEvent && body.event_tag != null && body.event_tag !== '' ? choice(body.event_tag,['tmc_hosted','outside_event','member_hosted'],'event type') : null;
 return {
  title,
  description,
  audience,
  mode,
  location,
  meetingUrl,
  zone,
  starts,
  ends,
  deadline,
  capacity,staff,
  approvalRequired: !isEvent && body.approval_required === true,
  makeAssignment: !isEvent && body.make_assignment === true,
  published,
  tag,
  photoData: isEvent ? eventPhoto(body.photo_data) : ''
 };
}

function activitySqlParams(values) {
 return [
  values.title,
  values.description,
  values.audience,
  values.mode,
  values.location,
  values.meetingUrl,
  values.zone,
  values.starts,
  values.ends,
  values.deadline,
  values.capacity,
  values.approvalRequired,
  values.makeAssignment,
  values.published,
  values.tag,
  values.photoData,values.staff
 ];
}

const activeSlot = "response IN ('going','approved')";

async function guardCapacity(db, item, personId) {
 if (item.capacity === null) return;
 const {rows:[row]} = await db.query(`SELECT EXISTS (
  SELECT 1 FROM (
   SELECT 1 FROM hub_participation WHERE item_id=$1 AND person_id<>$2 AND ${activeSlot}
   UNION ALL SELECT 1 FROM hub_event_guest g WHERE g.item_id=$1 AND g.status='going' AND NOT EXISTS(
    SELECT 1 FROM people WHERE id=$2 AND lower(email_address)=g.email)
  ) occupied LIMIT 1 OFFSET $3) AS full`, [item.id, personId, item.capacity-1]);
 if (row.full) throw problem('All available places have been filled.', 409);
}

async function participationNotice(db, id, actor, response, revision) {
 await db.query(`INSERT INTO hub_notices(person_id,kind,target_id,reason)
  VALUES($1,'opportunity',$2,$3) ON CONFLICT DO NOTHING`, [actor, id, response + '-' + revision]);
}

async function assignOpportunity(db, item, personId, existingId, actor, {recordActivity,sendAssignmentNotice}) {
 if (existingId || !item.make_assignment) return existingId || null;
 const {rows:[task]} = await db.query(`INSERT INTO tasks(person_id,title,notes,status)
  VALUES ($1,$2,left($3,1200),'current') RETURNING id::text`, [personId, item.title, item.description]);
 const {rows:[assignee]} = await db.query('SELECT name FROM people WHERE id=$1',[personId]);
 await recordActivity(db,actor,'task_added',item.title,'Assigned to '+(assignee?.name||'member'));
 await sendAssignmentNotice(db,actor,task.id,personId,item.title,'assigned');
 return task.id;
}

async function lockedActivity(db, actor, id, kind, manage, review = false) {
 const {rows:[item]} = await db.query(`SELECT id::text,title,description,audience,starts_at,ends_at,deadline,capacity,staff_required,approval_required,make_assignment,published,event_tag,archived_at,revision,schedule_revision,creator_id::text,review_status FROM hub_activities WHERE id=$1 AND kind=$2
  AND ($3::boolean OR (archived_at IS NULL AND (audience='all' OR audience=$4)))
  AND (review_status='approved' OR $5::boolean) FOR UPDATE`,
 [id, kind, manage, actor.gateType, review]);
 if (!item) throw problem('This item is unavailable.', 404);
 return item;
}

async function lockedEditableActivity(db, actor, id, kind) {
 const item = await lockedActivity(db, actor, id, kind, true, true);
 if (item.archived_at || item.review_status==='denied') throw problem('This item is no longer editable.', 409);
 return item;
}

async function listActivities(db, user, kind, {focus = null, start = null, end = null, archived = false, limit = 100, summary = false, calendar = false, review = false, newestFirst = false} = {}) {
 const manages = canManage(user, kind === 'event' ? 'events' : 'opportunities');
 const fields = calendar ? 'a.id::text,a.title,a.location,a.starts_at,a.ends_at,a.updated_at,a.revision,a.archived_at,a.published' :
  summary ? 'a.id::text,a.title,a.mode,a.starts_at,a.deadline,a.event_tag,p.response'+
   (kind==='event'?',a.ends_at,a.location,left(a.description,180) AS summary':'') :
  `a.id::text,a.kind,a.title,a.description,a.audience,a.mode,
  a.location,CASE WHEN $5::bigint IS NOT NULL AND a.archived_at IS NULL THEN a.meeting_url ELSE '' END AS meeting_url,
  a.time_zone,a.starts_at,a.ends_at,a.deadline,a.capacity,a.staff_required,a.approval_required,
  a.make_assignment,a.published,a.event_tag,a.review_status,CASE WHEN a.kind='opportunity' THEN (SELECT name FROM people WHERE id=a.creator_id) END AS creator_name,($3 OR a.audience='all' OR a.audience=$4) AS can_respond,(octet_length(a.photo_data)>0) AS has_photo,a.recap_description,(octet_length(a.recap_photo_data)>0) AS has_recap_photo,a.archived_at,a.revision,a.updated_at,p.response,p.task_id::text,p.attended_at,
  ((SELECT count(*) FROM hub_participation s WHERE s.item_id=a.id AND ${activeSlot})+
   (SELECT count(*) FROM hub_event_guest g WHERE g.item_id=a.id AND g.status='going'))::int AS taken`;
 const {rows} = await db.query(`SELECT ${fields}
  FROM hub_activities a LEFT JOIN hub_participation p ON p.item_id=a.id AND p.person_id=$1
  WHERE a.kind=$2 AND (
   CASE WHEN $10::boolean THEN a.review_status<>'approved' AND a.archived_at IS NULL
     AND (a.creator_id=$1 OR ($3 AND a.review_status='pending'))
   WHEN a.review_status='approved' THEN ($3 OR a.audience='all' OR a.audience=$4 OR ($5::bigint IS NOT NULL AND a.kind='opportunity' AND a.creator_id=$1))
   ELSE $5::bigint IS NOT NULL AND ($3 OR a.creator_id=$1) END)
   AND (a.archived_at IS NULL OR ($3 AND $8) OR ($5::bigint IS NOT NULL AND ((a.kind='event' AND p.response IN ('going','maybe')) OR (a.kind='opportunity' AND p.response IN ('pending','approved')))))
   AND ($5::bigint IS NULL OR a.id=$5)
   AND ($10 OR ($3 AND $8 AND a.archived_at IS NOT NULL) OR
    (a.kind='opportunity' AND a.deadline IS NULL AND $7::timestamptz IS NULL) OR
    (COALESCE(a.ends_at,a.starts_at,a.deadline)>=COALESCE($6::timestamptz,'-infinity') AND
     COALESCE(a.starts_at,a.deadline)<COALESCE($7::timestamptz,'infinity')))
  ORDER BY CASE WHEN $10 AND a.review_status='pending' THEN 0 ELSE 1 END,
   CASE WHEN $10 AND a.review_status='pending' THEN a.created_at END ASC,
   CASE WHEN $10 THEN a.created_at END DESC,
   CASE WHEN $11::boolean THEN COALESCE(a.starts_at,a.deadline) END DESC NULLS LAST,
   COALESCE(a.starts_at,a.deadline),a.id LIMIT $9`,
 [user.personId, kind, manages, user.gateType, focus, start, end, archived, limit, review, newestFirst]);
 return rows;
}

async function queueEventReminders(db, personId) {
 await db.query(`INSERT INTO hub_notices(person_id,kind,target_id,reason)
  SELECT p.person_id,'event',a.id::text,'reminder-'||a.schedule_revision
  FROM hub_activities a JOIN hub_participation p ON p.item_id=a.id
  JOIN people member ON member.id=p.person_id
  WHERE a.kind='event' AND a.archived_at IS NULL AND p.response='going' AND member.is_active
    AND (a.audience='all' OR a.audience=member.portal_type OR member.is_admin)
    AND ${builtins.enabled('event')} AND a.starts_at BETWEEN NOW() AND NOW()+${builtins.timing('event')}*INTERVAL '1 hour'
    AND NOT EXISTS (SELECT 1 FROM hub_notices n WHERE n.person_id=p.person_id AND n.kind='event'
      AND n.target_id=a.id::text AND n.reason='reminder-'||a.schedule_revision)
    AND (p.person_id=$1 OR ($1::bigint IS NULL AND EXISTS (
     SELECT 1 FROM web_push_subscriptions device WHERE device.person_id=p.person_id AND device.hub_enabled
      AND device.push_p256dh IS NOT NULL AND device.push_auth IS NOT NULL)))
  ORDER BY p.person_id,a.id
  ON CONFLICT DO NOTHING`, [personId ?? null]);
}

async function respondToActivity(db, actor, id, kind, requested, {manage = false, assignmentHooks, expectedScheduleRevision} = {}) {
 const item = await lockedActivity(db, actor, id, kind, manage);
 if (expectedScheduleRevision != null && item.schedule_revision !== expectedScheduleRevision)
  throw problem('This event was rescheduled. Check the new time in /events before responding.', 409);
 const {rows:[previous]} = await db.query('SELECT response,task_id::text FROM hub_participation WHERE item_id=$1 AND person_id=$2', [id, actor.personId]);
 const responseDeadline=item.starts_at||item.deadline;
 if (item.archived_at || (responseDeadline && new Date(responseDeadline) <= new Date())) throw problem('Responses are closed.', 409);
 if (kind === 'opportunity' && requested === 'join' && ['approved','pending'].includes(previous?.response)) return {...previous,title:item.title};
 if (previous?.response === 'denied' && kind === 'opportunity') throw problem('Contact the organizer about this signup.', 409);
 if (requested === 'withdrawn' && previous?.task_id) throw problem('Contact the organizer to withdraw after an assignment has been created.', 409);
 const response = requested === 'join' ? (item.approval_required ? 'pending' : 'approved') : requested;
 if (['going','approved'].includes(response)) await guardCapacity(db, item, actor.personId);
 const taskId = response === 'approved' ? await assignOpportunity(db, item, actor.personId, previous?.task_id, actor, assignmentHooks) : (previous?.task_id ?? null);
 await db.query(`INSERT INTO hub_participation(item_id,person_id,response,task_id) VALUES($1,$2,$3,$4)
  ON CONFLICT(item_id,person_id) DO UPDATE SET response=EXCLUDED.response,staff=hub_participation.staff AND EXCLUDED.response='going',task_id=EXCLUDED.task_id,updated_at=NOW()`,
 [id, actor.personId, response, taskId]);
 if(kind==='event'&&response!=='going')await retireEventReminders(db,id,actor.personId);
 if(kind==='event')await db.query(`UPDATE hub_event_guest g SET status='merged'
  FROM people p WHERE p.id=$2 AND lower(p.email_address)=g.email AND g.item_id=$1 AND g.status IN ('pending','going')`,
  [id,actor.personId]);
 return {response, task_id:taskId, title:item.title};
}

function registerActivities(app, {pool, session, requireMember, safeId, recordActivity, sendAssignmentNotice}) {
 const assignmentHooks = {recordActivity,sendAssignmentNotice};
 const member = [session, requireMember];
 for (const [kind, area] of [['event','events'], ['opportunity','opportunities']]) {
  const base = '/api/hub/' + area;
  const manager = [...member, requireManager(area)];
  if (kind === 'event') app.get(base + '/locations', ...manager, async (req,res) => {
   const query = field(req.query.q, 'location search', 300);
   if (query.length < 2) return res.json({items:[]});
   const {rows} = await pool.query(`SELECT location,MAX(updated_at) AS last_used FROM hub_activities
    WHERE kind='event' AND location<>'' AND POSITION(LOWER($1) IN LOWER(location))>0
    GROUP BY location
    ORDER BY (LEFT(LOWER(location),LENGTH($1))=LOWER($1)) DESC,last_used DESC,location
    LIMIT 8`,[query]);
   res.json({items:rows.map(row=>row.location)});
  });
  app.get(base, ...member, async (req, res) => {
   const {start, end, archived, past} = req.query;
   const options = {
    start: start === undefined ? (past === '1' ? new Date(Date.now()-366*86400000) : new Date()) : isoDate(start, 'start date'),
    end: end === undefined ? (past === '1' ? new Date() : null) : isoDate(end, 'end date'),
    archived: archived === '1',
    newestFirst: kind === 'event' && past === '1'
   };
   if (start && end && start >= end) throw problem('The date range is invalid.');
   res.json({items:await listActivities(pool,req.user,kind,options),canManage:canManage(req.user,area),
    ...(kind==='event'?{publicCalendar:publicCalendarFeed()}:{submissions:past==='1'?[]:await listActivities(pool,req.user,kind,{review:true})})});
  });
  if (kind==='event') app.get(base+'/:id/recap-photo',...manager,async(req,res)=>{
   const id=requiredId(req.params.id,safeId);
   const {rows:[item]}=await pool.query("SELECT recap_photo_data AS photo FROM hub_activities WHERE id=$1 AND kind='event'",[id]);
   if(!item?.photo)throw problem('This photo is unavailable.',404);
   res.type('image/jpeg').set('Cache-Control','private, no-store').send(Buffer.from(item.photo,'base64'));
  });
  if (kind==='event') app.patch(base+'/:id/recap', ...manager, async (req,res)=>{
   const id=requiredId(req.params.id,safeId),body=req.body||{};
   await transaction(pool,req.user,async(db,actor)=>{
    const item=await lockedActivity(db,actor,id,kind,true);
    if(item.archived_at||new Date(item.ends_at||item.starts_at)>new Date())throw problem('Recaps are available after the event ends.',409);
    if(body.skip===true){
     await db.query("UPDATE hub_activities SET recap_dismissed=TRUE WHERE id=$1 AND recap_description=''",[id]);
     return;
    }
    if(body.snooze===true){
     await db.query(`INSERT INTO hub_event_recap_snoozes(item_id,person_id,remind_at)
      SELECT id,$2,NOW()+INTERVAL '1 hour' FROM hub_activities WHERE id=$1 AND recap_description=''
      ON CONFLICT(item_id,person_id) DO UPDATE SET remind_at=EXCLUDED.remind_at`,[id,actor.personId]);
     return;
    }
    if(item.revision!==body.revision)throw problem('This event changed. Reopen it before editing.',409);
    const description=field(body.description,'an event recap',120,true);
    const photo=body.photo_data===undefined?null:eventPhoto(body.photo_data);
    await db.query(`UPDATE hub_activities SET recap_description=$2,recap_photo_data=COALESCE($3,recap_photo_data),recap_dismissed=FALSE,
     revision=revision+1,updated_at=NOW() WHERE id=$1`,[id,description,photo]);
    await db.query('DELETE FROM hub_event_recap_snoozes WHERE item_id=$1',[id]);
    await recordActivity(db,actor,'event_updated',item.title,'Event recap saved');
   },area);
   res.json({ok:true});
  });
  app.get(base + '/:id', ...member, async (req, res) => {
   const id = requiredId(req.params.id, safeId);
   const canManageItem=canManage(req.user,area);
   const [item] = await listActivities(pool, req.user, kind, {focus:id, archived:canManageItem});
   if (!item) throw problem('This item is unavailable.', 404);
   // A submitter can follow their decision notice, but cannot read later
   // edits to an approved opportunity shared with a different audience.
   if(kind==='opportunity'&&item.review_status==='approved'&&!item.can_respond)
    return res.json({item:{id:item.id,kind,review_status:'approved',restricted:true},canManage:false});
   res.json({item,canManage:canManageItem});
  });
  app.post(base, ...(kind==='event'?manager:member), async (req, res) => {
   const values = activityInput(req.body || {}, kind);
   const item = await transaction(pool, req.user, async (db, actor) => {
    const reviewStatus=canManage(actor,area)?'approved':'pending';
    if(reviewStatus==='pending'){
     if(values.deadline&&values.deadline<=new Date())throw problem('The signup deadline must be in the future.');
     await db.query('SELECT pg_advisory_xact_lock(218,hashtext($1))',[actor.personId]);
     const {rows:[recent]}=await db.query(`SELECT count(*)::int AS count FROM (
      SELECT 1 FROM hub_activities WHERE kind='opportunity' AND creator_id=$1
       AND created_at>=NOW()-INTERVAL '24 hours' LIMIT $2
     ) recent`,[actor.personId,DAILY_OPPORTUNITY_LIMIT]);
     if(recent.count>=DAILY_OPPORTUNITY_LIMIT)throw problem('You can submit up to ten opportunities every 24 hours.',429);
    }
    const {rows:[created]} = await db.query(`INSERT INTO hub_activities
     (kind,creator_id,title,description,audience,mode,location,meeting_url,time_zone,starts_at,ends_at,
      deadline,capacity,approval_required,make_assignment,published,event_tag,photo_data,staff_required,review_status)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20) RETURNING id::text,review_status`,
    [kind, actor.personId, ...activitySqlParams(values), reviewStatus]);
    if(reviewStatus==='pending'){
     await db.query(`INSERT INTO hub_notices(person_id,kind,target_id,reason)
      SELECT id,'opportunity',$1,'submission_pending' FROM people
      WHERE ${activeAccountSql()} AND (${permissionSql('activities')} OR (extra_permissions IS NULL AND portal_type='leadership' AND roles && $2::text[]))
      ON CONFLICT DO NOTHING`,[created.id,managerRoles.opportunities]);
    }
    await recordActivity(db, actor, kind + '_added', values.title,reviewStatus==='pending'?'Submitted for approval':'');
    return created;
   }, kind==='event'?area:undefined);
   res.status(201).json({item});
  });
  if(kind==='opportunity') app.patch(base+'/:id/review',...manager,async(req,res)=>{
   const id=requiredId(req.params.id,safeId);
   const decision=choice(req.body?.decision,['approved','denied'],'review decision');
   await transaction(pool,req.user,async(db,actor)=>{
    const item=await lockedActivity(db,actor,id,kind,true,true);
    if(item.review_status!=='pending'||item.archived_at||item.revision!==req.body.revision)
     throw problem('This submission changed. Reopen it before reviewing.',409);
    if(decision==='approved'&&item.deadline&&new Date(item.deadline)<=new Date())throw problem('Update the signup deadline before approving.',409);
    await db.query('UPDATE hub_activities SET review_status=$2,revision=revision+1,updated_at=NOW() WHERE id=$1',[id,decision]);
    await db.query(`UPDATE hub_notices SET read_at=COALESCE(read_at,NOW())
     WHERE kind='opportunity' AND target_id=$1 AND reason='submission_pending'`,[id]);
    if(item.creator_id)await participationNotice(db,id,item.creator_id,'submission_'+decision,item.revision+1);
    await recordActivity(db,actor,'opportunity_updated',item.title,decision==='approved'?'Submission approved':'Submission declined');
   },area);
   res.json({ok:true});
  });
  app.patch(base + '/:id', ...manager, async (req, res) => {
   const id = requiredId(req.params.id, safeId);
   const values = activityInput(req.body || {}, kind);
   await transaction(pool, req.user, async (db, actor) => {
    const item = await lockedEditableActivity(db, actor, id, kind);
    if (item.revision !== req.body.revision) throw problem('This item changed. Reopen it before editing.', 409);
    if (kind==='event' && req.body.published===undefined && values.audience==='all') values.published=item.published;
    if (kind==='event' && req.body.event_tag===undefined) values.tag=item.event_tag;
    if(req.body.staff_required===undefined)values.staff=item.staff_required;
    if(values.capacity && values.staff>values.capacity)throw problem('Required staff cannot exceed capacity.');
    if (req.body.photo_data===undefined || kind!=='event') values.photoData=null;
    const {audience, capacity} = values;
    if (capacity !== null || audience !== 'all') {
     const {rows:[conflicts]} = await db.query(`SELECT
      ($3::int IS NOT NULL AND EXISTS (
       SELECT 1 FROM (
        SELECT 1 FROM hub_participation WHERE item_id=$1 AND ${activeSlot}
        UNION ALL SELECT 1 FROM hub_event_guest WHERE item_id=$1 AND status='going'
       ) occupied LIMIT 1 OFFSET $3
      )) AS over_capacity,
      ($2<>'all' AND (EXISTS (
       SELECT 1 FROM hub_participation p JOIN people member ON member.id=p.person_id
       WHERE p.item_id=$1 AND p.response IN ('going','approved','pending','maybe')
        AND member.portal_type<>$2 AND NOT member.is_admin
      ) OR EXISTS(SELECT 1 FROM hub_event_guest WHERE item_id=$1 AND status='going'))) AS excluded`,[id,audience,capacity]);
     if (conflicts.over_capacity) throw problem('Capacity cannot be below the number of confirmed participants.', 409);
     if (conflicts.excluded) throw problem('The new audience excludes confirmed participants.', 409);
    }
    const moved = kind === 'event' && (+item.starts_at !== +values.starts || (item.ends_at?.getTime() ?? null) !== (values.ends?.getTime() ?? null));
    await db.query(`UPDATE hub_activities SET title=$2,description=$3,audience=$4,mode=$5,location=$6,
     meeting_url=$7,time_zone=$8,starts_at=$9,ends_at=$10,deadline=$11,capacity=$12,approval_required=$13,
     make_assignment=$14,published=$15,event_tag=$16,photo_data=COALESCE($17,photo_data),revision=revision+1,staff_required=$18,schedule_revision=schedule_revision+$19,updated_at=NOW()
     WHERE id=$1`, [id, ...activitySqlParams(values), moved ? 1 : 0]);
    if (item.published && !values.published) {
     // Cancel the formerly public UID without revealing any new private details.
     await db.query(`INSERT INTO hub_calendar_withdrawals(item_id,starts_at,ends_at,withdrawn_at,revision)
      VALUES($1,$2,$3,NOW(),$4) ON CONFLICT(item_id) DO UPDATE SET starts_at=EXCLUDED.starts_at,
      ends_at=EXCLUDED.ends_at,withdrawn_at=EXCLUDED.withdrawn_at,revision=EXCLUDED.revision`,
     [id,item.starts_at,item.ends_at,item.revision+1]);
    } else if (values.published) {
     await db.query('DELETE FROM hub_calendar_withdrawals WHERE item_id=$1',[id]);
    }
    if(moved||!values.staff&&item.staff_required)await db.query('UPDATE hub_participation SET staff=false WHERE item_id=$1 AND staff',[id]);
    if(moved){
     await retireEventReminders(db,id);
     await notifyParticipants(db, id, kind, 'rescheduled-' + (item.schedule_revision + 1));
    }
    await recordActivity(db, actor, kind + '_updated', values.title);
   }, area);
   res.json({ok:true});
  });
  app.delete(base + '/:id', ...manager, async (req, res) => {
   const id = requiredId(req.params.id, safeId);
   await transaction(pool, req.user, async (db, actor) => {
    const item = await lockedActivity(db, actor, id, kind, true);
    if (item.archived_at) return;
    await db.query('UPDATE hub_activities SET archived_at=NOW(),updated_at=NOW(),revision=revision+1 WHERE id=$1', [id]);
    if(kind==='event')await retireEventReminders(db,id);
    await notifyParticipants(db, id, kind, kind === 'event' ? 'cancelled' : 'archived');
    await recordActivity(db, actor, kind + '_archived', item.title);
   }, area);
   res.json({ok:true});
  });
  app.post(base + '/:id/response', ...member, async (req, res) => {
   const id = requiredId(req.params.id, safeId);
   const requested = choice(req.body?.response, kind === 'event' ? ['going','maybe','declined'] : ['join','withdrawn'], 'response');
   const updated = await transaction(pool, req.user, async (db, actor) => {
    const result = await respondToActivity(db, actor, id, kind, requested, {manage:canManage(actor, area), assignmentHooks});
    return {response:result.response, task_id:result.task_id};
   });
   res.json(updated);
  });
  app.get(base + '/:id/participants', ...manager, async (req, res) => {
   const id = requiredId(req.params.id, safeId);
   const {rows} = await pool.query(`SELECT p.person_id::text,member.name,p.response,p.attended_at,p.verified_minutes,p.task_id::text
    FROM hub_activities a JOIN hub_participation p ON p.item_id=a.id JOIN people member ON member.id=p.person_id
    WHERE a.id=$1 AND a.kind=$2 AND a.review_status='approved' ORDER BY member.name,p.person_id`, [id, kind]);
   res.json({items:rows});
  });
  app.patch(base + '/:id/participants/:person', ...manager, async (req, res) => {
   const id = requiredId(req.params.id, safeId);
   const person = requiredId(req.params.person, safeId);
   await transaction(pool, req.user, async (db, actor) => {
    const item = await lockedActivity(db, actor, id, kind, true);
    if(item.archived_at)throw problem('This item is archived.',409);
    const {rows:[p]} = await db.query(`SELECT p.response,p.task_id::text,member.is_active,member.portal_type,member.is_admin
     FROM hub_participation p JOIN people member ON member.id=p.person_id WHERE p.item_id=$1 AND p.person_id=$2`, [id, person]);
    if (!p) throw problem('Participant not found.', 404);
    if (kind==='event' && typeof req.body?.staff==='boolean') {
     if(!item.staff_required||item.starts_at<=new Date()||!p.is_active||p.response!=='going')
      throw problem('Confirm staff from active members attending an upcoming event with a staff minimum.',409);
     await db.query('UPDATE hub_participation SET staff=$3 WHERE item_id=$1 AND person_id=$2',[id,person,req.body.staff]);
    } else if (kind === 'event') {
     if (item.starts_at > new Date()) throw problem('Attendance opens when the event starts.', 409);
     if (typeof req.body?.attended !== 'boolean') throw problem('Select an attendance status.');
     await db.query('UPDATE hub_participation SET attended_at=CASE WHEN $3 THEN COALESCE(attended_at,NOW()) ELSE NULL END WHERE item_id=$1 AND person_id=$2',
     [id, person, req.body.attended]);
    } else if (Object.hasOwn(req.body || {}, 'minutes')) {
     const minutes = amount(req.body.minutes, 60000, 'verified minutes', 0);
     if (p.response !== 'approved') throw problem('Verify time for approved volunteers only.', 409);
     await db.query('UPDATE hub_participation SET verified_minutes=$3,verified_at=CASE WHEN $3::integer IS NULL THEN NULL ELSE NOW() END WHERE item_id=$1 AND person_id=$2', [id, person, minutes]);
    } else {
     const response = choice(req.body?.response, ['approved','denied','withdrawn'], 'decision');
     if (p.response === response) return;
     if (!(p.response === 'pending' && response !== 'withdrawn') && !(p.response === 'approved' && response === 'withdrawn'))
      throw problem('This signup cannot move to that status.', 409);
     let taskId = p.task_id;
     if (response === 'approved') {
      if (!p.is_active || !(item.audience === 'all' || item.audience === p.portal_type || p.is_admin)) throw problem('This account is inactive or outside the opportunity’s audience.', 409);
      await guardCapacity(db, item, person);
      taskId = await assignOpportunity(db, item, person, p.task_id, actor, assignmentHooks);
     }
     const {rows:[decision]} = await db.query(`UPDATE hub_participation SET response=$3,task_id=$4,updated_at=NOW(),
      decision_revision=decision_revision+1 WHERE item_id=$1 AND person_id=$2 RETURNING decision_revision`, [id, person, response, taskId]);
     await participationNotice(db, id, person, response, decision.decision_revision);
    }
    await recordActivity(db, actor, kind + '_participation', item.title);
   }, area);
   res.json({ok:true});
  });
 }
}

async function retireEventReminders(db,id,person=null){
 await db.query(`UPDATE hub_notices SET read_at=NOW() WHERE kind='event' AND target_id=$1 AND reason LIKE 'reminder-%'
  AND read_at IS NULL AND ($2::bigint IS NULL OR person_id=$2)`,[id,person]);
}

async function notifyParticipants(db, id, kind, reason) {
 await db.query(`INSERT INTO hub_notices(person_id,kind,target_id,reason)
  SELECT person_id,$2,$1::bigint::text,$3 FROM hub_participation
  WHERE item_id=$1 AND response IN ('going','maybe','pending','approved') ON CONFLICT DO NOTHING`, [id,kind,reason]);
}

async function pendingEventRecap(db,user) {
 if(!canManage(user,'events'))return null;
 const {rows:[item]}=await db.query(`SELECT a.id::text,a.title,a.revision,a.recap_description,
  (octet_length(a.recap_photo_data)>0) AS has_recap_photo
  FROM hub_activities a LEFT JOIN hub_event_recap_snoozes s ON s.item_id=a.id AND s.person_id=$1
  WHERE a.kind='event' AND a.archived_at IS NULL AND a.recap_description=''
   AND NOT a.recap_dismissed
   AND COALESCE(a.ends_at,a.starts_at)<=NOW() AND (s.remind_at IS NULL OR s.remind_at<=NOW())
  ORDER BY COALESCE(a.ends_at,a.starts_at) DESC,a.id DESC LIMIT 1`,[user.personId]);
 return item??null;
}

module.exports = {schema, registerActivities, respondToActivity, listActivities, queueEventReminders,pendingEventRecap};
