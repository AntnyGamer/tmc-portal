'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {schema,registerPortalFeatures}=require('../portal-features');
const FILE='1saPzq4v1GdKX6T23bYT';
const otherFile='1TnC38wNAd8PPkn9eXYz';
async function setup(t){
 const pg=await PGlite.create();
 t.after(()=>pg.close());
 await pg.exec(`
 CREATE TABLE people(
  id BIGSERIAL PRIMARY KEY,name TEXT NOT NULL,portal_type TEXT NOT NULL,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,password_hash TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,credential_version INTEGER NOT NULL DEFAULT 1
 );
 CREATE TABLE activity_log(
  id BIGSERIAL PRIMARY KEY,actor_id BIGINT,actor_name TEXT,action VARCHAR(32),subject VARCHAR(180),detail VARCHAR(450),created_at TIMESTAMPTZ DEFAULT NOW()
 );
 INSERT INTO people(name,portal_type,is_admin,password_hash) VALUES
 ('Admin','leadership',TRUE,'hash'),('Leader','leadership',FALSE,'hash'),
 ('Volunteer','other',FALSE,'hash'),('Unregistered','other',FALSE,NULL);
 `);
 await pg.exec(schema);
 const app=express();app.use(express.json());
 const fakeSession=(req,res,next)=>{
  const role=req.headers['x-account'];
  const ids={admin:'1',leader:'2',volunteer:'3'};
  req.user=ids[role]?{level:role==='admin'?'admin':'member',personId:ids[role],gateType:role==='volunteer'?'other':'leadership',version:1}:null;
  next();
 };
 const member=(req,res,next)=>req.user?next():res.status(401).json({error:'Login required'});
 const admin=(req,res,next)=>req.user?.level==='admin'?next():res.status(403).json({error:'Admin required'});
 registerPortalFeatures(app,{pool:pg,session:fakeSession,requireMember:member,requireAdmin:admin,db:(req,res,next)=>next(),
  safeId:v=>/^[1-9][0-9]{0,17}$/.test(v)?v:null,
  recordActivity:async(db,user,action,subject,detail)=>{
   await db.query('INSERT INTO activity_log(actor_id,actor_name,action,subject,detail) VALUES($1,$2,$3,$4,$5)',
    [user.personId,user.level,action,subject,detail]);
  }});
 app.use('/api',(req,res)=>res.status(404).json({error:'API endpoint not found.'}));
 app.use((err,req,res,next)=>res.status(err.status||500).json({error:err.message}));
 const server=app.listen(0);
 t.after(()=>new Promise(resolve=>server.close(resolve)));
 const base='http://127.0.0.1:'+server.address().port;
 const req=async(path,role,method='GET',body)=>{
  const response=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(role?{'X-Account':role}:{})},
   body:body===undefined?undefined:JSON.stringify(body)});
  return {status:response.status,body:await response.json()};
 };
 return {req,pg};
}
test('announcements enforce audience, admin writes, and revocable acknowledgment revision',async t=>{
 const {req}=await setup(t);
 const a={title:'Leaders only',body:'Review this guidance.',audience:'leadership',requires_ack:true,pinned:true};
 assert.equal((await req('/api/announcements',null)).status,401);
 assert.equal((await req('/api/announcements','volunteer','POST',a)).status,403);
 const made=await req('/api/announcements','admin','POST',a);
 assert.equal(made.status,201);
 const id=made.body.item.id;
 assert.equal((await req('/api/announcements','volunteer')).body.items.length,0);
 assert.equal((await req('/api/announcements/'+id+'/acknowledge','volunteer','POST')).status,404);
 const listed=await req('/api/announcements','leader');
 assert.equal(listed.body.items.length,1);
 assert.equal(listed.body.items[0].is_read,false);
 // A single acknowledgment also marks the announcement read.
 assert.equal((await req('/api/announcements/'+id+'/acknowledge','leader','POST')).status,200);
 const after=await req('/api/announcements','leader');
 assert.equal(after.body.items[0].is_read,true);
 assert.equal(after.body.items[0].is_acknowledged,true);
 const status=await req('/api/announcements/'+id+'/acknowledgments','admin');
 assert.equal(status.body.people.length,2);
 assert.equal(status.body.people.filter(p=>p.acknowledged_at).length,1);
 const update=await req('/api/announcements/'+id,'admin','PATCH',{...a,body:'Revised guidance.'});
 assert.equal(update.status,200);
 const revised=await req('/api/announcements','leader');
 assert.equal(revised.body.items[0].is_acknowledged,false);
 assert.equal(revised.body.items[0].is_read,false);
 // Explicit "Mark read" still works without acknowledging revised content.
 assert.equal((await req('/api/announcements/'+id+'/read','leader','POST')).status,200);
 const readOnly=await req('/api/announcements','leader');
 assert.equal(readOnly.body.items[0].is_read,true);
 assert.equal(readOnly.body.items[0].is_acknowledged,false);
 assert.equal((await req('/api/announcements/'+id,'leader','DELETE')).status,403);
 assert.equal((await req('/api/announcements/'+id,'admin','DELETE')).status,200);
 assert.equal((await req('/api/announcements','leader')).body.items.length,0);
});
test('revoked administrator cannot create, edit, or archive an announcement with stale credentials',async t=>{
 const {req,pg}=await setup(t);
 const original={title:'Before revocation',body:'Original content',audience:'all',requires_ack:false,pinned:false};
 const made=await req('/api/announcements','admin','POST',original);
 assert.equal(made.status,201);
 const id=made.body.item.id;
 // The test's fake session continues to claim Admin, simulating a token
 // validated before another request revoked its database privileges.
 await pg.query('UPDATE people SET is_admin=FALSE,credential_version=credential_version+1 WHERE id=1');
 assert.equal((await req('/api/announcements','admin','POST',{...original,title:'Forbidden new'})).status,403);
 assert.equal((await req('/api/announcements/'+id,'admin','PATCH',{...original,title:'Forbidden edit'})).status,403);
 assert.equal((await req('/api/announcements/'+id,'admin','DELETE')).status,403);
 const {rows}=await pg.query('SELECT title,archived FROM portal_announcements WHERE id=$1',[id]);
 assert.equal(rows[0].title,'Before revocation');
 assert.equal(rows[0].archived,false);
 assert.equal((await pg.query('SELECT COUNT(*)::int AS total FROM portal_announcements')).rows[0].total,1);
});
test('rules acknowledgement is per person and review is admin-only',async t=>{
 const {req}=await setup(t);
 assert.equal((await req('/api/rules/acknowledgments','leader')).status,403);
 const initialRules=await req('/api/rules','volunteer');
 assert.equal(initialRules.body.url,'https://www.themoralcoalition.org/member-rules');
 assert.equal(initialRules.body.acknowledged,false);
 assert.equal((await req('/api/rules/acknowledge','volunteer','POST')).status,200);
 assert.equal((await req('/api/rules','volunteer')).body.acknowledged,true);
 assert.equal((await req('/api/rules','leader')).body.acknowledged,false);
 const review=await req('/api/rules/acknowledgments','admin');
 assert.equal(review.body.people.length,3);
 assert.equal(review.body.people.filter(p=>p.acknowledged_at).length,1);
});
test('announcements, rules and activity remain independent',async t=>{
 const {req,pg}=await setup(t);
 const notice={title:'Rules update',body:'Please read.',audience:'all',requires_ack:true,pinned:false};
 const made=await req('/api/announcements','admin','POST',notice);
 assert.equal(made.status,201);
 assert.equal((await req('/api/announcements/'+made.body.item.id+'/acknowledge','leader','POST')).status,200);
 assert.equal((await req('/api/rules/acknowledge','leader','POST')).status,200);
 assert.equal((await req('/api/resources/activity','admin')).status,200);
 assert.equal((await req('/api/resources/activity','volunteer')).status,403);
});
