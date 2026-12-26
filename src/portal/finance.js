'use strict';
const {createHash,randomUUID}=require('node:crypto');
const {emailAddress,sendEmail}=require('../notifications/email-delivery');
const {renderEmail}=require('../notifications/email-template');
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
 return {data,issue,add};
}
function registerReport(sales){
 const {data,issue,add}=report();
 // Register gifts are a partial signal. Never add another source that might
 // already include these payments or decide the organization's exemption.
 const ends=fiscalPeriods(new Date().getUTCFullYear()+1),periods=new Map();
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
  if(s.kind==='donation'&&s.paid&&(s.status==='paid'||(s.status==='partial'&&s.amount-s.refunded>=25000))&&s.amount-s.refunded>=25000&&!s.ack_sent&&!s.ack_review)
   issue(label+' · Confirm written acknowledgment for gift of $250 or more');
  if(s.ack_review)issue(label+' · Check acknowledgment delivery');
  if(s.ack_sent&&(s.kind!=='donation'||s.refunded||s.status==='void'))issue(label+' · Review changed gift after acknowledgment');
  if(s.status==='void')continue;
  if(['pending','awaiting_transfer','refund_pending'].includes(s.status))issue(label+' · Payment or refund pending');
  if(!s.paid)continue;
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
   else add(sheetDate(date),'Gifts without register IDs (unverified)',cents(amount));
   continue;
  }
  const key=String(id).trim().toLowerCase(),s=byId.get(key);
  if(!s?.paid||seen.get(key)>1){issue(label+' · '+(seen.get(key)>1?'Duplicate':'Unknown or unpaid')+' register ID');continue;}
  const gift=s.kind==='donation'&&s.status!=='void'&&s.paid;
  if(amount===undefined||amount===''||cents(amount)!==(gift?s.amount-s.refunded:0)||sheetDate(date)!==s.gift_day||
     method!==({cash:'Cash',zelle:'Zelle',cashapp:'Cash App',card:'Card'})[s.method]||
     status!==(s.kind==='purchase'?'Corrected to purchase':s.status))issue(label+' · Register values differ');
  else{
   data.linked++;
   if(gift)add(s.gift_day,'Register gifts after refunds',cents(amount));
  }
 }
 for(const s of sales)if(s.kind==='donation'&&s.status!=='void'&&s.paid&&!seen.has(s.id))
  issue('Donation log · Missing register ID '+s.id);
 return data;
}

// Independent book and register totals: deposits may batch payments or
// already include fees. Never infer a relationship from a name or amount.
function ledgerReport(sales,rows){
 const {data,issue,add}=report();
 const references=new Map(),matches=new Map();
 for(const sale of sales)for(const ref of [sale.id,sale.payment_ref])if(ref)references.set(ref.toLowerCase(),sale);
 const categories=new Map([
  ['Donation','Donations'],['Purchase','Purchases'],['Fundraising','Fundraising'],['Other income','Other income'],
  ['Restricted donation','Restricted donations'],['Expense','Expenses'],['Reimbursement','Reimbursements'],
  ['Fee','Fees'],['Refund','Refunds'],['Transfer','Transfers']
 ]);
 const incomeTypes=new Set(['Donation','Purchase','Restricted donation','Fundraising']);
 const entries=rows.map(([serial,account,type,incoming,outgoing,reference],index)=>{
  const key=String(reference??'').trim().toLowerCase();
  const sale=references.get(key);
  const credit=cents(incoming),debit=cents(outgoing),day=sheetDate(serial);
  const empty=![serial,account,type,incoming,outgoing,reference].some(v=>v!=null&&v!=='');
  const valid=!empty&&day&&account&&categories.has(type)&&credit!==null&&debit!==null&&!!credit!==!!debit;
  // Count reference collisions only across valid incoming revenue rows so Refund/Fee or invalid rows do not hide a deposit.
  if(sale&&valid&&incomeTypes.has(type)&&credit)matches.set(sale.id,(matches.get(sale.id)||0)+1);
  return {day,account,type,key,sale,credit,debit,row:index+9,empty,valid};
 });
 for(const {day,account,type,key,sale,credit,debit,row,empty,valid} of entries){
  if(empty)continue;
  const label='Transactions row '+row;
  if(!valid){
   issue(label+' · Check date, account, type or amounts');continue;
  }
  const isIncome=incomeTypes.has(type)&&credit>0;
  if(sale&&isIncome&&matches.get(sale.id)>1){issue(label+' · Repeated payment reference, excluded');continue;}
  if(!key)issue(label+' · Missing receipt or reference');
  else if(!sale&&(uuid.test(key)||checkout.test(key)))issue(label+' · Unknown register reference');
  if(sale){
   if(type==='Refund'){
    if(!sale.paid||!debit||debit>sale.refunded)issue(label+' · Check register refund amount or payment state');
   }else if(type==='Fee'){
    if(!sale.paid||!debit||(sale.fee!==null&&debit>sale.fee))issue(label+' · Check register fee amount or payment state');
   }else{
    const expected=sale.kind==='purchase'?'Purchase':sale.restricted?'Restricted donation':'Donation';
    if(!sale.paid||sale.status==='void'||credit!==sale.amount||type!==expected||day!==sale.day)
     issue(label+' · Check register date, amount, type or payment state');
    else data.linked++;
   }
  }else if(incomeTypes.has(type))
   issue(label+' · No unique register link, review independently');
  const accountGroup=account==='Nonprofit checking'?'Checking':account==='Cash'?'Cash':'Other accounts';
  add(day,accountGroup+' · '+categories.get(type)+(credit?' in':' out'),credit||debit);
 }
 return data;
}

