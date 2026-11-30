'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createIntegrationHealth}=require('../src/portal/integration-health');

test('integration checks run only when requested, in parallel, and share a five-minute cache',async()=>{
 let calls=0,now=100,release;
 const gate=new Promise(resolve=>{release=resolve;});
 const health=createIntegrationHealth(()=>[
  ['ok',true,async()=>{calls++;await gate;}],
  ['partial',true,async()=>{calls++;await gate;},'Configured'],
  ['configured',true],
  ['partialResult',true,()=> 'Configured'],
  ['missing',false,()=>{throw Error('must not run');}],
  ['failure',true,()=>{calls++;throw Error('sensitive provider details');}]
 ],{now:()=>now});
 assert.equal(calls,0);
 const first=health(),second=health();
 assert.equal(first,second);
 await Promise.resolve();
 assert.equal(calls,3);
 release();
 const expected={ok:'Operational',partial:'Configured',configured:'Configured',partialResult:'Configured',missing:'Not configured',failure:'Unavailable'};
 assert.deepEqual(await first,expected);
 assert.deepEqual(await second,expected);
 now+=299999;assert.deepEqual(await health(),expected);assert.equal(calls,3);
 now++;assert.deepEqual(await health(),expected);assert.equal(calls,6);
});

test('slow integration does not block other checks or expose errors',async()=>{
 const health=createIntegrationHealth(()=>[
  ['slow',true,()=>new Promise(()=>{})],
  ['fast',true,()=>Promise.resolve()]
 ],{timeoutMs:10});
 assert.deepEqual(await health(),{slow:'Unavailable',fast:'Operational'});
});
