'use strict';

// The database is authoritative: announcement visibility and acknowledgments
// are never inferred from client-side controls, Drive links, or shared gate access.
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
const RULES_URL='https://www.themoralcoalition.org/member-rules';
function bad(message,status=400){return Object.assign(Error(message),{status});}
function validateAnnouncement(body){
 const title=typeof body?.title==='string'?body.title.trim():'';
 const text=typeof body?.body==='string'?body.body.trim():'';
 const audience=body?.audience??'all';
 if(!title||title.length>180||!text||text.length>3000||!['all','leadership','other'].includes(audience)||
 typeof body?.requires_ack!=='boolean'||typeof body?.pinned!=='boolean')throw bad('Enter a title, body, audience and valid announcement options.');
 return {title,body:text,audience,requires_ack:body.requires_ack,pinned:body.pinned};
}
function rulesVersion(){
 const v=String(process.env.MEMBER_RULES_VERSION||'1');
 return /^[a-zA-Z0-9._-]{1,40}$/.test(v)?v:'1';
}
function scopeFrom(request){
 const scope=request.query?.scope??'member';
 if(!['member','admin'].includes(scope))throw bad('Unknown resource section.');
 if(scope==='admin'&&request.user?.level!=='admin')throw bad('Administrator access required.',403);
 return scope;
}
function registerPortalFeatures(app,{pool,session,requireMember,requireAdmin,db,safeId,recordActivity,parseTimestampCursor,makeTimestampCursor}){
 const member=[session,requireMember,db],admin=[session,requireMember,requireAdmin,db];
 async function changes(actor,action,subject,detail){
  try{await recordActivity(pool,actor,action,subject,detail);}
  catch(e){console.error('Portal audit write failed:',e.code||e.name);}
 }
 async function findVisibleAnnouncement(user,id){
  const {rows}=await pool.query(`SELECT id::text,requires_ack,revision
   FROM portal_announcements WHERE id=$1 AND archived=FALSE
   AND ($2::boolean OR audience='all' OR audience=$3::text)`,[id,user.level==='admin',user.gateType]);
  if(!rows.length)throw bad('Announcement not found.',404);
  return rows[0];
 }
 app.get('/api/announcements',...member,async(req,res,next)=>{try{
  const {rows}=await pool.query(`SELECT a.id::text,a.title,a.body,a.audience,a.requires_ack,a.pinned,a.revision,
   a.creator_name,a.created_at,a.updated_at,
   COALESCE(r.revision=a.revision,FALSE) AS is_read,
   COALESCE(k.revision=a.revision::text,FALSE) AS is_acknowledged
   FROM portal_announcements a
   LEFT JOIN portal_announcement_reads r ON r.announcement_id=a.id AND r.person_id=$1
   LEFT JOIN portal_acknowledgments k ON k.kind='announcement' AND k.item_id=a.id::text AND k.person_id=$1
   WHERE a.archived=FALSE AND ($2::boolean OR a.audience='all' OR a.audience=$3::text)
   ORDER BY a.pinned DESC,a.id DESC LIMIT 100`,
   [req.user.personId,req.user.level==='admin',req.user.gateType]);
  res.json({items:rows,canManage:req.user.level==='admin'});
 }catch(e){next(e);}});
 app.post('/api/announcements',...admin,async(req,res,next)=>{try{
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
   RETURNING announcement_id
  )
  SELECT id::text,title,body,audience,requires_ack,pinned,revision,created_at FROM item`,
   [req.user.personId,a.title,a.body,a.audience,a.requires_ack,a.pinned,req.user.version]);
  if(!rows.length)return res.status(403).json({error:'Administrator access required.'});
  await changes(req.user,'announcement_added',a.title,'Audience: '+a.audience);
  res.status(201).json({item:rows[0]});
 }catch(e){next(e);}});
 app.patch('/api/announcements/:id',...admin,async(req,res,next)=>{try{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const a=validateAnnouncement(req.body);
  const {rows}=await pool.query(`WITH item AS (
   UPDATE portal_announcements SET title=$2,body=$3,audience=$4,requires_ack=$5,pinned=$6,
   revision=revision+1,updated_at=NOW() WHERE id=$1 AND archived=FALSE
   AND EXISTS(SELECT 1 FROM people p WHERE p.id=$7 AND p.is_admin=TRUE AND p.is_active=TRUE AND p.credential_version=$8)
   RETURNING id,title,body,audience,requires_ack,pinned,revision,updated_at
  ), queued AS (
   INSERT INTO portal_announcement_email_recipients(announcement_id,person_id,revision)
   SELECT item.id,p.id,item.revision FROM item JOIN people p ON
    p.is_active=TRUE AND p.password_hash IS NOT NULL AND p.email_announcements_enabled=TRUE
    AND p.email_address IS NOT NULL
    AND (p.is_admin=TRUE OR item.audience='all' OR p.portal_type=item.audience)
   RETURNING announcement_id
  )
  SELECT id::text,title,body,audience,requires_ack,pinned,revision,updated_at FROM item`,
   [id,a.title,a.body,a.audience,a.requires_ack,a.pinned,req.user.personId,req.user.version]);
  if(!rows.length){
   const allowed=await pool.query('SELECT 1 FROM people WHERE id=$1 AND is_admin=TRUE AND is_active=TRUE AND credential_version=$2',
    [req.user.personId,req.user.version]);
   throw bad(allowed.rowCount?'Announcement not found.':'Administrator access required.',allowed.rowCount?404:403);
  }
  await changes(req.user,'announcement_updated',a.title,'Acknowledgments reset after editing');
  res.json({item:rows[0]});
 }catch(e){next(e);}});
 app.delete('/api/announcements/:id',...admin,async(req,res,next)=>{try{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const {rows}=await pool.query(`UPDATE portal_announcements SET archived=TRUE,updated_at=NOW() WHERE id=$1 AND archived=FALSE
   AND EXISTS(SELECT 1 FROM people p WHERE p.id=$2 AND p.is_admin=TRUE AND p.is_active=TRUE AND p.credential_version=$3)
   RETURNING title`,[id,req.user.personId,req.user.version]);
  if(!rows.length){
   const allowed=await pool.query('SELECT 1 FROM people WHERE id=$1 AND is_admin=TRUE AND is_active=TRUE AND credential_version=$2',
    [req.user.personId,req.user.version]);
   throw bad(allowed.rowCount?'Announcement not found.':'Administrator access required.',allowed.rowCount?404:403);
  }
  await changes(req.user,'announcement_archived',rows[0].title,'Kept in database for audit');
  res.json({ok:true});
 }catch(e){next(e);}});
 app.post('/api/announcements/:id/read',...member,async(req,res,next)=>{try{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const item=await findVisibleAnnouncement(req.user,id);
  await pool.query(`INSERT INTO portal_announcement_reads(person_id,announcement_id,revision)
   VALUES($1,$2,$3) ON CONFLICT(person_id,announcement_id)
   DO UPDATE SET revision=EXCLUDED.revision,read_at=NOW()`,[req.user.personId,id,item.revision]);
  res.json({ok:true});
 }catch(e){next(e);}});
 app.post('/api/announcements/:id/acknowledge',...member,async(req,res,next)=>{try{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const item=await findVisibleAnnouncement(req.user,id);
  if(!item.requires_ack)throw bad('This announcement does not require acknowledgment.');
  // One database statement atomically acknowledges and marks the notice read.
  // The client no longer needs a second HTTP request or repeated visibility check.
  await pool.query(`WITH acknowledgment AS (
   INSERT INTO portal_acknowledgments(person_id,kind,item_id,revision)
   VALUES($1,'announcement',$2,$3::text)
   ON CONFLICT(person_id,kind,item_id)
   DO UPDATE SET revision=EXCLUDED.revision,acknowledged_at=NOW()
   RETURNING person_id
  )
  INSERT INTO portal_announcement_reads(person_id,announcement_id,revision)
  SELECT person_id,$2::bigint,$3::integer FROM acknowledgment
  ON CONFLICT(person_id,announcement_id)
  DO UPDATE SET revision=EXCLUDED.revision,read_at=NOW()`,
   [req.user.personId,id,item.revision]);
  res.json({ok:true});
 }catch(e){next(e);}});
 app.get('/api/announcements/:id/acknowledgments',...admin,async(req,res,next)=>{try{
  const id=safeId(req.params.id);if(!id)throw bad('Invalid announcement ID.');
  const {rows:items}=await pool.query('SELECT audience,revision,title,requires_ack FROM portal_announcements WHERE id=$1 AND archived=FALSE',[id]);
  if(!items.length)throw bad('Announcement not found.',404);
  const item=items[0];
  const {rows}=await pool.query(`SELECT p.id::text,p.name,p.portal_type,k.acknowledged_at
   FROM people p LEFT JOIN portal_acknowledgments k ON k.person_id=p.id AND k.kind='announcement'
   AND k.item_id=$1 AND k.revision=$2
   WHERE p.password_hash IS NOT NULL AND ($3='all' OR p.portal_type=$3)
   ORDER BY p.name`,[id,String(item.revision),item.audience]);
  res.json({title:item.title,people:rows,requiresAck:item.requires_ack});
 }catch(e){next(e);}});
 app.get('/api/rules/acknowledgments',...admin,async(req,res,next)=>{try{
  const version=rulesVersion();
  const {rows}=await pool.query(`SELECT p.id::text,p.name,p.portal_type,k.acknowledged_at FROM people p
   LEFT JOIN portal_acknowledgments k ON k.person_id=p.id AND k.kind='rules'
   AND k.item_id='wix-member-rules' AND k.revision=$1
   WHERE p.password_hash IS NOT NULL ORDER BY p.name`,[version]);
  res.json({people:rows,version});
 }catch(e){next(e);}});
 app.get('/api/rules',...member,async(req,res,next)=>{try{
  const v=rulesVersion();
  const {rows}=await pool.query("SELECT acknowledged_at FROM portal_acknowledgments WHERE person_id=$1 AND kind='rules' AND item_id='wix-member-rules' AND revision=$2",[req.user.personId,v]);
  res.json({url:RULES_URL,version:v,acknowledged:!!rows.length,acknowledgedAt:rows[0]?.acknowledged_at||null});
 }catch(e){next(e);}});
 app.post('/api/rules/acknowledge',...member,async(req,res,next)=>{try{
  const v=rulesVersion();
  await pool.query(`INSERT INTO portal_acknowledgments(person_id,kind,item_id,revision)
   VALUES($1,'rules','wix-member-rules',$2) ON CONFLICT(person_id,kind,item_id)
   DO UPDATE SET revision=EXCLUDED.revision,acknowledged_at=NOW()`,[req.user.personId,v]);
  res.json({ok:true,version:v});
 }catch(e){next(e);}});
 app.get('/api/resources/activity',...admin,async(req,res,next)=>{try{
  let cursor;
  try{cursor=parseTimestampCursor(req.query.before);}catch{throw bad('Invalid activity cursor.');}
  const {rows}=await pool.query(`SELECT id::text,actor_name,action,subject,detail,created_at,
   to_char(created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at
   FROM activity_log WHERE action IN ('resource_added','resource_renamed','resource_trashed')
   AND ($1::timestamptz IS NULL OR (created_at,id)<($1::timestamptz,$2::bigint))
   ORDER BY created_at DESC,id DESC LIMIT 31`,[cursor.beforeDate,cursor.beforeId]);
  const page=rows.slice(0,30),last=page.at(-1);
  res.json({items:page.map(({cursor_at,...item})=>item),nextCursor:rows.length>30?makeTimestampCursor(last):null});
 }catch(e){next(e);}});
 return {scopeFrom};
}
module.exports={schema,registerPortalFeatures,scopeFrom};
