'use strict';
process.env.NODE_ENV='test';
process.env.SESSION_KEY='administration-test-session-key';
process.env.DATABASE_URL='postgres://unused:unused@localhost/mock';
const test=require('node:test');
const assert=require('node:assert/strict');
const {patchPgPool,PGlite,createPool}=require('./helpers/server-harness');
let database;
patchPgPool(()=>database);
const {initializeDatabase}=require('../server');
const {irsDeadline,addMonths,fiscalPeriods,calendar}=require('../src/portal/obligations');
const {registerReport,ledgerReport,donationReport,buildLedgerEntries,refreshFinance,acknowledgeDonation}=require('../src/portal/finance');
const {createDonationSheet}=require('../src/data/donation-sheet');
const {runResponsibilities,overview}=require('../src/portal/responsibilities');
const {liveDeployment,isolateIntegrations}=require('../src/portal/deployment-env');

test('TMC short periods, IRS business days and calendar repeats preserve their boundaries',()=>{
 assert.equal(irsDeadline('2026-12-31'),'2027-05-17');
 assert.equal(irsDeadline('2027-12-31'),'2028-05-15');
 assert.deepEqual(fiscalPeriods(2028,'2027-06-30, 2028-09-30').slice(0,4),
  ['2026-12-31','2027-06-30','2028-06-30','2028-09-30']);
 assert.throws(()=>fiscalPeriods(2028,'2027-02-29'),RangeError);
 const items=calendar('2027-04-01');
 assert.ok(items.some(item=>item.source==='compliance:990:2026-12-31'));
 const february=addMonths('2028-01-31',1);
 assert.equal(february,'2028-02-29');
 assert.equal(addMonths(february,1,31),'2028-03-31');
});

const gift={id:'11111111-1111-4111-8111-111111111111',payment_ref:'TMC-ABCDEFGH',kind:'donation',
 method:'cash',gift_day:'2026-12-10',day:'2026-12-10',status:'paid',amount:1000000,fee:0,refunded:0,paid:true};

test('the NJ alert uses gross gifts over the threshold and excludes purchases and voids',()=>{
 const sales=[gift,{...gift,kind:'purchase'},{...gift,status:'void'}];
 assert.equal(registerReport(sales).registration[0].excess,undefined);
 const report=registerReport([...sales,{...gift,day:'2026-12-25',amount:100,fee:10,restricted:true}]);
 assert.equal(report.registration[0].excess,'2027-01-24');
 assert.equal(report.periods['2026-12'].Donations,1000100);
 assert.equal(report.periods['FY ending 2026-12-31']['Of donations, restricted (after refunds)'],100);
 const partial=registerReport([{...gift,status:'partial',amount:30000,refunded:4000}]);
 assert.ok(partial.issues.some(i=>i.includes('$250 or more')));
});

test('a duplicate or ambiguous reference never counts as a matched gift',()=>{
 const date=Date.parse(gift.day)/86400000+25569;
 const log=[10000,date,null,gift.id,'Cash','paid'];
 const row=[date,'Cash','Donation',10000,0];
 assert.equal(donationReport([gift],[log]).linked,1);
 assert.equal(donationReport([gift],[[10000,date,null,' '+gift.id.toUpperCase()+' ','Cash','paid']]).linked,1);
 assert.equal(donationReport([gift],[log,log]).linked,0);
 assert.equal(ledgerReport([gift],[[...row,gift.payment_ref]]).linked,1);
 assert.equal(ledgerReport([gift],[[...row,'Example Donor']]).linked,0);
 const duplicate=ledgerReport([gift],[[...row,gift.id],[...row,gift.payment_ref]]);
 assert.equal(duplicate.linked,0);
 assert.equal(duplicate.count,2);
 assert.deepEqual(duplicate.periods,{});
 const refunded={...gift,status:'partial',refunded:2500,fee:500,reference:'provider-1',refund_id:'return-1'};
 const alias=[...row,'#PROVIDER-1'];
 assert.equal(ledgerReport([refunded],[alias,[...row,gift.id]]).linked,0);
 assert.equal(ledgerReport([gift],[[...row,gift.id],[date,'Cash','Transfer',0,10000,gift.payment_ref]]).linked,0);
 assert.equal(ledgerReport([{...gift,method:'card',reconciled_at:gift.day}],[[...row,gift.id]]).linked,0);
 const withRefundAndFee=ledgerReport([refunded],[
  [...row,refunded.payment_ref],
  [date,'Cash','Refund',0,25,refunded.refund_id],
  [date,'Cash','Fee',0,5,refunded.payment_ref]
 ]);
 assert.equal(withRefundAndFee.linked,1);
 assert.equal(withRefundAndFee.count,0);
 assert.equal(withRefundAndFee.periods['2026-12']['Cash · Donations in'],1000000);
 assert.equal(withRefundAndFee.periods['2026-12']['Cash · Refunds out'],2500);
 assert.equal(withRefundAndFee.periods['2026-12']['Cash · Fees out'],500);
});

