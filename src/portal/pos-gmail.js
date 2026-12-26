'use strict';
const {createHash}=require('node:crypto');
const {createGoogleOwnerClient,OWNER_EMAIL,parseAuthorizedUser}=require('../data/google-auth');
const {withTransaction}=require('../data/transaction');
const {WINDOW_BEFORE_MS,WINDOW_AFTER_MS,check,audit,extractPaymentRefs,transferTargets}=require('./pos-store');

const GMAIL_BASE='https://gmail.googleapis.com/gmail/v1/users/me';
const MAX_BODY_BYTES=200*1024;

// Verified from genuine incoming notification emails in themoralcoalition@gmail.com:
// - Cash App currently sends from cash@square.com and states future notifications will move to noreply@notifications.cash.app.
// - Fulton Bank Business Zelle sends from fultonbankzelle@customercenter.net (shared Fiserv/CashEdge domain: match exact address, not all of customercenter.net).
const DEFAULT_CASHAPP_SENDERS=Object.freeze(['cash@square.com','noreply@notifications.cash.app']);
const DEFAULT_ZELLE_SENDERS=Object.freeze(['fultonbankzelle@customercenter.net']);
const DEFAULT_GOFUNDME_SENDERS=Object.freeze(['support@gofundme.com','support@messages.gofundme.com','no-reply@gofundme.com','noreply@gofundme.com']);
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
 try{credentials=parseAuthorizedUser(credentialJson);}catch{return null;}
 if(!credentials)return null;
 const extraZelleSenders=parseList(env.GOOGLE_GMAIL_ZELLE_SENDERS,EMAIL_PATTERN);
 const zelleDomains=parseList(env.GOOGLE_GMAIL_ZELLE_DOMAINS,DOMAIN_PATTERN);
 const rawLast4=String(env.GOOGLE_GMAIL_ZELLE_ACCOUNT_LAST4||'').trim();
 const zelleAccountLast4=/^\d{3,6}$/.test(rawLast4)?rawLast4:null;
 const extraGoFundMeSenders=parseList(env.GOOGLE_GMAIL_GOFUNDME_SENDERS,EMAIL_PATTERN)
  .filter(addr=>!addr.endsWith('@marketing.gofundme.com')&&!/(?:^|\.)marketing\./i.test(addr.slice(addr.lastIndexOf('@')+1)));
 const gofundmeEnabled=env.GOOGLE_GMAIL_GOFUNDME_ENABLED==='true'||extraGoFundMeSenders.length>0;
 return {
  credentialJson,
  credentials,
  cashappSenders:DEFAULT_CASHAPP_SENDERS,
  zelleSenders:[...new Set([...DEFAULT_ZELLE_SENDERS,...extraZelleSenders])],
  zelleDomains,
  zelleAccountLast4,
  gofundmeEnabled,
  gofundmeSenders:gofundmeEnabled?[...new Set([...DEFAULT_GOFUNDME_SENDERS,...extraGoFundMeSenders])]:[]
 };
}

function headerValues(headers,name){
 const lower=name.toLowerCase();
 return (headers||[]).filter(h=>String(h?.name||'').toLowerCase()===lower).map(h=>String(h?.value||''));
}

function singleEmailAddress(raw){
 // Strip display names completely — never read, store, or match personal names.
 const matches=allEmailAddresses(raw);
 if(matches.length!==1||!EMAIL_PATTERN.test(matches[0]))return null;
 const addr=matches[0];
 return {address:addr,domain:addr.slice(addr.lastIndexOf('@')+1)};
}

