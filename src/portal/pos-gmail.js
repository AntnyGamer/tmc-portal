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

// Verified from genuine incoming notification emails in themoralcoalition@gmail.com:
// - Cash App currently sends from cash@square.com and states future notifications will move to noreply@notifications.cash.app.
// - Fulton Bank Business Zelle sends from fultonbankzelle@customercenter.net (shared Fiserv/CashEdge domain: match exact address, not all of customercenter.net).
const DEFAULT_CASHAPP_SENDERS=Object.freeze(['cash@square.com','noreply@notifications.cash.app']);
const DEFAULT_ZELLE_SENDERS=Object.freeze(['fultonbankzelle@customercenter.net']);
const DOMAIN_PATTERN=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const EMAIL_PATTERN=/^[a-z0-9._%+-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

function parseList(raw,pattern){
 return [...new Set(String(raw||'').split(',').map(v=>v.trim().toLowerCase()).filter(v=>pattern.test(v)))];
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
 const extraZelleSenders=parseList(env.GOOGLE_GMAIL_ZELLE_SENDERS,EMAIL_PATTERN);
 const zelleDomains=parseList(env.GOOGLE_GMAIL_ZELLE_DOMAINS,DOMAIN_PATTERN);
 const rawLast4=String(env.GOOGLE_GMAIL_ZELLE_ACCOUNT_LAST4||'').trim();
 const zelleAccountLast4=/^\d{3,6}$/.test(rawLast4)?rawLast4:null;
 return {
  credentialJson,
  credentials,
  cashappSenders:DEFAULT_CASHAPP_SENDERS,
  zelleSenders:[...new Set([...DEFAULT_ZELLE_SENDERS,...extraZelleSenders])],
  zelleDomains,
  zelleAccountLast4
 };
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
 if(!EMAIL_PATTERN.test(addr))return null;
 const domain=addr.slice(addr.lastIndexOf('@')+1);
 return {address:addr,domain};
}

function allEmailAddresses(raw){
 return [...String(raw||'').matchAll(/(?:<([^<>\s]+@[^<>\s]+)>|([^\s<>,;"']+@[^\s<>,;"']+))/g)]
  .map(m=>(m[1]||m[2]).trim().toLowerCase());
}

function domainsAligned(a,b){
 if(!a||!b)return false;
 return a===b||a.endsWith('.'+b)||b.endsWith('.'+a);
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
    if(!hd||domainsAligned(senderDomain,hd))dmarcPass=true;
   }
   if(/^dkim=pass\b/.test(trimmed)){
    // Gmail emits header.i=@domain (observed on Cash App and Fulton Bank Zelle) and/or header.d=domain.
    const hd=/\bheader\.d=([a-z0-9.-]+)/.exec(trimmed)?.[1];
    const hiRaw=/\bheader\.i=([^\s;]+)/.exec(trimmed)?.[1]||'';
    const hi=hiRaw.includes('@')?hiRaw.slice(hiRaw.lastIndexOf('@')+1):hiRaw;
    if(domainsAligned(senderDomain,hd)||domainsAligned(senderDomain,hi))dkimAligned=true;
   }
   if(/^spf=pass\b/.test(trimmed)){
    const mailfrom=/\bsmtp\.mailfrom=([^\s;]+)/.exec(trimmed)?.[1]||'';
    const spfDomain=mailfrom.includes('@')?mailfrom.slice(mailfrom.lastIndexOf('@')+1):mailfrom;
    if(domainsAligned(senderDomain,spfDomain))spfAligned=true;
   }
  }
 }
 if(dmarcPass||(dkimAligned&&spfAligned))return {ok:true,reason:null};
 return {ok:false,reason:'Email failed sender authentication'};
}

function decodeBase64Url(data){
 if(typeof data!=='string'||!data)return '';
 const normalized=data.replaceAll('-','+').replaceAll('_','/');
 return Buffer.from(normalized,'base64').subarray(0,MAX_BODY_BYTES).toString('utf8');
}

function htmlToStructuredText(html){
 return String(html||'')
  .replace(/<(?:script|style)\b[^>]*>[\s\S]*?<\/(?:script|style)>/gi,' ')
  .replace(/<br\s*\/?>/gi,'\n')
  .replace(/<\/(?:td|th)>/gi,' | ')
  .replace(/<\/(?:p|div|tr|li|h[1-6])>/gi,'\n')
  .replace(/<[^>]+>/g,' ')
  .replace(/&nbsp;/gi,' ').replace(/&amp;/gi,'&').replace(/&lt;/gi,'<').replace(/&gt;/gi,'>')
  .replace(/&reg;/gi,'®').replace(/&#36;/g,'$').replace(/&#x24;/gi,'$')
  .replace(/&quot;/gi,'"').replace(/&#39;/g,"'")
  .replace(/[\u200b-\u200d\u2060\ufeff]/g,'')
  .replace(/[ \t]+/g,' ')
  .replace(/ *\n */g,'\n')
  .replace(/\n{3,}/g,'\n\n')
  .trim();
}

function extractBodyParts(payload){
 const plain=[],html=[];
 function walk(part){
  if(!part||typeof part!=='object')return;
  const mime=String(part.mimeType||'').toLowerCase();
  if(part.body?.data){
   if(mime==='text/plain')plain.push(decodeBase64Url(part.body.data));
   else if(mime==='text/html')html.push(htmlToStructuredText(decodeBase64Url(part.body.data)));
  }
  for(const child of part.parts||[])walk(child);
 }
 walk(payload);
 // Preserve BOTH plain text and HTML because Cash App omits memo, status, and transaction number from text/plain,
 // and Fulton Bank Business Zelle sends text/html only.
 return {
  plain:plain.join('\n').replace(/\r\n/g,'\n').slice(0,MAX_BODY_BYTES).trim(),
  html:html.join('\n').replace(/\r\n/g,'\n').slice(0,MAX_BODY_BYTES).trim()
 };
}

function centsFromTokens(text,regex){
 const found=new Set();
 for(const match of String(text||'').matchAll(regex)){
  const whole=Number(match[1].replaceAll(',',''));
  const cents=Number(match[2]||'00');
  const total=whole*100+cents;
  if(Number.isSafeInteger(total)&&total>=1&&total<=99999999)found.add(total);
 }
 return found.size===1?[...found][0]:null;
}

function normalizeTxId(raw){
 const cleaned=String(raw||'').trim().replace(/^#/,'');
 if(!/^[A-Za-z0-9][A-Za-z0-9-]{3,39}$/.test(cleaned))return null;
 if(/^TMC-[A-HJ-NP-Z2-9]{8}$/i.test(cleaned))return null;
 if(/(?:\d[ -]*){13,}/.test(cleaned))return null;
 return cleaned;
}

function parseCashAppReceipt(subject,parts){
 // Verified Cash App incoming payment format:
 // Subject: "Payment received"
 // text/plain: "You were sent $5 by <name>. To view your receipt, visit: https://cash.app/launch/activity/receipt/..."
 // text/html: "... <note> | +$5.00 | Transaction details | Complete | Payment received | ... Deposited to | Cash balance | Transaction number | #D-XXXXXXXXX | Don't forward this email ..."
 if(!/^payment received$/i.test(subject.trim()))return {skip:true,reason:'Not a Cash App Payment received email'};
 const fullHtml=parts.html,fullPlain=parts.plain;
 const section=fullHtml.split(/don't forward this email/i)[0]||fullHtml;
 const bodyForCheck=section||fullPlain;
 if(!bodyForCheck)return {skip:true,reason:'Empty Cash App notification body'};
 if(fullHtml){
  // Inspect the "Transaction details" status block specifically so harmless donor note text never triggers false rejections.
  const details=/\btransaction\s+details\b([\s\S]{0,160}?)(?:\bpayment\s+between\b|\bdeposited\s+to\b|\btransaction\s+number\b|$)/i.exec(section)?.[1]||section;
  if(!/\bcomplete\b/i.test(details)||!/\bpayment received\b/i.test(details)||/\b(?:pending|failed|declined|cancel(?:l?ed)|refunded|dispute|chargeback)\b/i.test(details)){
   return {skip:true,reason:'Cash App receipt is not marked Complete'};
  }
 }
 if(!fullHtml&&!/\byou were sent\s+\$[0-9]/i.test(fullPlain)){
  return {skip:true,reason:'Unrecognized Cash App payment text'};
 }
 const htmlAmount=fullHtml?centsFromTokens(section,/\+\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)\.([0-9]{2})(?![0-9.])/g):null;
 const plainAmount=fullPlain?centsFromTokens(fullPlain,/\byou were sent\s+\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/gi):null;
 if(htmlAmount!==null&&plainAmount!==null&&htmlAmount!==plainAmount){
  return {skip:false,amount:null,providerTxId:null,refs:[],destination:null,parseIssue:'Conflicting payment amounts'};
 }
 const amount=htmlAmount??plainAmount;
 const rawTx=/\btransaction\s+number\s*\|?\s*#?([A-Z0-9][A-Z0-9-]{4,39})\b/i.exec(section)?.[1]||null;
 const providerTxId=normalizeTxId(rawTx);
 const refs=extractPaymentRefs(section+'\n'+fullPlain);
 // Cash App payment emails do not include $cashtag (only display name, which we never read).
 // Confirm deposited-to-balance phrase without storing personal names.
 const destination=/\bdeposited\s+to\s*\|?\s*cash\s+balance\b/i.test(section)?'cash balance':null;
 return {skip:false,amount,providerTxId,refs,destination};
}

function parseFultonZelleReceipt(subject,parts){
 // Verified Fulton Bank Business Zelle incoming payment format (Email ID: ZEL913, HTML-only):
 // Subject: "We deposited your payment"
 // Body table: Confirmation Number | <id>, Amount | $<amount>, From | <ignored>, To | <org, bank, account #####XXXX>
 // Footer: "Email ID: ZEL913"
 const body=parts.html||parts.plain;
 if(!/^we deposited your payment$/i.test(subject.trim()))return {skip:true,reason:'Not a Zelle deposited payment email'};
 if(!body||!/\bemail\s+id:\s*zel913\b/i.test(body)||!/we have successfully deposited the zelle/i.test(body)){
  return {skip:true,reason:'Not a verified Zelle deposit template (ZEL913)'};
 }
 if(/\b(?:failed|declined|cancel(?:l?ed)|returned|reversed|pending)\b/i.test(body.split(/\bsincerely,/i)[0]||body)){
  return {skip:true,reason:'Non-completed Zelle notification'};
 }
 const section=body.split(/\bsincerely,/i)[0]||body;
 const rawTx=/\bconfirmation\s+number\s*\|?\s*([A-Z0-9][A-Z0-9-]{4,39})\b/i.exec(section)?.[1]||null;
 const providerTxId=normalizeTxId(rawTx);
 const amount=centsFromTokens(section,/\bamount\s*\|\s*\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/gi)
  ??centsFromTokens(section,/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)\.([0-9]{2})(?![0-9.])/g);
 // Extract only the masked account suffix (never personal/account-holder names).
 const toRow=/\bto\s*\|\s*([^\n]+)/i.exec(section)?.[1]||'';
 const last4=/#{3,}(\d{3,6})\b/.exec(toRow)?.[1]||null;
 const destination=last4?'acct:'+last4:null;
 // Scan receipt section for TMC-XXXXXXXX in case Fulton Bank includes a memo field on memoed transfers.
 const refs=extractPaymentRefs(section);
 return {skip:false,amount,providerTxId,refs,destination};
}

function parseGenericZelleReceipt(subject,parts){
 // Fallback only for explicitly configured additional bank domains via GOOGLE_GMAIL_ZELLE_DOMAINS.
 const combined=(subject+'\n'+(parts.html||parts.plain)).slice(0,MAX_BODY_BYTES);
 if(/\b(?:you sent|payment sent|failed|declined|cancel(?:l?ed)|returned|reversed|pending|requested|enrolled|verification code|profile has changed)\b/i.test(subject)){
  return {skip:true,reason:'Not a confirmed incoming Zelle notification'};
 }
 if(!/\b(?:sent you|received|deposited)\b/i.test(combined)||!/\$[0-9]/.test(combined)){
  return {skip:true,reason:'Not a confirmed incoming Zelle payment'};
 }
 const section=combined.split(/\bsincerely,/i)[0]||combined;
 const rawTx=/\b(?:confirmation|transaction|reference)\s*(?:number|num|no\.?|id|code|#)\s*\|?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,39})\b/i.exec(section)?.[1]||null;
 const providerTxId=normalizeTxId(rawTx);
 const amount=centsFromTokens(section,/\bamount\s*\|?\s*:?\s*\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/gi)
  ??centsFromTokens(subject,/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/g)
  ??centsFromTokens(section,/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/g);
 const emailMatch=/\b(?:to|into|enrolled(?:\s+email)?)\s*[:|]?\s*([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i.exec(section)?.[1];
 const refs=extractPaymentRefs(section);
 return {skip:false,amount,providerTxId,refs,destination:emailMatch?emailMatch.toLowerCase():null};
}

function parsePaymentEmail(message,{cashappSenders=DEFAULT_CASHAPP_SENDERS,zelleSenders=DEFAULT_ZELLE_SENDERS,zelleDomains=[]}={}){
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

 const isCashApp=cashappSenders.includes(from.address);
 const isExactZelle=zelleSenders.includes(from.address);
 const isDomainZelle=!isExactZelle&&zelleDomains.length&&domainMatches(from.domain,zelleDomains);
 if(!isCashApp&&!isExactZelle&&!isDomainZelle)return {skip:true,reason:'Untrusted sender'};

 const method=isCashApp?'cashapp':'zelle';
 const parts=extractBodyParts(message.payload);
 const parsed=isCashApp
  ?parseCashAppReceipt(subject,parts)
  :from.address==='fultonbankzelle@customercenter.net'
   ?parseFultonZelleReceipt(subject,parts)
   :parseGenericZelleReceipt(subject,parts);
 if(parsed.skip)return parsed;

 const auth=verifyGmailAuth(headers,from.domain);
 const internalMs=Number(message.internalDate);
 const receivedAt=Number.isFinite(internalMs)&&internalMs>0?new Date(internalMs).toISOString():new Date().toISOString();
 const rawSha256=createHash('sha256').update(JSON.stringify([message.id,from.address,subject,parsed.amount,parsed.providerTxId,parsed.refs,receivedAt])).digest('hex');
 // Sender, donor, customer, and account-holder names are intentionally never extracted or stored.
 return {
  skip:false,
  gmailMessageId:String(message.id),
  method,
  amount:parsed.amount,
  providerTxId:parsed.providerTxId,
  refs:parsed.refs,
  destination:parsed.destination,
  receivedAt,
  authOk:auth.ok,
  authReason:auth.reason,
  parseIssue:parsed.parseIssue||null,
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

 async function configuredZelleEmails(db){
  const {rows}=await db.query('SELECT config FROM pos_fundraisers');
  const tokens=new Set();
  for(const row of rows){
   const targets=transferTargets(row.config);
   if(targets.zelle&&targets.zelle.includes('@'))tokens.add(targets.zelle.toLowerCase());
  }
  return tokens;
 }

 function destinationMatches(event,zelleEmails){
  if(!event.destination)return true;
  if(event.method==='cashapp')return event.destination==='cash balance';
  if(event.destination.startsWith('acct:')){
   if(!config.zelleAccountLast4)return true;
   return event.destination==='acct:'+config.zelleAccountLast4;
  }
  if(event.destination.includes('@')&&zelleEmails.size){
   return zelleEmails.has(event.destination);
  }
  return true;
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
   const zelleEmails=event.method==='zelle'?await configuredZelleEmails(db):new Set();

   if(!event.authOk){
    matchState='conflict';matchReason=event.authReason||'Email failed authentication';
   }else if(event.parseIssue||!event.amount){
    matchState='unmatched';matchReason=event.parseIssue||'Could not confirm a single payment amount';
   }else if(!destinationMatches(event,zelleEmails)){
    matchState='conflict';matchReason='Payment destination does not match configured TMC account';
   }else if(event.refs.length>1){
    matchState='conflict';matchReason='Multiple checkout references found in email';
   }else if(paymentRef){
    const {rows:[sale]}=await db.query('SELECT * FROM pos_sales WHERE payment_ref=$1 AND sandbox=false FOR UPDATE',[paymentRef]);
    if(!sale){
     matchState='unmatched';matchReason='Checkout reference not found';
    }else if(sale.method!==event.method){
     matchState='conflict';matchReason='Payment method does not match checkout';
    }else if(['paid','partial','refunded'].includes(sale.status)&&event.providerTxId&&sale.reference&&sale.reference.replace(/^#/,'').toLowerCase()===event.providerTxId.toLowerCase()){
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
   const clauses=[...config.cashappSenders,...config.zelleSenders,...config.zelleDomains].map(s=>'from:'+s);
   const query=`(${clauses.join(' OR ')}) -in:spam -in:trash newer_than:7d`;
   let scanned=0,matched=0,unmatched=0,pageToken=null;
   for(let page=0;page<4;page++){
    const params={q:query,maxResults:50,...(pageToken?{pageToken}:{})};
    const list=await request({url:GMAIL_BASE+'/messages',method:'GET',params});
    const messages=list.data?.messages||[];
    if(!messages.length)break;
    const ids=messages.map(m=>String(m.id||'')).filter(Boolean);
    const {rows:known}=await pool.query('SELECT gmail_message_id FROM pos_payment_events WHERE gmail_message_id=ANY($1::text[])',[ids]);
    const seen=new Set(known.map(r=>r.gmail_message_id));
    const unseen=ids.filter(msgId=>!seen.has(msgId));
    // Gmail returns newest messages first; once a page is completely seen, older pages were already processed.
    if(!unseen.length)break;
    for(const msgId of unseen){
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
    pageToken=list.data?.nextPageToken||null;
    if(!pageToken)break;
   }
   return {skipped:false,scanned,matched,unmatched};
  })().finally(()=>{runningPromise=null;});
  return runningPromise;
 }

 return {
  checkAccess,
  scan,
  ingestEvent,
  zelleDomainsConfigured:config.zelleSenders.length>0||config.zelleDomains.length>0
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
 DEFAULT_CASHAPP_SENDERS,
 DEFAULT_ZELLE_SENDERS,
 gmailConfig,
 verifyGmailAuth,
 parsePaymentEmail,
 createGmailMonitor,
 manualMatchEvent,
 dismissEvent
};
