'use strict';
const {randomUUID}=require('node:crypto');
const {emailAddress,emailAttemptDigest,emailBackoffSeconds,sendEmail}=require('../notifications/email-delivery');
const {renderEmail}=require('../notifications/email-template');
const {donationValues}=require('../data/donation-sheet');
const {fiscalPeriods}=require('./obligations');
const {UUID_INSENSITIVE:uuid}=require('./member-hub-common');
const {liveDeployment}=require('./deployment-env');

const schema=`
 CREATE TABLE IF NOT EXISTS pos_financial_review(
  source TEXT PRIMARY KEY, checked_at TIMESTAMPTZ, unavailable BOOLEAN NOT NULL DEFAULT FALSE, report JSONB
 );
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS ack_claim UUID;
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS ack_after TIMESTAMPTZ;
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS ack_first TIMESTAMPTZ;
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS ack_digest TEXT;
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS ack_attempts INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS ack_sent TIMESTAMPTZ;
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS ack_review BOOLEAN NOT NULL DEFAULT FALSE;
`;

function report(){
 const ends=fiscalPeriods(new Date().getUTCFullYear()+1);
 const data={periods:{},issues:[],count:0,linked:0};
 function issue(message){
  data.count++;
  if(data.issues.length<50)data.issues.push(message);
 }
 function add(date,key,cents){
  if(!cents)return;
  const year=ends.find(end=>date<=end);
  const annual=year&&date>='2026-11-27'?'FY ending '+year:'Calendar '+date.slice(0,4);
  for(const period of [annual,date.slice(0,7)]){
   const totals=data.periods[period]??={};
   totals[key]=(totals[key]||0)+cents;
  }
 }
 return {data,issue,add,ends};
}
function registerReport(sales){
 const {data,issue,add,ends}=report();
 // Register gifts are a partial signal. Never add another source that might
 // already include these payments or decide the organization's exemption.
 const periods=new Map();
 for(const sale of sales.filter(s=>s.paid&&s.status!=='void'&&s.kind==='donation'&&s.day>='2026-11-27').sort((a,b)=>a.day.localeCompare(b.day))){
  const end=ends.find(day=>day>=sale.day);
  if(!end)continue;
  const period=periods.get(end)??{end,gross:0};
  period.gross+=sale.amount;
  if(period.gross>=800000)period.near??=sale.day;
  if(period.gross>1000000)period.excess??=new Date(Date.parse(sale.day)+30*86400000).toISOString().slice(0,10);
  periods.set(end,period);
 }
 data.registration=[...periods.values()].filter(p=>p.near);
 for(const s of sales){
  const label=s.day+' · '+s.id;
  if(s.kind==='donation'&&s.paid&&['paid','partial'].includes(s.status)&&s.amount-s.refunded>=25000&&!s.ack_sent&&!s.ack_review)
   issue(label+' · Confirm written acknowledgment for gift of $250 or more');
  if(s.ack_review)issue(label+' · Check acknowledgment delivery');
  if(s.ack_sent&&(s.kind!=='donation'||s.refunded||s.status==='void'))issue(label+' · Review changed gift after acknowledgment');
  if(s.status==='void')continue;
  if(['pending','awaiting_transfer','refund_pending'].includes(s.status))issue(label+' · Payment or refund pending');
  if(!s.paid)continue;
  if(s.bank_disputed)issue(label+' · Check the linked deposit and any competing checkout references.');
  if(s.fee===null)issue(label+' · Fee pending');
  if(['zelle','cashapp'].includes(s.method)&&!s.reconciled_at)issue(label+' · Check against statement');
  add(s.day,s.kind==='donation'?'Donations':'Purchases',s.amount);
  if(s.kind==='donation'&&s.restricted)add(s.day,'Of donations, restricted (after refunds)',s.amount-s.refunded);
  add(s.day,'Refunds',s.refunded);
  add(s.day,'Known fees',s.fee);
  add(s.day,'After refunds and known fees',s.amount-s.refunded-(s.fee??0));
 }
 return data;
}
function cents(value){
 if(value==null||value==='')return 0;
 if(!Number.isFinite(value)||value<0||value>999999999||Math.abs(value*100-Math.round(value*100))>0.00002)return null;
 return Math.round(value*100);
}
function sheetDate(serial){
 return Number.isInteger(serial)&&serial>=36526&&serial<73051?new Date((serial-25569)*86400000).toISOString().slice(0,10):null;
}
const checkout=/^TMC-[A-HJ-NP-Z2-9]{8}$/i;

