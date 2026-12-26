'use strict';
const {randomUUID}=require('node:crypto');
const {withTransaction}=require('../data/transaction');
const {allowed,permissionSql}=require('./permissions');
const {isPreview}=require('./deployment-env');
const {generalId,check,id,field,transferId,cents,configuration,canSell,catalog,paymentQR,audit,findSale,receipt,checkout}=require('./pos-store');
const {createTerminal,stripeRequest}=require('./pos-terminal');

function reportFilter(query){
 const conditions=['sandbox=$1'],values=[isPreview()||query.sandbox==='true'];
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
function csvCell(value){
 if(value==null)return '';
 const text=value instanceof Date?value.toISOString():String(value);
 return '"'+(/^\s*[=+@-]/.test(text)&&typeof value!=='number'?"'":'')+text.replaceAll('"','""')+'"';
}
const columns='id,created_at,paid_at,fundraiser,title,operator_id,operator_name,kind,method,status,amount,gross,fee,refunded,net,reference,refund_id,sandbox';
async function report(pool,req,res){
 const {where,values}=reportFilter(req.query);
 const page=Number(req.query.page??0);
 check(Number.isSafeInteger(page)&&page>=0&&page<1000000);
 const result=await withTransaction(pool,async db=>{
  const {rows:totals}=await db.query(`SELECT method,count(*) FILTER(WHERE gross>0)::int AS count,
   sum(gross)::text AS gross,sum(fee) FILTER(WHERE gross>0)::text AS fees,
   sum(refunded)::text AS refunds,sum(net)::text AS net,
   count(*) FILTER(WHERE gross>0 AND fee IS NULL)::int AS unsettled,
   count(*) FILTER(WHERE status IN ('pending','refund_pending'))::int AS pending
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

async function adjust(db,user,body,terminal){
 const row=await findSale(db,body.id,user,true);
 const {action}=body,reason=field(body.reason,300);
 check(!/(?:\d[ -]?){13,19}/.test(reason),'Keep payment numbers out of the reason.');
 const manager=allowed(user,'fundraisers');
 check(manager||action==='void'&&row.method==='card'&&row.status==='pending','Manager access required.',403);
 if(row.method==='card'&&(action==='refund'||action==='void'&&row.reference))terminal().checkMode(row);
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
  check(row.method==='card'?row.status==='pending':row.status==='paid','Only an unpaid card or an erroneous manual entry can be voided.',409);
  if(row.method==='card'&&row.reference){
   await audit(db,row,user,'Cancellation requested',reason);
   return row;
  }
  sql="status='void',fee=0";
 }else if(action==='refund'){
  if(row.status==='refund_pending'&&row.refund_key)return row;
  check(['paid','partial'].includes(row.status),'Payment cannot be refunded.',409);
  if(row.method==='card'){
   sql="status='refund_pending',refund_key=$2";params=[randomUUID()];
  }else{
   check(body.confirmed===true,'Confirm the money has been returned.');
   sql="status='refunded',refunded=amount,refund_id=$2";
   const ref=row.method==='cash'?null:transferId(body.reference);
   if(ref)check(ref.toLowerCase()!==row.reference.toLowerCase(),'Enter the return transfer ID, distinct from the original payment.');
   params=[ref];
  }
 }else check(false,'Unknown action.');
 const {rows:[sale]}=await db.query('UPDATE pos_sales SET '+sql+',revision=revision+1 WHERE id=$1 RETURNING *',[row.id,...params]);
 await audit(db,sale,user,sale.status==='refund_pending'?'Refund requested':action,detail);
 return sale;
}

function registerPos(app,{pool,access,permissionWrite,config}){
 const terminal=config&&createTerminal(pool,config);
 const operate=access('register','fundraisers'),manage=access('fundraisers');
 // Recheck the active account and its current permissions inside the write.
 async function write(req,work){
  const permission=allowed(req.user,'fundraisers')?'fundraisers':'register';
  const result=await permissionWrite(permission)(req.user,async db=>({value:await work(db)}));
  if(result.status)check(false,result.body.error,result.status);
  return result.value;
 }
 function card(){
  check(terminal,'Stripe Terminal is not configured for this environment.',503);
  return terminal;
 }
 const cardMode=!config?'disabled':config.live?'live':'sandbox';
 const summary=row=>({...receipt(row),declined:row.declined,ready:row.ready,processing:row.processing,revision:row.revision,attached:!!row.reference});
 // Any path that can prompt the reader must honor current register access,
 // including a replay of a previously authorized checkout.
 async function authorizeReader(req,row){
  card().checkMode(row);
  if(row.status!=='pending')return;
  check(row.reader===config.reader,'Reader settings changed. Check or cancel this payment.',409);
  const {rows:[fund]}=await pool.query('SELECT * FROM pos_fundraisers WHERE id=$1',[row.fundraiser]);
  check(fund&&canSell(req.user,fund)&&fund.config.methods.includes('card'),'Card payments are closed. Check or cancel this payment.',403);
 }
 // Preview codes contain plain text only. Never lead a practice checkout to a payment app.
 if(isPreview())app.post('/api/pos/practice-qr',...operate,(req,res)=>{
  const {method,amount}=req.body||{};
  check(method==='zelle'||method==='cashapp','Select a transfer method.');
  const name=method==='zelle'?'Zelle':'Cash App';
  const reference='DEMO-'+randomUUID().slice(0,8).toUpperCase();
  const qr=paymentQR(`TMC practice only - no payment\n${name} $${(cents(amount)/100).toFixed(2)}\nSample ID: ${reference}`);
  res.json({qr,reference});
 });
 app.get('/api/pos/register',...operate,async(req,res)=>{
  const funds=await pool.query('SELECT * FROM pos_fundraisers WHERE active ORDER BY (id=$1) DESC,name,id',[generalId]);
  const {rows:[pending]}=await pool.query("SELECT * FROM pos_sales WHERE operator_id=$1 AND status='pending' AND reader=$2 AND sandbox=$3 LIMIT 1",
   [req.user.personId,config?.reader,!config?.live]);
  res.json({funds:funds.rows.filter(f=>canSell(req.user,f)).map(f=>catalog(f,config)),cardMode,preview:isPreview(),pending:pending&&summary(pending)});
 });
 app.get('/api/pos/fundraisers',...manage,async(req,res)=>{
  const {rows:funds}=await pool.query('SELECT * FROM pos_fundraisers ORDER BY (id=$1) DESC,active DESC,name,id',[generalId]);
  const {rows:operators}=await pool.query(`SELECT id::text,name FROM people WHERE is_active AND ${permissionSql('register')}
   AND NOT ${permissionSql('fundraisers')} ORDER BY name,id`);
  res.json({funds,operators,cardMode,preview:isPreview()});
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
  if(row.method!=='card'||row.status!=='pending')return res.json(summary(row));
  await authorizeReader(req,row);
  res.json(summary(await stripeRequest(()=>card().start(row))));
 });
 app.get('/api/pos/recent',...operate,async(req,res)=>{
  const {rows}=await pool.query("SELECT * FROM pos_sales WHERE operator_id=$1 AND status NOT IN ('pending','void') AND (sandbox=$2 OR ($3 AND method='card' AND sandbox)) ORDER BY created_at DESC,id LIMIT 10",[req.user.personId,isPreview(),cardMode==='sandbox']);
  res.json({rows:rows.map(receipt)});
 });
 app.get('/api/pos/sales/:id',...operate,async(req,res)=>{
  const row=await findSale(pool,req.params.id,req.user);
  if(!allowed(req.user,'fundraisers'))return res.json(summary(row));
  const {rows:history}=await pool.query('SELECT actor,action,detail,recorded_at FROM pos_audit WHERE sale=$1 ORDER BY id DESC',[row.id]);
  res.json({...summary(row),operator:row.operator_name,fee:row.fee,reference:row.reference,refundId:row.refund_id,history,retryRefund:!!row.refund_key});
 });
 app.post('/api/pos/sales/:id/resume',...operate,async(req,res)=>{
  const sale=await findSale(pool,req.params.id,req.user);
  await authorizeReader(req,sale);
  res.json(summary(await stripeRequest(()=>card().start(sale,true))));
 });
 app.post('/api/pos/sales/:id/check',...operate,async(req,res)=>{
  const sale=await findSale(pool,req.params.id,req.user);
  const simulate=req.body?.simulate===true;
  if(simulate)await authorizeReader(req,sale);
  const row=await stripeRequest(()=>simulate?card().simulate(sale):card().sync(sale));
  res.json(summary(row));
 });
 app.post('/api/pos/adjust',...operate,async(req,res)=>{
  let row;
  try{row=await write(req,db=>adjust(db,req.user,req.body??{},card));}
  catch(error){
   if(error.code==='23505'&&error.constraint==='pos_transfer_refund')check(false,'That refund reference has already been recorded.',409);
   throw error;
  }
  if(row.method==='card'&&req.body.action==='refund')row=await stripeRequest(()=>card().refund(row));
  if(row.method==='card'&&req.body.action==='void'&&row.status==='pending')row=await stripeRequest(()=>card().cancel(row));
  res.json(summary(row));
 });
 app.get('/api/pos/report',...manage,(req,res)=>report(pool,req,res));
 app.get('/api/pos/ledger.csv',...manage,(req,res)=>exportLedger(pool,req,res));
 return terminal;
}
module.exports={registerPos};