test('isolateIntegrations requires explicit TMC_DEPLOYMENT_PREVIEW=false for live mode',()=>{
 const env={NODE_ENV:'production',TMC_DEPLOYMENT_BRANCH:'main',RESEND_API_KEY:'k',SQUARE_ACCESS_TOKEN:'s'};
 assert.equal(liveDeployment(env),false);
 const originalWarn=console.warn;
 const warnings=[];
 console.warn=msg=>warnings.push(msg);
 try{isolateIntegrations(env);}finally{console.warn=originalWarn;}
 assert.equal(env.RESEND_API_KEY,undefined);
 assert.equal(env.SQUARE_ACCESS_TOKEN,undefined);
 assert.equal(warnings.length,1);
 const live={NODE_ENV:'production',TMC_DEPLOYMENT_BRANCH:'main',TMC_DEPLOYMENT_PREVIEW:'false',RESEND_API_KEY:'k'};
 assert.equal(liveDeployment(live),true);
 isolateIntegrations(live);
 assert.equal(live.RESEND_API_KEY,'k');
});

test('responsibilities escalate only to permitted supervisors and keep vacant checks leadership-only',async t=>{
 database=await PGlite.create();
 t.after(()=>database.close());
 await initializeDatabase();
 await database.exec(`
  INSERT INTO people(id,name,rank,roles,portal_type,is_admin,extra_permissions,password_hash,is_active) VALUES
   (1,'Owner','President',ARRAY['President'],'leadership',TRUE,NULL,'h',TRUE),
   (2,'Default VP','Vice President',ARRAY['Vice President'],'leadership',FALSE,NULL,'h',TRUE),
   (3,'Worker','Secretary',ARRAY['Secretary'],'leadership',FALSE,ARRAY[]::text[],'h',TRUE),
   (4,'Other Role','Other',ARRAY['Treasurer'],'other',FALSE,NULL,'h',TRUE);
  INSERT INTO tasks(id,person_id,title,status,due_date,response_status)
   VALUES(10,3,'Overdue duty','current','2026-01-01','accepted');
  INSERT INTO website_automation_rule(id,name,event,action,audience,content,delay_minutes,enabled_at)
   VALUES('11111111-1111-4111-8111-111111111111','Auto','application_submitted','task','Treasurer','Check',0,NOW());
 `);
 const pool=createPool(database);
 await runResponsibilities(pool);
 const {rows:esc}=await database.query(`SELECT r.person_id::int FROM current_task_recipients r
  JOIN task_notifications n ON n.id=r.notification_id WHERE n.task_id=10 AND n.kind='escalated'`);
 assert.deepEqual(esc.map(r=>r.person_id),[1],'non-admin leadership with NULL extra_permissions must not receive escalations');
 const summary=await overview(database,{personId:'1',level:'admin',gateType:'leadership',roles:['President']});
 assert.ok(summary.some(item=>item.message.includes('Treasurer needed for automatic assignments')),
  'other-portal row must not satisfy leadership role vacancy');
});

