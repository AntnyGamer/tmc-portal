'use strict';
const crypto=require('node:crypto');

const ALLOWED_HOSTS=new Set([
 'fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'
]);
const CONTACT='mailto:themoralcoalition@gmail.com';
const VAPID_HEADER=Buffer.from(JSON.stringify({typ:'JWT',alg:'ES256'})).toString('base64url');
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
 // A configuration change must invalidate the previous key before validation.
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
 if(!keys||!/^[A-Za-z0-9_-]{87}$/.test(keys.p256dh)||!/^[A-Za-z0-9_-]{22}$/.test(keys.auth))return false;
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
 const headers={Authorization:'vapid t='+token+'.'+signature+', k='+key.publicKey,TTL:'3600'};
 const body=link&&validEncryptionKeys(keys)?encryptedPush(link,keys):undefined;
 if(body){headers['Content-Encoding']='aes128gcm';headers['Content-Type']='application/octet-stream';}
 const response=await fetch(endpoint,{method:'POST',headers,body,redirect:'error',signal:AbortSignal.timeout(10000)});
 // We only need the HTTP status; discard the unused response body.
 if(response.body)void response.body.cancel().catch(()=>{});
 if(!response.ok)throw Object.assign(Error('Push provider rejected the request.'),{status:response.status});
}
// One generic notification per device per sweep: no private task or announcement
// content is sent to a third-party push service or shown on a locked device.
async function sendPendingPushes(pool){
 if(processing||!available())return;
 processing=true;
 try{
  const {rows}=await pool.query(`SELECT s.id::text,s.person_id::text,s.endpoint,
   s.tasks_enabled,s.announcements_enabled,s.task_cursor::text,s.announcement_cursor::text,
   s.hub_enabled,s.hub_cursor::text,s.push_p256dh,s.push_auth,
   p.portal_type,p.is_admin
   FROM web_push_subscriptions s JOIN people p ON p.id=s.person_id
   WHERE p.is_active=TRUE AND p.password_hash IS NOT NULL
    AND (s.tasks_enabled OR s.announcements_enabled OR s.hub_enabled)
    AND (s.retry_after IS NULL OR s.retry_after<=NOW())
    AND (s.claimed_at IS NULL OR s.claimed_at<NOW()-INTERVAL '2 minutes')
   ORDER BY s.last_checked_at NULLS FIRST,s.id LIMIT 100`);
  for(const subscription of rows){
   const claimed=await pool.query(`UPDATE web_push_subscriptions SET claimed_at=NOW()
    WHERE id=$1 AND (claimed_at IS NULL OR claimed_at<NOW()-INTERVAL '2 minutes')
      AND (retry_after IS NULL OR retry_after<=NOW()) RETURNING id`,[subscription.id]);
   if(!claimed.rowCount)continue;
   try{
    const latestTask=subscription.is_admin?`
      SELECT r.notification_id::text FROM notification_recipients r
      WHERE r.person_id=$1 AND r.notification_id>$2::bigint
      ORDER BY r.notification_id DESC LIMIT 1`:`
      SELECT n.id::text FROM notification_recipients r
      JOIN task_notifications n ON n.id=r.notification_id
      JOIN tasks t ON t.id=n.task_id JOIN people owner ON owner.id=t.person_id
      WHERE r.person_id=$1 AND n.id>$2::bigint AND (owner.portal_type=$5::text OR n.kind='unassigned')
      ORDER BY n.id DESC LIMIT 1`;
    // Read all three cursors in one round trip. Disabled categories skip their subqueries.
    const {rows:[{task_id:taskId,announcement_id:announcementId,hub_id:hubId}]}=await pool.query(`SELECT
     CASE WHEN $6::boolean THEN (${latestTask}) END AS task_id,
     CASE WHEN $7::boolean THEN (
      SELECT id::text FROM portal_announcements WHERE id>$3::bigint AND archived=FALSE
       AND ($4::boolean OR audience='all' OR audience=$5::text)
      ORDER BY id DESC LIMIT 1
     ) END AS announcement_id,
     CASE WHEN $8::boolean THEN (
      SELECT id::text FROM hub_notices WHERE person_id=$1 AND id>$9::bigint AND read_at IS NULL
      ORDER BY id DESC LIMIT 1
     ) END AS hub_id`,[subscription.person_id,subscription.task_cursor,subscription.announcement_cursor,
     subscription.is_admin,subscription.portal_type,subscription.tasks_enabled,subscription.announcements_enabled,
     Boolean(subscription.hub_enabled),subscription.hub_cursor||'0']);
    if(taskId||announcementId||hubId){
     const link=hubId?'/#hub-notice-'+hubId:taskId?'/#notice-'+taskId:'/#announcement-'+announcementId;
     await sendPush(subscription.endpoint,link,{p256dh:subscription.push_p256dh,auth:subscription.push_auth});
     await pool.query(`UPDATE web_push_subscriptions SET
      task_cursor=GREATEST(task_cursor,$2::bigint),
      announcement_cursor=GREATEST(announcement_cursor,$3::bigint),
      hub_cursor=GREATEST(hub_cursor,$4::bigint),failure_count=0,retry_after=NULL
      WHERE id=$1`,[subscription.id,taskId||subscription.task_cursor,announcementId||subscription.announcement_cursor,hubId||subscription.hub_cursor||'0']);
    }
   }catch(error){
    if(error.status===404||error.status===410){
     await pool.query('DELETE FROM web_push_subscriptions WHERE id=$1',[subscription.id]);
     continue;
    }
    console.error('Push delivery failed:',error.code||error.name||'Error');
    await pool.query(`UPDATE web_push_subscriptions SET failure_count=failure_count+1,
     retry_after=NOW()+LEAST(3600,POWER(2,LEAST(failure_count,7))*30)*INTERVAL '1 second'
     WHERE id=$1`,[subscription.id]);
   }finally{
    await pool.query('UPDATE web_push_subscriptions SET claimed_at=NULL,last_checked_at=NOW() WHERE id=$1',[subscription.id]);
   }
  }
 }catch(error){console.error('Push queue processing failed:',error.code||error.name||'Error');}
 finally{processing=false;}
}
module.exports={generateKeys,vapidKey,available,validEndpoint,validEncryptionKeys,sendPush,sendPendingPushes};
