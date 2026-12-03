'use strict';

// The database is authoritative: announcement visibility and acknowledgments
// are never inferred from client-side controls, Drive links, or the sign-in directory.
const {schema:memberContentSchema,registerMemberContent}=require('./member-content');
const {problem:bad}=require('./member-hub-common');
const schema=`
 CREATE TABLE IF NOT EXISTS portal_announcements (
  id BIGSERIAL PRIMARY KEY,
  title VARCHAR(180) NOT NULL,
  body VARCHAR(3000) NOT NULL,
  audience VARCHAR(12) NOT NULL DEFAULT 'all' CHECK(audience IN ('all','leadership','other')),
  requires_ack BOOLEAN NOT NULL DEFAULT FALSE,
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  archived BOOLEAN NOT NULL DEFAULT FALSE,
  revision INTEGER NOT NULL DEFAULT 1,
  creator_id BIGINT REFERENCES people(id) ON DELETE SET NULL,
  creator_name VARCHAR(100) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE INDEX IF NOT EXISTS announcements_recent ON portal_announcements(archived,pinned DESC,id DESC);
 CREATE TABLE IF NOT EXISTS portal_announcement_reads (
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  announcement_id BIGINT NOT NULL REFERENCES portal_announcements(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(person_id,announcement_id)
 );
 CREATE TABLE IF NOT EXISTS portal_announcement_email_recipients (
  announcement_id BIGINT NOT NULL REFERENCES portal_announcements(id) ON DELETE CASCADE,
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  email_sent_at TIMESTAMPTZ,
  email_claimed_at TIMESTAMPTZ,
  email_next_retry_at TIMESTAMPTZ,
  email_attempts INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(announcement_id,person_id,revision)
 );
 CREATE INDEX IF NOT EXISTS announcement_email_unsent ON portal_announcement_email_recipients(announcement_id,revision)
  WHERE email_sent_at IS NULL;
 CREATE TABLE IF NOT EXISTS portal_acknowledgments (
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  kind VARCHAR(12) NOT NULL CHECK(kind IN ('announcement','rules')),
  item_id VARCHAR(160) NOT NULL,
  revision VARCHAR(64) NOT NULL,
  acknowledged_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY(person_id,kind,item_id)
 );
 CREATE INDEX IF NOT EXISTS acknowledgments_by_item ON portal_acknowledgments(kind,item_id,revision);

`;

