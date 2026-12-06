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
  event_name:'pull_request',ref:'refs/pull/109/merge',
  workflow_ref:'AntnyGamer/tmc-portal/.github/workflows/preview-build.yml@refs/pull/109/merge',
  run_id:'123456789',run_attempt:'1',sha:'0123456789abcdef0123456789abcdef01234567',
  ...overrides
 };
 const payload=Buffer.from(JSON.stringify(claims)).toString('base64url');
 const signingInput=`${header}.${payload}`;
 const signature=crypto.sign('RSA-SHA256',Buffer.from(signingInput),privateKey).toString('base64url');
 return `${signingInput}.${signature}`;
}

test('preview receiver accepts a signed token only for the matching PR build',()=>{
 const claims=verifyToken(token(),jwks,now);
 assert.deepEqual(authorize(claims,'deploy',109),{
  pr:109,runId:123456789,runAttempt:1,sha:'0123456789abcdef0123456789abcdef01234567'
 });
 assert.throws(()=>authorize(claims,'deploy',110),/does not match/);
 assert.throws(()=>authorize({...claims,ref:'refs/pull/110/merge'},'deploy',109),/does not match/);
});

test('preview receiver rejects invalid signatures, audience, issuer, and expiry',()=>{
 const valid=token();
 const parts=valid.split('.');
 parts[2]=(parts[2][0]==='A'?'B':'A')+parts[2].slice(1);
 assert.throws(()=>verifyToken(parts.join('.'),jwks,now),/signature/);
 assert.throws(()=>verifyToken(token({aud:'https://example.invalid'}),jwks,now),/issuer or audience/);
 assert.throws(()=>verifyToken(token({iss:'https://example.invalid'}),jwks,now),/issuer or audience/);
 assert.throws(()=>verifyToken(token({exp:now,iat:now-301}),jwks,now),/Expired or invalid/);
});

test('preview receiver restricts deletion and status checks to trusted workflow identities',()=>{
 const cleanup={
  ...verifyToken(token({
   event_name:'pull_request_target',ref:'refs/heads/main',
   workflow_ref:'AntnyGamer/tmc-portal/.github/workflows/preview-cleanup.yml@refs/heads/main'
  }),jwks,now)
 };
 assert.deepEqual(authorize(cleanup,'close',109).pr,109);
 assert.throws(()=>authorize(cleanup,'deploy',109),/event is not allowed/);
 const status=verifyToken(token(),jwks,now);
 assert.deepEqual(authorize(status,'status',109),{pr:109});
 assert.throws(()=>authorize({...status,workflow_ref:'attacker/.github/workflows/preview-status.yml@refs/heads/main'},'status',109),/matching preview workflow/);
});

test('preview receiver rejects missing repository identity and invalid PR numbers',()=>{
 assert.throws(()=>verifyToken(token({repository_id:'1'}),jwks,now),/not from the preview repository/);
 assert.throws(()=>verifyToken(token({repository_owner_id:'2'}),jwks,now),/not from the preview repository/);
 assert.equal(validPullRequest('109'),109);
 for(const value of ['0','-1','1.5','1e3','99999999999999999999','abc'])assert.equal(validPullRequest(value),0);
});

test('preview receiver accepts one matching upload, rejects duplicates, and reports its status',async t=>{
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
  headers:{'Content-Type':'application/gzip','Content-Length':12}
 };
 assert.deepEqual(await request(upload),{status:202,body:'{"state":"queued","pull_request":109}'});
 assert.equal(await fs.readFile(path.join(stateDirectory,'inbox','pr109-run123456789-attempt1.tar.gz'),'utf8'),'test archive');
 const manifest=JSON.parse(await fs.readFile(path.join(stateDirectory,'inbox','pr109-run123456789-attempt1.ready'),'utf8'));
 assert.deepEqual(
  {pr:manifest.pr,run_id:manifest.run_id,run_attempt:manifest.run_attempt},
  {pr:109,run_id:123456789,run_attempt:1}
 );
 assert.equal((await request(upload)).status,409);
 const response=await request({
  method:'GET',url:'/v1/status?pull_request=109&run_id=123456789&run_attempt=1',
  claims:{}
 });
 assert.equal(response.status,200);
 assert.deepEqual(JSON.parse(response.body),{
  state:'pending',pull_request:109,url:'https://pr-109.preview.themoralcoalition.org'
 });
 const otherPr=await request({
  method:'GET',url:'/v1/status?pull_request=110&run_id=123456789&run_attempt=1'
 });
 assert.equal(otherPr.status,403);
});
