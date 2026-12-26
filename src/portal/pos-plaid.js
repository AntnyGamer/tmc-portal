'use strict';
const {createHash}=require('node:crypto');
const {withTransaction}=require('../data/transaction');
const {liveDeployment}=require('./deployment-env');
const {check,id:validUuid,field,audit,extractPaymentRefs}=require('./pos-store');

const PLAID_HOSTS=Object.freeze({
 production:'https://production.plaid.com',
 sandbox:'https://sandbox.plaid.com'
});
const MAX_SYNC_PAGES=10;
const DEPOSIT_DAY_BEFORE=1;
const DEPOSIT_DAY_AFTER=5;

const CATEGORY_LABELS=Object.freeze({
 INCOME:'Income',
 TRANSFER_IN:'Transfer',
 TRANSFER_OUT:'Transfer',
 LOAN_PAYMENTS:'Loan payment',
 BANK_FEES:'Bank fee',
 ENTERTAINMENT:'Events',
 FOOD_AND_DRINK:'Food & events',
 GENERAL_MERCHANDISE:'Supplies',
 HOME_IMPROVEMENT:'Supplies',
 MEDICAL:'Health',
 PERSONAL_CARE:'Personal care',
 GENERAL_SERVICES:'Services',
 GOVERNMENT_AND_NON_PROFIT:'Nonprofit & gov',
 TRANSPORTATION:'Travel',
 TRAVEL:'Travel',
 RENT_AND_UTILITIES:'Utilities & rent'
});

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

function toCents(amount){
 if(!Number.isFinite(amount))return null;
 const value=Math.round(amount*100);
 return Number.isSafeInteger(value)&&Math.abs(value)<=99999999?value:null;
}

function etDay(value){
 return new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));
}

function dayDiff(fromDay,toDay){
 return Math.round((Date.parse(toDay+'T00:00:00Z')-Date.parse(fromDay+'T00:00:00Z'))/86400_000);
}

function cleanMerchant(raw){
 const cleaned=String(raw||'')
  .replace(/[\x00-\x1f\x7f]/g,' ')
  .replace(/\b(?:\d[ -]*){5,}\b/g,'')
  .replace(/\s+/g,' ')
  .trim()
  .slice(0,60);
 return cleaned;
}

function accountMeta(account){
 const rawLabel=[account.name,account.official_name].filter(v=>typeof v==='string'&&v.trim()).join(' ');
 const isBusiness=/\bbusiness|commercial|nonprofit|coalition|tmc\b/i.test(rawLabel);
 const subtype=typeof account.subtype==='string'?account.subtype.slice(0,40):'checking';
 const baseName=cleanMerchant(account.name)||(subtype==='savings'?'Savings account':'Checking account');
 const mask=typeof account.mask==='string'&&/^\d{2,6}$/.test(account.mask)?account.mask:null;
 const currency=typeof account.balances?.iso_currency_code==='string'?account.balances.iso_currency_code.toUpperCase().slice(0,8):null;
 return {
  accountId:String(account.account_id),
  label:(isBusiness&&!/business/i.test(baseName)?'Business '+baseName:baseName).slice(0,80),
  subtype,
  mask,
  currency,
  availableCents:typeof account.balances?.available==='number'?Math.round(account.balances.available*100):null,
  currentCents:typeof account.balances?.current==='number'?Math.round(account.balances.current*100):null,
  isBusinessHint:isBusiness
 };
}

function classifyDeposit(tx,accountId,nowMs){
 if(!tx||typeof tx.transaction_id!=='string'||tx.transaction_id.length<4||tx.transaction_id.length>160)return null;
 if(tx.pending===true||!Number.isFinite(tx.amount)||tx.amount>=0)return null;
 if(accountId&&tx.account_id!==accountId)return null;
 if(tx.iso_currency_code&&String(tx.iso_currency_code).toUpperCase()!=='USD')return null;
 const amount=toCents(-tx.amount);
 if(!amount||amount<1)return null;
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
  method,amount,providerTxId,refs,receivedAt,dateOnly,
  txDate:/^\d{4}-\d{2}-\d{2}$/.test(String(tx.date||''))?tx.date:etDay(receivedAt),
  rawSha256
 };
}

