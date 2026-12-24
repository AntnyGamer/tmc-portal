'use strict';
const crypto=require('node:crypto');
const express=require('express');
const qrcode=require('qrcode-generator');
const {problem}=require('./member-hub-common');
const {withTransaction}=require('../data/transaction');

const schema=`
 CREATE TABLE IF NOT EXISTS baileys_settings (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK(singleton),
  enabled BOOLEAN NOT NULL DEFAULT FALSE, account TEXT,
  approved TEXT[] NOT NULL DEFAULT '{}'
 );
 INSERT INTO baileys_settings(singleton) VALUES(TRUE) ON CONFLICT DO NOTHING;
 CREATE TABLE IF NOT EXISTS baileys_auth (
  key TEXT PRIMARY KEY, encrypted BYTEA NOT NULL
 );
`;
const GROUP=/^\d{5,32}(?:-\d{1,20})?@g\.us$/;
const ACCOUNT=/^\d{5,32}(?::\d+)?@(?:s\.whatsapp\.net|lid)$/;
const normalize=id=>typeof id==='string'&&ACCOUNT.test(id)?id.replace(/:\d+@/,'@'):null;
const LOCK=714583162;
const logger={level:'silent',trace(){},debug(){},info(){},warn(){},error(){},fatal(){},child(){return this;}};
const groupAge=5*60_000,qrAge=55_000;
const emptyConfig={enabled:false,account:null,approved:[]};
const terminalDisconnect=(reason,registered)=>[401,403,411,440].includes(reason)||!registered&&reason!==515;