function validateAnnouncement(body){
 const title=typeof body?.title==='string'?body.title.trim():'';
 const text=typeof body?.body==='string'?body.body.trim():'';
 const audience=body?.audience??'all';
 if(!title||title.length>180||!text||text.length>3000||!['all','leadership','other'].includes(audience)||
 typeof body?.requires_ack!=='boolean'||typeof body?.pinned!=='boolean')throw bad('Enter a title, body, audience and valid announcement options.');
 return {title,body:text,audience,requires_ack:body.requires_ack,pinned:body.pinned};
}
function scopeFrom(request){
 const scope=request.query?.scope??'member';
 if(!['member','admin'].includes(scope))throw bad('Unknown resource section.');
 if(scope==='admin'&&request.user?.level!=='admin')throw bad('Administrator access required.',403);
 return scope;
}
function registerPortalFeatures(app,{pool,session,requireMember,requireAdmin,safeId,recordActivity,parseTimestampCursor,makeTimestampCursor}){
 const member=[session,requireMember],admin=[...member,requireAdmin];
 async function changes(actor,action,subject,detail){
  try{await recordActivity(pool,actor,action,subject,detail);}
  catch(e){console.error('Portal audit write failed:',e.code||e.name);}
 }
 // Preserve both failure statuses when a previously authorized admin's
 // credentials were revoked between middleware and the database mutation.
 async function throwAnnouncementWriteFailure(user){
  const allowed=await pool.query('SELECT 1 FROM people WHERE id=$1 AND is_admin=TRUE AND is_active=TRUE AND credential_version=$2',
   [user.personId,user.version]);
  throw bad(allowed.rowCount?'Announcement not found.':'Administrator access required.',allowed.rowCount?404:403);
 }
 async function findVisibleAnnouncement(user,id){
  const {rows}=await pool.query(`SELECT requires_ack,revision
   FROM portal_announcements WHERE id=$1 AND archived=FALSE
   AND ($2::boolean OR audience='all' OR audience=$3::text)`,[id,user.level==='admin',user.gateType]);
  if(!rows.length)throw bad('Announcement not found.',404);
  return rows[0];
 }
 app.get('/api/announcements',...member,async(req,res)=>{
  const focus=req.query.focus===undefined?null:safeId(req.query.focus);
  if(req.query.focus!==undefined&&!focus)throw bad('Invalid announcement ID.');
  const order=focus?'(a.id=$4::bigint) DESC,':'';
  const {rows}=await pool.query(`SELECT a.id::text,a.title,a.body,a.audience,a.requires_ack,a.pinned,a.revision,
   a.creator_name,a.created_at,a.updated_at,
   (r.announcement_id IS NOT NULL) AS is_read,
   COALESCE(k.revision=a.revision::text,FALSE) AS is_acknowledged
   FROM portal_announcements a
   LEFT JOIN portal_announcement_reads r ON r.announcement_id=a.id AND r.person_id=$1
   LEFT JOIN portal_acknowledgments k ON k.kind='announcement' AND k.item_id=a.id::text AND k.person_id=$1
   WHERE a.archived=FALSE AND ($2::boolean OR a.audience='all' OR a.audience=$3::text)
   ORDER BY ${order}a.pinned DESC,a.id DESC LIMIT 100`,
   [req.user.personId,req.user.level==='admin',req.user.gateType,...(focus?[focus]:[])]);
  res.json({items:rows,canManage:req.user.level==='admin'});
 });
 app.post('/api/announcements',...admin,async(req,res)=>{
  const a=validateAnnouncement(req.body);
  const {rows}=await pool.query(`WITH item AS (
   INSERT INTO portal_announcements(title,body,audience,requires_ack,pinned,creator_id,creator_name)
   SELECT $2,$3,$4,$5,$6,id,name FROM people
   WHERE id=$1 AND is_admin=TRUE AND is_active=TRUE AND credential_version=$7
   RETURNING id,title,body,audience,requires_ack,pinned,revision,created_at
  ), queued AS (
   INSERT INTO portal_announcement_email_recipients(announcement_id,person_id,revision)
   SELECT item.id,p.id,item.revision FROM item JOIN people p ON
    p.is_active=TRUE AND p.password_hash IS NOT NULL AND p.email_announcements_enabled=TRUE
    AND p.email_address IS NOT NULL
    AND (p.is_admin=TRUE OR item.audience='all' OR p.portal_type=item.audience)
  )
  SELECT id::text,title,body,audience,requires_ack,pinned,revision,created_at FROM item`,
   [req.user.personId,a.title,a.body,a.audience,a.requires_ack,a.pinned,req.user.version]);
  if(!rows.length)return res.status(403).json({error:'Administrator access required.'});
  await changes(req.user,'announcement_added',a.title,'Audience: '+a.audience);
  res.status(201).json({item:rows[0]});
 });
 app.patch('/api/announcements/:id',...admin,async(req,res)=>{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const a=validateAnnouncement(req.body);
  const {rows}=await pool.query(`UPDATE portal_announcements SET title=$2,body=$3,audience=$4,requires_ack=$5,pinned=$6,
   revision=revision+1,updated_at=NOW() WHERE id=$1 AND archived=FALSE
   AND EXISTS(SELECT 1 FROM people p WHERE p.id=$7 AND p.is_admin=TRUE AND p.is_active=TRUE AND p.credential_version=$8)
   RETURNING id::text,title,body,audience,requires_ack,pinned,revision,updated_at`,
   [id,a.title,a.body,a.audience,a.requires_ack,a.pinned,req.user.personId,req.user.version]);
  if(!rows.length)await throwAnnouncementWriteFailure(req.user);
  await changes(req.user,'announcement_updated',a.title,'Read status preserved; acknowledgments reset after editing');
  res.json({item:rows[0]});
 });
 app.delete('/api/announcements/:id',...admin,async(req,res)=>{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const {rows}=await pool.query(`UPDATE portal_announcements SET archived=TRUE,updated_at=NOW() WHERE id=$1 AND archived=FALSE
   AND EXISTS(SELECT 1 FROM people p WHERE p.id=$2 AND p.is_admin=TRUE AND p.is_active=TRUE AND p.credential_version=$3)
   RETURNING title`,[id,req.user.personId,req.user.version]);
  if(!rows.length)await throwAnnouncementWriteFailure(req.user);
  await changes(req.user,'announcement_archived',rows[0].title,'Kept in database for audit');
  res.json({ok:true});
 });
 app.post('/api/announcements/:id/read',...member,async(req,res)=>{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const item=await findVisibleAnnouncement(req.user,id);
  await pool.query(`INSERT INTO portal_announcement_reads(person_id,announcement_id,revision)
   VALUES($1,$2,$3) ON CONFLICT(person_id,announcement_id)
   DO UPDATE SET revision=EXCLUDED.revision,read_at=NOW()`,[req.user.personId,id,item.revision]);
  res.json({ok:true});
 });
 app.post('/api/announcements/:id/acknowledge',...member,async(req,res)=>{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const revision=req.body?.revision;
  if(revision!==undefined&&(!Number.isInteger(revision)||revision<1||revision>2147483647))
   throw bad('Invalid announcement revision.');
  const {rowCount}=await pool.query(`WITH target AS (
   SELECT id,revision FROM portal_announcements WHERE id=$1 AND NOT archived AND requires_ack
    AND ($2::boolean OR audience='all' OR audience=$3::text) AND ($5::integer IS NULL OR revision=$5)
   FOR SHARE
  ), acknowledgment AS (
   INSERT INTO portal_acknowledgments(person_id,kind,item_id,revision)
   SELECT $4,'announcement',id::text,revision::text FROM target
   ON CONFLICT(person_id,kind,item_id)
   DO UPDATE SET revision=EXCLUDED.revision,acknowledged_at=NOW()
   RETURNING person_id,item_id,revision
  )
  INSERT INTO portal_announcement_reads(person_id,announcement_id,revision)
  SELECT person_id,item_id::bigint,revision::integer FROM acknowledgment
  ON CONFLICT(person_id,announcement_id)
  DO UPDATE SET revision=EXCLUDED.revision,read_at=NOW()`,
   [id,req.user.level==='admin',req.user.gateType,req.user.personId,revision??null]);
  if(!rowCount){
   const item=await findVisibleAnnouncement(req.user,id);
   if(!item.requires_ack&&(revision===undefined||revision===item.revision))
    throw bad('This announcement does not require acknowledgment.');
   throw bad('This announcement changed. Review it before acknowledging.',409);
  }
  res.json({ok:true});
 });
 app.get('/api/announcements/:id/acknowledgments',...admin,async(req,res)=>{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const {rows}=await pool.query(`SELECT a.title,a.requires_ack,p.id::text,p.name,p.portal_type,k.acknowledged_at
   FROM portal_announcements a
   LEFT JOIN people p ON p.is_active=TRUE AND p.password_hash IS NOT NULL
    AND (p.is_admin=TRUE OR a.audience='all' OR p.portal_type=a.audience)
   LEFT JOIN portal_acknowledgments k ON k.person_id=p.id AND k.kind='announcement'
    AND k.item_id=a.id::text AND k.revision=a.revision::text
   WHERE a.id=$1 AND a.archived=FALSE ORDER BY p.name`,[id]);
  if(!rows.length)throw bad('Announcement not found.',404);
  const {title,requires_ack:requiresAck,id:personId}=rows[0];
  const people=personId===null?[]:rows.map(({title,requires_ack,...person})=>person);
  res.json({title,people,requiresAck});
 });
 registerMemberContent(app,{pool,member,admin,changes});
 function activityPage(resourcesOnly=false){
  const actions=resourcesOnly?"action IN ('resource_added','resource_renamed','resource_trashed') AND ":'';
  return async(req,res)=>{
   let cursor;
   try{cursor=parseTimestampCursor(req.query.before);}catch{throw bad('Invalid activity cursor.');}
   const {rows}=await pool.query(`SELECT id::text,actor_name,action,subject,detail,created_at,
    to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
    FROM activity_log WHERE ${actions}($1::timestamptz IS NULL OR (created_at,id)<($1::timestamptz,$2::bigint))
    ORDER BY created_at DESC,id DESC LIMIT 31`,[cursor.beforeDate,cursor.beforeId]);
   const page=rows.slice(0,30);
   res.json({items:page.map(({cursor_at,...item})=>item),nextCursor:rows.length>30?makeTimestampCursor(page.at(-1)):null});
  };
 }
 app.get('/api/activity',...admin,activityPage());
 app.get('/api/resources/activity',...admin,activityPage(true));
}
module.exports={schema:schema+memberContentSchema,registerPortalFeatures,scopeFrom};