test('refreshFinance surfaces config errors, skips ledger without Sheets creds, and acknowledgeDonation enforces eligibility',async t=>{
 database=await PGlite.create();
 t.after(()=>database.close());
 await initializeDatabase();
 const live={NODE_ENV:'production',TMC_DEPLOYMENT_BRANCH:'main',TMC_DEPLOYMENT_PREVIEW:'false',
  TMC_DONATION_ACKNOWLEDGMENTS:'true',RESEND_API_KEY:'k',EMAIL_FROM:'TMC <a@example.org>'};
 let ledgerCalls=0;
 await refreshFinance(database,{donationRows:async()=>[],ledgerRows:async()=>{ledgerCalls++;return [];}},{...live,TMC_FINANCIAL_LEDGER_ID:'1'.repeat(24)});
 assert.equal(ledgerCalls,0,'ledgerRows must not run without GOOGLE_SHEETS_CREDENTIALS_JSON');
 await database.exec(`
  INSERT INTO pos_sales(id,request_hash,fundraiser,title,operator_id,operator_name,kind,items,method,amount,tendered,fee,status,paid_at,sandbox,donor)
  VALUES
   ('22222222-2222-4222-8222-222222222222','h1','00000000-0000-4000-8000-000000000001','General','1','Op','donation','[]','cash',5000,5000,0,'paid',NOW()-INTERVAL '20 minutes',false,'{"email":"ok@example.org","contact":true,"acknowledge":true}'),
   ('33333333-3333-4333-8333-333333333333','h2','00000000-0000-4000-8000-000000000001','General','1','Op','donation','[]','cash',5000,5000,0,'paid',NOW()-INTERVAL '19 minutes',false,'{"email":"SUP@example.org","contact":true,"acknowledge":true}');
  INSERT INTO newsletter_consent(email,status,source,recorded_at) VALUES('sup@example.org','suppressed','test',NOW());
 `);
 const sent=[];
 // Reviewing a revised deposit must not override a conflicting method or checkout.
 await database.exec(`
  INSERT INTO pos_plaid_accounts(account_id,item_key,label,included) VALUES('test','test','Checking',true);
  INSERT INTO pos_bank_transactions(id,account_id,tx_date,amount,kind,method,category,label,matched_sale,review_state,raw_sha256)
  VALUES('deposit','test',current_date,5000,'income','zelle','Deposit','Deposit','22222222-2222-4222-8222-222222222222','matched','stub');
 `);
 const send=async mail=>{sent.push(mail);};
 assert.equal(await acknowledgeDonation(database,live,send),false);
 await database.exec("UPDATE pos_bank_transactions SET method='bank',payment_ref='TMC-ABCDEFGH' WHERE id='deposit'");
 assert.equal(await acknowledgeDonation(database,live,send),false);
 await database.exec("UPDATE pos_bank_transactions SET payment_ref=NULL WHERE id='deposit'");
 assert.equal(await acknowledgeDonation(database,live,send),true);
 assert.equal(sent.length,1);
 assert.equal(sent[0].idempotencyKey,'tmc-donation-22222222-2222-4222-8222-222222222222');
 const {rows:[okRow]}=await database.query("SELECT ack_sent,ack_review FROM pos_donation_sync WHERE sale='22222222-2222-4222-8222-222222222222'");
 assert.ok(okRow.ack_sent);assert.equal(okRow.ack_review,false);
 assert.equal(await acknowledgeDonation(database,live,async mail=>{sent.push(mail);}),false,'suppressed email is excluded');
 const badEnv={...live,TMC_FISCAL_CHANGES:'2027-02-29'};
 const prevChanges=process.env.TMC_FISCAL_CHANGES;
 process.env.TMC_FISCAL_CHANGES=badEnv.TMC_FISCAL_CHANGES;
 try{await refreshFinance(database,{donationRows:async()=>[],ledgerRows:async()=>[]},badEnv);}
 finally{if(prevChanges===undefined)delete process.env.TMC_FISCAL_CHANGES;else process.env.TMC_FISCAL_CHANGES=prevChanges;}
 const {rows:[review]}=await database.query("SELECT unavailable,report FROM pos_financial_review WHERE source='Register'");
 assert.equal(review.unavailable,true);
 assert.equal(review.report.configError,'Check fiscal year settings.');
});