function createBaileysManager({getPool,initDb,signingKey,preview=false,loadBaileys=()=>import('baileys')}){
 const available=!preview&&typeof signingKey==='string'&&Boolean(signingKey);
 const key=available?Buffer.from(crypto.hkdfSync('sha256',Buffer.from(signingKey),Buffer.alloc(0),'tmc-portal-baileys-auth-v1',32)):null;
 let lib=null,lease=null,sock=null,handler=()=>{},generation=0,stopped=false;
 let connected=0,account=null,phoneAccount=null,display=null,qr=null,qrAt=0,status='disabled',lastError=null;
 let config={...emptyConfig},groups=new Map(),knownAt=0,groupRequest=null,groupRevision=0,groupRetryAt=0;
 let retry=null,heartbeat=null,attempt=0,control=Promise.resolve(),writes=Promise.resolve(),closing=Promise.resolve(),leaseError=null;
 const lock=fn=>{const p=control.then(fn);control=p.catch(()=>{});return p;};
 const serial=fn=>{const p=writes.then(fn);writes=p.catch(()=>{});return p;};
 const authKey=(type,id)=>crypto.createHmac('sha256',key).update(JSON.stringify([type,id])).digest('hex');
 function encrypt(value,id){
  const nonce=crypto.randomBytes(12),cipher=crypto.createCipheriv('aes-256-gcm',key,nonce);
  cipher.setAAD(Buffer.from(id));
  return Buffer.concat([nonce,cipher.update(JSON.stringify(value,lib.BufferJSON.replacer),'utf8'),cipher.final(),cipher.getAuthTag()]);
 }
 function decrypt(data,id){
  const bytes=Buffer.from(data);
  if(bytes.length<29)throw Error('Invalid encrypted auth');
  const decipher=crypto.createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
  decipher.setAAD(Buffer.from(id));decipher.setAuthTag(bytes.subarray(-16));
  return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(12,-16)),decipher.final()]).toString('utf8'),lib.BufferJSON.reviver);
 }
 async function readConfig(db=getPool()){
  const {rows:[row]}=await db.query('SELECT enabled,account,approved FROM baileys_settings WHERE singleton');
  return row||{...emptyConfig};
 }
 function loseLease(db){
  if(lease!==db)return;
  closeSocket();lease=null;clearInterval(heartbeat);heartbeat=null;
  db.removeListener?.('error',leaseError);leaseError=null;
  try{db.release(true);}catch{}
  if(config.enabled)fail('Database connection lost.');
  else{clearRetry();status='disabled';lastError='Database connection lost. Refresh to try again.';}
 }
 async function acquire(){
  if(lease)return true;
  const db=await getPool().connect();
  try{
   const {rows:[row]}=await db.query('SELECT pg_try_advisory_lock($1) AS locked',[LOCK]);
   if(!row.locked){db.release();return false;}
   lease=db;
   leaseError=()=>loseLease(db);db.on?.('error',leaseError);
   heartbeat=setInterval(()=>{void lock(async()=>{
    if(lease!==db)return;
    try{config=await readConfig(db);if(!config.enabled){await release();status='disabled';}}
    catch{loseLease(db);}
   });},15000);
   heartbeat.unref?.();
   return true;
  }catch(error){db.release(true);throw error;}
 }
 function closeSocket(){
  generation++;connected=0;account=null;phoneAccount=null;display=null;qr=null;qrAt=0;knownAt=0;groups.clear();groupRequest=null;groupRevision++;groupRetryAt=0;
  const old=sock;sock=null;
  if(old)closing=Promise.resolve().then(()=>old.end?.(undefined)).catch(()=>{});
  return closing;
 }
 async function release(){
  await closeSocket();clearInterval(heartbeat);heartbeat=null;
  await writes;
  const db=lease;lease=null;
  if(db){db.removeListener?.('error',leaseError);leaseError=null;try{await db.query('SELECT pg_advisory_unlock($1)',[LOCK]);db.release();}catch{db.release(true);}}
 }
 function clearRetry(){clearTimeout(retry);retry=null;}
 function schedule(delay=Math.min(60000,1000*2**Math.min(attempt++,6))){
  clearRetry();
  if(stopped||!config.enabled)return;
  retry=setTimeout(()=>{retry=null;void lock(()=>connect(false)).catch(()=>fail('Connection unavailable. Please try again.'));},delay);
  retry.unref?.();
 }
 function fail(message){lastError=message;status='reconnecting';schedule();}
 async function persist(db,values){
  if(db!==lease)throw Error('Auth lease lost');
  const updates=values.filter(([,value])=>value!=null);
  const deletes=values.filter(([,value])=>value==null).map(([id])=>id);
  await db.query("WITH removed AS (DELETE FROM baileys_auth WHERE key=ANY($1::text[])) INSERT INTO baileys_auth(key,encrypted) SELECT * FROM unnest($2::text[],$3::bytea[]) ON CONFLICT(key) DO UPDATE SET encrypted=EXCLUDED.encrypted",[deletes,updates.map(([id])=>id),updates.map(([id,value])=>encrypt(value,id))]);
 }
 async function loadAuth(db,version){
  const credsId=authKey('creds','singleton'),{rows:[row]}=await db.query('SELECT encrypted FROM baileys_auth WHERE key=$1',[credsId]);
  const creds=row?decrypt(row.encrypted,credsId):lib.initAuthCreds();
  return {creds,keys:{
   get(type,ids){if(generation!==version)throw Error('Auth socket closed');return serial(async()=>{
    if(db!==lease)throw Error('Auth lease lost');
    const map=new Map(ids.map(id=>[authKey(type,id),id]));
    const {rows}=await db.query('SELECT key,encrypted FROM baileys_auth WHERE key=ANY($1::text[])',[[...map.keys()]]);
    const result=Object.create(null);
    for(const row of rows){
     let value=decrypt(row.encrypted,row.key);
     if(type==='app-state-sync-key'&&value)value=lib.proto.Message.AppStateSyncKeyData.fromObject(value);
     result[map.get(row.key)]=value;
    }
    return result;
   });},
   set(data){if(generation!==version)throw Error('Auth socket closed');const values=Object.entries(data).flatMap(([type,entries])=>Object.entries(entries).map(([id,value])=>[authKey(type,id),value]));return serial(()=>persist(db,values)).catch(error=>{
    void lock(async()=>{if(lease===db){await release();fail('Unable to save connection credentials.');}});throw error;
   });}
  }};
 }
 async function refreshGroups(force=false){
  if(!connected||!sock||(!force&&Date.now()<groupRetryAt))return;
  if(groupRequest)return groupRequest;
  const current=sock,revision=groupRevision;
  const request=(async()=>{
   try{
    const all=await current.groupFetchAllParticipating();
    if(sock!==current||!connected||revision!==groupRevision)return;
    const next=new Map();
    for(const [id,metadata] of Object.entries(all||{}).slice(0,500)){
     if(GROUP.test(id)&&metadata&&typeof metadata==='object')next.set(id,{id,name:String(metadata.subject||'WhatsApp group').slice(0,160),metadata});
    }
    groups=next;knownAt=Date.now();groupRetryAt=0;if(lastError==='Could not load WhatsApp groups. Refresh to try again.')lastError=null;
   }catch{if(sock===current){groups.clear();knownAt=0;groupRetryAt=Date.now()+15000;lastError='Could not load WhatsApp groups. Refresh to try again.';}}
  })();
  groupRequest=request;
  try{await request;}finally{if(groupRequest===request)groupRequest=null;}
 }
 async function clearConnection(){
  await withTransaction(getPool(),async db=>{
   await db.query('SELECT 1 FROM baileys_settings WHERE singleton FOR UPDATE');
   await db.query("WITH removed AS (DELETE FROM baileys_auth), links AS (DELETE FROM baileys_links), challenges AS (DELETE FROM baileys_link_challenges) UPDATE baileys_settings SET enabled=FALSE,account=NULL,approved='{}' WHERE singleton");
  });
 }
 async function onConnection(current,update,db,creds){
  if(sock!==current||lease!==db||stopped)return;
  if(update.qr&&!creds.registered){
   const image=qrcode(0,'M');image.addData(update.qr);image.make();
   qr=image.createDataURL(4,8);qrAt=Date.now();status='pairing';lastError=null;
  }
  if(update.passkeyRequired)lastError='WhatsApp requires additional device verification. Complete it on the phone or try pairing again.';
  if(update.connection==='open'){
   const ids=[normalize(creds.me?.id),normalize(current.user?.id),normalize(creds.me?.lid),normalize(current.user?.lid)].filter(Boolean);
   const id=ids.includes(config.account)?config.account:ids.find(value=>value.endsWith('@lid'))||ids[0];
   if(!id){await release();status='needs_pairing';lastError='Unable to verify the connected account.';return;}
   if(config.account!==id){
    await db.query("UPDATE baileys_settings SET account=$1,approved='{}' WHERE singleton",[id]);
    config={...config,account:id,approved:[]};
   }
   account=id;phoneAccount=ids.find(value=>value.endsWith('@s.whatsapp.net'))||null;display=String(current.user?.name||'').slice(0,160)||null;
   connected=Date.now();status='connected';qr=null;qrAt=0;attempt=0;lastError=null;
   void refreshGroups();
  }
  if(update.connection==='close'){
   const reason=update.lastDisconnect?.error?.output?.statusCode,registered=Boolean(creds.registered);
   const terminal=terminalDisconnect(reason,registered);
   if(terminal){config={...config,enabled:false};clearRetry();}
   await closeSocket();await writes;
   if(reason===401){
    await clearConnection();
    config={...emptyConfig};
    await release();status='needs_pairing';lastError='Linked device was removed. Connect again.';return;
   }
   if(terminal){
    await db.query('UPDATE baileys_settings SET enabled=FALSE WHERE singleton');config={...config,enabled:false};
    await release();status='needs_pairing';
    lastError=reason===440?'Another client is using this session. Disconnect it before reconnecting.':reason===403?'WhatsApp refused the connection. Review the account on your phone.':'Connection closed. Connect again.';
    return;
   }
   status='reconnecting';lastError='Connection interrupted. Reconnecting.';
   schedule(reason===515?0:undefined);
  }
 }
 async function connect(explicit){
  if(stopped||!available||sock)return;
  if(!await acquire()){status='unavailable';lastError='Connection is managed by another portal process.';schedule();return;}
  const db=lease;
  config=await readConfig(db);
  if(!config.enabled){await release();status='disabled';return;}
  try{
   lib=lib||await loadBaileys();
   const version=++generation,state=await loadAuth(db,version);
   if(stopped||lease!==db){await release();return;}
   if(!state.creds.registered&&!explicit){await release();status='needs_pairing';return;}
   status='connecting';lastError=null;
   const current=lib.default({auth:state,logger,autoConnect:false,reconnect:false,markOnlineOnConnect:false,syncFullHistory:false,shouldSyncHistoryMessage:()=>false,getMessage:async()=>undefined,
    cachedGroupMetadata:async id=>Date.now()-knownAt<groupAge?groups.get(id)?.metadata:undefined});
   sock=current;
   current.ev.on('creds.update',update=>{
    if(sock!==current||generation!==version||lease!==db)return;
    Object.assign(state.creds,update);
    const snapshot=JSON.parse(JSON.stringify(state.creds,lib.BufferJSON.replacer),lib.BufferJSON.reviver);
    void serial(()=>persist(db,[[authKey('creds','singleton'),snapshot]])).catch(()=>{void lock(async()=>{if(sock===current){await release();fail('Unable to save connection credentials.');}});});
   });
   current.ev.on('connection.update',update=>{void lock(async()=>{
    if(sock!==current||lease!==db||stopped)return;
    try{await onConnection(current,update,db,state.creds);}
    catch{
     if(lease!==db)return;
     await release();
     const reason=update.lastDisconnect?.error?.output?.statusCode;
     if(update.connection==='close'&&terminalDisconnect(reason,state.creds.registered)){
      clearRetry();status='needs_pairing';lastError='Unable to clear the connection. Forget it and pair again.';
     }else fail('Connection could not be initialized.');
    }
   }).catch(()=>{});});
   let inFlight=0;
   current.ev.on('messages.upsert',upsert=>{
    if(!manager.isCurrent(current)||upsert?.type!=='notify'||inFlight>=4)return;
    inFlight++;
    void Promise.resolve().then(()=>handler(current,upsert)).catch(()=>{}).finally(()=>inFlight--);
   });
   for(const name of ['groups.update','group-participants.update','groups.upsert'])current.ev.on(name,()=>{
    // groupFetchAllParticipating itself emits groups.update; keep the returned snapshot.
    if(sock===current&&!(name==='groups.update'&&groupRequest)){knownAt=0;groups.clear();groupRevision++;}
   });
   void Promise.resolve(current.connect()).catch(()=>{void lock(async()=>{if(sock===current){await release();fail('Connection unavailable. Please try again.');}});});
  }catch{
   await release();status='needs_pairing';lastError='Unable to restore the connection. Disconnect and pair again.';
  }
 }
 async function assertActor(actor){
  if(!actor?.sid||!actor.personId)throw problem('Please sign in again.',401);
  const {rows}=await getPool().query('SELECT 1 FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.is_admin AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW()',[actor.personId,actor.version,actor.sid]);
  if(!rows.length)throw problem('Administrator access required.',403);
 }
 const manager={
  start(){if(!available)return;stopped=false;void lock(async()=>{await initDb();config=await readConfig();if(config.enabled)await connect(false);}).catch(()=>fail('Could not load connection settings.'));},
  stop(){stopped=true;clearRetry();closeSocket();return lock(release);},
  getSocket(){return connected?sock:null;},
  isCurrent(current){return Boolean(current&&sock===current&&lease&&connected&&config.enabled&&!stopped);},
  accountId(current=manager.getSocket()){return manager.isCurrent(current)?account:null;},
  connectedAt(current=manager.getSocket()){return manager.isCurrent(current)?connected:0;},
  setMessageHandler(next){handler=next;},
  async isApprovedGroup(id){
   const current=sock;
   if(!manager.isCurrent(current)||!GROUP.test(id)||!config.approved.includes(id))return false;
   if(Date.now()-knownAt>=groupAge)await refreshGroups();
   if(!manager.isCurrent(current)||!groups.has(id))return false;
   const saved=await readConfig();
   return manager.isCurrent(current)&&saved.enabled&&saved.account===account&&saved.approved.includes(id);
  },
  async getStatus({refresh=false}={}){
   if(!available)return {available:false,enabled:false,connected:false,status:'unavailable',account:null,qr:null,groups:[],lastError:null,hasSession:false};
   if(!lease){config=await readConfig();if(config.enabled&&status==='disabled')status='needs_pairing';}
   if(refresh&&connected)await refreshGroups(true);
   return {available:true,enabled:config.enabled,connected:Boolean(connected),status:config.enabled||status==='needs_pairing'?status:'disabled',account:phoneAccount||account,accountName:display,qr:qr&&Date.now()-qrAt<qrAge?qr:null,
    groups:connected?[...groups.values()].map(({id,name})=>({id,name,approved:config.approved.includes(id)})).sort((a,b)=>a.name.localeCompare(b.name)):[],lastError,hasSession:Boolean(config.account)};
  },
  enable(actor){return lock(async()=>{
   await assertActor(actor);
   if(!available||stopped)throw problem('WhatsApp linked devices are unavailable.',503);
   clearRetry();
   if(!await acquire())throw problem('Connection is managed by another portal process.',409);
   await lease.query('UPDATE baileys_settings SET enabled=TRUE WHERE singleton');
   config=await readConfig(lease);
   if(!sock)await connect(true);
   return manager.getStatus();
  });},
  disable(actor){return lock(async()=>{
   await assertActor(actor);
   if(!available)throw problem('WhatsApp linked devices are unavailable.',503);
   if(!await acquire())throw problem('Connection is managed by another portal process.',409);
   clearRetry();await lease.query('UPDATE baileys_settings SET enabled=FALSE WHERE singleton');
   config=await readConfig(lease);await release();status='disabled';lastError=null;
   return manager.getStatus();
  });},
  forget(actor){return lock(async()=>{
   await assertActor(actor);
   if(!available)throw problem('WhatsApp linked devices are unavailable.',503);
   if(!await acquire())throw problem('Connection is managed by another portal process.',409);
   clearRetry();connected=0;config={...config,enabled:false};
   const current=sock;
   if(current){let timeout;try{await Promise.race([current.logout(),new Promise(resolve=>{timeout=setTimeout(resolve,5000);})]);}catch{}finally{clearTimeout(timeout);}}
   await closeSocket();await writes;
   try{await clearConnection();}
   catch{await release();status='needs_pairing';lastError='Unable to forget the connection. Try Forget link again.';throw problem(lastError,503);}
   config={...emptyConfig};await release();status='disabled';lastError=null;
   return manager.getStatus();
  });},
  approve(ids,actor){return lock(async()=>{
   await assertActor(actor);
   if(!available||!manager.isCurrent(sock))throw problem('Connect WhatsApp before approving groups.',409);
   if(!Array.isArray(ids)||ids.length>500||new Set(ids).size!==ids.length||ids.some(id=>typeof id!=='string'||!GROUP.test(id)))throw problem('Choose valid groups.');
   if(Date.now()-knownAt>=groupAge)await refreshGroups(true);
   if(ids.some(id=>!groups.has(id)))throw problem('Refresh the group list and choose groups the account has joined.',409);
   await assertActor(actor);
   if(!manager.isCurrent(sock))throw problem('Connect WhatsApp before approving groups.',409);
   await lease.query('UPDATE baileys_settings SET approved=$1 WHERE singleton AND account=$2',[ids,account]);
   config=await readConfig(lease);
   return manager.getStatus();
  });}
 };
 return manager;
}

function registerBaileysAdmin(app,{manager,session,requireMember,requireAdmin}){
 const base='/api/admin/baileys',auth=[session,requireMember,requireAdmin];
 const noStore=(_req,res,next)=>{res.set('Cache-Control','private, no-store');next();};
 const route=fn=>async(req,res)=>res.json(await fn(req));
 app.get(base,...auth,noStore,route(req=>manager.getStatus({refresh:req.query.refresh==='1'})));
 app.post(base+'/connect',...auth,noStore,route(req=>manager.enable(req.user)));
 app.post(base+'/disable',...auth,noStore,route(req=>manager.disable(req.user)));
 app.delete(base,...auth,noStore,route(req=>manager.forget(req.user)));
 app.patch(base+'/groups',express.json({limit:'32kb'}),...auth,noStore,route(req=>manager.approve(req.body?.groups,req.user)));
}

module.exports={schema,createBaileysManager,registerBaileysAdmin};
