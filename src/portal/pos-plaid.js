'use strict';
const {createHash}=require('node:crypto');
const {withTransaction}=require('../data/transaction');
const {liveDeployment}=require('./deployment-env');
const {WINDOW_BEFORE_MS,audit,extractPaymentRefs}=require('./pos-store');

const PLAID_HOSTS=Object.freeze({
 production:'https://production.plaid.com',
 sandbox:'https://sandbox.plaid.com'
});
const PLAID_DEPOSIT_AFTER_MS=72*60*60_000;
const MAX_SYNC_PAGES=10;

function cleanToken(raw){
 const value=String(raw??'').trim();
 return value&&!/[\s\x00-\x1f]/.test(value)?value:'';
}

function plaidConfig(env=process.env){
 const plaidEnv=String(env.PLAID_ENV||'production').trim().toLowerCase();
 if(!Object.hasOwn(PLAID_HOSTS,plaidEnv))return null;
 if(plaidEnv==='production'&&!liveDeployment(env))return null;
 const clientId=cleanToken(env.PLAID_CLIENT_ID);
 const secret=cleanToken(env.PLAID_SECRET);
 const accessToken=cleanToken(env.PLAID_ACCESS_TOKEN);
 if(!clientId||!secret||!accessToken)return null;
 const accountId=cleanToken(env.PLAID_ACCOUNT_ID)||null;
 const itemKey=createHash('sha256').update(`${plaidEnv}:${accountId||'all'}`).digest('hex').slice(0,24);
 return {env:plaidEnv,baseUrl:PLAID_HOSTS[plaidEnv],clientId,secret,accessToken,accountId,itemKey};
}

function classifyDeposit(tx,accountId,nowMs){
 if(!tx||typeof tx.transaction_id!=='string'||tx.transaction_id.length<4||tx.transaction_id.length>160)return null;
 if(tx.pending===true||!Number.isFinite(tx.amount)||tx.amount>=0)return null;
 if(accountId&&tx.account_id!==accountId)return null;
 if(tx.iso_currency_code&&String(tx.iso_currency_code).toUpperCase()!=='USD')return null;
 const amount=Math.round(-tx.amount*100);
 if(!Number.isSafeInteger(amount)||amount<1||amount>99999999)return null;
 // Scan descriptions only in memory to detect payment type and TMC checkout refs; discard all names/descriptions immediately.
 const text=[tx.original_description,tx.name,tx.merchant_name].filter(v=>typeof v==='string').join('\n');
 const refs=extractPaymentRefs(text);
 const isGoFundMe=/\bgofundme\b|\bgfm\b/i.test(text);
 const isZelle=/\bzelle\b/i.test(text);
 const method=isGoFundMe?'gofundme':isZelle?'zelle':refs.length?'zelle':null;
 if(!method)return null;
 const timestamp=tx.authorized_datetime||tx.datetime;
 const dateOnly=!timestamp&&/^\d{4}-\d{2}-\d{2}$/.test(String(tx.date||''));
 const receivedAt=timestamp&&Number.isFinite(Date.parse(timestamp))
  ?new Date(timestamp).toISOString()
  :dateOnly?`${tx.date}T23:59:59Z`:new Date(nowMs).toISOString();
 const providerTxId='PLAID-'+tx.transaction_id;
 const rawSha256=createHash('sha256').update(JSON.stringify([tx.transaction_id,method,amount,refs,receivedAt])).digest('hex');
 return {
  eventId:'plaid:'+tx.transaction_id,
  method,amount,providerTxId,refs,receivedAt,dateOnly,rawSha256
 };
}

