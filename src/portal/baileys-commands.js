'use strict';
const express=require('express');
const {createHmac,randomBytes}=require('node:crypto');
const {withTransaction}=require('../data/transaction');
const {problem}=require('./member-hub-common');
const {sharedCommand,platformCommands,enabledCommands}=require('./bot-commands');

const schema=`
 CREATE TABLE IF NOT EXISTS baileys_links (
  person_id BIGINT PRIMARY KEY REFERENCES people(id) ON DELETE CASCADE,
  account_key TEXT NOT NULL,
  sender_key TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(account_key,sender_key)
 );
 CREATE TABLE IF NOT EXISTS baileys_link_challenges (
  digest TEXT PRIMARY KEY,
  person_id BIGINT NOT NULL UNIQUE REFERENCES people(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  credential_version INTEGER NOT NULL,
  account_key TEXT NOT NULL,
  sender_key TEXT,
  sender_hint TEXT,
  expires_at TIMESTAMPTZ NOT NULL
 );
 CREATE TABLE IF NOT EXISTS baileys_inbound (
  digest TEXT PRIMARY KEY,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
 );
`;
const origin='https://portal.themoralcoalition.org';
const personalCommands=new Set(['profile','events','tasks','volunteer']);
const supportedNames=platformCommands('whatsapp');
const freshMs=120000;
const groupId=value=>typeof value==='string'&&/^[1-9]\d{4,24}(?:-\d{1,20})?@g\.us$/.test(value);
function userJid(value){
 if(typeof value!=='string')return null;
 const match=/^([1-9]\d{5,24})(?::\d{1,5})?@(lid|s\.whatsapp\.net)$/.exec(value);
 return match?{id:match[1]+'@'+match[2],lid:match[2]==='lid',number:match[2]==='s.whatsapp.net'?match[1]:null}:null;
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
 const body=message.message?.conversation??message.message?.extendedTextMessage?.text;
 if(typeof body!=='string'||body.length>300)return null;
 const match=/^!([a-z]+)(?:\s+([a-f0-9]{16}))?$/i.exec(body.trim());
 if(!match)return null;
 const name=match[1].toLowerCase(),arg=match[2]?.toLowerCase();
 if(arg&&(name!=='link'||group))return null;
 return {key,chat,group,name,arg,stamp};
}
async function activeSession(db,user){
 const {rows:[person]}=await db.query('SELECT p.id FROM people p JOIN portal_sessions s ON s.person_id=p.id WHERE p.id=$1 AND p.credential_version=$2 AND p.is_active AND p.password_hash IS NOT NULL AND s.id=$3 AND s.expires_at>NOW() FOR UPDATE OF p,s',[user.personId,user.version,user.sid]);
 if(!person)throw problem('Please sign in again.',401);
}
async function linkedPerson(db,accountKey,senderKey){
 if(!senderKey)return null;
 return (await db.query('SELECT p.id,p.name,p.roles,p.portal_type,p.other_label,p.credential_version FROM baileys_links l JOIN people p ON p.id=l.person_id WHERE l.account_key=$1 AND l.sender_key=$2 AND p.is_active AND p.password_hash IS NOT NULL AND p.credential_version=l.credential_version',[accountKey,senderKey])).rows[0]||null;
}
async function unlinkSender(db,accountKey,senderKey){
 return withTransaction(db,async tx=>{
  const {rows:[link]}=await tx.query('SELECT person_id FROM baileys_links WHERE account_key=$1 AND sender_key=$2',[accountKey,senderKey]);
  if(!link)return !!(await tx.query('DELETE FROM baileys_link_challenges WHERE account_key=$1 AND sender_key=$2',[accountKey,senderKey])).rowCount;
  await tx.query('SELECT id FROM people WHERE id=$1 FOR UPDATE',[link.person_id]);
  await tx.query('DELETE FROM baileys_link_challenges WHERE person_id=$1',[link.person_id]);
  return !!(await tx.query('DELETE FROM baileys_links WHERE person_id=$1 AND account_key=$2 AND sender_key=$3',[link.person_id,accountKey,senderKey])).rowCount;
 });
}
async function command(db,accountKey,senderKey,hint,msg,signingKey,person,availableNames){
 const {name,arg,group}=msg;
 if(group&&['link','unlink','stop'].includes(name))return 'For account linking or disconnection, open TMC Settings and message this bot privately.';
 if(['link','unlink','stop'].includes(name)&&!senderKey)return 'Unable to verify your WhatsApp identity. Open the portal and try again privately.';
 if(name==='unlink'||name==='stop')return await unlinkSender(db,accountKey,senderKey)?'Your WhatsApp account is disconnected.':'Your WhatsApp account isn’t currently connected.';
 if(name==='link'&&arg){
  const {rows}=await db.query('UPDATE baileys_link_challenges c SET sender_key=$1,sender_hint=$4 FROM people p,portal_sessions s WHERE c.digest=$2 AND c.account_key=$3 AND c.sender_key IS NULL AND c.expires_at>NOW() AND p.id=c.person_id AND p.is_active AND p.password_hash IS NOT NULL AND p.credential_version=c.credential_version AND s.id=c.session_id AND s.person_id=p.id AND s.expires_at>NOW() RETURNING c.person_id',[senderKey,hash(signingKey,'challenge',arg),accountKey,hint]);
  return rows.length?'Code received! Return to Settings in the TMC portal to confirm your connection.':'That linking code is invalid or has expired. Please request a new code in Settings.';
 }
 if(!supportedNames.includes(name))return 'I don’t recognize that command. Send !help to see what’s available.';
 if(!availableNames.includes(name))return 'That command is currently disabled. Send !help for available commands.';
 if(personalCommands.has(name)&&!senderKey)return 'Unable to verify your WhatsApp identity. Please connect your account privately.';
 if(group&&personalCommands.has(name)&&!person)return 'Connect your linked-device WhatsApp account in TMC Settings, then try this command again here: '+origin+'/settings?whatsapp=connect';
 const result=await sharedCommand(db,{name,person,linkUrl:origin+'/settings?whatsapp=connect',commandPrefix:'!',availableNames});
 if(!result)return null;
 const lines=[result.message,...result.links.map(link=>link.label+': '+link.url)];
 if(name==='help')lines.push('Need help? Email themoralcoalition@gmail.com. To disconnect, privately send !unlink or !stop.');
 return lines.join('\n\n').slice(0,4000);
}
function createBaileysCommandHandler({getPool,signingKey,manager}){
 const rates=new Map();let globalStart=0,globalCount=0,lastPruned=0;
 function allowRate(sender,now){
  if(now-globalStart>=60000){globalStart=now;globalCount=0;for(const [id,r] of rates)if(now-r.start>=60000)rates.delete(id);}
  if(globalCount>=30)return false;
  let state=rates.get(sender);
  if(!state||now-state.start>=60000){state={start:now,count:0};rates.set(sender,state);}
  if(state.count>=4)return false;
  globalCount++;state.count++;return true;
 }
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
    if(!identity||!manager.isCurrent(sock)||!allowRate(hash(signingKey,'rate',account,identity.rateId),now))continue;
    const db=getPool(),senderKey=identity.id?hash(signingKey,'sender',account,identity.id):null;
    if(now-lastPruned>=60000){await db.query("DELETE FROM baileys_inbound WHERE received_at<NOW()-INTERVAL '10 minutes'");lastPruned=now;}
    const {rows:claimed}=await db.query('INSERT INTO baileys_inbound(digest) VALUES($1) ON CONFLICT DO NOTHING RETURNING digest',[hash(signingKey,'message',account,msg.key.id)]);
    if(!claimed.length||!manager.isCurrent(sock)||msg.group&&!await manager.isApprovedGroup(msg.chat))continue;
    const person=personalCommands.has(msg.name)||msg.name==='link'?await linkedPerson(db,accountKey,senderKey):null;
    const names=await enabledCommands(db,'whatsapp');
    const text=await command(db,accountKey,senderKey,identity.hint,msg,signingKey,person,names);
    if(!text||!manager.isCurrent(sock)||Date.now()-msg.stamp>freshMs||msg.group&&!await manager.isApprovedGroup(msg.chat))continue;
    if(person&&personalCommands.has(msg.name)){
     const current=await linkedPerson(db,accountKey,senderKey);
     if(!current||String(current.id)!==String(person.id)||current.credential_version!==person.credential_version)continue;
    }
    if(!manager.isCurrent(sock)||Date.now()-msg.stamp>freshMs||msg.group&&!await manager.isApprovedGroup(msg.chat))continue;
    // Do not quote or echo incoming text or credentials. Never retry ambiguous sends.
    if(manager.isCurrent(sock))await sock.sendMessage(msg.chat,{text});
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
  return {sock,account,accountKey:hash(signingKey,'account',account),phoneNumber:phone&&/^[1-9]\d{7,14}$/.test(phone)?'+'+phone:null};
 }
 async function lockConnection(db,ctx){
  const {rows}=await db.query('SELECT 1 FROM baileys_settings WHERE singleton AND enabled AND account=$1 FOR SHARE',[ctx.account]);
  if(!rows.length||!manager.isCurrent(ctx.sock)||manager.accountId(ctx.sock)!==ctx.account)throw problem('The WhatsApp connection changed. Try again.',409);
 }
 app.get('/api/account/baileys',session,requireMember,async(req,res)=>{
  const ctx=await context();
  if(!ctx){
   const {rows}=await getPool().query('SELECT 1 FROM baileys_links WHERE person_id=$1',[req.user.personId]);
   return res.json({available:!!rows.length,connected:false,linked:!!rows.length,linking:null,expiresAt:null,senderHint:null});
  }
  const {rows:[row]}=await getPool().query('SELECT EXISTS(SELECT 1 FROM baileys_links WHERE person_id=$1 AND account_key=$2 AND credential_version=$3) AS linked,c.sender_key IS NOT NULL AS confirmed,c.expires_at,c.sender_hint FROM (SELECT 1) seed LEFT JOIN baileys_link_challenges c ON c.person_id=$1 AND c.session_id=$4 AND c.account_key=$2 AND c.credential_version=$3 AND c.expires_at>NOW()',[req.user.personId,ctx.accountKey,req.user.version,req.user.sid]);
  res.json({available:true,connected:true,linked:row.linked,linking:row.linked||!row.expires_at?null:row.confirmed?'confirm':'waiting',expiresAt:row.linked?null:row.expires_at,senderHint:row.linked?null:row.sender_hint});
 });
 app.post('/api/account/baileys/start',express.json({limit:'2kb'}),session,requireMember,async(req,res)=>{
  const ctx=await context();
  if(!ctx)throw problem('The WhatsApp bot is not connected.',503);
  const challenge=randomBytes(8).toString('hex');
  const expiresAt=await withTransaction(getPool(),async db=>{
   await lockConnection(db,ctx);
   await activeSession(db,req.user);
   await db.query('DELETE FROM baileys_links WHERE person_id=$1 AND (account_key<>$2 OR credential_version<>$3)',[req.user.personId,ctx.accountKey,req.user.version]);
   if((await db.query('SELECT 1 FROM baileys_links WHERE person_id=$1',[req.user.personId])).rows.length)throw problem('Your WhatsApp account is already connected. Disconnect it first.',409);
   await db.query('DELETE FROM baileys_link_challenges WHERE person_id=$1 OR expires_at<=NOW()',[req.user.personId]);
   const {rows:[row]}=await db.query("INSERT INTO baileys_link_challenges(digest,person_id,session_id,credential_version,account_key,expires_at) VALUES($1,$2,$3,$4,$5,NOW()+INTERVAL '10 minutes') RETURNING expires_at",[hash(signingKey,'challenge',challenge),req.user.personId,req.user.sid,req.user.version,ctx.accountKey]);
   return row.expires_at;
  });
  res.json({available:true,connected:true,challenge,expiresAt,phoneNumber:ctx.phoneNumber});
 });
 app.post('/api/account/baileys/confirm',express.json({limit:'2kb'}),session,requireMember,async(req,res)=>{
  const ctx=await context();
  if(!ctx)throw problem('The WhatsApp bot is not connected.',503);
  try{
   await withTransaction(getPool(),async db=>{
    await lockConnection(db,ctx);
    await activeSession(db,req.user);
    const {rows:[challenge]}=await db.query('DELETE FROM baileys_link_challenges WHERE person_id=$1 AND session_id=$2 AND credential_version=$3 AND account_key=$4 AND sender_key IS NOT NULL AND expires_at>NOW() RETURNING sender_key',[req.user.personId,req.user.sid,req.user.version,ctx.accountKey]);
    if(!challenge)throw problem('Send the linking code privately from WhatsApp first, or request a new code.',400);
    await db.query('DELETE FROM baileys_links l USING people p WHERE l.person_id=p.id AND l.account_key=$1 AND l.sender_key=$2 AND (NOT p.is_active OR p.password_hash IS NULL OR p.credential_version<>l.credential_version)',[ctx.accountKey,challenge.sender_key]);
    await db.query('INSERT INTO baileys_links(person_id,account_key,sender_key,credential_version) VALUES($1,$2,$3,$4)',[req.user.personId,ctx.accountKey,challenge.sender_key,req.user.version]);
   });
  }catch(error){if(error.code==='23505')throw problem('This WhatsApp or TMC account is already connected. Disconnect it first.',409);throw error;}
  res.json({available:true,connected:true,linked:true,linking:null});
 });
 app.delete('/api/account/baileys',session,requireMember,async(req,res)=>{
  await withTransaction(getPool(),async db=>{
   await activeSession(db,req.user);
   await db.query('DELETE FROM baileys_link_challenges WHERE person_id=$1',[req.user.personId]);
   await db.query('DELETE FROM baileys_links WHERE person_id=$1',[req.user.personId]);
  });
  const connected=!!await context();res.json({available:connected,connected,linked:false,linking:null});
 });
}
module.exports={schema,registerBaileysAccount,createBaileysCommandHandler};
