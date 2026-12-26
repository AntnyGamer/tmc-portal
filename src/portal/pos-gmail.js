'use strict';
const {createHash}=require('node:crypto');
const {UserRefreshClient}=require('google-auth-library');
const {withTransaction}=require('../data/transaction');
const {check,audit,extractPaymentRefs,transferTargets}=require('./pos-store');

const OWNER_EMAIL='themoralcoalition@gmail.com';
const GMAIL_BASE='https://gmail.googleapis.com/gmail/v1/users/me';
const MAX_BODY_BYTES=200*1024;
const WINDOW_BEFORE_MS=2*60_000;
const WINDOW_AFTER_MS=24*60*60_000;

// Provisional Cash App domains pending inspection of genuine emails in themoralcoalition@gmail.com.
const DEFAULT_CASHAPP_DOMAINS=Object.freeze(['square.com','squareup.com','cash.app']);
const DOMAIN_PATTERN=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function parseDomains(raw){
 return [...new Set(String(raw||'').split(',').map(v=>v.trim().toLowerCase()).filter(v=>DOMAIN_PATTERN.test(v)))];
}

function domainMatches(domain,allowlist){
 const normalized=String(domain||'').toLowerCase();
 return !!normalized&&allowlist.some(allowed=>normalized===allowed||normalized.endsWith('.'+allowed));
}

function gmailConfig(env=process.env){
 const credentialJson=env.GOOGLE_GMAIL_CREDENTIALS_JSON?.trim()||'';
 if(!credentialJson)return null;
 let credentials;
 try{credentials=JSON.parse(credentialJson);}catch{return null;}
 if(credentials?.type!=='authorized_user'||typeof credentials.refresh_token!=='string'||
  typeof credentials.client_id!=='string'||typeof credentials.client_secret!=='string')return null;
 const zelleDomains=parseDomains(env.GOOGLE_GMAIL_ZELLE_DOMAINS);
 return {credentialJson,credentials,zelleDomains,cashappDomains:DEFAULT_CASHAPP_DOMAINS};
}

function headerValues(headers,name){
 const lower=name.toLowerCase();
 return (headers||[]).filter(h=>String(h?.name||'').toLowerCase()===lower).map(h=>String(h?.value||''));
}