test('buildLedgerEntries and syncLedgerEntries append verified transactions automatically without duplicates',async()=>{
 const date=Date.parse(gift.day)/86400000+25569;
 const sale={...gift,title:'Holiday Gift',amount:10000,refunded:2500,fee:500,status:'partial',refund_id:'return-1'};
 const unverified={...gift,id:'44444444-4444-4444-8444-444444444444',payment_ref:'TMC-UNVERIFD',method:'zelle',reconciled_at:null};
 const oldSale={...gift,id:'55555555-5555-4555-8555-555555555555',payment_ref:'TMC-OLDSALE1',day:'2026-12-01'};
 const bank=[
  {id:'exp1',day:'2026-12-11',amount:-1500,kind:'expense',method:'bank',category:'Supplies',label:'Paper',pending:false,review_state:'reviewed',matched_sale:null},
  {id:'trf1',day:'2026-12-11',amount:5000,kind:'transfer',method:'bank',category:'Transfer',label:'From savings',pending:false,review_state:'reviewed',matched_sale:null},
  {id:'inc1',day:'2026-12-12',amount:3300,kind:'income',method:'bank',category:'Income',label:'Standalone check',pending:false,review_state:'reviewed',matched_sale:null,fundraiser:'f1'},
  {id:'dup1',day:'2026-12-12',amount:10000,kind:'income',method:'bank',category:'Income',label:'Overlap',pending:false,review_state:'reviewed',matched_sale:null,account_label:'Checking',account_mask:'1234'}
 ];
 const entries=buildLedgerEntries([sale,unverified,oldSale],[],bank,'2026-12-05');
 assert.equal(entries.some(e=>e.reference==='TMC-UNVERIFD'),false);
 assert.equal(entries.some(e=>e.reference==='TMC-OLDSALE1'),false);
 assert.equal(entries.some(e=>e.reference==='PLAID-dup1'),false);
 assert.deepEqual(entries.map(e=>[e.type,e.moneyIn,e.moneyOut,e.reference]),[
  ['Donation',100,0,'TMC-ABCDEFGH'],
  ['Fee',0,5,'TMC-ABCDEFGH'],
  ['Refund',0,25,'return-1'],
  ['Expense',0,15,'PLAID-exp1'],
  ['Transfer',50,0,'PLAID-trf1'],
  ['Fundraising',33,0,'PLAID-inc1']
 ]);
 const rows=entries.map(e=>[Date.parse(e.day)/86400000+25569,e.account,e.type,e.moneyIn||'',e.moneyOut||'',e.reference]);
 assert.equal(buildLedgerEntries([sale,unverified,oldSale],rows,bank,'2026-12-05').length,0);
 assert.equal(ledgerReport([sale],rows,bank.filter(b=>b.id!=='dup1')).count,0);
 assert.equal(ledgerReport([sale],rows,bank).count,1,'overlapping unlinked bank deposit stays in review');
 const detail=ledgerReport([sale],rows,bank).unlinkedDeposits[0];
 assert.deepEqual([detail.id,detail.day,detail.amount,detail.label,detail.account,detail.mask],['dup1','2026-12-12',10000,'Overlap','Checking','1234']);
 // Verify syncLedgerEntries leaves unknown column D untouched and deduplicates against live rows (no developerMetadata quota limit).
 const requests=[],sheetValues=[['Date','Account','Type','Custom Col','Money in','Money out','Receipt / reference'],[date,'Cash','Donation','keep me',10,'','manual-1']];
 const ledgerId='1'.repeat(24);
 const sheet=createDonationSheet({signingKey:'test',request:async opts=>{
  requests.push(opts);
  if(opts.method==='GET'&&!opts.url.includes('/values/'))return {data:{sheets:[{properties:{sheetId:7,title:'Transactions',gridProperties:{rowCount:9,columnCount:8}}}]}};
  if(opts.method==='GET')return {data:{values:sheetValues}};
  const byRow=new Map();
  for(const req of opts.data.requests){
   assert.equal(req.createDeveloperMetadata,undefined,'syncLedgerEntries must not consume developerMetadata quota');
   if(!req.updateCells)continue;
   const {rowIndex,columnIndex}=req.updateCells.start;
   const row=byRow.get(rowIndex)||Array(7).fill('');
   req.updateCells.rows[0].values.forEach((cell,i)=>{row[columnIndex+i]=cell.userEnteredValue?Object.values(cell.userEnteredValue)[0]:'';});
   byRow.set(rowIndex,row);
  }
  for(const [rowIndex,row] of [...byRow.entries()].sort((a,b)=>a[0]-b[0]))sheetValues[rowIndex-7]=row;
  return {data:{}};
 }});
 const first=await sheet.syncLedgerEntries(ledgerId,entries.slice(0,2));
 assert.equal(first.written,2);
 const batch=requests.find(r=>r.method==='POST').data.requests;
 assert.equal(batch[0].appendDimension.length,2);
 const updates=batch.filter(r=>r.updateCells);
 assert.equal(updates.length,6,'date cell is formatted alone and unknown column D is skipped');
 assert.equal(updates[0].updateCells.start.rowIndex,9);
 assert.equal(updates[0].updateCells.fields,'userEnteredValue,userEnteredFormat.numberFormat');
 assert.equal(updates[1].updateCells.fields,'userEnteredValue');
 assert.equal(updates[2].updateCells.fields,'userEnteredValue');
 assert.deepEqual(updates[2].updateCells.rows[0].values.slice(0,2),[{userEnteredValue:{numberValue:100}},{}]);
 const second=await sheet.syncLedgerEntries(ledgerId,entries.slice(0,1));
 assert.equal(second.written,0);
 // Verify Description header writes column D without wiping number formats on B:G.
 const descCalls=[];
 const descSheet=createDonationSheet({signingKey:'test',request:async opts=>{
  descCalls.push(opts);
  if(opts.method==='GET'&&!opts.url.includes('/values/'))return {data:{sheets:[{properties:{sheetId:7,title:'Transactions',gridProperties:{rowCount:20,columnCount:8}}}]}};
  if(opts.method==='GET')return {data:{values:[['Date','Account','Type','Description','Money in','Money out','Receipt / reference']]}};
  return {data:{}};
 }});
 await descSheet.syncLedgerEntries(ledgerId,entries.slice(0,1));
 const descUpdates=descCalls.find(r=>r.method==='POST').data.requests.filter(r=>r.updateCells);
 assert.equal(descUpdates.length,2);
 assert.equal(descUpdates[0].updateCells.fields,'userEnteredValue,userEnteredFormat.numberFormat');
 assert.equal(descUpdates[1].updateCells.start.columnIndex,1);
 assert.equal(descUpdates[1].updateCells.fields,'userEnteredValue');
 assert.equal(descUpdates[1].updateCells.rows[0].values[2].userEnteredValue.stringValue,'Holiday Gift');
 // Manual Transfer row of the same amount within 5 days blocks auto-posting standalone income.
 assert.equal(buildLedgerEntries([],[[date,'Nonprofit checking','Transfer',33,'','manual-trf']],bank,'2026-12-05').some(e=>e.reference==='PLAID-inc1'),false);
 // Refund ID colliding with another sale reference falls back to the sale's own reference.
 const colliding=[sale,{...gift,id:'66666666-6666-4666-8666-666666666666',payment_ref:'return-1',refunded:0,fee:0,status:'paid'}];
 assert.equal(buildLedgerEntries(colliding,[],[],'2026-12-05').find(e=>e.type==='Refund').reference,'TMC-ABCDEFGH');
});

