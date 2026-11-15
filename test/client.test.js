'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'public/index.html'),'utf8');
const source=fs.readFileSync(path.join(root,'public/app.js'),'utf8');
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8'}});
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function portal(t,handler=()=>undefined,{bus=[],timeout=15000}={}){
 const dom=new JSDOM(html,{url:'https://portal.example/',runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,requests=[];
 w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 w.HTMLDialogElement.prototype.close=function(){if(this.open){this.open=false;this.dispatchEvent(new w.Event('close'));}};
 w.BroadcastChannel=class{
  constructor(){bus.push(this);}
  postMessage(data){for(const channel of bus)if(channel!==this)queueMicrotask(()=>channel.onmessage?.({data}));}
 };
 const nativeTimeout=w.setTimeout.bind(w);
 w.setTimeout=(fn,ms)=>nativeTimeout(fn,ms===15000?timeout:ms);
 w.fetch=async(url,options)=>{
  requests.push({url,options});
  const result=await handler(url,options,w);
  if(result!==undefined)return result;
  if(url==='/api/session')return json({stage:'locked',admin:false,personId:null,personName:null});
  if(url==='/api/lock')return json({ok:true});
  throw Error('Unexpected test request: '+url);
 };
 w.eval(source+'\nwindow.portalTest={state,archive,screen,api,lockPortal,reload,render,loadArchive,refreshSession,checkVisibleSession,getLockPending:()=>lockPending};');
 t.after(()=>w.close());await turn();await turn();
 const client=w.portalTest;
 const activate=()=>{
  Object.assign(client.state,{stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin',ranks:['President','Secretary'],people:[{id:'1',name:'Synthetic Admin',roles:['President']},{id:'2',name:'Synthetic Member',roles:['Secretary']}],tasks:[{id:'101',person_id:'1',title:'Private task',status:'current'}]});
  client.screen('admin');
 };
 return {w,client,requests,activate,$:id=>w.document.getElementById(id)};
}

test('Lock clears private data and forms even when server logout fails, and retry confirms logout',async t=>{
 let offline=true;
 const p=await portal(t,(url,options,w)=>{if(url==='/api/lock'&&offline)throw new w.TypeError('offline');});
 p.activate();p.$('archivedTasks').innerHTML='<p>Private archived task</p>';
 p.$('personDialog').showModal();p.$('personPassword').value='synthetic-password';p.$('memberPassword').value='synthetic-password';
 await p.client.lockPortal();
 assert.equal(p.client.state.stage,'locked');assert.equal(p.client.state.admin,false);
 assert.equal(p.client.state.people.length,0);assert.equal(p.client.state.tasks.length,0);
 assert.equal(p.$('leaders').innerHTML,'');assert.equal(p.$('archivedTasks').innerHTML,'');
 assert.equal(p.$('personPassword').value,'');assert.equal(p.$('memberPassword').value,'');
 assert.equal(p.$('personDialog').open,false);assert.equal(p.$('viewerPassword').disabled,true);
 assert.equal(p.$('retryLock').classList.contains('hidden'),false);
 assert.match(p.$('loginError').textContent,/could not be confirmed/);
 await assert.rejects(p.client.api('/api/login',{method:'POST',body:'{}'}),/retry sign out/);
 offline=false;await p.client.lockPortal();
 assert.equal(p.client.getLockPending(),false);assert.equal(p.$('viewerPassword').disabled,false);
 assert.equal(p.$('retryLock').classList.contains('hidden'),true);
});

test('a late overview response cannot repopulate a locked page',async t=>{
 let resolveOverview;
 const p=await portal(t,url=>{if(url==='/api/overview?active=1')return new Promise(resolve=>{resolveOverview=resolve;});});
 p.activate();const pending=p.client.reload();const rejected=assert.rejects(pending,/Session changed/);
 await turn();await p.client.lockPortal();
 resolveOverview(json({people:[{id:'1',name:'Should not return'}],tasks:[{id:'999',title:'Stale private task'}],ranks:[]}));
 await rejected;assert.equal(p.client.state.tasks.length,0);assert.equal(p.$('leaders').textContent,'');
});

test('HTML and malformed JSON API responses are rejected',async t=>{
 const p=await portal(t,url=>url==='/api/html'?new Response('<html>app shell</html>',{headers:{'Content-Type':'text/html'}}):url==='/api/bad-json'?new Response('{',{headers:{'Content-Type':'application/json'}}):undefined);
 await assert.rejects(p.client.api('/api/html'),/Unexpected server response/);
 await assert.rejects(p.client.api('/api/bad-json'),/Invalid server response/);
});

test('a 401 from the session endpoint never recursively refreshes itself',async t=>{
 let expired=false;
 const p=await portal(t,url=>url==='/api/session'&&expired?json({error:'Expired'},401):undefined);
 expired=true;const before=p.requests.length;
 await assert.rejects(p.client.api('/api/session'),/Expired/);
 assert.equal(p.requests.length-before,1);
});

test('a stalled API read times out and aborts its request',async t=>{
 let aborted=false;
 const p=await portal(t,(url,options,w)=>{
  if(url==='/api/stalled')return new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>{aborted=true;reject(new w.DOMException('Aborted','AbortError'));},{once:true}));
 },{timeout:10});
 await assert.rejects(p.client.api('/api/stalled'),/timed out/);assert.equal(aborted,true);
});

test('logout in one tab clears private content in another tab',async t=>{
 const bus=[];const first=await portal(t,()=>undefined,{bus});const second=await portal(t,()=>undefined,{bus});
 first.activate();second.activate();await first.client.lockPortal();await turn();
 assert.equal(second.client.state.stage,'locked');assert.equal(second.client.state.people.length,0);
 assert.equal(second.$('leaders').innerHTML,'');assert.equal(second.$('viewerPassword').disabled,false);
});

test('session expiry closes private dialogs and clears sensitive input',async t=>{
 const p=await portal(t);p.activate();p.$('personDialog').showModal();p.$('personPassword').value='synthetic-password';
 await p.client.checkVisibleSession();
 assert.equal(p.client.state.stage,'locked');assert.equal(p.$('personDialog').open,false);assert.equal(p.$('personPassword').value,'');
});

test('closing the person dialog clears the password field',async t=>{
 const p=await portal(t);p.$('personDialog').showModal();p.$('personPassword').value='synthetic-password';p.$('personDialog').close();
 assert.equal(p.$('personPassword').value,'');
});

test('the task index preserves person and status grouping and escapes text',async t=>{
 const p=await portal(t);p.activate();p.client.state.tasks.push({id:'102',person_id:'2',title:'<img src=x onerror=alert(1)>',status:'current'},{id:'103',person_id:'1',title:'Future task',status:'future'});
 p.client.render();
 const first=p.$('leaders').querySelector('[data-person-id="1"]');const second=p.$('leaders').querySelector('[data-person-id="2"]');
 assert.match(first.textContent,/Private task/);assert.doesNotMatch(first.textContent,/Future task/);
 assert.match(second.textContent,/<img src=x/);assert.equal(second.querySelector('.task-copy img'),null);
});

test('completed tasks load only on demand and append a second page',async t=>{
 const p=await portal(t,url=>url==='/api/archive'?json({tasks:[{id:'201',person_id:'1',title:'First archived task',status:'completed'}],nextCursor:'next-page'}):url==='/api/archive?before=next-page'?json({tasks:[{id:'202',person_id:'2',title:'Second archived task',status:'completed'}],nextCursor:null}):undefined);
 p.activate();assert.equal(p.requests.some(r=>r.url.startsWith('/api/archive')),false);
 p.$('archiveToggle').open=true;await p.client.loadArchive();
 assert.match(p.$('archivedTasks').textContent,/First archived task/);assert.equal(p.$('loadArchiveMore').classList.contains('hidden'),false);
 await p.client.loadArchive();
 assert.match(p.$('archivedTasks').textContent,/Second archived task/);assert.equal(p.client.archive.tasks.length,2);assert.equal(p.$('loadArchiveMore').classList.contains('hidden'),true);
});

test('a stale archive response is discarded after task data is refreshed',async t=>{
 let resolveArchive;
 const p=await portal(t,url=>url==='/api/archive'?new Promise(resolve=>{resolveArchive=resolve;}):url==='/api/overview?active=1'?json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],tasks:[],ranks:['President']}):undefined);
 p.activate();const oldPage=p.client.loadArchive();await turn();
 await p.client.reload();
 resolveArchive(json({tasks:[{id:'999',person_id:'1',title:'Old archived task'}],nextCursor:null}));await oldPage;
 assert.equal(p.client.archive.tasks.length,0);assert.doesNotMatch(p.$('archivedTasks').textContent,/Old archived task/);
});

test('the public page preserves all source role descriptions and duties',()=>{
 const data=require('../content/roles.json');const page=fs.readFileSync(path.join(root,'public/roles.html'),'utf8');const dom=new JSDOM(page);const document=dom.window.document;
 try{
  assert.equal(document.querySelectorAll('.role-profile').length,19);
  assert.equal(document.querySelector('.authority-note p').textContent,data.authority);
  for(const role of data.roles){
   const card=document.getElementById(role.slug);assert.ok(card,role.name);assert.equal(card.querySelector('h2').textContent,role.name);assert.equal(card.querySelectorAll('p')[1].textContent,role.description);
   assert.deepEqual([...card.querySelectorAll('li')].map(li=>li.textContent),role.duties);
  }
  assert.equal(document.querySelector('script'),null);
 }finally{dom.window.close();}
});