function singleEmailAddress(raw){
 // Strip display names completely — never read, store, or match personal names.
 const matches=[...String(raw||'').matchAll(/(?:<([^<>\s]+@[^<>\s]+)>|([^\s<>,;"']+@[^\s<>,;"']+))/g)]
  .map(m=>(m[1]||m[2]).trim().toLowerCase());
 if(matches.length!==1)return null;
 const addr=matches[0];
 const at=addr.lastIndexOf('@');
 if(at<1||at===addr.length-1)return null;
 const domain=addr.slice(at+1);
 return DOMAIN_PATTERN.test(domain)?{address:addr,domain}:null;
}

function allEmailAddresses(raw){
 return [...String(raw||'').matchAll(/(?:<([^<>\s]+@[^<>\s]+)>|([^\s<>,;"']+@[^\s<>,;"']+))/g)]
  .map(m=>(m[1]||m[2]).trim().toLowerCase());
}

function verifyGmailAuth(headers,senderDomain){
 // Trust only Gmail's own Authentication-Results header (authserv-id mx.google.com).
 const results=headerValues(headers,'Authentication-Results').filter(v=>/^\s*mx\.google\.com(?:\s*;|\s|$)/i.test(v));
 if(!results.length)return {ok:false,reason:'Missing Gmail authentication results'};
 let dmarcPass=false,dkimAligned=false,spfAligned=false;
 for(const header of results){
  const parts=header.split(';').slice(1);
  for(const part of parts){
   const trimmed=part.trim().toLowerCase();
   if(/^dmarc=pass\b/.test(trimmed)){
    const hd=/\bheader\.from=([a-z0-9.-]+)/.exec(trimmed)?.[1];
    if(!hd||hd===senderDomain||senderDomain.endsWith('.'+hd)||hd.endsWith('.'+senderDomain))dmarcPass=true;
   }
   if(/^dkim=pass\b/.test(trimmed)){
    const hd=/\bheader\.d=([a-z0-9.-]+)/.exec(trimmed)?.[1];
    if(hd&&(senderDomain===hd||senderDomain.endsWith('.'+hd)||hd.endsWith('.'+senderDomain)))dkimAligned=true;
   }
   if(/^spf=pass\b/.test(trimmed)){
    const mailfrom=/\bsmtp\.mailfrom=([^\s;]+)/.exec(trimmed)?.[1]||'';
    const spfDomain=mailfrom.includes('@')?mailfrom.slice(mailfrom.lastIndexOf('@')+1):mailfrom;
    if(spfDomain&&(senderDomain===spfDomain||senderDomain.endsWith('.'+spfDomain)||spfDomain.endsWith('.'+senderDomain)))spfAligned=true;
   }
  }
 }
 if(dmarcPass||(dkimAligned&&spfAligned))return {ok:true,reason:null};
 return {ok:false,reason:'Email failed sender authentication'};
}

function decodeBase64Url(data){
 if(typeof data!=='string'||!data)return '';
 const normalized=data.replaceAll('-','+').replaceAll('_','/');
 const buf=Buffer.from(normalized,'base64');
 return buf.subarray(0,MAX_BODY_BYTES).toString('utf8');
}

function htmlToText(html){
 return String(html||'')
  .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi,' ')
  .replace(/<br\s*\/?>/gi,'\n')
  .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi,'\n')
  .replace(/<[^>]+>/g,' ')
  .replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
  .replace(/&#36;/g,'$').replace(/&#x24;/gi,'$').replace(/&quot;/gi,'"').replace(/&#39;/g,"'")
  .replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
}

function extractBodyText(payload){
 const plain=[],html=[];
 function walk(part){
  if(!part||typeof part!=='object')return;
  const mime=String(part.mimeType||'').toLowerCase();
  if(part.body?.data){
   if(mime==='text/plain')plain.push(decodeBase64Url(part.body.data));
   else if(mime==='text/html')html.push(htmlToText(decodeBase64Url(part.body.data)));
  }
  for(const child of part.parts||[])walk(child);
 }
 walk(payload);
 const chosen=(plain.length?plain:html).join('\n').slice(0,MAX_BODY_BYTES);
 return chosen.replace(/\r\n/g,'\n').trim();
}

function parseDollarCents(text){
 const found=new Set();
 for(const match of String(text||'').matchAll(/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/g)){
  const whole=Number(match[1].replaceAll(',',''));
  const cents=Number(match[2]||'00');
  const total=whole*100+cents;
  if(Number.isSafeInteger(total)&&total>=1&&total<=99999999)found.add(total);
 }
 return found.size===1?[...found][0]:null;
}

function extractProviderTxId(text){
 const patterns=[
  /\b(?:confirmation|transaction|receipt|payment)\s*(?:number|num|no\.?|id|code|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{3,39})\b/i,
  /(?:^|\s)#([A-Z0-9]{6,20})\b/
 ];
 for(const pattern of patterns){
  const match=pattern.exec(String(text||''));
  if(!match)continue;
  const candidate=match[1].trim();
  if(/^TMC-[A-HJ-NP-Z2-9]{8}$/i.test(candidate))continue;
  if(/(?:\d[ -]*){13,}/.test(candidate))continue;
  return candidate;
 }
 return null;
}

const EXCLUDED_DIRECTION=/\b(?:you sent|you paid|sent by you|payment sent|refund(?:ed)?|declined|failed|cancel(?:l?ed)|pending|requested|request from|dispute|chargeback|reversed|returned|expired|enrolled|added to your)\b/i;
const CASHAPP_INCOMING=/\b(?:sent you|paid you|you received|received)\b[\s\S]{0,40}\$[0-9]/i;
const ZELLE_INCOMING=/\b(?:sent you|you received|received|deposited)\b[\s\S]{0,60}\$[0-9]|\bzelle[®]?\s+payment\s+of\s+\$[0-9]/i;

// Provisional parser — confirm exact sender domains, headers, and templates against genuine
// incoming payment notification emails from themoralcoalition@gmail.com before relying on auto-match.
function parsePaymentEmail(message,{cashappDomains=DEFAULT_CASHAPP_DOMAINS,zelleDomains=[]}={}){
 const labels=message?.labelIds||[];
 if(labels.includes('SPAM')||labels.includes('TRASH'))return {skip:true,reason:'Spam or trash'};
 const headers=message?.payload?.headers||[];
 const subject=headerValues(headers,'Subject')[0]||'';
 if(/^\s*(?:re|fwd|fw)\s*:/i.test(subject)||headerValues(headers,'In-Reply-To').length||headerValues(headers,'References').length){
  return {skip:true,reason:'Reply or forwarded message'};
 }
 const delivered=[...headerValues(headers,'Delivered-To'),...headerValues(headers,'To')].flatMap(allEmailAddresses);
 if(!delivered.includes(OWNER_EMAIL))return {skip:true,reason:'Not delivered to portal mailbox'};
 const from=singleEmailAddress(headerValues(headers,'From')[0]);
 if(!from)return {skip:true,reason:'Invalid sender header'};
 let method=null;
 if(domainMatches(from.domain,cashappDomains))method='cashapp';
 else if(zelleDomains.length&&domainMatches(from.domain,zelleDomains))method='zelle';
 if(!method)return {skip:true,reason:'Untrusted sender domain'};

 const body=extractBodyText(message.payload);
 const combined=(subject+'\n'+body).slice(0,MAX_BODY_BYTES);
 if(!combined.trim())return {skip:true,reason:'Empty notification body'};
 if(EXCLUDED_DIRECTION.test(subject)||!(method==='cashapp'?CASHAPP_INCOMING:ZELLE_INCOMING).test(combined)){
  return {skip:true,reason:'Not a confirmed incoming payment notification'};
 }
 // Fail closed if the body itself indicates a non-completed or outgoing payment.
 if(method==='cashapp'&&/\b(?:payment\s+(?:failed|declined|canceled|cancelled|pending)|refund\s+(?:sent|issued|completed))\b/i.test(body)){
  return {skip:true,reason:'Non-completed Cash App notification'};
 }
 if(method==='zelle'&&/\b(?:payment\s+(?:failed|declined|canceled|cancelled|returned|reversed|pending)|request\s+(?:sent|received))\b/i.test(body)){
  return {skip:true,reason:'Non-completed Zelle notification'};
 }
 const auth=verifyGmailAuth(headers,from.domain);
 const subjectAmount=parseDollarCents(subject);
 const amount=subjectAmount??parseDollarCents(body);
 const refs=extractPaymentRefs(combined);
 const providerTxId=extractProviderTxId(combined);
 let destination=null;
 if(method==='cashapp'){
  const cashtag=/\b(?:to|for|account|recipient)\s+(\$[a-z][a-z0-9_]{0,29})\b/i.exec(combined)?.[1];
  if(cashtag)destination=cashtag.toLowerCase();
 }else{
  const emailMatch=/\b(?:to|into|enrolled(?:\s+email)?|recipient)\s+([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i.exec(combined)?.[1];
  if(emailMatch)destination=emailMatch.toLowerCase();
 }
 const internalMs=Number(message.internalDate);
 const receivedAt=Number.isFinite(internalMs)&&internalMs>0?new Date(internalMs).toISOString():new Date().toISOString();
 const rawSha256=createHash('sha256').update(JSON.stringify([message.id,from.address,subject,amount,providerTxId,refs,receivedAt])).digest('hex');
 // Note: sender/donor/account holder names are intentionally excluded.
 return {
  skip:false,
  gmailMessageId:String(message.id),
  method,
  amount,
  providerTxId,
  refs,
  destination,
  receivedAt,
  authOk:auth.ok,
  authReason:auth.reason,
  rawSha256
 };
}

function createGmailMonitor(pool,config,{request:providedRequest,now=Date.now}={}){
 let clientPromise=null;
 let runningPromise=null;
 let lastScanAt=0;

 async function request(options){
  if(providedRequest)return providedRequest(options);
  try{
   if(!clientPromise){
    clientPromise=(async()=>{
     const client=new UserRefreshClient({
      clientId:config.credentials.client_id,
      clientSecret:config.credentials.client_secret,
      refreshToken:config.credentials.refresh_token
     });
     const profile=await client.request({url:GMAIL_BASE+'/profile',method:'GET',timeout:8000,retry:false});
     if(String(profile.data?.emailAddress||'').toLowerCase()!==OWNER_EMAIL)throw Error('Wrong mailbox');
     return client;
    })();
   }
   return await (await clientPromise).request({...options,timeout:8000,retry:false});
  }catch(error){
   clientPromise=null;
   throw error;
  }
 }

 async function checkAccess(){
  const {data}=await request({url:GMAIL_BASE+'/profile',method:'GET'});
  if(String(data?.emailAddress||'').toLowerCase()!==OWNER_EMAIL)throw Error('Wrong mailbox');
 }

 async function configuredDestinations(db){
  const {rows}=await db.query('SELECT config FROM pos_fundraisers');
  const zelle=new Set(),cashapp=new Set();
  for(const row of rows){
   const targets=transferTargets(row.config);
   if(targets.zelle)zelle.add(targets.zelle.toLowerCase());
   if(targets.cashapp)cashapp.add(targets.cashapp.toLowerCase());
  }
  return {zelle,cashapp};
 }

 async function ingestEvent(event){
  return withTransaction(pool,async db=>{
   const {rows:[existing]}=await db.query('SELECT id FROM pos_payment_events WHERE gmail_message_id=$1',[event.gmailMessageId]);
   if(existing)return {outcome:'duplicate'};
   if(event.providerTxId){
    const {rows:[dupTx]}=await db.query(
     'SELECT id FROM pos_payment_events WHERE method=$1 AND lower(provider_tx_id)=lower($2) LIMIT 1',
     [event.method,event.providerTxId]
    );
    if(dupTx){
     await db.query(
      `INSERT INTO pos_payment_events(gmail_message_id,method,amount,provider_tx_id,payment_ref,destination,received_at,auth_ok,match_state,match_reason,raw_sha256)
       VALUES($1,$2,$3,NULL,$4,$5,$6,$7,'ignored','Duplicate provider transaction ID',$8) ON CONFLICT DO NOTHING`,
      [event.gmailMessageId,event.method,event.amount,event.refs.length===1?event.refs[0]:null,event.destination,event.receivedAt,event.authOk,event.rawSha256]
     );
     return {outcome:'duplicate_tx'};
    }
   }
   const paymentRef=event.refs.length===1?event.refs[0]:null;
   let matchState='unmatched',matchReason='Manual confirmation required',matchedSale=null;
   const destinations=await configuredDestinations(db);
   const allowedDest=destinations[event.method];

   if(!event.authOk){
    matchState='conflict';matchReason=event.authReason||'Email failed authentication';
   }else if(!event.amount){
    matchState='unmatched';matchReason='Could not confirm a single payment amount';
   }else if(event.destination&&allowedDest.size&&!allowedDest.has(event.destination)){
    matchState='conflict';matchReason='Payment destination does not match configured TMC account';
   }else if(event.refs.length>1){
    matchState='conflict';matchReason='Multiple checkout references found in email';
   }else if(paymentRef){
    const {rows:[sale]}=await db.query('SELECT * FROM pos_sales WHERE payment_ref=$1 AND sandbox=false FOR UPDATE',[paymentRef]);
    if(!sale){
     matchState='unmatched';matchReason='Checkout reference not found';
    }else if(sale.method!==event.method){
     matchState='conflict';matchReason='Payment method does not match checkout';
    }else if(sale.status==='paid'&&event.providerTxId&&sale.reference&&sale.reference.toLowerCase()===event.providerTxId.toLowerCase()){
     matchState='reconciled';matchReason='Already confirmed manually with same transaction ID';matchedSale=sale.id;
    }else if(sale.status!=='awaiting_transfer'){
     matchState='conflict';matchReason='Reference already used on another transaction';
    }else if(sale.amount!==event.amount){
     matchState='conflict';matchReason='Amount does not match checkout';
    }else{
     const receivedMs=new Date(event.receivedAt).getTime();
     const createdMs=new Date(sale.created_at).getTime();
     if(receivedMs<createdMs-WINDOW_BEFORE_MS||receivedMs>createdMs+WINDOW_AFTER_MS){
      matchState='conflict';matchReason='Email timestamp is outside the checkout window';
     }else{
      const {rows:[alreadyMatched]}=await db.query('SELECT id FROM pos_payment_events WHERE matched_sale=$1 LIMIT 1',[sale.id]);
      if(alreadyMatched){
       matchState='conflict';matchReason='Checkout already matched to another notification';
      }else{
       const reference=event.providerTxId||('EMAIL-'+paymentRef);
       const {rows:[dupSaleRef]}=await db.query(
        "SELECT id FROM pos_sales WHERE method=$1 AND sandbox=false AND lower(reference)=lower($2) AND status<>'void' AND id<>$3 LIMIT 1",
        [event.method,reference,sale.id]
       );
       if(dupSaleRef){
        matchState='conflict';matchReason='Transaction ID already linked to another sale';
       }else{
        const {rows:[updated]}=await db.query(
         `UPDATE pos_sales SET status='paid',verification='email_detected',paid_at=$2,reference=$3,revision=revision+1
          WHERE id=$1 AND status='awaiting_transfer' RETURNING *`,
         [sale.id,event.receivedAt,reference]
        );
        if(updated){
         await audit(db,updated,null,'Payment detected (email)',
          `${event.method} · ${event.amount} cents · ${paymentRef}${event.providerTxId?' · '+event.providerTxId:''}`,
          'Gmail monitor');
         matchState='matched';matchReason='Matched by authenticated email, reference, amount, and time';matchedSale=updated.id;
        }
       }
      }
     }
    }
   }else{
    const {rows:candidates}=await db.query(
     `SELECT id FROM pos_sales
      WHERE sandbox=false AND method=$1 AND status='awaiting_transfer' AND amount=$2
        AND created_at <= $3::timestamptz + interval '2 minutes'
        AND created_at >= $3::timestamptz - interval '24 hours'
      LIMIT 3`,
     [event.method,event.amount,event.receivedAt]
    );
    matchReason=candidates.length>1
     ?'Multiple open checkouts match this amount; reference missing'
     :candidates.length===1
      ?'Reference missing; confirm manually'
      :'No matching open checkout';
   }

   await db.query(
    `INSERT INTO pos_payment_events(gmail_message_id,method,amount,provider_tx_id,payment_ref,destination,received_at,auth_ok,match_state,matched_sale,match_reason,raw_sha256)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
    [event.gmailMessageId,event.method,event.amount,event.providerTxId,paymentRef,event.destination,event.receivedAt,event.authOk,matchState,matchedSale,matchReason,event.rawSha256]
   );
   return {outcome:matchState,matchedSale};
  });
 }

 async function scan({force=false}={}){
  if(runningPromise)return runningPromise;
  const cooldown=force?5000:10000;
  if(now()-lastScanAt<cooldown)return {skipped:true,scanned:0,matched:0,unmatched:0};
  lastScanAt=now();
  runningPromise=(async()=>{
   const domainClauses=[...config.cashappDomains,...config.zelleDomains].map(d=>'from:'+d);
   const query=`(${domainClauses.join(' OR ')}) -in:spam -in:trash newer_than:7d`;
   const list=await request({url:GMAIL_BASE+'/messages',method:'GET',params:{q:query,maxResults:25}});
   const messages=list.data?.messages||[];
   if(!messages.length)return {skipped:false,scanned:0,matched:0,unmatched:0};
   const ids=messages.map(m=>String(m.id||'')).filter(Boolean);
   const {rows:known}=await pool.query('SELECT gmail_message_id FROM pos_payment_events WHERE gmail_message_id=ANY($1::text[])',[ids]);
   const seen=new Set(known.map(r=>r.gmail_message_id));
   let scanned=0,matched=0,unmatched=0;
   for(const msgId of ids){
    if(seen.has(msgId))continue;
    const {data:full}=await request({url:GMAIL_BASE+'/messages/'+encodeURIComponent(msgId),method:'GET',params:{format:'full'}});
    scanned++;
    const parsed=parsePaymentEmail(full,config);
    if(parsed.skip){
     await pool.query(
      `INSERT INTO pos_payment_events(gmail_message_id,method,received_at,auth_ok,match_state,match_reason,raw_sha256)
       VALUES($1,'unknown',now(),false,'ignored',$2,$3) ON CONFLICT DO NOTHING`,
      [msgId,parsed.reason.slice(0,120),createHash('sha256').update(msgId).digest('hex')]
     );
     continue;
    }
    const result=await ingestEvent(parsed);
    if(result.outcome==='matched')matched++;
    else if(result.outcome==='unmatched'||result.outcome==='conflict')unmatched++;
   }
   return {skipped:false,scanned,matched,unmatched};
  })().finally(()=>{runningPromise=null;});
  return runningPromise;
 }

 return {
  checkAccess,
  scan,
  ingestEvent,
  zelleDomainsConfigured:config.zelleDomains.length>0
 };
}

async function manualMatchEvent(db,user,eventId,saleId,reason){
 const {rows:[event]}=await db.query('SELECT * FROM pos_payment_events WHERE id=$1 FOR UPDATE',[eventId]);
 check(event&&['unmatched','conflict'].includes(event.match_state),'Payment event cannot be matched.',409);
 check(event.amount&&['zelle','cashapp'].includes(event.method),'This email has no verified payment amount to match.',409);
 const {rows:[sale]}=await db.query('SELECT * FROM pos_sales WHERE id=$1 FOR UPDATE',[saleId]);
 check(sale&&!sale.sandbox&&sale.status==='awaiting_transfer'&&sale.method===event.method,'Select an open transfer checkout with the same payment method.',409);
 check(sale.amount===event.amount,'Email amount does not match this checkout amount.',409);
 const {rows:[already]}=await db.query('SELECT id FROM pos_payment_events WHERE matched_sale=$1 LIMIT 1',[sale.id]);
 check(!already,'This checkout is already linked to a payment notification.',409);
 const reference=event.provider_tx_id||('EMAIL-'+(sale.payment_ref||event.gmail_message_id.slice(0,12)));
 const {rows:[updated]}=await db.query(
  `UPDATE pos_sales SET status='paid',verification=$2,paid_at=$3,reference=$4,reconciled_at=now(),revision=revision+1
   WHERE id=$1 AND status='awaiting_transfer' RETURNING *`,
  [sale.id,event.auth_ok?'email_detected':'manual',event.received_at,reference]
 );
 check(updated,'Checkout changed. Reload and try again.',409);
 await db.query(
  `UPDATE pos_payment_events SET match_state='matched',matched_sale=$2,match_reason='Manually matched by manager',
   resolved_by=$3,resolved_at=now(),resolution_note=$4 WHERE id=$1`,
  [event.id,sale.id,user.personName+' (#'+user.personId+')',reason]
 );
 await audit(db,updated,user,'Transfer email matched',`${reference} · ${reason}`);
 return updated;
}

async function dismissEvent(db,user,eventId,reason){
 const {rows:[event]}=await db.query(
  `UPDATE pos_payment_events SET match_state='reconciled',match_reason='Reconciled outside register',
   resolved_by=$2,resolved_at=now(),resolution_note=$3
   WHERE id=$1 AND match_state IN ('unmatched','conflict') RETURNING *`,
  [eventId,user.personName+' (#'+user.personId+')',reason]
 );
 check(event,'Payment event not found or already resolved.',404);
 return event;
}

module.exports={
 OWNER_EMAIL,
 DEFAULT_CASHAPP_DOMAINS,
 gmailConfig,
 verifyGmailAuth,
 parsePaymentEmail,
 createGmailMonitor,
 manualMatchEvent,
 dismissEvent
};
