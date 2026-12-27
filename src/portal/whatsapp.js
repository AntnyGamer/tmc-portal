'use strict';
const {activeAccountSql}=require('./permissions');
const express=require('express');
const {createHash,createHmac,timingSafeEqual}=require('node:crypto');
const {withTransaction}=require('../data/transaction');
const {problem}=require('./member-hub-common');
const {safeEqualText}=require('../process-utils');
const {PORTAL_ORIGIN:origin,OWNER_EMAIL,personalCommands,integrationEnabled,requireIntegrationEnabled,sharedCommand,platformCommands,enabledCommands,registerCommandSettings,createPhoneBotLinks,dateTextForZone,createRateLimiter}=require('./bot-commands');

const links=createPhoneBotLinks({linksTable:'whatsapp_links',challengesTable:'whatsapp_link_challenges',scopeColumn:'phone_number_id'});
const schema=links.schema+`
 CREATE TABLE IF NOT EXISTS whatsapp_inbound (
  phone_number_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reserved_at TIMESTAMPTZ,
  PRIMARY KEY(phone_number_id,message_id)
 );
 CREATE TABLE IF NOT EXISTS whatsapp_diagnostics (
  phone_number_id TEXT PRIMARY KEY,
  received BIGINT NOT NULL DEFAULT 0,
  succeeded BIGINT NOT NULL DEFAULT 0,
  failed BIGINT NOT NULL DEFAULT 0,
  last_received_at TIMESTAMPTZ,
  last_success_at TIMESTAMPTZ,
  last_reply_status TEXT CHECK(last_reply_status IN ('reply_accepted','reply_failed')),
  recent_errors JSONB NOT NULL DEFAULT '[]'
 );
 CREATE TABLE IF NOT EXISTS whatsapp_reply_budget (
  phone_number_id TEXT NOT NULL,
  month DATE NOT NULL,
  attempted INTEGER NOT NULL CHECK(attempted BETWEEN 0 AND 1000),
  PRIMARY KEY(phone_number_id,month)
 );
`;
const replyLimit=1000,windowMs=86400000;
const supportedNames=platformCommands('whatsapp');
const digest=value=>createHash('sha256').update(value).digest('hex');
const validId=value=>typeof value==='string'&&/^[1-9]\d{5,24}$/.test(value);
const validPhone=value=>typeof value==='string'&&/^[1-9]\d{7,14}$/.test(value);
const validBSUID=value=>typeof value==='string'&&/^[A-Za-z0-9._:-]{1,160}$/.test(value);
const validMessageId=value=>typeof value==='string'&&/^wamid\.[A-Za-z0-9_+/=.-]{1,500}$/.test(value);
const parseList=(value,validate)=>{
 const items=(value||'').split(',').map(item=>item.trim()).filter(Boolean);
 return items.every(validate)?new Set(items):null;
};
function configuration(env=process.env){
 if(env.WHATSAPP_ENABLED!=='true')return null;
 const {WHATSAPP_WABA_ID:waba,WHATSAPP_PHONE_NUMBER_ID:phoneId,WHATSAPP_GRAPH_VERSION:version,WHATSAPP_ACCESS_TOKEN:token,WHATSAPP_APP_SECRET:secret,WHATSAPP_VERIFY_TOKEN:verifyToken,WHATSAPP_TEST_NUMBER:phoneNumber,WHATSAPP_BILLING_TIME_ZONE:timeZone}=env;
 const phones=parseList(env.WHATSAPP_TEST_RECIPIENTS,validPhone),senders=parseList(env.WHATSAPP_TEST_SENDER_IDS,validBSUID);
 if(!validId(waba)||!validId(phoneId)||!/^v\d{1,3}\.0$/.test(version||'')||!token||!secret||secret.length<16||!verifyToken||verifyToken.length<32||!phoneNumber?.startsWith('+')||!validPhone(phoneNumber.slice(1))||!timeZone||!phones||!senders||!(phones.size||senders.size))return null;
 let monthFormatter;
 try{monthFormatter=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit'});}catch{return null;}
 return {waba,phoneId,version,token,secret,verifyToken,phoneNumber,phones,senders,monthFormatter};
}
function monthOf(config,now){
 const parts=config.monthFormatter.formatToParts(now);
 return parts.find(part=>part.type==='year').value+'-'+parts.find(part=>part.type==='month').value+'-01';
}
function signed(body,signature,secret){
 if(!Buffer.isBuffer(body)||typeof signature!=='string'||!/^sha256=[a-f0-9]{64}$/i.test(signature))return false;
 return timingSafeEqual(Buffer.from(signature.slice(7),'hex'),createHmac('sha256',secret).update(body).digest());
}
function serviceWindow(timestamp,now){
 return Number.isSafeInteger(timestamp)&&timestamp>0&&timestamp<=now+60_000&&now-timestamp<windowMs;
}
function inboundMessages(payload,config,now){
 const found=new Map();
 if(payload?.object!=='whatsapp_business_account'||!Array.isArray(payload.entry))return [];
 for(const entry of payload.entry){
  if(entry?.id!==config.waba||!Array.isArray(entry.changes))continue;
  for(const change of entry.changes){
   const value=change?.value;
   if(change?.field!=='messages'||value?.messaging_product!=='whatsapp'||value?.metadata?.phone_number_id!==config.phoneId||!Array.isArray(value.messages))continue;
   for(const message of value.messages){
    if(!validMessageId(message?.id)||typeof message.timestamp!=='string'||!/^\d{1,12}$/.test(message.timestamp))continue;
    const stamp=Number(message.timestamp)*1000;
    if(!serviceWindow(stamp,now))continue;
    const body=message.type==='text'&&typeof message.text?.body==='string'&&message.text.body.length<=300?message.text.body.trim():'';
    const match=/^!([a-z]+)(?:\s+([A-Za-z0-9]+))?$/i.exec(body);
    const name=match?.[1].toLowerCase()||null,arg=match?.[2]?.toLowerCase();
    const isCommand=!!name&&!(name!=='link'&&arg)&&(!arg||/^[a-f0-9]{16}$/.test(arg));
    const phone=validPhone(message.from)?message.from:null,bsuid=validBSUID(message.from_user_id)?message.from_user_id:null;
    if(message.from_user_id!==undefined&&!bsuid)continue;
    // A dedicated test-recipient allowlist also prevents billing if this is accidentally configured with a live number.
    if(!(phone&&config.phones.has(phone))&&!(bsuid&&config.senders.has(bsuid)))continue;
    const identity=bsuid?'bsuid:'+bsuid:phone?'phone:'+phone:null;
    if(!identity)continue;
    const address=phone&&config.phones.has(phone)?{to:phone}:{recipient:bsuid};
    if(!found.has(message.id))found.set(message.id,{id:message.id,stamp,name:isCommand?name:null,arg:isCommand?arg:undefined,senderKey:createHmac('sha256',config.secret).update(identity).digest('hex'),senderHint:phone?'Phone ending '+phone.slice(-4):null,address});
   }
  }
 }
 return [...found.values()];
}
let lastPruned=0;
async function claimMessages(db,config,messages,now){
 if(!messages.length)return [];
 // Stale webhook timestamps are refused, so old deduplication records cannot be replayed after pruning.
 if(now-lastPruned>=3600000){await db.query("DELETE FROM whatsapp_inbound WHERE received_at<NOW()-INTERVAL '2 days'");lastPruned=now;}
 const {rows}=await db.query('WITH claimed AS (INSERT INTO whatsapp_inbound(phone_number_id,message_id) SELECT $1,unnest($2::text[]) ON CONFLICT DO NOTHING RETURNING message_id), observed AS (INSERT INTO whatsapp_diagnostics(phone_number_id,received,last_received_at) SELECT $1,count(*),NOW() FROM claimed HAVING count(*)>0 ON CONFLICT(phone_number_id) DO UPDATE SET received=whatsapp_diagnostics.received+EXCLUDED.received,last_received_at=GREATEST(whatsapp_diagnostics.last_received_at,EXCLUDED.last_received_at)) SELECT message_id FROM claimed',[config.phoneId,messages.map(message=>message.id)]);
 const claimed=new Set(rows.map(row=>row.message_id));
 return messages.filter(message=>claimed.has(message.id));
}
async function command(db,config,message,now,fetcher,person,availableNames){
 const name=message.name;
 if(name==='unlink'||name==='stop')return await links.unlinkSender(db,config.phoneId,message.senderKey)?'Your WhatsApp account is disconnected.':'Your WhatsApp account isn\'t currently connected.';
 if(name==='link'&&message.arg)return await links.linkChallenge(db,config.phoneId,digest(message.arg),message.senderKey,message.senderHint)?'Code received! Return to Settings in the TMC portal to confirm your connection.':'That linking code is invalid or has expired. Open Settings in the TMC portal to request a new code.';
 if(!supportedNames.includes(name))return 'I don\'t recognize that command. Send !help to see what\'s available.';
 if(!availableNames.includes(name))return 'That command is currently disabled. Send !help for available commands.';
 const result=await sharedCommand(db,{name,person,now,linkUrl:origin+'/settings?whatsapp=connect',commandPrefix:'!',dateText:dateTextForZone(person?.time_zone),availableNames,fetcher,keepBrackets:true});
 if(!result)return null;
 const lines=[result.message,...result.links.map(link=>link.label+': '+link.url)];
 if(name==='help')lines.push(`Need help? Email ${OWNER_EMAIL}. To disconnect, send !unlink or !stop.`);
 return lines.join('\n\n').slice(0,4000);
}
async function reserveReply(db,config,message,now,person){
 if(!serviceWindow(message.stamp,+now))return false;
 return withTransaction(db,async tx=>{
  if(!await integrationEnabled(tx,'whatsapp'))return false;
  if(person&&personalCommands.has(message.name)){
   const {rows}=await tx.query(`SELECT 1 FROM whatsapp_links l JOIN people p ON p.id=l.person_id WHERE l.phone_number_id=$1 AND l.sender_key=$2 AND p.id=$3 AND p.credential_version=$4 AND l.credential_version=p.credential_version AND ${activeAccountSql('p')} FOR SHARE OF p,l`,[config.phoneId,message.senderKey,person.id,person.credential_version]);
   if(!rows.length)return false;
  }
  const {rows:reserved}=await tx.query('UPDATE whatsapp_inbound SET reserved_at=NOW() WHERE phone_number_id=$1 AND message_id=$2 AND reserved_at IS NULL RETURNING message_id',[config.phoneId,message.id]);
  if(!reserved.length)return false;
  const {rows:budget}=await tx.query('INSERT INTO whatsapp_reply_budget(phone_number_id,month,attempted) VALUES($1,$2,1) ON CONFLICT(phone_number_id,month) DO UPDATE SET attempted=whatsapp_reply_budget.attempted+1 WHERE whatsapp_reply_budget.attempted<$3 RETURNING attempted',[config.phoneId,monthOf(config,now),replyLimit]);
  return !!budget.length;
 });
}
async function releaseReservedReply(db,config,message,reservedAt){
 try{
  await withTransaction(db,async tx=>{
   const released=await tx.query('UPDATE whatsapp_inbound SET reserved_at=NULL WHERE phone_number_id=$1 AND message_id=$2 AND reserved_at IS NOT NULL',[config.phoneId,message.id]);
   if(released.rowCount)await tx.query('UPDATE whatsapp_reply_budget SET attempted=GREATEST(0,attempted-1) WHERE phone_number_id=$1 AND month=$2',[config.phoneId,monthOf(config,reservedAt)]);
  });
 }catch(error){console.error('WhatsApp budget release failed:',error.code||error.name);}
}
const numericErrorCode=value=>Number.isSafeInteger(value)&&value>=0&&value<=2147483647?value:null;
async function recordReplyOutcome(db,phoneId,error=null){
 // Only provider HTTP status/codes and fixed categories are retained, never payloads or recipient details.
 try{
  const details=error?JSON.stringify(error):null;
  await db.query("INSERT INTO whatsapp_diagnostics(phone_number_id,succeeded,failed,last_success_at,last_reply_status,recent_errors) VALUES($1,CASE WHEN $2::jsonb IS NULL THEN 1 ELSE 0 END,CASE WHEN $2::jsonb IS NULL THEN 0 ELSE 1 END,CASE WHEN $2::jsonb IS NULL THEN NOW() END,CASE WHEN $2::jsonb IS NULL THEN 'reply_accepted' ELSE 'reply_failed' END,CASE WHEN $2::jsonb IS NULL THEN '[]'::jsonb ELSE jsonb_build_array($2::jsonb||jsonb_build_object('at',NOW())) END) ON CONFLICT(phone_number_id) DO UPDATE SET succeeded=whatsapp_diagnostics.succeeded+EXCLUDED.succeeded,failed=whatsapp_diagnostics.failed+EXCLUDED.failed,last_success_at=GREATEST(whatsapp_diagnostics.last_success_at,EXCLUDED.last_success_at),last_reply_status=EXCLUDED.last_reply_status,recent_errors=CASE WHEN EXCLUDED.failed=0 THEN whatsapp_diagnostics.recent_errors ELSE jsonb_path_query_array(EXCLUDED.recent_errors||whatsapp_diagnostics.recent_errors,'$[0 to 9]') END",[phoneId,details]);
 }catch(error){console.error('WhatsApp diagnostics storage failed:',error.code||error.name);}
}
async function processMessage(db,config,message,fetcher,clock,allowRate){
 if(!serviceWindow(message.stamp,clock())||!await integrationEnabled(db,'whatsapp'))return;
 if(allowRate&&!allowRate(message.senderKey,clock()))return;
 const availableNames=await enabledCommands(db,'whatsapp');
 const person=availableNames.includes(message.name)&&(personalCommands.has(message.name)||message.name==='link')?await links.linkedPerson(db,config.phoneId,message.senderKey):null;
 const messageText=await command(db,config,message,new Date(clock()),fetcher,person,availableNames);
 const reservedAt=new Date(clock());
 if(!messageText||!await reserveReply(db,config,message,reservedAt,person))return;
 // Count the attempt before the external call and never resend, even on ambiguous failure.
 const sendingAt=new Date(clock());
 if(!await integrationEnabled(db,'whatsapp')||!serviceWindow(message.stamp,+sendingAt)||monthOf(config,sendingAt)!==monthOf(config,reservedAt)){
  await releaseReservedReply(db,config,message,reservedAt);
  return;
 }
 let response;
 try{
  response=await fetcher('https://graph.facebook.com/'+config.version+'/'+config.phoneId+'/messages',{
   method:'POST',headers:{Authorization:'Bearer '+config.token,'Content-Type':'application/json'},
   body:JSON.stringify({messaging_product:'whatsapp',recipient_type:'individual',...message.address,type:'text',text:{preview_url:false,body:messageText}}),
   signal:AbortSignal.timeout(10000),redirect:'error'
  });
 }catch(error){
  const kind=error?.name==='TimeoutError'||error?.name==='AbortError'?'timeout':'network';
  await recordReplyOutcome(db,config.phoneId,{kind});
  console.error('WhatsApp reply failed:',kind);
  return;
 }
 if(response.ok){await recordReplyOutcome(db,config.phoneId);return;}
 const body=await response.json().catch(()=>null),status=numericErrorCode(response.status),code=numericErrorCode(body?.error?.code),subcode=numericErrorCode(body?.error?.error_subcode);
 await recordReplyOutcome(db,config.phoneId,{kind:'http',status,code,subcode});
 console.error('WhatsApp reply failed:',status,code??'',subcode??'');
}
function registerWhatsApp(app,{getPool,session,requireMember,requireAdmin,initDb,config=configuration(),fetcher=fetch,clock=Date.now}){
 registerCommandSettings(app,{platform:'whatsapp',getPool,session,requireMember,requireAdmin});
 links.registerAccountRoutes(app,{
  path:'/api/account/whatsapp',getPool,session,requireMember,
  getContext:async()=>config?{scope:config.phoneId,phoneNumber:config.phoneNumber}:null,
  hashChallenge:digest,
  beforeWrite:db=>requireIntegrationEnabled(db,'whatsapp'),
  statusExtras:async db=>({enabled:await integrationEnabled(db,'whatsapp')}),
  unavailableError:()=>problem('WhatsApp is not configured.',503),
  alreadyLinkedMessage:'Your WhatsApp account is already connected. Disconnect it before connecting another.',
  confirmMissingMessage:'Please send the linking code from WhatsApp before confirming, or request a new code.',
  duplicateMessage:'This WhatsApp or TMC account is already connected to another account. Disconnect it first.'
 });
 app.get('/api/admin/whatsapp',session,requireMember,requireAdmin,async(req,res)=>{
  if(!config)return res.json({available:false,connection:'not_configured'});
  const month=monthOf(config,new Date(clock()));
  const {rows:[row]}=await getPool().query(`SELECT COALESCE((SELECT attempted FROM whatsapp_reply_budget WHERE phone_number_id=$1 AND month=$2),0) AS attempted,(SELECT count(*)::int FROM whatsapp_links l JOIN people p ON p.id=l.person_id WHERE l.phone_number_id=$1 AND ${activeAccountSql('p')} AND p.credential_version=l.credential_version) AS linked,d.received,d.succeeded,d.failed,d.last_received_at,d.last_success_at,d.last_reply_status,d.recent_errors FROM (SELECT 1) seed LEFT JOIN whatsapp_diagnostics d ON d.phone_number_id=$1`,[config.phoneId,month]);
  const recentErrors=row.recent_errors||[];
  // Configuration does not prove that Meta is reachable; report only observed activity.
  const enabled=await integrationEnabled(getPool(),'whatsapp');
  const connection=!enabled?'paused':row.last_reply_status||(row.last_received_at?'received':'configured');
  res.json({available:true,enabled,connection,phoneNumber:config.phoneNumber,month:month.slice(0,7),attempted:row.attempted,limit:replyLimit,linked:row.linked,received:Number(row.received||0),succeeded:Number(row.succeeded||0),failed:Number(row.failed||0),lastReceivedAt:row.last_received_at||null,lastSuccessfulReplyAt:row.last_success_at||null,recentErrors});
 });
 if(!config)return {drain:async()=>{}};
 const allowRate=createRateLimiter({perSender:4,globalLimit:30,windowMs:60_000}),pending=new Set();
 app.get('/whatsapp/webhook',(req,res)=>{
  const mode=req.query['hub.mode'],token=req.query['hub.verify_token'],challenge=req.query['hub.challenge'];
  if(mode!=='subscribe'||!safeEqualText(token,config.verifyToken)||typeof challenge!=='string'||!/^[A-Za-z0-9_-]{1,256}$/.test(challenge))return res.sendStatus(403);
  res.type('text/plain').send(challenge);
 });
 app.post('/whatsapp/webhook',express.raw({type:'application/json',limit:'3mb',inflate:false}),async(req,res)=>{
  if(!signed(req.body,req.get('x-hub-signature-256'),config.secret))return res.sendStatus(401);
  let payload;try{payload=JSON.parse(req.body);}catch{return res.sendStatus(400);}
  const messages=inboundMessages(payload,config,clock());
  if(!messages.length)return res.sendStatus(200);
  let db,claimed;
  try{await initDb();db=getPool();claimed=await claimMessages(db,config,messages,clock());}
  catch(error){console.error('WhatsApp webhook storage failed:',error.code||error.name);return res.sendStatus(503);}
  res.sendStatus(200);
  const work=(async()=>{
   for(const message of claimed){
    if(!message.name)continue;
    try{await processMessage(db,config,message,fetcher,clock,allowRate);}
    catch(error){console.error('WhatsApp command failed:',error.code||error.name);}
   }
  })();
  pending.add(work);
  work.finally(()=>pending.delete(work));
 });
 return {drain:()=>Promise.allSettled([...pending])};
}
module.exports={schema,registerWhatsApp,configuration,inboundMessages,signed,processMessage};