async function refreshFinance(db,sheet,env=process.env){
 if(!liveDeployment(env))return;
 const {rows:sales}=await db.query(`SELECT s.id,s.payment_ref,s.kind,s.method,s.amount,s.refunded,s.fee,s.status,s.reconciled_at,
  s.paid_at IS NOT NULL AS paid,COALESCE(s.donor->>'restriction','')<>'' AS restricted,
  to_char(COALESCE(s.paid_at,s.created_at) AT TIME ZONE 'America/New_York','YYYY-MM-DD') AS day,
  COALESCE(NULLIF(s.donor->>'date',''),to_char(s.paid_at AT TIME ZONE 'America/New_York','YYYY-MM-DD')) AS gift_day,
  d.ack_sent,d.ack_review FROM pos_sales s LEFT JOIN pos_donation_sync d ON d.sale=s.id
  WHERE NOT s.sandbox ORDER BY s.created_at DESC,s.id`);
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
  if(env.TMC_FINANCIAL_LEDGER_ID)await save('Current ledger',async()=>ledgerReport(sales,await sheet.ledgerRows(env.TMC_FINANCIAL_LEDGER_ID)));
 }
}

const acknowledgmentsEnabled=env=>liveDeployment(env)&&env.TMC_DONATION_ACKNOWLEDGMENTS==='true'&&Boolean(env.RESEND_API_KEY&&env.EMAIL_FROM);
const eligible=`NOT s.sandbox AND s.kind='donation' AND s.status='paid' AND s.refunded=0 AND s.paid_at IS NOT NULL
 AND s.donor->>'contact'='true' AND s.donor->>'acknowledge'='true' AND s.items='[]'::jsonb
 AND (s.method='cash' OR s.method='card' AND s.verification='provider_verified'
      OR s.method IN ('cashapp','zelle') AND s.reconciled_at IS NOT NULL)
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
 const digest=createHash('sha256').update(JSON.stringify([env.RESEND_API_KEY,env.EMAIL_FROM,mail])).digest('hex');
 if(!mail.to||!/^\d{4}-\d\d-\d\d$/.test(gift.day)||Date.parse(gift.day)>Date.now()||gift.expired||gift.ack_attempts>=6||gift.ack_digest&&gift.ack_digest!==digest){await review();return true;}
 const marked=await db.query(`UPDATE pos_donation_sync d SET ack_attempts=ack_attempts+1,ack_digest=$3,
  ack_first=COALESCE(ack_first,NOW()) FROM pos_sales s WHERE d.sale=$1 AND d.ack_claim=$2 AND s.id=d.sale
  AND s.revision=$4 AND ${eligible}`,[gift.id,claim,digest,gift.revision]);
 if(!marked.rowCount){await review();return true;}
 try{await send(mail,env);}
 catch(error){
  if([400,401,403,422].includes(error.providerStatus)||gift.ack_attempts>=5)await review();
  else await db.query(`UPDATE pos_donation_sync SET ack_claim=NULL,ack_after=NOW()+$3::int*INTERVAL '1 second'
   WHERE sale=$1 AND ack_claim=$2`,[gift.id,claim,Math.max(120*2**gift.ack_attempts,error.retryAfter||0)]);
  return true;
 }
 await db.query(`WITH sent AS (
  UPDATE pos_donation_sync SET ack_sent=NOW(),ack_claim=NULL WHERE sale=$1 AND ack_claim=$2 RETURNING sale
 ) INSERT INTO pos_audit(sale,fundraiser,actor,action,detail)
 SELECT s.id,s.fundraiser,'Portal','Donation acknowledgment','Accepted by email provider'
 FROM sent JOIN pos_sales s ON s.id=sent.sale`,[gift.id,claim]);
 return true;
}
module.exports={schema,refreshFinance,registerReport,donationReport,ledgerReport,acknowledgeDonation,acknowledgmentsEnabled};
