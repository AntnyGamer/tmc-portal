'use strict';
const {problem, requiredId, field, choice, canManage, requireManager, transaction, zonedInstant} = require('./member-hub-common');

const DAILY_FEEDBACK_LIMIT = 3;
const schema = `
 CREATE TABLE IF NOT EXISTS hub_polls (
  id BIGSERIAL PRIMARY KEY,
  question VARCHAR(180) NOT NULL,
  options TEXT[] NOT NULL CHECK(cardinality(options) BETWEEN 2 AND 8),
  audience TEXT NOT NULL CHECK(audience IN ('all','leadership','other')),
  anonymous BOOLEAN NOT NULL,
  closes_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE TABLE IF NOT EXISTS hub_poll_votes (
  poll_id BIGINT REFERENCES hub_polls(id) ON DELETE CASCADE,
  person_id BIGINT REFERENCES people(id) ON DELETE CASCADE,
  option_index INTEGER NOT NULL CHECK(option_index BETWEEN 0 AND 7),
  PRIMARY KEY(poll_id,person_id)
 );
 CREATE TABLE IF NOT EXISTS hub_suggestions (
  id BIGSERIAL PRIMARY KEY,
  person_id BIGINT REFERENCES people(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK(kind IN ('suggestion','feedback','event')),
  title VARCHAR(180) NOT NULL,
  body VARCHAR(3000) NOT NULL,
  status TEXT NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','reviewing','planned','closed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE INDEX IF NOT EXISTS hub_suggestions_person ON hub_suggestions(person_id,id DESC);
`;

async function voteOnPoll(db, actor, id, index, manage = false) {
 const {rows:[item]} = await db.query(`SELECT question,cardinality(options) AS count,
  (closed_at IS NOT NULL OR COALESCE(closes_at<=NOW(),FALSE)) AS closed FROM hub_polls
  WHERE id=$1 AND (audience='all' OR audience=$2 OR $3) FOR UPDATE`,
 [id,actor.gateType,manage]);
 if (!item) throw problem('Poll not available.',404);
 if (item.closed) throw problem('Voting has closed.',409);
 if (!Number.isInteger(index) || index < 0 || index >= item.count) throw problem('Select a valid option.');
 const {rowCount} = await db.query(`INSERT INTO hub_poll_votes(poll_id,person_id,option_index) VALUES($1,$2,$3)
  ON CONFLICT DO NOTHING`,[id,actor.personId,index]);
 if (!rowCount) throw problem('You already voted in this poll.',409);
 return {question:item.question};
}