function classifyBankTransaction(tx,nowMs){
 if(!tx||typeof tx.transaction_id!=='string'||tx.transaction_id.length<4||tx.transaction_id.length>160)return null;
 if(typeof tx.account_id!=='string'||!tx.account_id)return null;
 if(tx.iso_currency_code&&String(tx.iso_currency_code).toUpperCase()!=='USD')return null;
 // In Plaid checking accounts, negative amount = money in (deposit), positive amount = money out (expense).
 const signed=toCents(-tx.amount);
 if(!signed)return null;
 const text=[tx.original_description,tx.name,tx.merchant_name].filter(v=>typeof v==='string').join('\n');
 const refs=extractPaymentRefs(text);
 const primary=String(tx.personal_finance_category?.primary||'').toUpperCase();
 const isGoFundMe=/\bgofundme\b|\bgfm\b/i.test(text);
 const isZelle=/\bzelle\b/i.test(text);
 const isCashApp=/\bcash\s*app\b/i.test(text);
 const isSquare=/\bsquare\b|\bsq\s*\*|\bsquareup\b/i.test(text);
 const method=isGoFundMe?'gofundme':isZelle?'zelle':isCashApp?'cashapp':isSquare?'square':'bank';
 const isInflow=signed>0;
 const isExplicitTransfer=method==='bank'&&(primary==='TRANSFER_IN'||primary==='TRANSFER_OUT')&&
  /\b(?:internal|online|account)\s+transfer\b|\bxfer\b|\bfrom\s+chk|\bto\s+chk/i.test(text);
 const kind=isExplicitTransfer?'transfer':isInflow?'income':'expense';
 const category=primary==='BANK_FEES'?'Bank fee'
  :method==='gofundme'?'Fundraising'
  :method==='square'?'Card payout'
  :(method==='zelle'||method==='cashapp')?(isInflow?'Donation / transfer':'Transfer')
  :(CATEGORY_LABELS[primary]||(isInflow?'Deposit':'Other'));
 // Never store P2P sender/counterparty names or account digit sequences.
 let label;
 if(method==='zelle')label=isInflow?'Zelle deposit':'Zelle payment';
 else if(method==='cashapp')label=isInflow?'Cash App deposit':'Cash App transfer';
 else if(method==='gofundme')label=isInflow?'GoFundMe payout':'GoFundMe charge';
 else if(method==='square')label=isInflow?'Square deposit':'Square charge';
 else if(kind==='transfer')label=isInflow?'Internal transfer in':'Internal transfer out';
 else label=cleanMerchant(tx.merchant_name)||(isInflow?category+' deposit':category+' expense');
 const txDate=/^\d{4}-\d{2}-\d{2}$/.test(String(tx.date||''))?tx.date:etDay(nowMs);
 const rawSha256=createHash('sha256').update(JSON.stringify([tx.transaction_id,tx.account_id,txDate,signed,method,kind,refs])).digest('hex');
 return {
  id:tx.transaction_id,
  accountId:tx.account_id,
  txDate,
  amount:signed,
  pending:tx.pending===true,
  kind,
  method,
  category:category.slice(0,40),
  label:label.slice(0,120),
  refs,
  rawSha256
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

 async function syncAccounts(){
  const data=await post('/accounts/balance/get');
  const accounts=(data.accounts||[])
   .filter(a=>a&&typeof a.account_id==='string'&&a.type==='depository')
   .filter(a=>!config.accountId||a.account_id===config.accountId)
   .map(accountMeta);
  const autoIncludeSingle=!config.accountId&&accounts.length===1;
  const saved=[];
  for(const acct of accounts){
   const defaultInclude=Boolean(config.accountId?acct.accountId===config.accountId:autoIncludeSingle);
   const {rows:[row]}=await pool.query(
    `INSERT INTO pos_plaid_accounts(account_id,item_key,label,subtype,mask,currency,available_cents,current_cents,included,is_business_hint,balance_updated_at,updated_at)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now(),now())
     ON CONFLICT(account_id) DO UPDATE SET
      item_key=EXCLUDED.item_key,label=EXCLUDED.label,subtype=EXCLUDED.subtype,mask=EXCLUDED.mask,
      currency=EXCLUDED.currency,available_cents=EXCLUDED.available_cents,current_cents=EXCLUDED.current_cents,
      is_business_hint=EXCLUDED.is_business_hint,balance_updated_at=now(),updated_at=now(),
      included=CASE WHEN $11::boolean THEN true ELSE pos_plaid_accounts.included END
     RETURNING *`,
    [acct.accountId,config.itemKey,acct.label,acct.subtype,acct.mask,acct.currency,acct.availableCents,acct.currentCents,defaultInclude,acct.isBusinessHint,Boolean(config.accountId)]
   );
   saved.push(row);
  }
  return saved;
 }

 async function setAccountIncluded(accountId,included){
  check(!config.accountId,'Account selection is fixed by server configuration.',409);
  check(typeof accountId==='string'&&accountId.length>=4&&accountId.length<=120,'Invalid bank account ID.');
  check(typeof included==='boolean','Invalid account setting.');
  return withTransaction(pool,async db=>{
   const {rows:[updated]}=await db.query(
    'UPDATE pos_plaid_accounts SET included=$2,updated_at=now() WHERE account_id=$1 AND item_key=$3 RETURNING *',
    [accountId,included,config.itemKey]
   );
   check(updated,'Bank account not found.',404);
   // Clear saved cursor when enabling an account so its historical transactions backfill on next sync.
   if(included)await db.query('DELETE FROM pos_plaid_state WHERE item_key=$1',[config.itemKey]);
   return updated;
  });
 }

 async function matchDeposit(db,deposit,paymentRef,{ambiguousBatch=false}={}){
  const unmatched=matchReason=>({matchState:'unmatched',matchReason,matchedSale:null,fundraiser:null});
  const conflict=matchReason=>({matchState:'conflict',matchReason,matchedSale:null,fundraiser:null});
  if(deposit.method==='gofundme')return unmatched('GoFundMe payout via Plaid; review manually');
  if(deposit.refs.length>1)return conflict('Multiple checkout references in bank deposit');
  if(!paymentRef){
   if(ambiguousBatch)return unmatched('Multiple Zelle deposits match this amount; review manually');
   const rawTxId=deposit.providerTxId.replace(/^PLAID-/,'');
   const {rows:competing}=await db.query(
    `SELECT id FROM pos_bank_transactions
     WHERE method='zelle' AND amount=$1 AND matched_sale IS NULL AND review_state='needs_review'
       AND id<>$2 AND abs(tx_date-$3::date)<=3
     LIMIT 1`,
    [deposit.amount,rawTxId,deposit.txDate]
   );
   if(competing.length)return unmatched('Multiple Zelle deposits match this amount; review manually');
   const {rows:openCandidates}=await db.query(
    `SELECT s.* FROM pos_sales s
     WHERE s.sandbox=false AND s.method='zelle' AND s.status='awaiting_transfer' AND s.amount=$1
       AND NOT EXISTS(SELECT 1 FROM pos_payment_events e WHERE e.matched_sale=s.id)
       AND NOT EXISTS(SELECT 1 FROM pos_bank_transactions t WHERE t.matched_sale=s.id)
     ORDER BY s.created_at DESC,s.id LIMIT 5 FOR UPDATE OF s`,
    [deposit.amount]
   );
   const openInWindow=openCandidates.filter(sale=>deposit.dateOnly
    ?(()=>{const d=dayDiff(etDay(sale.created_at),deposit.txDate);return d>=-DEPOSIT_DAY_BEFORE&&d<=DEPOSIT_DAY_AFTER;})()
    :(()=>{const e=new Date(deposit.receivedAt)-new Date(sale.created_at);return Number.isFinite(e)&&e>=-2*60_000&&e<=72*60*60_000;})());
   const {rows:unreconciled}=await db.query(
    `SELECT s.* FROM pos_sales s
     WHERE s.sandbox=false AND s.method='zelle' AND s.status IN ('paid','partial','refunded')
       AND s.reconciled_at IS NULL AND s.amount=$1
       AND s.paid_at >= $2::timestamptz - interval '7 days'
       AND s.paid_at <= $2::timestamptz + interval '1 day'
       AND NOT EXISTS(SELECT 1 FROM pos_bank_transactions t WHERE t.matched_sale=s.id)
     ORDER BY s.id LIMIT 2 FOR UPDATE OF s`,
    [deposit.amount,deposit.receivedAt]
   );
   if(openInWindow.length>1||(openInWindow.length===1&&unreconciled.length>0)||unreconciled.length>1){
    return unmatched('Multiple Zelle payments match this amount; review manually');
   }
   if(openInWindow.length===1){
    const sale=openInWindow[0];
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
     `zelle · ${deposit.amount} cents · matched by method, amount & date · ${deposit.providerTxId}`,'Plaid monitor');
    return {matchState:'matched',matchReason:'Verified by Fulton Bank deposit via Plaid',matchedSale:updated.id,fundraiser:updated.fundraiser,saleId:updated.id};
   }
   if(unreconciled.length===1){
    const sale=unreconciled[0];
    if(!sale.reference){
     const {rows:[dup]}=await db.query(
      "SELECT id FROM pos_sales WHERE method='zelle' AND sandbox=false AND lower(reference)=lower($1) AND status<>'void' AND id<>$2 LIMIT 1",
      [deposit.providerTxId,sale.id]
     );
     if(dup)return conflict('Bank deposit ID already linked to another sale');
    }
    await db.query('UPDATE pos_sales SET reference=COALESCE(reference,$2),reconciled_at=now(),revision=revision+1 WHERE id=$1',[sale.id,deposit.providerTxId]);
    await audit(db,sale,null,'Statement reconciled',`Plaid bank deposit · ${deposit.amount} cents · ${deposit.providerTxId}`,'Plaid monitor');
    const {rows:[linked]}=await db.query('SELECT id FROM pos_payment_events WHERE matched_sale=$1 LIMIT 1',[sale.id]);
    return {matchState:'reconciled',matchReason:'Bank deposit reconciled via Plaid',matchedSale:linked?null:sale.id,fundraiser:sale.fundraiser,saleId:sale.id};
   }
   return unmatched('No matching Zelle register payment; review manually');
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
   return {matchState:'reconciled',matchReason:'Bank deposit reconciled via Plaid',matchedSale:linked?null:sale.id,fundraiser:sale.fundraiser,saleId:sale.id};
  }
  if(sale.status!=='awaiting_transfer')return conflict('Reference already used on another transaction');
  if(sale.amount!==deposit.amount)return conflict('Bank deposit amount does not match checkout');
  const validWindow=deposit.dateOnly
   ?(()=>{const d=dayDiff(etDay(sale.created_at),deposit.txDate);return d>=-DEPOSIT_DAY_BEFORE&&d<=DEPOSIT_DAY_AFTER;})()
   :(()=>{const e=new Date(deposit.receivedAt)-new Date(sale.created_at);return Number.isFinite(e)&&e>=-2*60_000&&e<=72*60*60_000;})();
  if(!validWindow)return conflict('Bank deposit date is outside the checkout window');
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
  return {matchState:'matched',matchReason:'Verified by Fulton Bank deposit via Plaid',matchedSale:updated.id,fundraiser:updated.fundraiser,saleId:updated.id};
 }

 async function ingestDeposit(deposit,options){
  return withTransaction(pool,async db=>{
   const {rows:[existing]}=await db.query('SELECT id,match_state,matched_sale FROM pos_payment_events WHERE gmail_message_id=$1',[deposit.eventId]);
   if(existing)return {outcome:'duplicate',saleId:existing.matched_sale,fundraiser:null};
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
    return {outcome:'duplicate_tx',saleId:null,fundraiser:null};
   }
   const paymentRef=deposit.refs.length===1?deposit.refs[0]:null;
   const {matchState,matchReason,matchedSale,fundraiser=null,saleId=matchedSale}=await matchDeposit(db,deposit,paymentRef,options);
   await db.query(
    `INSERT INTO pos_payment_events(gmail_message_id,method,amount,provider_tx_id,payment_ref,destination,received_at,auth_ok,match_state,matched_sale,match_reason,raw_sha256)
     VALUES($1,$2,$3,$4,$5,$6,$7,true,$8,$9,$10,$11) ON CONFLICT DO NOTHING`,
    [deposit.eventId,deposit.method,deposit.amount,deposit.providerTxId,paymentRef,config.accountId?'acct:plaid':null,deposit.receivedAt,matchState,matchedSale,matchReason,deposit.rawSha256]
   );
   return {outcome:matchState,matchedSale,saleId,fundraiser};
  });
 }

 async function upsertBankTx(tx,link){
  const defaultState=link?.saleId?'matched':(tx.kind==='income'&&!tx.pending?'needs_review':'reviewed');
  const note=link?.outcome==='reconciled'?'Matched to existing register payment':null;
  await pool.query(
   `INSERT INTO pos_bank_transactions(id,account_id,tx_date,amount,pending,kind,method,category,label,payment_ref,matched_sale,fundraiser,review_state,review_note,raw_sha256,updated_at)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,now())
    ON CONFLICT(id) DO UPDATE SET
     tx_date=EXCLUDED.tx_date,amount=EXCLUDED.amount,pending=EXCLUDED.pending,
     category=EXCLUDED.category,label=EXCLUDED.label,payment_ref=COALESCE(pos_bank_transactions.payment_ref,EXCLUDED.payment_ref),
     matched_sale=COALESCE(pos_bank_transactions.matched_sale,EXCLUDED.matched_sale),
     fundraiser=COALESCE(pos_bank_transactions.fundraiser,EXCLUDED.fundraiser),
     review_state=CASE
      WHEN pos_bank_transactions.matched_sale IS NOT NULL OR EXCLUDED.matched_sale IS NOT NULL THEN 'matched'
      WHEN pos_bank_transactions.resolved_at IS NOT NULL THEN pos_bank_transactions.review_state
      WHEN pos_bank_transactions.pending AND NOT EXCLUDED.pending AND EXCLUDED.kind='income' THEN 'needs_review'
      ELSE pos_bank_transactions.review_state END,
     review_note=COALESCE(pos_bank_transactions.review_note,EXCLUDED.review_note),
     updated_at=now()`,
   [tx.id,tx.accountId,tx.txDate,tx.amount,tx.pending,tx.kind,tx.method,tx.category,tx.label,
    tx.refs.length===1?tx.refs[0]:null,link?.saleId||null,link?.fundraiser||null,defaultState,note,tx.rawSha256]
  );
 }

 async function pairInternalTransfers(){
  // Pair equal-and-opposite unlinked bank moves across distinct included TMC accounts within 3 days.
  await pool.query(`
   WITH pairs AS (
    SELECT a.id AS id_a,b.id AS id_b
    FROM pos_bank_transactions a
    JOIN pos_bank_transactions b ON a.id<b.id AND a.account_id<>b.account_id AND a.amount=-b.amount
     AND abs(a.tx_date-b.tx_date)<=3
    JOIN pos_plaid_accounts pa ON pa.account_id=a.account_id AND pa.included
    JOIN pos_plaid_accounts pb ON pb.account_id=b.account_id AND pb.included
    WHERE a.method='bank' AND b.method='bank'
      AND a.matched_sale IS NULL AND b.matched_sale IS NULL
      AND a.resolved_at IS NULL AND b.resolved_at IS NULL
      AND a.kind<>'transfer' AND b.kind<>'transfer'
   )
   UPDATE pos_bank_transactions t SET kind='transfer',category='Transfer',
    review_state='reviewed',review_note=COALESCE(review_note,'Matched internal transfer'),updated_at=now()
   FROM pairs p WHERE t.id IN (p.id_a,p.id_b)
  `);
 }

 async function fetchUpdates(originalCursor){
  let cursor=originalCursor,restarted=false;
  for(let attempt=0;attempt<2;attempt++){
   const added=[],removed=[];
   try{
    let hasMore=true,pages=0;
    while(hasMore&&pages<MAX_SYNC_PAGES){
     const data=await post('/transactions/sync',{count:100,...(cursor?{cursor}:{})});
     for(const tx of [...(data.added||[]),...(data.modified||[])])added.push(tx);
     for(const r of data.removed||[])if(typeof r?.transaction_id==='string')removed.push(r.transaction_id);
     cursor=typeof data.next_cursor==='string'?data.next_cursor:cursor;
     hasMore=data.has_more===true;
     pages++;
    }
    return {added,removed,nextCursor:cursor,truncated:hasMore};
   }catch(error){
    if(error.plaidCode==='TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION'&&!restarted){
     cursor=originalCursor;
     restarted=true;
     continue;
    }
    throw error;
   }
  }
  return {added:[],removed:[],nextCursor:originalCursor,truncated:true};
 }

 async function sync({force=false}={}){
  if(runningPromise)return runningPromise;
  const cooldown=force?5000:30_000;
  if(now()-lastSyncAt<cooldown)return {skipped:true,scanned:0,matched:0,reconciled:0,unmatched:0};
  lastSyncAt=now();
  runningPromise=(async()=>{
   const accounts=await syncAccounts();
   const includedIds=new Set(accounts.filter(a=>a.included).map(a=>a.account_id));
   if(!includedIds.size){
    return {skipped:false,needsAccountSelection:accounts.length>0,scanned:0,matched:0,reconciled:0,unmatched:0,truncated:false};
   }
   const {rows:[state]}=await pool.query('SELECT cursor FROM pos_plaid_state WHERE item_key=$1',[config.itemKey]);
   const originalCursor=state?.cursor||null;
   const {added,removed,nextCursor,truncated}=await fetchUpdates(originalCursor);
   let scanned=0,matched=0,reconciled=0,unmatched=0;
   const seen=new Set(),prepared=[];
   const zelleAmountCounts=new Map();
   for(const raw of added){
    if(!raw||typeof raw.transaction_id!=='string'||seen.has(raw.transaction_id))continue;
    if(!includedIds.has(raw.account_id))continue;
    seen.add(raw.transaction_id);
    const bankTx=classifyBankTransaction(raw,now());
    const deposit=classifyDeposit(raw,config.accountId,now());
    if(deposit&&deposit.method==='zelle'&&!deposit.refs.length){
     zelleAmountCounts.set(deposit.amount,(zelleAmountCounts.get(deposit.amount)||0)+1);
    }
    prepared.push({bankTx,deposit});
   }
   for(const {bankTx,deposit} of prepared){
    let link=null;
    if(deposit){
     scanned++;
     const ambiguousBatch=deposit.method==='zelle'&&!deposit.refs.length&&(zelleAmountCounts.get(deposit.amount)||0)>1;
     link=await ingestDeposit(deposit,{ambiguousBatch});
     if(link.outcome==='matched')matched++;
     else if(link.outcome==='reconciled')reconciled++;
     else if(link.outcome==='unmatched'||link.outcome==='conflict')unmatched++;
    }
    if(bankTx)await upsertBankTx(bankTx,link);
   }
   if(removed.length){
    await pool.query(
     `UPDATE pos_bank_transactions SET review_state='ignored',review_note=COALESCE(review_note,'Removed by bank'),updated_at=now()
      WHERE id=ANY($1::text[]) AND pending=true AND matched_sale IS NULL AND resolved_at IS NULL`,
     [removed]
    );
   }
   await pairInternalTransfers();
   if(nextCursor){
    await pool.query(
     `INSERT INTO pos_plaid_state(item_key,cursor,updated_at) VALUES($1,$2,now())
      ON CONFLICT(item_key) DO UPDATE SET cursor=EXCLUDED.cursor,updated_at=now()`,
     [config.itemKey,nextCursor]
    );
   }
   return {skipped:false,needsAccountSelection:false,scanned,matched,reconciled,unmatched,truncated};
  })().finally(()=>{runningPromise=null;});
  return runningPromise;
 }

 return {checkAccess,sync,syncAccounts,setAccountIncluded,env:config.env,pinnedAccount:Boolean(config.accountId)};
}

