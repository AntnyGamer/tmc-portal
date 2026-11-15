'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Readable}=require('node:stream');
const {createResourceDrive,MAX_BYTES,safeName}=require('../drive-resources');
const FOLDER='1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39';
const FILE='1saPzq4v1GdKX6T23bYT';
const OTHER='1TnC38wNAd8PPkn9eXYz';

test('resources are unavailable without authorized Google credentials',async()=>{
 const drive=createResourceDrive({});
 assert.equal(drive.enabled(),false);
 await assert.rejects(()=>drive.list(),{status:503});
 assert.equal(safeName('../private'),null);
 assert.equal(safeName('x\nfile'),null);
 assert.equal(safeName('quarterly-report.pdf'),'quarterly-report.pdf');
});

test('the reader lists only direct files, never folders or Google Drive shortcuts',async()=>{
 let sent;
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  sent=opts;
  return {data:{files:[
   {id:FILE,name:'Membership guide.pdf',mimeType:'application/pdf',size:'1802'},
   {id:OTHER,name:'Secret folder',mimeType:'application/vnd.google-apps.folder'},
   {id:'18cf67M28ph2QdkJ99L',name:'Shortcut',mimeType:'application/vnd.google-apps.shortcut'}
  ]}};
 }});
 const files=await drive.list();
 assert.equal(files.length,1);
 assert.equal(files[0].name,'Membership guide.pdf');
 assert.match(sent.params.q,/^'1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39' in parents and trashed = false$/);
 assert.equal(sent.params.pageSize,100);
});

test('file access checks direct parent before reading or changing bytes',async()=>{
 const calls=[];
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.method==='GET'&&opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Private.pdf',mimeType:'application/pdf',parents:['different-folder']}};
  throw Error('Must not fetch media or mutate a file outside the configured folder');
 }});
 for(const action of [
  ()=>drive.download(FILE),()=>drive.rename(FILE,'Rename.pdf'),()=>drive.trash(FILE)
 ])await assert.rejects(action(),{status:404});
 assert.equal(calls.length,3);
 await assert.rejects(()=>drive.download('..'),{status:400});
});

test('upload enforces a small file allowlist and pins the parent folder server-side',async()=>{
 let operation;
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  operation=opts;
  return {data:{id:FILE,name:'Guide.pdf',mimeType:'application/pdf',size:'10'}};
 }});
 for(const name of ['virus.html','widget.svg','script.js','../secret.pdf',''])await assert.rejects(()=>drive.upload({name,buffer:Buffer.from('safe')}),{status:400});
 await assert.rejects(()=>drive.upload({name:'Big.pdf',buffer:Buffer.alloc(MAX_BYTES+1)}),{status:400});
 const result=await drive.upload({name:'Guide.pdf',buffer:Buffer.from('sample pdf')});
 assert.equal(result.name,'Guide.pdf');
 assert.equal(operation.method,'POST');
 assert.match(operation.url,/^https:\/\/www\.googleapis\.com\/upload\/drive\/v3\/files$/);
 assert.ok(operation.data.includes(Buffer.from('"parents":["'+FOLDER+'"]')));
 assert.ok(operation.data.includes(Buffer.from('sample pdf')));
 assert.match(operation.headers['Content-Type'],/^multipart\/related; boundary=/);
});

test('25 MB uploads use a Google Drive resumable session and stay inside the resources folder',async()=>{
 assert.equal(MAX_BYTES,25*1024*1024);
 const calls=[];
 const session='https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=opaque-test-id';
 const drive=createResourceDrive({folderId:FOLDER,request:async opts=>{
  calls.push(opts);
  if(opts.method==='POST')return {headers:{location:session},data:null};
  if(opts.method==='PUT')return {data:{id:FILE,name:'Large.pdf',mimeType:'application/pdf',size:String(MAX_BYTES)}};
  throw Error('Unexpected upload operation');
 }});
 const result=await drive.upload({name:'Large.pdf',buffer:Buffer.alloc(MAX_BYTES)});
 assert.equal(result.name,'Large.pdf');
 assert.equal(calls.length,2);
 assert.equal(calls[0].method,'POST');
 assert.equal(calls[0].params.uploadType,'resumable');
 assert.deepEqual(calls[0].data.parents,[FOLDER]);
 assert.equal(calls[0].headers['X-Upload-Content-Length'],String(MAX_BYTES));
 assert.equal(calls[1].method,'PUT');
 assert.equal(calls[1].url,session);
 assert.equal(calls[1].data.length,MAX_BYTES);
 assert.equal(calls[1].timeout,90_000);
});

test('Drive upload refuses a resumable session outside the Google API host',async()=>{
 const drive=createResourceDrive({request:async()=>({headers:{location:'https://elsewhere.example/collect'},data:null})});
 await assert.rejects(()=>drive.upload({name:'Large.pdf',buffer:Buffer.alloc(5*1024*1024+1)}),{status:503});
});

test('native Docs can be downloaded as PDF but cannot access files outside the folder',async()=>{
 const drive=createResourceDrive({request:async opts=>{
  if(opts.url.endsWith('/'+FILE))return {data:{id:FILE,name:'Welcome',parents:[FOLDER],mimeType:'application/vnd.google-apps.document'}};
  if(opts.url.endsWith('/'+FILE+'/export'))return {data:Readable.from(['PDF_CONTENT'])};
  throw Error('unexpected request');
 }});
 const file=await drive.download(FILE);
 assert.equal(file.mimeType,'application/pdf');
 assert.equal(file.name,'Welcome.pdf');
 const chunks=[];for await(const chunk of file.stream)chunks.push(chunk);
 assert.equal(Buffer.concat(chunks.map(x=>Buffer.from(x))).toString(),'PDF_CONTENT');
});

test('renames and deletions remain soft changes only',async()=>{
 const calls=[];
 const drive=createResourceDrive({request:async opts=>{
  calls.push(opts);
  if(opts.method==='GET')return {data:{id:FILE,name:'Guide.pdf',mimeType:'application/pdf',parents:[FOLDER]}};
  if(opts.method==='PATCH'&&opts.data.name)return {data:{id:FILE,name:opts.data.name,mimeType:'application/pdf'}};
  return {data:{}};
 }});
 const renamed=await drive.rename(FILE,'Guide updated.pdf');
 assert.equal(renamed.name,'Guide updated.pdf');
 await drive.trash(FILE);
 assert.equal(calls.filter(c=>c.method==='PATCH').length,2);
 assert.deepEqual(calls.at(-1).data,{trashed:true});
 assert.equal(calls.some(c=>c.method==='DELETE'),false);
});
