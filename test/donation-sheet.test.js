'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDonationSheet,SPREADSHEET_ID}=require('../src/data/donation-sheet');
function fixture(){
 const calls=[],values=new Map([['A1',{stringValue:'Name'}],['B1',{stringValue:'Donation'}],['A2',{stringValue:'Synthetic donor <script>'}],['B2',{numberValue:25}]]);
 const request=async options=>{
  calls.push(options);assert.ok(options.url.startsWith('https://sheets.googleapis.com/v4/spreadsheets/'+SPREADSHEET_ID));
  if(options.method==='PUT'){
   const address=options.data.range.split('!')[1];values.set(address,{stringValue:options.data.values[0][0]});return {data:{updatedCells:1}};
  }
  if(!options.params.ranges)return {data:{properties:{title:'Donator List Log'},sheets:[{properties:{sheetId:0,title:"Donor's tab",gridProperties:{rowCount:53,columnCount:2}}}]}};
  const match=options.params.ranges.match(/!([A-Z]+)(\d+)(?::([A-Z]+)(\d+))?$/);
  const [,first,start,last,end]=match;
  const rows=[];for(let row=Number(start);row<=Number(end||start);row++)rows.push({values:(last?['A','B']:[first]).map(col=>{const entered=values.get(col+row)||{};return {userEnteredValue:entered,formattedValue:String(Object.values(entered)[0]??'')};})});
  return {data:{sheets:[{data:[{rowData:rows}]}]}};
 };
 return {calls,values,sheet:createDonationSheet({request,signingKey:'test-sheet-revision-secret'})};
}
test('private sheet reads are bounded to the existing file and include editable revisions',async()=>{
 const {sheet,calls}=fixture();const page=await sheet.read();
 assert.equal(page.rows.length,25);assert.equal(page.rows[1].cells[0].value,'Synthetic donor <script>');assert.equal(page.rows[1].cells[1].value,'25');assert.match(page.rows[0].cells[0].revision,/^[a-f0-9]{64}$/);
 assert.equal(calls[1].params.ranges,"'Donor''s tab'!A1:B25");
 const last=await sheet.read({start:51,sheetId:0});assert.equal(last.rows.length,3);assert.equal(last.end,53);
 for(const start of [0,-1,1.5,54,Infinity])await assert.rejects(sheet.read({start}),e=>e.status===400);
 await assert.rejects(sheet.read({sheetId:'outside-file'}),e=>e.status===400);
});
test('wide donation tabs retain the correct column headers and cell addresses',async()=>{
 let requestedRange;
 const sheet=createDonationSheet({signingKey:'test-sheet-revision-secret',request:async options=>{
  if(!options.params?.ranges)return {data:{properties:{title:'Synthetic log'},sheets:[{properties:{sheetId:9,title:'Wide tab',gridProperties:{rowCount:2,columnCount:28}}}]}};
  requestedRange=options.params.ranges;
  return {data:{sheets:[{data:[{rowData:[]}]}]}};
 }});
 const page=await sheet.read({sheetId:9});
 assert.equal(requestedRange,"'Wide tab'!A1:AB2");
 assert.equal(page.columns.length,28);
 assert.deepEqual(page.columns.slice(25),['Z','AA','AB']);
 assert.equal(page.rows[0].cells[26].address,'AA1');
 assert.equal(page.rows[1].cells[27].address,'AB2');
});
test('cell edits preserve the original file, reject stale data and touch only one cell',async()=>{
 const {sheet,values,calls}=fixture();const page=await sheet.read();const cell=page.rows[1].cells[0];
 const result=await sheet.update({sheetId:0,address:'A2',value:'Corrected donor',revision:cell.revision,start:1});assert.equal(result.ok,true);assert.equal(result.page.rows[1].cells[0].value,'Corrected donor');
 const writes=calls.filter(c=>c.method==='PUT');
 assert.equal(writes.length,1);
 for(const formula of ['=1+1','  =SUM(B2:B3)','\t=1+1']){
  await assert.rejects(sheet.update({sheetId:0,address:'A2',value:formula,revision:result.page.rows[1].cells[0].revision}),e=>e.status===400);
 }
 assert.equal(calls.filter(c=>c.method==='PUT').length,1);
 assert.deepEqual(writes[0].data.values,[['Corrected donor']]);
 assert.equal(writes[0].params.valueInputOption,'USER_ENTERED');
 const expectedRange="'Donor''s tab'!A2";
 assert.equal(writes[0].data.range,expectedRange);
 assert.equal(writes[0].url,'https://sheets.googleapis.com/v4/spreadsheets/'+SPREADSHEET_ID+'/values/'+encodeURIComponent(expectedRange));
 assert.deepEqual(values.get('B2'),{numberValue:25});
 await assert.rejects(sheet.update({sheetId:0,address:'A2',value:'Stale overwrite',revision:cell.revision}),e=>e.status===409);assert.equal(calls.filter(c=>c.method==='PUT').length,1);
 for(const address of ['A0','A999','C1','A1:B2','OTHER!A1','https://example.com'])await assert.rejects(sheet.update({address,value:'x',revision:cell.revision}),e=>e.status===400);
 await assert.rejects(sheet.update({address:'A1',value:'x'.repeat(5001),revision:cell.revision}),e=>e.status===400);
});
test('missing Google authorization fails closed without exposing credentials or donor content',async()=>{
 const sheet=createDonationSheet({signingKey:'secret'});
 await assert.rejects(sheet.read(),e=>e.status===503&&e.message==='Donation log is unavailable. Ask an administrator to check its Google connection.');
});
test('owner OAuth checks themoralcoalition@gmail.com before reading any sheet data',async t=>{
 const {UserRefreshClient}=require('google-auth-library');const calls=[];
 t.mock.method(UserRefreshClient.prototype,'request',async options=>{calls.push(options.url);return {data:{email:'wrong-owner@example.com',email_verified:true}};});
 const sheet=createDonationSheet({signingKey:'secret',credentialJson:JSON.stringify({type:'authorized_user',client_id:'synthetic',client_secret:'synthetic',refresh_token:'synthetic'})});
 await assert.rejects(sheet.read(),e=>e.status===503);
 assert.deepEqual(calls,['https://www.googleapis.com/oauth2/v3/userinfo']);
});

test('asynchronous Google failures are sanitized for service account requests',async t=>{
 const {JWT}=require('google-auth-library');
 t.mock.method(JWT.prototype,'request',async()=>{throw Error('provider error with synthetic-secret and donor data');});
 const sheet=createDonationSheet({signingKey:'secret',credentialJson:JSON.stringify({type:'service_account',client_email:'synthetic@example.com',private_key:'synthetic-secret'})});
 await assert.rejects(sheet.read(),e=>e.status===503&&e.message==='Donation log is unavailable. Ask an administrator to check its Google connection.');
});

test('donation health checks metadata without reading donor cell values',async()=>{
 const {sheet,calls}=fixture();
 await sheet.checkAccess();
 assert.equal(calls.length,1);
 assert.equal(calls[0].method,'GET');
 assert.equal(calls[0].params.ranges,undefined);
});
