'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {httpError,unavailableError}=require('../src/http-error');

test('shared HTTP errors preserve error type, message, default status and explicit overrides',()=>{
 for(const [create,defaultStatus] of [[httpError,400],[unavailableError,503]]){
  const error=create('Example');
  assert.ok(error instanceof Error);
  assert.equal(error.message,'Example');
  assert.equal(error.status,defaultStatus);
  for(const status of [401,403,404,408,409,413,415,429,507]){
   assert.equal(create('Example',status).status,status);
  }
 }
});