function createPlaidMonitor(pool,config,{fetchImpl=fetch,now=Date.now}={}){
 let runningPromise=null;
 let lastSyncAt=0;

 async function post(path,body={}){
  const response=await fetchImpl(config.baseUrl+path,{
   method:'POST',
   headers:{
    'Content-Type':'application/json',
    'Plaid-Client-Id':config.clientId,
    'Plaid-Secret':config.secret
   },
   body:JSON.stringify({...body,access_token:config.accessToken}),
   signal:AbortSignal.timeout(10000)
  });
  const data=await response.json().catch(()=>({}));
  if(!response.ok){
   const plaidCode=typeof data?.error_code==='string'?data.error_code:null;
   throw Object.assign(Error('Plaid request failed'+(plaidCode?': '+plaidCode:'')),{status:503,plaidCode});
  }
  return data;
 }

 async function checkAccess(){
  await post('/item/get');
 }

 async function matchDeposit(db,deposit,paymentRef){
  const unmatched=matchReason=>({matchState:'unmatched',matchReason,matchedSale:null});
  const conflict=matchReason=>({matchState:'conflict',matchReason,matchedSale:null});
  if(deposit.method==='gofundme')return unmatched('GoFundMe deposit via Plaid; reconcile manually');
  if(deposit.refs.length>1)return conflict('Multiple checkout references in bank deposit');
  if(!paymentRef){
   const {rows:unreconciled}=await db.query(
    `SELECT id FROM pos_sales
     WHERE sandbox=false AND method='zelle' AND status IN ('paid','partial','refunded')
       AND reconciled_at IS NULL AND amount=$1
       AND paid_at >= $2::timestamptz - interval '7 days'
       AND paid_at <= $2::timestamptz + interval '1 day'
     LIMIT 2`,
    [deposit.amount,deposit.receivedAt]
   );
   if(unreconciled.length===1)return unmatched('Bank deposit matches 1 unreconciled Zelle sale; confirm manually');
   if(unreconciled.length>1)return unmatched('Multiple unreconciled Zelle sales match this amount');
   return unmatched('Bank deposit missing checkout reference; reconcile manually');
  }
  const {rows:[sale]}=await db.query('SELECT * FROM pos_sales WHERE payment_ref=$1 AND sandbox=false FOR UPDATE',[paymentRef]);
  if(!sale)return unmatched('Checkout reference not found for bank deposit');
  if(sale.method!=='zelle')return conflict('Bank deposit method does not match checkout');
  if(['paid','partial','refunded'].includes(sale.status)){
   if(sale.amount!==deposit.amount)return conflict('Bank deposit amount does not match checkout');
   if(!sale.reconciled_at){
    await db.query('UPDATE pos_sales SET reconciled_at=now(),revision=revision+1 WHERE id=$1',[sale.id]);
    await audit(db,sale,null,'Statement reconciled',`Plaid bank deposit · ${deposit.amount} cents · ${deposit.providerTxId}`,'Plaid monitor');
   }
   const {rows:[linked]}=await db.query('SELECT id FROM pos_payment_events WHERE matched_sale=$1 LIMIT 1',[sale.id]);
   return {matchState:'reconciled',matchReason:'Bank deposit reconciled via Plaid',matchedSale:linked?null:sale.id};
  }
  if(sale.status!=='awaiting_transfer')return conflict('Reference already used on another transaction');
  if(sale.amount!==deposit.amount)return conflict('Bank deposit amount does not match checkout');
  const elapsed=new Date(deposit.receivedAt)-new Date(sale.created_at);
  if(!Number.isFinite(elapsed)||elapsed< -WINDOW_BEFORE_MS||elapsed>PLAID_DEPOSIT_AFTER_MS){
   return conflict('Bank deposit date is outside the checkout window');
  }
  const {rows:[linked]}=await db.query('SELECT id FROM pos_payment_events WHERE matched_sale=$1 LIMIT 1',[sale.id]);
  if(linked)return conflict('Checkout already matched to another notification');
  const {rows:[dup]}=await db.query(
   "SELECT id FROM pos_sales WHERE method='zelle' AND sandbox=false AND lower(reference)=lower($1) AND status<>'void' AND id<>$2 LIMIT 1",
   [deposit.providerTxId,sale.id]
  );
  if(dup)return conflict('Bank deposit ID already linked to another sale');
  const {rows:[updated]}=await db.query(
   `UPDATE pos_sales SET status='paid',verification='provider_verified',paid_at=$2,reference=$3,reconciled_at=now(),revision=revision+1
    WHERE id=$1 AND status='awaiting_transfer' RETURNING *`,
   [sale.id,deposit.receivedAt,deposit.providerTxId]
  );
  if(!updated)return unmatched('Manual confirmation required');
  await audit(db,updated,null,'Payment verified (Plaid)',
   `zelle · ${deposit.amount} cents · ${paymentRef} · ${deposit.providerTxId}`,'Plaid monitor');
  return {matchState:'matched',matchReason:'Verified by Fulton Bank deposit via Plaid',matchedSale:updated.id};
 }

 async function ingestDeposit(deposit){
  return withTransaction(pool,async db=>{
   const {rows:[existing]}=await db.query('SELECT id FROM pos_payment_events WHERE gmail_message_id=$1',[deposit.eventId]);
   if(existing)return {outcome:'duplicate'};
   const {rows:[dupTx]}=await db.query(
    'SELECT id FROM pos_payment_events WHERE method=$1 AND lower(provider_tx_id)=lower($2) LIMIT 1',
    [deposit.method,deposit.providerTxId]
   );
   if(dupTx){
    await db.query(
     `INSERT INTO pos_payment_events(gmail_message_id,method,amount,provider_tx_id,payment_ref,destination,received_at,auth_ok,match_state,match_reason,raw_sha256)
      VALUES($1,$2,$3,NULL,$4,$5,$6,true,'ignored','Duplicate Plaid transaction ID',$7) ON CONFLICT DO NOTHING`,
     [deposit.eventId,deposit.method,deposit.amount,deposit.refs.length===1?deposit.refs[0]:null,config.accountId?'acct:plaid':null,deposit.receivedAt,deposit.rawSha256]
    );
    return {outcome:'duplicate_tx'};
   }
   const paymentRef=deposit.refs.length===1?deposit.refs[0]:null;
   const {matchState,matchReason,matchedSale}=await matchDeposit(db,deposit,paymentRef);
   await db.query(
    `INSERT INTO pos_payment_events(gmail_message_id,method,amount,provider_tx_id,payment_ref,destination,received_at,auth_ok,match_state,matched_sale,match_reason,raw_sha256)
     VALUES($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
    [deposit.eventId,deposit.method,deposit.amount,deposit.providerTxId,paymentRef,config.accountId?'acct:plaid':null,deposit.receivedAt,matchState,matchedSale,matchReason,deposit.rawSha256]
   );
   return {outcome:matchState,matchedSale};
  });
 }

 async function fetchUpdates(originalCursor){
  let cursor=originalCursor,restarted=false;
  for(let attempt=0;attempt<2;attempt++){
   const added=[];
   try{
    let hasMore=true,pages=0;
    while(hasMore&&pages<MAX_SYNC_PAGES){
     const data=await post('/transactions/sync',{count:100,...(cursor?{cursor}:{})});
     for(const tx of [...(data.added||[]),...(data.modified||[])])added.push(tx);
     cursor=typeof data.next_cursor==='string'?data.next_cursor:cursor;
     hasMore=data.has_more===true;
     pages++;
    }
    return {added,nextCursor:cursor,truncated:hasMore};
   }catch(error){
    if(error.plaidCode==='TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION'&&!restarted){
     cursor=originalCursor;
     restarted=true;
     continue;
    }
    throw error;
   }
  }
  return {added:[],nextCursor:originalCursor,truncated:true};
 }

 async function sync({force=false}={}){
  if(runningPromise)return runningPromise;
  const cooldown=force?5000:30_000;
  if(now()-lastSyncAt<cooldown)return {skipped:true,scanned:0,matched:0,reconciled:0,unmatched:0};
  lastSyncAt=now();
  runningPromise=(async()=>{
   const {rows:[state]}=await pool.query('SELECT cursor FROM pos_plaid_state WHERE item_key=$1',[config.itemKey]);
   const originalCursor=state?.cursor||null;
   const {added,nextCursor,truncated}=await fetchUpdates(originalCursor);
   let scanned=0,matched=0,reconciled=0,unmatched=0;
   const seen=new Set();
   for(const tx of added){
    const deposit=classifyDeposit(tx,config.accountId,now());
    if(!deposit||seen.has(deposit.eventId))continue;
    seen.add(deposit.eventId);
    scanned++;
    const result=await ingestDeposit(deposit);
    if(result.outcome==='matched')matched++;
    else if(result.outcome==='reconciled')reconciled++;
    else if(result.outcome==='unmatched'||result.outcome==='conflict')unmatched++;
   }
   if(nextCursor){
    await pool.query(
     `INSERT INTO pos_plaid_state(item_key,cursor,updated_at) VALUES($1,$2,now())
      ON CONFLICT(item_key) DO UPDATE SET cursor=EXCLUDED.cursor,updated_at=now()`,
     [config.itemKey,nextCursor]
    );
   }
   return {skipped:false,scanned,matched,reconciled,unmatched,truncated};
  })().finally(()=>{runningPromise=null;});
  return runningPromise;
 }

 return {checkAccess,sync,env:config.env};
}

module.exports={plaidConfig,classifyDeposit,createPlaidMonitor};
