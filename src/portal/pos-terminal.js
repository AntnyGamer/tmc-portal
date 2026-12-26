'use strict';
const Stripe=require('stripe');
const {productionMain}=require('./deployment-env');
const {withTransaction}=require('../data/transaction');
const {httpError}=require('../http-error');
const {check,findSale,audit}=require('./pos-store');

function terminalConfig(env=process.env){
 const {STRIPE_SECRET_KEY:key,STRIPE_TERMINAL_READER:reader,STRIPE_POS_WEBHOOK_SECRET:secret}=env;
 if(!/^sk_(live|test)_/.test(key)||!/^tmr_[a-zA-Z0-9]+$/.test(reader)||!/^whsec_/.test(secret))return null;
 const live=key.startsWith('sk_live_');
 if(live&&(env.NODE_ENV!=='production'||!productionMain(env)||env.STRIPE_POS_LIVE!=='true'))return null;
 return {stripe:new Stripe(key,{timeout:7000,maxNetworkRetries:1}),reader,secret,live};
}

function createTerminal(pool,config){
 const {stripe,secret,live}=config;
 const options=(sale,step)=>({idempotencyKey:'tmc-'+step+'-'+sale.id});
 function checkMode(sale){
  check(sale.method==='card'&&sale.sandbox===!live,'Card environment does not match this payment.',409);
 }
 function verify(sale,pi){
  check(pi.livemode===live&&pi.currency==='usd'&&pi.amount===sale.amount&&
   pi.metadata?.tmc_sale===sale.id&&(!sale.reference||pi.id===sale.reference)&&pi.payment_method_types.includes('card_present'),
   'The reader payment could not be matched. Ask a manager to reconcile it.',409);
 }
 // Persist the intent before handing it to a reader. A lost create response can
 // be safely retried, since an unattached intent never reaches the reader.
 const active=(action,pi)=>action?.status==='in_progress'&&action.process_payment_intent?.payment_intent===pi.id;
 async function start(row,resume=false){
  checkMode(row);
  if(row.status!=='pending')return row;
  // Replaying checkout can recover a lost response without prompting twice.
  if(row.reference&&!resume)return sync(row);
  let sale=row;
  if(!sale.reference){
   const pi=await stripe.paymentIntents.create({amount:sale.amount,currency:'usd',allowed_payment_method_types:['card_present'],
    capture_method:'automatic',metadata:{tmc_sale:sale.id}},options(sale,'intent'));
   verify(sale,pi);
   await pool.query(`UPDATE pos_sales SET reference=$2,revision=revision+1
    WHERE id=$1 AND status='pending' AND reference IS NULL`,[sale.id,pi.id]);
   sale=await findSale(pool,sale.id);
   if(sale.status!=='pending')return sale;
   check(sale.reference===pi.id,'Check the existing reader payment first.',409);
  }
  const pi=await stripe.paymentIntents.retrieve(sale.reference);
  verify(sale,pi);
  if(pi.status!=='requires_payment_method')return sync(sale);
  if(row.reference){
   const {action}=await stripe.terminal.readers.retrieve(sale.reader);
   if(active(action,pi))return {...sale,ready:true};
   // Only an explicit retry gets a fresh reader action. Keep the same
   // PaymentIntent even on decline and serialize retries by sale revision.
   const {rows:[retry]}=await pool.query(`UPDATE pos_sales SET revision=revision+1
    WHERE id=$1 AND revision=$2 AND status='pending' RETURNING *`,[sale.id,sale.revision]);
   if(!retry)return sync(await findSale(pool,sale.id));
   sale=retry;
  }
  const reader=await stripe.terminal.readers.processPaymentIntent(sale.reader,{payment_intent:pi.id},options(sale,'reader-'+sale.revision));
  return active(reader.action,pi)?{...sale,ready:true}:sync(sale);
 }
 // Events are hints only. Re-read the intent and settlement from Stripe, then
 // reject stale snapshots if another webhook, refund or poll won the race.
 async function sync(sale,retries=2){
  checkMode(sale);
  if(!sale.reference||sale.status==='void')return sale;
  const pi=await stripe.paymentIntents.retrieve(sale.reference,{expand:['latest_charge.balance_transaction']});
  verify(sale,pi);
  let status=sale.status,fee=sale.fee,refunded=sale.refunded,refundId=sale.refund_id,refundKey=sale.refund_key;
  if(pi.status==='canceled'&&status==='pending')status='void';
  else if(pi.status==='succeeded'){
   const charge=pi.latest_charge;
   check(pi.amount_received===sale.amount&&charge?.paid&&charge.captured&&charge.amount_captured===sale.amount&&
    charge.payment_intent===pi.id&&charge.currency==='usd'&&charge.payment_method_details?.type==='card_present',
    'Waiting for Stripe to verify the captured charge.',503);
   const balance=charge.balance_transaction;
   if(balance?.currency==='usd'&&Number.isSafeInteger(balance.fee))fee=balance.fee;
   let pending=false;
   // List even when amount_refunded is zero. A refund initiated in the
   // Stripe Dashboard may still be pending. Stripe returns newest first.
   refunded=0;refundId=null;
   for await(const r of stripe.refunds.list({payment_intent:pi.id,limit:100})){
    check(r.currency==='usd'&&r.payment_intent===pi.id&&Number.isSafeInteger(r.amount)&&r.amount>0,'Unexpected refund currency, amount or reference.',409);
    if(r.status==='succeeded')refunded+=r.amount;
    if(['pending','requires_action'].includes(r.status))pending=true;
    if(!refundId&&!['failed','canceled'].includes(r.status))refundId=r.id;
    // Once Stripe knows this request there is nothing left to submit.
    if(refundKey&&r.metadata?.tmc_refund===refundKey)refundKey=null;
   }
   check(refunded<=sale.amount,'Reconcile this refund in Stripe.',409);
   if(refunded===sale.amount||pending)refundKey=null;
   status=refunded===sale.amount?'refunded':pending||refundKey?'refund_pending':refunded?'partial':'paid';
  }else if(pi.status==='requires_payment_method'){
   const {action}=await stripe.terminal.readers.retrieve(sale.reader);
   const ready=active(action,pi);
   return {...sale,ready,declined:!ready&&!!pi.last_payment_error};
  }else return {...sale,processing:true};
  if(status===sale.status&&fee===sale.fee&&refunded===sale.refunded&&refundId===sale.refund_id&&refundKey===sale.refund_key)return sale;
  const result=await withTransaction(pool,async db=>{
   const {rows:[updated]}=await db.query(`UPDATE pos_sales SET status=$2,fee=$3,refunded=$4,refund_id=$5,refund_key=$6,
    paid_at=CASE WHEN $2='void' THEN paid_at ELSE COALESCE(paid_at,to_timestamp($8),now()) END,revision=revision+1
    WHERE id=$1 AND revision=$7 RETURNING *`,[sale.id,status,fee,refunded,refundId,refundKey,sale.revision,pi.latest_charge?.created??null]);
   if(!updated)return null;
   await audit(db,updated,null,'Stripe · '+status,'Fee '+(fee??'pending')+' · returned '+refunded+' cents'+(refundId?' · '+refundId:''));
   return updated;
  });
  if(result)return result;
  check(retries>0,'Payment changed during reconciliation. Check again.',503);
  return sync(await findSale(pool,sale.id),retries-1);
 }
 async function refund(sale){
  checkMode(sale);
  check(sale.status==='refund_pending'&&sale.refund_key,'No refund is in progress.',409);
  // Stripe's one remaining refundable balance and a durable attempt key
  // protect both a concurrent submission and a retry after a lost response.
  sale=await sync(sale);
  if(!sale.refund_key)return sale;
  const request={payment_intent:sale.reference,amount:sale.amount-sale.refunded,metadata:{tmc_refund:sale.refund_key}};
  try{
   await stripe.refunds.create(request,{idempotencyKey:'tmc-refund-'+sale.refund_key});
  }catch(error){
   if(error.code==='charge_already_refunded')return sync(await findSale(pool,sale.id));
   if(error.type==='StripeInvalidRequestError'){
    await withTransaction(pool,async db=>{
     const {rows:[reset]}=await db.query(`UPDATE pos_sales SET status=CASE WHEN refunded>0 THEN 'partial' ELSE 'paid' END,
      refund_key=NULL,revision=revision+1 WHERE id=$1 AND refund_key=$2 AND revision=$3 RETURNING *`,[sale.id,sale.refund_key,sale.revision]);
     if(reset)await audit(db,reset,null,'Refund rejected',error.code||'Check Stripe');
    });
   }
   throw error;
  }
  return sync(await findSale(pool,sale.id));
 }
 async function cancel(sale){
  checkMode(sale);
  check(sale.status==='pending'&&sale.reference,'Payment is no longer pending.',409);
  const pi=await stripe.paymentIntents.retrieve(sale.reference);
  verify(sale,pi);
  if(!['succeeded','canceled'].includes(pi.status)){
   const {action}=await stripe.terminal.readers.retrieve(sale.reader);
   if(action?.status==='in_progress'&&action.process_payment_intent?.payment_intent===pi.id){
    await stripe.terminal.readers.cancelAction(sale.reader,{},options(sale,'stop'));
   }
   await stripe.paymentIntents.cancel(pi.id,{},options(sale,'cancel'));
  }
  return sync(sale);
 }
 async function simulate(sale){
  checkMode(sale);
  check(!live&&sale.status==='pending'&&sale.reference,'Sandbox payments only.',403);
  const {action}=await stripe.terminal.readers.retrieve(sale.reader);
  check(action?.process_payment_intent?.payment_intent===sale.reference&&action.status==='in_progress','No matching reader action.',409);
  await stripe.testHelpers.terminal.readers.presentPaymentMethod(sale.reader,{},options(sale,'simulate'));
  return sync(sale);
 }
 async function webhook(req,res,initDb){
  let event;
  try{event=stripe.webhooks.constructEvent(req.body,req.get('stripe-signature'),secret);}
  catch{return res.sendStatus(400);}
  if(event.livemode!==live)return res.sendStatus(400);
  const object=event.data.object;
  const pi=object.object==='payment_intent'?object.id:
   ['charge','refund'].includes(object.object)?object.payment_intent:
   object.object==='terminal.reader'?object.action?.process_payment_intent?.payment_intent:null;
  if(typeof pi==='string'){
   await initDb();
   const {rows:[sale]}=await pool.query("SELECT * FROM pos_sales WHERE method='card' AND reference=$1 AND sandbox=$2",[pi,!live]);
   if(sale)await sync(sale);
  }
  res.sendStatus(200);
 }
 return {checkMode,start,sync,cancel,refund,simulate,webhook};
}

async function stripeRequest(work){
 try{return await work();}
 catch(error){
  if(error.status&&Number.isInteger(error.status))throw error;
  throw httpError('Stripe could not confirm this action. Check the same payment again before starting another.',503);
 }
}
module.exports={terminalConfig,createTerminal,stripeRequest};
