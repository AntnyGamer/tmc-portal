'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {irsDeadline,addMonths,fiscalPeriods}=require('../src/portal/obligations');
const {registerReport,ledgerReport,donationReport}=require('../src/portal/finance');

test('TMC short periods, IRS business days and calendar repeats preserve their boundaries',()=>{
 assert.equal(irsDeadline('2026-12-31'),'2027-05-17');
 assert.equal(irsDeadline('2027-12-31'),'2028-05-15');
 assert.deepEqual(fiscalPeriods(2028,'2027-06-30,2028-09-30').slice(0,4),
  ['2026-12-31','2027-06-30','2028-06-30','2028-09-30']);
 assert.throws(()=>fiscalPeriods(2028,'2027-02-29'),RangeError);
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
});

test('a duplicate or ambiguous reference never counts as a matched gift',()=>{
 const date=Date.parse(gift.day)/86400000+25569;
 const log=[10000,date,null,gift.id,'Cash','paid'];
 const row=[date,'Cash','Donation',10000,0];
 assert.equal(donationReport([gift],[log]).linked,1);
 assert.equal(donationReport([gift],[log,log]).linked,0);
 assert.equal(ledgerReport([gift],[[...row,gift.payment_ref]]).linked,1);
 assert.equal(ledgerReport([gift],[[...row,'Example Donor']]).linked,0);
 const duplicate=ledgerReport([gift],[[...row,gift.id],[...row,gift.payment_ref]]);
 assert.equal(duplicate.linked,0);
 assert.equal(duplicate.count,2);
 assert.deepEqual(duplicate.periods,{});
});
