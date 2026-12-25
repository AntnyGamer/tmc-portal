'use strict';

const crypto=require('node:crypto');
const fs=require('node:fs');
const http=require('node:http');
const path=require('node:path');
const {pipeline}=require('node:stream/promises');
const {Transform}=require('node:stream');

const REPOSITORY='AntnyGamer/tmc-portal';
const REPOSITORY_ID='1458357711';
const OWNER_ID='79328760';
const ISSUER='https://token.actions.githubusercontent.com';
const AUDIENCE='https://portal-origin.themoralcoalition.org/preview';
const BUILD_WORKFLOW=`${REPOSITORY}/.github/workflows/preview-build.yml`;
const PREVIEW_URL='https://preview.themoralcoalition.org';
const MAX_BUNDLE_BYTES=100*1024*1024;
const MAX_QUEUED_BYTES=100*1024*1024;
const MAX_REQUEST_SECONDS=180;
const DEFAULT_BRANCH='main';

function decodeJson(segment){
 const parsed=JSON.parse(Buffer.from(segment,'base64url').toString('utf8'));
 if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Invalid token.');
 return parsed;
}

function verifyToken(token,jwks,now=Math.floor(Date.now()/1000)){
 if(typeof token!=='string'||token.length>20_000)throw Error('Invalid token.');
 const parts=token.split('.');
 if(parts.length!==3)throw Error('Invalid token.');
 const header=decodeJson(parts[0]),claims=decodeJson(parts[1]);
 if(header.alg!=='RS256'||typeof header.kid!=='string'||!header.kid)throw Error('Invalid token.');
 const key=jwks?.keys?.find(candidate=>candidate.kid===header.kid&&candidate.kty==='RSA'&&candidate.use==='sig');
 if(!key)throw Error('Untrusted signing key.');
 const publicKey=crypto.createPublicKey({key,format:'jwk'});
 const valid=crypto.verify('RSA-SHA256',Buffer.from(`${parts[0]}.${parts[1]}`),publicKey,Buffer.from(parts[2],'base64url'));
 if(!valid)throw Error('Invalid token signature.');
 if(claims.iss!==ISSUER||!(claims.aud===AUDIENCE||Array.isArray(claims.aud)&&claims.aud.includes(AUDIENCE)))
  throw Error('Invalid token issuer or audience.');
 if(!Number.isInteger(claims.exp)||!Number.isInteger(claims.iat)||!Number.isInteger(claims.nbf)||
  claims.exp<=now||claims.iat>now+60||claims.nbf>now+60||claims.exp-claims.iat>600)
  throw Error('Expired or invalid token.');
 // Public previews must originate from the owner's GitHub-hosted PR workflow.
 // The trusted workflow path and main ref are checked by authorize() below.
 const publicPreview=claims.repository_visibility==='public'&&String(claims.actor_id)===OWNER_ID&&
  claims.event_name==='pull_request_target'&&claims.runner_environment==='github-hosted';
 if(claims.repository!==REPOSITORY||String(claims.repository_id)!==REPOSITORY_ID||
  String(claims.repository_owner_id)!==OWNER_ID||(claims.repository_visibility!=='private'&&!publicPreview))
  throw Error('Token is not from the preview repository.');
 if(typeof claims.run_id!=='string'||!/^[1-9]\d{0,15}$/.test(claims.run_id)||
  !Number.isSafeInteger(Number(claims.run_id))||
  typeof claims.run_attempt!=='string'||!/^[1-9]\d{0,5}$/.test(claims.run_attempt)||
  !Number.isSafeInteger(Number(claims.run_attempt))||
  typeof claims.sha!=='string'||!/^([a-f0-9]{40}|[a-f0-9]{64})$/i.test(claims.sha))
  throw Error('Token is missing workflow run identity.');
 return claims;
}

function authorize(claims){
 if(!['pull_request_target','push'].includes(claims.event_name)||
  claims.workflow_ref!==`${BUILD_WORKFLOW}@refs/heads/${DEFAULT_BRANCH}`||
  claims.ref!==`refs/heads/${DEFAULT_BRANCH}`)
  throw Error('Workflow identity does not match the trusted preview workflow.');
 return {runId:Number(claims.run_id),runAttempt:Number(claims.run_attempt)};
}

function bearer(req){
 const match=/^Bearer ([A-Za-z0-9._-]+)$/.exec(req.headers.authorization||'');
 if(!match)throw Error('Missing bearer token.');
 return match[1];
}

function validPullRequest(value){
 if(typeof value!=='string'||!/^[1-9]\d{0,7}$/.test(value))return 0;
 const pr=Number(value);
 return Number.isSafeInteger(pr)&&pr>0&&pr<=10_000_000?pr:0;
}

function validSha(value){
 return typeof value==='string'&&/^([a-f0-9]{40}|[a-f0-9]{64})$/i.test(value);
}