function registerEngagement(app, {pool,session,requireMember,safeId,recordActivity}) {
 const member = [session,requireMember];
 const manager = [...member,requireManager('engagement')];
 app.get('/api/hub/engagement', ...member, async (req,res) => {
  const id = req.user.personId;
  const manages = canManage(req.user,'engagement');
  const [polls,suggestions] = await Promise.all([
   pool.query(`WITH visible AS (
    SELECT p.id,p.question,p.options,p.anonymous,p.audience,p.closes_at,
     (p.closed_at IS NOT NULL OR COALESCE(p.closes_at<=NOW(),FALSE)) AS closed,v.option_index
    FROM hub_polls p LEFT JOIN hub_poll_votes v ON v.poll_id=p.id AND v.person_id=$1
    WHERE $2 OR p.audience='all' OR p.audience=$3 ORDER BY p.id DESC LIMIT 50
   ) SELECT v.id::text AS id,v.question,v.options,v.anonymous,v.audience,v.closes_at,v.closed,v.option_index, CASE WHEN ($2 AND NOT v.anonymous) OR v.closed THEN
    (SELECT json_object_agg(x.option_index,x.count) FROM (
     SELECT option_index,count(*)::int AS count FROM hub_poll_votes WHERE poll_id=v.id GROUP BY option_index
    ) x) END AS results FROM visible v ORDER BY v.id DESC`,[id,manages,req.user.gateType]),
   pool.query(`SELECT s.id::text,s.kind,s.title,s.body,s.status,s.created_at,CASE WHEN $2 THEN p.name END AS name
    FROM hub_suggestions s LEFT JOIN people p ON p.id=s.person_id
    WHERE s.person_id=$1 OR $2 ORDER BY s.id DESC LIMIT 100`,[id,manages])
  ]);
  res.json({polls:polls.rows,suggestions:suggestions.rows,canManage:manages});
 });
 app.post('/api/hub/polls', ...manager, async (req,res) => {
  const body = req.body || {};
  const question = field(body.question,'a question',180,true);
  if (!Array.isArray(body.options) || body.options.length<2 || body.options.length>8) throw problem('Enter between two and eight options.');
  const options = body.options.map(option => field(option,'an option',130,true));
  if (new Set(options.map(option=>option.toLowerCase())).size !== options.length) throw problem('Use distinct options.');
  const audience = choice(body.audience,['all','leadership','other'],'audience');
  const closesAt = body.closes ? zonedInstant(body.closes,body.time_zone,body.occurrence) : null;
  if (closesAt && closesAt <= new Date()) throw problem('The end time must be in the future.');
  const item = await transaction(pool,req.user,async (db,actor) => {
   const result = await db.query('INSERT INTO hub_polls(question,options,audience,anonymous,closes_at) VALUES($1,$2,$3,$4,$5) RETURNING id::text',
    [question,options,audience,body.anonymous===true,closesAt]);
   await recordActivity(db,actor,'poll_created',question);
   return result.rows[0];
  },'engagement');
  res.status(201).json({item});
 });
 app.post('/api/hub/polls/:id/vote', ...member, async (req,res) => {
  const id = requiredId(req.params.id,safeId);
  const index = req.body?.option;
  await transaction(pool,req.user,async (db,actor) => {
   await voteOnPoll(db,actor,id,index,canManage(actor,'engagement'));
  });
  res.json({ok:true});
 });
 app.post('/api/hub/polls/:id/close', ...manager, async (req,res) => {
  const id = requiredId(req.params.id,safeId);
  await transaction(pool,req.user,async (db,actor) => {
   const {rows:[poll]} = await db.query('UPDATE hub_polls SET closed_at=NOW() WHERE id=$1 AND closed_at IS NULL AND (closes_at IS NULL OR closes_at>NOW()) RETURNING question',[id]);
   if (!poll) {
    if (!(await db.query('SELECT 1 FROM hub_polls WHERE id=$1',[id])).rowCount) throw problem('Poll not available.',404);
    return;
   }
   await recordActivity(db,actor,'poll_closed',poll.question);
  },'engagement');
  res.json({ok:true});
 });
 app.get('/api/hub/polls/:id/responses', ...manager, async (req,res) => {
  const id = requiredId(req.params.id,safeId);
  const {rows} = await pool.query(`SELECT p.name,v.option_index FROM hub_poll_votes v
   JOIN hub_polls poll ON poll.id=v.poll_id AND NOT poll.anonymous JOIN people p ON p.id=v.person_id
   WHERE v.poll_id=$1 ORDER BY p.name`,[id]);
  res.json({items:rows});
 });
 app.post('/api/hub/suggestions', ...member, async (req,res) => {
  const kind = choice(req.body?.kind,['suggestion','feedback','event'],'feedback type');
  const title = field(req.body?.title,'a title',180,true);
  const message = field(req.body?.body,'a message',3000,true);
  await transaction(pool,req.user,async (db,actor) => {
   await db.query('SELECT pg_advisory_xact_lock(215,hashtext($1))',[actor.personId]);
   const {rows:[recent]} = await db.query(`SELECT count(*)::int AS count FROM (
    SELECT 1 FROM hub_suggestions WHERE person_id=$1 AND created_at>=NOW()-INTERVAL '24 hours' LIMIT $2
   ) recent`,[actor.personId,DAILY_FEEDBACK_LIMIT]);
   if (recent.count>=DAILY_FEEDBACK_LIMIT) throw problem('You can submit up to three messages every 24 hours.',429);
   await db.query('INSERT INTO hub_suggestions(person_id,kind,title,body) VALUES($1,$2,$3,$4)',[actor.personId,kind,title,message]);
  });
  res.status(201).json({ok:true});
 });
 app.patch('/api/hub/suggestions/:id', ...manager, async (req,res) => {
  const id = requiredId(req.params.id,safeId);
  const status = choice(req.body?.status,['submitted','reviewing','planned','closed'],'moderation status');
  await transaction(pool,req.user,async (db,actor) => {
   const {rowCount} = await db.query('UPDATE hub_suggestions SET status=$2 WHERE id=$1 AND status<>$2',[id,status]);
   if (!rowCount) {
    if (!(await db.query('SELECT 1 FROM hub_suggestions WHERE id=$1',[id])).rowCount) throw problem('Message not found.',404);
    return;
   }
   await recordActivity(db,actor,'suggestion_reviewed','Member feedback',status);
  },'engagement');
  res.json({ok:true});
 });
}

module.exports = {schema,registerEngagement,voteOnPoll};
