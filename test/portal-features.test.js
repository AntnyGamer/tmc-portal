'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {PGlite}=require('@electric-sql/pglite');
const {schema,registerPortalFeatures}=require('../src/portal/portal-features');
const {schema:profileSchema}=require('../src/portal/member-profile');
async function setup(t){
 const pg=await PGlite.create();
 t.after(()=>pg.close());
 await pg.exec(`
 CREATE TABLE people(
  id BIGSERIAL PRIMARY KEY,name TEXT NOT NULL,portal_type TEXT NOT NULL,
  extra_permissions TEXT[],is_admin BOOLEAN NOT NULL DEFAULT FALSE,password_hash TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,credential_version INTEGER NOT NULL DEFAULT 1,
  email_address TEXT,email_announcements_enabled BOOLEAN NOT NULL DEFAULT FALSE
 );
 CREATE TABLE activity_log(
  id BIGSERIAL PRIMARY KEY,actor_id BIGINT,actor_name TEXT,action VARCHAR(32),subject VARCHAR(180),detail VARCHAR(450),created_at TIMESTAMPTZ DEFAULT NOW()
 );
 INSERT INTO people(name,portal_type,is_admin,password_hash) VALUES
 ('Admin','leadership',TRUE,'hash'),('Leader','leadership',FALSE,'hash'),
 ('Volunteer','other',FALSE,'hash'),('Unregistered','other',FALSE,NULL);
 `);
 await pg.exec(schema+profileSchema);
 const app=express();app.use(express.json());
 const fakeSession=(req,res,next)=>{
  const role=req.headers['x-account'];
  const ids={admin:'1',leader:'2',volunteer:'3'};
  req.user=ids[role]?{level:role==='admin'?'admin':'member',personId:ids[role],gateType:role==='volunteer'?'other':'leadership',version:1}:null;
  next();
 };
 const member=(req,res,next)=>req.user?next():res.status(401).json({error:'Login required'});
 const admin=(req,res,next)=>req.user?.level==='admin'?next():res.status(403).json({error:'Admin required'});
 registerPortalFeatures(app,{pool:pg,session:fakeSession,requireMember:member,requireAdmin:admin,
  safeId:v=>/^[1-9][0-9]{0,17}$/.test(v)?v:null,
  parseTimestampCursor:encoded=>{
   if(encoded===undefined)return {beforeDate:null,beforeId:null};
   if(!/^[A-Za-z0-9_-]{1,256}$/.test(encoded))throw Error('Invalid cursor');
   const {id,at}=JSON.parse(Buffer.from(encoded,'base64url').toString('utf8'));
   if(!/^[1-9][0-9]{0,17}$/.test(id)||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/.test(at))throw Error('Invalid cursor');
   return {beforeDate:at,beforeId:id};
  },
  makeTimestampCursor:entry=>Buffer.from(JSON.stringify({id:entry.id,at:entry.cursor_at})).toString('base64url'),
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
 return {req,pg,base};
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
 assert.equal(revised.body.items[0].is_read,true,'editing preserves read status');
 const acknowledge='/api/announcements/'+id+'/acknowledge';
 assert.equal((await req(acknowledge,'leader','POST',{revision:listed.body.items[0].revision})).status,409);
 assert.equal((await req(acknowledge,'leader','POST')).status,409);
 assert.equal((await req(acknowledge,'leader','POST',{revision:'2'})).status,400);
 const read='/api/announcements/'+id+'/read';
 assert.equal((await req(read,'leader','POST',{revision:listed.body.items[0].revision})).status,200);
 assert.equal((await req(read,'leader','POST')).status,200);
 assert.equal((await req(read,'leader','POST',{revision:revised.body.items[0].revision})).status,200);
 const readOnly=await req('/api/announcements','leader');
 assert.equal(readOnly.body.items[0].is_read,true);
 assert.equal(readOnly.body.items[0].is_acknowledged,false);
 assert.equal((await req(acknowledge,'leader','POST',{revision:revised.body.items[0].revision})).status,200);
 assert.equal((await req('/api/announcements','leader')).body.items[0].is_acknowledged,true);
 assert.equal((await req('/api/announcements/'+id,'leader','DELETE')).status,403);
 assert.equal((await req('/api/announcements/'+id,'admin','DELETE')).status,200);
 assert.equal((await req('/api/announcements','leader')).body.items.length,0);
});
test('editing preserves individual read status and requires a fresh acknowledgment',async t=>{
 const {req}=await setup(t);
 const a={title:'Policy notice',body:'Please review.',audience:'all',requires_ack:false,pinned:false};
 const made=await req('/api/announcements','admin','POST',a);
 assert.equal(made.status,201);
 const id=made.body.item.id;
 assert.equal((await req('/api/announcements','leader')).body.items[0].is_read,false);
 assert.equal((await req('/api/announcements/'+id+'/read','leader','POST')).status,200);
 assert.equal((await req('/api/announcements','leader')).body.items[0].is_read,true);
 const edited=await req('/api/announcements/'+id,'admin','PATCH',
  {...a,title:'Updated policy',body:'New details.',pinned:true,requires_ack:true});
 assert.equal(edited.status,200);
 const leader=(await req('/api/announcements','leader')).body.items[0];
 const volunteer=(await req('/api/announcements','volunteer')).body.items[0];
 assert.equal(leader.is_read,true);
 assert.equal(volunteer.is_read,false,'members who never read the announcement remain unread');
 assert.equal(leader.is_acknowledged,false,'new acknowledgment still requires an explicit action');
 assert.equal((await req('/api/announcements/'+id+'/acknowledge','leader','POST',{revision:leader.revision})).status,200);
 const again=(await req('/api/announcements','leader')).body.items[0];
 assert.equal(again.is_read,true);
 assert.equal(again.is_acknowledged,true);
 assert.equal((await req('/api/announcements','volunteer')).body.items[0].is_read,false);
 assert.equal((await req('/api/announcements/'+id+'/read','volunteer','POST',{revision:made.body.item.revision})).status,200);
 assert.equal((await req('/api/announcements','volunteer')).body.items[0].is_read,true);
 assert.equal((await req('/api/announcements','volunteer')).body.items[0].is_acknowledged,false);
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
 assert.equal(initialRules.body.url,'/member-rules');
 assert.equal(initialRules.body.acknowledged,false);
 assert.equal((await req('/api/rules/acknowledge','volunteer','POST',{version:initialRules.body.version})).status,200);
 assert.equal((await req('/api/rules','volunteer')).body.acknowledged,true);
 assert.equal((await req('/api/rules','leader')).body.acknowledged,false);
 const review=await req('/api/rules/acknowledgments','admin');
 assert.equal(review.body.people.length,3);
 assert.equal(review.body.people.filter(p=>p.acknowledged_at).length,1);
});
test('acknowledgment reports include every active viewer but not deactivated members',async t=>{
 const {req,pg}=await setup(t);
 const notice={title:'Volunteer update',body:'Please review.',audience:'other',requires_ack:true,pinned:false};
 const created=await req('/api/announcements','admin','POST',notice);
 assert.equal(created.status,201);
 const id=created.body.item.id;
 assert.equal((await req('/api/announcements','admin')).body.items.length,1);
 assert.equal((await req('/api/announcements','leader')).body.items.length,0);
 const before=await req('/api/announcements/'+id+'/acknowledgments','admin');
 assert.deepEqual(before.body.people.map(p=>p.name),['Admin','Volunteer'],
  'admins can view and acknowledge notices outside their own member category');
 await pg.query('UPDATE people SET is_active=FALSE WHERE id=3');
 const after=await req('/api/announcements/'+id+'/acknowledgments','admin');
 assert.deepEqual(after.body.people.map(p=>p.name),['Admin']);
 const rules=await req('/api/rules/acknowledgments','admin');
 assert.deepEqual(rules.body.people.map(p=>p.name),['Admin','Leader'],
  'deactivated accounts should not count as outstanding rule acknowledgments');
 await pg.query('UPDATE people SET is_active=FALSE WHERE id=1');
 const empty=await req('/api/announcements/'+id+'/acknowledgments','admin');
 assert.deepEqual(empty,{status:200,body:{title:'Volunteer update',people:[],requiresAck:true}},
  'an announcement with no eligible viewers still has a report');
 assert.equal((await req('/api/announcements/999/acknowledgments','admin')).status,404);
});

test('resource activity orders newest timestamps first across pages',async t=>{
 const {req,pg}=await setup(t);
 await pg.exec(`INSERT INTO activity_log(actor_id,actor_name,action,subject,detail,created_at)
  SELECT 1,'Admin','resource_added','Chronological resource '||i,'',
   TIMESTAMPTZ '2099-01-01T00:00:00Z' - i*INTERVAL '1 microsecond'
  FROM generate_series(1,35) AS i`);
 const expected=(await pg.query("SELECT id::text FROM activity_log WHERE subject LIKE 'Chronological resource %' ORDER BY created_at DESC,id DESC")).rows.map(x=>x.id);
 const first=await req('/api/resources/activity','admin');
 assert.equal(first.status,200);
 assert.deepEqual(first.body.items.map(x=>x.id),expected.slice(0,30));
 assert.equal(first.body.items.some(x=>Object.hasOwn(x,'cursor_at')),false);
 assert.ok(first.body.nextCursor);
 const second=await req('/api/resources/activity?before='+encodeURIComponent(first.body.nextCursor),'admin');
 assert.equal(second.status,200);
 assert.deepEqual(second.body.items.map(x=>x.id),expected.slice(30));
 assert.equal(second.body.nextCursor,null);
 assert.equal((await req('/api/resources/activity?before=not-a-cursor','admin')).status,400);
 await pg.exec(`INSERT INTO activity_log(actor_id,actor_name,action,subject,detail,created_at)
  SELECT 1,'Admin','resource_added','Tied resource '||i,'',
   TIMESTAMPTZ '2100-01-01T00:00:00Z' FROM generate_series(1,35) AS i`);
 const ties=(await pg.query("SELECT id::text FROM activity_log WHERE subject LIKE 'Tied resource %' ORDER BY created_at DESC,id DESC")).rows.map(x=>x.id);
 const tieFirst=await req('/api/resources/activity','admin');
 const tieSecond=await req('/api/resources/activity?before='+encodeURIComponent(tieFirst.body.nextCursor),'admin');
 assert.deepEqual(tieFirst.body.items.map(x=>x.id),ties.slice(0,30));
 assert.deepEqual(tieSecond.body.items.slice(0,5).map(x=>x.id),ties.slice(30));
 assert.equal(new Set([...tieFirst.body.items,...tieSecond.body.items].slice(0,35).map(x=>x.id)).size,35);
 assert.equal((await req('/api/resources/activity','volunteer')).status,403);
});

test('only newly created announcements queue email for opted-in visible recipients',async t=>{
 const {req,pg}=await setup(t);
 await pg.exec(`UPDATE people SET email_address=lower(name)||'@example.org',
  email_announcements_enabled=TRUE WHERE id IN (1,2,3)`);
 const a={title:'Leadership notice',body:'Meeting Friday.',audience:'leadership',requires_ack:false,pinned:false};
 const created=await req('/api/announcements','admin','POST',a);
 assert.equal(created.status,201);
 const id=created.body.item.id;
 const queued=await pg.query('SELECT person_id::text,revision FROM portal_announcement_email_recipients WHERE announcement_id=$1 ORDER BY person_id',[id]);
 assert.deepEqual(queued.rows.map(r=>r.person_id),['1','2'],'other area must not be notified about leadership-only notices');
 assert.ok(queued.rows.every(r=>r.revision===1));
 const modified=await req('/api/announcements/'+id,'admin','PATCH',{...a,audience:'all',title:'Updated for everyone'});
 assert.equal(modified.status,200);
 const revisions=await pg.query('SELECT person_id::text,revision FROM portal_announcement_email_recipients WHERE announcement_id=$1 ORDER BY revision,person_id',[id]);
 assert.deepEqual(revisions.rows.map(r=>[r.person_id,r.revision]),[['1',1],['2',1]],'editing must not queue another email');
 await pg.query('UPDATE people SET email_announcements_enabled=FALSE WHERE id=3');
 const next=await req('/api/announcements','admin','POST',{...a,audience:'all',title:'Another announcement'});
 assert.equal(next.status,201);
 const later=await pg.query('SELECT person_id::text FROM portal_announcement_email_recipients WHERE announcement_id=$1 ORDER BY person_id',[next.body.item.id]);
 assert.deepEqual(later.rows.map(r=>r.person_id),['1','2'],'disabled recipients must be excluded from future queues');
});

test('deep-linked older announcements stay visible without leaking inaccessible notices',async t=>{
 const {req,pg}=await setup(t);
 await pg.exec(`INSERT INTO portal_announcements(title,body,audience,creator_name)
  SELECT 'Notice '||i,'Text','leadership','Admin' FROM generate_series(1,105) AS i`);
 const normal=await req('/api/announcements','leader');
 assert.equal(normal.body.items.length,100);
 assert.equal(normal.body.items.some(a=>a.id==='1'),false);
 const focused=await req('/api/announcements?focus=1','leader');
 assert.equal(focused.status,200);
 assert.equal(focused.body.items.length,100,'focus must not fetch unbounded history');
 assert.equal(focused.body.items[0].id,'1','linked item must appear even if older than the first page');
 assert.equal(focused.body.items[1].id,'105','other items should keep their normal order');
 await pg.query("UPDATE portal_announcements SET audience='other' WHERE id=1");
 assert.equal((await req('/api/announcements?focus=1','leader')).body.items.some(a=>a.id==='1'),false);
 await pg.query("UPDATE portal_announcements SET audience='leadership',archived=TRUE WHERE id=1");
 assert.equal((await req('/api/announcements?focus=1','leader')).body.items.some(a=>a.id==='1'),false);
 assert.equal((await req('/api/announcements?focus=abc','leader')).status,400);
 assert.equal((await req('/api/announcements?focus=1',null)).status,401);
});

test('migrated rules and offer images require a signed-in portal account',async t=>{
 const {req,base}=await setup(t);
 assert.equal((await req('/api/hub/rules',null)).status,401);
 assert.equal((await req('/api/hub/offers',null)).status,401);
 const r=await req('/api/hub/rules','volunteer');
 assert.equal(r.status,200);
 assert.deepEqual(r.body.rules,require('../content/member-rules.json'));
 assert.equal(r.body.acknowledged,false);
 assert.deepEqual(await req('/API/HUB/Rules/','volunteer'),r);
 const summary=await req('/API/Rules/','volunteer');
 assert.equal(summary.status,200);assert.equal(summary.body.rules,undefined);
 await req('/api/rules/acknowledge','volunteer','POST',{version:summary.body.version});
 assert.equal((await req('/api/hub/rules','volunteer')).body.acknowledged,true);
 const offers=await req('/api/hub/offers','volunteer');
 assert.ok(offers.body.items.length>0);
 assert.equal((await req('/api/hub/offers/'+offers.body.items[0].id+'/image',null)).status,401);
 assert.equal((await req('/api/hub/offers/invalid/image','volunteer')).status,404);
 for(const {id} of offers.body.items){
  const response=await fetch(base+'/api/hub/offers/'+id+'/image',{headers:{'X-Account':'volunteer'}});
  assert.equal(response.status,200);
  assert.match(response.headers.get('content-type'),/image\/png/);
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  const bytes=Buffer.from(await response.arrayBuffer());
  assert.equal(bytes.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
 }
});

test('administrators edit rules with optional acknowledgment resets and stale-write protection',async t=>{
 const {req,pg}=await setup(t);
 const url='/api/hub/rules';
 const original=(await req(url,'admin')).body;
 await req('/api/rules/acknowledge','volunteer','POST',{version:original.version});
 const updated={...original.rules,items:original.rules.items.map((item,index)=>index===0?{...item,text:'Updated test guidance.'}:item).reverse()};
 const payload={revision:original.revision,rules:updated,requireAcknowledgment:false};
 assert.equal((await req(url,null,'PATCH',payload)).status,401);
 assert.equal((await req(url,'leader','PATCH',payload)).status,403);
 assert.equal((await req(url,'admin','PATCH',payload)).status,200);
 const current=(await req(url,'volunteer')).body;
 assert.deepEqual(current.rules,updated);
 assert.equal(current.acknowledged,true);
 assert.equal(current.version,original.version);
 assert.equal((await req(url,'admin','PATCH',{...payload,revision:current.revision})).status,200);
 assert.equal((await req(url,'admin')).body.revision,current.revision,'unchanged save does not bump the revision');
 assert.equal((await req(url,'admin','PATCH',payload)).status,409);
 assert.equal((await req(url,'admin','PATCH',{...payload,revision:current.revision,rules:{...updated,items:[]}})).status,400);
 assert.equal((await req(url,'admin','PATCH',{...payload,revision:current.revision,requireAcknowledgment:true})).status,200);
 const reset=(await req(url,'volunteer')).body;
 assert.equal(reset.acknowledged,false);
 assert.notEqual(reset.version,current.version);
 assert.equal((await req('/api/rules/acknowledge','volunteer','POST',{version:current.version})).status,409);
 assert.equal((await req('/api/rules/acknowledge','volunteer','POST')).status,409,'old clients cannot acknowledge a new required version without reading it');
 assert.equal((await req('/api/rules/acknowledge','volunteer','POST',{version:reset.version})).status,200);
 assert.equal((await req(url,'volunteer')).body.acknowledged,true);
 const report=await req('/api/rules/acknowledgments','admin');
 assert.ok(report.body.people.find(x=>x.name==='Volunteer').acknowledged_at);
 await pg.query('UPDATE people SET credential_version=2 WHERE id=1');
 assert.equal((await req(url,'admin','PATCH',{...payload,revision:reset.revision,requireAcknowledgment:true})).status,409);
});
test('offer editing preserves defaults, supports upload, replacement, reorder and removal, and does not expose image bytes in list',async t=>{
 const {req,base}=await setup(t);
 const url='/api/hub/offers';
 const image='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jA1sAAAAASUVORK5CYII=';
 const initial=(await req(url,'volunteer')).body;
 const defaults=initial.items.map(item=>item.id);
 assert.ok(defaults.length>0);
 const defaultId=defaults[0];
 let revision=initial.revision;
 const patch=(payload,role='admin')=>req(url,role,'PATCH',{revision,...payload});
 assert.equal((await patch({action:'add',title:'New',image},'leader')).status,403);
 assert.equal((await patch({action:'add',title:'New',image:'PHN2Zz4='})).status,400);
 assert.equal((await patch({action:'add',title:'New',image})).status,200);
 let data=(await req(url,'volunteer')).body;
 revision=data.revision;
 assert.equal(data.items.length,defaults.length+1);
 const added=data.items.at(-1);
 assert.deepEqual(Object.keys(added).sort(),['id','title']);
 assert.equal((await patch({action:'up',id:added.id})).status,200);
 data=(await req(url,'volunteer')).body;revision=data.revision;
 assert.equal(data.items[defaults.length-1].id,added.id);
 assert.equal((await patch({action:'update',id:defaultId,title:'Renamed',image})).status,200);
 data=(await req(url,'volunteer')).body;revision=data.revision;
 assert.equal(data.items.find(item=>item.id===defaultId).title,'Renamed');
 assert.equal((await patch({action:'update',id:defaultId,title:'Renamed'})).status,200);
 assert.equal((await req(url,'volunteer')).body.revision,revision,'unchanged offer saves preserve the revision');
 const response=await fetch(base+url+'/'+defaultId+'/image',{headers:{'X-Account':'volunteer'}});
 assert.equal(response.status,200);
 assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'),image);
 assert.equal((await patch({action:'remove',id:added.id})).status,200);
 assert.equal((await patch({action:'remove',id:defaultId})).status,409);
 assert.equal((await req(url+'/'+added.id+'/image','volunteer')).status,404);
 assert.deepEqual((await req(url,'volunteer')).body.items.map(item=>item.id),defaults);
});
