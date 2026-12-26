'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {irsDeadline,addMonths,fiscalPeriods,calendar}=require('../src/portal/obligations');
const {registerReport,ledgerReport,donationReport}=require('../src/portal/finance');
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
 const refunded={...gift,status:'partial',refunded:2500,fee:500};
 const withRefundAndFee=ledgerReport([refunded],[
  [...row,refunded.payment_ref],
  [date,'Cash','Refund',0,25,refunded.payment_ref],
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
