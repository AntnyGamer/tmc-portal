'use strict';
const {randomUUID}=require('node:crypto');
const {withTransaction}=require('../data/transaction');
const {allowed,permissionSql}=require('./permissions');
const {acknowledgmentsEnabled}=require('./finance');
const {liveDeployment}=require('./deployment-env');
const practice=()=>!liveDeployment();
const {csvField}=require('./subscriber-management');
const {uniqueConflict,generalId,check,id,field,transferId,cents,configuration,canSell,catalog,transferDisplay,paymentQR,audit,findSale,receipt,checkout}=require('./pos-store');
const {createSquare,squareRequest}=require('./pos-square');
const {createGmailMonitor,manualMatchEvent,dismissEvent}=require('./pos-gmail');
const {createPlaidMonitor}=require('./pos-plaid');

function reportFilter(query){
 const conditions=['sandbox=$1'],values=[practice()||query.sandbox==='true'];
 if(query.fundraiser){
  values.push(id(query.fundraiser));conditions.push('fundraiser=$'+values.length);
 }
 for(const key of ['from','to']){
  const date=query[key];
  if(!date)continue;
  check(typeof date==='string'&&/^20\d\d-\d\d-\d\d$/.test(date)&&Number.isFinite(Date.parse(date))&&
   new Date(date).toISOString().slice(0,10)===date,'Check the selected dates.');
  values.push(date);
  const day='$'+values.length+'::date'+(key==='to'?' + 1':'');
  conditions.push("created_at "+(key==='to'?'<':'>=')+" (("+day+")::timestamp AT TIME ZONE 'America/New_York')");
 }
 check(!query.from||!query.to||query.from<=query.to,'End date must be on or after start date.');
 return {where:conditions.join(' AND '),values};
}
const csvCell=value=>typeof value==='number'?`"${value}"`:csvField(value);
const columns='id,created_at,paid_at,fundraiser,title,operator_id,operator_name,kind,method,provider,verification,payment_ref,status,amount,gross,fee,refunded,net,reference,refund_id,reconciled_at,sandbox';
async function report(pool,req,res){
 const {where,values}=reportFilter(req.query);
 const page=Number(req.query.page??0);
 check(Number.isSafeInteger(page)&&page>=0&&page<1000000);
 const result=await withTransaction(pool,async db=>{
  const {rows:totals}=await db.query(`SELECT method,count(*) FILTER(WHERE gross>0)::int AS count,
   sum(gross)::text AS gross,sum(fee) FILTER(WHERE gross>0)::text AS fees,
   sum(refunded)::text AS refunds,sum(net)::text AS net,
   count(*) FILTER(WHERE gross>0 AND fee IS NULL)::int AS unsettled,
   count(*) FILTER(WHERE status IN ('pending','awaiting_transfer','refund_pending'))::int AS pending
   FROM pos_ledger WHERE ${where} GROUP BY method ORDER BY method`,values);
  const {rows}=await db.query(`SELECT ${columns} FROM pos_ledger WHERE ${where} ORDER BY created_at DESC,id LIMIT 41 OFFSET $${values.length+1}`,[...values,page*40]);
  const cash=req.query.fundraiser&&req.query.from&&req.query.to?(await db.query(`SELECT COALESCE(sum(delta),0)::text AS amount FROM (
    SELECT amount AS delta FROM pos_sales WHERE fundraiser=$1 AND sandbox=$2 AND method='cash' AND status<>'void' AND paid_at >= ($3::date::timestamp AT TIME ZONE 'America/New_York') AND paid_at < (($4::date+1)::timestamp AT TIME ZONE 'America/New_York')
    UNION ALL SELECT -s.refunded FROM pos_audit a JOIN pos_sales s ON s.id=a.sale WHERE s.fundraiser=$1 AND s.sandbox=$2 AND s.method='cash' AND a.action='refund' AND a.recorded_at >= ($3::date::timestamp AT TIME ZONE 'America/New_York') AND a.recorded_at < (($4::date+1)::timestamp AT TIME ZONE 'America/New_York')
   ) movements`,[req.query.fundraiser,values[0],req.query.from,req.query.to])).rows[0].amount:null;
  return {totals,rows:rows.slice(0,40),more:rows.length>40,cash};
 },'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
 res.json(result);
}
async function exportLedger(pool,req,res){
 const {where,values}=reportFilter(req.query);
 const {rows}=await pool.query(`SELECT ${columns} FROM pos_ledger WHERE ${where} ORDER BY created_at,id LIMIT 10001`,values);
 check(rows.length<=10000,'Select a smaller date range for the export.');
 const keys=columns.split(',');
 const header=keys.map(k=>['amount','gross','fee','refunded','net'].includes(k)?k+'_cents':k);
 res.attachment('tmc-'+(values[0]?'sandbox-':'')+'ledger.csv').type('text/csv').send(
  [header.join(','),...rows.map(row=>keys.map(k=>csvCell(row[k])).join(','))].join('\r\n')+'\r\n');
}

async function adjust(db,user,body,square){
 const row=await findSale(db,body.id,user,true);
 const {action}=body,reason=field(body.reason,300);
 check(!/(?:\d[ -]?){13,19}/.test(reason),'Keep payment numbers out of the reason.');
 const manager=allowed(user,'fundraisers');
 const operatorVoid=(row.method==='card'&&row.status==='pending')||(row.status==='awaiting_transfer');
 check(manager||action==='void'&&operatorVoid,'Manager access required.',403);
 const isSquareCard=row.method==='card'&&row.provider==='square';
 const isLegacyCard=row.method==='card'&&row.provider!=='square';
 if(isLegacyCard&&['refund','void'].includes(action))check(false,'Archived card records are read-only for refunds and cancellations.',409);
 if(isSquareCard&&(action==='refund'||action==='void'))square().checkMode(row);
 check(row.revision===body.revision||action==='refund'&&row.status==='refund_pending'&&row.refund_key,
  'This payment changed. Refresh and check the updated status.',409);
 let sql,params=[],detail=reason;
 if(action==='correct'){
  check(row.status==='paid'&&['donation','purchase'].includes(body.kind)&&(!row.items.length||body.kind==='purchase'),'Check the payment category.');
  const fee=row.method==='card'?row.fee:cents(body.fee,0,row.amount);
  check(fee!==row.fee||body.kind!==row.kind,'No changes to record.');
  detail+=' · '+row.kind+' → '+body.kind+' · fee '+(row.fee??'pending')+' → '+(fee??'pending');
  sql='kind=$2,fee=$3';params=[body.kind,fee];
 }else if(action==='void'){
  check(row.method==='card'?row.status==='pending':row.status==='awaiting_transfer'||row.status==='paid',
   'Only an unpaid checkout or an erroneous manual entry can be voided.',409);
  if(isSquareCard){
   await audit(db,row,user,'Cancellation requested',reason);
   return row;
  }
  sql="status='void',fee=0";
 }else if(action==='refund'){
  if(row.status==='refund_pending'&&row.refund_key)return row;
  check(['paid','partial'].includes(row.status),'Payment cannot be refunded.',409);
  if(isSquareCard){
   sql="status='refund_pending',refund_key=$2";params=[randomUUID()];
  }else{
   check(body.confirmed===true,'Confirm the money has been returned.');
   sql="status='refunded',refunded=amount,refund_id=$2";
   const ref=row.method==='cash'?null:transferId(body.reference);
   if(ref&&row.reference)check(ref.toLowerCase()!==row.reference.toLowerCase(),'Enter the return transfer ID, distinct from the original payment.');
   params=[ref];
  }
 }else check(false,'Unknown action.');
 const {rows:[sale]}=await db.query('UPDATE pos_sales SET '+sql+',revision=revision+1 WHERE id=$1 RETURNING *',[row.id,...params]);
 await audit(db,sale,user,sale.status==='refund_pending'?'Refund requested':action,detail);
 return sale;
}

function registerPos(app,{pool,access,permissionWrite,config,gmailConfig,plaidConfig}){
 const square=config&&createSquare(pool,config);
 const gmail=gmailConfig&&!practice()?createGmailMonitor(pool,gmailConfig):null;
 const plaid=plaidConfig&&!practice()?createPlaidMonitor(pool,plaidConfig):null;
 const operate=access('register','fundraisers'),manage=access('fundraisers');
 // Recheck the active account and its current permissions inside the write.
 async function write(req,work){
  const permission=allowed(req.user,'fundraisers')?'fundraisers':'register';
  const result=await permissionWrite(permission)(req.user,async db=>({value:await work(db)}));
  if(result.status)check(false,result.body.error,result.status);
  return result.value;
 }
 function card(){
  check(square,'Square POS is not configured for this environment.',503);
  return square;
 }
 const cardMode=!config?'disabled':config.live?'live':'sandbox';
 const gmailMode=!gmail?'disabled':'configured';
 const plaidMode=!plaid?'disabled':'configured';
 async function decorate(row,user){
  const base={...receipt(row),declined:row.declined,ready:row.ready,processing:row.processing,
   awaitingSquare:row.awaitingSquare,errorCode:row.errorCode,revision:row.revision,attached:!!row.reference};
  if(row.method==='card'&&row.provider==='square'&&row.status==='pending'&&square&&row.sandbox===!config.live){
   base.handoff=square.buildHandoff(row);
  }
  if(['zelle','cashapp'].includes(row.method)&&row.status==='awaiting_transfer'&&!row.sandbox){
   const {rows:[fund]}=await pool.query('SELECT * FROM pos_fundraisers WHERE id=$1',[row.fundraiser]);
   base.transfer=transferDisplay(fund,row);
   base.gmailMode=gmailMode;
  }
  if(user&&allowed(user,'fundraisers')){
   base.operator=row.operator_name;base.fee=row.fee;base.reference=row.reference;base.refundId=row.refund_id;
   base.retryRefund=!!row.refund_key&&row.provider==='square';
  }
  return base;
 }
 // Preview codes contain plain text only. Never lead a practice checkout to a payment app.
 if(practice())app.post('/api/pos/practice-qr',...operate,(req,res)=>{
  const {method,amount}=req.body||{};
  check(method==='zelle'||method==='cashapp','Select a transfer method.');
  const name=method==='zelle'?'Zelle':'Cash App';
  const reference='DEMO-'+randomUUID().slice(0,8).toUpperCase();
  const qr=paymentQR(`TMC practice only - no payment\n${name} $${(cents(amount)/100).toFixed(2)}\nSample ID: ${reference}`);
  res.json({qr,reference});
 });
 app.get('/api/pos/register',...operate,async(req,res)=>{
  const funds=await pool.query('SELECT * FROM pos_fundraisers WHERE active ORDER BY (id=$1) DESC,name,id',[generalId]);
  const {rows:[pending]}=await pool.query(
   `SELECT * FROM pos_sales WHERE operator_id=$1
     AND ((status='pending' AND method='card' AND provider='square' AND sandbox=$2)
       OR (status='awaiting_transfer' AND sandbox=$3))
    ORDER BY created_at DESC LIMIT 1`,
   [req.user.personId,!config?.live,practice()]
  );
  res.json({
   funds:funds.rows.filter(f=>canSell(req.user,f)).map(f=>catalog(f,config)),
   cardMode,gmailMode,plaidMode,preview:practice(),acknowledgments:acknowledgmentsEnabled(process.env),
   pending:pending?await decorate(pending,req.user):null
  });
 });
 app.get('/api/pos/fundraisers',...manage,async(req,res)=>{
  const {rows:funds}=await pool.query('SELECT * FROM pos_fundraisers ORDER BY (id=$1) DESC,active DESC,name,id',[generalId]);
  const {rows:operators}=await pool.query(`SELECT id::text,name FROM people WHERE is_active AND ${permissionSql('register')}
   AND NOT ${permissionSql('fundraisers')} ORDER BY name,id`);
  const {rows:[syncStats]}=await pool.query(
   `SELECT count(*) FILTER(WHERE d.revision<>s.revision)::int AS pending,
     count(*) FILTER(WHERE d.revision<>s.revision AND d.attempts>0)::int AS failed
    FROM pos_donation_sync d JOIN pos_sales s ON s.id=d.sale WHERE NOT s.sandbox`
  );
  const {rows:[eventStats]}=await pool.query(
   "SELECT count(*) FILTER(WHERE match_state IN ('unmatched','conflict'))::int AS open FROM pos_payment_events"
  );
  res.json({
   funds,operators,cardMode,gmailMode,plaidMode,
   reviews:practice()?[]:(await pool.query(`SELECT * FROM pos_financial_review WHERE source='Register'
     OR (source='Donation log' AND $1) OR (source='Current ledger' AND $2) ORDER BY source DESC`,
    [Boolean(process.env.GOOGLE_SHEETS_CREDENTIALS_JSON),Boolean(process.env.TMC_FINANCIAL_LEDGER_ID)])).rows,
   zelleDomainsConfigured:gmail?.zelleDomainsConfigured??false,
   gofundmeEnabled:gmail?.gofundmeEnabled??false,
   preview:practice(),
   donationSync:syncStats||{pending:0,failed:0},
   unmatchedEvents:eventStats?.open??0
  });
 });
 app.post('/api/pos/fundraisers',...manage,async(req,res)=>{
  const body=req.body??{},key=id(body.id),{name,config:settings,active}=configuration(body);
  if(key===generalId)check(active&&name==='General register'&&!settings.operators.length&&settings.methods.includes('cash'),'General register must remain open to register operators.');
  const fund=await write(req,async db=>{
   check(Number.isSafeInteger(body.version)&&body.version>=0&&body.version<2147483647);
   const args=[key,name,active,JSON.stringify(settings)];
   const {rows:[updated]}=body.version?
    await db.query('UPDATE pos_fundraisers SET name=$2,active=$3,config=$4,version=version+1,updated_at=now() WHERE id=$1 AND version=$5 RETURNING *',[...args,body.version]):
    await db.query('INSERT INTO pos_fundraisers(id,name,active,config) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING *',args);
   check(updated,'Fundraiser already saved or changed. Reload before editing.',409);
   await audit(db,{fundraiser:key,id:null},req.user,'Configuration v'+updated.version,JSON.stringify({name,active,...settings}));
   return updated;
  });
  res.json({fund});
 });
 app.post('/api/pos/checkout',...operate,async(req,res)=>{
  const row=await write(req,db=>checkout(db,req.user,req.body??{},config));
  if(row.method==='card'&&row.provider==='square'&&row.status==='pending')card().checkMode(row);
  res.json(await decorate(row,req.user));
 });
 app.get('/api/pos/recent',...operate,async(req,res)=>{
  const {rows}=await pool.query(
   "SELECT * FROM pos_sales WHERE operator_id=$1 AND status NOT IN ('pending','awaiting_transfer','void') AND (sandbox=$2 OR ($3 AND method='card' AND sandbox)) ORDER BY created_at DESC,id LIMIT 10",
   [req.user.personId,practice(),cardMode==='sandbox']
  );
  res.json({rows:rows.map(receipt)});
 });
 app.get('/api/pos/sales/:id',...operate,async(req,res)=>{
  const row=await findSale(pool,req.params.id,req.user);
  const view=await decorate(row,req.user);
  if(!allowed(req.user,'fundraisers'))return res.json(view);
  const {rows:history}=await pool.query('SELECT actor,action,detail,recorded_at FROM pos_audit WHERE sale=$1 ORDER BY id DESC',[row.id]);
  res.json({...view,history,restriction:row.kind==='donation'?row.donor?.restriction:undefined});
 });
 app.post('/api/pos/sales/:id/square-callback',...operate,async(req,res)=>{
  const sale=await findSale(pool,req.params.id,req.user);
  const row=await squareRequest(()=>card().handleCallback(sale,req.body?.callback??{},req.user));
  res.json(await decorate(row,req.user));
 });
 app.post('/api/pos/sales/:id/confirm-transfer',...operate,async(req,res)=>{
  const ref=transferId(req.body?.reference);
  const row=await write(req,async db=>{
   const sale=await findSale(db,req.params.id,req.user,true);
   check(['zelle','cashapp'].includes(sale.method)&&sale.status==='awaiting_transfer','This transfer is no longer awaiting confirmation.',409);
   const {rows:[updated]}=await db.query(
    `UPDATE pos_sales SET status='paid',verification='manual',paid_at=now(),reference=$2,revision=revision+1
     WHERE id=$1 AND status='awaiting_transfer' RETURNING *`,
    [sale.id,ref]
   );
   check(updated,'Checkout changed. Reload and check status.',409);
   await audit(db,updated,req.user,'Payment confirmed manually',`${sale.method} · ${sale.amount} cents · ${ref}`);
   return updated;
  }).catch(uniqueConflict('That confirmation ID has already been recorded.'));
  res.json(await decorate(row,req.user));
 });
 app.post('/api/pos/sales/:id/check',...operate,async(req,res)=>{
  const sale=await findSale(pool,req.params.id,req.user);
  if(sale.status==='awaiting_transfer'&&gmail){
   try{await gmail.scan({force:true});}catch{}
   const latest=await findSale(pool,sale.id,req.user);
   return res.json(await decorate(latest,req.user));
  }
  if(sale.method==='card'&&sale.provider==='square'){
   const simulate=req.body?.simulate===true;
   const hintId=typeof req.body?.hintId==='string'&&req.body.hintId.trim()?req.body.hintId.trim():null;
   const row=await squareRequest(()=>simulate?card().simulate(sale):card().sync(sale,hintId));
   return res.json(await decorate(row,req.user));
  }
  res.json(await decorate(sale,req.user));
 });
 app.post('/api/pos/sales/:id/statement-verify',...manage,async(req,res)=>{
  const note=field(req.body?.reason??'Verified against bank/account statement',300);
  const row=await write(req,async db=>{
   const sale=await findSale(db,req.params.id,req.user,true);
   check(sale.status!=='void'&&sale.status!=='pending'&&sale.status!=='awaiting_transfer','Only completed transactions can be verified.',409);
   const {rows:[updated]}=await db.query(
    'UPDATE pos_sales SET reconciled_at=now(),revision=revision+1 WHERE id=$1 RETURNING *',[sale.id]
   );
   await audit(db,updated,req.user,'Statement reconciled',note);
   return updated;
  });
  res.json(await decorate(row,req.user));
 });
 app.post('/api/pos/adjust',...operate,async(req,res)=>{
  let row=await write(req,db=>adjust(db,req.user,req.body??{},card))
   .catch(uniqueConflict('That refund reference has already been recorded.','pos_transfer_refund'));
  if(row.method==='card'&&row.provider==='square'&&req.body.action==='refund')row=await squareRequest(()=>card().refund(row));
  if(row.method==='card'&&row.provider==='square'&&req.body.action==='void'&&row.status==='pending')row=await squareRequest(()=>card().cancel(row));
  res.json(await decorate(row,req.user));
 });
 app.get('/api/pos/transfer-events',...manage,async(req,res)=>{
  const {rows:events}=await pool.query(
   `SELECT id::text,method,amount,provider_tx_id,payment_ref,destination,received_at,auth_ok,match_state,matched_sale,match_reason,resolved_by,resolved_at,resolution_note
    FROM pos_payment_events WHERE match_state<>'ignored'
    ORDER BY (match_state IN ('unmatched','conflict')) DESC,received_at DESC LIMIT 50`
  );
  const {rows:openSales}=await pool.query(
   `SELECT id,title,method,amount,payment_ref,created_at FROM pos_sales
    WHERE sandbox=false AND status='awaiting_transfer' ORDER BY created_at DESC LIMIT 50`
  );
  res.json({events,openSales,gmailMode,plaidMode,zelleDomainsConfigured:gmail?.zelleDomainsConfigured??false,gofundmeEnabled:gmail?.gofundmeEnabled??false});
 });
 app.post('/api/pos/plaid/sync',...manage,async(req,res)=>{
  check(plaid,'Plaid bank sync is not configured.',503);
  try{res.json(await plaid.sync({force:true}));}
  catch{check(false,'Could not sync Fulton Bank transactions via Plaid. Check the Plaid configuration.',503);}
 });
 app.post('/api/pos/transfer-events/scan',...manage,async(req,res)=>{
  check(gmail,'Gmail transfer email monitor is not configured.',503);
  try{res.json(await gmail.scan({force:true}));}
  catch{check(false,'Could not read Gmail transfer notifications. Check the Google authorization.',503);}
 });
 function transferEventId(req){
  const value=Number(req.params.eventId);
  check(Number.isSafeInteger(value)&&value>0,'Invalid event ID.');
  return value;
 }
 app.post('/api/pos/transfer-events/:eventId/match',...manage,async(req,res)=>{
  const eventId=transferEventId(req);
  const saleId=id(req.body?.saleId),reason=field(req.body?.reason??'Matched from transfer notification',300);
  const updated=await write(req,db=>manualMatchEvent(db,req.user,eventId,saleId,reason))
   .catch(uniqueConflict('That transaction ID is already recorded on another sale.'));
  res.json(await decorate(updated,req.user));
 });
 app.post('/api/pos/transfer-events/:eventId/dismiss',...manage,async(req,res)=>{
  const eventId=transferEventId(req);
  const reason=field(req.body?.reason,300);
  const event=await write(req,db=>dismissEvent(db,req.user,eventId,reason));
  res.json({event});
 });
 app.post('/api/pos/reconcile-square',...manage,async(req,res)=>{
  res.json(await squareRequest(()=>card().reconcileOpen(20)));
 });
 app.post('/api/pos/donation-sync/retry',...manage,async(req,res)=>{
  const result=await write(req,async db=>{
   const r=await db.query(
    `UPDATE pos_donation_sync d SET retry_at=now(),lease_until=NULL
     FROM pos_sales s WHERE d.sale=s.id AND NOT s.sandbox AND d.revision<>s.revision`
   );
   return {queued:r.rowCount||0};
  });
  res.json(result);
 });
 app.get('/api/pos/report',...manage,(req,res)=>report(pool,req,res));
 app.get('/api/pos/ledger.csv',...manage,(req,res)=>exportLedger(pool,req,res));
 return {square,gmail,plaid};
}
module.exports={registerPos};
