'use strict';
const {activeAccountSql}=require('../portal/permissions');
const builtins=require('../portal/builtin-automations');
const crypto=require('node:crypto');
const {discardResponseBody,retryAfterSeconds}=require('./provider-response');

const ALLOWED_HOSTS=new Set([
 'fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'
]);
const CONTACT='mailto:themoralcoalition@gmail.com';
const VAPID_HEADER=Buffer.from(JSON.stringify({typ:'JWT',alg:'ES256'})).toString('base64url');
const ELIGIBLE_DEVICE=`${activeAccountSql('p')}
 AND s.push_p256dh IS NOT NULL AND s.push_auth IS NOT NULL
 AND (s.tasks_enabled OR s.announcements_enabled OR s.hub_enabled)`;
const CLAIMABLE_DEVICE=`(s.retry_after IS NULL OR s.retry_after<=NOW())
 AND (s.claimed_at IS NULL OR s.claimed_at<NOW()-INTERVAL '2 minutes')`;
const TASK_NOTICES=`FROM notification_recipients r
 JOIN task_notifications n ON n.id=r.notification_id
 JOIN tasks t ON t.id=n.task_id JOIN people owner ON owner.id=t.person_id
 WHERE r.person_id=s.person_id AND r.notification_id>s.task_cursor
 AND (n.kind NOT IN ('reminder','overdue','escalated','missed','automatic') OR EXISTS(
       SELECT 1 FROM current_task_recipients valid WHERE valid.notification_id=r.notification_id AND valid.person_id=r.person_id))
 AND (p.is_admin OR owner.portal_type=p.portal_type OR n.kind='unassigned')`;
const ANNOUNCEMENT_NOTICES=`FROM portal_announcements WHERE id>s.announcement_cursor AND archived=FALSE
 AND (p.is_admin OR audience='all' OR audience=p.portal_type)`;
const HUB_NOTICES=`FROM hub_notices WHERE person_id=s.person_id AND id>s.hub_cursor AND read_at IS NULL
 AND (kind<>'event' OR reason NOT LIKE 'reminder-%' OR ${builtins.enabled('event')})
 AND (p.is_admin OR kind<>'integration')`;
// Use the same eligibility rules for delivery and stalled-queue diagnostics.
const overdueNotice=(column,overdue)=>overdue?` AND ${column}<NOW()-INTERVAL '10 minutes'`:'';
const pendingNotices=(overdue=false)=>`((s.tasks_enabled AND EXISTS (SELECT 1 ${TASK_NOTICES}${overdueNotice('n.created_at',overdue)}))
 OR (s.announcements_enabled AND EXISTS (SELECT 1 ${ANNOUNCEMENT_NOTICES}${overdueNotice('created_at',overdue)}))
 OR (s.hub_enabled AND EXISTS (SELECT 1 ${HUB_NOTICES}${overdueNotice('created_at',overdue)})))`;
let processing=false;
let cachedVapid=null;

