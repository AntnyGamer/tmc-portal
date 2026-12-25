'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const http=require('node:http');
const os=require('node:os');
const path=require('node:path');
const {once}=require('node:events');
const {verifyToken,authorize,validPullRequest,createReceiver}=require('../ops/preview/receiver');

const now=1_800_000_000;
const {privateKey,publicKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
const jwk={...publicKey.export({format:'jwk'}),kid:'test-key',use:'sig',kty:'RSA'};
const jwks={keys:[jwk]};

function token(overrides={}){
 const header=Buffer.from(JSON.stringify({alg:'RS256',kid:'test-key'})).toString('base64url');
 const claims={
  iss:'https://token.actions.githubusercontent.com',
  aud:'https://portal-origin.themoralcoalition.org/preview',
  exp:now+300,iat:now,nbf:now-1,
  repository:'AntnyGamer/tmc-portal',repository_id:'1458357711',
  repository_owner_id:'79328760',repository_visibility:'private',
  event_name:'pull_request_target',ref:'refs/heads/main',
  workflow_ref:'AntnyGamer/tmc-portal/.github/workflows/preview-build.yml@refs/heads/main',
  run_id:'123456789',run_attempt:'1',sha:'0123456789abcdef0123456789abcdef01234567',
  ...overrides
 };
 const payload=Buffer.from(JSON.stringify(claims)).toString('base64url');
 const signingInput=`${header}.${payload}`;
 const signature=crypto.sign('RSA-SHA256',Buffer.from(signingInput),privateKey).toString('base64url');
 return `${signingInput}.${signature}`;
}

test('preview receiver trusts only the protected default-branch workflow',()=>{
 const claims=verifyToken(token(),jwks,now);
 assert.deepEqual(authorize(claims),{runId:123456789,runAttempt:1});
 assert.deepEqual(authorize({...claims,event_name:'push'}),{runId:123456789,runAttempt:1});
 const ownerPreview={repository_visibility:'public',actor_id:'79328760',runner_environment:'github-hosted'};
 const publicClaims=overrides=>verifyToken(token({...ownerPreview,...overrides}),jwks,now);
 assert.deepEqual(authorize(publicClaims()),{runId:123456789,runAttempt:1});
 for(const invalid of [{actor_id:'1'},{actor_id:undefined},{repository_owner_id:'1'},{repository_id:'1'},
  {runner_environment:'self-hosted'},{event_name:'push'},{event_name:'pull_request'},{repository_visibility:'internal'}]){
  assert.throws(()=>publicClaims(invalid),/not from the preview repository/);
 }
 assert.throws(()=>authorize(publicClaims({ref:'refs/heads/other'})),/trusted preview workflow/);
 assert.throws(()=>authorize(publicClaims({workflow_ref:'AntnyGamer/tmc-portal/.github/workflows/test.yml@refs/heads/main'})),/trusted preview workflow/);
 assert.throws(()=>authorize({...claims,event_name:'pull_request'}),/trusted preview workflow/);
 assert.throws(()=>authorize({...claims,ref:'refs/heads/attacker'}),/trusted preview workflow/);
 assert.throws(()=>authorize({...claims,workflow_ref:'attacker/.github/workflows/preview-build.yml@refs/heads/main'}),
  /trusted preview workflow/);
});

test('preview receiver rejects invalid signatures, audience, issuer, and expiry',()=>{
 const valid=token();
 const parts=valid.split('.');
 parts[2]=(parts[2][0]==='A'?'B':'A')+parts[2].slice(1);
 assert.throws(()=>verifyToken(parts.join('.'),jwks,now),/signature/);
 assert.throws(()=>verifyToken(token({aud:'https://example.invalid'}),jwks,now),/issuer or audience/);
 assert.throws(()=>verifyToken(token({iss:'https://example.invalid'}),jwks,now),/issuer or audience/);
 assert.throws(()=>verifyToken(token({exp:now,iat:now-301}),jwks,now),/Expired or invalid/);
 assert.throws(()=>verifyToken(token({repository_id:'1'}),jwks,now),/not from the preview repository/);
});

test('preview receiver validates selected PR identity and status run ids',()=>{
 assert.equal(validPullRequest('109'),109);
 for(const value of ['0','-1','1.5','1e3','99999999999999999999','abc'])assert.equal(validPullRequest(value),0);
 assert.throws(()=>authorize(verifyToken(token({run_id:'0'}),jwks,now)),/workflow run identity/);
});

test('preview receiver queues and idempotently accepts a fixed-host deployment',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'tmc-preview-receiver-'));
 const jwksPath=path.join(directory,'jwks.json');
 const stateDirectory=path.join(directory,'state');
 await fs.writeFile(jwksPath,JSON.stringify(jwks));
 const {server}=createReceiver({socketPath:'unused-in-test',stateDirectory,jwksPath,now:()=>now});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 const port=server.address().port;
 t.after(async()=>{
  const closed=once(server,'close');
  server.close();
  await closed;
  await fs.rm(directory,{recursive:true,force:true});
 });
 async function request({method='POST',url='/v1/deploy',claims={},body='',headers={}}={}){
  return new Promise((resolve,reject)=>{
   const req=http.request({host:'127.0.0.1',port,path:url,method,headers:{
    Authorization:`Bearer ${token(claims)}`,
    ...headers
   }},res=>{
    const chunks=[];
    res.on('data',chunk=>chunks.push(chunk));
    res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString()}));
   });
   req.on('error',reject);
   req.end(body);
  });
 }
 const upload={
  url:'/v1/deploy',
  body:'test archive',
  headers:{
   'Content-Type':'application/gzip','Content-Length':12,
   'X-Preview-Pull-Request':'109',
   'X-Preview-Sha':'0123456789abcdef0123456789abcdef01234567'
  }
 };
 assert.deepEqual(await request(upload),{
  status:202,body:'{"state":"queued","pull_request":109,"url":"https://preview.themoralcoalition.org"}'
 });
 const inbox=path.join(stateDirectory,'inbox');
 assert.equal(await fs.readFile(path.join(inbox,'run123456789-attempt1.tar.gz'),'utf8'),'test archive');
 const manifest=JSON.parse(await fs.readFile(path.join(inbox,'run123456789-attempt1.ready'),'utf8'));
 assert.deepEqual(
  {pr:manifest.pr,run_id:manifest.run_id,run_attempt:manifest.run_attempt,sha:manifest.sha},
  {pr:109,run_id:123456789,run_attempt:1,sha:'0123456789abcdef0123456789abcdef01234567'}
 );
 assert.deepEqual(await request(upload),{
  status:202,body:'{"state":"queued","pull_request":109,"url":"https://preview.themoralcoalition.org"}'
 });
 const response=await request({
  method:'GET',url:'/v1/status?run_id=123456789&run_attempt=1'
 });
 assert.equal(response.status,200);
 const status=JSON.parse(response.body);
 assert.equal(status.state,'queued');
 assert.equal(status.pull_request,109);
 assert.equal(status.url,'https://preview.themoralcoalition.org');
 assert.equal((await request({
  method:'GET',url:'/v1/status?run_id=123456790&run_attempt=1'
 })).status,403);

 const mismatch=await request({
  ...upload,
  headers:{...upload.headers,'X-Preview-Pull-Request':'110'}
 });
 assert.equal(mismatch.status,409);
 assert.equal(JSON.parse(mismatch.body).state,undefined);

 const newer=await request({
  ...upload,
  claims:{run_id:'123456790',run_attempt:'1'},
  body:'newer archive',
  headers:{...upload.headers,'Content-Length':13,'X-Preview-Pull-Request':'110'}
 });
 assert.equal(newer.status,202);

 const supersededDeploy=await request(upload);
 assert.equal(supersededDeploy.status,409);
 assert.equal(JSON.parse(supersededDeploy.body).state,'superseded');

 const supersededStatus=await request({
  method:'GET',url:'/v1/status?run_id=123456789&run_attempt=1'
 });
 assert.equal(supersededStatus.status,200);
 assert.equal(JSON.parse(supersededStatus.body).state,'superseded');

 const firstDone=await new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,path:'/v1/deploy',method:'POST',headers:{
   Authorization:`Bearer ${token({run_id:'123456791',run_attempt:'1'})}`,
   'Content-Type':'application/gzip','Content-Length':14,
   'X-Preview-Pull-Request':'111',
   'X-Preview-Sha':'0123456789abcdef0123456789abcdef01234567'
  }},res=>{
   const chunks=[];
   res.on('data',chunk=>chunks.push(chunk));
   res.on('end',()=>resolve({status:res.statusCode,body:Buffer.concat(chunks).toString()}));
  });
  req.on('error',reject);
  req.write('first ');
  req.flushHeaders();
  setTimeout(async()=>{
   try{
    const concurrent=await request({
     ...upload,
     claims:{run_id:'123456792',run_attempt:'1'}
    });
    assert.equal(concurrent.status,429);
    req.end('archive!');
   }catch(error){
    req.destroy(error);
    reject(error);
   }
  },25);
 });
 assert.equal(firstDone.status,202);
});

test('preview receiver returns 500 rather than 401 when the JWKS file is missing',async t=>{
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'tmc-preview-missing-jwks-'));
 const {server}=createReceiver({socketPath:'unused-in-test',stateDirectory:directory,jwksPath:path.join(directory,'missing.json')});
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 t.after(async()=>{
  const closed=once(server,'close');
  server.close();
  await closed;
  await fs.rm(directory,{recursive:true,force:true});
 });
 const {port}=server.address();
 const res=await new Promise((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,path:'/v1/status?run_id=1&run_attempt=1',method:'GET',headers:{Authorization:'Bearer x'}},r=>{
   const chunks=[];r.on('data',c=>chunks.push(c));r.on('end',()=>resolve({status:r.statusCode,body:Buffer.concat(chunks).toString()}));
  });
  req.on('error',reject);req.end();
 });
 assert.equal(res.status,500);
});
