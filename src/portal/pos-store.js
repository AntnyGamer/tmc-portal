'use strict';
const {createHash,randomBytes}=require('node:crypto');
const {httpError}=require('../http-error');
const {acknowledgmentsEnabled}=require('./finance');
const {easternDay,normalizeRef}=require('../data/donation-sheet');
const {emailAddress}=require('../notifications/email-delivery');
const {allowed}=require('./permissions');
const {liveDeployment}=require('./deployment-env');
const practice=()=>!liveDeployment();
const {makeQR}=require('./qr');
const WINDOW_BEFORE_MS=2*60_000;
const WINDOW_AFTER_MS=24*60*60_000;

// Keep immutable sale snapshots even if an account or a product later disappears.
// The ledger is authoritative; the donation sheet is a separate projection.
const CARD_MIN_CENTS=100;
const generalId='00000000-0000-4000-8000-000000000001';
const REF_ALPHABET='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const REF_TOKEN=/\bTMC-[A-HJ-NP-Z2-9]{8}\b/gi;
const schema=`
 CREATE TABLE IF NOT EXISTS pos_fundraisers (
  id UUID PRIMARY KEY, name VARCHAR(90) NOT NULL, active BOOLEAN NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, config JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 INSERT INTO pos_fundraisers(id,name,active,config) VALUES ('${generalId}','General register',true,'{"presets":[500,1000,2000,5000],"products":[],"methods":["cash","card"],"instructions":{},"operators":[]}'::jsonb) ON CONFLICT DO NOTHING;
 CREATE TABLE IF NOT EXISTS pos_sales (
  id UUID PRIMARY KEY, request_hash TEXT NOT NULL,
  fundraiser UUID NOT NULL REFERENCES pos_fundraisers, title TEXT NOT NULL,
  operator_id BIGINT NOT NULL, operator_name TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  kind TEXT NOT NULL CHECK(kind IN ('purchase','donation')), items JSONB NOT NULL,
  method TEXT NOT NULL CHECK(method IN ('cash','zelle','cashapp','card','gofundme')),
  amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 99999999),
  tendered INTEGER CHECK(tendered>=amount),
  reference TEXT, reader TEXT, sandbox BOOLEAN NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','awaiting_transfer','paid','refund_pending','partial','refunded','void')),
  fee INTEGER CHECK(fee>=0), refunded INTEGER NOT NULL DEFAULT 0 CHECK(refunded BETWEEN 0 AND amount),
  paid_at TIMESTAMPTZ, refund_key UUID, refund_id TEXT, revision INTEGER NOT NULL DEFAULT 1,
  donor JSONB, provider TEXT, payment_ref TEXT, verification TEXT, square_order_id TEXT, reconciled_at TIMESTAMPTZ,
  CHECK(method IN ('card','gofundme') OR fee IS NOT NULL),
  CHECK(status NOT IN ('paid','partial','refunded','refund_pending') OR paid_at IS NOT NULL)
 );
 ALTER TABLE pos_sales DROP CONSTRAINT IF EXISTS pos_sales_method_check;
 ALTER TABLE pos_sales ADD CONSTRAINT pos_sales_method_check
  CHECK(method IN ('cash','zelle','cashapp','card','gofundme'));
 ALTER TABLE pos_sales DROP CONSTRAINT IF EXISTS pos_sales_check;
 ALTER TABLE pos_sales ADD CONSTRAINT pos_sales_check
  CHECK(method IN ('card','gofundme') OR fee IS NOT NULL);
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS donor JSONB;
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS provider TEXT;
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS payment_ref TEXT;
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS verification TEXT;
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS square_order_id TEXT;
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS card_flow TEXT CHECK(card_flow='qr');
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS square_link_id TEXT;
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS square_link_url TEXT;
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS square_cancel_requested BOOLEAN NOT NULL DEFAULT false;
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS reconciled_at TIMESTAMPTZ;
 ALTER TABLE pos_sales DROP CONSTRAINT IF EXISTS pos_sales_status_check;
 ALTER TABLE pos_sales ADD CONSTRAINT pos_sales_status_check
  CHECK(status IN ('pending','awaiting_transfer','paid','refund_pending','partial','refunded','void'));
 DROP INDEX IF EXISTS pos_reader_pending;
 CREATE UNIQUE INDEX IF NOT EXISTS pos_reference ON pos_sales(method,sandbox,lower(reference)) WHERE reference IS NOT NULL AND (method='card' OR status<>'void');
 CREATE UNIQUE INDEX IF NOT EXISTS pos_transfer_refund ON pos_sales(method,sandbox,lower(refund_id))
  WHERE method IN ('cashapp','zelle') AND refund_id IS NOT NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS pos_square_link ON pos_sales(sandbox,square_link_id) WHERE square_link_id IS NOT NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS pos_square_qr_order ON pos_sales(sandbox,square_order_id) WHERE card_flow='qr' AND square_order_id IS NOT NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS pos_payment_ref ON pos_sales(payment_ref) WHERE payment_ref IS NOT NULL;
 CREATE INDEX IF NOT EXISTS pos_history ON pos_sales(sandbox,created_at DESC,id);
 CREATE INDEX IF NOT EXISTS pos_fund_history ON pos_sales(fundraiser,created_at DESC);
 CREATE TABLE IF NOT EXISTS pos_audit (
  id BIGSERIAL PRIMARY KEY, sale UUID REFERENCES pos_sales, fundraiser UUID NOT NULL REFERENCES pos_fundraisers,
  actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 CREATE INDEX IF NOT EXISTS pos_audit_sale ON pos_audit(sale,id);
 CREATE TABLE IF NOT EXISTS pos_payment_events (
  id BIGSERIAL PRIMARY KEY,
  gmail_message_id TEXT NOT NULL UNIQUE,
  method TEXT NOT NULL CHECK(method IN ('zelle','cashapp','gofundme','unknown')),
  amount INTEGER CHECK(amount BETWEEN 1 AND 99999999),
  provider_tx_id TEXT,
  payment_ref TEXT,
  destination TEXT,
  received_at TIMESTAMPTZ NOT NULL,
  auth_ok BOOLEAN NOT NULL,
  match_state TEXT NOT NULL CHECK(match_state IN ('matched','reconciled','unmatched','conflict','ignored')),
  matched_sale UUID REFERENCES pos_sales,
  match_reason VARCHAR(160) NOT NULL DEFAULT '',
  raw_sha256 TEXT NOT NULL,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  resolution_note VARCHAR(300),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 CREATE UNIQUE INDEX IF NOT EXISTS pos_event_provider_tx
  ON pos_payment_events(method,lower(provider_tx_id)) WHERE provider_tx_id IS NOT NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS pos_event_sale
  ON pos_payment_events(matched_sale) WHERE matched_sale IS NOT NULL;
 CREATE INDEX IF NOT EXISTS pos_event_state ON pos_payment_events(match_state,received_at DESC);
 ALTER TABLE pos_payment_events DROP CONSTRAINT IF EXISTS pos_payment_events_method_check;
 ALTER TABLE pos_payment_events ADD CONSTRAINT pos_payment_events_method_check
  CHECK(method IN ('zelle','cashapp','gofundme','unknown'));
 CREATE TABLE IF NOT EXISTS pos_plaid_state (
  item_key TEXT PRIMARY KEY,
  cursor TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 CREATE TABLE IF NOT EXISTS pos_plaid_accounts (
  account_id TEXT PRIMARY KEY,
  item_key TEXT NOT NULL,
  label VARCHAR(80) NOT NULL,
  subtype VARCHAR(40),
  mask VARCHAR(8),
  currency VARCHAR(8),
  available_cents BIGINT,
  current_cents BIGINT,
  included BOOLEAN NOT NULL DEFAULT false,
  is_business_hint BOOLEAN NOT NULL DEFAULT false,
  balance_updated_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 CREATE TABLE IF NOT EXISTS pos_bank_transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES pos_plaid_accounts(account_id),
  tx_date DATE NOT NULL,
  amount INTEGER NOT NULL CHECK(amount <> 0),
  pending BOOLEAN NOT NULL DEFAULT false,
  kind TEXT NOT NULL CHECK(kind IN ('income','expense','transfer')),
  method TEXT NOT NULL CHECK(method IN ('zelle','cashapp','gofundme','square','bank')),
  category VARCHAR(40) NOT NULL,
  label VARCHAR(120) NOT NULL,
  payment_ref TEXT,
  matched_sale UUID REFERENCES pos_sales,
  fundraiser UUID REFERENCES pos_fundraisers,
  review_state TEXT NOT NULL CHECK(review_state IN ('matched','needs_review','reviewed','ignored')),
  review_note VARCHAR(300),
  raw_sha256 TEXT NOT NULL,
  resolved_by TEXT,
  resolved_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 CREATE INDEX IF NOT EXISTS pos_bank_tx_date ON pos_bank_transactions(tx_date DESC,id);
 CREATE INDEX IF NOT EXISTS pos_bank_tx_review ON pos_bank_transactions(review_state,tx_date DESC);
 CREATE INDEX IF NOT EXISTS pos_bank_tx_fundraiser ON pos_bank_transactions(fundraiser) WHERE fundraiser IS NOT NULL;
 CREATE TABLE IF NOT EXISTS pos_donation_sync (
  sale UUID PRIMARY KEY REFERENCES pos_sales, revision INTEGER NOT NULL DEFAULT 0,
  retry_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  attempts INTEGER NOT NULL DEFAULT 0, last_error VARCHAR(160), lease_until TIMESTAMPTZ
 );
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS last_error VARCHAR(160);
 ALTER TABLE pos_donation_sync ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;
 CREATE OR REPLACE FUNCTION queue_pos_donation() RETURNS trigger LANGUAGE plpgsql AS $queue$
 BEGIN
  IF NOT NEW.sandbox AND NEW.kind='donation' AND NEW.paid_at IS NOT NULL AND NEW.status<>'void'
   AND (TG_OP='INSERT' OR OLD.paid_at IS NULL OR OLD.kind<>'donation') THEN
   INSERT INTO pos_donation_sync(sale) VALUES(NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
 END;
 $queue$;
 CREATE OR REPLACE TRIGGER pos_donation_queue AFTER INSERT OR UPDATE ON pos_sales FOR EACH ROW EXECUTE FUNCTION queue_pos_donation();
 DROP VIEW IF EXISTS pos_ledger;
 CREATE VIEW pos_ledger AS
 SELECT id,request_hash,fundraiser,title,operator_id,operator_name,created_at,kind,items,method,amount,tendered,
   reference,reader,sandbox,status,fee,refunded,paid_at,refund_key,refund_id,revision,
   provider,payment_ref,verification,reconciled_at,
   CASE WHEN status IN ('void','pending','awaiting_transfer') THEN 0 ELSE amount END AS gross,
   CASE WHEN status IN ('void','pending','awaiting_transfer') THEN 0 ELSE amount-refunded-fee END AS net
 FROM pos_sales;
`;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const methods=['cash','zelle','cashapp','card'];
function check(valid,message='Check the entered values.',status=400){
 if(!valid)throw httpError(message,status);
}
function id(value){
 check(typeof value==='string'&&uuid.test(value),'Invalid record ID.');
 return value;
}
function field(value,max,required=true){
 check(typeof value==='string'&&value.trim().length<=max&&(!required||value.trim())&&!value.includes('\0'),'Check the text fields and their lengths.');
 return value.trim();
}
function cents(value,min=1,max=99999999){
 check(Number.isSafeInteger(value)&&value>=min&&value<=max,'Enter a valid amount in cents.');
 return value;
}
function transferId(value){
 const ref=field(value,80).replace(/^#/,'');
 check(/^[\w.-]{3,80}$/.test(ref)&&!/(?:\d[._-]*){13}/.test(ref),'Use the transfer ID only. Never enter card numbers.');
 return ref;
}
function generatePaymentRef(){
 const bytes=randomBytes(8);
 let code='';
 for(let i=0;i<8;i++)code+=REF_ALPHABET[bytes[i]&31];
 return 'TMC-'+code;
}
function extractPaymentRefs(text){
 const matches=String(text||'').match(REF_TOKEN)||[];
 return [...new Set(matches.map(v=>v.toUpperCase()))];
}
function transferPaymentUrl(method,rawUrl,amount){
 if(!rawUrl)return '';
 const parsed=URL.parse(rawUrl);
 if(!parsed||parsed.protocol!=='https:'||parsed.username||parsed.password)return '';
 if(method==='cashapp'){
  // Cash App officially pre-fills amount via https://cash.app/$cashtag/<amount>; notes are unsupported via URL.
  const host=parsed.hostname.toLowerCase();
  const tag=/^\/(\$[A-Za-z][A-Za-z0-9_]{0,29})\/?$/.exec(parsed.pathname)?.[1];
  if((host==='cash.app'||host==='www.cash.app')&&tag&&Number.isSafeInteger(amount)&&amount>0){
   return `https://cash.app/${tag}/${(amount/100).toFixed(2)}`;
  }
 }
 // Preserve Zelle URLs verbatim because banking apps do not reliably support custom amount/memo fields.
 return parsed.href;
}
function transferTargets(config){
 const zelleUrl=config?.instructions?.zelle?.url||'';
 const cashappUrl=config?.instructions?.cashapp?.url||'';
 let zelle=null,cashapp=null;
 if(zelleUrl){
  const parsed=URL.parse(zelleUrl);
  const dataParam=parsed?.hostname?.toLowerCase()==='enroll.zellepay.com'?parsed.searchParams.get('data'):null;
  if(dataParam){
   try{
    const decoded=JSON.parse(Buffer.from(dataParam,'base64').toString('utf8'));
    if(typeof decoded?.token==='string'&&decoded.token.trim())zelle=decoded.token.trim().toLowerCase();
   }catch{}
  }
 }
 if(cashappUrl){
  const parsed=URL.parse(cashappUrl);
  const tag=/^\/(\$[A-Za-z][A-Za-z0-9_]{0,29})/.exec(parsed?.pathname||'')?.[1];
  if(tag&&['cash.app','www.cash.app'].includes(parsed?.hostname?.toLowerCase()))cashapp=tag.toLowerCase();
 }
 return {zelle,cashapp};
}
function configuration(body){
 const name=field(body.name,90);
 check(typeof body.active==='boolean');
 check(Array.isArray(body.presets)&&body.presets.length<=8&&new Set(body.presets).size===body.presets.length,'Choose up to eight different presets.');
 const presets=body.presets.map(n=>cents(n));
 check(Array.isArray(body.products)&&body.products.length<=30,'Use up to 30 products.');
 const products=body.products.map(item=>({name:field(item?.name,60),price:cents(item.price),soldOut:item.soldOut===true}));
 check(new Set(products.map(p=>p.name.toLowerCase())).size===products.length,'Product names must be unique.');
 check(Array.isArray(body.methods)&&body.methods.length&&body.methods.every(v=>methods.includes(v)),'Choose at least one payment method.');
 const enabled=methods.filter(v=>body.methods.includes(v));
 const instructions={};
 for(const key of ['zelle','cashapp']){
  const text=field(body.instructions?.[key]?.text??'',300,false);
  const url=field(body.instructions?.[key]?.url??'',350,false);
  if(url){
   const target=URL.parse(url);
   check(target?.protocol==='https:'&&!target.username&&!target.password&&target.href.length<=700,'Use an HTTPS payment link for the QR code.');
  }
  instructions[key]={text,url};
 }
 check(Array.isArray(body.operators)&&body.operators.length<=250&&body.operators.every(v=>typeof v==='string'&&/^[1-9]\d{0,17}$/.test(v)),'Check the register account list.');
 return {name,active:body.active,config:{presets,products,methods:enabled,instructions,operators:[...new Set(body.operators)]}};
}
const canSell=(user,fund)=>fund.active&&(allowed(user,'fundraisers')||allowed(user,'register')&&
 (!fund.config.operators.length||fund.config.operators.includes(user.personId)));
function paymentQR(value){
 return makeQR(value).createDataURL(7);
}

function uniqueConflict(message,constraint='pos_reference'){
 return error=>{
  if(error.code==='23505'&&error.constraint===constraint)check(false,message,409);
  throw error;
 };
}
function catalog(fund,square){
 const {presets,products,methods,instructions}=fund.config;
 const transfer={};
 for(const key of ['zelle','cashapp']){
  if(!methods.includes(key))continue;
  const {url}=instructions[key]||{url:''};
  transfer[key]={text:''};
  if(!practice()){
   transfer[key].qr=key==='cashapp'?'/assets/tmc-cashapp-qr.png':'/assets/tmc-zelle-qr.png';
   transfer[key].hasLink=Boolean(url);
  }
 }
 return {id:fund.id,name:fund.name,version:fund.version,presets,products,methods:methods.filter(key=>key!=='card'||square),instructions:transfer};
}
function transferDisplay(fund,sale){
 if(practice())return null;
 const cfg=fund?.config?.instructions?.[sale.method];
 const url=transferPaymentUrl(sale.method,cfg?.url||'',sale.amount);
 const qr=sale.method==='cashapp'?'/assets/tmc-cashapp-qr.png':sale.method==='zelle'?'/assets/tmc-zelle-qr.png':(url?paymentQR(url):null);
 return {
  text:'',
  url:sale.method==='cashapp'?(url||null):null,
  qr,
  amountPrefilled:sale.method==='cashapp'&&!!url&&url.endsWith('/'+(sale.amount/100).toFixed(2)),
  memoSupported:false
 };
}
async function audit(db,row,user,action,detail='',actorLabel='Square'){
 const actor=user?user.personName+' (#'+user.personId+')':actorLabel;
 await db.query('INSERT INTO pos_audit(sale,fundraiser,actor,action,detail) VALUES($1,$2,$3,$4,$5)',
  [row.id,row.fundraiser,actor,action,detail]);
}
async function findSale(db,key,user,lock=false){
 const {rows:[sale]}=await db.query('SELECT * FROM pos_sales WHERE id=$1'+(lock?' FOR UPDATE':''),[id(key)]);
 check(sale&&(!user||allowed(user,'fundraisers')||String(sale.operator_id)===user.personId),'Sale not found.',404);
 return sale;
}
function receipt(row){
 const {id,fundraiser,title,created_at,paid_at,items,kind,method,amount,tendered,status,refunded,sandbox,provider,payment_ref,verification,reconciled_at}=row;
 return {id,fundraiser,title,created_at,paid_at,items,kind,method,amount,tendered,status,refunded,sandbox,provider,payment_ref,verification,reconciled_at};
}
async function checkout(db,user,body,square){
 const key=id(body.id),fundraiser=id(body.fundraiser);
 const {kind,method,version}=body;
 check(['donation','purchase'].includes(kind)&&methods.includes(method),'Select a transaction type and payment method.');
 const amount=cents(body.amount),custom=cents(body.custom,0);
 const tendered=method==='cash'?cents(body.tendered,amount):null;
 const card=method==='card';
 const transfer=!card&&method!=='cash';
 const isPractice=practice()||body.practice===true;
 check(!body.practice||!card||!square?.live,'Practice card payments require Square Sandbox.');
 check(body.cardFlow==null||card&&['tap','qr'].includes(body.cardFlow),'Select a card payment option.');
 const cardFlow=card&&body.cardFlow==='qr'?'qr':null;
 const deferTransfer=transfer&&!isPractice&&body.awaitTransfer===true;
 check(card||deferTransfer||body.confirmed===true,'Confirm receipt of payment first.');
 const reference=transfer&&!deferTransfer?transferId(body.reference):null;
 check(Array.isArray(body.items)&&body.items.length<=30&&(!body.items.length||kind==='purchase'),'Products must be recorded as a purchase.');
 const lines=body.items.map(item=>[cents(item?.index,0,29),cents(item.quantity,1,99)]);
 check(new Set(lines.map(([index])=>index)).size===lines.length&&Number.isInteger(version));
 if(card)check(square&&body.cardMode===(square.live?'live':'sandbox'),'Card settings changed. Reopen the register.',409);
 const raw=body.donor;
 let donor=null;
 if(raw!=null){
  check(raw&&typeof raw==='object'&&!Array.isArray(raw),kind==='donation'?'Check donor details.':'Check customer details.');
  donor={first:field(raw.first??'',100,false),last:field(raw.last??'',100,false),email:field(raw.email??'',254,false),phone:field(raw.phone??'',50,false),date:kind==='donation'?field(raw.date??'',10,false):'',contact:raw.contact===true};
  check(!donor.email||emailAddress(donor.email),'Enter a valid email address.');
  check(!donor.date||/^\d{4}-\d{2}-\d{2}$/.test(donor.date)&&Number.isFinite(Date.parse(donor.date))&&new Date(donor.date).toISOString().slice(0,10)===donor.date,'Enter a valid donation date.');
  const restriction=kind==='donation'?field(raw.restriction??'',120,false):'';
  if(restriction)donor.restriction=restriction;
  if(kind==='donation'&&raw.acknowledge===true){
   check(!isPractice,'Practice payments cannot send donation acknowledgments.');
   check(acknowledgmentsEnabled(process.env)&&(!card||square.live),'Donation email is unavailable for this checkout.');
   check(donor.email&&donor.contact,'Confirm the donor’s email address and permission to contact them.');
   check(!donor.date||donor.date<=easternDay(),'Check the donation date before requesting an acknowledgment.');
   donor.acknowledge=true;
  }
  if(!Object.values(donor).some(Boolean))donor=null;
 }
 const digest=createHash('sha256').update(JSON.stringify([user.personId,fundraiser,version,method,kind,amount,custom,lines,tendered,reference,deferTransfer,isPractice,...(donor?[donor]:[]),...(cardFlow?[cardFlow]:[])])).digest('hex');
 const {rows:[existing]}=await db.query('SELECT * FROM pos_sales WHERE id=$1',[key]);
 if(existing){
  check(existing.request_hash===digest,'This checkout ID is already in use.',409);
  return existing;
 }
 const {rows:[fund]}=await db.query('SELECT * FROM pos_fundraisers WHERE id=$1 FOR SHARE',[fundraiser]);
 check(fund&&canSell(user,fund),'Register access is unavailable.',403);
 check(fund.version===version&&fund.config.methods.includes(method),'The fundraiser changed. Reopen the register before taking payment.',409);
 const items=lines.map(([index,quantity])=>{
  const product=fund.config.products[index];
  check(product&&!product.soldOut,'Product no longer available.',409);
  return {name:product.name,price:product.price,quantity};
 });
 check(amount===items.reduce((total,p)=>total+p.price*p.quantity,custom),'Total changed. Check the amounts.');
 if(card)check(amount>=CARD_MIN_CENTS,'Card payments require at least $1.00.');
 const status=card?'pending':deferTransfer?'awaiting_transfer':'paid';
 const provider=card?'square':null;
 const verification=status==='paid'?'manual':null;
 const paymentRef=(card||transfer)?generatePaymentRef():null;
 const {rows:[sale]}=await db.query(`INSERT INTO pos_sales
  (id,request_hash,fundraiser,title,operator_id,operator_name,kind,items,method,amount,tendered,reference,reader,sandbox,status,fee,paid_at,donor,provider,payment_ref,verification,card_flow)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,CASE WHEN $15='paid' THEN now() END,$17,$18,$19,$20,$21)
  ON CONFLICT DO NOTHING RETURNING *`,
  [key,digest,fundraiser,fund.name,user.personId,user.personName,kind,JSON.stringify(items),method,amount,tendered,reference,
   card?square.locationId:null,card?!square.live:isPractice,status,card?null:0,donor?JSON.stringify(donor):null,
   provider,paymentRef,verification,cardFlow]);
 if(!sale){
  const {rows:[retry]}=await db.query('SELECT * FROM pos_sales WHERE id=$1',[key]);
  if(retry?.request_hash===digest)return retry;
  throw httpError('Payment reference or checkout ID already used.',409);
 }
 await audit(db,sale,user,card?'Card requested':deferTransfer?'Transfer awaiting payment':'Payment confirmed',
  `${method} · ${amount} cents${paymentRef?' · '+paymentRef:''}`);
 return sale;
}
module.exports={
 generalId,CARD_MIN_CENTS,WINDOW_BEFORE_MS,WINDOW_AFTER_MS,practice,easternDay,normalizeRef,uniqueConflict,schema,check,id,field,transferId,cents,generatePaymentRef,extractPaymentRefs,
 transferPaymentUrl,transferTargets,configuration,canSell,catalog,transferDisplay,
 paymentQR,audit,findSale,receipt,checkout
};
