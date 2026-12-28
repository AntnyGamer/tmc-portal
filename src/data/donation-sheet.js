'use strict';
const {unavailableError:failure}=require('../http-error');
const crypto=require('node:crypto');
const {createGoogleOwnerClient,OWNER_EMAIL}=require('./google-auth');
// Fixed existing spreadsheet. No caller can select a different file or Google URL.
const SPREADSHEET_ID='1aJjW9wov5oIn80H73anxmWot3S-R7EcysenSODGyyJc';
const BASE='https://sheets.googleapis.com/v4/spreadsheets/'+SPREADSHEET_ID;
const PAGE_SIZE=25;
function columnName(index){let result='';for(let i=index;i>0;i=Math.floor((i-1)/26))result=String.fromCharCode(65+(i-1)%26)+result;return result;}
function sheetRange(sheet,range){
 const escapedTitle=sheet.title.replaceAll("'", "''");
 return "'" + escapedTitle + "'!" + range;
}
function dateSerial(day){
 if(typeof day!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(day))throw failure('Invalid financial ledger date.');
 const serial=Math.round(Date.parse(day+'T00:00:00Z')/86400000)+25569;
 if(!Number.isFinite(serial))throw failure('Invalid financial ledger date.');
 return serial;
}
function checkLedgerHeaders(header){
 if(!header||['Date','Account','Type'].some((label,i)=>header[i]!==label)||
    ['Money in','Money out','Receipt / reference'].some((label,i)=>header[i+4]!==label))
  throw failure('Financial ledger headers changed.');
}
// The sync worker and the read-only review must agree on corrected gifts.
function donationValues(sale){
 const gift=sale.kind==='donation'&&sale.status!=='void';
 return {gift,cents:gift?sale.amount-sale.refunded:0,
  method:{cash:'Cash',card:'Card',zelle:'Zelle',cashapp:'Cash App'}[sale.method],
  status:sale.kind==='purchase'?'Corrected to purchase':sale.status};
}
function createDonationSheet({credentialJson,signingKey,request:providedRequest}={}){
 const ownerClient=createGoogleOwnerClient({
  credentialJson,timeoutMs:10000,
  allowServiceAccountScopes:['https://www.googleapis.com/auth/spreadsheets'],
  verifyIdentity:async connected=>{
   const identity=await connected.request({url:'https://www.googleapis.com/oauth2/v3/userinfo',timeout:10000,retry:false});
   if(identity.data.email!==OWNER_EMAIL||identity.data.email_verified!==true)throw Error('Use the sheet owner account');
  },
  // Provider errors can contain credentials, request bodies and donor values.
  onError:()=>failure('Donation log is unavailable. Ask an administrator to check its Google connection.')
 });
 async function request(options){
  if(providedRequest)return providedRequest(options);
  return ownerClient.request(options);
 }
 // Most cells on sparse pages are empty. Their revision is identical for this
 // signing key, so avoid hundreds of repeated HMACs without caching sheet data.
 let emptyRevision;
 const revision=raw=>{
  const encoded=raw?JSON.stringify(raw):'{}';
  if(encoded==='{}'&&emptyRevision)return emptyRevision;
  const hash=crypto.createHmac('sha256',signingKey).update(encoded).digest('hex');
  if(encoded==='{}')emptyRevision=hash;
  return hash;
 };
 async function metadata(){
  const {data}=await request({url:BASE,method:'GET',params:{fields:'properties(title),sheets(properties(sheetId,title,hidden,gridProperties))'}});
  const sheets=[];
  for(const {properties} of data.sheets||[])if(!properties.hidden&&properties.gridProperties)sheets.push(properties);
  if(!sheets.length)throw failure('No visible donation log tab is available.');
  return {title:data.properties.title,sheets};
 }
 async function tab(sheetId){
  const meta=await metadata(),sheet=sheetId===undefined?meta.sheets[0]:meta.sheets.find(s=>String(s.sheetId)===String(sheetId));
  if(!sheet)throw failure('Donation log tab not found.',400);
  if(sheet.gridProperties.columnCount>64)throw failure('This tab has too many columns for the portal editor.');
  return {meta,sheet};
 }
 async function cells(sheet,range){
  const {data}=await request({url:BASE,method:'GET',params:{ranges:sheetRange(sheet,range),fields:'sheets(data(rowData(values(userEnteredValue,formattedValue))))'}});
  return data.sheets?.[0]?.data?.[0]?.rowData||[];
 }
 function cell(raw={},address){
  const entered=raw.userEnteredValue;
  const value=String(entered?.formulaValue??entered?.stringValue??entered?.numberValue??entered?.boolValue??'');
  return {address,value,display:raw.formattedValue??value,revision:revision(entered)};
 }
 async function read({sheetId,start=1}={}){
  return readPage(await tab(sheetId),start);
 }
 async function readPage({meta,sheet},start){
  if(!Number.isSafeInteger(start)||start<1||start>sheet.gridProperties.rowCount)throw failure('Invalid donation log page.',400);
  const end=Math.min(start+PAGE_SIZE-1,sheet.gridProperties.rowCount),columns=sheet.gridProperties.columnCount;
  const headers=Array.from({length:columns},(_,i)=>columnName(i+1));
  const rows=await cells(sheet,`A${start}:${headers.at(-1)}${end}`);
  const pageRows=Array.from({length:end-start+1},(_,r)=>{
   const number=start+r,values=rows[r]?.values;
   return {number,cells:headers.map((name,c)=>cell(values?.[c],name+number))};
  });
  return {title:meta.title,sheets:meta.sheets.map(s=>({id:s.sheetId,title:s.title})),sheetId:sheet.sheetId,start,end,totalRows:sheet.gridProperties.rowCount,
   columns:headers,rows:pageRows};
 }
 async function update({sheetId,address,value,revision:expected,start}={}){
  const addressMatch=typeof address==='string'
   ? /^([A-Z]{1,2})([1-9][0-9]{0,6})$/.exec(address)
   : null;
  if(!addressMatch||typeof value!=='string'||value.length>5000||
   typeof expected!=='string'||!/^[a-f0-9]{64}$/.test(expected))
   throw failure('Select a cell and enter up to 5,000 characters.',400);
  // USER_ENTERED preserves number/date parsing but must not execute member-supplied formulas.
  if(/^\s*=/u.test(value))throw failure('Enter a donation value rather than a spreadsheet formula.',400);
  const context=await tab(sheetId),{sheet}=context;
  const [,letters,row]=addressMatch;
  const column=[...letters].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0);
  if(column>sheet.gridProperties.columnCount||Number(row)>sheet.gridProperties.rowCount)throw failure('Cell is outside the donation log.',400);
  if(start!==undefined&&(!Number.isSafeInteger(start)||start<1||start>sheet.gridProperties.rowCount||Number(row)<start||Number(row)>=start+PAGE_SIZE))throw failure('Invalid donation log page.',400);
  if(sheet.sheetId===0&&sheet.gridProperties.columnCount>=11){
   const registerHeader=(await cells(sheet,'H1'))[0]?.values?.[0]?.userEnteredValue?.stringValue;
   if(registerHeader==='Register transaction ID'){
    const linked=(await cells(sheet,'H'+row))[0]?.values?.[0]?.userEnteredValue?.stringValue;
    if((Number(row)===1&&column>=8&&column<=11)||(linked&&(column===5||column===6||column>=8&&column<=11)))
     throw failure('Register donation values are managed by the register.',409);
    if(column===8)throw failure('Register transaction IDs are managed automatically.',409);
   }
  }
  const current=(await cells(sheet,address))[0]?.values?.[0]||{};
  if(revision(current.userEnteredValue)!==expected)throw failure('This cell changed. Refresh the log before saving again.',409);
  const range=sheetRange(sheet,address);
  await request({url:BASE+'/values/'+encodeURIComponent(range),method:'PUT',params:{valueInputOption:'USER_ENTERED'},data:{range,majorDimension:'ROWS',values:[[value]]}});
  if(start!==undefined){const page=await readPage(context,start);return {ok:true,page};}
  const saved=(await cells(sheet,address))[0]?.values?.[0]||{};
  return {ok:true,cell:cell(saved,address)};
 }
 async function syncDonation(sale){
  const {sheet}=await tab(0);
  const headers=['First Name','Last Name','Email','Phone #','Donation','Donation Date','Should Contact?','Register transaction ID','Payment method','Register status','Fundraiser'];
  if(sheet.gridProperties.columnCount<11)throw failure('Donation log register columns are unavailable.');
  const rows=await cells(sheet,'A1:K'+sheet.gridProperties.rowCount);
  const value=(r,c)=>r?.values?.[c]?.userEnteredValue?.stringValue||'';
  if(headers.slice(0,7).some((h,i)=>value(rows[0],i)!==h))throw failure('Donation log headers changed.');
  const extra=headers.slice(7),initialized=extra.every((h,i)=>value(rows[0],i+7)===h);
  if(!initialized&&rows.some(r=>r?.values?.slice(7,11).some(c=>c.userEnteredValue)))throw failure('Donation log register columns are occupied.');
  const matches=rows.map((r,i)=>value(r,7).trim().toLowerCase()===sale.id.toLowerCase()?i:-1).filter(i=>i>0);
  if(matches.length>1)throw failure('Duplicate register donation IDs.');
  const {gift,cents,method,status}=donationValues(sale);
  if(!matches.length&&(!gift||!sale.paid_at))return;
  if(!sale.paid_at)throw failure('Register donation has no payment date.');
  const date=sale.donor?.date||new Intl.DateTimeFormat('en-CA',{timeZone:'America/New_York',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(sale.paid_at));
  const serial=dateSerial(date);
  const amount=cents/100;
  const cell=v=>({userEnteredValue:typeof v==='number'?{numberValue:v}:typeof v==='boolean'?{boolValue:v}:{stringValue:v}});
  const update=(row,col,values)=>({updateCells:{start:{sheetId:sheet.sheetId,rowIndex:row,columnIndex:col},rows:[{values:values.map(cell)}],fields:'userEnteredValue'}});
  const requests=[];
  if(!initialized)requests.push(update(0,7,extra));
  if(matches.length){
   requests.push(update(matches[0],4,[amount,serial]),update(matches[0],8,[method,status,sale.title]));
  }else{
   // Avoid spreadsheet-level developerMetadata (30,000-char cap). Server lease
   // + column H lookup prevent duplicates across retries without capping rows.
   let lastNonEmpty=0;
   for(let i=1;i<rows.length;i++){
    if(rows[i]?.values?.slice(0,11).some(c=>c?.userEnteredValue&&Object.keys(c.userEnteredValue).length>0))lastNonEmpty=i;
   }
   const nextRow=lastNonEmpty+1;
   if(nextRow>=sheet.gridProperties.rowCount){
    requests.push({appendDimension:{sheetId:sheet.sheetId,dimension:'ROWS',length:nextRow+1-sheet.gridProperties.rowCount}});
   }
   const donor=sale.donor||{};
   const values=[donor.first||(donor.last?'':'Anonymous'),donor.last||'',donor.email||'',donor.phone||'',amount,serial,donor.contact===true,sale.id,method,status,sale.title];
   const dateFormatCell={userEnteredValue:{numberValue:serial},userEnteredFormat:{numberFormat:{type:'DATE',pattern:'M/d/yyyy'}}};
   requests.push(update(nextRow,0,values),{updateCells:{start:{sheetId:sheet.sheetId,rowIndex:nextRow,columnIndex:5},rows:[{values:[dateFormatCell]}],fields:'userEnteredValue,userEnteredFormat.numberFormat'}});
  }
  await request({url:BASE+':batchUpdate',method:'POST',data:{requests}});
 }
 // Read only accounting columns, never donor names or free-form descriptions.
 async function columns(base,sheet,left,right,width){
  const query=new URLSearchParams({valueRenderOption:'UNFORMATTED_VALUE'});
  for(const range of [left,right])query.append('ranges',sheetRange(sheet,range));
  const {data}=await request({url:base+'/values:batchGet?'+query,method:'GET'});
  const [first,second]=data.valueRanges.map(range=>range.values??[]);
  return Array.from({length:Math.max(first.length,second.length)},(_,i)=>
   [...Array.from({length:width},(_,j)=>first[i]?.[j]),...second[i]??[]]);
 }
 async function donationRows(){
  const {sheet}=await tab(0);
  const [header,...rows]=await columns(BASE,sheet,'E1:F','H1:J',3);
  if(header?.[0]!=='Donation'||header[1]!=='Donation Date'||
     header[3]&&header[3]!=='Register transaction ID'||
     header[4]&&header[4]!=='Payment method'||
     header[5]&&header[5]!=='Register status')
   throw failure('Donation headers changed.');
  return rows;
 }
 async function ledgerRows(id){
  if(!/^[a-zA-Z0-9_-]{20,100}$/.test(id))throw failure('Invalid ledger configuration.');
  const [header,...rows]=await columns('https://sheets.googleapis.com/v4/spreadsheets/'+id,
   {title:'Transactions'},'A8:C','E8:G',3);
  checkLedgerHeaders([header?.[0],header?.[1],header?.[2],null,header?.[3],header?.[4],header?.[5]]);
  return rows;
 }
 async function syncLedgerEntries(id,entries){
  if(!/^[a-zA-Z0-9_-]{20,100}$/.test(id))throw failure('Invalid ledger configuration.');
  if(!entries?.length)return {written:0};
  const ledgerBase='https://sheets.googleapis.com/v4/spreadsheets/'+id;
  const {data:meta}=await request({url:ledgerBase,method:'GET',
   params:{fields:'sheets(properties(sheetId,title,gridProperties))'}});
  const sheet=meta.sheets?.find(s=>s.properties?.title==='Transactions')?.properties;
  if(!sheet?.gridProperties||sheet.gridProperties.columnCount<7)
   throw failure('Financial ledger Transactions tab is unavailable.');
  const {data:table}=await request({url:ledgerBase+'/values/'+encodeURIComponent("'Transactions'!A8:G"),
   method:'GET',params:{valueRenderOption:'UNFORMATTED_VALUE'}});
  const [header,...existing]=table.values||[];
  checkLedgerHeaders(header);
  // Deduplicate against live Transactions references rather than developerMetadata
  // (Sheets caps spreadsheet-level developerMetadata at 30,000 chars total).
  const normRef=v=>String(v??'').trim().replace(/^#/,'').toLowerCase();
  const existingRefs=new Set(existing.filter(r=>r?.[2]!=='Fee'&&r?.[2]!=='Refund').map(r=>normRef(r?.[6])).filter(Boolean));
  const seenBatch=new Set();
  const toWrite=entries.filter(e=>{
   if(!e?.key||!e.reference)return false;
   if(e.type==='Fee'||e.type==='Refund')return true;
   const ref=normRef(e.reference);
   if(existingRefs.has(ref)||seenBatch.has(ref))return false;
   seenBatch.add(ref);
   return true;
  }).slice(0,50);
  if(!toWrite.length)return {written:0};
  const writeDesc=/^(description|details|memo|notes|item|summary|purpose)$/i.test(String(header[3]??'').trim());
  let lastNonEmpty=-1;
  for(let i=0;i<existing.length;i++){
   if(existing[i]?.some(v=>v!=null&&v!==''))lastNonEmpty=i;
  }
  const startRow=lastNonEmpty===-1?8:8+lastNonEmpty+1;
  const requests=[];
  const overflow=startRow+toWrite.length-sheet.gridProperties.rowCount;
  if(overflow>0)requests.push({appendDimension:{sheetId:sheet.sheetId,dimension:'ROWS',length:overflow}});
  const valCell=v=>v==null?{}:{userEnteredValue:typeof v==='number'?{numberValue:v}:{stringValue:String(v)}};
  const dateCell=day=>({userEnteredValue:{numberValue:dateSerial(day)},userEnteredFormat:{numberFormat:{type:'DATE',pattern:'M/d/yyyy'}}});
  const writeRange=(row,col,values,fields='userEnteredValue')=>({updateCells:{
   start:{sheetId:sheet.sheetId,rowIndex:row,columnIndex:col},rows:[{values}],fields
  }});
  for(const [offset,entry] of toWrite.entries()){
   const row=startRow+offset;
   // Only touch numberFormat on column A (Date) so existing currency formats on E/F stay intact.
   const right=[valCell(entry.moneyIn>0?entry.moneyIn:null),valCell(entry.moneyOut>0?entry.moneyOut:null),valCell(entry.reference)];
   requests.push(writeRange(row,0,[dateCell(entry.day)],'userEnteredValue,userEnteredFormat.numberFormat'));
   if(writeDesc){
    requests.push(writeRange(row,1,[valCell(entry.account),valCell(entry.type),valCell(entry.description||''),...right]));
   }else{
    requests.push(writeRange(row,1,[valCell(entry.account),valCell(entry.type)]),writeRange(row,4,right));
   }
  }
  await request({url:ledgerBase+':batchUpdate',method:'POST',data:{requests}});
  return {written:toWrite.length};
 }
 async function historicalRows(id){
  if(!/^[a-zA-Z0-9_-]{20,100}$/.test(id))throw failure('Invalid historical ledger configuration.');
  const {data}=await request({url:'https://sheets.googleapis.com/v4/spreadsheets/'+id+'/values/'+encodeURIComponent("'Bank ledger'!A4:E"),
   method:'GET',params:{valueRenderOption:'UNFORMATTED_VALUE'}});
  return data.values;
 }
 return {read,update,syncDonation,checkAccess:metadata,donationRows,ledgerRows,syncLedgerEntries,historicalRows};
}
module.exports={createDonationSheet,donationValues,SPREADSHEET_ID};