// Compare only the register-owned projection. A manual log entry without
// a register ID is never evidence that a particular payment was received.
function donationReport(sales,rows){
 const {data,issue,add}=report(),seen=new Map();
 for(const [,,,id] of rows)if(id){
  const key=String(id).trim().toLowerCase();
  if(key)seen.set(key,(seen.get(key)||0)+1);
 }
 const byId=new Map(sales.map(s=>[s.id.toLowerCase(),s]));
 for(const [index,[amount,date,,id,method,status]] of rows.entries()){
  const label='Donation log row '+(index+2);
  if(!id||!String(id).trim()){
   if(!amount&&!date&&!method&&!status)continue;
   if(method||status)issue(label+' · Missing register ID');
   else if(!cents(amount)||!sheetDate(date))issue(label+' · Check amount or date');
   else{
    add(sheetDate(date),'Gifts without register IDs (unverified)',cents(amount));
    data.manual=(data.manual||0)+1;
   }
   continue;
  }
  const key=String(id).trim().toLowerCase(),s=byId.get(key);
  if(!s?.paid||seen.get(key)>1){issue(label+' · '+(seen.get(key)>1?'Duplicate':'Unknown or unpaid')+' register ID');continue;}
  const expected=donationValues(s);
  if(amount==null||amount===''||cents(amount)!==expected.cents||sheetDate(date)!==s.gift_day||
     method!==expected.method||status!==expected.status)issue(label+' · Register values differ');
  else{
   data.linked++;
   if(expected.gift)add(s.gift_day,'Register gifts after refunds',expected.cents);
  }
 }
 for(const s of sales)if(s.kind==='donation'&&s.status!=='void'&&s.paid&&!seen.has(s.id.toLowerCase()))
  issue('Donation log: Missing register ID '+s.id);
 return data;
}

// The closed Xpress book has a running balance and a separate breakdown of
// proceeds. Verify the breakdown against the bank rows, never add both.
function historicalFunds(rows,issue){
 const [summary,balances,,,header,...body]=rows;
 if(!rows.length){issue('Xpress · Check historical ledger access and the Bank ledger tab.');return null;}
 const fail=()=>{issue('Xpress · Check historical balances and proceeds breakdown');return null;};
 if(summary?.[0]!=='Bank credits'||header?.join('|')!=='Date|Description|In|Out|Balance')return fail();
 let incoming=0,outgoing=0,lastDay='',payouts=0,lemonade=0,founder=0,presentation=0,shirt=0;
 const seen=new Set(),totals=new Map();
 for(const [i,[date,label,inflow,outflow,balance]] of body.entries()){
  if(!date&&label){
   if(totals.has(label))return fail();
   totals.set(label,cents(inflow));
   continue;
  }
  if((!date&&!label&&!inflow&&!outflow)||date==='Fundraising and platform totals')continue;
  const day=sheetDate(date),credit=cents(inflow),debit=cents(outflow);
  const key=[day,label,credit,debit].join('|');
  if(!day||day<lastDay||!label||credit===null||debit===null||!!credit===!!debit||seen.has(key))return fail();
  seen.add(key);
  lastDay=day;
  incoming+=credit;
  outgoing+=debit;
  if(incoming-outgoing!==cents(balance))return fail();
  if(!credit){
   if(!/reimbursement|bank fee|filing fee|incorporation|transfer|withdrawal/i.test(label))return fail();
   continue;
  }
  switch(label){
   case 'GoFundMe payout': payouts+=credit;break;
   case 'Lemonade stand proceeds':
   case 'Lemonade stand — Cash App transfer': lemonade+=credit;break;
   // Both entries are confirmed gifts in the closed book. Only the gift
   // entering TMC belongs here, never the donor's source of funds.
   case 'Founder contribution':
   case 'Founder contribution — Cash App transfer': founder+=credit;break;
   case 'Presentation donations': presentation+=credit;break;
   case 'Shirt proceeds and reimbursement adjustment': shirt+=credit;break;
   case 'Bank fee refund': break;
   default: return fail();
  }
 }
 const gross=totals.get('GoFundMe gross'),proceeds=totals.get('Recorded net shirt proceeds');
 if(!lastDay||cents(balances?.[0])!==incoming||cents(balances[1])!==outgoing||
    cents(balances[2])!==incoming-outgoing||cents(balances[3])!==incoming-outgoing||
    !gross||!payouts||gross<payouts||payouts!==totals.get('GoFundMe payouts')||
    gross-payouts!==totals.get('GoFundMe gross-to-net difference')||
    lemonade!==totals.get('Lemonade stand total')||presentation!==totals.get('Presentation donations')||
    founder!==totals.get('Founder cash funding (incl. Cash App)')||
    !proceeds||proceeds>shirt)return fail();
 const amount=gross+lemonade+presentation+founder+proceeds;
 if(amount!==totals.get('Total identified cash receipts'))return fail();
 return {amount,lastDay,balance:incoming-outgoing};
}

