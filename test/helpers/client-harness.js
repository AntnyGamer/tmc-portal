'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'../..');
const html=fs.readFileSync(path.join(root,'public/index.html'),'utf8');
const script=name=>fs.readFileSync(path.join(root,'public',name+'.js'),'utf8');
const scripts=['app','content-features','member-hub','website-management','pos'].map(script);
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8'}});
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function typeSignInName(p,name){
 const input=p.$('signInFullName');input.focus();input.value=name;input.dispatchEvent(new p.w.Event('input',{bubbles:true}));
}

async function portal(t,handler=()=>undefined,{bus=[],timeout=15000,withContent=false,withHub=false,withWebsite=false,withPos=false,matchMedia,initialUrl='https://portal.example/'}={}){
 const dom=new JSDOM(html,{url:initialUrl,runScripts:'outside-only',pretendToBeVisual:true});
 const w=dom.window,requests=[];
 if(matchMedia)w.matchMedia=matchMedia;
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
  const method=options?.method||'GET';
  const result=typeof handler==='function'?await handler(url,options,w):
   await routeResponse(handler[method+' '+url],options,w);
  if(method==='GET'&&result===undefined){
   if(withHub&&url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
   if(withContent&&url==='/api/announcements')return json({items:[]});
   if(withContent&&url==='/api/rules')return json({acknowledged:true});
   if(withContent&&url==='/api/resources/recent-count?scope=member')return json({configured:true,count:0});
  }
  if(result!==undefined)return result;
  if(url==='/api/session')return json({stage:'locked',admin:false,personId:null,personName:null});
  if(url==='/api/lock')return json({ok:true});
  if(url==='/api/notifications')return json({notifications:[],unread_count:0});
  if(url==='/api/settings'&&(!options||options.method==='GET'))return json({preferences:{appearance:'light',timeFormat:'12h',dateFormat:'short'}});
  throw Error('Unexpected test request: '+url);
 };
 const enabled=[true,withContent,withHub,withWebsite,withPos];
 w.eval(scripts.filter((_,i)=>enabled[i]).join('\n')+'\nwindow.portalTest={state,archive,notifications,resources,screen,api,lockPortal,reload,render,refreshDeadlines,loadArchive,openPerson,openTask,openProgress,refreshNotifications,toggleNotifications,refreshSession,checkVisibleSession,refreshEmailStatus,loadResourceActivity,getMemberResources,dateString,dateTimeString,getDisplaySettings:()=>displaySettings,getLockPending:()=>lockPending,markPortalVisit,openBaileysAdmin,closeBaileysAdmin};');
 t.after(()=>w.close());await flush();
 const client=w.portalTest;
 const activate=()=>{
  Object.assign(client.state,{stage:'admin',gateType:'leadership',admin:true,personId:'1',personName:'Synthetic Admin',ranks:['President','Secretary'],people:[{id:'1',name:'Synthetic Admin',roles:['President']},{id:'2',name:'Synthetic Member',roles:['Secretary']}],tasks:[{id:'101',person_id:'1',title:'Private task',status:'current'}]});
  client.screen('admin');
 };
 return {w,client,requests,activate,$:id=>w.document.getElementById(id)};
}

async function routeResponse(route,options,w){
 const value=typeof route==='function'?await route(options,w):route;
 return value===undefined||value instanceof Response?value:json(value);
}

async function flush(count=2){
 for(let i=0;i<count;i++)await turn();
}

const deferred=()=>Promise.withResolvers();
function delayedResponse(){
 const queue=[];
 return {
  get pending(){return queue.length>0;},
  wait(){
   const request=deferred();
   queue.push(request);
   return request.promise;
  },
  respond(response){
   assert.ok(queue.length,'Expected a pending request');
   queue.shift().resolve(response);
  }
 };
}
const parseBody=options=>JSON.parse(options.body);
function pressKey(p,target,key,cancelable=true){
 field(p,target).dispatchEvent(new p.w.KeyboardEvent('keydown',{key,bubbles:true,cancelable}));
}
function withRole(p,stage,overrides={}){
 Object.assign(p.client.state,{stage,admin:stage==='admin',...overrides});
 p.client.screen(stage);
}
async function openNotificationSetup(p,count=2){
 p.activate();
 p.client.state.needsEmailPrompt=true;
 await p.client.reload();
 await flush(count);
}
function makeNotice(id,title='Note '+id){
 return {id:String(id),actor_id:'2',actor_name:'Member',task_title:title,created_at:'2026-11-16T12:00:00Z',read_at:null};
}
function makeFile(id,name,mimeType,properties={}){
 return {id,name,mimeType,...properties};
}

const field=(p,target)=>typeof target==='string'?p.$(target):target;
function submit(p,target){
 field(p,target).dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
}
function type(p,target,value,event='input'){
 const input=field(p,target);
 input.value=value;
 input.dispatchEvent(new p.w.Event(event,{bubbles:true}));
}
const choose=(p,target,value)=>type(p,target,value,'change');
const isHidden=node=>node.classList.contains('hidden');
async function click(p,target,count=2){
 field(p,target).click();
 await flush(count);
}
async function openPage(p,page){
 p.activate();
 await click(p,p.w.document.querySelector('[data-page-link="'+page+'"]'));
 return p.$('hubDialogContent');
}
async function openEvents(p){
 p.activate();
 await click(p,p.$('hubEventsHeading').parentElement.querySelector('button'));
}
async function openShortcut(p,id){
 p.activate();
 await click(p,id);
}
const openUpdates=p=>openShortcut(p,'shortcutUpdates');
const openSettings=p=>openShortcut(p,'openSettings');
const openResources=p=>openShortcut(p,'shortcutResources');
function setupPushMocks(p,registration,requestPermission){
 Object.defineProperty(p.w.navigator,'serviceWorker',{configurable:true,value:{ready:Promise.resolve(registration)}});
 p.w.PushManager=class{};
 p.w.Notification=requestPermission?{permission:'default',requestPermission}:{permission:'granted'};
}
function setupPhotoMocks(p){
 p.w.createImageBitmap=async()=>({width:1200,height:600,close(){}});
 p.w.HTMLCanvasElement.prototype.getContext=()=>({fillRect(){},drawImage(){}});
 p.w.HTMLCanvasElement.prototype.toDataURL=function(){
  assert.ok(this.width>0&&this.width<1200&&this.height>0&&this.height<600,'Photo is resized');
  assert.ok(Math.abs(this.width-2*this.height)<=1,'Photo aspect ratio is preserved');
  return 'data:image/jpeg;base64,abc=';
 };
}
function mockClock(t,p,now){
 t.mock.method(p.w.Date,'now',()=>now);
}
function makeEvent(id,overrides={}){
 return {id,kind:'event',title:'Event',description:'Test',audience:'all',mode:'in_person',location:'Hall',
  meeting_url:'',starts_at:'2027-01-02T14:00:00Z',ends_at:'2027-01-02T15:00:00Z',time_zone:'UTC',
  capacity:null,taken:0,revision:1,published:true,...overrides};
}
function makeTask(id,title,overrides={}){
 return {id,person_id:'1',title,status:'current',...overrides};
}
function makeRosterItem(id,name,overrides={}){
 return {id,name,roles:[],portal_type:'other',...overrides};
}

module.exports={
 delayedResponse,parseBody,pressKey,withRole,openUpdates,openNotificationSetup,makeNotice,makeFile,
 portal,json,flush,typeSignInName,submit,type,choose,isHidden,click,openPage,openEvents,openSettings,openResources,
 makeEvent,makeTask,makeRosterItem,setupPushMocks,setupPhotoMocks,mockClock,deferred
};