function allEmailAddresses(raw){
 return [...String(raw||'').matchAll(/(?:<([^<>\s]+@[^<>\s]+)>|([^\s<>,;"']+@[^\s<>,;"']+))/g)]
  .map(m=>(m[1]||m[2]).trim().toLowerCase());
}

function domainsAligned(a,b,{exact=false}={}){
 if(!a||!b)return false;
 return exact?a===b:a===b||a.endsWith('.'+b)||b.endsWith('.'+a);
}

// Gmail can identify a DKIM signer by header.d, header.i or both.
const authFields={
 dmarc:[/\bheader\.from=([a-z0-9.-]+)/],
 dkim:[/\bheader\.d=([a-z0-9.-]+)/,/\bheader\.i=([^\s;]+)/],
 spf:[/\bsmtp\.mailfrom=([^\s;]+)/]
};

function verifyGmailAuth(headers,senderDomain,{exactDomain=false}={}){
 // Trust only Gmail's own Authentication-Results header (authserv-id mx.google.com).
 const results=headerValues(headers,'Authentication-Results').filter(v=>/^\s*mx\.google\.com(?:\s*;|\s|$)/i.test(v));
 if(!results.length)return {ok:false,reason:'Missing Gmail authentication results'};
 const aligned=new Set();
 for(const header of results){
  for(const part of header.split(';').slice(1)){
   const text=part.trim().toLowerCase();
   const method=/^(dmarc|dkim|spf)=pass\b/.exec(text)?.[1];
   if(!method)continue;
   for(const field of authFields[method]){
    const value=field.exec(text)?.[1]||'';
    const domain=value.slice(value.lastIndexOf('@')+1);
    if(domainsAligned(senderDomain,domain,{exact:exactDomain}))aligned.add(method);
   }
  }
 }
 if(aligned.has('dmarc')||(aligned.has('dkim')&&aligned.has('spf')))return {ok:true,reason:null};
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

function receipt(amount,txPattern,section,destination,refText=section){
 const providerTxId=normalizeTxId(txPattern.exec(section)?.[1]);
 return {skip:false,amount,providerTxId,refs:extractPaymentRefs(refText),destination};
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
 const txPattern=/\btransaction\s+number\s*\|?\s*#?([A-Z0-9][A-Z0-9-]{4,39})\b/i;
 // Cash App payment emails do not include $cashtag (only display name, which we never read).
 // Confirm deposited-to-balance phrase without storing personal names.
 const destination=/\bdeposited\s+to\s*\|?\s*cash\s+balance\b/i.test(section)?'cash balance':null;
 return receipt(amount,txPattern,section,destination,section+'\n'+fullPlain);
}

function parseZelleReceipt(subject,parts,{fulton=false}={}){
 const rawBody=parts.html||parts.plain;
 const combined=(subject+'\n'+rawBody).slice(0,MAX_BODY_BYTES);
 const section=(fulton?rawBody:combined).split(/\bsincerely,/i)[0]||(fulton?rawBody:combined);
 if(fulton){
  // Verified Fulton Bank Business Zelle incoming payment format (Email ID: ZEL913, HTML-only):
  if(!/^we deposited your payment$/i.test(subject.trim()))return {skip:true,reason:'Not a Zelle deposited payment email'};
  if(!rawBody||!/\bemail\s+id:\s*zel913\b/i.test(rawBody)||!/we have successfully deposited the zelle/i.test(rawBody)){
   return {skip:true,reason:'Not a verified Zelle deposit template (ZEL913)'};
  }
  if(/\b(?:failed|declined|cancel(?:l?ed)|returned|reversed|pending)\b/i.test(section)){
   return {skip:true,reason:'Non-completed Zelle notification'};
  }
 }else{
  // Fallback only for explicitly configured additional bank domains via GOOGLE_GMAIL_ZELLE_DOMAINS.
  if(/\b(?:you sent|payment sent|failed|declined|cancel(?:l?ed)|returned|reversed|pending|requested|enrolled|verification code|profile has changed)\b/i.test(subject)){
   return {skip:true,reason:'Not a confirmed incoming Zelle notification'};
  }
  if(!/\b(?:sent you|received|deposited)\b/i.test(combined)||!/\$[0-9]/.test(combined)){
   return {skip:true,reason:'Not a confirmed incoming Zelle payment'};
  }
 }
 const txPattern=fulton
  ?/\bconfirmation\s+number\s*\|?\s*([A-Z0-9][A-Z0-9-]{4,39})\b/i
  :/\b(?:confirmation|transaction|reference)\s*(?:number|num|no\.?|id|code|#)\s*\|?\s*[:#]?\s*([A-Z0-9][A-Z0-9-]{4,39})\b/i;
 const amount=centsFromTokens(section,/\bamount\s*\|?\s*:?\s*\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/gi)
  ??(fulton?null:centsFromTokens(subject,/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/g))
  ??centsFromTokens(section,fulton?/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)\.([0-9]{2})(?![0-9.])/g:/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/g);
 let destination=null;
 if(fulton){
  // Extract only the masked account suffix (never personal/account-holder names).
  const toRow=/\bto\s*\|\s*([^\n]+)/i.exec(section)?.[1]||'';
  const last4=/#{3,}(\d{3,6})\b/.exec(toRow)?.[1]||null;
  destination=last4?'acct:'+last4:null;
 }else{
  const emailMatch=/\b(?:to|into|enrolled(?:\s+email)?)\s*[:|]?\s*([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i.exec(section)?.[1];
  destination=emailMatch?emailMatch.toLowerCase():null;
 }
 // Scan receipt section for TMC-XXXXXXXX in case the bank includes a memo field on memoed transfers.
 return receipt(amount,txPattern,section,destination);
}

function parseGoFundMeReceipt(subject,parts){
 // Opt-in fail-closed parser: real GoFundMe donation receipts have not yet been inspected in themoralcoalition@gmail.com.
 // Ignore marketing digests, account/security alerts, and non-donation notices; never extract donor names.
 const cleanSubject=subject.trim();
 if(/\b(?:year in review|looked like|newsletter|digest|tips|ideas|verify|verification|password|sign[- ]?in|security|bank|payout|withdrawal|transfer initiated|goal reached|comment|update|invite|team)\b/i.test(cleanSubject)){
  return {skip:true,reason:'Not a GoFundMe donation receipt'};
 }
 if(!/\b(?:donat(?:ed|ion)|raised|contribution|gave)\b/i.test(cleanSubject)){
  return {skip:true,reason:'Not a GoFundMe donation notification'};
 }
 const rawBody=parts.html||parts.plain;
 if(!rawBody)return {skip:true,reason:'Empty GoFundMe notification body'};
 const amount=centsFromTokens(cleanSubject,/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/g)
  ??centsFromTokens(rawBody,/\b(?:donation|amount|total|gave|donated)\b[^$\n]{0,30}\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)(?:\.([0-9]{2}))?(?![0-9.])/gi)
  ??centsFromTokens(rawBody,/\$([0-9]{1,3}(?:,[0-9]{3})*|[0-9]+)\.([0-9]{2})(?![0-9.])/g);
 const txPattern=/\b(?:donation|confirmation|receipt|transaction|reference)\s*(?:id|number|no\.?|code|#)\s*[:|#]?\s*([A-Z0-9][A-Z0-9-]{4,39})\b/i;
 return receipt(amount,txPattern,rawBody,null,cleanSubject+'\n'+rawBody);
}

function parsePaymentEmail(message,{cashappSenders=DEFAULT_CASHAPP_SENDERS,zelleSenders=DEFAULT_ZELLE_SENDERS,zelleDomains=[],gofundmeEnabled=false,gofundmeSenders=[]}={}){
 const labels=message?.labelIds||[];
 if(labels.includes('SPAM')||labels.includes('TRASH'))return {skip:true,reason:'Spam or trash'};
 const headers=message?.payload?.headers||[];
 const subject=headerValues(headers,'Subject')[0]||'';
 if(/^\s*(?:re|fwd|fw)\s*:/i.test(subject)||headerValues(headers,'In-Reply-To').length||headerValues(headers,'References').length){
  return {skip:true,reason:'Reply or forwarded message'};
 }
 const delivered=[...headerValues(headers,'Delivered-To'),...headerValues(headers,'To')].flatMap(allEmailAddresses);
 if(!delivered.includes(OWNER_EMAIL))return {skip:true,reason:'Not delivered to portal mailbox'};
 const fromHeaders=headerValues(headers,'From');
 const from=fromHeaders.length===1?singleEmailAddress(fromHeaders[0]):null;
 if(!from)return {skip:true,reason:'Invalid sender header'};

 const isCashApp=cashappSenders.includes(from.address);
 const isExactZelle=zelleSenders.includes(from.address);
 const isDomainZelle=!isExactZelle&&zelleDomains.length&&domainMatches(from.domain,zelleDomains);
 const isGoFundMe=gofundmeEnabled&&!/(?:^|\.)marketing\./i.test(from.domain)&&gofundmeSenders.includes(from.address);
 if(!isCashApp&&!isExactZelle&&!isDomainZelle&&!isGoFundMe)return {skip:true,reason:'Untrusted sender'};

 const method=isCashApp?'cashapp':isGoFundMe?'gofundme':'zelle';
 const parts=extractBodyParts(message.payload);
 const parsed=isCashApp
  ?parseCashAppReceipt(subject,parts)
  :isGoFundMe?parseGoFundMeReceipt(subject,parts)
  :parseZelleReceipt(subject,parts,{fulton:from.address==='fultonbankzelle@customercenter.net'});
 if(parsed.skip)return parsed;

 const auth=verifyGmailAuth(headers,from.domain,{exactDomain:isExactZelle});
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
 const ownerClient=createGoogleOwnerClient({
  credentialJson:config.credentialJson,timeoutMs:8000,
  verifyIdentity:async client=>{
   const profile=await client.request({url:GMAIL_BASE+'/profile',method:'GET',timeout:8000,retry:false});
   if(String(profile.data?.emailAddress||'').toLowerCase()!==OWNER_EMAIL)throw Error('Wrong mailbox');
  }
 });
 let runningPromise=null;
 let lastScanAt=0;

 async function request(options){
  if(providedRequest)return providedRequest(options);
  return ownerClient.request(options);
 }

 async function checkAccess(){
  if(!providedRequest)return ownerClient.verify({force:true});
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

 async function matchTransfer(db,event,paymentRef){
  const conflict=matchReason=>({matchState:'conflict',matchReason});
  const unmatched=matchReason=>({matchState:'unmatched',matchReason});
  if(!event.authOk)return conflict(event.authReason||'Email failed authentication');
  if(event.method==='gofundme')return unmatched('GoFundMe email detected; format pending live sample verification (confirm manually)');
  if(event.parseIssue||!event.amount)return unmatched(event.parseIssue||'Could not confirm a single payment amount');
  const emails=event.method==='zelle'?await configuredZelleEmails(db):new Set();
  if(!destinationMatches(event,emails))return conflict('Payment destination does not match configured TMC account');
  if(event.refs.length>1)return conflict('Multiple checkout references found in email');
  if(!paymentRef){
   if(event.method==='cashapp'||event.method==='zelle'){
    // Auto-match by authenticated email, method, exact amount, and time window only when unambiguous.
    const {rows:openCandidates}=await db.query(
     `SELECT s.* FROM pos_sales s
      WHERE s.sandbox=false AND s.method=$1 AND s.status='awaiting_transfer' AND s.amount=$2
        AND s.created_at <= $3::timestamptz + interval '2 minutes'
        AND s.created_at >= $3::timestamptz - interval '24 hours'
        AND NOT EXISTS(SELECT 1 FROM pos_payment_events e WHERE e.matched_sale=s.id)
      ORDER BY s.id LIMIT 2 FOR UPDATE OF s`,
     [event.method,event.amount,event.receivedAt]
    );
    if(openCandidates.length>1)return unmatched('Multiple open checkouts match this amount; review manually');
    const {rows:competingEvents}=await db.query(
     `SELECT id FROM pos_payment_events
      WHERE method=$1 AND amount=$2 AND match_state IN ('unmatched','conflict')
        AND received_at >= $3::timestamptz - interval '24 hours'
        AND received_at <= $3::timestamptz + interval '2 minutes'
      LIMIT 1`,
     [event.method,event.amount,event.receivedAt]
    );
    if(competingEvents.length)return unmatched('Multiple notifications match this amount; review manually');
    const {rows:paidCandidates}=await db.query(
     `SELECT s.* FROM pos_sales s
      WHERE s.sandbox=false AND s.method=$1 AND s.status IN ('paid','partial','refunded')
        AND s.reconciled_at IS NULL AND s.amount=$2
        AND s.created_at <= $3::timestamptz + interval '2 minutes'
        AND s.created_at >= $3::timestamptz - interval '24 hours'
        AND s.paid_at >= $3::timestamptz - interval '24 hours'
        AND (s.reference IS NULL OR ($4::text IS NOT NULL AND lower(replace(s.reference,'#',''))=lower($4)))
        AND NOT EXISTS(SELECT 1 FROM pos_payment_events e WHERE e.matched_sale=s.id)
      ORDER BY s.id LIMIT 2 FOR UPDATE OF s`,
     [event.method,event.amount,event.receivedAt,event.providerTxId||null]
    );
    if((openCandidates.length===1&&paidCandidates.length>0)||paidCandidates.length>1){
     return unmatched('Multiple payments match this amount; review manually');
    }
    if(openCandidates.length===1){
     const sale=openCandidates[0];
     const reference=event.providerTxId||('EMAIL-'+(sale.payment_ref||event.gmailMessageId.slice(0,12)));
     const {rows:[duplicate]}=await db.query(
      "SELECT id FROM pos_sales WHERE method=$1 AND sandbox=false AND lower(reference)=lower($2) AND status<>'void' AND id<>$3 LIMIT 1",
      [event.method,reference,sale.id]
     );
     if(duplicate)return conflict('Transaction ID already linked to another sale');
     const {rows:[updated]}=await db.query(
      `UPDATE pos_sales SET status='paid',verification='email_detected',paid_at=$2,reference=$3,revision=revision+1
       WHERE id=$1 AND status='awaiting_transfer' RETURNING *`,
      [sale.id,event.receivedAt,reference]
     );
     if(!updated)return unmatched('Manual confirmation required');
     await audit(db,updated,null,'Payment detected (email)',
      `${event.method} · ${event.amount} cents · matched by method, amount & time${event.providerTxId?' · '+event.providerTxId:''}`,'Gmail monitor');
     return {matchState:'matched',matchReason:'Matched by authenticated email, method, amount, and time',matchedSale:updated.id};
    }
    if(paidCandidates.length===1){
     const sale=paidCandidates[0];
     if(event.providerTxId){
      const {rows:[duplicate]}=await db.query(
       "SELECT id FROM pos_sales WHERE method=$1 AND sandbox=false AND lower(reference)=lower($2) AND status<>'void' AND id<>$3 LIMIT 1",
       [event.method,event.providerTxId,sale.id]
      );
      if(duplicate)return conflict('Transaction ID already linked to another sale');
     }
     await db.query(
      `UPDATE pos_sales SET reference=COALESCE(reference,$2),reconciled_at=now(),revision=revision+1 WHERE id=$1`,
      [sale.id,event.providerTxId||null]
     );
     await audit(db,sale,null,'Statement reconciled',
      `${event.method} · ${event.amount} cents · email reconciled${event.providerTxId?' · '+event.providerTxId:''}`,'Gmail monitor');
     return {matchState:'reconciled',matchReason:'Reconciled with recorded payment by method, amount, and time',matchedSale:sale.id};
    }
   }
   return unmatched('No matching open checkout');
  }

  const {rows:[sale]}=await db.query('SELECT * FROM pos_sales WHERE payment_ref=$1 AND sandbox=false FOR UPDATE',[paymentRef]);
  if(!sale)return unmatched('Checkout reference not found');
  if(sale.method!==event.method)return conflict('Payment method does not match checkout');
  if(['paid','partial','refunded'].includes(sale.status)&&event.providerTxId&&
     sale.reference?.replace(/^#/,'').toLowerCase()===event.providerTxId.toLowerCase()){
   return {matchState:'reconciled',matchReason:'Already confirmed manually with same transaction ID',matchedSale:sale.id};
  }
  if(sale.status!=='awaiting_transfer')return conflict('Reference already used on another transaction');
  if(sale.amount!==event.amount)return conflict('Amount does not match checkout');
  const elapsed=new Date(event.receivedAt)-new Date(sale.created_at);
  if(!Number.isFinite(elapsed)||elapsed< -WINDOW_BEFORE_MS||elapsed>WINDOW_AFTER_MS)
   return conflict('Email timestamp is outside the checkout window');
  const {rows:[matched]}=await db.query('SELECT id FROM pos_payment_events WHERE matched_sale=$1 LIMIT 1',[sale.id]);
  if(matched)return conflict('Checkout already matched to another notification');
  const reference=event.providerTxId||('EMAIL-'+paymentRef);
  const {rows:[duplicate]}=await db.query(
   "SELECT id FROM pos_sales WHERE method=$1 AND sandbox=false AND lower(reference)=lower($2) AND status<>'void' AND id<>$3 LIMIT 1",
   [event.method,reference,sale.id]
  );
  if(duplicate)return conflict('Transaction ID already linked to another sale');
  const {rows:[updated]}=await db.query(
   `UPDATE pos_sales SET status='paid',verification='email_detected',paid_at=$2,reference=$3,revision=revision+1
    WHERE id=$1 AND status='awaiting_transfer' RETURNING *`,
   [sale.id,event.receivedAt,reference]
  );
  if(!updated)return unmatched('Manual confirmation required');
  await audit(db,updated,null,'Payment detected (email)',
   `${event.method} · ${event.amount} cents · ${paymentRef}${event.providerTxId?' · '+event.providerTxId:''}`,'Gmail monitor');
  return {matchState:'matched',matchReason:'Matched by authenticated email, reference, amount, and time',matchedSale:updated.id};
 }

 async function ingestEvent(event){
  return withTransaction(pool,async db=>{
   const {rows:[existing]}=await db.query('SELECT id FROM pos_payment_events WHERE gmail_message_id=$1',[event.gmailMessageId]);
   if(existing)return {outcome:'duplicate'};
   if(event.authOk&&event.providerTxId){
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
   const {matchState,matchReason,matchedSale=null}=await matchTransfer(db,event,paymentRef);
   await db.query(
    `INSERT INTO pos_payment_events(gmail_message_id,method,amount,provider_tx_id,payment_ref,destination,received_at,auth_ok,match_state,matched_sale,match_reason,raw_sha256)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) ON CONFLICT DO NOTHING`,
    [event.gmailMessageId,event.method,event.amount,event.authOk?event.providerTxId:null,paymentRef,event.destination,event.receivedAt,event.authOk,matchState,matchedSale,matchReason,event.rawSha256]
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
   const clauses=[...config.cashappSenders,...config.zelleSenders,...config.zelleDomains,...(config.gofundmeEnabled?config.gofundmeSenders:[])].map(s=>'from:'+s);
   const query=`(${clauses.join(' OR ')})${config.gofundmeEnabled?' -from:marketing.gofundme.com':''} -in:spam -in:trash newer_than:7d`;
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
    // Check subsequent bounded pages too so a transiently failed older message is retried.
    if(!unseen.length){
     pageToken=list.data?.nextPageToken||null;
     if(!pageToken)break;
     continue;
    }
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
  zelleDomainsConfigured:config.zelleSenders.length>0||config.zelleDomains.length>0,
  gofundmeEnabled:Boolean(config.gofundmeEnabled)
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
 DEFAULT_GOFUNDME_SENDERS,
 gmailConfig,
 verifyGmailAuth,
 parsePaymentEmail,
 createGmailMonitor,
 manualMatchEvent,
 dismissEvent
};
