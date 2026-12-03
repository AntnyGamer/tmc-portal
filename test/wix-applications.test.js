'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {reviewConfig}=require('../src/portal/wix-applications');
test('review credentials are disabled outside production main',()=>{
 const keys=['TMC_DEPLOYMENT_BRANCH','TMC_DEPLOYMENT_PREVIEW','WIX_MEMBERSHIP_API_KEY','WIX_APPLICATION_REVIEW_API_KEY'];
 const before=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 try{
  Object.assign(process.env,{TMC_DEPLOYMENT_BRANCH:'main',TMC_DEPLOYMENT_PREVIEW:'true',WIX_MEMBERSHIP_API_KEY:'read',WIX_APPLICATION_REVIEW_API_KEY:'write'});
  assert.deepEqual(reviewConfig(),{});
  process.env.TMC_DEPLOYMENT_PREVIEW='false';process.env.TMC_DEPLOYMENT_BRANCH='preview';
  assert.deepEqual(reviewConfig(),{});
  process.env.TMC_DEPLOYMENT_BRANCH='main';
  assert.deepEqual(reviewConfig(),{readKey:'read'});
  delete process.env.WIX_APPLICATION_REVIEW_API_KEY;
  assert.deepEqual(reviewConfig(),{readKey:'read'});
 }finally{for(const k of keys){if(before[k]===undefined)delete process.env[k];else process.env[k]=before[k];}}
});