async function updateBankTransaction(db,user,txId,body){
 check(typeof txId==='string'&&txId.length>=4&&txId.length<=160,'Invalid bank transaction ID.');
 const {rows:[tx]}=await db.query(
  `SELECT t.* FROM pos_bank_transactions t JOIN pos_plaid_accounts a ON a.account_id=t.account_id AND a.included WHERE t.id=$1 FOR UPDATE`,
  [txId]
 );
 check(tx,'Bank transaction not found.',404);
 const actor=user.personName+' (#'+user.personId+')';
 const note=body.note!==undefined&&body.note!==null&&String(body.note).trim()?field(String(body.note),300,false):tx.review_note;
 if(body.action==='link'){
  check(tx.amount>0,'Only deposits can be linked to register payments.',400);
  check(!tx.matched_sale,'This deposit is already linked.',409);
  const saleId=validUuid(body.saleId);
  const {rows:[sale]}=await db.query('SELECT * FROM pos_sales WHERE id=$1 AND sandbox=false FOR UPDATE',[saleId]);
  check(sale&&sale.status!=='void'&&sale.status!=='pending'&&sale.status!=='refund_pending','Select a valid payment to link.',409);
  check(sale.amount===tx.amount,'Deposit amount does not match this payment.',409);
  if(tx.method==='zelle')check(sale.method==='zelle','Select a Zelle payment to match this Zelle deposit.',409);
  if(sale.status==='awaiting_transfer'){
   const ref='PLAID-'+tx.id;
   const {rows:[dup]}=await db.query(
    "SELECT id FROM pos_sales WHERE method=$1 AND sandbox=false AND lower(reference)=lower($2) AND status<>'void' AND id<>$3 LIMIT 1",
    [sale.method,ref,sale.id]
   );
   check(!dup,'This bank deposit ID is already linked to another payment.',409);
   await db.query(
    `UPDATE pos_sales SET status='paid',verification='provider_verified',paid_at=COALESCE(paid_at,$2::timestamptz),reference=$3,reconciled_at=now(),revision=revision+1
     WHERE id=$1 AND status='awaiting_transfer'`,
    [sale.id,tx.tx_date+'T23:59:59Z',ref]
   );
   await audit(db,sale,user,'Bank deposit linked (Plaid)',`${ref}${note?' · '+note:''}`);
  }else if(!sale.reconciled_at){
   await db.query('UPDATE pos_sales SET reconciled_at=now(),revision=revision+1 WHERE id=$1',[sale.id]);
   await audit(db,sale,user,'Statement reconciled',`Plaid deposit PLAID-${tx.id}${note?' · '+note:''}`);
  }
  const {rows:[updated]}=await db.query(
   `UPDATE pos_bank_transactions SET matched_sale=$2,fundraiser=$3,kind='income',review_state='matched',
    review_note=$4,resolved_by=$5,resolved_at=now(),updated_at=now() WHERE id=$1 RETURNING *`,
   [tx.id,sale.id,sale.fundraiser,note||'Linked to register payment',actor]
  );
  await db.query(
   `UPDATE pos_payment_events SET match_state='reconciled',match_reason='Linked from Financials',resolved_by=$2,resolved_at=now(),resolution_note=$3
    WHERE gmail_message_id=$1 AND match_state IN ('unmatched','conflict')`,
   ['plaid:'+tx.id,actor,note||'Linked to register payment']
  );
  return updated;
 }
 let fundraiser=tx.fundraiser;
 if(Object.hasOwn(body,'fundraiser')){
  if(!body.fundraiser)fundraiser=null;
  else{
   fundraiser=validUuid(body.fundraiser);
   const {rows:[f]}=await db.query('SELECT id FROM pos_fundraisers WHERE id=$1',[fundraiser]);
   check(f,'Fundraiser not found.',404);
  }
 }
 let kind=tx.kind;
 if(body.kind!==undefined){
  check(['income','expense','transfer'].includes(body.kind),'Choose a valid transaction type.');
  kind=body.kind;
 }
 const reviewState=body.action==='ignore'?'ignored':tx.matched_sale?'matched':'reviewed';
 const {rows:[updated]}=await db.query(
  `UPDATE pos_bank_transactions SET fundraiser=$2,kind=$3,review_state=$4,review_note=$5,
   resolved_by=$6,resolved_at=now(),updated_at=now() WHERE id=$1 RETURNING *`,
  [tx.id,fundraiser,kind,reviewState,note,actor]
 );
 await db.query(
  `UPDATE pos_payment_events SET match_state='reconciled',match_reason='Reviewed in Financials',resolved_by=$2,resolved_at=now(),resolution_note=$3
   WHERE gmail_message_id=$1 AND match_state IN ('unmatched','conflict')`,
  ['plaid:'+tx.id,actor,note||'Reviewed in Financials']
 );
 return updated;
}

module.exports={plaidConfig,classifyDeposit,classifyBankTransaction,createPlaidMonitor,updateBankTransaction};
