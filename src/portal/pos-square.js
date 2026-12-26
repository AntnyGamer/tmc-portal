'use strict';
const {createHmac}=require('node:crypto');
const {safeEqualText}=require('../process-utils');
const {liveDeployment}=require('./deployment-env');
const {withTransaction}=require('../data/transaction');
const {httpError}=require('../http-error');
const {uniqueConflict,WINDOW_BEFORE_MS,WINDOW_AFTER_MS,CARD_MIN_CENTS,check,findSale,audit,extractPaymentRefs}=require('./pos-store');

const SQUARE_ID=/^[A-Za-z0-9_-]{8,192}$/;
const LOCATION_ID=/^[A-Za-z0-9_-]{4,64}$/;
const APP_ID=/^(sandbox-sq0idb-|sq0idp-|sq0ids-)[A-Za-z0-9_-]{8,120}$/;
const API_VERSION=/^20\d\d-\d\d-\d\d$/;
const DEFAULT_API_VERSION='2026-11-18';
const CARD_SOURCES=new Set(['CARD','WALLET']);

function validUrl(raw,allowLoopbackHttp=false){
 if(!raw)return '';
 const parsed=URL.parse(raw);
 if(!parsed||parsed.username||parsed.password||parsed.hash)return '';
 if(parsed.protocol==='https:')return parsed.href;
 if(allowLoopbackHttp&&parsed.protocol==='http:'&&['localhost','127.0.0.1'].includes(parsed.hostname))return parsed.href;
 return '';
}

function squareConfig(env=process.env,signingKey=env.SESSION_KEY||''){
 const appId=env.SQUARE_APPLICATION_ID?.trim()||'';
 const token=env.SQUARE_ACCESS_TOKEN?.trim()||'';
 const locationId=env.SQUARE_LOCATION_ID?.trim()||'';
 const webhookKey=env.SQUARE_WEBHOOK_SIGNATURE_KEY?.trim()||'';
 if(!APP_ID.test(appId)||!LOCATION_ID.test(locationId)||token.length<16||/\s/.test(token)||
  webhookKey.length<16||/\s/.test(webhookKey)||!signingKey)return null;
 const isSandboxApp=appId.startsWith('sandbox-');
 const liveRequested=env.SQUARE_POS_LIVE==='true';
 // Fail closed so production credentials can never run accidentally outside production main.
 if(!isSandboxApp&&!liveRequested)return null;
 if(isSandboxApp&&liveRequested)return null;
 const live=liveRequested&&!isSandboxApp;
 if(live&&!liveDeployment(env))return null;
 const rawOrigin=env.PUBLIC_BASE_URL?.trim()||'';
 const origin=rawOrigin?URL.parse(rawOrigin):null;
 const safeOrigin=origin&&origin.pathname==='/'&&!origin.search&&!origin.hash&&!origin.username&&!origin.password&&
  (origin.protocol==='https:'||(!live&&origin.protocol==='http:'&&['localhost','127.0.0.1'].includes(origin.hostname)))
  ?origin.origin:'';
 const callbackUrl=validUrl(env.SQUARE_POS_CALLBACK_URL?.trim()||(safeOrigin?safeOrigin+'/pos':''),!live);
 if(live&&!callbackUrl)return null;
 const notificationUrl=validUrl(env.SQUARE_WEBHOOK_NOTIFICATION_URL?.trim()||(safeOrigin?safeOrigin+'/api/pos/square-webhook':''),!live);
 if(!notificationUrl)return null;
 const apiVersion=API_VERSION.test(env.SQUARE_API_VERSION?.trim()||'')?env.SQUARE_API_VERSION.trim():DEFAULT_API_VERSION;
 const merchantId=LOCATION_ID.test(env.SQUARE_MERCHANT_ID?.trim()||'')?env.SQUARE_MERCHANT_ID.trim():null;
 return {
  appId,token,locationId,webhookKey,live,callbackUrl,notificationUrl,apiVersion,merchantId,signingKey,
  apiOrigin:live?'https://connect.squareup.com':'https://connect.squareupsandbox.com'
 };
}

function computeWebhookSignature(webhookKey,notificationUrl,rawBody){
 const bodyText=Buffer.isBuffer(rawBody)?rawBody.toString('utf8'):String(rawBody??'');
 return createHmac('sha256',webhookKey).update(notificationUrl+bodyText,'utf8').digest('base64');
}

function safeNote(sale){
 const cleanTitle=String(sale.title||'TMC Register').replace(/[\u0000-\u001f\u007f;]/g,' ').trim().slice(0,60);
 const tag=sale.payment_ref?` [${sale.payment_ref}]`:'';
 return (`TMC ${cleanTitle}${tag}`).slice(0,120);
}