test('refreshFinance syncs s.title into ledger entries and re-reads the updated ledger',async t=>{
 database=await PGlite.create();
 t.after(()=>database.close());
 await initializeDatabase();
 await database.exec(`
  INSERT INTO pos_sales(id,request_hash,fundraiser,title,operator_id,operator_name,kind,items,method,amount,tendered,fee,status,paid_at,sandbox,payment_ref)
  VALUES('77777777-7777-4777-8777-777777777777','h3','00000000-0000-4000-8000-000000000001','Bake Sale','1','Op','donation','[]','cash',2000,2000,0,'paid',NOW()-INTERVAL '10 minutes',false,'TMC-BAKESALE');
 `);
 const live={NODE_ENV:'production',TMC_DEPLOYMENT_BRANCH:'main',TMC_DEPLOYMENT_PREVIEW:'false',
  GOOGLE_SHEETS_CREDENTIALS_JSON:'{}',TMC_FINANCIAL_LEDGER_ID:'1'.repeat(24)};
 const sheetRows=[],synced=[];
 await refreshFinance(database,{
  donationRows:async()=>[],
  ledgerRows:async()=>sheetRows,
  syncLedgerEntries:async(_id,entries)=>{
   synced.push(...entries);
   for(const e of entries)sheetRows.push([Date.parse(e.day+'T00:00:00Z')/86400000+25569,e.account,e.type,e.moneyIn||'',e.moneyOut||'',e.reference]);
   return {written:entries.length};
  }
 },live);
 assert.equal(synced.length,1);
 assert.equal(synced[0].description,'Bake Sale');
 const {rows:[row]}=await database.query("SELECT unavailable,report FROM pos_financial_review WHERE source='Current ledger'");
 assert.equal(row.unavailable,false);
 assert.equal(row.report.linked,1);
 assert.equal(row.report.issues.filter(i=>i.includes('Missing verified ledger entry')).length,0);
});