function compareRun(left,right){
 const leftRun=Number(left?.run_id||0),rightRun=Number(right?.run_id||0);
 if(leftRun!==rightRun)return leftRun-rightRun;
 return Number(left?.run_attempt||0)-Number(right?.run_attempt||0);
}

function statusRunComparison(status,identity){
 return Number.isSafeInteger(status?.run_id)&&Number.isSafeInteger(status?.run_attempt)?
  compareRun(status,{run_id:identity.runId,run_attempt:identity.runAttempt}):-1;
}

async function readStatus(stateDirectory){
 try{return JSON.parse(await fs.promises.readFile(path.join(stateDirectory,'status','latest.json'),'utf8'));}
 catch(error){if(error.code==='ENOENT')return {};throw error;}
}

function supersededError(){
 return Object.assign(Error('A newer preview deployment superseded this run.'),{status:409,state:'superseded'});
}

async function writeStatus(stateDirectory,value){
 const current=await readStatus(stateDirectory);
 if(compareRun(current,value)>0)throw supersededError();
 if(compareRun(current,value)===0&&value.state==='queued'&&
  ['deployed','failed'].includes(current.state))return;
 const status={
  state:value.state,run_id:value.run_id,run_attempt:value.run_attempt,url:PREVIEW_URL
 };
 const pullRequest=Number.isInteger(value.pull_request)?value.pull_request:value.pr;
 if(Number.isInteger(pullRequest))status.pull_request=pullRequest;
 if(validSha(value.sha))status.sha=value.sha.toLowerCase();
 if(typeof value.detail==='string')status.detail=value.detail;
 const directory=path.join(stateDirectory,'status');
 await fs.promises.mkdir(directory,{recursive:true,mode:0o750});
 const target=path.join(directory,'latest.json');
 const temporary=`${target}.${crypto.randomUUID()}.tmp`;
 try{
  const handle=await fs.promises.open(temporary,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
  try{await handle.writeFile(JSON.stringify(status));await handle.sync();}finally{await handle.close();}
  await fs.promises.rename(temporary,target);
 }finally{await fs.promises.unlink(temporary).catch(()=>{});}
}

async function queuedBytes(directory){
 let bytes=0,bundles=0;
 for(const name of await fs.promises.readdir(directory)){
  const file=path.join(directory,name);
  let info;
  try{info=await fs.promises.lstat(file);}catch(error){if(error.code==='ENOENT')continue;throw error;}
  if(!info.isFile()||info.isSymbolicLink())throw Error('Invalid item in preview queue.');
  bytes+=info.size;
  if(name.endsWith('.tar.gz')||name.endsWith('.tmp'))bundles++;
 }
 return {bytes,bundles};
}

async function removeOlderUploads(directory,runId,runAttempt){
 for(const name of await fs.promises.readdir(directory)){
  const match=/^run([1-9]\d*)-attempt([1-9]\d*)(?:\.ready|\.tar\.gz)$/.exec(name);
  if(!match)continue;
  if(Number(match[1])<runId||Number(match[1])===runId&&Number(match[2])<runAttempt)
   await fs.promises.unlink(path.join(directory,name));
 }
}

async function enqueue(stateDirectory,manifest){
 const directory=path.join(stateDirectory,'inbox');
 await fs.promises.mkdir(directory,{recursive:true,mode:0o700});
 const target=path.join(directory,`${manifest.job_id}.ready`);
 const temporary=`${target}.${crypto.randomUUID()}.tmp`;
 try{
  await fs.promises.writeFile(temporary,JSON.stringify(manifest),{flag:'wx',mode:0o600});
  await fs.promises.rename(temporary,target);
 }finally{await fs.promises.unlink(temporary).catch(()=>{});}
}

function response(res,status,value){
 res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
 res.end(JSON.stringify(value));
}

function createReceiver({socketPath=process.env.TMC_PREVIEW_API_SOCKET,
 stateDirectory=process.env.TMC_PREVIEW_STATE_DIRECTORY||'/var/lib/tmc-preview-manager',
 jwksPath=process.env.TMC_PREVIEW_JWKS_PATH||'/etc/tmc-preview/github-oidc-jwks.json',
 now=()=>Math.floor(Date.now()/1000)}={}){
 if(!socketPath)throw Error('TMC_PREVIEW_API_SOCKET is required.');
 let activeUploads=0;
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://preview.local');
  const operation=url.pathname==='/v1/deploy'&&req.method==='POST'?'deploy':
   url.pathname==='/v1/status'&&req.method==='GET'?'status':'';
  if(!operation){response(res,404,{error:'Not found.'});return;}
  try{
   let claims,identity;
   const jwks=JSON.parse(await fs.promises.readFile(jwksPath,'utf8'));
   try{
    claims=verifyToken(bearer(req),jwks,now());
    identity=authorize(claims);
   }catch{
    throw Object.assign(Error('Unauthorized workflow token.'),{status:401});
   }
   if(operation==='status'){
    const runValue=url.searchParams.get('run_id')||'';
    const attemptValue=url.searchParams.get('run_attempt')||'';
    if(!/^[1-9]\d{0,15}$/.test(runValue)||!Number.isSafeInteger(Number(runValue))||
     !/^[1-9]\d{0,5}$/.test(attemptValue)||!Number.isSafeInteger(Number(attemptValue)))
     throw Object.assign(Error('Missing workflow run identity.'),{status:400});
    const expected={run_id:Number(runValue),run_attempt:Number(attemptValue)};
    if(expected.run_id!==identity.runId||expected.run_attempt!==identity.runAttempt)
     throw Object.assign(Error('Workflow run identity does not match.'),{status:403});
    let status=await readStatus(stateDirectory);
    if(compareRun(status,expected)>0)status={state:'superseded'};
    else if(compareRun(status,expected)<0)status={state:'pending'};
    response(res,200,{...status,url:PREVIEW_URL});
    return;
   }
   const jobId=`run${identity.runId}-attempt${identity.runAttempt}`;
   const pr=validPullRequest(req.headers['x-preview-pull-request']);
   const sha=req.headers['x-preview-sha'];
   if(!pr||!validSha(sha))throw Object.assign(Error('Invalid selected pull request or commit.'),{status:400});
   const current=await readStatus(stateDirectory);
   const comparison=statusRunComparison(current,identity);
   if(comparison>0)throw supersededError();
   if(comparison===0){
    if(current.pull_request===pr&&current.sha===sha.toLowerCase())
     response(res,202,{state:current.state,pull_request:pr,url:PREVIEW_URL});
    else throw Object.assign(Error('This workflow run already submitted a different preview revision.'),{status:409});
    return;
   }
   const length=Number(req.headers['content-length']);
   if(req.headers['content-type']!=='application/gzip'||!Number.isSafeInteger(length)||length<1||length>MAX_BUNDLE_BYTES)
    throw Object.assign(Error('Invalid preview bundle size or type.'),{status:413});
   if(activeUploads>=1)throw Object.assign(Error('Preview upload is already in progress.'),{status:429});
   activeUploads++;
   const directory=path.join(stateDirectory,'inbox');
   const bundle=`${jobId}.tar.gz`;
   const bundlePath=path.join(directory,bundle);
   const temporary=path.join(directory,`.${jobId}.${crypto.randomUUID()}.tmp`);
   let linked=false,saved=false;
   try{
    await fs.promises.mkdir(directory,{recursive:true,mode:0o700});
    await removeOlderUploads(directory,identity.runId,identity.runAttempt);
    const usage=await queuedBytes(directory);
    if(usage.bundles>=1||usage.bytes+length>MAX_QUEUED_BYTES)
     throw Object.assign(Error('Preview queue is full.'),{status:429});
    let received=0;
    const limited=new Transform({transform(chunk,encoding,callback){
     received+=chunk.length;
     callback(received>MAX_BUNDLE_BYTES?Object.assign(Error('Preview bundle is too large.'),{status:413}):null,chunk);
    }});
    await pipeline(req,limited,fs.createWriteStream(temporary,{
     flags:fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,
     mode:0o600
    }));
    if(received!==length)throw Error('Preview bundle length does not match Content-Length.');
    const handle=await fs.promises.open(temporary,'r+');
    try{await handle.sync();}finally{await handle.close();}
    await fs.promises.link(temporary,bundlePath);
    linked=true;
    await fs.promises.unlink(temporary);
    const manifest={
     pr,run_id:identity.runId,run_attempt:identity.runAttempt,sha:sha.toLowerCase(),bundle,
     job_id:jobId,created_at:new Date().toISOString()
    };
    await enqueue(stateDirectory,manifest);
    const current=await readStatus(stateDirectory);
    if(statusRunComparison(current,identity)>0)throw supersededError();
    await writeStatus(stateDirectory,{...manifest,state:'queued',url:PREVIEW_URL});
    saved=true;
   }finally{
    await fs.promises.unlink(temporary).catch(()=>{});
    if(linked&&!saved){
     await fs.promises.unlink(bundlePath).catch(()=>{});
     await fs.promises.unlink(path.join(directory,`${jobId}.ready`)).catch(()=>{});
    }
    activeUploads--;
   }
   response(res,202,{state:'queued',pull_request:pr,url:PREVIEW_URL});
  }catch(error){
   if(!res.headersSent){
    const status=Number.isInteger(error.status)?error.status:error.code==='EEXIST'?409:500;
    const body={error:status>=500?'Preview controller error.':error.message};
    if(error.state)body.state=error.state;
    response(res,status,body);
   }else res.destroy();
  }
 });
 server.headersTimeout=15_000;
 server.requestTimeout=MAX_REQUEST_SECONDS*1000;
 server.keepAliveTimeout=5_000;
 return {server,listen(){server.listen(socketPath);return server;}};
}

if(require.main===module)createReceiver().listen();
module.exports={verifyToken,authorize,validPullRequest,createReceiver};