function createSquare(pool,config,{fetchImpl=globalThis.fetch,now=Date.now}={}){
 const {appId,token,locationId,webhookKey,live,callbackUrl,notificationUrl,apiOrigin,apiVersion,merchantId,signingKey}=config;

 function checkMode(sale){
  check(sale.method==='card'&&sale.provider==='square'&&sale.sandbox===!live,'Card environment does not match this payment.',409);
  if(sale.card_flow==='qr')check(sale.reader===locationId,'Square location changed. Ask a manager to reconcile.',409);
 }

 function stateToken(sale){
  const mac=createHmac('sha256',signingKey)
   .update(`tmc-square-state:${sale.id}:${sale.operator_id}:${sale.sandbox?'sandbox':'live'}:${sale.payment_ref||''}`)
   .digest('base64url').slice(0,24);
  return `${sale.id}.${mac}`;
 }

 function verifyStateToken(sale,candidate){
  return safeEqualText(stateToken(sale),candidate);
 }

 function buildHandoff(sale){
  checkMode(sale);
  if(sale.status!=='pending'||sale.card_flow==='qr')return null;
  if(!live)return {mode:'sandbox',iosUrl:null,androidUrl:null,callbackUrl};
  if(!callbackUrl)return null;
  const note=safeNote(sale),state=stateToken(sale);
  const iosPayload={
   amount_money:{amount:sale.amount,currency_code:'USD'},
   callback_url:callbackUrl,
   client_id:appId,
   version:'1.3',
   notes:note,
   state,
   options:{supported_tender_types:['CREDIT_CARD'],clear_default_fees:true,auto_return:true}
  };
  const enc=encodeURIComponent;
  const androidUrl=[
   'intent:#Intent',
   'action=com.squareup.pos.action.CHARGE',
   'package=com.squareup',
   'S.browser_fallback_url='+enc(callbackUrl),
   'S.com.squareup.pos.WEB_CALLBACK_URI='+enc(callbackUrl),
   'S.com.squareup.pos.CLIENT_ID='+enc(appId),
   'S.com.squareup.pos.API_VERSION=v2.0',
   'i.com.squareup.pos.TOTAL_AMOUNT='+sale.amount,
   'S.com.squareup.pos.CURRENCY_CODE=USD',
   'S.com.squareup.pos.TENDER_TYPES='+enc('com.squareup.pos.TENDER_CARD'),
   'S.com.squareup.pos.NOTE='+enc(note),
   'S.com.squareup.pos.REQUEST_METADATA='+enc(state),
   'l.com.squareup.pos.AUTO_RETURN_TIMEOUT_MS=3200',
   'end'
  ].join(';');
  return {
   mode:'live',
   iosUrl:'square-commerce-v1://payment/create?data='+enc(JSON.stringify(iosPayload)),
   androidUrl,
   callbackUrl
  };
 }

 function parseCallback(payload){
  if(!payload||typeof payload!=='object')return null;
  // iOS Square POS returns a single JSON `data` string.
  if(typeof payload.data==='string'){
   check(payload.data.length<=4096,'Invalid Square callback payload.',400);
   let parsed;
   try{parsed=JSON.parse(payload.data);}catch{check(false,'Invalid Square callback payload.',400);}
   const tx=typeof parsed?.transaction_id==='string'&&SQUARE_ID.test(parsed.transaction_id)?parsed.transaction_id:null;
   return {
    platform:'ios',
    status:typeof parsed?.status==='string'?parsed.status:null,
    transactionId:tx,
    errorCode:typeof parsed?.error_code==='string'?parsed.error_code.slice(0,80):null,
    state:typeof parsed?.state==='string'?parsed.state:null
   };
  }
  // Android Square POS returns com.squareup.pos.* query parameters.
  const errorCode=typeof payload['com.squareup.pos.ERROR_CODE']==='string'?payload['com.squareup.pos.ERROR_CODE'].slice(0,80):null;
  const serverTx=payload['com.squareup.pos.SERVER_TRANSACTION_ID'];
  const state=typeof payload['com.squareup.pos.REQUEST_METADATA']==='string'?payload['com.squareup.pos.REQUEST_METADATA']:null;
  if(errorCode||serverTx||state){
   return {
    platform:'android',
    status:errorCode?'error':'ok',
    transactionId:typeof serverTx==='string'&&SQUARE_ID.test(serverTx)?serverTx:null,
    errorCode,
    state
   };
  }
  return null;
 }

 async function api(method,pathname,body,{allowNotFound=false}={}){
  let response;
  try{
   response=await fetchImpl(apiOrigin+pathname,{
    method,
    headers:{
     'Square-Version':pathname.startsWith('/v2/online-checkout/payment-links')&&apiVersion<DEFAULT_API_VERSION?DEFAULT_API_VERSION:apiVersion,
     'Authorization':'Bearer '+token,
     'Accept':'application/json',
     ...(body===undefined?{}:{'Content-Type':'application/json'})
    },
    body:body===undefined?undefined:JSON.stringify(body),
    signal:AbortSignal.timeout(8000)
   });
  }catch{
   throw httpError('Square could not confirm this action. Check the same payment again before starting another.',503);
  }
  if(allowNotFound&&response.status===404){await response.body?.cancel();return null;}
  let data=null;
  try{data=await response.json();}catch{}
  if(!response.ok){
   const code=data?.errors?.[0]?.code;
   const category=data?.errors?.[0]?.category;
   const err=httpError('Square could not confirm this action. Check the same payment again before starting another.',
    response.status===400||response.status===409?409:503);
   err.squareStatus=response.status;
   err.squareCode=typeof code==='string'?code:null;
   err.squareCategory=typeof category==='string'?category:null;
   throw err;
  }
  return data;
 }

 // The sale is committed before contacting Square. The same immutable ID is
 // reused if the response is lost, and the row lock serializes creation/cancellation.
 async function ensureLink(sale,requestCancel=false){
  checkMode(sale);
  check(sale.card_flow==='qr','This checkout uses Tap to Pay.',409);
  if(requestCancel)await pool.query("UPDATE pos_sales SET square_cancel_requested=true,revision=revision+1 WHERE id=$1 AND status='pending' AND NOT square_cancel_requested",[sale.id]);
  return withTransaction(pool,async db=>{
   const row=await findSale(db,sale.id,null,true);
   checkMode(row);
   if(row.status!=='pending')return row;
   if(row.square_link_id||row.square_cancel_requested&&!requestCancel)return row;
   // A failed initial request can be retried, but do not rely on indefinite retention of Square idempotency keys.
   check(now()-new Date(row.created_at).getTime()<WINDOW_AFTER_MS,'This QR checkout needs manager reconciliation before another payment.',409);
   const result=await api('POST','/v2/online-checkout/payment-links',{
    idempotency_key:row.id,
    order:{location_id:locationId,reference_id:row.payment_ref,line_items:[{
     name:safeNote(row),quantity:'1',base_price_money:{amount:row.amount,currency:'USD'}
    }]},
    checkout_options:{allow_tipping:false,enable_coupon:false,enable_loyalty:false,phone_collection:'OPTIONAL',
     accepted_payment_methods:{apple_pay:true,google_pay:true,cash_app_pay:false,afterpay_clearpay:false,bank_account:false}},
    payment_note:safeNote(row)
   });
   const link=result?.payment_link,url=URL.parse(link?.url||'');
   check(typeof link?.id==='string'&&SQUARE_ID.test(link.id)&&typeof link.order_id==='string'&&SQUARE_ID.test(link.order_id)&&url?.protocol==='https:'&&
    url.hostname===(live?'square.link':'sandbox.square.link')&&!url.port&&!url.username&&!url.password&&!url.hash,
    'Square checkout link could not be verified.',503);
   const order=result?.related_resources?.orders?.find(o=>o.id===link.order_id)||
    (await api('GET','/v2/orders/'+encodeURIComponent(link.order_id)))?.order;
   verifyQrOrder(row,order,link.order_id);
   const {rows:[saved]}=await db.query(
    'UPDATE pos_sales SET square_link_id=$2,square_order_id=$3,square_link_url=$4,revision=revision+1 WHERE id=$1 RETURNING *',
    [row.id,link.id,link.order_id,url.href]);
   await audit(db,saved,null,'Square QR created',link.order_id);
   return saved;
  });
 }

 function verifyQrOrder(sale,order,orderId=sale.square_order_id){
  check(order&&order.id===orderId&&order.location_id===locationId&&order.reference_id===sale.payment_ref&&
   order.total_money?.currency==='USD'&&order.total_money.amount===sale.amount,
   'Square QR order does not match this checkout.',409);
 }

 async function findQrPayment(sale,hintId,searchPayments=false){
  if(!sale.square_order_id)return {order:null,payment:null};
  const order=(await api('GET','/v2/orders/'+encodeURIComponent(sale.square_order_id)))?.order;
  verifyQrOrder(sale,order);
  const tenders=order.tenders||[];
  check(Array.isArray(tenders),'Square returned invalid order tenders.',503);
  const ids=new Set(tenders.filter(t=>SQUARE_ID.test(t.payment_id||'')).map(t=>t.payment_id));
  if(sale.reference)ids.add(sale.reference);
  if(hintId&&SQUARE_ID.test(hintId))ids.add(hintId);
  const payments=new Map();
  for(const pid of ids){
   const payment=(await api('GET','/v2/payments/'+encodeURIComponent(pid)))?.payment;
   check(payment?.id===pid&&payment.order_id===order.id,'Square QR payment belongs to a different order.',409);
   if(!['FAILED','CANCELED'].includes(payment.status))payments.set(pid,payment);
  }
  // Tender IDs can lag or be missing. Manual and background reconciliation
  // also search payments for the exact order, even if its state is still OPEN.
  if(!payments.size&&(searchPayments||order.state==='COMPLETED'||tenders.some(t=>!SQUARE_ID.test(t.payment_id||'')))){
   let cursor;
   for(let page=0;page<5;page++){
    const params=new URLSearchParams({location_id:locationId,begin_time:new Date(new Date(sale.created_at).getTime()-WINDOW_BEFORE_MS).toISOString(),sort_order:'DESC',limit:'100'});
    if(cursor)params.set('cursor',cursor);
    const data=await api('GET','/v2/payments?'+params.toString());
    check(data&&typeof data==='object'&&(Array.isArray(data.payments)||data.payments===undefined&&!data.cursor),'Square returned an incomplete payment list.',503);
    for(const payment of data?.payments||[]){
     if(payment.order_id===order.id&&!['FAILED','CANCELED'].includes(payment.status))payments.set(payment.id,payment);
    }
    cursor=data?.cursor;
    if(!cursor)break;
   }
   check(!cursor,'Square payment search is incomplete. Check again before collecting payment.',503);
  }
  check(payments.size<=1,'Multiple Square payments match this order. Ask a manager to reconcile.',409);
  return {order,payment:payments.values().next().value||null};
 }

 async function cancelQr(sale){
  // Persist the cancellation request before attempting deletion; never display the link again.
  const row=await ensureLink(sale,true);
  if(row.status!=='pending')return row;
  let latest=await sync(row);
  if(latest.status!=='pending')return latest;
  let deleted;
  try{deleted=await api('DELETE','/v2/online-checkout/payment-links/'+encodeURIComponent(row.square_link_id),undefined,{allowNotFound:true});}
  catch(error){
   latest=await sync(await findSale(pool,row.id));
   if(latest.status!=='pending')return latest;
   throw error;
  }
  if(deleted){
   check(deleted.id===row.square_link_id&&(!deleted.cancelled_order_id||deleted.cancelled_order_id===row.square_order_id),
    'Square did not confirm this checkout cancellation.',503);
  }
  latest=await findSale(pool,row.id);
  if(latest.status!=='pending')return latest;
  const {order,payment}=await findQrPayment(latest,null,true);
  if(payment)return sync(latest,payment.id);
  check((!deleted||deleted.cancelled_order_id===row.square_order_id)&&order?.state==='CANCELED','Square has not confirmed cancellation. Check again before collecting another payment.',503);
  const voided=await withTransaction(pool,async db=>{
   const {rows:[updated]}=await db.query(
    "UPDATE pos_sales SET status='void',fee=0,square_link_url=NULL,revision=revision+1 WHERE id=$1 AND status='pending' AND revision=$2 RETURNING *",
    [latest.id,latest.revision]);
   if(updated)await audit(db,updated,null,'Square QR canceled',row.square_order_id);
   return updated;
  });
  if(voided)return voided;
  return sync(await findSale(pool,row.id));
 }

 async function checkAccess(){
  const data=await api('GET','/v2/locations/'+encodeURIComponent(locationId));
  if(data?.location?.id!==locationId)throw Error('Location mismatch');
 }

 function extractFee(payment){
  if(!Array.isArray(payment.processing_fee)||!payment.processing_fee.length)return null;
  let total=0;
  for(const entry of payment.processing_fee){
   const money=entry?.amount_money;
   if(money?.currency!=='USD'||!Number.isSafeInteger(money.amount))return null;
   total+=money.amount;
  }
  return total>=0&&Number.isSafeInteger(total)?total:null;
 }

 function collectRefs(payment,order){
  const sources=[payment?.reference_id,payment?.note,order?.reference_id];
  for(const tender of order?.tenders||[])sources.push(tender?.note);
  for(const item of order?.line_items||[])sources.push(item?.note,item?.name);
  const refs=new Set();
  for(const text of sources)for(const ref of extractPaymentRefs(text))refs.add(ref);
  return [...refs];
 }

 function matchesRef(sale,payment,order,{requirePresent=false,allowMissing=false}={}){
  const refs=collectRefs(payment,order);
  if(!sale.payment_ref)return !requirePresent;
  if(!refs.length)return allowMissing||!requirePresent;
  return refs.length===1&&refs[0]===sale.payment_ref;
 }

 function verifyPayment(sale,payment,order,{requireRef=false,allowMissingRef=false}={}){
  check(payment&&typeof payment.id==='string'&&SQUARE_ID.test(payment.id),'Square payment could not be verified.',409);
  check(payment.location_id===locationId,'Payment belongs to a different Square location.',409);
  check(payment.amount_money?.currency==='USD'&&Number.isSafeInteger(payment.amount_money.amount),
   'Square payment currency or amount is invalid.',409);
  check(payment.amount_money.amount===sale.amount,
   `Square captured a different amount ($${(payment.amount_money.amount/100).toFixed(2)} vs $${(sale.amount/100).toFixed(2)}). Ask a manager to reconcile.`,409);
  check(!sale.reference||payment.id===sale.reference,'A different Square payment is already linked to this checkout.',409);
  check(CARD_SOURCES.has(payment.source_type),'Payment was not completed by card or digital wallet.',409);
  check(matchesRef(sale,payment,order,{requirePresent:requireRef,allowMissing:allowMissingRef}),
   'Square payment reference does not match this checkout.',409);
 }

 async function fetchOrderAndPayment(candidateId){
  if(!candidateId||!SQUARE_ID.test(candidateId))return {order:null,payment:null};
  // Square POS callbacks return transaction_id which is typically an Order ID.
  const orderData=await api('GET','/v2/orders/'+encodeURIComponent(candidateId),undefined,{allowNotFound:true});
  const order=orderData?.order||null;
  if(order){
   check(order.location_id===locationId,'Order belongs to a different Square location.',409);
   const tenders=(order.tenders||[]).filter(t=>CARD_SOURCES.has(t.type)&&typeof t.payment_id==='string'&&SQUARE_ID.test(t.payment_id));
   check(tenders.length<=1,'Order contains multiple card tenders. Ask a manager to reconcile.',409);
   if(tenders.length===1){
    const payData=await api('GET','/v2/payments/'+encodeURIComponent(tenders[0].payment_id));
    return {order,payment:payData?.payment||null};
   }
   return {order,payment:null};
  }
  const payData=await api('GET','/v2/payments/'+encodeURIComponent(candidateId),undefined,{allowNotFound:true});
  const payment=payData?.payment||null;
  if(payment&&typeof payment.order_id==='string'&&SQUARE_ID.test(payment.order_id)){
   const linked=await api('GET','/v2/orders/'+encodeURIComponent(payment.order_id),undefined,{allowNotFound:true});
   return {order:linked?.order||null,payment};
  }
  return {order:null,payment};
 }

 async function eachSquarePage(loadPage,onPage){
  let cursor=null;
  for(let page=0;page<5;page++){
   const data=await loadPage(cursor);
   await onPage(data);
   cursor=data?.cursor||null;
   if(!cursor)break;
  }
 }

 async function recoverByRef(sale){
  if(!sale.payment_ref)return {order:null,payment:null};
  const createdMs=new Date(sale.created_at).getTime();
  const beginTime=new Date(createdMs-WINDOW_BEFORE_MS).toISOString();
  const endTime=new Date(Math.min(now()+WINDOW_BEFORE_MS,createdMs+WINDOW_AFTER_MS)).toISOString();
  const matches=[];
  await eachSquarePage(
   cursor=>{
    const params=new URLSearchParams({location_id:locationId,begin_time:beginTime,end_time:endTime,sort_order:'ASC',limit:'100'});
    if(cursor)params.set('cursor',cursor);
    return api('GET','/v2/payments?'+params.toString());
   },
   data=>{
    for(const payment of data?.payments||[]){
     if(!CARD_SOURCES.has(payment.source_type))continue;
     if(payment.amount_money?.currency!=='USD')continue;
     if(collectRefs(payment,null).includes(sale.payment_ref))matches.push({order:null,payment});
    }
   }
  );
  if(!matches.length){
   await eachSquarePage(
    cursor=>api('POST','/v2/orders/search',{
     location_ids:[locationId],limit:100,...(cursor?{cursor}:{}),
     query:{filter:{date_time_filter:{created_at:{start_at:beginTime,end_at:endTime}},state_filter:{states:['COMPLETED','OPEN']}},sort:{sort_field:'CREATED_AT',sort_order:'ASC'}}
    }),
    async orderSearch=>{
     for(const order of orderSearch?.orders||[]){
      if(!collectRefs(null,order).includes(sale.payment_ref))continue;
      const tender=(order.tenders||[]).find(t=>CARD_SOURCES.has(t.type)&&typeof t.payment_id==='string'&&SQUARE_ID.test(t.payment_id));
      if(!tender)continue;
      const payData=await api('GET','/v2/payments/'+encodeURIComponent(tender.payment_id),undefined,{allowNotFound:true});
      if(payData?.payment)matches.push({order,payment:payData.payment});
     }
    }
   );
  }
  const unique=new Map(matches.map(m=>[m.payment.id,m]));
  const active=[...unique.values()].filter(m=>!['FAILED','CANCELED'].includes(m.payment.status));
  // If an earlier tap declined inside Square POS before a second card succeeded with the same reference,
  // recover the single active/completed payment instead of failing on the declined attempt.
  if(active.length===1)return active[0];
  check(active.length<=1,'Multiple Square payments match this reference. Ask a manager to reconcile.',409);
  const all=[...unique.values()];
  if(all.length){
   all.sort((a,b)=>Date.parse(b.payment.created_at||0)-Date.parse(a.payment.created_at||0));
   return all[0];
  }
  // Fallback when Square POS/Tap to Pay did not echo a reference memo:
  // match only an unambiguous, unclaimed card/wallet payment of the exact amount in a tight 15-minute window.
  const tightEnd=new Date(Math.min(now()+WINDOW_BEFORE_MS,createdMs+15*60_000)).toISOString();
  const {rows:competingSales}=await pool.query(
   `SELECT id FROM pos_sales
    WHERE method='card' AND provider='square' AND sandbox=$1 AND status='pending' AND amount=$2 AND id<>$3
      AND created_at >= $4::timestamptz - interval '15 minutes'
      AND created_at <= $4::timestamptz + interval '15 minutes'
    LIMIT 1`,
   [sale.sandbox,sale.amount,sale.id,sale.created_at]
  );
  if(competingSales.length)return {order:null,payment:null};
  const fallback=[];
  await eachSquarePage(
   cursor=>{
    const params=new URLSearchParams({location_id:locationId,begin_time:beginTime,end_time:tightEnd,sort_order:'ASC',limit:'100'});
    if(cursor)params.set('cursor',cursor);
    return api('GET','/v2/payments?'+params.toString());
   },
   data=>{
    for(const payment of data?.payments||[]){
     if(!CARD_SOURCES.has(payment.source_type))continue;
     if(payment.amount_money?.currency!=='USD'||payment.amount_money.amount!==sale.amount)continue;
     if(['FAILED','CANCELED'].includes(payment.status))continue;
     if(collectRefs(payment,null).length)continue;
     fallback.push({order:null,payment});
    }
   }
  );
  if(fallback.length){
   const ids=fallback.map(m=>m.payment.id.toLowerCase());
   const {rows:claimedRows}=await pool.query(
    "SELECT lower(reference) AS ref FROM pos_sales WHERE method='card' AND sandbox=$1 AND lower(reference)=ANY($2::text[]) AND id<>$3",
    [sale.sandbox,ids,sale.id]
   );
   const claimedSet=new Set(claimedRows.map(r=>r.ref));
   const unclaimed=fallback.filter(m=>!claimedSet.has(m.payment.id.toLowerCase()));
   if(unclaimed.length===1){
    const candidate=unclaimed[0];
    let order=null;
    if(typeof candidate.payment.order_id==='string'&&SQUARE_ID.test(candidate.payment.order_id)){
     const linked=await api('GET','/v2/orders/'+encodeURIComponent(candidate.payment.order_id),undefined,{allowNotFound:true});
     order=linked?.order||null;
    }
    // A hosted QR order must never be matched to a Tap to Pay checkout by amount.
   if(!collectRefs(candidate.payment,order).length&&(!candidate.payment.order_id||order))return {order,payment:candidate.payment,unreferenced:true};
   }
  }
  return {order:null,payment:null};
 }

 async function inspectRefunds(payment,sale){
  let completed=0,pending=false,latestId=sale.refund_id||null,trackedStatus=null;
  const seen=new Set();
  const refundIds=Array.isArray(payment.refund_ids)?payment.refund_ids.slice(0,50):[];
  function ingest(r){
   if(!r||!SQUARE_ID.test(r.id)||seen.has(r.id))return;
   seen.add(r.id);
   check(r.payment_id===payment.id&&r.amount_money?.currency==='USD'&&
    Number.isSafeInteger(r.amount_money.amount)&&r.amount_money.amount>0,
    'Unexpected Square refund currency, amount or reference.',409);
   if(r.status==='COMPLETED')completed+=r.amount_money.amount;
   if(r.status==='PENDING')pending=true;
   if(!['FAILED','REJECTED'].includes(r.status)&&!latestId)latestId=r.id;
   if(sale.refund_id&&r.id===sale.refund_id)trackedStatus=r.status;
  }
  async function loadRefund(id){
   const data=await api('GET','/v2/refunds/'+encodeURIComponent(id),undefined,{allowNotFound:true});
   ingest(data?.refund);
  }
  for(const id of refundIds)await loadRefund(id);
  // A missing result must not prevent a second lookup of the tracked refund.
  if(sale.refund_id&&SQUARE_ID.test(sale.refund_id)&&!seen.has(sale.refund_id))await loadRefund(sale.refund_id);
  const reportedRefunded=payment.refunded_money?.currency==='USD'&&Number.isSafeInteger(payment.refunded_money.amount)
   ?payment.refunded_money.amount:0;
  // Catch refunds initiated in the Square Dashboard if refund_ids lagged behind.
  if(reportedRefunded>completed&&!pending){
   const beginTime=new Date(new Date(payment.created_at||sale.paid_at||sale.created_at).getTime()-3600_000).toISOString();
   await eachSquarePage(
    cursor=>{
     const params=new URLSearchParams({location_id:locationId,begin_time:beginTime,sort_order:'DESC',limit:'100'});
     if(cursor)params.set('cursor',cursor);
     return api('GET','/v2/refunds?'+params.toString());
    },
    list=>{for(const r of list?.refunds||[])if(r.payment_id===payment.id)ingest(r);}
   );
  }
  check(completed<=sale.amount,'Reconcile this refund in Square.',409);
  if(reportedRefunded>completed&&!pending)check(false,'Reconcile this refund in Square.',409);
  let refundKey=sale.refund_key;
  if(completed===sale.amount||pending)refundKey=null;
  if(trackedStatus&&['COMPLETED','FAILED','REJECTED'].includes(trackedStatus))refundKey=null;
  const status=completed===sale.amount?'refunded':pending||refundKey?'refund_pending':completed>0?'partial':'paid';
  return {status,refunded:completed,refundId:latestId,refundKey};
 }

 const referenceConflict=uniqueConflict('That Square payment is already linked to another checkout.');
 function bindReference(sale,payment,orderId){
  return pool.query(
   `UPDATE pos_sales SET reference=$2,square_order_id=COALESCE($3,square_order_id),revision=revision+1
    WHERE id=$1 AND status='pending' AND reference IS NULL`,
   [sale.id,payment.id,orderId||null]
  ).catch(referenceConflict);
 }
 async function sync(sale,hintId=null,{retries=2,searchQr=false}={}){
  checkMode(sale);
  const qr=sale.card_flow==='qr';
  if(sale.status==='void'&&!qr)return sale;
  const lookupId=sale.reference||sale.square_order_id||hintId;
  let found;
  if(qr){
   found=await findQrPayment(sale,hintId,searchQr);
  }else if(lookupId){
   check(SQUARE_ID.test(lookupId),'Enter a valid Square payment or order ID.',400);
   found=await fetchOrderAndPayment(lookupId);
  }else{
   found=await recoverByRef(sale);
  }
  const {order,payment,unreferenced=false}=found;
  if(!payment)return {...sale,ready:live,awaitingSquare:true};
  verifyPayment(sale,payment,order,{requireRef:qr||!lookupId&&!unreferenced,allowMissingRef:unreferenced});
  if(qr)check(payment.order_id===sale.square_order_id&&(!payment.tip_money||payment.tip_money.currency==='USD'&&payment.tip_money.amount===0)&&(!payment.total_money||payment.total_money.currency==='USD'&&payment.total_money.amount===sale.amount),
   'Square QR payment amount or order does not match.',409);
  if(!sale.reference&&!sale.square_order_id&&hintId&&payment.created_at){
   const payMs=Date.parse(payment.created_at);
   const createdMs=new Date(sale.created_at).getTime();
   check(Number.isFinite(payMs)&&payMs>=createdMs-WINDOW_BEFORE_MS&&payMs<=createdMs+WINDOW_AFTER_MS,
    'Square payment timestamp is outside this checkout window.',409);
  }
  // Ensure this Square payment is not already bound to another sale.
  const {rows:[claimed]}=await pool.query(
   "SELECT id FROM pos_sales WHERE method='card' AND sandbox=$1 AND lower(reference)=lower($2) AND id<>$3 LIMIT 1",
   [sale.sandbox,payment.id,sale.id]
  );
  check(!claimed,'That Square payment is already linked to another checkout.',409);
  if(!qr&&payment.order_id){
   const {rows:[linked]}=await pool.query("SELECT id FROM pos_sales WHERE sandbox=$1 AND card_flow='qr' AND square_order_id=$2 AND id<>$3 LIMIT 1",[sale.sandbox,payment.order_id,sale.id]);
   check(!linked,'That Square order belongs to a QR checkout.',409);
   check(order||sale.reference===payment.id||collectRefs(payment,null).includes(sale.payment_ref),
    'Square order could not be verified. Check again.',503);
  }
  let status=sale.status,fee=sale.status==='void'&&qr?null:sale.fee,refunded=sale.refunded,refundId=sale.refund_id,refundKey=sale.refund_key,verification=sale.verification;
  let paidAt=sale.paid_at;
  const orderId=order?.id||(typeof payment.order_id==='string'&&SQUARE_ID.test(payment.order_id)?payment.order_id:sale.square_order_id);
  if(payment.status==='CANCELED'||payment.status==='FAILED'){
   if(sale.status==='pending')status='void';
  }else if(payment.status==='COMPLETED'){
   const nextFee=extractFee(payment);
   if(nextFee!==null)fee=nextFee;
   verification='provider_verified';
   paidAt=sale.paid_at||payment.created_at||new Date(now()).toISOString();
   ({status,refunded,refundId,refundKey}=await inspectRefunds(payment,sale));
  }else{
   // APPROVED or PENDING is not settled yet; never mark paid prematurely.
   if(qr)return {...sale,processing:true};
   if(!sale.reference)await bindReference(sale,payment,orderId);
   return {...sale,reference:payment.id,square_order_id:orderId||null,processing:true};
  }
  const unchanged=sale.reference===payment.id&&sale.square_order_id===(orderId||null)&&
   status===sale.status&&fee===sale.fee&&refunded===sale.refunded&&refundId===sale.refund_id&&
   refundKey===sale.refund_key&&verification===sale.verification;
  if(unchanged)return sale;
  const updated=await withTransaction(pool,async db=>{
   const {rows:[row]}=await db.query(
    `UPDATE pos_sales SET reference=$2,square_order_id=COALESCE($3,square_order_id),status=$4,fee=$5,refunded=$6,
     refund_id=$7,refund_key=$8,verification=$9,paid_at=CASE WHEN $4='void' THEN paid_at ELSE COALESCE(paid_at,$10::timestamptz,now()) END,
     revision=revision+1 WHERE id=$1 AND revision=$11 RETURNING *`,
    [sale.id,payment.id,orderId||null,status,fee,refunded,refundId,refundKey,verification,paidAt,sale.revision]
   );
   if(!row)return null;
   await audit(db,row,null,'Square · '+status,'Fee '+(fee??'pending')+' · returned '+refunded+' cents'+(refundId?' · '+refundId:''));
   return row;
  }).catch(referenceConflict);
  if(updated)return updated;
  check(retries>0,'Payment changed during reconciliation. Check again.',503);
  return sync(await findSale(pool,sale.id),hintId,{retries:retries-1,searchQr});
 }

 async function handleCallback(sale,payload,user){
  checkMode(sale);
  check(sale.card_flow!=='qr','This checkout uses a QR code.',409);
  const parsed=parseCallback(payload);
  check(parsed,'Square callback data is missing or invalid.',400);
  if(!verifyStateToken(sale,parsed.state)){
   await withTransaction(pool,db=>audit(db,sale,user,'Square callback rejected','State verification failed'));
   check(false,'This Square callback could not be verified for this checkout.',409);
  }
  if(parsed.transactionId)return sync(sale,parsed.transactionId);
  const recovered=await sync(sale);
  if(recovered.status!=='pending')return recovered;
  if(parsed.errorCode){
   const canceled=/cancel/i.test(parsed.errorCode);
   return {...recovered,ready:live,declined:!canceled,errorCode:parsed.errorCode};
  }
  return recovered;
 }

 async function refund(sale){
  checkMode(sale);
  check(sale.status==='refund_pending'&&sale.refund_key&&sale.reference,'No refund is in progress.',409);
  sale=await sync(sale);
  if(!sale.refund_key||sale.refunded>=sale.amount)return sale;
  let result;
  try{
   result=await api('POST','/v2/refunds',{
    idempotency_key:sale.refund_key,
    payment_id:sale.reference,
    amount_money:{amount:sale.amount-sale.refunded,currency:'USD'},
    reason:'TMC Register refund'
   });
  }catch(error){
   if(error.squareStatus===400||error.squareCategory==='INVALID_REQUEST_ERROR'){
    const latest=await sync(await findSale(pool,sale.id));
    if(latest.refunded>sale.refunded||latest.status==='refunded'||!latest.refund_key)return latest;
    await withTransaction(pool,async db=>{
     const {rows:[reset]}=await db.query(
      `UPDATE pos_sales SET status=CASE WHEN refunded>0 THEN 'partial' ELSE 'paid' END,
       refund_key=NULL,revision=revision+1 WHERE id=$1 AND refund_key=$2 AND revision=$3 RETURNING *`,
      [sale.id,sale.refund_key,latest.revision]
     );
     if(reset)await audit(db,reset,null,'Refund rejected',error.squareCode||'Check Square');
    });
   }
   throw error;
  }
  const refundObj=result?.refund;
  if(refundObj?.id&&SQUARE_ID.test(refundObj.id)){
   // Always record the latest submitted refund ID so a second partial refund cannot track an older completed refund.
   await pool.query(
    'UPDATE pos_sales SET refund_id=$2,revision=revision+1 WHERE id=$1 AND refund_key=$3',
    [sale.id,refundObj.id,sale.refund_key]
   );
  }
  return sync(await findSale(pool,sale.id));
 }

 async function cancel(sale){
  checkMode(sale);
  check(sale.status==='pending','Payment is no longer pending.',409);
  if(sale.card_flow==='qr')return cancelQr(sale);
  // Always verify Square before voiding so a completed tap is never erased.
  const latest=await sync(sale);
  if(latest.status!=='pending')return latest;
  if(latest.reference){
   await api('POST','/v2/payments/'+encodeURIComponent(latest.reference)+'/cancel');
   return sync(await findSale(pool,sale.id));
  }
  const updated=await withTransaction(pool,async db=>{
   const {rows:[row]}=await db.query(
    "UPDATE pos_sales SET status='void',fee=0,revision=revision+1 WHERE id=$1 AND status='pending' AND revision=$2 RETURNING *",
    [sale.id,latest.revision]
   );
   if(row)await audit(db,row,null,'Canceled before payment','No completed Square payment found');
   return row;
  });
  return updated||findSale(pool,sale.id);
 }

 async function simulate(sale){
  checkMode(sale);
  check(sale.card_flow!=='qr','Complete the test payment on the Square checkout page.',409);
  check(!live&&sale.sandbox&&sale.status==='pending','Sandbox payments only.',403);
  if(sale.reference)return sync(sale);
  const created=await api('POST','/v2/payments',{
   idempotency_key:'tmc-sim-'+sale.id,
   source_id:'cnon:card-nonce-ok',
   location_id:locationId,
   amount_money:{amount:sale.amount,currency:'USD'},
   reference_id:sale.payment_ref||sale.id,
   note:safeNote(sale),
   autocomplete:true
  });
  const payment=created?.payment;
  check(payment?.id&&SQUARE_ID.test(payment.id),'Sandbox payment could not be created.',503);
  await bindReference(sale,payment,payment.order_id);
  return sync(await findSale(pool,sale.id));
 }

 async function reconcileOpen(limit=10){
  const {rows}=await pool.query(
   `SELECT * FROM pos_sales
    WHERE method='card' AND provider='square' AND sandbox=$1
      AND ((created_at>=now()-interval '14 days' AND (status IN ('pending','refund_pending') OR (status IN ('paid','partial') AND fee IS NULL)))
        OR (card_flow='qr' AND (status='pending' AND square_link_id IS NOT NULL OR status='void' AND EXISTS (
          SELECT 1 FROM pos_audit a WHERE a.sale=pos_sales.id AND a.action='Square QR canceled' AND a.recorded_at>=now()-interval '1 day'))))
    ORDER BY (status='void'),created_at DESC LIMIT $2`,
   [!live,limit]
  );
  let checked=0,updated=0,errors=0;
  for(const sale of rows){
   checked++;
   try{
    const next=await (sale.status==='pending'&&sale.card_flow==='qr'&&sale.square_cancel_requested?cancelQr(sale):sync(sale,null,{searchQr:sale.card_flow==='qr'&&['pending','void'].includes(sale.status)}));
    if(next.revision!==sale.revision)updated++;
   }catch{errors++;}
  }
  return {checked,updated,errors};
 }

 async function webhook(req,res,initDb){
  const signature=req.get('x-square-hmacsha256-signature');
  const expected=computeWebhookSignature(webhookKey,notificationUrl,req.body);
  if(!safeEqualText(signature,expected))return res.sendStatus(400);
  let event;
  try{event=JSON.parse(Buffer.isBuffer(req.body)?req.body.toString('utf8'):String(req.body||''));}
  catch{return res.sendStatus(400);}
  if(merchantId&&event?.merchant_id&&event.merchant_id!==merchantId)return res.sendStatus(400);
  const obj=event?.data?.object||{};
  const paymentObj=obj.payment||null;
  const refundObj=obj.refund||null;
  const orderObj=obj.order||null;
  const paymentId=paymentObj?.id||refundObj?.payment_id||null;
  const orderId=paymentObj?.order_id||refundObj?.order_id||orderObj?.id||obj.order_updated?.order_id||null;
  const refs=collectRefs(paymentObj,orderObj);
  if(paymentId||orderId||refs.length){
   await initDb();
   const validId=value=>typeof value==='string'&&SQUARE_ID.test(value)?value:null;
   const hint=validId(paymentId);
   // Preserve the lookup priority when an event contains several identifiers.
   const {rows:[sale]}=await pool.query(
    `SELECT * FROM pos_sales WHERE method='card' AND provider='square' AND sandbox=$1
      AND (reference=$2 OR square_order_id=$3 OR payment_ref=$4)
     ORDER BY CASE WHEN reference=$2 THEN 0 WHEN square_order_id=$3 THEN 1 ELSE 2 END LIMIT 1`,
    [!live,hint,validId(orderId),refs.length===1?refs[0]:null]
   );
   if(sale){
    try{await sync(sale,hint,{searchQr:!hint&&sale.card_flow==='qr'});}
    catch(err){if(err?.status===503)return res.sendStatus(503);}
   }
  }
  return res.sendStatus(200);
 }

 return {checkMode,checkAccess,ensureLink,buildHandoff,parseCallback,handleCallback,sync,cancel,refund,simulate,reconcileOpen,webhook};
}

async function squareRequest(work){
 try{return await work();}
 catch(error){
  if(error?.status&&Number.isInteger(error.status))throw error;
  throw httpError('Square could not confirm this action. Check the same payment again before starting another.',503);
 }
}

module.exports={CARD_MIN_CENTS,squareConfig,computeWebhookSignature,createSquare,squareRequest};
