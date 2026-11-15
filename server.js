'use strict';
const express = require('express');
const pg = require('pg');
const crypto = require('node:crypto');
const path = require('node:path');
const {promisify}=require('node:util');
const scrypt=promisify(crypto.scrypt);

const RANKS = Object.freeze([
 'President','Vice President','Treasurer','Secretary','Executive Director',
 'Chief Communications Officer','Chief Outreach Officer','Chief Membership Officer',
 'Chapter Director','Membership Director','Events Director','Community Outreach Director',
 'Communications Director','Social Media Outreach Director','Digital Content Director',
 'Volunteer Coordinator','Education Director','Donations Manager','Standards Director'
]);
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use((req,res,next)=>{
 res.setHeader('X-Content-Type-Options','nosniff');
 res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Referrer-Policy','no-referrer');
 res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
 res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
 if(process.env.NODE_ENV==='production')res.setHeader('Strict-Transport-Security','max-age=31536000; includeSubDomains');
 if(req.path.startsWith('/api/'))res.setHeader('Cache-Control','no-store');
 next();
});
app.use('/api',restrictOrigin,(req,res,next)=>{
 const hasBody=Number(req.headers['content-length'])>0||req.headers['transfer-encoding'];
 if(hasBody&&['POST','PUT','PATCH','DELETE'].includes(req.method)&&!req.is('application/json'))return res.status(415).json({error:'Send request bodies as application/json.'});
 next();
});
app.use(express.json({limit:'12kb'}));
app.use(express.static(path.join(__dirname,'public'),{index:false,redirect:false,dotfiles:'deny',maxAge:'1h',setHeaders:(res,file)=>{
 if(file.endsWith('.html'))res.setHeader('Cache-Control','no-cache');
 else if(/\.[a-f0-9]{12}\.(?:js|css|png|webp)$/.test(file))res.setHeader('Cache-Control','public, max-age=31536000, immutable');
}}));
const PORT=Number(process.env.PORT)||3000;
const SESSION_KEY=process.env.SESSION_KEY||'';
const PASSWORD_HASH=process.env.VIEW_PASSWORD_HASH||'';
const DATABASE_URL=process.env.DATABASE_URL||'';
const TEST_MODE=process.env.NODE_ENV==='test';
if(!TEST_MODE&&(!SESSION_KEY||!PASSWORD_HASH||!DATABASE_URL)){
 console.error('Missing a required secret or DATABASE_URL');process.exit(1);
}
const pool=DATABASE_URL?new pg.Pool({connectionString:DATABASE_URL,max:5,connectionTimeoutMillis:8000,idleTimeoutMillis:30000,statement_timeout:10000,query_timeout:12000,idle_in_transaction_session_timeout:15000}):null;
if(pool)pool.on('error',error=>console.error('Database connection error:',error.code||error.name));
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
 if(!['gate','member','admin'].includes(p.level)||!Number.isSafeInteger(p.exp)||p.exp<=Date.now())return null;
 if(!/^[a-f0-9]{64}$/.test(p.sid||''))return null;
 if(p.level!=='gate'&&(!/^[0-9]+$/.test(String(p.personId))||!Number.isSafeInteger(p.version)))return null;
 return p;
}catch{return null;}}
async function setSession(res,level,personId=null,version=null,previousId=null,requirePrevious=false){
 const duration=level==='admin'?8*60*60_000:level==='member'?24*60*60_000:60*60_000;
 const payload={level,exp:Date.now()+duration,sid:crypto.randomBytes(32).toString('hex')};
 if(level!=='gate'){payload.personId=String(personId);payload.version=version;}
 await initDb();
 const result=await pool.query(`WITH previous AS (DELETE FROM portal_sessions WHERE id=$1 RETURNING id)
 INSERT INTO portal_sessions(id,person_id,expires_at)
 SELECT $2,$3,$4 WHERE $5::boolean=FALSE OR EXISTS(SELECT 1 FROM previous) RETURNING id`,
 [previousId,payload.sid,personId,new Date(payload.exp),requirePrevious]);
 if(!result.rowCount){clearSession(res);const error=Error('Your session has ended. Enter the shared password again.');error.status=401;throw error;}
 const cookie=sign(payload);const secure=process.env.NODE_ENV==='production'?'; Secure':'';
 res.setHeader('Set-Cookie',`tmc_session=${cookie}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(duration/1000)}${secure}`);
}
function clearSession(res){res.setHeader('Set-Cookie',`tmc_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${process.env.NODE_ENV==='production'?'; Secure':''}`);}
function currentUser(req){return unsign(cookies(req).tmc_session||'');}
const attempts=new Map();
function throttle(scope){return(req,res,next)=>{
 const now=Date.now(),ip=req.ip||'unknown';
 for(const [key,value] of attempts)if(now>=value.until)attempts.delete(key);
 const keys=[`${scope}:ip:${ip}`];
 if(scope==='member'&&safeId(req.body?.person_id))keys.push(`${scope}:person:${req.body.person_id}`);
 const entries=keys.map(key=>[key,attempts.get(key)||{count:0,until:now+15*60_000}]);
 const blocked=entries.find(([,value])=>value.count>=10);
 if(blocked||attempts.size+entries.filter(([key])=>!attempts.has(key)).length>10000){
  res.setHeader('Retry-After',String(blocked?Math.max(1,Math.ceil((blocked[1].until-now)/1000)):60));
  return res.status(429).json({error:'Too many attempts. Try again later.'});
 }
 for(const [key,value] of entries){value.count++;attempts.set(key,value);}
 req.loginAttempt=keys;next();
};}
function correctLogin(req){for(const key of req.loginAttempt||[])attempts.delete(key);}
function restrictOrigin(req,res,next){
 if(['POST','PUT','PATCH','DELETE'].includes(req.method)){
  const origin=req.headers.origin;
  if(origin){try{if(new URL(origin).origin!==`${req.protocol}://${req.headers.host}`)return res.status(403).json({error:'Invalid request origin.'});}catch{return res.status(403).json({error:'Invalid request origin.'});}}
  else if(req.headers['sec-fetch-site']==='cross-site')return res.status(403).json({error:'Invalid request origin.'});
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
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(name,rank)
 );
 ALTER TABLE people ADD COLUMN IF NOT EXISTS roles TEXT[] NOT NULL DEFAULT '{}';
 ALTER TABLE people ADD COLUMN IF NOT EXISTS password_hash TEXT;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS credential_version INTEGER NOT NULL DEFAULT 1;
 ALTER TABLE people ADD COLUMN IF NOT EXISTS is_admin BOOLEAN NOT NULL DEFAULT FALSE;
 UPDATE people SET roles=ARRAY[rank] WHERE cardinality(roles)=0;
 CREATE TABLE IF NOT EXISTS tasks (
  id BIGSERIAL PRIMARY KEY,
  person_id BIGINT NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  title VARCHAR(180) NOT NULL,
  notes VARCHAR(1200) NOT NULL DEFAULT '',
  status VARCHAR(12) NOT NULL CHECK(status IN ('current','future','completed')),
  due_date DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
 CREATE INDEX IF NOT EXISTS tasks_person_status ON tasks(person_id,status);
 CREATE INDEX IF NOT EXISTS tasks_archive_order ON tasks(COALESCE(completed_at,created_at) DESC,id DESC) WHERE status='completed';
 CREATE TABLE IF NOT EXISTS portal_sessions (
  id VARCHAR(64) PRIMARY KEY,
  person_id BIGINT REFERENCES people(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL
 );
 CREATE INDEX IF NOT EXISTS portal_sessions_expiry ON portal_sessions(expires_at);
 `);
 if(process.env.BOOTSTRAP_OWNER_PASSWORD_HASH){
  await pool.query("UPDATE people SET password_hash=$1,is_admin=TRUE,credential_version=credential_version+1 WHERE id=1 AND name='Anthony Bongiovanni' AND password_hash IS NULL",[process.env.BOOTSTRAP_OWNER_PASSWORD_HASH]);
 }
}
async function db(req,res,next){try{if(pool)await initDb();else if(!TEST_MODE)throw Error('Missing pool');next();}catch(err){console.error('Database unavailable:',err.code||err.name);res.status(503).json({error:'Database temporarily unavailable.'});}}
async function session(req,res,next){
 const u=currentUser(req);
 if(!u){req.user=null;return next();}
 try{
  await initDb();
  const {rows}=await pool.query(`SELECT s.id,p.id::text AS person_id,p.name,p.credential_version,p.is_admin
   FROM portal_sessions s LEFT JOIN people p ON p.id=s.person_id
   WHERE s.id=$1 AND s.expires_at>NOW()`,[u.sid]);
  const row=rows[0];
  if(row&&u.level==='gate'&&row.person_id===null){req.user=u;return next();}
  if(row&&sameId(row.person_id,u.personId)&&row.credential_version===u.version){req.user={...u,level:row.is_admin?'admin':'member',personName:row.name};return next();}
  clearSession(res);req.user=null;next();
 }catch(e){console.error('Session validation failed:',e.code||e.name);res.status(503).json({error:'Unable to validate login.'});}
}
function requireGate(req,res,next){if(!req.user)return res.status(401).json({error:'Enter the shared password first.'});next();}
function requireMember(req,res,next){if(!req.user||req.user.level==='gate')return res.status(401).json({error:'Please select your name and sign in.'});next();}
function requireAdmin(req,res,next){if(req.user?.level!=='admin')return res.status(403).json({error:'Administrator access required.'});next();}
function cleanString(v,n){return typeof v==='string'?v.trim().slice(0,n):'';}
function validRoles(roles){return Array.isArray(roles)&&roles.length>=1&&roles.length<=RANKS.length&&roles.every(r=>typeof r==='string'&&RANKS.includes(r))&&new Set(roles).size===roles.length;}
function sortedRoles(roles){return [...roles].sort((a,b)=>RANKS.indexOf(a)-RANKS.indexOf(b));}
function validNewPassword(password){return typeof password==='string'&&password.length>=8&&password.length<=128;}
function safeId(v){const s=String(v||'');return /^[0-9]{1,18}$/.test(s)?s:null;}
function sameId(a,b){return a!=null&&b!=null&&String(a)===String(b);}
async function peopleWrite(user,work){
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query('SELECT pg_advisory_xact_lock(214,1)');
  const actor=await client.query('SELECT is_admin,credential_version FROM people WHERE id=$1',[user.personId]);
  let result;
  if(!actor.rows[0]?.is_admin||actor.rows[0].credential_version!==user.version)result={status:403,body:{error:'Administrator access required.'}};
  else result=await work(client);
  await client.query('COMMIT');return result;
 }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
}
app.get('/health',(req,res)=>res.json({ok:true}));
app.get('/api/session',session,(req,res)=>res.json({stage:req.user?.level||'locked',admin:req.user?.level==='admin',personId:req.user?.personId||null,personName:req.user?.personName||null}));
app.post('/api/login',throttle('gate'),async(req,res,next)=>{try{
 if(!await verifyPassword(req.body?.password,PASSWORD_HASH))return res.status(401).json({error:'Incorrect shared password.'});
 await setSession(res,'gate',null,null,currentUser(req)?.sid||null);
 correctLogin(req);res.json({ok:true});
 }catch(error){next(error);}
});
app.get('/api/people-options',session,requireGate,db,async(req,res,next)=>{try{
 const {rows}=await pool.query('SELECT id::text,name FROM people ORDER BY name');res.json({people:rows});
}catch(err){next(err);}});
app.post('/api/member',session,requireGate,throttle('member'),db,async(req,res,next)=>{try{
 const personId=safeId(req.body?.person_id),password=req.body?.password;
 if(!personId||typeof password!=='string')return res.status(400).json({error:'Select your name and enter your personal password.'});
 const {rows}=await pool.query('SELECT id::text,name,password_hash,credential_version,is_admin FROM people WHERE id=$1',[personId]);
 const p=rows[0];
 if(!p?.password_hash||!await verifyPassword(password,p.password_hash)){
  return res.status(401).json({error:'Incorrect personal password, or your password has not been set by an administrator.'});
 }
 await setSession(res,p.is_admin?'admin':'member',p.id,p.credential_version,req.user.sid,true);
 correctLogin(req);res.json({ok:true,admin:p.is_admin,personId:p.id,personName:p.name});
}catch(err){next(err);}});
app.post('/api/lock',async(req,res,next)=>{try{
 const user=currentUser(req);
 if(user){await initDb();await pool.query('DELETE FROM portal_sessions WHERE id=$1',[user.sid]);}
 clearSession(res);res.json({ok:true});
 }catch(error){next(error);}
});
app.get('/api/overview',session,requireMember,db,async(req,res,next)=>{try{
 const activeOnly=req.query.active==='1';
 const [p,t]=await Promise.all([
  pool.query('SELECT id::text,name,rank,roles,is_admin,(password_hash IS NOT NULL) AS has_password FROM people ORDER BY name'),
  pool.query("SELECT id::text,person_id::text,title,notes,status,to_char(due_date,'YYYY-MM-DD') AS due_date,completed_at FROM tasks"+(activeOnly?" WHERE status IN ('current','future')":'')+" ORDER BY created_at DESC")
 ]);
 res.json({ranks:RANKS,people:p.rows.map(x=>req.user.level==='admin'?x:{id:x.id,name:x.name,rank:x.rank,roles:x.roles}),tasks:t.rows});
}catch(err){next(err);}});
app.get('/api/archive',session,requireMember,db,async(req,res,next)=>{try{
 let beforeDate=null,beforeId=null;
 if(req.query.before!==undefined){
  try{
   if(typeof req.query.before!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(req.query.before))throw Error();
   const cursor=JSON.parse(Buffer.from(req.query.before,'base64url').toString('utf8'));
   if(!safeId(cursor.id)||typeof cursor.at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/.test(cursor.at)||new Date(cursor.at).toISOString()!==cursor.at.replace(/(\.\d{3})\d{3}Z$/,'$1Z'))throw Error();
   beforeDate=cursor.at;beforeId=cursor.id;
  }catch{return res.status(400).json({error:'Invalid archive cursor.'});}
 }
 const result=await pool.query(`SELECT id::text,person_id::text,title,notes,status,to_char(due_date,'YYYY-MM-DD') AS due_date,
 COALESCE(completed_at,created_at) AS completed_at,
 to_char(COALESCE(completed_at,created_at) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at FROM tasks
 WHERE status='completed' AND ($1::timestamptz IS NULL OR (COALESCE(completed_at,created_at),id)<($1::timestamptz,$2::bigint))
 ORDER BY COALESCE(completed_at,created_at) DESC,id DESC LIMIT 51`,[beforeDate,beforeId]);
 const page=result.rows.slice(0,50),last=page.at(-1);
 const tasks=page.map(({cursor_at,...task})=>task);
 const nextCursor=result.rows.length>50?Buffer.from(JSON.stringify({id:last.id,at:last.cursor_at})).toString('base64url'):null;
 res.json({tasks,nextCursor});
}catch(error){next(error);}});
app.post('/api/people',session,requireMember,requireAdmin,db,async(req,res,next)=>{try{
 const name=cleanString(req.body?.name,100),roles=req.body?.roles,password=req.body?.password,isAdmin=req.body?.is_admin===true;
 if(!name||!validRoles(roles)||((password!==undefined&&password!=='')&&!validNewPassword(password)))return res.status(400).json({error:'Enter a name and one or more roles. A personal password is optional, but must be 8 to 128 characters if provided.'});
 const ranks=sortedRoles(roles);
 const passwordHash=password?await encodePassword(password):null;
 const result=await peopleWrite(req.user,async client=>{
  const conflict=await client.query('SELECT id FROM people WHERE lower(name)=lower($1) LIMIT 1',[name]);
  if(conflict.rowCount)return {status:409,body:{error:'A person with that name already exists. Edit their roles instead.'}};
  const {rows}=await client.query('INSERT INTO people(name,rank,roles,password_hash,is_admin) VALUES($1,$2,$3,$4,$5) RETURNING id::text,name,rank,roles,is_admin,(password_hash IS NOT NULL) AS has_password',[name,ranks[0],ranks,passwordHash,isAdmin]);
  return {status:201,body:rows[0]};
 });
 res.status(result.status).json(result.body);
}catch(err){if(err.code==='23505')return res.status(409).json({error:'That person already exists.'});next(err);}});
app.patch('/api/people/:id',session,requireMember,requireAdmin,db,async(req,res,next)=>{try{
 const id=safeId(req.params.id),name=cleanString(req.body?.name,100),roles=req.body?.roles,password=req.body?.password,isAdmin=req.body?.is_admin;
 if(!id||!name||!validRoles(roles)||typeof isAdmin!=='boolean')return res.status(400).json({error:'Provide a name, one or more roles, and admin access setting.'});
 if(password!==undefined&&password!==''&&!validNewPassword(password))return res.status(400).json({error:'Personal passwords must be 8 to 128 characters long.'});
 const ranks=sortedRoles(roles);
 const passwordHash=password?await encodePassword(password):null;
 const result=await peopleWrite(req.user,async client=>{
  const conflict=await client.query('SELECT id FROM people WHERE lower(name)=lower($1) AND id<>$2 LIMIT 1',[name,id]);
  if(conflict.rowCount)return {status:409,body:{error:'Another person already has that name.'}};
  if(!isAdmin){
   const current=await client.query('SELECT is_admin,(password_hash IS NOT NULL) AS has_password FROM people WHERE id=$1',[id]);
   if(!current.rowCount)return {status:404,body:{error:'Person not found.'}};
   if(current.rows[0].is_admin&&current.rows[0].has_password){
    const admins=await client.query('SELECT COUNT(*)::int AS total FROM people WHERE is_admin=TRUE AND password_hash IS NOT NULL');
    if(admins.rows[0].total<=1)return {status:400,body:{error:'At least one administrator with a password must remain.'}};
   }
  }
  const {rows}=await client.query(`UPDATE people SET name=$1,rank=$2,roles=$3,password_hash=CASE WHEN $4::text IS NULL THEN password_hash ELSE $4 END,credential_version=CASE WHEN $4::text IS NULL AND is_admin=$6 THEN credential_version ELSE credential_version+1 END,is_admin=$6 WHERE id=$5 RETURNING id::text,name,rank,roles,is_admin,(password_hash IS NOT NULL) AS has_password`,[name,ranks[0],ranks,passwordHash,id,isAdmin]);
  return rows.length?{status:200,body:rows[0]}:{status:404,body:{error:'Person not found.'}};
 });
 res.status(result.status).json(result.body);
}catch(err){if(err.code==='23505')return res.status(409).json({error:'Person already exists.'});next(err);}});
app.delete('/api/people/:id',session,requireMember,requireAdmin,db,async(req,res,next)=>{try{
 const id=safeId(req.params.id);if(!id)return res.status(400).json({error:'Invalid person.'});
 if(id===req.user.personId)return res.status(400).json({error:'You cannot delete your own logged-in profile.'});
 const result=await peopleWrite(req.user,async client=>{
  const check=await client.query('SELECT is_admin,(password_hash IS NOT NULL) AS has_password FROM people WHERE id=$1',[id]);
  if(check.rows[0]?.is_admin&&check.rows[0].has_password){
   const admins=await client.query('SELECT COUNT(*)::int AS total FROM people WHERE is_admin=TRUE AND password_hash IS NOT NULL');
   if(admins.rows[0].total<=1)return {status:400,body:{error:'At least one administrator with a password must remain.'}};
  }
  const deleted=await client.query('DELETE FROM people WHERE id=$1 RETURNING id',[id]);
  return deleted.rowCount?{status:200,body:{ok:true}}:{status:404,body:{error:'Person not found.'}};
 });
 res.status(result.status).json(result.body);
}catch(err){next(err);}});
function parseTask(b){
 const title=cleanString(b?.title,180),notes=cleanString(b?.notes,1200),status=cleanString(b?.status,12),personId=safeId(b?.person_id),dueDate=b?.due_date||null;
 if(!title||!['current','future','completed'].includes(status)||!personId)return {error:'Provide a title, person, and status.'};
 if(dueDate){const date=typeof dueDate==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(dueDate)?new Date(dueDate+'T12:00:00Z'):null;if(!date||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==dueDate||dueDate<'0001-01-01')return {error:'Invalid due date.'};}
 return {title,notes,status,personId,dueDate};
}
app.post('/api/tasks',session,requireMember,requireAdmin,db,async(req,res,next)=>{try{
 const p=parseTask(req.body);if(p.error)return res.status(400).json({error:p.error});
 if(p.status==='completed')return res.status(400).json({error:'Assign the task first. Only the assigned person can mark it completed.'});
 const r=await pool.query("INSERT INTO tasks(person_id,title,notes,status,due_date) VALUES($1,$2,$3,$4,$5) RETURNING id::text",[p.personId,p.title,p.notes,p.status,p.dueDate]);res.status(201).json(r.rows[0]);
}catch(err){if(err.code==='23503')return res.status(400).json({error:'Person not found.'});next(err);}});
app.patch('/api/tasks/:id',session,requireMember,requireAdmin,db,async(req,res,next)=>{try{
 const id=safeId(req.params.id),p=parseTask(req.body);if(!id||p.error)return res.status(400).json({error:p.error||'Invalid task.'});
 const before=await pool.query('SELECT person_id::text,status FROM tasks WHERE id=$1',[id]);
 if(!before.rowCount)return res.status(404).json({error:'Task not found.'});
 if(p.status==='completed'&&before.rows[0].status!=='completed'){return res.status(403).json({error:'To complete a task, its assigned person must use the Done button.'});}
 const r=await pool.query("UPDATE tasks SET person_id=$1,title=$2,notes=$3,status=$4,due_date=$5,completed_at=CASE WHEN $4='completed' THEN COALESCE(completed_at,NOW()) ELSE NULL END,updated_at=NOW() WHERE id=$6 RETURNING id::text",[p.personId,p.title,p.notes,p.status,p.dueDate,id]);
 if(!r.rowCount)return res.status(404).json({error:'Task not found.'});res.json({ok:true});
}catch(err){if(err.code==='23503')return res.status(400).json({error:'Person not found.'});next(err);}});
app.post('/api/tasks/:id/complete',session,requireMember,db,async(req,res,next)=>{try{
 const id=safeId(req.params.id);if(!id)return res.status(400).json({error:'Invalid task.'});
 const r=await pool.query(`UPDATE tasks SET status='completed',completed_at=NOW(),updated_at=NOW()
 WHERE id=$1 AND status IN ('current','future') AND person_id=$2::bigint
 RETURNING id::text`,[id,req.user.personId]);
 if(!r.rowCount)return res.status(403).json({error:'Only the assigned person can complete this task, or it has already been completed.'});
 res.json({ok:true});
}catch(err){next(err);}});
app.delete('/api/tasks/:id',session,requireMember,requireAdmin,db,async(req,res,next)=>{try{
 const id=safeId(req.params.id);if(!id)return res.status(400).json({error:'Invalid task.'});
 const r=await pool.query('DELETE FROM tasks WHERE id=$1 RETURNING id',[id]);if(!r.rowCount)return res.status(404).json({error:'Task not found.'});res.json({ok:true});
}catch(err){next(err);}});
app.use('/api',(req,res)=>res.status(404).json({error:'API endpoint not found.'}));
app.get(['/roles','/roles/'],(req,res)=>{res.setHeader('Cache-Control','no-cache');res.sendFile(path.join(__dirname,'public','roles.html'));});
app.get('/',(req,res)=>{res.setHeader('Cache-Control','no-cache');res.sendFile(path.join(__dirname,'public','index.html'));});
app.use((req,res)=>res.status(404).type('text').send('Not found.'));
app.use((err,req,res,next)=>{
 if(res.headersSent)return next(err);
 if(err.type==='entity.parse.failed')return res.status(400).json({error:'Invalid JSON request body.'});
 if(err.type==='entity.too.large')return res.status(413).json({error:'Request body too large.'});
 const status=[400,401,403,404,409,415,429,503].includes(err.status)?err.status:500;
 if(status===500)console.error('Request error:',err.code||err.name||'Error');
 res.status(status).json({error:status===500?'Something went wrong.':err.message});
});
if(require.main===module)initDb().then(()=>{
 const server=app.listen(PORT,'0.0.0.0',()=>console.log(`TMC Portal listening on ${PORT}`));
 const cleanup=setInterval(()=>pool.query('DELETE FROM portal_sessions WHERE expires_at<=NOW()').catch(error=>console.error('Session cleanup failed:',error.code||error.name)),15*60_000);cleanup.unref();
 const stop=()=>{clearInterval(cleanup);server.close(()=>pool.end().then(()=>process.exit(0)));setTimeout(()=>process.exit(1),25000).unref();};
 process.once('SIGTERM',stop);process.once('SIGINT',stop);
}).catch(error=>{console.error('Portal initialization failed:',error.code||error.name);process.exit(1);});
module.exports={app,RANKS,hashPassword,encodePassword,verifyPassword,sign,unsign,validRoles,sortedRoles};
