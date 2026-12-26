'use strict';

// A schedule change moves the due date, never the identity of a filing period.
function addMonths(date,months,day=Number(date.slice(-2))){
 const d=new Date(date+'T00:00:00Z');
 d.setUTCMonth(d.getUTCMonth()+months+1,0);
 d.setUTCDate(Math.min(day,d.getUTCDate()));
 return d.toISOString().slice(0,10);
}
// A recorded change starts with the end of a short tax period. Leave
// previous transitions in place so old summaries retain their boundaries.
function fiscalPeriods(year,changes=process.env.TMC_FISCAL_CHANGES||''){
 const ends=['2026-12-31'];
 for(const day of changes.split(',').filter(Boolean)){
  if(!/^20\d\d-\d\d-\d\d$/.test(day)||!Number.isFinite(Date.parse(day))||
     addMonths(day,0,31)!==day||day<=ends.at(-1))throw new RangeError('Invalid fiscal year change');
  while(addMonths(ends.at(-1),12,31)<day)ends.push(addMonths(ends.at(-1),12,31));
  ends.push(day);
 }
 while(Number(ends.at(-1).slice(0,4))<=year)ends.push(addMonths(ends.at(-1),12,31));
 return ends;
}

function irsDeadline(end){
 const due=new Date(addMonths(end,5,15)+'T00:00:00Z');
 // Federal holidays which can fall on the 15th or the next business
 // day, including DC Emancipation Day. Special IRS relief is per filing.
 for(;;){
  const m=due.getUTCMonth()+1,d=due.getUTCDate(),weekday=due.getUTCDay();
  if(weekday!==6&&weekday!==0&&!(weekday===1&&[1,2].includes(m)&&d<=21)&&
     !(m===4&&(d===16||d===15&&weekday===5||d===17&&weekday===1)))break;
  due.setUTCDate(d+1);
 }
 return due.toISOString().slice(0,10);
}
function calendar(today,alerts=[]){
 const items=[];
 const currentYear=Number(today.slice(0,4));
 function add(source,role,due,title,notes){
  if(new Date(due)-new Date(today)<=60*86400000)
   items.push({source:'compliance:'+source,role,due,title,notes});
 }
 for(const [index,end] of fiscalPeriods(currentYear).entries()){
  const period='period ending '+end;
  add('990:'+index,'Treasurer',irsDeadline(end),'IRS annual return or notice · '+period,
   'Verify receipts, assets, applicable Form 990 series or 990-N, current IRS relief and extensions. File separately and retain acceptance before confirming.');
  add('accounts:'+index,'Treasurer',addMonths(end,1,31),'Board financial summary · '+period,
   'Internal target. Reconcile accounts, donor restrictions and supporting records. Present the annual summary to the Board and retain the record.');
  const signal=alerts.find(item=>item.end===end);
  if(signal?.excess)add('threshold:'+index,'Treasurer',signal.excess,'Check NJ registration deadline · '+period,
   'Register gifts alone exceeded $10,000 before fees. Check all qualifying nationwide contributions, including noncash gifts, and actual crossing date now. If relying on the small-charity exemption, verify registration within 30 days of crossing. The date shown is an estimate from the register only.');
  add('charities:'+index,'Treasurer',signal?.near||end,'NJ charitable registration review · '+period,
   'Check before soliciting or hiring fundraisers. Verify exemptions, compensation and nationwide gross contributions including noncash gifts. Check the $10,000 threshold and any NJ renewal deadline. Retain the determination and schedule any required filing separately.');
 }
 for(let year=2027;year<=currentYear;year++){
  add('nj:'+year,'Secretary',year+'-11-30','NJ annual report · '+year,
   'November incorporation. Confirm the current deadline with NJ Treasury. Verify officers, trustees, registered office and agent. File separately and retain the certificate.');
  add('board:'+year,'Secretary',year+'-11-01','Annual Board meeting and records · '+year,
   'Internal target. Arrange the meeting and director elections, collect annual conflict disclosures and retain minutes, written consents, notices and voting rosters. Retain signed records.');
  add('election:'+year,'Secretary',year+'-11-28','Annual officer elections · '+year,
   'First election by November 28, 2027. Verify later meeting dates. Publish rules before notice. Set record date and send lawful written notice 10–60 days before the meeting, including fallback voters. Check quorum, certify and retain results. Portal alerts alone do not establish notice.');
 }
 add('sam:2027','Secretary','2027-12-23','Review SAM.gov renewal',
  'Current registration expires December 23, 2027. Confirm continued need, renew early if authorized and schedule the next actual expiration shown by SAM.gov.');
 return items;
}

module.exports={calendar,addMonths,fiscalPeriods,irsDeadline};
