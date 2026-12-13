'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createIntegrationHealth}=require('../src/portal/integration-health');

test('integration checks run only when requested, in parallel, and share a five-minute cache',async()=>{
 let calls=0,now=100,release;
 const gate=new Promise(resolve=>{release=resolve;});
 const health=createIntegrationHealth(()=>[
  ['ok',true,async()=>{calls++;await gate;return 'Access verified';}],
  ['metadata',true,async()=>{calls++;await gate;return {title:'Resource metadata'};}],
  ['configured',true],
  ['missing',false,()=>{throw Error('must not run');}],
  ['failure',true,()=>{calls++;throw Error('sensitive provider details');}]
 ],{now:()=>now});
 assert.equal(calls,0);
 const first=health(),second=health();
 assert.equal(first,second);
 await Promise.resolve();
 assert.equal(calls,3);
 release();
 const expected={ok:'Access verified',metadata:'Unavailable',configured:'Configured',missing:'Not configured',failure:'Unavailable'};
 assert.deepEqual(await first,expected);
 assert.deepEqual(await second,expected);
 now+=299999;assert.deepEqual(await health(),expected);assert.equal(calls,3);
 now++;assert.deepEqual(await health(),expected);assert.equal(calls,6);
});

test('slow integration does not block other checks or expose errors',async()=>{
 const health=createIntegrationHealth(()=>[
  ['slow',true,()=>new Promise(()=>{})],
  ['fast',true,()=>Promise.resolve('Reachable')]
 ],{timeoutMs:10});
 assert.deepEqual(await health(),{slow:'Unavailable',fast:'Reachable'});
});

test('background integration incidents alert only active administrators once per sustained outage',async t=>{
 const {PGlite}=require('@electric-sql/pglite');
 const {schema,recordIntegrationHealth}=require('../src/portal/integration-health');
 const pg=await PGlite.create();t.after(()=>pg.close());
 await pg.exec(`
  CREATE TABLE people(id bigint PRIMARY KEY,is_admin boolean,is_active boolean,password_hash text);
  CREATE TABLE hub_notices(person_id bigint,kind text,target_id text,reason text,read_at timestamptz,UNIQUE(person_id,kind,target_id,reason));
  INSERT INTO people VALUES (1,true,true,'hash'),(2,false,true,'hash'),(3,true,false,'hash'),(4,true,true,NULL);
  ${schema}
 `);
 const fail=()=>recordIntegrationHealth(pg,{'Member resources':'Unavailable'});
 const age=()=>pg.exec("UPDATE portal_integration_incidents SET checked_at=NOW()-INTERVAL '5 minutes'");
 const notices=()=>pg.query('SELECT person_id::text,target_id,reason FROM hub_notices ORDER BY reason').then(r=>r.rows);
 await fail();await fail();
 assert.deepEqual(await notices(),[]);
 await age();await fail();
 assert.deepEqual(await notices(),[{person_id:'1',target_id:'Member resources',reason:'integration-1'}]);
 await age();await fail();assert.equal((await notices()).length,1);
 await age();await recordIntegrationHealth(pg,{'Member resources':'Configured'});
 assert.equal((await notices()).length,1,'unverified status cannot confirm recovery');
 await age();await recordIntegrationHealth(pg,{'Member resources':'Unavailable'});
 assert.equal((await notices()).length,1,'the same unresolved outage cannot notify twice');
 await age();await recordIntegrationHealth(pg,{'Member resources':'Configured'});
 await age();await recordIntegrationHealth(pg,{'Member resources':'Access verified'});
 assert.deepEqual((await notices()).map(n=>n.reason),['integration-1','integration_cleared-1']);
 assert.ok((await pg.query("SELECT read_at FROM hub_notices WHERE reason='integration-1'")).rows[0].read_at);
 await age();await recordIntegrationHealth(pg,{'Member resources':'Access verified'});
 assert.equal((await notices()).length,2,'recovery notices are deduplicated');
 await age();await fail();assert.equal((await notices()).length,2);
 await age();await fail();assert.deepEqual((await notices()).map(n=>n.reason),['integration-1','integration-2','integration_cleared-1']);
 await age();await recordIntegrationHealth(pg,{'Member resources':'Not configured'});
 await age();await recordIntegrationHealth(pg,{'Member resources':'Access verified'});
 assert.equal((await notices()).length,3,'disabling is not a confirmed recovery');
 await pg.exec("INSERT INTO portal_integration_incidents(name,failures,incident,checked_at) VALUES('Old incident',0,5,NOW()-INTERVAL '5 minutes'); INSERT INTO hub_notices(person_id,kind,target_id,reason) VALUES(1,'integration','Old incident','integration-5')");
 await recordIntegrationHealth(pg,{'Old incident':'Access verified'});
 assert.equal((await notices()).length,4,'historical healthy incidents do not produce recovery notices');

});
