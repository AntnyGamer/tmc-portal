'use strict';
const {createHmac}=require('node:crypto');
const {problem}=require('./member-hub-common');
const {createPhoneBotLinks,createRateLimiter}=require('./bot-commands');
const {parseWhatsAppCommand,runWhatsAppCommand}=require('./whatsapp-commands');
const {isGroupId:groupId,parseUserJid:userJid}=require('./baileys-session');

const links=createPhoneBotLinks({linksTable:'baileys_links',challengesTable:'baileys_link_challenges',scopeColumn:'account_key'});
const schema=links.schema+`
 CREATE TABLE IF NOT EXISTS baileys_inbound (
  digest TEXT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
`;
const freshMs=120000,sendTimeoutMs=10000;
function unwrapMessage(message){
 let content=message?.message;
 for(let depth=0;depth<4&&content?.ephemeralMessage?.message;depth++)content=content.ephemeralMessage.message;
 return content;
}
function sendWithTimeout(work,ms=sendTimeoutMs){
 let timer;
 return Promise.race([
  Promise.resolve().then(work),
  new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error('WhatsApp send timed out.'),{name:'TimeoutError'})),ms);timer.unref?.();})
 ]).finally(()=>clearTimeout(timer));
}
const hash=(key,...parts)=>createHmac('sha256',key).update(JSON.stringify(parts)).digest('hex');
async function senderIdentity(sock,key,group){
 const primary=userJid(group?key.participant:key.remoteJid),alternateRaw=group?key.participantAlt:key.remoteJidAlt,alternate=userJid(alternateRaw);
 if(!primary||alternateRaw&&(!alternate||alternate.lid===primary.lid&&alternate.id!==primary.id))return null;
 let lid=primary.lid?primary:alternate?.lid?alternate:null;
 let pn=primary.number?primary:alternate?.number?alternate:null;
 const mappings=sock.signalRepository?.lidMapping;
 try{
  if(lid){
   const found=userJid(await mappings?.getPNForLID?.(lid.id));
   if(found&&(!found.number||pn&&found.id!==pn.id))return null;
   if(found)pn=found;
  }else if(pn){
   const found=userJid(await mappings?.getLIDForPN?.(pn.id,{useUSync:false}));
   if(found?.lid)lid=found;
  }
  if(lid&&pn){
   const found=userJid(await mappings?.getPNForLID?.(lid.id));
   if(found&&found.id!==pn.id)return null;
  }
 }catch{return null;}
 return {id:lid?.id||null,rateId:lid?.id||primary.id,hint:pn?'Phone ending '+pn.number.slice(-4):null};
}
function parseMessage(message,connectedAt,now){
 const key=message?.key,chat=key?.remoteJid;
 if(!key||key.fromMe!==false||typeof key.id!=='string'||!(/^[A-Za-z0-9_-]{8,160}$/).test(key.id))return null;
 const group=groupId(chat);
 if(!group&&!userJid(chat))return null;
 const stamp=Number(message.messageTimestamp)*1000;
 if(!Number.isSafeInteger(stamp)||!Number.isFinite(connectedAt)||stamp<connectedAt||stamp>now+10000||now-stamp>freshMs)return null;
 const content=unwrapMessage(message);
 const body=content?.conversation??content?.extendedTextMessage?.text;
 const command=parseWhatsAppCommand(body,group);
 return command?{key,chat,group,...command,stamp}:null;
}
function createBaileysCommandHandler({getPool,signingKey,manager,sendTimeout=sendTimeoutMs}){
 const allowRate=createRateLimiter();
 let lastPruned=0;
 return async(sock,upsert)=>{
  if(!signingKey||upsert?.type!=='notify'||upsert.requestId||!Array.isArray(upsert.messages)||!manager.isCurrent(sock))return;
  const account=manager.accountId(sock),connectedAt=manager.connectedAt(sock);
  if(typeof account!=='string'||!account||!Number.isFinite(connectedAt))return;
  const accountKey=hash(signingKey,'account',account);
  for(const message of upsert.messages.slice(0,100)){
   try{
    const now=Date.now(),msg=parseMessage(message,connectedAt,now);
    if(!msg||!manager.isCurrent(sock)||msg.group&&!await manager.isApprovedGroup(msg.chat))continue;
    const identity=await senderIdentity(sock,msg.key,msg.group);
    if(!identity||!manager.isCurrent(sock))continue;
    const db=getPool(),senderKey=identity.id?hash(signingKey,'sender',account,identity.id):null;
    if(now-lastPruned>=60000){await db.query("DELETE FROM baileys_inbound WHERE received_at<NOW()-INTERVAL '10 minutes'");lastPruned=now;}
    // Claim first so duplicate deliveries never consume the sender's rate limit.
    const digest=hash(signingKey,'message',account,msg.key.id);
    const {rows:claimed}=await db.query('INSERT INTO baileys_inbound(digest) VALUES($1) ON CONFLICT DO NOTHING RETURNING digest',[digest]);
    if(!claimed.length||!manager.isCurrent(sock)||msg.group&&!await manager.isApprovedGroup(msg.chat))continue;
    const {text,person}=await runWhatsAppCommand(db,msg,{
     links,scope:accountKey,senderKey,senderHint:identity.hint,hashChallenge:value=>hash(signingKey,'challenge',value),
     replyAllowed:allowRate(hash(signingKey,'rate',account,identity.rateId),now)
    });
    if(!text||!manager.isCurrent(sock)||Date.now()-msg.stamp>freshMs)continue;
    if(person){
     const current=await links.linkedPerson(db,accountKey,senderKey);
     if(!current||String(current.id)!==String(person.id)||current.credential_version!==person.credential_version)continue;
    }
    if(!manager.isCurrent(sock)||Date.now()-msg.stamp>freshMs||msg.group&&!await manager.isApprovedGroup(msg.chat))continue;
    // Do not quote or echo incoming text or credentials. Never retry ambiguous sends.
    if(manager.isCurrent(sock)){
     const sent=await sendWithTimeout(()=>sock.sendMessage(msg.chat,{text}),sendTimeout);
     manager.rememberSentMessage?.(sock,sent);
    }
   }catch(error){console.error('WhatsApp linked-device command failed:',error?.name==='TimeoutError'?'timeout':'error');}
  }
 };
}
function registerBaileysAccount(app,{getPool,session,requireMember,manager,signingKey}){
 async function context(){
  const status=await manager.getStatus();
  const sock=manager.getSocket();
  const account=sock&&manager.isCurrent(sock)?manager.accountId(sock):null;
  if(!signingKey||!status.enabled||!status.connected||typeof account!=='string'||!account)return null;
  const phone=userJid(status.account)?.number;
  return {sock,account,scope:hash(signingKey,'account',account),phoneNumber:phone&&/^[1-9]\d{7,14}$/.test(phone)?'+'+phone:null,responseExtras:{connected:true}};
 }
 async function lockConnection(db,ctx){
  const {rows}=await db.query('SELECT 1 FROM baileys_settings WHERE singleton AND enabled AND account=$1 FOR SHARE',[ctx.account]);
  if(!rows.length||!manager.isCurrent(ctx.sock)||manager.accountId(ctx.sock)!==ctx.account)throw problem('The WhatsApp connection changed. Try again.',409);
 }
 links.registerAccountRoutes(app,{
  path:'/api/account/baileys',getPool,session,requireMember,getContext:context,
  hashChallenge:v=>hash(signingKey,'challenge',v),
  beforeWrite:(db,ctx)=>lockConnection(db,ctx),
  statusExtras:async(_,ctx)=>({connected:!!ctx}),
  offlineStatus:async(pool,user)=>{
   const {rows}=await pool.query('SELECT 1 FROM baileys_links WHERE person_id=$1',[user.personId]);
   return {available:!!rows.length,connected:false,linked:!!rows.length,linking:null,expiresAt:null,senderHint:null};
  },
  unavailableError:()=>problem('The WhatsApp bot is not connected.',503),
  alreadyLinkedMessage:'Your WhatsApp account is already connected. Disconnect it first.',
  confirmMissingMessage:'Send the linking code privately from WhatsApp first, or request a new code.',
  duplicateMessage:'This WhatsApp or TMC account is already connected. Disconnect it first.'
 });
}
module.exports={schema,registerBaileysAccount,createBaileysCommandHandler};
