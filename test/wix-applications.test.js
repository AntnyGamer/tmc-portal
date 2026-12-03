'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {applicant,checkApplicationAccess,listApplications,decideApplication,reviewConfig}=require('../src/portal/wix-applications');
const id='11111111-1111-4111-8111-111111111111',contactId='22222222-2222-4222-8222-222222222222';
const member={id,contactId,status:'PENDING',loginEmail:'applicant@example.invalid',createdDate:'2026-11-30T01:08:25Z',contact:{firstName:'Example',lastName:'Applicant',birthdate:'2000-01-01'}};
const source='I want to help. [Terms/Privacy 2026-11-28-v8; 2026-11-30T01:08:24.385Z; adult]';
const contact={id:contactId,info:{name:{first:'Example',last:'Applicant'},birthdate:'2000-01-01',phones:{items:[{phone:'+15550123456'}]},addresses:{items:[{address:{addressLine1:'Example Street',city:'Example City',country:'US'}}]},extendedFields:{items:{'custom.membership-application-reaso-qaxmne':source,'emailSubscriptions.subscriptionStatus':'NOT_SUBSCRIBED','custom.tmc-referral-code-ycwpgzebelmbqrizy':'ABCDEFGH'}}}};
const ok=data=>({ok:true,json:async()=>data});
test('reads existing CRM fields and separates consent without changing the source',()=>{
 const row=applicant(member,contact);
 assert.equal(row.reason,'I want to help.');
 assert.equal(row.consent,'Terms/Privacy 2026-11-28-v8; 2026-11-30T01:08:24.385Z; adult');
 assert.equal(row.email,member.loginEmail);
 assert.equal(row.phone,'+15550123456');
 assert.equal(row.birthdate,'2000-01-01');
 assert.equal(row.address,'Example Street, Example City, US');
 assert.equal(row.subscription,'NOT_SUBSCRIBED');
 assert.equal(row.referral,'ABCDEFGH');
 assert.equal(contact.info.extendedFields.items['custom.membership-application-reaso-qaxmne'],source);
 assert.equal(applicant(member,{info:{}}).consent,'');
});
test('lists pending members with matched contact records and safe paging',async()=>{
 const calls=[];
 const result=await listApplications('test-key',10,async(url,options)=>{
  calls.push([url,options]);
  return url.endsWith('/query')?ok({members:[member],metadata:{total:12}}):ok({contact});
 });
 assert.equal(result.nextOffset,11);
 assert.equal(result.items[0].reason,'I want to help.');
 assert.equal(JSON.parse(calls[0][1].body).query.filter.status,'PENDING');
 assert.equal(calls[1][0],'https://www.wixapis.com/contacts/v4/contacts/'+contactId);
 await assert.rejects(listApplications('key',0,async(url)=>url.endsWith('/query')?ok({members:[member],metadata:{total:1}}):ok({contact:{id:'wrong'}})),{status:503});
});
test('approval and blocking only act on a currently pending member',async()=>{
 for(const decision of ['approve','block']){
  const calls=[];
  await decideApplication('key',id,decision,async(url,options)=>{
   calls.push([url,options.method]);
   return ok({member:{...member,status:options.method==='GET'?'PENDING':decision==='approve'?'APPROVED':'BLOCKED'}});
  });
  assert.deepEqual(calls,[
   ['https://www.wixapis.com/members/v1/members/'+id+'?fieldsets=FULL','GET'],
   ['https://www.wixapis.com/members/v1/members/'+id+'/'+decision,'POST']]);
 }
 let calls=0;
 await assert.rejects(decideApplication('key',id,'block',async()=>{calls++;return ok({member:{...member,status:'APPROVED'}});}),{status:409});
 assert.equal(calls,1);
 await assert.rejects(decideApplication('key','../../bad','approve',async()=>{throw Error('Unexpected call');}),{status:400});
 await assert.rejects(decideApplication('key',id,'delete',async()=>{throw Error('Unexpected call');}),{status:400});
});
test('review credentials are disabled outside production main',()=>{
 const keys=['TMC_DEPLOYMENT_BRANCH','TMC_DEPLOYMENT_PREVIEW','WIX_MEMBERSHIP_API_KEY','WIX_APPLICATION_REVIEW_API_KEY'];
 const before=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
 try{
  Object.assign(process.env,{TMC_DEPLOYMENT_BRANCH:'main',TMC_DEPLOYMENT_PREVIEW:'true',WIX_MEMBERSHIP_API_KEY:'read',WIX_APPLICATION_REVIEW_API_KEY:'write'});
  assert.deepEqual(reviewConfig(),{});
  process.env.TMC_DEPLOYMENT_PREVIEW='false';process.env.TMC_DEPLOYMENT_BRANCH='preview';
  assert.deepEqual(reviewConfig(),{});
  process.env.TMC_DEPLOYMENT_BRANCH='main';
  assert.deepEqual(reviewConfig(),{readKey:'read',writeKey:'write'});
  delete process.env.WIX_APPLICATION_REVIEW_API_KEY;
  assert.deepEqual(reviewConfig(),{readKey:'read',writeKey:undefined});
 }finally{for(const k of keys){if(before[k]===undefined)delete process.env[k];else process.env[k]=before[k];}}
});

test('health check verifies a pending contact without modifying applications',async()=>{
 const calls=[];
 const read=async(url,options)=>{
  calls.push([url,options]);
  return url.endsWith('/query')?ok({members:[member],metadata:{total:1}}):ok({contact});
 };
 assert.equal(await checkApplicationAccess('key',read),undefined);
 assert.equal(calls.length,2);
 assert.deepEqual(JSON.parse(calls[0][1].body).query.paging,{limit:1,offset:0});
 assert.deepEqual(calls[1].slice(0,1),['https://www.wixapis.com/contacts/v4/contacts/'+contactId]);
 assert.equal(calls[1][1].method,'GET');
 assert.equal(await checkApplicationAccess('key',async()=>ok({members:[],metadata:{total:0}})),'Configured');
 await assert.rejects(checkApplicationAccess('key',async url=>url.endsWith('/query')?ok({members:[member],metadata:{total:1}}):ok({contact:{id:'wrong'}})),{status:503});
});
