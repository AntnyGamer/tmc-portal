'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const {join}=require('node:path');
const origin='https://portal.example';
const source=readFileSync(join(__dirname,'../public/sw.js'),'utf8');
function worker(clients=[]){
 const handlers=new Map(),opened=[];
 let releaseSkip;
 const skip=new Promise(resolve=>{releaseSkip=resolve;});
 runInNewContext(source,{URL,self:{location:{origin},addEventListener:(name,fn)=>handlers.set(name,fn),skipWaiting:()=>skip,clients:{matchAll:async()=>clients,openWindow:async url=>{opened.push(url);}}}});
 return {handlers,opened,releaseSkip};
}
function click(w,destination){
 let pending,closed=false;
 w.handlers.get('notificationclick')({notification:{close:()=>{closed=true;},data:{url:destination}},waitUntil:p=>{pending=p;}});
 assert.ok(closed);return pending;
}
test('worker installation tracks skipWaiting through waitUntil',async()=>{
 const w=worker();let pending,settled=false;
 w.handlers.get('install')({waitUntil:p=>{pending=p;}});
 assert.equal(typeof pending?.then,'function');
 pending.then(()=>{settled=true;});
 await Promise.resolve();
 assert.equal(settled,false);
 w.releaseSkip();
 await pending;
 assert.equal(settled,true);
});
test('notification click focuses the client returned by navigation',async()=>{
 let focused=0;
 const w=worker([{url:origin+'/',navigate:async url=>{assert.equal(url,origin+'/#notice-42');return {focus:async()=>{focused++;}};},focus:()=>{throw Error('old client');}}]);
 await click(w,'/#notice-42');assert.equal(focused,1);assert.deepEqual(w.opened,[]);
});
test('notification click opens the requested page when existing navigation fails',async()=>{
 for(const navigate of [async()=>null,async()=>{throw Error('Client closed');}]){
  const w=worker([{url:origin+'/',navigate}]);
  await click(w,'/#hub-notice-42');assert.deepEqual(w.opened,[origin+'/#hub-notice-42']);
 }
});
test('notification click reuses the exact open page and tries another tab if that closes',async()=>{
 const destination=origin+'/#notice-42';
 let focused=0,navigated=0;
 const other={url:origin+'/settings',navigate:async()=>{navigated++;return {focus:async()=>{focused++;}};}};
 const exact={url:destination,focus:async()=>{focused++;}};
 const w=worker([other,exact]);
 await click(w,'/#notice-42');
 assert.equal(focused,1);
 assert.equal(navigated,0);
 exact.focus=async()=>{throw Error('Tab closed');};
 await click(w,'/#notice-42');
 assert.equal(focused,2);
 assert.equal(navigated,1);
 assert.deepEqual(w.opened,[]);
});
test('notification click never opens an untrusted destination',async()=>{
 const w=worker();await click(w,'https://example.invalid/');assert.deepEqual(w.opened,[origin+'/']);
});
