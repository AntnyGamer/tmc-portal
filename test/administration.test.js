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
const {registerReport,ledgerReport,donationReport,refreshFinance,acknowledgeDonation}=require('../src/portal/finance');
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