test('syncDonation avoids developerMetadata, Cash App Plaid requires checkout ref, and hash normalization matches SQL',async()=>{
 const {classifyDeposit}=require('../src/portal/pos-plaid');
 assert.equal(classifyDeposit({transaction_id:'tx-ca-1',amount:-25,date:'2026-12-10',name:'Cash App deposit'},null,Date.now()),null);
 const cashApp=classifyDeposit({transaction_id:'tx-ca-2',amount:-25,date:'2026-12-10',name:'Cash App TMC-ABCDEFGH'},null,Date.now());
 assert.equal(cashApp.method,'cashapp');
 assert.deepEqual(cashApp.refs,['TMC-ABCDEFGH']);
 const headers=['First Name','Last Name','Email','Phone #','Donation','Donation Date','Should Contact?','Register transaction ID','Payment method','Register status','Fundraiser'];
 const calls=[];
 const sheet=createDonationSheet({signingKey:'test',request:async opts=>{
  calls.push(opts);
  if(opts.method==='GET'&&!opts.params?.ranges)return {data:{properties:{title:'Donations'},sheets:[{properties:{sheetId:0,title:'Sheet1',gridProperties:{rowCount:2,columnCount:11}}}]}};
  if(opts.method==='GET')return {data:{sheets:[{data:[{rowData:[{values:headers.map(s=>({userEnteredValue:{stringValue:s}}))},{values:[{userEnteredValue:{stringValue:'Manual'}}]}]}]}]}};
  return {data:{}};
 }});
 await sheet.syncDonation({id:'88888888-8888-4888-8888-888888888888',kind:'donation',status:'paid',method:'cash',amount:1500,refunded:0,paid_at:'2026-12-10T15:00:00Z',title:'Gift',donor:{}});
 const reqs=calls.find(c=>c.method==='POST').data.requests;
 assert.equal(reqs.some(r=>r.createDeveloperMetadata),false);
 assert.equal(reqs[0].appendDimension.length,1);
 assert.equal(reqs[1].updateCells.start.rowIndex,2);
 assert.equal(reqs[1].updateCells.fields,'userEnteredValue');
 assert.equal(reqs[2].updateCells.start.columnIndex,5);
 assert.equal(reqs[2].updateCells.fields,'userEnteredValue,userEnteredFormat.numberFormat');
});

