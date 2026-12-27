'use strict';
const {createHmac}=require('node:crypto');
const {problem}=require('./member-hub-common');
const {PORTAL_ORIGIN:origin,OWNER_EMAIL,personalCommands,sharedCommand,platformCommands,enabledCommands,createPhoneBotLinks,dateTextForZone,createRateLimiter}=require('./bot-commands');
const {isGroupId:groupId,parseUserJid:userJid}=require('./baileys-session');

const links=createPhoneBotLinks({linksTable:'baileys_links',challengesTable:'baileys_link_challenges',scopeColumn:'account_key'});
const schema=links.schema+`
 CREATE TABLE IF NOT EXISTS baileys_inbound (
  digest TEXT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
`;
const supportedNames=platformCommands('whatsapp');
const privateGroupCommands=new Set(['profile','tasks']);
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
 if(typeof body!=='string'||body.length>300)return null;
 const match=/^!([a-z]+)(?:\s+([a-f0-9]{16}))?$/i.exec(body.trim());
 if(!match)return null;
 const name=match[1].toLowerCase(),arg=match[2]?.toLowerCase();
 if(arg&&(name!=='link'||group))return null;
 return {key,chat,group,name,arg,stamp};
}
async function command(db,accountKey,senderKey,hint,msg,signingKey,person,availableNames){
 const {name,arg,group}=msg;
 if(group&&['link','unlink','stop'].includes(name))return 'For account linking or disconnection, open TMC Settings and message this bot privately.';
 if(['link','unlink','stop'].includes(name)&&!senderKey)return 'Unable to verify your WhatsApp identity. Open the portal and try again privately.';
 if(name==='unlink'||name==='stop')return await links.unlinkSender(db,accountKey,senderKey)?'Your WhatsApp account is disconnected.':'Your WhatsApp account isn’t currently connected.';
 if(name==='link'&&arg){
  return await links.linkChallenge(db,accountKey,hash(signingKey,'challenge',arg),senderKey,hint)?'Code received! Return to Settings in the TMC portal to confirm your connection.':'That linking code is invalid or has expired. Please request a new code in Settings.';
 }
 if(!supportedNames.includes(name))return 'I don’t recognize that command. Send !help to see what’s available.';
 if(!availableNames.includes(name))return 'That command is currently disabled. Send !help for available commands.';
 if(group&&privateGroupCommands.has(name))return 'For privacy, send !'+name+' to the bot in a private chat.';
 if(personalCommands.has(name)&&!senderKey)return 'Unable to verify your WhatsApp identity. Please connect your account privately.';
 if(group&&personalCommands.has(name)&&!person)return 'Connect your linked-device WhatsApp account in TMC Settings, then try this command again here: '+origin+'/settings?whatsapp=connect';
 const result=await sharedCommand(db,{name,person,linkUrl:origin+'/settings?whatsapp=connect',commandPrefix:'!',dateText:group?undefined:dateTextForZone(person?.time_zone),availableNames,keepBrackets:true,publicOnly:group});
 if(!result)return null;
 const lines=[result.message,...result.links.map(link=>link.label+': '+link.url)];
 if(name==='help')lines.push(`Need help? Email ${OWNER_EMAIL}. To disconnect, privately send !unlink or !stop.`);
 return lines.join('\n\n').slice(0,4000);
}
function createBaileysCommandHandler({getPool,signingKey,manager,sendTimeout=sendTimeoutMs}){
 const allowRate=createRateLimiter({perSender:4,globalLimit:30,windowMs:60_000});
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
    if(!allowRate(hash(signingKey,'rate',account,identity.rateId),now)){
     await db.query('DELETE FROM baileys_inbound WHERE digest=$1',[digest]);
     continue;
    }
    const person=!privateGroupCommands.has(msg.name)&&(personalCommands.has(msg.name)||msg.name==='link')?await links.linkedPerson(db,accountKey,senderKey):null;
    const names=await enabledCommands(db,'whatsapp');
    const text=await command(db,accountKey,senderKey,identity.hint,msg,signingKey,person,names);
    if(!text||!manager.isCurrent(sock)||Date.now()-msg.stamp>freshMs)continue;
    if(person&&personalCommands.has(msg.name)){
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
