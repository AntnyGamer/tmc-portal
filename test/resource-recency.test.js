'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {PGlite}=require('@electric-sql/pglite');
const {schema,createRecentResourceCounter}=require('../src/data/resource-recency');

const file=(id,createdTime='2020-01-01T00:00:00.000Z')=>({id,createdTime});
async function setup(t,{initial=[],refreshMs=300000}={}){
 const pg=await PGlite.create();
 t.after(()=>pg.close());
 await pg.exec(schema);
 let files=initial,scans=0;
 const drive={enabled:()=>true,async scanResourceFiles(){scans++;return files.map(x=>({...x}));}};
 const pool={
  query:(...args)=>pg.query(...args),
  connect:async()=>({query:(...args)=>pg.query(...args),release(){}})
 };
 const counter=createRecentResourceCounter({pool,drives:{member:drive,admin:drive},refreshMs});
 return {counter,pg,setFiles:next=>{files=next;},scans:()=>scans};
}

test('first scan preserves legacy recent files without treating all old resources as newly added',async t=>{
 const now=new Date(Date.now()-3600000).toISOString();
 const old=file('old_resource_12345'),recent=file('recent_resource_12345',now);
 const {counter,pg,setFiles,scans}=await setup(t,{initial:[old,recent]});
 assert.equal(await counter.recentCount('member'),1);
 assert.equal(await counter.recentCount('member'),1);
 assert.equal(scans(),1,'one Drive scan serves repeated dashboard requests');
 let rows=(await pg.query("SELECT file_id,first_available_at FROM portal_resource_seen ORDER BY file_id")).rows;
 assert.equal(rows.length,2);
 assert.ok(new Date(rows[0].first_available_at).getTime()<Date.now()-7*86400000);
 setFiles([recent,old]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),1);
 const imported=file('import_old_123456','2017-02-03T12:00:00Z');
 setFiles([recent,old,imported]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),2,'old external files newly shared with members count as new');
 const first=(await pg.query("SELECT first_available_at FROM portal_resource_seen WHERE file_id=$1", [imported.id])).rows[0].first_available_at;
 assert.ok(Date.now()-new Date(first).getTime()<120000);
 setFiles([old,imported,recent]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),2);
 assert.equal((await pg.query("SELECT first_available_at FROM portal_resource_seen WHERE file_id=$1",[imported.id])).rows[0].first_available_at.getTime(),first.getTime());
 setFiles([old,recent]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),1);
 assert.equal((await pg.query("SELECT present FROM portal_resource_seen WHERE file_id=$1",[imported.id])).rows[0].present,false);
 setFiles([imported,old,recent]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),2);
 assert.equal((await pg.query("SELECT first_available_at FROM portal_resource_seen WHERE file_id=$1",[imported.id])).rows[0].first_available_at.getTime(),first.getTime());
 await pg.query("UPDATE portal_resource_seen SET first_available_at=NOW()-INTERVAL '8 days' WHERE file_id=$1",[imported.id]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),1,'expired files stop counting while still available');
 setFiles([]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),0,'an empty complete snapshot removes all present files');
 assert.equal((await pg.query('SELECT COUNT(*)::integer AS n FROM portal_resource_seen WHERE present=TRUE')).rows[0].n,0);
 setFiles([recent]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),1,'restoring a recent file retains its original availability');
 const replacement=file('replacement_resource_12345');
 setFiles([replacement]);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),1,'adding and removing different files in one snapshot preserves the count');
 assert.deepEqual((await pg.query('SELECT file_id FROM portal_resource_seen WHERE present=TRUE')).rows,[{file_id:replacement.id}]);
});

test('failed Drive snapshots preserve last committed membership and allow retry',async t=>{
 const pg=await PGlite.create();t.after(()=>pg.close());await pg.exec(schema);
 let files=[file('stable_file_12345')],fail=false;
 const drive={enabled:()=>true,async scanResourceFiles(){if(fail)throw Error('Drive unavailable');return files;}};
 const pool={query:(...a)=>pg.query(...a),connect:async()=>({query:(...a)=>pg.query(...a),release(){}})};
 const counter=createRecentResourceCounter({pool,drives:{member:drive}});
 assert.equal(await counter.recentCount('member'),0);
 const before=(await pg.query("SELECT scanned_at FROM portal_resource_scans WHERE scope='member'")).rows[0].scanned_at;
 files=[file('fresh_import_12345')];fail=true;counter.invalidate('member');
 await assert.rejects(counter.recentCount('member'),/Drive unavailable/);
 assert.equal((await pg.query("SELECT COUNT(*)::integer AS n FROM portal_resource_seen WHERE present=TRUE")).rows[0].n,1);
 assert.equal((await pg.query("SELECT scanned_at FROM portal_resource_scans WHERE scope='member'")).rows[0].scanned_at.getTime(),before.getTime());
 fail=false;
 assert.equal(await counter.recentCount('member'),1);
});