// A deposit can settle several register receipts. A plausible batch is a
// reason to review an unlinked deposit, never a reason to link a payment.
const possibleCashBatch=`t.method='bank' AND t.kind='income' AND t.matched_sale IS NULL
 AND EXISTS(SELECT 1 FROM pos_sales s WHERE NOT s.sandbox AND s.method='cash' AND s.status<>'void'
  AND s.paid_at >= ((t.tx_date-5)::timestamp AT TIME ZONE 'America/New_York')
  AND s.paid_at < ((t.tx_date+1)::timestamp AT TIME ZONE 'America/New_York')
  AND s.amount<=t.amount HAVING sum(s.amount)>=t.amount)`;

function ledgerReport(sales,rows,bank=[],history){
 const {data,issue,add}=report();
 const historical=history?historicalFunds(history,issue):null;
 const today=new Date().toISOString().slice(0,10);
 const normalize=v=>String(v??'').trim().replace(/^#/,'').toLowerCase();
 const references=new Map(),returns=new Map(),deposits=new Map();
 function index(map,key,value){
  key=normalize(key);
  if(key)map.set(key,map.has(key)&&map.get(key)!==value?null:value);
 }
 for(const sale of sales){
  for(const ref of [sale.id,sale.payment_ref,sale.reference,sale.square_order_id])index(references,ref,sale);
  index(returns,sale.refund_id,sale);
 }
 for(const tx of bank){
  for(const ref of [tx.id,'PLAID-'+tx.id,tx.payment_ref,tx.matched_sale])index(deposits,ref,tx);
 }
 const categories=new Map([
  ['Donation','Donations'],['Purchase','Purchases'],['Fundraising','Fundraising'],['Other income','Other income'],
  ['Restricted donation','Restricted donations'],['Expense','Expenses'],['Reimbursement','Reimbursements'],
  ['Fee','Fees'],['Refund','Refunds'],['Transfer','Transfers']
 ]);
 const incomeTypes=new Set(['Donation','Purchase','Restricted donation','Fundraising']);
 const entries=[],counts=new Map(),refunds=new Map(),fees=new Map(),booked=new Set();
 const batches=new Map(),cashReceipts=[],transfers=new Set(),bankRefunds=new Set();
 let uncertainRefund=false,money_added=0;
 for(const [i,[serial,account,type,incoming,outgoing,reference]] of rows.entries()){
  if(![serial,account,type,incoming,outgoing,reference].some(v=>v!=null&&v!==''))continue;
  const label='Transactions row '+(i+9),key=normalize(reference);
  const credit=cents(incoming),debit=cents(outgoing),day=sheetDate(serial);
  const income=incomeTypes.has(type);
  if(!day||day>today||!String(account??'').trim()||!categories.has(type)||credit===null||debit===null||!!credit===!!debit||
     income&&!credit||['Fee','Refund','Expense','Reimbursement'].includes(type)&&!debit){
   issue(label+' · Check date, account, type or amounts');
   if(type==='Refund')uncertainRefund=true;
   continue;
  }
  // All aliases must converge on one payment and at most one bank row.
  // A refund ID identifies a return, never a new receipt.
  const tx=deposits.get(key);
  const candidates=[references.get(key)];
  if(type==='Refund')candidates.push(returns.get(key));
  if(tx)for(const ref of [tx.matched_sale,tx.payment_ref,'PLAID-'+tx.id])candidates.push(references.get(normalize(ref)));
  const sale=candidates.find(Boolean);
  const links=[tx];
  if(sale)for(const ref of [sale.id,sale.payment_ref,sale.reference])links.push(deposits.get(normalize(ref)));
  const bankTx=links.find(Boolean);
  const ambiguous=candidates.some(s=>s!==undefined&&s!==sale)||links.some(t=>t!==undefined&&t!==bankTx)||
   (sale&&bankTx?.matched_sale&&bankTx.matched_sale!==sale.id)||
   (sale&&bankTx?.method&&bankTx.method!=='bank'&&bankTx.method!==sale.method)||
   (sale&&bankTx?.payment_ref&&normalize(bankTx.payment_ref)!==normalize(sale.payment_ref));
  // Existing manual batches share a confirmation label, not a payment ID.
  const confirmed=key==='user-confirmed total';
  if(income&&account==='Cash'&&(confirmed||sale?.method==='cash'&&sale.paid&&sale.status!=='void'))
   cashReceipts.push({serial,credit});
  if(credit&&(income&&confirmed||type==='Transfer')){
   if(!batches.has(credit))batches.set(credit,[]);
   batches.get(credit).push(serial);
  }
  const id=sale?.id||bankTx?.id||(confirmed?[day,credit].join('|'):key);
  if(type==='Transfer'&&id)transfers.add(id);
  if(income&&id)counts.set(id,(counts.get(id)||0)+1);
  // Two equal returns on one day need independent proof if the register
  // cannot confirm their combined amount. Bank ID aliases identify one deposit.
  if(type==='Refund'&&bankTx&&!sale){
   const key=[bankTx.id,day,debit].join('|');
   if(bankRefunds.has(key)){
    issue(label+' · Possible duplicate refund. Check both returns.');
    uncertainRefund=true;
    continue;
   }
   bankRefunds.add(key);
  }
  if((type==='Refund'||type==='Fee')&&id){
   const sums=type==='Refund'?refunds:fees;
   sums.set(id,(sums.get(id)||0)+debit);
  }
  entries.push({label,key,serial,day,account,type,credit,debit,income,id,sale,bankTx,ambiguous,confirmed});
 }
 for(const {label,key,serial,day,account,type,credit,debit,income,id,sale,bankTx,ambiguous,confirmed} of entries){
  if(ambiguous||income&&(counts.get(id)>1||transfers.has(id))){
   issue(label+' · Repeated or conflicting payment reference, excluded');
   if(type==='Refund')uncertainRefund=true;
   continue;
  }
  const group=account==='Nonprofit checking'?'Checking':account==='Cash'?'Cash':'Other accounts';
  add(day,group+' · '+categories.get(type)+(credit?' in':' out'),credit||debit);
  if(!key)issue(label+' · Missing receipt or reference');
  else if(!sale&&(uuid.test(key)||checkout.test(key)))issue(label+' · Unknown register reference');
  if(type==='Refund'||type==='Fee'){
   const refund=type==='Refund',sum=(refund?refunds:fees).get(id);
   if(!counts.has(id)||counts.get(id)!==1||sale&&(!sale.paid||sum!==(refund?sale.refunded:sale.fee))){
    issue(label+' · Check '+type.toLowerCase()+' against original payment');
    if(refund&&!sale)uncertainRefund=true;
   }
   continue;
  }
  if(!income){
   if(bankTx&&credit){
    if(bankTx.amount!==credit||type==='Transfer'&&bankTx.kind!=='transfer')issue(label+' · Bank classification or amount differs');
    else booked.add(bankTx.id);
   }
   continue;
  }
  if(historical&&day<=historical.lastDay){issue(label+' · Overlaps Xpress records, excluded');continue;}
  if(bankTx&&(bankTx.pending||bankTx.kind!=='income'||bankTx.amount!==credit||
     !['matched','reviewed'].includes(bankTx.review_state))){
   issue(label+' · Check bank status, type or amount');continue;
  }
  let refunded=refunds.get(id)||0;
  if(sale){
   const verified=sale.method==='cash'||sale.method==='card'&&sale.verification==='provider_verified'||
    ['zelle','cashapp'].includes(sale.method)&&sale.reconciled_at;
   const expected=sale.kind==='purchase'?'Purchase':sale.restricted?'Restricted donation':'Donation';
   if(!verified||sale.bank_disputed||!sale.paid||!['paid','partial','refunded'].includes(sale.status)||credit!==sale.amount||day!==sale.day||
      (type!==expected&&!(expected==='Purchase'&&type==='Fundraising'))){
    issue(label+' · Check register date, amount, type or payment state');continue;
   }
   data.linked++;
   if(sale.refunded!==refunded)issue(label+' · Reconcile refund with register');
   if(sale.fee&&(fees.get(id)||0)!==sale.fee)issue(label+' · Reconcile fee with register');
   if(refunded>sale.refunded){uncertainRefund=true;continue;}
   refunded=sale.refunded;
  }else{
   // Amounts can indicate overlap but can never establish a link. A deposit
   // may settle a prior cash batch or a set of register payments.
   const overlap=sales.some(s=>s.paid&&s.status!=='void'&&
    (confirmed?s.day===day:s.amount===credit&&Math.abs(Date.parse(day)-Date.parse(s.day))<=5*86400000));
   const possibleBatch=batches.get(credit)?.some(date=>Math.abs(date-serial)<=5);
   const deposit=bankTx?.method==='bank'||confirmed&&account==='Nonprofit checking';
   if(bankTx?.possible_cash_batch||deposit&&cashReceipts.reduce((sum,r)=>
     r.serial<=serial&&serial-r.serial<=5&&r.credit<=credit?sum+r.credit:sum,0)>=credit){
    issue(label+' · Possible cash deposit. Confirm the source or record it as a transfer.');
    if(bankTx)booked.add(bankTx.id);
    continue;
   }
   const direct=bankTx&&!bankTx.matched_sale&&!bankTx.payment_ref&&bankTx.day===day&&
    !['square','gofundme'].includes(bankTx.method)&&!possibleBatch;
   if(overlap||!confirmed&&!direct){
    issue(label+' · No unique payment link, review independently');continue;
   }
  }
  if(type==='Purchase'&&!sale?.fundraising){issue(label+' · Confirm fundraiser proceeds');continue;}
  if(refunded>credit){issue(label+' · Refund exceeds payment');uncertainRefund=true;continue;}
  if(bankTx)booked.add(bankTx.id);
  money_added+=credit-refunded;
 }
 for(const sale of sales)if(sale.paid&&sale.status!=='void'&&!counts.has(sale.id))
  issue(sale.day+' · Missing verified ledger entry for '+sale.id);
 for(const tx of bank)if(tx.kind==='income'&&!tx.pending&&tx.review_state!=='ignored'&&!booked.has(tx.id))
  issue(tx.day+' · Bank deposit without a verified ledger link. Check for a transfer or batched payout.');
 if(historical?.balance){
  const closing=entries.filter(r=>r.account==='Nonprofit checking'&&r.type==='Transfer'&&
   r.credit===historical.balance&&r.day>historical.lastDay);
  issue(closing.length===1?'Xpress · Missing closing withdrawal for '+closing[0].label+' (transfer excluded)':
   'Xpress · Check remaining balance and transfer to checking.');
 }
 if(history===null)issue('Xpress · Connect the historical ledger to calculate lifetime proceeds.');
 if(uncertainRefund)issue('Resolve unlinked refunds before publishing the fundraising total.');
 if(!entries.length)issue('No valid ledger entries. Check the Transactions tab.');
 if(historical&&!uncertainRefund&&entries.length){
  const money_from_og_account=historical.amount;
  data.fundraising={money_added,money_from_og_account,total_raised:money_added+money_from_og_account};
 }
 return data;
}

// Build missing, verified, non-duplicate rows for the Transactions tab.
// Manual entries and existing linked rows are never overwritten.
function buildLedgerEntries(sales,rows,bank=[],historicalLastDay=null){
 const today=new Date().toISOString().slice(0,10);
 const normalize=v=>String(v??'').trim().replace(/^#/,'').toLowerCase();
 const references=new Map(),returns=new Map(),deposits=new Map();
 const index=(map,key,value)=>{
  key=normalize(key);
  if(key)map.set(key,map.has(key)&&map.get(key)!==value?null:value);
 };
 for(const sale of sales){
  for(const ref of [sale.id,sale.payment_ref,sale.reference,sale.square_order_id])index(references,ref,sale);
  index(returns,sale.refund_id,sale);
 }
 for(const tx of bank){
  for(const ref of [tx.id,'PLAID-'+tx.id,tx.payment_ref,tx.matched_sale])index(deposits,ref,tx);
 }
 const incomeTypes=new Set(['Donation','Purchase','Restricted donation','Fundraising']);
 const existingIncome=new Set(),existingRefunds=new Map(),existingFees=new Map();
 const existingBank=new Set(),existingKeys=new Set(),batchDates=new Map();
 for(const [serial,,type,incoming,outgoing,reference] of rows){
  if(![serial,type,incoming,outgoing,reference].some(v=>v!=null&&v!==''))continue;
  const key=normalize(reference),credit=cents(incoming),debit=cents(outgoing);
  if(key)existingKeys.add(key);
  if(credit&&(incomeTypes.has(type)&&key==='user-confirmed total'||type==='Transfer')){
   if(!batchDates.has(credit))batchDates.set(credit,[]);
   batchDates.get(credit).push(serial);
  }
  const tx=deposits.get(key);
  const candidates=[references.get(key)];
  if(type==='Refund')candidates.push(returns.get(key));
  if(tx)for(const ref of [tx.matched_sale,tx.payment_ref,'PLAID-'+tx.id])candidates.push(references.get(normalize(ref)));
  const sale=candidates.find(Boolean);
  const bankTx=tx||(sale&&[sale.id,sale.payment_ref,sale.reference].map(r=>deposits.get(normalize(r))).find(Boolean));
  const id=sale?.id||bankTx?.id||key;
  if(bankTx?.id)existingBank.add(bankTx.id);
  if(incomeTypes.has(type)&&id&&credit)existingIncome.add(id);
  if(type==='Refund'&&id&&debit)existingRefunds.set(id,(existingRefunds.get(id)||0)+debit);
  if(type==='Fee'&&id&&debit)existingFees.set(id,(existingFees.get(id)||0)+debit);
 }
 const validDay=day=>typeof day==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(day)&&day<=today&&(!historicalLastDay||day>historicalLastDay);
 const entries=[],addedIncome=new Set();
 for(const sale of [...sales].sort((a,b)=>(a.day||'').localeCompare(b.day||'')||String(a.id).localeCompare(String(b.id)))){
  const verified=sale.method==='cash'||sale.method==='card'&&sale.verification==='provider_verified'||
   ['zelle','cashapp'].includes(sale.method)&&Boolean(sale.reconciled_at);
  if(!verified||sale.bank_disputed||!sale.paid||!['paid','partial','refunded'].includes(sale.status)||!validDay(sale.day))continue;
  const ref=[sale.payment_ref,sale.id,sale.reference].find(r=>r&&references.get(normalize(r))===sale)||sale.id;
  const account=sale.method==='cash'?'Cash':'Nonprofit checking';
  const type=sale.kind==='purchase'?'Purchase':sale.restricted?'Restricted donation':'Donation';
  const title=String(sale.title||'Register entry').slice(0,120);
  if(!existingIncome.has(sale.id)&&!existingKeys.has(normalize(ref))&&sale.amount>0){
   entries.push({key:'sale:'+sale.id,day:sale.day,account,type,description:title,moneyIn:sale.amount/100,moneyOut:0,reference:ref});
   existingIncome.add(sale.id);
   addedIncome.add(sale.id);
  }
  if(!existingIncome.has(sale.id)&&!addedIncome.has(sale.id))continue;
  const missingFee=(sale.fee||0)-(existingFees.get(sale.id)||0);
  if(sale.fee>0&&missingFee>0){
   entries.push({key:'fee:'+sale.id+':'+sale.fee,day:sale.day,account,type:'Fee',
    description:'Processing fee · '+title,moneyIn:0,moneyOut:missingFee/100,reference:ref});
  }
  const missingRefund=(sale.refunded||0)-(existingRefunds.get(sale.id)||0);
  if(sale.refunded>0&&missingRefund>0){
   const refundRef=sale.refund_id&&returns.get(normalize(sale.refund_id))===sale&&!references.has(normalize(sale.refund_id))?sale.refund_id:ref;
   entries.push({key:'refund:'+sale.id+':'+sale.refunded,day:sale.day,account,type:'Refund',
    description:'Refund · '+title,moneyIn:0,moneyOut:missingRefund/100,reference:refundRef});
  }
 }
 for(const tx of [...bank].sort((a,b)=>(a.day||'').localeCompare(b.day||'')||String(a.id).localeCompare(String(b.id)))){
  if(tx.pending||tx.review_state==='ignored'||tx.matched_sale||existingBank.has(tx.id)||!validDay(tx.day))continue;
  const ref='PLAID-'+tx.id;
  if(existingKeys.has(normalize(ref)))continue;
  const desc=[tx.category,tx.label].filter(Boolean).join(' · ').slice(0,120)||'Bank transaction';
  if(tx.kind==='expense'&&tx.amount<0){
   entries.push({key:'bank:'+tx.id,day:tx.day,account:'Nonprofit checking',type:'Expense',
    description:desc,moneyIn:0,moneyOut:(-tx.amount)/100,reference:ref});
  }else if(tx.kind==='transfer'&&tx.amount!==0){
   entries.push({key:'bank:'+tx.id,day:tx.day,account:'Nonprofit checking',type:'Transfer',
    description:desc,moneyIn:tx.amount>0?tx.amount/100:0,moneyOut:tx.amount<0?(-tx.amount)/100:0,reference:ref});
  }else if(tx.kind==='income'&&tx.amount>0&&tx.review_state==='reviewed'&&!tx.payment_ref&&
           !['square','gofundme'].includes(tx.method)&&!tx.possible_cash_batch){
   const txMs=Date.parse(tx.day);
   const txSerial=Math.round(txMs/86400000)+25569;
   const saleOverlap=sales.some(s=>s.paid&&s.status!=='void'&&s.amount===tx.amount&&Math.abs(txMs-Date.parse(s.day))<=5*86400000);
   const bankOverlap=bank.some(b=>b.id!==tx.id&&b.amount===tx.amount&&Math.abs(txMs-Date.parse(b.day))<=5*86400000);
   const batchOverlap=batchDates.get(tx.amount)?.some(d=>Math.abs(d-txSerial)<=5);
   if(saleOverlap||bankOverlap||batchOverlap)continue;
   entries.push({key:'bank:'+tx.id,day:tx.day,account:'Nonprofit checking',
    type:tx.fundraiser?'Fundraising':'Other income',description:desc,moneyIn:tx.amount/100,moneyOut:0,reference:ref});
  }
 }
 return entries;
}

// Preserve the register history while withholding disputed receipts from
// fundraising and acknowledgments until the linked deposit is verified.
// A later Plaid update can contradict a link even after a manager reviews
// it. Another deposit with the same checkout must be resolved separately.
const disputedBankLink=`(EXISTS(SELECT 1 FROM pos_bank_transactions t WHERE t.matched_sale=s.id
 AND (t.pending OR t.review_state<>'matched' OR t.kind<>'income' OR t.amount<>s.amount
  OR t.method NOT IN ('bank',s.method)
  OR t.payment_ref IS NOT NULL AND t.payment_ref IS DISTINCT FROM s.payment_ref))
 OR EXISTS(SELECT 1 FROM pos_bank_transactions t JOIN pos_plaid_accounts a ON a.account_id=t.account_id AND a.included
  WHERE t.payment_ref=s.payment_ref AND t.matched_sale IS DISTINCT FROM s.id
   AND t.amount>0 AND t.review_state<>'ignored'))`;

async function refreshFinance(db,sheet,env=process.env){
 if(!liveDeployment(env))return;
 const {generalId}=require('./pos-store');
 const {rows:sales}=await db.query(`SELECT s.id,s.title,s.payment_ref,s.reference,s.refund_id,s.square_order_id,s.verification,
  s.fundraiser<>$1 AS fundraising,s.kind,s.method,s.amount,s.refunded,s.fee,s.status,s.reconciled_at,
  ${disputedBankLink} AS bank_disputed,s.paid_at IS NOT NULL AS paid,COALESCE(s.donor->>'restriction','')<>'' AS restricted,
  to_char(COALESCE(s.paid_at,s.created_at) AT TIME ZONE 'America/New_York','YYYY-MM-DD') AS day,
  COALESCE(NULLIF(s.donor->>'date',''),to_char(s.paid_at AT TIME ZONE 'America/New_York','YYYY-MM-DD')) AS gift_day,
  d.ack_sent,d.ack_review FROM pos_sales s LEFT JOIN pos_donation_sync d ON d.sale=s.id
  WHERE NOT s.sandbox ORDER BY s.created_at DESC,s.id`,[generalId]);
 async function save(source,load){
  let result;
  try{result=await load();}
  catch(error){
   if(error instanceof RangeError){
    await db.query(`INSERT INTO pos_financial_review(source,unavailable,report) VALUES($1,true,$2)
     ON CONFLICT(source) DO UPDATE SET unavailable=true,report=EXCLUDED.report`,[source,{configError:'Check fiscal year settings.'}]);
    return;
   }
   await db.query(`INSERT INTO pos_financial_review(source,unavailable) VALUES($1,true)
    ON CONFLICT(source) DO UPDATE SET unavailable=true`,[source]);
   return;
  }
  await db.query(`INSERT INTO pos_financial_review(source,checked_at,report) VALUES($1,NOW(),$2)
   ON CONFLICT(source) DO UPDATE SET report=EXCLUDED.report,checked_at=NOW(),unavailable=false`,[source,result]);
 }
 await save('Register',()=>registerReport(sales));
 if(env.GOOGLE_SHEETS_CREDENTIALS_JSON){
  await save('Donation log',async()=>donationReport(sales,await sheet.donationRows()));
  if(env.TMC_FINANCIAL_LEDGER_ID)await save('Current ledger',async()=>{
   const {rows:bank}=await db.query(`SELECT t.id,t.payment_ref,t.matched_sale,t.tx_date::text AS day,
    t.amount,t.kind,t.method,t.category,t.label,t.fundraiser,t.pending,t.review_state,(${possibleCashBatch}) AS possible_cash_batch FROM pos_bank_transactions t
    JOIN pos_plaid_accounts a ON a.account_id=t.account_id AND a.included
    WHERE t.matched_sale IS NOT NULL OR t.review_state<>'ignored'`);
   let history=null;
   if(env.TMC_HISTORICAL_LEDGER_ID){
    try{history=await sheet.historicalRows(env.TMC_HISTORICAL_LEDGER_ID)??[];}
    catch{history=[];}
   }
   let rows=await sheet.ledgerRows(env.TMC_FINANCIAL_LEDGER_ID);
   let syncWarning=null;
   const historical=history?historicalFunds(history,()=>{}):null;
   if(typeof sheet.syncLedgerEntries==='function'&&(!env.TMC_HISTORICAL_LEDGER_ID||historical)){
    try{
     const missing=buildLedgerEntries(sales,rows,bank,historical?.lastDay??null);
     const synced=await sheet.syncLedgerEntries(env.TMC_FINANCIAL_LEDGER_ID,missing);
     if(synced?.written>0)rows=await sheet.ledgerRows(env.TMC_FINANCIAL_LEDGER_ID);
    }catch{
     syncWarning='Automatic ledger sync could not write to Transactions. Confirm the Google account has edit access and headers match.';
    }
   }
   const result=ledgerReport(sales,rows,bank,history);
   if(syncWarning){
    result.count++;
    result.issues.unshift(syncWarning);
   }
   return result;
  });
 }
}

const acknowledgmentsEnabled=env=>liveDeployment(env)&&env.TMC_DONATION_ACKNOWLEDGMENTS==='true'&&Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM);
const eligible=`NOT s.sandbox AND s.kind='donation' AND s.status='paid' AND s.refunded=0 AND s.paid_at IS NOT NULL
 AND s.donor->>'contact'='true' AND s.donor->>'acknowledge'='true' AND s.items='[]'::jsonb
 AND (s.method='cash' OR s.method='card' AND s.verification='provider_verified'
      OR s.method IN ('cashapp','zelle') AND s.reconciled_at IS NOT NULL)
 AND NOT ${disputedBankLink}
 AND NOT EXISTS(SELECT 1 FROM newsletter_consent n WHERE lower(n.email)=lower(s.donor->>'email') AND n.status IN ('suppressed','unsubscribed'))`;
async function acknowledgeDonation(db,env=process.env,send=sendEmail){
 if(!acknowledgmentsEnabled(env))return false;
 const claim=randomUUID();
 const {rows:[gift]}=await db.query(`WITH pending AS (
  SELECT d.sale FROM pos_donation_sync d JOIN pos_sales s ON s.id=d.sale
  WHERE d.ack_sent IS NULL AND NOT d.ack_review AND (d.ack_after IS NULL OR d.ack_after<=NOW())
   AND s.paid_at<=NOW()-INTERVAL '10 minutes' AND (${eligible} OR d.ack_first IS NOT NULL)
  ORDER BY s.paid_at LIMIT 1 FOR UPDATE OF d SKIP LOCKED
 ) UPDATE pos_donation_sync d SET ack_claim=$1,ack_after=NOW()+INTERVAL '90 seconds'
  FROM pending q,pos_sales s WHERE q.sale=d.sale AND s.id=q.sale
  RETURNING s.id,s.amount,s.revision,s.donor->>'email' AS email,
   COALESCE(NULLIF(s.donor->>'date',''),to_char(s.paid_at AT TIME ZONE 'America/New_York','YYYY-MM-DD')) AS day,
   d.ack_digest,d.ack_attempts,(d.ack_first<=NOW()-INTERVAL '23 hours' OR s.paid_at<NOW()-INTERVAL '30 days') AS expired`,[claim]);
 if(!gift)return false;
 const review=()=>db.query('UPDATE pos_donation_sync SET ack_review=true,ack_claim=NULL WHERE sale=$1 AND ack_claim=$2',[gift.id,claim]);
 const paragraphs=['Thank you for your contribution to The Moral Coalition.','No goods or services were provided in exchange for this contribution.'];
 const details=[['Donation','USD $'+(gift.amount/100).toFixed(2)],['Date',gift.day],['Receipt',gift.id]];
 const mail={to:emailAddress(gift.email),subject:'Your donation to The Moral Coalition',
  text:[...paragraphs,...details.map(row=>row.join(': '))].join('\n\n'),
  html:renderEmail({title:'Thank you for your donation',paragraphs,details}),idempotencyKey:'tmc-donation-'+gift.id};
 const digest=emailAttemptDigest(mail,env);
 if(!mail.to||!/^\d{4}-\d\d-\d\d$/.test(gift.day)||Date.parse(gift.day)>Date.now()||gift.expired||gift.ack_attempts>=6||gift.ack_digest&&gift.ack_digest!==digest){await review();return true;}
 const marked=await db.query(`UPDATE pos_donation_sync d SET ack_attempts=ack_attempts+1,ack_digest=$3,
  ack_first=COALESCE(ack_first,NOW()) FROM pos_sales s WHERE d.sale=$1 AND d.ack_claim=$2 AND s.id=d.sale
  AND s.revision=$4 AND ${eligible}`,[gift.id,claim,digest,gift.revision]);
 if(!marked.rowCount){await review();return true;}
 try{await send(mail,env);}
 catch(error){
  if([400,401,403,422].includes(error.providerStatus)||gift.ack_attempts>=5)await review();
  else await db.query(`UPDATE pos_donation_sync SET ack_claim=NULL,ack_after=NOW()+$3::int*INTERVAL '1 second'
   WHERE sale=$1 AND ack_claim=$2`,[gift.id,claim,emailBackoffSeconds(gift.ack_attempts,error.retryAfter)]);
  return true;
 }
 await db.query(`WITH sent AS (
  UPDATE pos_donation_sync SET ack_sent=NOW(),ack_claim=NULL WHERE sale=$1 AND ack_claim=$2 RETURNING sale
 ) INSERT INTO pos_audit(sale,fundraiser,actor,action,detail)
 SELECT s.id,s.fundraiser,'Portal','Donation acknowledgment','Accepted by email provider'
 FROM sent JOIN pos_sales s ON s.id=sent.sale`,[gift.id,claim]);
 return true;
}
module.exports={schema,possibleCashBatch,disputedBankLink,refreshFinance,registerReport,donationReport,ledgerReport,buildLedgerEntries,acknowledgeDonation,acknowledgmentsEnabled};
