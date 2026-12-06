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
const CLEANUP_WORKFLOW=`${REPOSITORY}/.github/workflows/preview-cleanup.yml@refs/heads/main`;
const MAX_BUNDLE_BYTES=100*1024*1024;
const MAX_QUEUED_BYTES=600*1024*1024;
const MAX_QUEUED_BUNDLES=6;
const MAX_REQUEST_SECONDS=180;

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
 if(claims.repository!==REPOSITORY||String(claims.repository_id)!==REPOSITORY_ID||
  String(claims.repository_owner_id)!==OWNER_ID||claims.repository_visibility!=='private')
  throw Error('Token is not from the preview repository.');
 if(typeof claims.run_id!=='string'||!/^[1-9]\d{0,15}$/.test(claims.run_id)||
  typeof claims.run_attempt!=='string'||!/^[1-9]\d{0,5}$/.test(claims.run_attempt)||
  typeof claims.sha!=='string'||!/^([a-f0-9]{40}|[a-f0-9]{64})$/i.test(claims.sha))
  throw Error('Token is missing workflow run identity.');
 return claims;
}

function authorize(claims,operation,pr){
 if(operation==='deploy'){
  if(claims.event_name!=='pull_request')throw Error('Workflow event is not allowed.');
  const match=new RegExp(`^${BUILD_WORKFLOW.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}@refs/pull/([1-9]\\d{0,7})/merge$`).exec(claims.workflow_ref||'');
  if(!match||claims.ref!==`refs/pull/${match[1]}/merge`||Number(match[1])!==pr)
   throw Error('Workflow identity does not match the pull request.');
  return {pr:Number(match[1]),runId:Number(claims.run_id),runAttempt:Number(claims.run_attempt),sha:claims.sha.toLowerCase()};
 }
 if(operation==='close'){
  if(claims.event_name!=='pull_request_target'||claims.workflow_ref!==CLEANUP_WORKFLOW||
   claims.ref!=='refs/heads/main')throw Error('Preview deletion requires the trusted cleanup workflow.');
  return {pr,runId:Number(claims.run_id),runAttempt:Number(claims.run_attempt),sha:claims.sha.toLowerCase()};
 }
 if(operation==='status'){
  const buildMatch=new RegExp(`^${BUILD_WORKFLOW.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')}@refs/pull/([1-9]\\d{0,7})/merge$`).exec(claims.workflow_ref||'');
  const buildOwnsPr=claims.event_name==='pull_request'&&buildMatch&&
   claims.ref===`refs/pull/${buildMatch[1]}/merge`&&Number(buildMatch[1])===pr;
  if(!buildOwnsPr)throw Error('Status access requires the matching preview workflow.');
  return {pr};
 }
 throw Error('Unsupported operation.');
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

function createReceiver({socketPath=process.env.TMC_PREVIEW_API_SOCKET,
 stateDirectory=process.env.TMC_PREVIEW_STATE_DIRECTORY||'/var/lib/tmc-preview-manager',
 jwksPath=process.env.TMC_PREVIEW_JWKS_PATH||'/etc/tmc-preview/github-oidc-jwks.json',
 now=()=>Math.floor(Date.now()/1000)}={}){
 if(!socketPath)throw Error('TMC_PREVIEW_API_SOCKET is required.');
 let activeUploads=0;
 const server=http.createServer(async(req,res)=>{
  const url=new URL(req.url,'http://preview.local');
  const operation=url.pathname==='/v1/deploy'&&req.method==='POST'?'deploy':
   url.pathname==='/v1/delete'&&req.method==='POST'?'close':
   url.pathname==='/v1/status'&&req.method==='GET'?'status':'';
  if(!operation){res.writeHead(404,{'Content-Type':'application/json'});res.end('{"error":"Not found."}');return;}
  try{
   let claims;
   try{claims=verifyToken(bearer(req),JSON.parse(fs.readFileSync(jwksPath,'utf8')),now());}
   catch{throw Object.assign(Error('Unauthorized.'),{status:401});}
   const requestedPr=operation==='deploy'
    ?Number((claims.workflow_ref||'').match(/@refs\/pull\/([1-9]\d{0,7})\/merge$/)?.[1])
    :validPullRequest(url.searchParams.get('pull_request')||req.headers['x-preview-pull-request']);
   let identity;
   try{identity=authorize(claims,operation,requestedPr);}
   catch{throw Object.assign(Error('Workflow identity is not authorized.'),{status:403});}
   if(operation==='status'){
    const runValue=url.searchParams.get('run_id')||'';
    const attemptValue=url.searchParams.get('run_attempt')||'';
    if(!/^[1-9]\d{0,15}$/.test(runValue)||!Number.isSafeInteger(Number(runValue))||
     !/^[1-9]\d{0,5}$/.test(attemptValue))
     throw Object.assign(Error('Missing workflow run identity.'),{status:400});
    const expectedRun=Number(runValue),expectedAttempt=Number(attemptValue);
    if(expectedRun!==Number(claims.run_id)||expectedAttempt!==Number(claims.run_attempt))
     throw Object.assign(Error('Workflow run identity does not match.'),{status:403});
    const statusPath=path.join(stateDirectory,'status',`${identity.pr}.json`);
    let status;
    try{status=JSON.parse(fs.readFileSync(statusPath,'utf8'));}catch(error){
     if(error.code!=='ENOENT')throw error;
     status={state:'pending'};
    }
    if(Number(status.run_id||0)<expectedRun||
     Number(status.run_id||0)===expectedRun&&Number(status.run_attempt||0)<expectedAttempt)
     status={state:'pending'};
    else if(Number(status.run_id||0)>expectedRun||
     Number(status.run_id||0)===expectedRun&&Number(status.run_attempt||0)>expectedAttempt)
     status={state:'superseded'};
    res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({...status,pull_request:identity.pr,url:`https://pr-${identity.pr}.preview.themoralcoalition.org`}));
    return;
   }
   if(operation==='close'){
    const jobId=`pr${identity.pr}-run${identity.runId}-attempt${identity.runAttempt}`;
    await enqueue(stateDirectory,{...identity,operation:'delete',jobId,createdAt:new Date().toISOString()});
    res.writeHead(202,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({state:'queued',pull_request:identity.pr}));
    return;
   }
   const length=Number(req.headers['content-length']);
   if(req.headers['content-type']!=='application/gzip'||!Number.isSafeInteger(length)||length<1||length>MAX_BUNDLE_BYTES)
    throw Object.assign(Error('Invalid preview bundle size or type.'),{status:413});
   if(activeUploads>=1)
    throw Object.assign(Error('Preview queue is full.'),{status:429});
   const jobId=`pr${identity.pr}-run${identity.runId}-attempt${identity.runAttempt}`;
   const directory=path.join(stateDirectory,'inbox');
   await fs.promises.mkdir(directory,{recursive:true,mode:0o700});
   const usage=await queuedBytes(directory);
   if(usage.bundles>=MAX_QUEUED_BUNDLES||usage.bytes+length>MAX_QUEUED_BYTES)
    throw Object.assign(Error('Preview queue is full.'),{status:429});
   const bundlePath=path.join(directory,`${jobId}.tar.gz`);
   const tempBundlePath=path.join(directory,`.${jobId}.${crypto.randomUUID()}.tmp`);
   if(activeUploads>=1)
    throw Object.assign(Error('Preview queue is full.'),{status:429});
   activeUploads++;
   let linked=false,saved=false;
   try{
    let received=0;
    const limited=new Transform({transform(chunk,encoding,callback){
     received+=chunk.length;
     callback(received>MAX_BUNDLE_BYTES?Object.assign(Error('Preview bundle is too large.'),{status:413}):null,chunk);
    }});
    await pipeline(req,limited,fs.createWriteStream(tempBundlePath,{
     flags:fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,
     mode:0o600
    }));
    if(received!==length)throw Error('Preview bundle length does not match Content-Length.');
    const handle=await fs.promises.open(tempBundlePath,'r+');
    try{await handle.sync();}finally{await handle.close();}
    await fs.promises.link(tempBundlePath,bundlePath);
    linked=true;
    await fs.promises.unlink(tempBundlePath);
    await enqueue(stateDirectory,{...identity,operation:'deploy',jobId,bundle:`${jobId}.tar.gz`,createdAt:new Date().toISOString()});
    saved=true;
   }finally{
    await fs.promises.unlink(tempBundlePath).catch(()=>{});
    if(linked&&!saved)await fs.promises.unlink(bundlePath).catch(()=>{});
    activeUploads--;
   }
   res.writeHead(202,{'Content-Type':'application/json','Cache-Control':'no-store'});
   res.end(JSON.stringify({state:'queued',pull_request:identity.pr}));
  }catch(error){
   if(!res.headersSent){
    const status=Number.isInteger(error.status)?error.status:error.code==='EEXIST'?409:500;
    res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify({error:status>=500?'Preview controller error.':error.message}));
   }else res.destroy();
  }
 });
 server.headersTimeout=15_000;
 server.requestTimeout=MAX_REQUEST_SECONDS*1000;
 server.keepAliveTimeout=5_000;
 return {server,listen(){
  server.listen(socketPath);
  return server;
 }};
}

async function enqueue(stateDirectory,manifest){
 const directory=path.join(stateDirectory,'inbox');
 await fs.promises.mkdir(directory,{recursive:true,mode:0o700});
 const target=path.join(directory,`${manifest.jobId}.ready`);
 const temp=`${target}.${crypto.randomUUID()}.tmp`;
 const stored={...manifest,run_id:manifest.runId,run_attempt:manifest.runAttempt};
 delete stored.runId;
 delete stored.runAttempt;
 try{
  await fs.promises.writeFile(temp,JSON.stringify(stored),{flag:'wx',mode:0o600});
  await fs.promises.link(temp,target);
 }finally{
  await fs.promises.unlink(temp).catch(()=>{});
 }
}

if(require.main===module)createReceiver().listen();
module.exports={verifyToken,authorize,createReceiver,validPullRequest};