test('concurrent dashboard requests share one scan, and invalidation retries in-flight snapshots',async t=>{
 const pg=await PGlite.create();t.after(()=>pg.close());await pg.exec(schema);
 let release,scanStarted,requests=0;
 const gate=new Promise(resolve=>{release=resolve;});
 const started=new Promise(resolve=>{scanStarted=resolve;});
 const a=file('first_legacy_12345',new Date().toISOString());
 const b=file('second_added_12345',new Date().toISOString());
 const drive={enabled:()=>true,async scanResourceFiles(){
  requests++;
  if(requests===1){scanStarted();await gate;return [a];}
  return [a,b];
 }};
 const pool={query:(...args)=>pg.query(...args),connect:async()=>({query:(...args)=>pg.query(...args),release(){}})};
 const counter=createRecentResourceCounter({pool,drives:{member:drive}});
 const first=counter.recentCount('member'),same=counter.recentCount('member');
 // Database reads are asynchronous; wait for the actual scan start.
 await started;
 assert.equal(requests,1);
 counter.invalidate('member');
 release();
 assert.deepEqual(await Promise.all([first,same]),[2,2]);
 assert.equal(requests,2);
 assert.equal(await counter.recentCount('member'),2);
});

test('administrator-only resources do not affect the member count',async t=>{
 const old=file('shared_old_123456');
 const pg=await PGlite.create();t.after(()=>pg.close());await pg.exec(schema);
 const shared={enabled:()=>true,async scanResourceFiles(){return [old];}};
 const privateDrive={enabled:()=>true,async scanResourceFiles(){return [file('admin_recent_12345',new Date().toISOString())];}};
 const pool={query:(...a)=>pg.query(...a),connect:async()=>({query:(...a)=>pg.query(...a),release(){}})};
 const counter=createRecentResourceCounter({pool,drives:{member:shared,admin:privateDrive}});
 assert.equal(await counter.recentCount('member'),0);
 assert.equal(await counter.recentCount('admin'),1);
 assert.equal(await counter.recentCount('member'),0);
});

test('resource count refresh reuses the checked-out client rather than waiting on a second pool slot',async t=>{
 const pg=await PGlite.create();t.after(()=>pg.close());await pg.exec(schema);
 let checkedOut=false,poolReads=0,clientReads=0;
 const pool={
  async query(...args){
   assert.equal(checkedOut,false,'pool query while its only client is checked out would deadlock');
   poolReads++;return pg.query(...args);
  },
  async connect(){
   assert.equal(checkedOut,false);checkedOut=true;
   return {async query(...args){
    assert.equal(checkedOut,true,'query must complete before client release');
    if(String(args[0]).includes('AS checked_at,')&&String(args[0]).includes('COUNT(*)'))clientReads++;
    return pg.query(...args);
   },release(){assert.equal(checkedOut,true);checkedOut=false;}};
  }
 };
 const drive={enabled:()=>true,scanResourceFiles:async()=>[file('recent_resource_12345',new Date().toISOString())]};
 const counter=createRecentResourceCounter({pool,drives:{member:drive}});
 assert.equal(await counter.recentCount('member'),1);
 assert.equal(poolReads,1);assert.equal(clientReads,1);assert.equal(checkedOut,false);
 counter.invalidate('member');
 assert.equal(await counter.recentCount('member'),1);
 assert.equal(poolReads,2);assert.equal(clientReads,2);assert.equal(checkedOut,false);
});

test('cache expires at the refresh boundary even when the database response is delayed',async t=>{
 const base=Date.parse('2026-11-01T00:00:00Z');
 let now=base,reads=0;
 t.mock.method(Date,'now',()=>now);
 const pool={async query(){
  reads++;
  const checked_at=new Date(now);
  now+=500;
  return {rows:[{checked_at,scanned_at:new Date(base-299000),count:1,oldest:new Date(base-1000)}]};
 }};
 const drive={enabled:()=>true,async scanResourceFiles(){throw Error('Refresh required');}};
 const counter=createRecentResourceCounter({pool,drives:{member:drive}});
 assert.equal(await counter.recentCount('member'),1);
 now=base+999;
 assert.equal(await counter.recentCount('member'),1);
 assert.equal(reads,1);
 now=base+1000;
 await assert.rejects(counter.recentCount('member'),/Refresh required/);
 assert.equal(reads,2);
});

test('cache expires when the oldest resource reaches seven days',async t=>{
 const base=Date.parse('2026-11-01T00:00:00Z');
 let now=base,reads=0;
 t.mock.method(Date,'now',()=>now);
 const oldest=base-7*86400000+1000;
 const pool={async query(){
  reads++;
  const checked_at=new Date(now);
  const count=now<oldest+7*86400000?1:0;
  now+=500;
  return {rows:[{checked_at,scanned_at:new Date(base),count,oldest:count?new Date(oldest):null}]};
 }};
 const drive={enabled:()=>true,async scanResourceFiles(){throw Error('Unexpected scan');}};
 const counter=createRecentResourceCounter({pool,drives:{member:drive}});
 assert.equal(await counter.recentCount('member'),1);
 now=base+999;
 assert.equal(await counter.recentCount('member'),1);
 now=base+1000;
 assert.equal(await counter.recentCount('member'),0);
 assert.equal(reads,2);
});