test('GoFundMe donation emails parse verified template, queue Donation Log, and keep payout fee pending',async t=>{
 const {parsePaymentEmail,createGmailMonitor}=require('../src/portal/pos-gmail');
 const encode=s=>Buffer.from(s,'utf8').toString('base64url');
 const msg={
  id:'gfm-msg-1',
  internalDate:String(Date.parse('2026-12-20T17:45:12Z')),
  labelIds:['INBOX'],
  payload:{
   headers:[
    {name:'Delivered-To',value:'themoralcoalition@gmail.com'},
    {name:'From',value:'GoFundMe <support@messages.gofundme.com>'},
    {name:'Subject',value:'Alex donated $25.00'},
    {name:'Authentication-Results',value:'mx.google.com; dkim=pass header.i=@messages.gofundme.com; spf=pass smtp.mailfrom=bounces@abmail.messages.gofundme.com; dmarc=pass header.from=gofundme.com'}
   ],
   parts:[
    {mimeType:'text/plain',body:{data:encode('$25.00 donation received\nAlex donated $25.00 to\nSupport Example\nOrg (\nhttps://example.org )')}},
    {mimeType:'text/html',body:{data:encode('<h1>$25.00 donation received</h1><p>Alex donated $25.00 to <a>Support Example&#x27;s Org</a></p>')}}
   ]
  }
 };
 const parsed=parsePaymentEmail(msg,{gofundmeEnabled:true,gofundmeSenders:['support@messages.gofundme.com']});
 assert.equal(parsed.skip,false);
 assert.equal(parsed.authOk,true);
 assert.equal(parsed.templateMatched,true);
 assert.equal(parsed.amount,2500);
 assert.deepEqual(parsed.donor,{first:'Alex',last:''});
 assert.equal(parsed.campaign,"Support Example's Org");
 // Conflicting amounts fail closed.
 const bad=parsePaymentEmail({...msg,payload:{...msg.payload,headers:msg.payload.headers.map(h=>h.name==='Subject'?{...h,value:'Alex donated $30.00'}:h)}},
  {gofundmeEnabled:true,gofundmeSenders:['support@messages.gofundme.com']});
 assert.equal(bad.amount,null);
 assert.equal(bad.parseIssue,'Conflicting GoFundMe donation amounts');
 // End-to-end ingest writes pos_sales with NULL fee and triggers pos_donation_sync.
 database=await PGlite.create();
 t.after(()=>database.close());
 await initializeDatabase();
 const monitor=createGmailMonitor(createPool(database),{credentialJson:'{}',cashappSenders:[],zelleSenders:[],zelleDomains:[],gofundmeEnabled:true,gofundmeSenders:['support@messages.gofundme.com']},{request:async()=>({data:{}})});
 const res=await monitor.ingestEvent(parsed);
 assert.equal(res.outcome,'matched');
 const {rows:[sale]}=await database.query("SELECT method,amount,fee,status,verification,donor,title FROM pos_sales WHERE id=$1",[res.matchedSale]);
 assert.equal(sale.method,'gofundme');
 assert.equal(sale.amount,2500);
 assert.equal(sale.fee,null);
 assert.equal(sale.status,'paid');
 assert.equal(sale.verification,'email_detected');
 assert.deepEqual(sale.donor,{first:'Alex',last:'',contact:false});
 assert.equal(sale.title,"GoFundMe · Support Example's Org");
 const {rows:queued}=await database.query('SELECT sale FROM pos_donation_sync WHERE sale=$1',[res.matchedSale]);
 assert.equal(queued.length,1);
 // Duplicate message ID is ignored.
 assert.equal((await monitor.ingestEvent(parsed)).outcome,'duplicate');
 // Unverified ledger rule keeps email-only GoFundMe gift out of Transactions auto-posting.
 assert.equal(buildLedgerEntries([{...sale,id:res.matchedSale,paid:true,day:'2026-12-20',refunded:0}],[],[],null).length,0);
});
