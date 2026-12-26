'use strict';
const {createHash}=require('node:crypto');
const {httpError}=require('../http-error');
const {allowed}=require('./permissions');
const {isPreview}=require('./deployment-env');
const qrCode=require('qrcode-generator');

// Keep immutable sale snapshots even if an account or a product later disappears.
// The ledger is authoritative; the donation sheet is a separate projection.
const generalId='00000000-0000-4000-8000-000000000001';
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
  method TEXT NOT NULL CHECK(method IN ('cash','zelle','cashapp','card')),
  amount INTEGER NOT NULL CHECK(amount BETWEEN 1 AND 99999999),
  tendered INTEGER CHECK(tendered>=amount),
  reference TEXT, reader TEXT, sandbox BOOLEAN NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('pending','paid','refund_pending','partial','refunded','void')),
  fee INTEGER CHECK(fee>=0), refunded INTEGER NOT NULL DEFAULT 0 CHECK(refunded BETWEEN 0 AND amount),
  paid_at TIMESTAMPTZ, refund_key UUID, refund_id TEXT, revision INTEGER NOT NULL DEFAULT 1,
  CHECK(method='card' OR fee IS NOT NULL),
  CHECK(status NOT IN ('paid','partial','refunded','refund_pending') OR paid_at IS NOT NULL)
 );
 ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS donor JSONB;
 CREATE UNIQUE INDEX IF NOT EXISTS pos_reference ON pos_sales(method,sandbox,lower(reference)) WHERE reference IS NOT NULL AND (method='card' OR status<>'void');
 CREATE UNIQUE INDEX IF NOT EXISTS pos_transfer_refund ON pos_sales(method,sandbox,lower(refund_id))
  WHERE method IN ('cashapp','zelle') AND refund_id IS NOT NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS pos_reader_pending ON pos_sales(reader,sandbox) WHERE method='card' AND status='pending';
 CREATE INDEX IF NOT EXISTS pos_history ON pos_sales(sandbox,created_at DESC,id);
 CREATE INDEX IF NOT EXISTS pos_fund_history ON pos_sales(fundraiser,created_at DESC);
 CREATE TABLE IF NOT EXISTS pos_audit (
  id BIGSERIAL PRIMARY KEY, sale UUID REFERENCES pos_sales, fundraiser UUID NOT NULL REFERENCES pos_fundraisers,
  actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 CREATE INDEX IF NOT EXISTS pos_audit_sale ON pos_audit(sale,id);
 CREATE TABLE IF NOT EXISTS pos_donation_sync (
  sale UUID PRIMARY KEY REFERENCES pos_sales, revision INTEGER NOT NULL DEFAULT 0,
  retry_at TIMESTAMPTZ NOT NULL DEFAULT now()
 );
 CREATE OR REPLACE FUNCTION queue_pos_donation() RETURNS trigger LANGUAGE plpgsql AS $queue$
 BEGIN
  IF NOT NEW.sandbox AND NEW.kind='donation' AND NEW.paid_at IS NOT NULL AND NEW.status<>'void'
   AND (TG_OP='INSERT' OR OLD.paid_at IS NULL OR OLD.kind<>'donation') THEN
   INSERT INTO pos_donation_sync(sale) VALUES(NEW.id) ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
 END;
 $queue$;
 DROP TRIGGER IF EXISTS pos_donation_queue ON pos_sales;
 CREATE TRIGGER pos_donation_queue AFTER INSERT OR UPDATE ON pos_sales FOR EACH ROW EXECUTE FUNCTION queue_pos_donation();
 CREATE OR REPLACE VIEW pos_ledger AS
 SELECT id,request_hash,fundraiser,title,operator_id,operator_name,created_at,kind,items,method,amount,tendered,reference,reader,sandbox,status,fee,refunded,paid_at,refund_key,refund_id,revision, CASE WHEN status IN ('void','pending') THEN 0 ELSE amount END AS gross,
   CASE WHEN status IN ('void','pending') THEN 0 ELSE amount-refunded-fee END AS net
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
 const ref=field(value,80);
 check(/^[\w.-]{3,80}$/.test(ref)&&!/(?:\d[._-]*){13}/.test(ref),'Use the transfer ID only. Never enter card numbers.');
 return ref;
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
 const qr=qrCode(0,'M');
 qr.addData(value,'Byte');
 qr.make();
 return qr.createDataURL(7);
}
function catalog(fund,terminal){
 const {presets,products,methods,instructions}=fund.config;
 const transfer={};
 for(const key of ['zelle','cashapp']){
  if(!methods.includes(key))continue;
  const {text,url}=instructions[key];
  transfer[key]={text};
  if(url&&!isPreview())transfer[key].qr=paymentQR(new URL(url).href);
 }
 return {id:fund.id,name:fund.name,version:fund.version,presets,products,methods:methods.filter(key=>key!=='card'||terminal),instructions:transfer};
}
async function audit(db,row,user,action,detail=''){
 const actor=user?user.personName+' (#'+user.personId+')':'Stripe';
 await db.query('INSERT INTO pos_audit(sale,fundraiser,actor,action,detail) VALUES($1,$2,$3,$4,$5)',
  [row.id,row.fundraiser,actor,action,detail]);
}
async function findSale(db,key,user,lock=false){
 const {rows:[sale]}=await db.query('SELECT * FROM pos_sales WHERE id=$1'+(lock?' FOR UPDATE':''),[id(key)]);
 check(sale&&(!user||allowed(user,'fundraisers')||String(sale.operator_id)===user.personId),'Sale not found.',404);
 return sale;
}
function receipt(row){
 const {id,fundraiser,title,created_at,paid_at,items,kind,method,amount,tendered,status,refunded,sandbox}=row;
 return {id,fundraiser,title,created_at,paid_at,items,kind,method,amount,tendered,status,refunded,sandbox};
}
async function checkout(db,user,body,terminal){
 const key=id(body.id),fundraiser=id(body.fundraiser);
 const {kind,method,version}=body;
 check(['donation','purchase'].includes(kind)&&methods.includes(method),'Select a transaction type and payment method.');
 const amount=cents(body.amount),custom=cents(body.custom,0);
 const tendered=method==='cash'?cents(body.tendered,amount):null;
 check(method==='card'||body.confirmed===true,'Confirm receipt of payment first.');
 const reference=['zelle','cashapp'].includes(method)?transferId(body.reference):null;
 check(Array.isArray(body.items)&&body.items.length<=30&&(!body.items.length||kind==='purchase'),'Products must be recorded as a purchase.');
 const lines=body.items.map(item=>[cents(item?.index,0,29),cents(item.quantity,1,99)]);
 check(new Set(lines.map(([index])=>index)).size===lines.length&&Number.isInteger(version));
 const card=method==='card';
 if(card)check(terminal&&body.cardMode===(terminal.live?'live':'sandbox'),'Card settings changed. Reopen the register.',409);
 const raw=kind==='donation'?body.donor:null;
 let donor=null;
 if(raw!=null){
  check(raw&&typeof raw==='object'&&!Array.isArray(raw),'Check donor details.');
  donor={first:field(raw.first??'',100,false),last:field(raw.last??'',100,false),email:field(raw.email??'',254,false),phone:field(raw.phone??'',50,false),date:field(raw.date??'',10,false),contact:raw.contact===true};
  check(!donor.email||/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(donor.email),'Enter a valid donor email.');
  check(!donor.date||/^\d{4}-\d{2}-\d{2}$/.test(donor.date)&&Number.isFinite(Date.parse(donor.date))&&new Date(donor.date).toISOString().slice(0,10)===donor.date,'Enter a valid donation date.');
  if(!Object.values(donor).some(Boolean))donor=null;
 }
 const digest=createHash('sha256').update(JSON.stringify([user.personId,fundraiser,version,method,kind,amount,custom,lines,tendered,reference,...(donor?[donor]:[])])).digest('hex');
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
 if(card)check(amount>=50,'Card payments need a configured reader and at least $0.50.');
 const {rows:[sale]}=await db.query(`INSERT INTO pos_sales
  (id,request_hash,fundraiser,title,operator_id,operator_name,kind,items,method,amount,tendered,reference,reader,sandbox,status,fee,paid_at)
  VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,CASE WHEN $15='paid' THEN now() END,$17)
  ON CONFLICT DO NOTHING RETURNING *`,
  [key,digest,fundraiser,fund.name,user.personId,user.personName,kind,JSON.stringify(items),method,amount,tendered,reference,
   card?terminal.reader:null,card?!terminal.live:isPreview(),card?'pending':'paid',card?null:0,donor?JSON.stringify(donor):null]);
 if(!sale){
  const {rows:[retry]}=await db.query('SELECT * FROM pos_sales WHERE id=$1',[key]);
  if(retry?.request_hash===digest)return retry;
  throw httpError(card?'Reader has an unfinished payment. Check the current sale.':'Payment reference or checkout ID already used.',409);
 }
 await audit(db,sale,user,card?'Card requested':'Payment confirmed',method+' · '+amount+' cents');
 return sale;
}
module.exports={generalId,schema,check,id,field,transferId,cents,configuration,canSell,catalog,paymentQR,audit,findSale,receipt,checkout};