function generateKeys(){
 const pair=crypto.createECDH('prime256v1');
 pair.generateKeys();
 // Node can omit leading zero bytes from the P-256 private scalar.
 const scalar=pair.getPrivateKey();
 const privateKey=Buffer.alloc(32);
 scalar.copy(privateKey,privateKey.length-scalar.length);
 return {publicKey:pair.getPublicKey().toString('base64url'),
  privateKey:privateKey.toString('base64url')};
}
function vapidKey(){
 const publicKey=process.env.VAPID_PUBLIC_KEY;
 const privateKey=process.env.VAPID_PRIVATE_KEY;
 if(!publicKey||!privateKey){cachedVapid=null;return null;}
 if(cachedVapid?.publicKey===publicKey&&cachedVapid.sourcePrivateKey===privateKey)
  return cachedVapid.key;
 cachedVapid=null;
 try{
  const pub=Buffer.from(publicKey,'base64url'),priv=Buffer.from(privateKey,'base64url');
  if(pub.length!==65||pub[0]!==4||priv.length!==32)return null;
  const pair=crypto.createECDH('prime256v1');
  pair.setPrivateKey(priv);
  if(!crypto.timingSafeEqual(pub,pair.getPublicKey()))return null;
  const jwk={kty:'EC',crv:'P-256',x:pub.subarray(1,33).toString('base64url'),
   y:pub.subarray(33).toString('base64url'),d:priv.toString('base64url')};
  const key={publicKey,privateKey:crypto.createPrivateKey({key:jwk,format:'jwk'})};
  cachedVapid={publicKey,sourcePrivateKey:privateKey,key};
  return key;
 }catch{return null;}
}
const available=()=>Boolean(vapidKey());
function parsePushEndpoint(value){
 if(typeof value!=='string'||value.length>2048)return null;
 try{
  const url=new URL(value);
  const host=url.hostname.toLowerCase();
  const permitted=ALLOWED_HOSTS.has(host)||host.endsWith('.push.apple.com')||
   host.endsWith('.push.services.mozilla.com')||
   host.endsWith('.notify.windows.com')||host.endsWith('.wns.windows.com');
  return url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.hash&&
   url.pathname.length>1&&permitted?url:null;
 }catch{return null;}
}
const validEndpoint=value=>parsePushEndpoint(value)!==null;
function validEncryptionKeys(keys){
 if(typeof keys?.p256dh!=='string'||typeof keys.auth!=='string'||!/^[A-Za-z0-9_-]{87}$/.test(keys.p256dh)||!/^[A-Za-z0-9_-]{22}$/.test(keys.auth))return false;
 try{
  const publicKey=Buffer.from(keys.p256dh,'base64url');
  return publicKey[0]===4&&crypto.ECDH.convertKey(publicKey,'prime256v1').equals(publicKey);
 }catch{return false;}
}
function encryptedPush(link,keys){
 // RFC 8291 single-record aes128gcm. The payload contains an authorized route ID only.
 const receiver=Buffer.from(keys.p256dh,'base64url'),auth=Buffer.from(keys.auth,'base64url');
 const sender=crypto.createECDH('prime256v1'),senderKey=sender.generateKeys(),salt=crypto.randomBytes(16);
 const info=Buffer.concat([Buffer.from('WebPush: info\0'),receiver,senderKey]);
 const material=crypto.hkdfSync('sha256',sender.computeSecret(receiver),auth,info,32);
 const key=crypto.hkdfSync('sha256',material,salt,'Content-Encoding: aes128gcm\0',16);
 const nonce=crypto.hkdfSync('sha256',material,salt,'Content-Encoding: nonce\0',12);
 const cipher=crypto.createCipheriv('aes-128-gcm',key,nonce);
 const header=Buffer.alloc(21);salt.copy(header);header.writeUInt32BE(4096,16);header[20]=senderKey.length;
 return Buffer.concat([header,senderKey,cipher.update(JSON.stringify({url:link})+'\x02'),cipher.final(),cipher.getAuthTag()]);
}
async function sendPush(endpoint,link,keys){
 const url=parsePushEndpoint(endpoint);
 if(!url)throw Object.assign(Error('Invalid push endpoint.'),{status:410});
 const key=vapidKey();
 if(!key)throw Error('Push notifications not configured.');
 const payload=Buffer.from(JSON.stringify({aud:url.origin,exp:Math.floor(Date.now()/1000)+43200,sub:CONTACT})).toString('base64url');
 const token=VAPID_HEADER+'.'+payload;
 const signature=crypto.sign('sha256',Buffer.from(token),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 // Explicitly request prompt delivery for opted-in, user-visible alerts even when the app is idle.
 const headers={Authorization:'vapid t='+token+'.'+signature+', k='+key.publicKey,TTL:'86400',Urgency:'high',
  'Content-Encoding':'aes128gcm','Content-Type':'application/octet-stream'};
 const body=encryptedPush(link,keys);
 const response=await fetch(endpoint,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(10000)});
 discardResponseBody(response);
 if(!response.ok){
  const retryAfter=retryAfterSeconds(response,604800);
  throw Object.assign(Error('Push provider rejected the request.'),{status:response.status,retryAfter});
 }
}
// Coalesce related updates, but deliver each enabled category separately.
// No private content is sent to the provider or shown on a locked device.
async function sendPendingPushes(pool){
 if(processing||!available())return;
 processing=true;
 try{
  const {rows}=await pool.query(`SELECT s.id::text
   FROM web_push_subscriptions s JOIN people p ON p.id=s.person_id
   WHERE ${ELIGIBLE_DEVICE} AND ${CLAIMABLE_DEVICE}
   AND ${pendingNotices()}
   ORDER BY s.last_checked_at NULLS FIRST,s.id LIMIT 100`);
  let index=0;
  async function worker(){
   while(index<rows.length){
    const {id}=rows[index++];
    try{await sendDevice(pool,id);}
    catch(error){console.error('Push device processing failed:',error.code||error.name||'Error');}
   }
  }
  await Promise.all(Array.from({length:Math.min(rows.length,4)},worker));
 }catch(error){console.error('Push queue processing failed:',error.code||error.name||'Error');}
 finally{processing=false;}
}
async function sendDevice(pool,id){
 // Device settings may change while earlier deliveries are in flight.
 const {rows:[claimed]}=await pool.query(`UPDATE web_push_subscriptions s SET claimed_at=clock_timestamp()
  FROM people p WHERE s.id=$1 AND p.id=s.person_id AND ${ELIGIBLE_DEVICE} AND ${CLAIMABLE_DEVICE}
  RETURNING s.claimed_at::text AS claimed_at`,[id]);
 if(!claimed)return;
 const claim=[id,claimed.claimed_at];
 try{
  const {rows:[device]}=await pool.query(`SELECT s.endpoint,s.push_p256dh,s.push_auth,
   CASE WHEN s.tasks_enabled THEN (
    SELECT r.notification_id::text ${TASK_NOTICES}
    ORDER BY r.notification_id DESC LIMIT 1
   ) END AS task_id,
   CASE WHEN s.announcements_enabled THEN (
    SELECT id::text ${ANNOUNCEMENT_NOTICES}
    ORDER BY id DESC LIMIT 1
   ) END AS announcement_id,
   CASE WHEN s.hub_enabled THEN (
    SELECT id::text ${HUB_NOTICES}
    ORDER BY id DESC LIMIT 1
   ) END AS hub_id
   FROM web_push_subscriptions s JOIN people p ON p.id=s.person_id
   WHERE s.id=$1 AND s.claimed_at=$2::timestamptz AND ${ELIGIBLE_DEVICE}`,claim);
  if(!device)return;
  const categories=[
   ['hub-notice',device.hub_id],['notice',device.task_id],['announcement',device.announcement_id]
  ];
  let sent=false;
  for(const [kind,noticeId] of categories){
   if(!noticeId)continue;
   if(sent){
    const {rowCount}=await pool.query(`SELECT 1 FROM web_push_subscriptions s JOIN people p ON p.id=s.person_id
     WHERE s.id=$1 AND s.claimed_at=$2::timestamptz AND ${ELIGIBLE_DEVICE}`,claim);
    if(!rowCount)return;
   }
   await sendPush(device.endpoint,'/#'+kind+'-'+noticeId,{p256dh:device.push_p256dh,auth:device.push_auth});
   const {rowCount}=await pool.query(`UPDATE web_push_subscriptions SET
    task_cursor=GREATEST(task_cursor,$3::bigint),
    announcement_cursor=GREATEST(announcement_cursor,$4::bigint),
    hub_cursor=GREATEST(hub_cursor,$5::bigint),failure_count=0,retry_after=NULL
    WHERE id=$1 AND claimed_at=$2::timestamptz`,[...claim,kind==='notice'?noticeId:null,kind==='announcement'?noticeId:null,kind==='hub-notice'?noticeId:null]);
   if(!rowCount)return;
   sent=true;
  }
 }catch(error){
  if(error.status===404||error.status===410){
   await pool.query('DELETE FROM web_push_subscriptions WHERE id=$1 AND claimed_at=$2::timestamptz',claim);
   return;
  }
  console.error('Push delivery failed:',Number.isInteger(error.status)?'HTTP '+error.status:error.code||error.name||'Error');
  await pool.query(`UPDATE web_push_subscriptions SET failure_count=failure_count+1,
   retry_after=NOW()+GREATEST($3::double precision,LEAST(3600,POWER(2,LEAST(failure_count,7))*30))*INTERVAL '1 second'
   WHERE id=$1 AND claimed_at=$2::timestamptz`,[...claim,error.retryAfter||0]);
 }finally{
  await pool.query('UPDATE web_push_subscriptions SET claimed_at=NULL,last_checked_at=NOW() WHERE id=$1 AND claimed_at=$2::timestamptz',claim);
 }
}
async function checkPushQueue(pool){
 const {rowCount}=await pool.query(`SELECT 1 FROM web_push_subscriptions s JOIN people p ON p.id=s.person_id
  WHERE ${ELIGIBLE_DEVICE} AND ((s.failure_count>=3 AND ${pendingNotices()}) OR (
   COALESCE(s.last_checked_at,s.created_at)<NOW()-INTERVAL '10 minutes'
   AND ${CLAIMABLE_DEVICE} AND ${pendingNotices(true)})) LIMIT 1`);
 if(rowCount)throw Error('Push delivery needs attention.');
}
module.exports={generateKeys,vapidKey,available,validEndpoint,validEncryptionKeys,sendPendingPushes,checkPushQueue};
