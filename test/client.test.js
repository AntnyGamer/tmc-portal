'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {JSDOM}=require('jsdom');
const root=path.join(__dirname,'..');
const html=fs.readFileSync(path.join(root,'public/index.html'),'utf8');
const source=fs.readFileSync(path.join(root,'public/app.js'),'utf8');
const contentSource=fs.readFileSync(path.join(root,'public/content-features.js'),'utf8');
const hubSource=fs.readFileSync(path.join(root,'public/member-hub.js'),'utf8');
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json; charset=utf-8'}});
const turn=()=>new Promise(resolve=>setImmediate(resolve));
function typeSignInName(p,name){
 const input=p.$('signInFullName');input.focus();input.value=name;input.dispatchEvent(new p.w.Event('input',{bubbles:true}));
}

async function portal(t,handler=()=>undefined,{bus=[],timeout=15000,withContent=false,withHub=false,matchMedia,initialUrl='https://portal.example/'}={}){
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
  const result=await handler(url,options,w);
  if(result!==undefined)return result;
  if(url==='/api/session')return json({stage:'locked',admin:false,personId:null,personName:null});
  if(url==='/api/lock')return json({ok:true});
  if(url==='/api/notifications')return json({notifications:[],unread_count:0});
  if(url==='/api/settings'&&(!options||options.method==='GET'))return json({preferences:{appearance:'light',timeFormat:'12h',dateFormat:'short'}});
  throw Error('Unexpected test request: '+url);
 };
 w.eval(source+(withContent?'\n'+contentSource:'')+(withHub?'\n'+hubSource:'')+'\nwindow.portalTest={state,archive,notifications,resources,screen,api,lockPortal,reload,render,refreshDeadlines,loadArchive,openPerson,openTask,openProgress,refreshNotifications,toggleNotifications,refreshSession,checkVisibleSession,refreshEmailStatus,loadResourceActivity,getMemberResources,dateString,dateTimeString,getDisplaySettings:()=>displaySettings,getLockPending:()=>lockPending,markPortalVisit};');
 t.after(()=>w.close());await turn();await turn();
 const client=w.portalTest;
 const activate=()=>{
  Object.assign(client.state,{stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin',ranks:['President','Secretary'],people:[{id:'1',name:'Synthetic Admin',roles:['President']},{id:'2',name:'Synthetic Member',roles:['Secretary']}],tasks:[{id:'101',person_id:'1',title:'Private task',status:'current'}]});
  client.screen('admin');
 };
 return {w,client,requests,activate,$:id=>w.document.getElementById(id)};
}


test('first-time sign-in prominently offers activation and opens the code form',async t=>{
 const p=await portal(t,url=>url==='/api/people-options?entry_type=other'?
  json({people:[{id:'2',name:'New Member'},{id:'3',name:'Existing Member'}]}):undefined);
 p.$('login').querySelector('[data-entry-type="other"]').click();await turn();await turn();
 const button=p.$('showActivation');
 assert.match(button.closest('.activation-prompt').textContent,/First time signing in\?/);
 assert.match(button.closest('.activation-prompt').textContent,/six-digit activation code/);
 assert.equal(button.textContent.trim(),'Activate your account');
 button.click();
 assert.match(p.$('memberError').textContent,/Enter your name first/);
 typeSignInName(p,'Existing');p.$('signInSuggestions').firstElementChild.click();
 assert.equal(button.closest('.activation-prompt').classList.contains('hidden'),false);
 typeSignInName(p,'New');p.$('signInSuggestions').firstElementChild.click();
 assert.equal(button.closest('.activation-prompt').classList.contains('hidden'),false);
 button.click();
 assert.equal(p.client.state.stage,'activation');
 assert.equal(p.$('activationName').textContent,'New Member · #2');
 assert.equal(p.w.document.activeElement,p.$('activationCode'));
 p.$('activationBack').click();
 assert.equal(p.client.state.stage,'identity');
 assert.equal(p.w.document.activeElement,button);
});

test('service status appears only after three rejected password attempts and clears on leaving sign-in',async t=>{
 let responseStatus=401;
 const p=await portal(t,url=>url==='/api/people-options?entry_type=other'?json({people:[{id:'2',name:'One',has_password:true},{id:'3',name:'Two',has_password:true}]}):url==='/api/member'?json({error:'Sign-in failed'},responseStatus):undefined);
 p.$('login').querySelector('[data-entry-type="other"]').click();await turn();await turn();
 const field=p.$('memberPassword'),link=p.$('signInServiceStatus');
 typeSignInName(p,'One');field.value='old password';typeSignInName(p,'Two');assert.equal(field.value,'');
 const attempt=async()=>{field.value='wrong password';p.$('memberForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();};
 assert.ok(link.classList.contains('hidden'));
 await attempt();assert.equal(field.value,'');assert.ok(link.classList.contains('hidden'));
 responseStatus=503;await attempt();assert.ok(link.classList.contains('hidden'));
 responseStatus=401;await attempt();assert.ok(link.classList.contains('hidden'));
 await attempt();assert.equal(link.classList.contains('hidden'),false);assert.equal(link.href,'https://status.themoralcoalition.org/');assert.equal(link.target,'_blank');assert.ok(link.relList.contains('noopener'));
 p.$('identityBack').click();assert.ok(link.classList.contains('hidden'));
});

test('pending sign-in prevents account switching and restores controls after rejection',async t=>{
 let finish;
 const p=await portal(t,url=>url==='/api/people-options?entry_type=other'?json({people:[{id:'2',name:'One',has_password:true},{id:'3',name:'Two',has_password:true}]}):url==='/api/member'?new Promise(resolve=>{finish=resolve;}):undefined);
 p.$('login').querySelector('[data-entry-type="other"]').click();await turn();await turn();
 typeSignInName(p,'One');p.$('memberPassword').value='wrong password';
 p.$('memberForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();
 for(const id of ['signInFullName','clearSignInSearch','memberPassword','identityBack','retryNames'])assert.equal(p.$(id).disabled,true,id);
 finish(json({error:'Incorrect personal password.'},401));await turn();await turn();
 for(const id of ['signInFullName','clearSignInSearch','memberPassword','identityBack','retryNames'])assert.equal(p.$(id).disabled,false,id);
 assert.equal(p.w.document.activeElement,p.$('memberPassword'));
 assert.equal(p.$('memberPassword').value,'');
 p.$('memberPassword').value='another password';
 p.$('memberForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();
 p.client.screen('locked');
 finish(json({error:'Incorrect personal password.'},401));await turn();await turn();
 assert.equal(p.$('memberError').textContent,'');
 assert.equal(p.$('signInFullName').disabled,false);
 assert.ok(p.$('signInServiceStatus').classList.contains('hidden'));
});

test('personal sign-in loads notification setup eligibility from the session',async t=>{
 let signedIn=false;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/member'&&options?.method==='POST'){
   signedIn=true;
   return json({ok:true,personId:'2',personName:'Fresh Member',gateType:'other',admin:false});
  }
  if(url==='/api/session'&&signedIn)return json({
   stage:'member',admin:false,personId:'2',personName:'Fresh Member',gateType:'other',emailPrompt:true
  });
  if(url==='/api/overview?active=1')return json({people:[],tasks:[],ranks:[]});
  if(url==='/api/email-preferences')return json({configured:false,email:'',enabled:false,pending:''});
  if(url==='/api/push')return json({configured:false,publicKey:null});
 });
 p.client.screen('identity');
 typeSignInName(p,'Fresh Member');
 p.$('memberPassword').value='testpassword';
 p.$('memberForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();await turn();await turn();
 assert.equal(p.client.state.stage,'member');
 assert.equal(p.client.state.needsEmailPrompt,true);
 assert.equal(p.$('notificationSetupDialog').open,true);
 assert.equal(p.$('setupInstallHome').textContent,'Add to Home Screen');
});

test('personal sign-in does not reopen dismissed notification setup',async t=>{
 let signedIn=false;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/member'&&options?.method==='POST'){
   signedIn=true;
   return json({ok:true,personId:'2',personName:'Returning Member',gateType:'other',admin:false});
  }
  if(url==='/api/session'&&signedIn)return json({
   stage:'member',admin:false,personId:'2',personName:'Returning Member',gateType:'other',emailPrompt:false
  });
  if(url==='/api/overview?active=1')return json({people:[],tasks:[],ranks:[]});
  if(url==='/api/email-preferences')return json({configured:false,email:'',enabled:false,pending:''});
 });
 p.client.screen('identity');
 typeSignInName(p,'Returning Member');
 p.$('memberPassword').value='testpassword';
 p.$('memberForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();await turn();await turn();
 assert.equal(p.client.state.stage,'member');
 assert.equal(p.client.state.needsEmailPrompt,false);
 assert.equal(p.$('notificationSetupDialog').open,false);
});

test('activating an account opens the welcome tour before notification setup even without configured email services',async t=>{
 const p=await portal(t,(url,options)=>{
  if(url==='/api/activate'&&options?.method==='POST')
   return json({ok:true,admin:false,personId:'2',personName:'New Member',gateType:'other'});
  if(url==='/api/overview?active=1')return json({people:[],tasks:[],ranks:[]});
  if(url==='/api/email-preferences')return json({configured:false,email:'',enabled:false,pending:''});
  if(url==='/api/push')return json({configured:false,publicKey:null});
 });
 p.client.screen('activation');
 p.$('activationFullName').value='New Member';
 p.$('activationCode').value='123456';
 p.$('activationPassword').value='mypassword1';
 p.$('activationConfirm').value='mypassword1';
 p.$('activationForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();await turn();await turn();
 assert.equal(p.client.state.stage,'member');
 assert.equal(p.$('portalTourDialog').open,true);
 assert.equal(p.$('notificationSetupDialog').open,false);
 assert.equal(p.$('tourTitle').textContent,'Welcome, New!');
 p.$('tourNext').click();assert.match(p.$('tourTitle').textContent,/Meet your organization/);
 p.$('tourBack').click();assert.equal(p.$('tourTitle').textContent,'Welcome, New!');
 p.$('tourNext').click();p.$('tourNext').click();
 assert.ok(p.w.document.querySelector('.tour-target'));
 p.$('tourVisit').click();
 p.$('shortcutTasks').click();
 p.w.document.querySelector('.portal-sidebar [data-page-link="home"]').click();
 await turn();
 assert.equal(p.$('notificationSetupDialog').open,false,'returning Home during practice must not interrupt the tour');
 p.$('tourResumeButton').click();
 p.$('portalTourDialog').dispatchEvent(new p.w.MouseEvent('click',{bubbles:true,clientX:-1}));
 await turn();await turn();
 assert.equal(p.$('portalTourDialog').open,false);
 assert.equal(p.w.document.querySelector('.tour-target'),null);
 assert.equal(p.$('notificationSetupDialog').open,true);
 assert.equal(p.$('setupTasksEmail').checked,true);
 assert.equal(p.$('setupAnnouncementsPush').checked,true);
 assert.match(p.$('notificationSetupMessage').textContent,/not been configured/);
});

test('guided tour opens real pages, tracks controls after loading, and resumes after practice',async t=>{
 let loadEvents,failSave=true;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/settings')return json({preferences:{},portalTour:'tasks'});
  if(url==='/api/settings/tour'){
   const {step}=JSON.parse(options.body);
   if(failSave){failSave=false;return json({error:'Offline'},503);}
   return json({step});
  }
  if(url==='/api/hub/events')return new Promise(resolve=>{loadEvents=()=>resolve(json({items:[]}));});
 },{withHub:true});
 p.activate();
 p.w.document.querySelector('[data-portal-tour]').click();
 await turn();await turn();
 assert.equal(p.w.location.pathname,'/assignments');
 assert.equal(p.w.document.querySelector('.tour-target').dataset.view,'future');
 const historyLength=p.w.history.length;
 p.$('tourVisit').click();
 assert.equal(p.$('portalTourDialog').open,false);
 assert.equal(p.$('tourResume').hidden,false);
 assert.equal(p.w.document.querySelector('.tour-target'),null);
 assert.equal(p.w.document.activeElement.dataset.view,'future');
 p.w.document.activeElement.click();
 assert.equal(p.client.state.view,'future');
 p.$('tourResumeButton').click();
 p.$('tourNext').click();
 assert.equal(p.w.location.pathname,'/events');
 assert.equal(p.w.history.length,historyLength);
 assert.equal(p.$('portalTourDialog').open,true);
 assert.equal(p.w.document.querySelector('.tour-target'),p.$('hubDialogTitle'));
 loadEvents();
 await new Promise(resolve=>setTimeout(resolve,35));
 assert.equal(p.w.document.querySelector('.tour-target').dataset.hub,'activity-calendar');
 assert.match(p.$('tourSaveStatus').textContent,/couldn’t sync/);
 p.$('tourClose').click();
 p.w.document.querySelector('[data-portal-tour]').click();
 await turn();await turn();
 assert.equal(p.$('tourTitle').textContent,'Events','reopening retains the latest step after a save failure');
 p.$('tourBack').click();
 assert.equal(p.w.location.pathname,'/assignments');
 p.w.document.querySelector('[data-portal-action="home"]').click();
 assert.equal(p.$('portalTourDialog').open,false);
 assert.equal(p.w.document.querySelector('.tour-target'),null);
});

test('the tour sends the newest progress after a slow save and restores an unsynced step',async t=>{
 let release,failLatest=true;
 const requested=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/settings')return json({preferences:{},portalTour:'welcome'});
  if(url==='/api/settings/tour'){
   const {step}=JSON.parse(options.body);
   requested.push(step);
   if(requested.length===1)return new Promise(resolve=>{release=()=>resolve(json({step}));});
   if(failLatest){failLatest=false;return json({error:'Offline'},503);}
   return json({step});
  }
 },{withHub:true});
 p.w.sessionStorage.setItem('tmc-unsaved-tour:1','home');
 p.activate();
 p.w.document.querySelector('[data-portal-tour]').click();
 await turn();await turn();
 assert.equal(p.$('tourTitle').textContent,'Your dashboard');
 p.$('tourNext').click();p.$('tourNext').click();p.$('tourNext').click();
 assert.deepEqual(requested,['home']);
 release();
 await turn();await turn();
 assert.deepEqual(requested,['home','opportunities']);
 assert.equal(p.w.sessionStorage.getItem('tmc-unsaved-tour:1'),'opportunities');
 p.w.dispatchEvent(new p.w.Event('online'));
 await turn();await turn();
 assert.deepEqual(requested,['home','opportunities','opportunities']);
 assert.equal(p.w.sessionStorage.getItem('tmc-unsaved-tour:1'),null);
});

test('assignment tabs support arrow keys and keep one keyboard stop',async t=>{
 const p=await portal(t);p.activate();
 p.$('shortcutTasks').click();
 const current=p.$('currentAssignmentsTab'),future=p.$('futureAssignmentsTab');
 current.focus();
 current.dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}));
 assert.equal(p.w.document.activeElement,future);
 assert.equal(p.client.state.view,'future');
 assert.equal(current.tabIndex,-1);
 assert.equal(future.tabIndex,0);
 assert.equal(p.$('leaders').getAttribute('aria-labelledby'),future.id);
 future.dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'Home',bubbles:true,cancelable:true}));
 assert.equal(p.w.document.activeElement,current);
 assert.equal(p.client.state.view,'current');
 const help=p.$('leaders').querySelector('.task-help');
 assert.equal(help.open,false);
 assert.equal(p.$('leaders').querySelector('.task-actions .primary').textContent.trim(),'Done');
 help.open=true;
 help.querySelector('select').focus();
 p.client.render();
 const refreshedHelp=p.$('leaders').querySelector('.task-help');
 assert.equal(refreshedHelp.open,true);
 assert.equal(p.w.document.activeElement,refreshedHelp.querySelector('select'));
});

test('dashboard install recommendation works before a native prompt and after a dismissal',async t=>{
 const p=await portal(t);
 Object.defineProperty(p.w.navigator,'userAgent',{value:'Android Chrome/140.0'});
 p.activate();
 const button=p.$('dashboardInstall'),promo=button.closest('[data-install-recommendation]');
 assert.equal(promo.hidden,false);
 button.click();
 assert.match(p.$('installHomeInstructions').textContent,/Install app or Add to Home screen/);
 p.$('installHomeDialog').close();
 let nativePromptCount=0,finish;
 const event=new p.w.Event('beforeinstallprompt',{cancelable:true});
 event.prompt=()=>{nativePromptCount++;};
 event.userChoice=new Promise(resolve=>{finish=resolve;});
 p.w.dispatchEvent(event);
 button.click();button.click();
 assert.equal(nativePromptCount,1);
 assert.equal(button.disabled,true);
 finish({outcome:'dismissed'});
 await turn();
 assert.equal(button.disabled,false);
 assert.equal(promo.hidden,false);
 promo.querySelector('[data-dismiss-install]').click();
 assert.equal(promo.hidden,true);
 p.$('installHomeButton').click();
 assert.equal(p.$('installHomeDialog').open,true);
});

test('confirmed installation suppresses dashboard prompts on a later browser visit',async t=>{
 const p=await portal(t);
 Object.defineProperty(p.w.navigator,'userAgent',{value:'Android Chrome/140.0'});
 p.activate();
 p.w.dispatchEvent(new p.w.StorageEvent('storage',{key:'tmc-install-confirmed',newValue:'1'}));
 assert.equal(p.$('dashboardInstall').closest('aside').hidden,true);
 p.$('installHomeButton').click();
 assert.equal(p.$('installHomeDialog').open,true);
 p.$('installHomeDialog').close();
 p.w.dispatchEvent(new p.w.Event('beforeinstallprompt',{cancelable:true}));
 assert.equal(p.$('dashboardInstall').closest('aside').hidden,false);
});

test('the final tour step offers installation and can still finish after opening the guide',async t=>{
 const saved=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/settings')return json({preferences:{},portalTour:'install'});
  if(url==='/api/settings/tour'){
   const {step}=JSON.parse(options.body);saved.push(step);return json({step});
  }
 });
 p.activate();
 p.w.document.querySelector('[data-portal-tour]').click();
 await turn();await turn();
 assert.equal(p.$('tourNext').textContent,'Finish tour');
 assert.equal(p.$('tourInstall').hidden,false);
 p.$('tourInstall').click();
 assert.equal(p.$('installHomeDialog').open,true);
 assert.equal(p.$('portalTourDialog').open,true);
 p.$('installHomeDialog').close();
 const prompt=new p.w.Event('beforeinstallprompt',{cancelable:true});
 prompt.prompt=()=>Promise.resolve({outcome:'accepted'});
 prompt.userChoice=Promise.resolve({outcome:'accepted'});
 p.w.dispatchEvent(prompt);
 p.$('tourInstall').click();await turn();
 assert.equal(p.$('tourInstall').hidden,false,'accepting a prompt does not confirm installation');
 assert.equal(p.w.localStorage.getItem('tmc-install-confirmed'),null);
 p.w.dispatchEvent(new p.w.Event('appinstalled'));
 assert.equal(p.w.localStorage.getItem('tmc-install-confirmed'),'1');
 assert.equal(p.$('tourInstall').hidden,true);
 p.$('tourNext').click();
 await turn();
 assert.deepEqual(saved,['complete']);
 assert.equal(p.$('portalTourDialog').open,false);
 assert.equal(p.w.document.querySelector('[data-portal-tour]').textContent,'Replay tour');
});

test('notification setup saves email and device push choices after a user click',async t=>{
 let requestsForPermission=0,postEmail=null,postPush=null;
 const endpoint='https://fcm.googleapis.com/fcm/send/onboarding-device';
 const sub={endpoint};
 const registration={pushManager:{getSubscription:async()=>null,subscribe:async()=>sub}};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/overview?active=1')return json({people:[],tasks:[],ranks:[]});
  if(url==='/api/email-preferences'&&(!options?.method||options.method==='GET'))
   return json({configured:true,email:'',enabled:false,pending:''});
  if(url==='/api/push')return json({configured:true,publicKey:'BAbQbXL'});
  if(url==='/api/email-preferences'&&options.method==='POST'){
   postEmail=JSON.parse(options.body);
   return json({ok:true,pending:postEmail.email,verified:false});
  }
  if(url==='/api/push/subscription'&&options.method==='POST'){
   postPush=JSON.parse(options.body);return json({subscribed:true});
  }
 });
 Object.defineProperty(p.w.navigator,'serviceWorker',{configurable:true,value:{ready:Promise.resolve(registration)}});
 p.w.PushManager=class{};
 p.w.Notification={permission:'default',requestPermission:async()=>{requestsForPermission++;return 'granted';}};
 p.activate();p.client.state.needsEmailPrompt=true;
 await p.client.reload();await turn();await turn();
 assert.equal(requestsForPermission,0,'showing the first-time popup never asks for permission');
 for(const id of ['setupTasksEmail','setupTasksPush','setupAnnouncementsEmail','setupAnnouncementsPush'])
  assert.equal(p.$(id).checked,true);
 assert.equal(p.$('setupInactivityEmail').checked,true,'inactivity reminders are preselected but can be declined');
 p.$('setupInactivityEmail').checked=true;
 p.$('setupEmailAddress').value='member@example.org';
 p.$('notificationSetupForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();await turn();await turn();
 assert.equal(requestsForPermission,1,'permission must follow user submission');
 assert.deepEqual(postEmail,{email:'member@example.org',enabled:true,announcementsEnabled:true,inactivityEnabled:true});
 assert.deepEqual(postPush,{endpoint,tasksEnabled:true,announcementsEnabled:true});
 assert.equal(p.$('notificationSetupDialog').open,false);
 assert.equal(p.$('emailPendingNotice').classList.contains('hidden'),false);
});

test('Home Screen button uses a native install prompt or gives device-specific instructions',async t=>{
 const p=await portal(t);
 p.activate();
 p.$('installHomeButton').click();
 assert.equal(p.$('installHomeDialog').open,true);
 assert.match(p.$('installHomeInstructions').textContent,/browser menu/);
 p.$('installHomeDialog').close();
 const originalUA=p.w.navigator.userAgent;
 Object.defineProperty(p.w.navigator,'userAgent',{configurable:true,value:'iPhone'});
 p.$('installHomeButton').click();
 assert.equal(p.$('iosInstallGuide').classList.contains('hidden'),false);
 assert.match(p.$('iosInstallGuide').textContent,/Add to Home Screen/);
 p.$('installHomeDialog').close();
 Object.defineProperty(p.w.navigator,'userAgent',{configurable:true,value:originalUA});
 let prompted=0;
 const event=new p.w.Event('beforeinstallprompt',{cancelable:true});
 event.prompt=()=>{prompted++;};
 event.userChoice=Promise.resolve({outcome:'dismissed'});
 p.w.dispatchEvent(event);
 assert.equal(event.defaultPrevented,true);
 p.$('setupInstallHome').click();
 assert.equal(prompted,1);
 assert.equal(p.$('installHomeDialog').open,false);
});

test('person editor splits and recombines the full name',async t=>{
 let submitted=null;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/people/1'&&options?.method==='PATCH'){
   submitted=JSON.parse(options.body);
   return new Promise(()=>{});
  }
 });
 p.activate();
 p.client.openPerson({...p.client.state.people[0],name:'Mary Jane Watson',portal_visit_count:4,portal_activity_at:'2026-11-26T14:00:00Z'});
 assert.match(p.$('personVisitStats').textContent,/Portal visits: 4/);
 assert.doesNotMatch(p.$('personVisitStats').textContent,/Not recorded/);
 assert.equal(p.$('personFirstName').value,'Mary Jane');
 assert.equal(p.$('personLastName').value,'Watson');
 p.$('personFirstName').value='Mary';
 p.$('personLastName').value='Watson';
 p.$('personForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();
 assert.equal(submitted.name,'Mary Watson');
 assert.equal(p.$('personFirstName').required,true);
 assert.equal(p.$('personLastName').required,true);
});


test('push notifications require an explicit click and save preferences for this device',async t=>{
 let permissionRequests=0,saved=null,finishDisable,unsubscribed=0,holdStatus=false,finishStatus;
 const endpoint='https://fcm.googleapis.com/fcm/send/test-device';
 const subscription={endpoint,unsubscribe:async()=>{unsubscribed++;return true;}};
 const registration={pushManager:{
  getSubscription:async()=>saved?subscription:null,
  subscribe:async()=>subscription
 }};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/push')return json({configured:true,publicKey:'BAbQbXL'}); 
  if(url==='/api/push/subscription'&&options?.method==='POST'){
   saved=JSON.parse(options.body);return json({subscribed:true});
  }
  if(url==='/api/push/subscription'&&options?.method==='DELETE')return new Promise(resolve=>{finishDisable=resolve;});
  if(url==='/api/push/status'){
   if(holdStatus)return new Promise(resolve=>{finishStatus=resolve;});
   return json({configured:true,subscribed:!!saved,tasksEnabled:true,announcementsEnabled:false});
  }
  if(url==='/api/hub/onboarding/notifications')return json({steps:['notifications']});
  return undefined;
 });
 p.w.PushManager=class{};
 p.w.Notification={permission:'default',requestPermission:async()=>{permissionRequests++;return 'granted';}};
 Object.defineProperty(p.w.navigator,'serviceWorker',{configurable:true,value:{ready:Promise.resolve(registration)}});
 p.activate();
 p.$('pushSettingsButton').click();await turn();await turn();
 assert.equal(permissionRequests,0);
 assert.equal(p.$('pushEnable').disabled,false);
 p.$('pushAnnouncements').checked=true;
 p.$('pushEnable').click();await turn();await turn();await turn();
 assert.equal(permissionRequests,1);
 assert.equal(saved.endpoint,endpoint);
 assert.equal(saved.tasksEnabled,true);
 assert.equal(saved.announcementsEnabled,true);
 assert.match(p.$('pushMessage').textContent,/enabled/);
 assert.equal(p.$('pushEnable').textContent,'Save preferences');
 assert.equal(p.$('pushDialog').open,false,'saving preferences closes the dialog');
 assert.ok(p.requests.some(request=>request.url==='/api/hub/onboarding/notifications'&&request.options.method==='PATCH'));
 p.$('pushDialog').close();holdStatus=true;
 p.$('pushSettingsButton').click();await turn();await turn();
 assert.equal(typeof finishStatus,'function');
 p.$('pushDialog').close();holdStatus=false;
 p.$('pushSettingsButton').click();await turn();await turn();
 p.$('pushAnnouncements').checked=true;
 finishStatus(json({configured:true,subscribed:true,tasksEnabled:false,announcementsEnabled:false}));await turn();await turn();
 assert.equal(p.$('pushTasks').checked,true);
 assert.equal(p.$('pushAnnouncements').checked,true);
 p.$('pushDisable').click();await turn();
 assert.equal(p.$('pushEnable').disabled,true);
 assert.equal(p.$('pushDisable').disabled,true);
 assert.equal(typeof finishDisable,'function');
 p.$('pushEnable').click();assert.equal(permissionRequests,1);
 p.client.screen('locked');p.activate();
 p.$('pushSettingsButton').click();await turn();await turn();
 assert.equal(p.$('pushDisable').disabled,false);
 finishDisable(json({ok:true}));await turn();
 assert.equal(unsubscribed,0);
 assert.equal(p.$('pushEnable').disabled,false);
});

test('push repair replaces mismatched or missing registrations only after an explicit click',async t=>{
 const publicKey='AQID',oldEndpoint='https://fcm.googleapis.com/fcm/send/old-device';
 let subscribed=true,removed=[],saved=[],replacements=0;
 let current={endpoint:oldEndpoint,options:{applicationServerKey:new Uint8Array([3,2,1]).buffer},
  unsubscribe:async()=>{current=null;return true;}};
 const registration={pushManager:{
  getSubscription:async()=>current,
  subscribe:async options=>{
   assert.deepEqual([...options.applicationServerKey],[1,2,3]);
   current={endpoint:'https://fcm.googleapis.com/fcm/send/replacement-'+(++replacements),
    options:{applicationServerKey:new Uint8Array([1,2,3]).buffer},
    unsubscribe:async()=>{current=null;return true;}};
   return current;
  }
 }};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/push')return json({configured:true,publicKey});
  if(url==='/api/push/status')return json({configured:true,subscribed,tasksEnabled:true,announcementsEnabled:true,hubEnabled:true});
  if(url==='/api/push/subscription'&&options.method==='DELETE'){
   removed.push(JSON.parse(options.body).endpoint);subscribed=false;return json({ok:true});
  }
  if(url==='/api/push/subscription'&&options.method==='POST'){
   saved.push(JSON.parse(options.body));subscribed=true;return json({subscribed:true});
  }
 });
 p.w.PushManager=class{};
 p.w.Notification={permission:'granted'};
 Object.defineProperty(p.w.navigator,'serviceWorker',{configurable:true,value:{ready:Promise.resolve(registration)}});
 p.activate();
 p.$('pushSettingsButton').click();await turn();await turn();
 assert.equal(p.$('pushEnable').textContent,'Repair notifications');
 assert.equal(replacements,0);
 p.$('pushEnable').click();await turn();await turn();await turn();
 assert.deepEqual(removed,[oldEndpoint]);
 assert.equal(replacements,1);
 assert.equal(saved[0].endpoint,current.endpoint);
 assert.equal(saved[0].announcementsEnabled,true);
 assert.equal(saved[0].hubEnabled,true);
 p.$('pushDialog').close();
 subscribed=false;
 p.$('pushSettingsButton').click();await turn();await turn();
 assert.equal(p.$('pushEnable').textContent,'Enable notifications');
 assert.equal(replacements,1);
 p.$('pushEnable').click();await turn();await turn();await turn();
 assert.equal(replacements,2);
 assert.equal(removed.length,1);
 assert.equal(saved[1].endpoint,current.endpoint);
});

test('sign-in suggests exact, partial and close mistyped names in order',async t=>{
 const people=[{id:'4',name:'Álvaro Rice'},{id:'5',name:'Cora Smith'},{id:'6',name:'Drew Álvaro'},{id:'7',name:'Grace Lee'},{id:'8',name:'Zoe Reed'},{id:'9',name:'李明'},{id:'10',name:'Alva Rice'}];
 const p=await portal(t,url=>{
  if(url==='/api/people-options?entry_type=other')return json({people});
  if(url==='/api/member')return json({error:'Incorrect personal password.'},401);
 });
 p.$('login').querySelector('[data-entry-type="other"]').click();await turn();await turn();
 const input=p.$('signInFullName'),list=p.$('signInSuggestions');
 assert.equal(p.w.document.activeElement,input);
 assert.equal(p.w.document.querySelector('#identity select'),null);
 assert.equal(list.classList.contains('hidden'),true);
 const listed=()=>[...list.children].map(option=>option.textContent);
 typeSignInName(p,'alva');assert.equal(listed()[0],'Álvaro Rice · #4');assert.ok(listed().includes('Drew Álvaro · #6'));
 typeSignInName(p,'alvaro');assert.equal(listed()[0],'Álvaro Rice · #4');assert.ok(listed().includes('Alva Rice · #10'));
 typeSignInName(p,'alavro');assert.equal(listed()[0],'Álvaro Rice · #4');
 typeSignInName(p,'alvrao riec');assert.equal(listed()[0],'Álvaro Rice · #4');
 typeSignInName(p,'alvrao rixc');assert.ok(!listed().includes('Álvaro Rice · #4'));
 typeSignInName(p,'李明');assert.deepEqual(listed(),['李明 · #9']);
 typeSignInName(p,'zoe');input.dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true,cancelable:true}));
 assert.equal(input.getAttribute('aria-activedescendant'),list.firstElementChild.id);
 input.dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 assert.equal(input.value,'Zoe Reed');assert.equal(p.w.document.activeElement,p.$('memberPassword'));
 p.$('memberPassword').value='synthetic-password';
 p.$('memberForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();
 const attempt=p.requests.find(request=>request.url==='/api/member');
 assert.deepEqual(JSON.parse(attempt.options.body),{entry_type:'other',person_id:'8',password:'synthetic-password'});
 p.$('signInFullName').value='Zoe Reeed';p.$('memberPassword').value='synthetic-password';
 p.$('memberForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();
 assert.equal(JSON.parse(p.requests.filter(request=>request.url==='/api/member').at(-1).options.body).name,'Zoe Reeed');
});

test('going back clears the filter and ignores a late name list from the previous area',async t=>{
 let finishLeadership,attempts=0;
 const p=await portal(t,url=>{
  if(url==='/api/people-options?entry_type=leadership')return new Promise(resolve=>{finishLeadership=resolve;});
  if(url==='/api/people-options?entry_type=other')return ++attempts===1?
   json({error:'Names are temporarily unavailable.'},503):json({people:[{id:'4',name:'Other Volunteer'}]});
 });
 const leadership=p.$('login').querySelector('[data-entry-type="leadership"]');
 leadership.click();assert.equal(p.$('identityHeading').textContent,'Leadership sign-in');
 typeSignInName(p,'Late');
 p.$('identityBack').click();assert.equal(p.w.document.activeElement,leadership);
 p.$('login').querySelector('[data-entry-type="other"]').click();await turn();
 assert.equal(p.$('signInFullName').value,'');
 assert.match(p.$('memberError').textContent,/temporarily unavailable/);
 p.$('retryNames').click();await turn();
 finishLeadership(json({people:[{id:'1',name:'Late Leader'}]}));await turn();
 typeSignInName(p,'Other');assert.match(p.$('signInSuggestions').textContent,/Other Volunteer/);
 typeSignInName(p,'Late');assert.doesNotMatch(p.$('signInSuggestions').textContent,/Late Leader/);
 assert.equal(p.requests.some(request=>request.url==='/api/lock'),false);
});

test('administrators can filter people by area and reset the filter on Lock',async t=>{
 const p=await portal(t);p.activate();
 const admin=p.client.state;
 admin.people=[{id:'1',name:'A Leader',portal_type:'leadership',roles:['President']},{id:'2',name:'A Member',portal_type:'other',other_label:'member',roles:[]},{id:'3',name:'A Volunteer',portal_type:'other',other_label:'volunteer',roles:[]}];
 admin.tasks=[{id:'101',person_id:'1',title:'Leadership task',status:'current'},{id:'102',person_id:'2',title:'Member task',status:'current'},{id:'103',person_id:'3',title:'Volunteer task',status:'current'}];
 p.client.render();assert.equal(p.$('leaders').querySelectorAll('section.person').length,3);
 const toggle=()=>p.$('leaders').querySelector('[data-action="toggleassignments"][data-id="2"]');
 assert.equal(toggle().getAttribute('aria-expanded'),'true');
 assert.match(toggle().textContent,/1 assignment/);
 toggle().focus();toggle().click();
 assert.equal(toggle().getAttribute('aria-expanded'),'false');
 assert.equal(p.$('person-assignments-2').classList.contains('hidden'),true);
 assert.equal(p.$('person-assignments-1').classList.contains('hidden'),false);
 p.client.render();
 assert.equal(p.w.document.activeElement,toggle());
 assert.equal(toggle().getAttribute('aria-expanded'),'false');
 assert.equal(p.$('areaFilterGroup').classList.contains('hidden'),false);
 p.$('areaFilter').value='other';p.$('areaFilter').dispatchEvent(new p.w.Event('change'));
 assert.deepEqual([...p.$('leaders').querySelectorAll('section.person h2')].map(x=>x.textContent.trim()),['A Member','A Volunteer']);
 assert.ok(p.$('leaders').textContent.includes('Volunteer'));assert.ok(p.$('leaders').textContent.includes('Member'));
 assert.equal(p.$('person-assignments-2').classList.contains('hidden'),true);
 p.w.document.querySelector('[data-view="future"]').click();
 assert.equal(toggle(),null);
 assert.equal(p.$('leaders').querySelector('[data-person-id="2"] .empty').textContent,'No future assignments');
 p.w.document.querySelector('[data-view="current"]').click();
 assert.equal(toggle().getAttribute('aria-expanded'),'false');
 toggle().click();assert.equal(p.$('person-assignments-2').classList.contains('hidden'),false);toggle().click();
 p.$('areaFilter').value='leadership';p.$('areaFilter').dispatchEvent(new p.w.Event('change'));
 assert.deepEqual([...p.$('leaders').querySelectorAll('section.person h2')].map(x=>x.textContent.trim()),['A Leader You']);
 await p.client.lockPortal();assert.equal(admin.peopleFilter,'all');
 p.activate();admin.tasks=[{id:'102',person_id:'2',title:'Member task',status:'current'}];p.client.render();
 assert.equal(toggle().getAttribute('aria-expanded'),'true');
 p.client.screen('member');assert.equal(p.$('areaFilterGroup').classList.contains('hidden'),true);
});

test('switching a person to Other and back does not silently erase selected leadership roles',async t=>{
 const p=await portal(t);p.activate();
 p.client.openPerson();
 const president=p.$('personRoles').querySelector('input[value="President"]');
 assert.ok(president);president.checked=true;
 p.$('personPortalType').value='other';p.$('personPortalType').dispatchEvent(new p.w.Event('change'));
 assert.equal(p.$('leadershipRoleFields').classList.contains('hidden'),true);
 p.$('personPortalType').value='leadership';p.$('personPortalType').dispatchEvent(new p.w.Event('change'));
 assert.equal(p.$('leadershipRoleFields').classList.contains('hidden'),false);
 assert.equal(president.checked,true);
});

test('changed role ranks update directory and assignment ordering',async t=>{
 const p=await portal(t);p.activate();
 const state=p.client.state;
 state.people=[
  {id:'1',name:'Alpha',portal_type:'leadership',roles:['President']},
  {id:'2',name:'Beta',portal_type:'leadership',roles:['Secretary']}
 ];
 state.tasks=[];
 state.ranks=['President','Secretary'];
 p.client.render();
 assert.deepEqual([...p.$('leaders').querySelectorAll('section.person h2')].map(x=>x.textContent.trim()),['Alpha You','Beta']);
 state.ranks=['Secretary','President'];
 p.client.render();
 assert.deepEqual([...p.$('leaders').querySelectorAll('section.person h2')].map(x=>x.textContent.trim()),['Beta','Alpha You']);
 p.client.openTask();
 assert.deepEqual([...p.$('taskPerson').options].map(option=>option.textContent),['Beta','Alpha']);
 assert.equal(p.$('taskPerson').value,'1');
 p.$('taskDialog').close();
 p.client.openTask(null,'2');
 assert.equal(p.$('taskPerson').value,'2');
 p.$('taskDialog').close();
 p.client.openTask({id:'101',person_id:'1',title:'Assignment',status:'current'});
 assert.equal(p.$('taskPerson').value,'1');
});

test('escaping special characters preserves exact text without creating HTML nodes',async t=>{
 const p=await portal(t);p.activate();
 const title=`Review <img src=x onerror=alert(1)> & "special" 'text'`;
 const notes=`A & B < C > D "quoted" 'single'`;
 const displayName=`A <b>Person</b> & "Co" 'Ops'`;
 p.client.state.people[0].name=displayName;
 Object.assign(p.client.state.tasks[0],{title,notes});
 p.client.render();
 const person=p.$('leaders').querySelector('section.person');
 assert.equal(person.querySelector('h2').textContent.trim(),displayName+' You');
 assert.equal(person.querySelector('li.task strong').textContent,title);
 assert.equal(person.querySelector('li.task p').textContent,notes);
 assert.equal(person.querySelector('img,b,script'),null);
});

test('Other account labels appear only in Other edit form and survive saving',async t=>{
 const requests=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/people'||url==='/api/people/2'){requests.push({url,body:JSON.parse(options.body)});return json({ok:true});}
  if(url==='/api/session')return json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin',gateType:'leadership'});
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',portal_type:'leadership',roles:['President']},{id:'2',name:'Helper',portal_type:'other',other_label:'volunteer',roles:[]}],tasks:[],ranks:['President']});
 });
 p.activate();p.client.openPerson();
 assert.equal(p.$('otherLabelFields').classList.contains('hidden'),true);
 p.$('personPortalType').value='other';p.$('personPortalType').dispatchEvent(new p.w.Event('change'));
 assert.equal(p.$('otherLabelFields').classList.contains('hidden'),false);
 assert.equal(p.$('leadershipRoleFields').classList.contains('hidden'),true);
 p.$('personFirstName').value='New';p.$('personLastName').value='helper';p.$('personOtherLabel').value='volunteer';
 p.$('personForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();
 assert.equal(requests[0].body.portal_type,'other');assert.equal(requests[0].body.other_label,'volunteer');assert.deepEqual(requests[0].body.roles,[]);
 p.client.openPerson();p.$('personPortalType').value='leadership';p.$('personPortalType').dispatchEvent(new p.w.Event('change'));
 p.$('personFirstName').value='New';p.$('personLastName').value='leader';
 p.$('personForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();
 assert.equal(requests[1].body.other_label,null);
});

test('person editor keeps common fields visible and groups optional account controls',async t=>{
 const p=await portal(t);p.activate();
 Object.assign(p.client.state.people[1],{
  portal_type:'other',other_label:'volunteer',participation_mode:'remote',
  has_password:true,is_active:true,roles:[]
 });
 p.client.render();
 let volunteer=p.$('leaders').querySelector('section[data-person-id="2"]');
 assert.match(volunteer.textContent,/Remote/);
 assert.match(volunteer.querySelector('.rank').textContent,/Volunteer/);
 p.client.openPerson(p.client.state.people[1]);
 assert.equal(p.$('personParticipationMode').value,'remote');
 assert.equal(p.$('personAdvanced').open,false);
 assert.equal(p.$('leadershipRoleFields').classList.contains('hidden'),true);
 assert.equal(p.$('otherLabelFields').classList.contains('hidden'),false);
 assert.equal(p.$('personAdmin').checked,false);
 p.$('personDialog').close();
 p.client.openPerson();
 assert.equal(p.$('personParticipationMode').value,'','new people must not be guessed to be remote or in-person');
 assert.equal(p.$('personAdvanced').open,false);
 assert.equal(p.$('leadershipRoleFields').open,false);
 p.$('personPortalType').value='leadership';p.$('personPortalType').dispatchEvent(new p.w.Event('change'));
 assert.equal(p.$('leadershipRoleFields').classList.contains('hidden'),false);
 const role=p.$('personRoles').querySelector('input[value="Secretary"]');
 assert.ok(role);role.checked=true;role.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(p.$('personRolesSummary').textContent,'1 selected');
 p.$('personDialog').close();
 p.client.state.people[1].has_password=false;
 p.client.render();
 p.client.openPerson(p.client.state.people[1]);
 assert.equal(p.$('personAdvanced').open,true,'unactivated accounts should expose activation controls');
 assert.equal(p.$('issueActivation').classList.contains('hidden'),false);
 assert.match(p.$('personStatus').textContent,/Awaiting activation/);
 assert.match(p.$('personStatus').textContent,/replaces any previous code/);
});

test('person label saves with account type and displays consistently after refresh',async t=>{
 const requests=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/people'||url==='/api/people/2'){
   requests.push({url,body:JSON.parse(options.body)});
   return json({ok:true});
  }
  if(url==='/api/session')return json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin',gateType:'leadership'});
  if(url==='/api/overview?active=1')return json({
   people:[{id:'1',name:'Synthetic Admin',portal_type:'leadership',roles:['President']},
    {id:'2',name:'Helper',portal_type:'other',other_label:'member',roles:[],participation_mode:'in_person'}],
   tasks:[],ranks:['President','Secretary']
  });
 });
 p.activate();p.client.openPerson();
 p.$('personFirstName').value='New';p.$('personLastName').value='remote member';
 p.$('personPortalType').value='other';
 p.$('personPortalType').dispatchEvent(new p.w.Event('change'));
 p.$('personParticipationMode').value='remote';
 p.$('personForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.equal(requests[0].body.portal_type,'other');
 assert.equal(requests[0].body.participation_mode,'remote');
 assert.deepEqual(requests[0].body.roles,[]);
 assert.equal(requests[0].body.other_label,'member');
 p.client.render();
 p.client.openPerson(p.client.state.people[1]);
 assert.equal(p.$('personParticipationMode').value,'in_person');
 assert.equal(p.$('personFirstName').value,'Helper');
 assert.equal(p.$('personLastName').required,false,'Legacy single-word names stay editable');
 p.$('personParticipationMode').value='';
 p.$('personForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.equal(requests[1].body.participation_mode,null,'Not specified clears an existing label');
 assert.equal(requests[1].body.other_label,'member');
 assert.match(p.$('leaders').textContent,/In-person/,'the refreshed server profile is rendered');
});

test('every signed-in user can open and save the private sheet without exposing its values after Lock',async t=>{
 const page={title:'Donator List Log',sheets:[{id:0,title:'Sheet1'}],sheetId:0,start:1,end:1,totalRows:1,columns:['A'],rows:[{number:1,cells:[{address:'A1',value:'Private donor',display:'<img src=x onerror=bad()>',revision:'a'.repeat(64)}]}]};
 let finish;
 const p=await portal(t,url=>url.startsWith('/api/donation-sheet?')?json(page):url==='/api/donation-sheet'?new Promise(resolve=>{finish=resolve;}):undefined);
 p.activate();p.client.screen('member');assert.equal(p.$('donationLog').hidden,false);assert.equal(p.$('donationOriginal').classList.contains('hidden'),true);
 p.$('donationLog').click();await turn();await turn();assert.equal(p.$('donationDialog').open,true);assert.equal(p.$('donationGrid').querySelector('img'),null);
 p.$('donationGrid').querySelector('[data-cell]').click();p.$('donationValue').value='Edited donor';
 p.$('donationEdit').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();
 const write=p.requests.find(r=>r.url==='/api/donation-sheet');assert.equal(write.options.method,'PATCH');assert.deepEqual(JSON.parse(write.options.body),{sheetId:0,address:'A1',value:'Edited donor',revision:'a'.repeat(64)});
 p.$('donationEdit').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));assert.equal(p.requests.filter(r=>r.url==='/api/donation-sheet').length,1);
 await p.client.lockPortal();finish(json({ok:true}));await turn();await turn();assert.equal(p.$('donationGrid').textContent,'');assert.equal(p.$('donationValue').value,'');assert.equal(p.$('donationDialog').open,false);assert.equal(p.$('donationSave').disabled,false);
});

test('donation cell editor selects cells past column Z',async t=>{
 const cells=Array.from({length:28},(_,i)=>{
  const column=i<26?String.fromCharCode(65+i):'A'+String.fromCharCode(65+i-26);
  return {address:column+'2',value:column+' donor',display:column+' donor',revision:'b'.repeat(64)};
 });
 const page={title:'Wide log',sheets:[{id:7,title:'Wide'}],sheetId:7,start:2,end:2,totalRows:2,
  columns:cells.map(c=>c.address.slice(0,-1)),rows:[{number:2,cells}]};
 const p=await portal(t,url=>url.startsWith('/api/donation-sheet?')?json(page):undefined);
 p.activate();p.$('donationLog').click();await turn();await turn();
 p.$('donationGrid').querySelector('th').click();
 assert.equal(p.$('donationEdit').classList.contains('hidden'),true);
 p.$('donationGrid').querySelector('[data-cell="AB2"]').click();
 assert.equal(p.$('donationCellLabel').textContent,'Cell AB2');
 assert.equal(p.$('donationValue').value,'AB donor');
 assert.equal(p.$('donationEdit').classList.contains('hidden'),false);
});

test('donation navigation keeps its tab during a save and retries the requested page',async t=>{
 const sheets=[{id:0,title:'Main'},{id:7,title:'Other'}];
 const page=(sheetId,start)=>({sheetId,sheets,start,end:start+24,totalRows:75,columns:['A'],rows:[
  {number:start,cells:[{address:'A'+start,value:'Tab '+sheetId,display:'Tab '+sheetId,revision:'a'.repeat(64)}]}
 ]});
 let finishSave,failed=false;
 const p=await portal(t,url=>{
  if(url==='/api/donation-sheet')return new Promise(resolve=>{finishSave=resolve;});
  if(!url.startsWith('/api/donation-sheet?'))return;
  const params=new URL(url,'https://portal.example').searchParams;
  const sheetId=Number(params.get('sheetId')),start=Number(params.get('start'));
  if(sheetId===7&&start===26&&!failed){failed=true;return json({error:'Sheet unavailable.'},503);}
  return json(page(sheetId,start));
 });
 p.activate();p.$('donationLog').click();await turn();await turn();
 p.$('donationGrid').querySelector('[data-cell]').click();
 p.$('donationValue').value='Test edit';
 p.$('donationEdit').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 for(const id of ['donationTab','donationRefresh','donationPrevious','donationNext','donationValue'])assert.equal(p.$(id).disabled,true,id);
 finishSave(json({error:'Try again.'},503));await turn();await turn();
 assert.equal(p.$('donationValue').value,'Test edit');
 assert.equal(p.$('donationValue').disabled,false);
 assert.equal(p.$('donationTab').disabled,false);
 assert.equal(p.$('donationTab').value,'0');
 assert.match(p.$('donationGrid').textContent,/Tab 0/);
 p.$('donationTab').value='7';p.$('donationTab').dispatchEvent(new p.w.Event('change'));
 await turn();await turn();
 p.$('donationNext').click();await turn();await turn();
 assert.match(p.$('donationMessage').textContent,/Sheet unavailable/);
 assert.equal(p.$('donationNext').disabled,true);
 p.$('donationRefresh').click();await turn();await turn();
 assert.equal(p.requests.filter(request=>request.url==='/api/donation-sheet?start=26&sheetId=7').length,2);
 assert.match(p.$('donationMessage').textContent,/Rows 26–50/);
 assert.equal(p.$('donationTab').value,'7');
 assert.match(p.$('donationGrid').textContent,/Tab 7/);
});

test('an older donation refresh cannot unlock a newer save',async t=>{
 const sheets=[{id:0,title:'Main'},{id:7,title:'Other'}],saves=[];
 const page=sheetId=>({sheetId,sheets,start:1,end:1,totalRows:1,columns:['A'],rows:[
  {number:1,cells:[{address:'A1',value:'Tab '+sheetId,display:'Tab '+sheetId,revision:'a'.repeat(64)}]}
 ]});
 let finishRefresh;
 const p=await portal(t,url=>{
  if(url==='/api/donation-sheet?start=1')return json(page(0));
  if(url==='/api/donation-sheet?start=1&sheetId=0')return new Promise(resolve=>{finishRefresh=resolve;});
  if(url==='/api/donation-sheet?start=1&sheetId=7')return json(page(7));
  if(url==='/api/donation-sheet')return new Promise(resolve=>saves.push(resolve));
 });
 p.activate();p.$('donationLog').click();await turn();await turn();
 const save=()=>{
  p.$('donationGrid').querySelector('[data-cell]').click();
  p.$('donationEdit').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 };
 save();saves[0](json({ok:true}));await turn();await turn();
 p.$('donationTab').value='7';p.$('donationTab').dispatchEvent(new p.w.Event('change'));
 await turn();await turn();
 save();
 assert.equal(saves.length,2);
 finishRefresh(json(page(0)));await turn();await turn();
 assert.equal(p.$('donationTab').value,'7');
 assert.equal(p.$('donationSave').disabled,true);
 p.$('donationEdit').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 assert.equal(saves.length,2);
 saves[1](json({error:'Try again.'},503));await turn();await turn();
 assert.equal(p.$('donationSave').disabled,false);
});

test('a late sheet read cannot repopulate locked content',async t=>{
 let finish;const p=await portal(t,url=>url.startsWith('/api/donation-sheet?')?new Promise(resolve=>{finish=resolve;}):undefined);
 p.activate();p.$('donationLog').click();await turn();await p.client.lockPortal();finish(json({rows:[{number:1,cells:[{display:'Private'}]}],columns:['A'],sheets:[]}));await turn();await turn();
 assert.equal(p.$('donationGrid').textContent,'');assert.equal(p.$('donationMessage').textContent,'');
});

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
 assert.equal(p.$('personDialog').open,false);
 assert.ok([...p.$('login').querySelectorAll('[data-entry-type]')].every(button=>button.disabled));
 assert.equal(p.$('retryLock').classList.contains('hidden'),false);
 assert.match(p.$('loginError').textContent,/Couldn’t finish signing out/);
 await assert.rejects(p.client.api('/api/member',{method:'POST',body:'{}'}),/retry sign out/);
 offline=false;await p.client.lockPortal();
 assert.equal(p.client.getLockPending(),false);
 assert.ok([...p.$('login').querySelectorAll('[data-entry-type]')].every(button=>!button.disabled));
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
 assert.equal(second.$('leaders').innerHTML,'');
 assert.ok([...second.$('login').querySelectorAll('[data-entry-type]')].every(button=>!button.disabled));
});

test('session expiry closes private dialogs and clears sensitive input',async t=>{
 const p=await portal(t);p.activate();p.$('personDialog').showModal();p.$('personPassword').value='synthetic-password';
 await p.client.checkVisibleSession();
 assert.equal(p.client.state.stage,'locked');assert.equal(p.$('personDialog').open,false);assert.equal(p.$('personPassword').value,'');
});

test('a failed background session check retries while confirmed unauthorized access locks',async t=>{
 let sessionFailure;
 const p=await portal(t,(url,options,w)=>{
  if(url!=='/api/session')return;
  if(sessionFailure==='network')throw new w.TypeError('Network unavailable');
  if(sessionFailure===503)return new Response('<html>Service unavailable</html>',{status:503,headers:{'Content-Type':'text/html'}});
  if(sessionFailure===401)return json({error:'Expired'},401);
 });
 p.activate();
 for(const failure of ['network',503]){
  sessionFailure=failure;
  await p.client.checkVisibleSession();
  assert.equal(p.client.state.stage,'admin');
  assert.match(p.$('leaders').textContent,/Private task/);
  assert.match(p.$('notice').textContent,/Retrying automatically/);
 }
 sessionFailure=401;
 await p.client.checkVisibleSession();
 assert.equal(p.client.state.stage,'locked');
 assert.equal(p.$('leaders').textContent,'');
});

test('a temporary overview failure preserves an authenticated session and retries the data',async t=>{
 let active=false,overviewAvailable=false;
 const p=await portal(t,url=>{
  if(url==='/api/session'&&active)return json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin'});
  if(url==='/api/overview?active=1')return overviewAvailable?
   json({people:[],tasks:[],ranks:[]}):json({error:'Database temporarily unavailable.'},503);
 });
 p.activate();active=true;
 await p.client.checkVisibleSession();
 assert.equal(p.client.state.stage,'admin');
 assert.match(p.$('leaders').textContent,/Private task/);
 overviewAvailable=true;
 await p.client.checkVisibleSession();
 assert.equal(p.client.state.stage,'admin');
 assert.equal(p.client.state.tasks.length,0);
});

test('dashboard shows loading rather than an empty people list before its first response',async t=>{
 let finish;
 const pending=new Promise(resolve=>{finish=resolve;});
 const p=await portal(t,url=>{
  if(url==='/api/session')return json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin'});
  if(url==='/api/overview?active=1')return pending;
 });
 assert.equal(p.client.state.stage,'admin');
 assert.match(p.$('leaders').textContent,/Loading tasks/);
 assert.doesNotMatch(p.$('leaders').textContent,/No people added yet/);
 finish(json({people:[],tasks:[],ranks:[]}));
 await turn();await turn();
 assert.match(p.$('leaders').textContent,/No people added yet/);
 assert.doesNotMatch(p.$('leaders').textContent,/Loading tasks/);
});

test('initial dashboard data failure shows an in-page retry without requiring another sign-in',async t=>{
 let available=false;
 const p=await portal(t,url=>{
  if(url==='/api/session')return json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin'});
  if(url==='/api/overview?active=1')return available?
   json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],
    tasks:[{id:'113',person_id:'1',title:'Recovered task',status:'current'}],ranks:['President']}):
   json({error:'Temporary outage'},503);
 });
 assert.equal(p.client.state.stage,'admin');
 assert.equal(p.$('overviewError').classList.contains('hidden'),false);
 assert.match(p.$('overviewError').textContent,/Couldn’t load tasks/);
 available=true;
 p.$('retryOverview').click();
 await turn();await turn();
 assert.equal(p.$('overviewError').classList.contains('hidden'),true);
 assert.match(p.$('leaders').textContent,/Recovered task/);
 assert.equal(p.requests.some(r=>r.url==='/api/member'),false);
});

test('name search with overdue filter distinguishes no tasks from no matching people',async t=>{
 const p=await portal(t);p.activate();
 const search=p.$('peopleSearch');
 search.value='Synthetic';search.dispatchEvent(new p.w.Event('input'));
 p.$('overdueFilter').click();
 assert.match(p.$('leaders').textContent,/No overdue tasks for matching people/);
 assert.doesNotMatch(p.$('leaders').textContent,/No people match/);
 search.value='Nobody';search.dispatchEvent(new p.w.Event('input'));
 assert.match(p.$('leaders').textContent,/No people match your search/);
 p.$('overdueFilter').click();
 search.value='Synthetic Member';search.dispatchEvent(new p.w.Event('input'));
 assert.match(p.$('leaders').textContent,/Synthetic Member/);
 p.client.state.people[1].name='Renamed Member';
 p.client.render();
 assert.match(p.$('leaders').textContent,/No people match your search/);
 search.value='Renamed Member';search.dispatchEvent(new p.w.Event('input'));
 assert.match(p.$('leaders').textContent,/Renamed Member/);
});

test('a temporary startup failure offers a retry without asking for credentials',async t=>{
 let sessionAvailable=false;
 const p=await portal(t,url=>{
  if(url==='/api/session')return sessionAvailable?
   json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin'}):json({error:'Try again.'},503);
  if(url==='/api/overview?active=1')return json({people:[],tasks:[],ranks:[]});
 });
 assert.equal(p.$('login').classList.contains('hidden'),true);
 assert.equal(p.$('retryPortal').classList.contains('hidden'),false);
 sessionAvailable=true;
 p.$('retryPortal').click();
 await turn();await turn();
 assert.equal(p.client.state.stage,'admin');
 assert.equal(p.$('app').classList.contains('hidden'),false);
 assert.equal(p.requests.some(r=>r.url==='/api/member'),false);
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
 p.client.state.view='future';p.client.render();
 assert.match(p.$('leaders').querySelector('[data-person-id="1"]').textContent,/Future task/);
 assert.doesNotMatch(p.$('leaders').querySelector('[data-person-id="2"]').textContent,/<img src=x/);
});

test('completed tasks load only on demand and append a second page',async t=>{
 const p=await portal(t,url=>url==='/api/archive'?json({tasks:[{id:'201',person_id:'1',title:'First archived task',status:'completed'}],nextCursor:'next-page'}):url==='/api/archive?before=next-page'?json({tasks:[{id:'202',person_id:'2',title:'Second archived task',status:'completed'}],nextCursor:null}):undefined);
 p.activate();assert.equal(p.requests.some(r=>r.url.startsWith('/api/archive')),false);
 p.$('archiveToggle').open=true;await p.client.loadArchive();
 assert.match(p.$('archivedTasks').textContent,/First archived task/);assert.match(p.$('archivedTasks').textContent,/Synthetic Admin/,'archive displays the completed task owner');assert.equal(p.$('loadArchiveMore').classList.contains('hidden'),false);
 await p.client.loadArchive();
 assert.match(p.$('archivedTasks').textContent,/Second archived task/);assert.match(p.$('archivedTasks').textContent,/Synthetic Member/,'archive displays the second task owner');assert.equal(p.$('loadArchiveMore').classList.contains('hidden'),true);
});

test('completed-task Undo automatically expires in an open cached archive',async t=>{
 const now=Date.now(),finished=new Date(now-2*60_000).toISOString();
 const p=await portal(t,url=>url==='/api/archive'?json({tasks:[
  {id:'201',person_id:'1',title:'Recently completed',status:'completed',completed_at:finished},
  {id:'202',person_id:'2',title:'Other person completed',status:'completed',completed_at:finished}
 ],nextCursor:null}):undefined);
 p.activate();p.$('archiveToggle').open=true;
 const originalNow=p.w.Date.now,originalTimer=p.w.setTimeout;
 let expireCallback=null,delay=null;
 p.w.Date.now=()=>now;
 p.w.setTimeout=(callback,ms,...args)=>{
  if(ms>100_000&&ms<300_001){expireCallback=callback;delay=ms;return 100001;}
  return originalTimer(callback,ms,...args);
 };
 try{
  await p.client.loadArchive();
  const first=p.$('archivedTasks');
  assert.equal(first.querySelectorAll('button[data-action="undo"]').length,1);
  assert.ok(delay>170_000&&delay<=180_002,'expiry should use the completion timestamp');
  assert.equal(typeof expireCallback,'function','schedule automatic Undo expiration');
  p.w.Date.now=()=>now+3*60_000+1;
  expireCallback();
  assert.equal(first.querySelectorAll('button[data-action="undo"]').length,0,'expired Undo is removed without user interaction');
  assert.match(first.textContent,/Recently completed/);
 }finally{p.w.Date.now=originalNow;p.w.setTimeout=originalTimer;}
});

test('a stale archive response is discarded after task data is refreshed',async t=>{
 let resolveArchive;
 const p=await portal(t,url=>url==='/api/archive'?new Promise(resolve=>{resolveArchive=resolve;}):url==='/api/overview?active=1'?json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],tasks:[],ranks:['President']}):undefined);
 p.activate();const oldPage=p.client.loadArchive();await turn();
 await p.client.reload();
 resolveArchive(json({tasks:[{id:'999',person_id:'1',title:'Old archived task'}],nextCursor:null}));await oldPage;
 assert.equal(p.client.archive.tasks.length,0);assert.doesNotMatch(p.$('archivedTasks').textContent,/Old archived task/);
});

test('numeric progress uses a native bar and only the assignee gets an update button',async t=>{
 const p=await portal(t);p.activate();
 Object.assign(p.client.state.tasks[0],{goal_count:35,progress_count:18,repeat_days:7,repeat_at:'2026-12-01T12:00:00Z',progress_version:2});
 p.client.state.tasks.push({id:'102',person_id:'2',title:'Other person’s goal',status:'current',goal_count:10,progress_count:3,progress_version:1});p.client.render();
 const own=p.$('leaders').querySelector('[data-person-id="1"]'),other=p.$('leaders').querySelector('[data-person-id="2"]');
 assert.equal(own.querySelector('progress').value,18);assert.equal(own.querySelector('progress').max,35);assert.match(own.textContent,/18 of 35/);assert.match(own.textContent,/51%/);
 assert.ok(own.querySelector('[data-action="progress"]'));assert.equal(other.querySelector('[data-action="progress"]'),null);
 assert.equal(own.querySelector('[data-action="complete"]'),null);
});

test('task settings fill the goal and interval and keep date controls out of repeating tasks',async t=>{
 const p=await portal(t);p.activate();p.client.openTask();assert.equal(p.$('taskExtras').open,false);assert.ok(p.$('taskExtras').contains(p.$('taskGoal')));assert.ok(p.$('taskExtras').contains(p.$('taskRepeat')));p.$('taskGoal').dispatchEvent(new p.w.Event('invalid'));assert.equal(p.$('taskExtras').open,true);p.client.openTask({id:'101',person_id:'1',title:'Post comments',status:'current',goal_count:35,repeat_days:7});assert.equal(p.$('taskExtras').open,true);
 assert.equal(p.$('taskGoal').value,'35');assert.equal(p.$('taskRepeat').value,'7');assert.equal(p.$('taskDate').disabled,true);
 p.$('taskRepeat').value='';p.$('taskRepeat').dispatchEvent(new p.w.Event('input'));assert.equal(p.$('taskDate').disabled,false);
});

test('saving progress sends only the count and revision and updates the visible bar',async t=>{
 const task={id:'101',person_id:'1',title:'Post comments',status:'current',goal_count:35,progress_count:4,repeat_days:7,repeat_at:'2026-12-01T12:00:00Z',progress_version:2};
 const p=await portal(t,url=>url==='/api/tasks/101/progress'?json({ok:true,status:'current',progress_count:18,goal_count:35,progress_version:3}):url==='/api/overview?active=1'?json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[{...task,progress_count:18,progress_version:3}]}):undefined);
 p.activate();p.client.state.tasks=[task];p.client.render();p.client.openProgress(task);p.$('progressCount').value='18';
 const button=p.$('progressForm').querySelector('button[type="submit"]');p.$('progressForm').dispatchEvent(new p.w.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:button}));await turn();await turn();
 const sent=p.requests.find(r=>r.url==='/api/tasks/101/progress');assert.ok(sent);assert.deepEqual(JSON.parse(sent.options.body),{progress_count:18,progress_version:2});assert.equal(p.$('leaders').querySelector('progress').value,18);assert.equal(p.$('progressDialog').open,false);
});

test('stale cycle submissions reopen the dialog with the current count and revision',async t=>{
 const task={id:'101',person_id:'1',title:'Post comments',status:'current',goal_count:35,progress_count:18,repeat_days:7,progress_version:2};
 const p=await portal(t,url=>url==='/api/tasks/101/progress'?json({error:'This task has changed. Check its current progress and try again.'},409):url==='/api/overview?active=1'?json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[{...task,progress_count:0,progress_version:3}]}):undefined);
 p.activate();p.client.state.tasks=[task];p.client.openProgress(task);
 const button=p.$('progressForm').querySelector('button[type="submit"]');p.$('progressForm').dispatchEvent(new p.w.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:button}));await turn();await turn();await turn();
 assert.equal(p.$('progressCount').value,'0');assert.equal(p.$('progressVersion').value,'3');assert.match(p.$('progressError').textContent,/task has changed/);
});

test('late progress responses do not close or replace another open progress editor',async t=>{
 const first={id:'101',person_id:'1',title:'First goal',status:'current',goal_count:35,progress_count:4,progress_version:2},
  second={id:'102',person_id:'1',title:'Second goal',status:'current',goal_count:20,progress_count:3,progress_version:1};
 let finish;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/tasks/101/progress'||url==='/api/tasks/102/progress')return new Promise(resolve=>{finish=resolve;});
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[first,second]});
 });
 p.activate();const dialog=p.$('progressDialog'),button=p.$('progressForm').querySelector('button[type="submit"]');
 const save=()=>p.$('progressForm').dispatchEvent(new p.w.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:button}));
 p.client.openProgress(first);save();await turn();assert.equal(button.disabled,true);
 const finishFirst=finish;dialog.close();p.client.openProgress(second);p.$('progressCount').value='8';
 finishFirst(json({ok:true,status:'current'}));await turn();await turn();
 assert.equal(dialog.open,true);assert.equal(p.$('progressTaskId').value,second.id);assert.equal(p.$('progressCount').value,'8');assert.equal(button.disabled,false);
 save();await turn();const finishSecond=finish;dialog.close();p.client.openProgress(first);p.$('progressCount').value='10';
 finishSecond(json({error:'Old cycle changed.'},409));await turn();await turn();
 assert.equal(dialog.open,true);assert.equal(p.$('progressTaskId').value,first.id);assert.equal(p.$('progressCount').value,'10');
 assert.equal(p.$('progressError').textContent,'');assert.equal(button.disabled,false);
});

test('locking clears the progress dialog and its values',async t=>{
 const p=await portal(t);p.activate();p.client.openProgress({id:'101',person_id:'1',title:'Private progress title',goal_count:35,progress_count:18,progress_version:2});await p.client.lockPortal();
 assert.equal(p.$('progressDialog').open,false);assert.equal(p.$('progressCount').value,'');assert.equal(p.$('progressTaskTitle').textContent,'');assert.equal(p.$('progressTaskId').value,'');
});

test('one-time task date and time round-trip through local controls to an absolute deadline',async t=>{
 const instant='2026-12-04T22:30:00.000Z',local=new Date(instant),pad=n=>String(n).padStart(2,'0');
 const task={id:'101',person_id:'1',title:'Send notes',status:'current',due_at:instant};
 const p=await portal(t,url=>url==='/api/tasks/101'?json({ok:true}):url==='/api/overview?active=1'?json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[task]}):undefined);
 p.activate();p.client.state.tasks=[task];p.client.render();p.client.openTask(task);
 assert.equal(p.$('taskDate').value,`${local.getFullYear()}-${pad(local.getMonth()+1)}-${pad(local.getDate())}`);assert.equal(p.$('taskTime').value,`${pad(local.getHours())}:${pad(local.getMinutes())}`);assert.equal(p.$('taskExtras').open,true);
 assert.equal(p.$('leaders').querySelector('time.due').dateTime,instant);
 const button=p.$('taskForm').querySelector('button[type="submit"]');p.$('taskForm').dispatchEvent(new p.w.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:button}));await turn();await turn();
 const saved=JSON.parse(p.requests.find(r=>r.url==='/api/tasks/101').options.body);assert.equal(saved.due_at,instant);assert.equal(saved.due_date,null);assert.equal(saved.repeat_days,null);
});

test('a time without a date is rejected before sending a task',async t=>{
 const p=await portal(t);p.activate();p.client.openTask();p.$('taskTitle').value='Meeting';p.$('taskTime').value='17:30';
 const button=p.$('taskForm').querySelector('button[type="submit"]');p.$('taskForm').dispatchEvent(new p.w.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:button}));await turn();
 assert.match(p.$('taskError').textContent,/Choose a date/);assert.equal(p.$('taskExtras').open,true);assert.equal(p.w.document.activeElement,p.$('taskDate'));assert.equal(p.requests.filter(r=>r.url==='/api/tasks').length,0);
});

test('notification text is escaped, new completions are announced, and read status is refreshed',async t=>{
 let items=[],unread=0;
 const p=await portal(t,url=>url==='/api/notifications'?json({notifications:items,unread_count:unread}):url==='/api/notifications/read'?(unread=0,items=items.map(item=>({...item,read_at:'2026-11-14T18:00:00Z'})),json({ok:true})):undefined);
 p.activate();await p.client.refreshNotifications();assert.match(p.$('notificationsList').textContent,/No notifications/);
 items=[{id:'1',actor_id:'2',actor_name:'<img src=x>',task_title:'<script>bad</script>',created_at:'2026-11-14T17:00:00Z',read_at:null}];unread=1;await p.client.refreshNotifications();
 assert.equal(p.$('notificationBadge').textContent,'1');assert.equal(p.$('notificationBadge').classList.contains('hidden'),false);assert.equal(p.$('notificationsList').querySelector('img,script'),null);assert.match(p.$('notificationsList').textContent,/<img src=x> completed/);assert.match(p.$('notice').textContent,/<script>bad/);
 p.client.toggleNotifications(true);p.$('markNotificationsRead').click();await turn();await turn();assert.equal(p.$('notificationBadge').classList.contains('hidden'),true);assert.equal(p.$('notificationsList').querySelector('.unread'),null);
 await p.client.lockPortal();assert.equal(p.$('notificationsList').textContent,'');assert.equal(p.$('notificationsPanel').classList.contains('hidden'),true);assert.equal(p.$('notificationsButton').getAttribute('aria-label'),'Notifications');
});

test('a notification response arriving after Lock cannot restore private text',async t=>{
 let finish;
 const p=await portal(t,url=>url==='/api/notifications'?new Promise(resolve=>{finish=resolve;}):undefined);p.activate();
 const pending=p.client.refreshNotifications();await turn();await p.client.lockPortal();finish(json({notifications:[{id:'1',actor_id:'2',actor_name:'Private member',task_title:'Private task',created_at:'2026-11-14T17:00:00Z'}],unread_count:1}));await pending;
 assert.equal(p.$('notificationsList').textContent,'');assert.equal(p.$('notificationBadge').textContent,'');
});

test('browser navigation clears private content before caching and Back restores fresh data',async t=>{
 let active=false;const fresh={id:'102',person_id:'1',title:'Fresh assignment',status:'current'};
 const p=await portal(t,url=>url==='/api/session'&&active?json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin'}):url==='/api/overview?active=1'?json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[fresh]}):undefined);
 p.activate();p.client.openProgress({id:'101',person_id:'1',title:'Private progress',goal_count:35,progress_count:18,progress_version:2});active=true;
 p.w.dispatchEvent(new p.w.PageTransitionEvent('pagehide',{persisted:true}));assert.equal(p.$('leaders').textContent,'');assert.equal(p.client.state.tasks.length,0);assert.equal(p.$('progressDialog').open,false);assert.equal(p.$('app').classList.contains('hidden'),true);
 p.w.dispatchEvent(new p.w.PageTransitionEvent('pageshow',{persisted:true}));await turn();await turn();assert.equal(p.client.state.stage,'admin');assert.match(p.$('leaders').textContent,/Fresh assignment/);assert.doesNotMatch(p.$('leaders').textContent,/Private task/);
});

test('returning to an open portal refreshes assignments while unchanged reads preserve expanded history',async t=>{
 let data;const p=await portal(t,url=>url==='/api/session'&&data?json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin'}):url==='/api/overview?active=1'?json(data):url==='/api/tasks/101/history'?json({cycles:[]}):undefined);
 p.activate();p.client.state.tasks[0].has_history=true;p.client.render();data=JSON.parse(JSON.stringify({people:p.client.state.people,tasks:p.client.state.tasks,ranks:p.client.state.ranks}));
 const details=p.$('leaders').querySelector('.cycle-history');details.dataset.loaded='true';details.open=true;await p.client.checkVisibleSession();assert.equal(p.$('leaders').querySelector('.cycle-history'),details);assert.equal(details.open,true);
 p.client.openPerson(p.client.state.people[0]);
 p.$('personFirstName').value='Unsaved edit';
 Object.assign(data.people[0],{portal_visit_count:3,portal_activity_at:'2026-11-27T16:00:00Z'});
 await p.client.checkVisibleSession();
 assert.equal(p.$('leaders').querySelector('.cycle-history'),details);
 assert.match(p.$('personVisitStats').textContent,/Portal visits: 3/);
 assert.equal(p.$('personFirstName').value,'Unsaved edit');
 p.$('personDialog').close();
 data.tasks=[{id:'103',person_id:'1',title:'Newly assigned task',status:'current'}];await p.client.checkVisibleSession();assert.match(p.$('leaders').textContent,/Newly assigned task/);assert.doesNotMatch(p.$('leaders').textContent,/Private task/);
});

test('a slower overview response cannot overwrite a newer count',async t=>{
 const answers=[];const p=await portal(t,url=>url==='/api/overview?active=1'?new Promise(resolve=>answers.push(resolve)):undefined);p.activate();const first=p.client.reload({background:true}),second=p.client.reload({background:true});await turn();
 const data=count=>({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[{id:'101',person_id:'1',title:'Count',status:'current',goal_count:35,progress_count:count}]});
 answers[1](json(data(18)));await second;answers[0](json(data(4)));await first;assert.equal(p.$('leaders').querySelector('progress').value,18);
});

test('completion notices refresh the task list without another page load',async t=>{
 let items=[];const p=await portal(t,url=>url==='/api/notifications'?json({notifications:items,unread_count:items.length}):url==='/api/overview?active=1'?json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[]}):undefined);p.activate();await p.client.refreshNotifications();
 items=[{id:'1',actor_id:'2',actor_name:'Synthetic Member',task_title:'Finished assignment',created_at:'2026-11-14T17:00:00Z',read_at:null}];await p.client.refreshNotifications();await turn();await turn();assert.equal(p.client.state.tasks.length,0);assert.doesNotMatch(p.$('leaders').textContent,/Private task/);
});

test('marking notifications read wins over an older unread response',async t=>{
 let slow=false,finish,read=false;const item={id:'1',actor_id:'2',actor_name:'Member',task_title:'Task',created_at:'2026-11-14T17:00:00Z',read_at:null};
 const p=await portal(t,url=>{if(url==='/api/notifications/read'){read=true;slow=false;return json({ok:true});}if(url==='/api/notifications'){if(slow)return new Promise(resolve=>{finish=resolve;});return json({notifications:[{...item,read_at:read?'2026-11-14T18:00:00Z':null}],unread_count:read?0:1});}});p.activate();await p.client.refreshNotifications();slow=true;
 const stale=p.client.refreshNotifications();await turn();p.$('markNotificationsRead').click();await turn();await turn();assert.equal(p.$('notificationBadge').classList.contains('hidden'),true);
 finish(json({notifications:[item],unread_count:1}));await stale;assert.equal(p.$('notificationBadge').classList.contains('hidden'),true);assert.equal(p.$('notificationsList').querySelector('.unread'),null);
});

test('closing notifications returns keyboard focus to the bell',async t=>{
 const p=await portal(t);p.activate();p.client.toggleNotifications(true);p.$('closeNotifications').focus();p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));assert.equal(p.w.document.activeElement,p.$('notificationsButton'));assert.equal(p.$('notificationsButton').getAttribute('aria-expanded'),'false');
});

test('an overdue-only view updates when a hidden deadline passes',async t=>{
 let data;const p=await portal(t,url=>url==='/api/overview?active=1'?json(data):undefined);
 p.activate();
 const now=Date.now();
 p.client.state.tasks=[{id:'401',person_id:'1',title:'Soon overdue',status:'current',due_at:new Date(now+60_000).toISOString()}];
 p.client.render();p.$('overdueFilter').click();
 assert.match(p.$('leaders').textContent,/No overdue tasks/);
 data=JSON.parse(JSON.stringify({people:p.client.state.people,tasks:p.client.state.tasks,ranks:p.client.state.ranks}));
 const originalNow=p.w.Date.now;
 try{
  p.w.Date.now=()=>now+30_000;
  await p.client.reload({background:true});
  assert.match(p.$('leaders').textContent,/No overdue tasks/);
  p.w.Date.now=()=>now+120_000;
  await p.client.reload({background:true});
  assert.match(p.$('leaders').textContent,/Soon overdue/);
 }finally{p.w.Date.now=originalNow;}
});

test('overdue dates are highlighted and administrators can filter only their overdue assignments',async t=>{
 const p=await portal(t);p.activate();
 p.client.state.tasks=[
  {id:'201',person_id:'2',title:'Late date-only task',status:'current',due_date:'2000-01-01'},
  {id:'202',person_id:'2',title:'Late timed task',status:'current',due_at:'2000-01-01T11:00:00Z'},
  {id:'203',person_id:'1',title:'Future current task',status:'current',due_date:'2999-01-01'},
  {id:'204',person_id:'1',title:'Future tab item',status:'future',due_date:'2000-01-01'}
 ];
 p.client.render();
 assert.equal(p.$('leaders').querySelectorAll('.overdue-label').length,2);
 p.$('overdueFilter').click();
 assert.equal(p.$('overdueFilter').getAttribute('aria-pressed'),'true');
 assert.equal(p.$('leaders').querySelectorAll('.person').length,1);
 assert.equal(p.$('leaders').querySelectorAll('.task').length,2);
 assert.doesNotMatch(p.$('leaders').textContent,/Future current task|Future tab item/);
 p.w.document.querySelector('[data-view="future"]').click();
 assert.equal(p.$('overdueFilter').getAttribute('aria-pressed'),'false');
 assert.match(p.$('leaders').textContent,/Future tab item/);
 p.client.state.stage='member';p.client.render();
 assert.equal(p.$('overdueFilter').classList.contains('hidden'),true);
 assert.equal(p.$('activityToggle').classList.contains('hidden'),true);
});

test('failed older activity and trash pages retain rows and recover on retry',async t=>{
 let activityFail=true,trashFail=true;
 const event=(id,subject)=>({id,actor_name:'Test Admin',action:'task_edited',subject,detail:'',created_at:'2026-11-15T12:00:00Z'});
 const deletion=(id,title)=>({id,title,person_name:'Synthetic Member',deleted_at:'2026-11-15T12:00:00Z'});
 const p=await portal(t,url=>{
  if(url==='/api/activity')return json({items:[event('12','Newest activity')],nextCursor:'activity-older'});
  if(url==='/api/activity?before=activity-older')return activityFail?json({error:'History unavailable'},503):json({items:[event('11','Older activity')],nextCursor:'activity-oldest'});
  if(url==='/api/trash')return json({items:[deletion('22','Newest deletion')],nextCursor:'trash-older'});
  if(url==='/api/trash?before=trash-older')return trashFail?json({error:'Trash unavailable'},503):json({items:[deletion('21','Older deletion')],nextCursor:'trash-oldest'});
 });
 p.activate();
 for(const [panel,button] of [['activityToggle','loadActivityMore'],['trashToggle','loadTrashMore']]){
  p.$(panel).open=true;p.$(panel).dispatchEvent(new p.w.Event('toggle'));await turn();await turn();
  assert.equal(p.$(button).textContent,'Show more');
 }
 p.$('loadActivityMore').click();p.$('loadTrashMore').click();await turn();await turn();
 assert.match(p.$('activityEntries').textContent,/Newest activity/);
 assert.match(p.$('trashEntries').textContent,/Newest deletion/);
 assert.equal(p.$('loadActivityMore').textContent,'Retry');
 assert.equal(p.$('loadTrashMore').textContent,'Retry');
 activityFail=false;trashFail=false;
 p.$('loadActivityMore').click();p.$('loadTrashMore').click();await turn();await turn();
 assert.equal(p.$('activityEntries').querySelectorAll('article.activity-entry').length,2);
 assert.equal(p.$('trashEntries').querySelectorAll('article.trash-entry').length,2);
 assert.match(p.$('activityEntries').querySelector('article.activity-entry').textContent,/Newest activity/);
 assert.match(p.$('trashEntries').querySelector('article.trash-entry').textContent,/Newest deletion/);
 assert.equal(p.$('loadActivityMore').textContent,'Show more');
 assert.equal(p.$('loadTrashMore').textContent,'Show more');
});

test('older activity pages append without duplicating entries',async t=>{
 const event=(id,subject)=>({id,actor_name:'Test Admin',action:'task_edited',subject,detail:'',
  created_at:'2026-11-15T12:00:00Z'});
 const p=await portal(t,url=>{
  if(url==='/api/activity')return json({items:[event('12','Newest activity')],nextCursor:'older'});
  if(url==='/api/activity?before=older')return json({items:[
   event('12','Duplicate ignored'),event('11','Older activity')
  ],nextCursor:'oldest'});
  if(url==='/api/activity?before=oldest')return json({items:[event('10','Oldest activity')],nextCursor:null});
 });
 p.activate();
 p.$('activityToggle').open=true;
 p.$('activityToggle').dispatchEvent(new p.w.Event('toggle'));
 await turn();await turn();
 const first=p.$('activityEntries').querySelector('article.activity-entry');
 assert.match(first.textContent,/Newest activity/);
 p.$('loadActivityMore').click();await turn();await turn();
 assert.equal(p.$('activityEntries').querySelectorAll('article.activity-entry').length,2);
 assert.doesNotMatch(p.$('activityEntries').textContent,/Duplicate ignored/);
 p.$('loadActivityMore').click();await turn();await turn();
 assert.equal(p.$('activityEntries').querySelectorAll('article.activity-entry').length,3);
 p.client.screen('locked');
 assert.equal(p.$('activityEntries').textContent,'','logout still clears private history');
});

test('activity history stays collapsed and administrator-only until opened',async t=>{
 const p=await portal(t,url=>url==='/api/activity'?json({items:[{id:'1',actor_name:'Test Admin',action:'task_reassigned',subject:'Prepare event',detail:'Reassigned to Member; Status: future → current; Renamed from <old → name>',created_at:'2026-11-14T21:00:00Z'},{id:'2',actor_name:'Test Admin',action:'person_edited',subject:'Member',detail:'Roles: Historical & <Special> Secretary → President',created_at:'2026-11-14T20:00:00Z'},{id:'3',actor_name:'Test Admin',action:'task_created',subject:'Other',detail:'Keep literal → in this text',created_at:'2026-11-14T19:00:00Z'}],nextCursor:null}):undefined);
 p.activate();
 assert.equal(p.$('activityToggle').open,false);
 assert.equal(p.requests.filter(r=>r.url.startsWith('/api/activity')).length,0);
 p.$('activityToggle').open=true;p.$('activityToggle').dispatchEvent(new p.w.Event('toggle'));
 await turn();await turn();
 assert.equal(p.requests.filter(r=>r.url.startsWith('/api/activity')).length,1);
 assert.match(p.$('activityEntries').textContent,/Test Admin.*Prepare event/);
 const entries=p.$('activityEntries').querySelectorAll('.activity-entry');
 assert.equal(entries[0].querySelectorAll('svg[role="img"][aria-label="to"]').length,1);
 assert.match(entries[0].textContent,/<old → name>/);
 assert.equal(entries[0].querySelector('old'),null);
 assert.ok(entries[1].querySelector('svg[aria-label="to"] path'));
 assert.match(entries[1].textContent,/Historical & <Special> Secretary/);
 assert.equal(entries[1].querySelector('special'),null);
 assert.equal(entries[2].querySelector('svg'),null);
 assert.match(entries[2].textContent,/Keep literal → in this text/);
 await p.client.lockPortal();
 assert.equal(p.$('activityEntries').textContent,'');
 assert.equal(p.$('activityToggle').open,false);
});

test('My tasks and Team tasks change the scope while keeping the active tab',async t=>{
 const p=await portal(t);p.activate();
 assert.equal(p.$('leaders').querySelectorAll('.person').length,2);
 assert.equal(p.$('teamFilter').getAttribute('aria-pressed'),'true');
 p.$('mineFilter').click();
 assert.equal(p.$('mineFilter').getAttribute('aria-pressed'),'true');
 assert.equal(p.$('teamFilter').getAttribute('aria-pressed'),'false');
 assert.equal(p.$('leaders').querySelectorAll('.person').length,1);
 assert.match(p.$('leaders').textContent,/Synthetic Admin/);assert.doesNotMatch(p.$('leaders').textContent,/Synthetic Member/);
 const future=p.w.document.querySelector('[data-view="future"]');
 future.click();
 assert.equal(p.$('mineFilter').getAttribute('aria-pressed'),'true');
 p.$('teamFilter').click();
 assert.equal(p.$('leaders').querySelectorAll('.person').length,2);
 assert.equal(p.$('teamFilter').getAttribute('aria-pressed'),'true');
 assert.equal(future.getAttribute('aria-selected'),'true');
});

test('blocked assignments show the reason safely and withhold completion and progress actions',async t=>{
 const p=await portal(t);p.activate();
 const report=p.$('leaders').querySelector('.task-help [data-action="block"]');
 assert.equal(report.textContent,'Report an issue');
 let promptText;
 p.w.prompt=message=>{promptText=message;return null;};
 report.closest('details').open=true;
 report.click();
 assert.match(promptText,/issue blocking this assignment/);
 p.client.state.tasks[0].blocked_at='2026-11-14T10:00:00Z';
 p.client.state.tasks[0].blocked_reason='<img src=x onerror=alert(1)>';
 p.client.render();
 const row=p.$('leaders').querySelector('.task');
 assert.match(row.textContent,/Blocked/);
 assert.equal(row.querySelector('.blocked-reason').textContent,'<img src=x onerror=alert(1)>');
 assert.equal(row.querySelector('img'),null);
 assert.equal(row.querySelector('[data-action="complete"]'),null);
 assert.equal(row.querySelector('[data-action="unblock"]').textContent,'Unblock');
});

test('account menu groups account actions and keeps tools in their portal sections',async t=>{
 const p=await portal(t);p.activate();
 const button=p.$('accountMenuButton'),menu=p.$('accountMenu');
 assert.equal(button.getAttribute('aria-label'),'Account menu');
 assert.equal(button.getAttribute('aria-expanded'),'false');
 assert.ok(menu.classList.contains('hidden'));
 button.click();
 assert.equal(button.getAttribute('aria-expanded'),'true');
 assert.equal(menu.classList.contains('hidden'),false);

 assert.equal(menu.querySelector('[data-page-link=account]').hidden,true);
 assert.ok(p.$('settingsDialog').querySelector('a[href="/roles"]'));
 assert.ok(p.$('donationLog').closest('.portal-sidebar'));
 p.w.document.body.click();
 assert.equal(menu.classList.contains('hidden'),true);
 button.click();
 p.w.document.dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
 assert.equal(menu.classList.contains('hidden'),true);
 assert.equal(button.getAttribute('aria-expanded'),'false');
 button.click();p.$('exitButton').click();await turn();await turn();
 assert.equal(p.client.state.stage,'locked');
 assert.equal(menu.classList.contains('hidden'),true);
});

test('the administrator trash remains collapsed, lazy and unavailable to ordinary members',async t=>{
 const deleted={id:'77',title:'Recover this task',status:'current',person_name:'Synthetic Member',deleted_at:'2026-11-14T20:00:00Z'};
 const p=await portal(t,url=>url==='/api/trash'?json({items:[deleted],nextCursor:null}):undefined);
 p.activate();assert.equal(p.$('trashToggle').open,false);
 assert.equal(p.requests.filter(r=>r.url==='/api/trash').length,0);
 p.$('trashToggle').open=true;p.$('trashToggle').dispatchEvent(new p.w.Event('toggle'));await turn();await turn();
 assert.equal(p.requests.filter(r=>r.url==='/api/trash').length,1);
 assert.match(p.$('trashEntries').textContent,/Recover this task/);
 p.$('trashToggle').open=false;p.client.state.stage='member';p.client.render();
 assert.equal(p.$('trashToggle').classList.contains('hidden'),true);
});
test('assigned roles are disabled for other accounts but editable for their owner',async t=>{
 const p=await portal(t);p.activate();p.client.openPerson();
 const check=p.$('personRoles').querySelector('input[value="President"]');
 assert.equal(check.disabled,true);
 assert.match(check.closest('label').textContent,/Assigned to Synthetic Admin/);
 const other=p.$('personRoles').querySelector('input[value="Secretary"]');
 assert.equal(other.disabled,true);assert.match(other.closest('label').textContent,/Synthetic Member/);
 p.$('personDialog').close();
 p.client.render();p.client.openPerson(p.client.state.people[0]);
 const selfRole=p.$('personRoles').querySelector('input[value="President"]');
 assert.equal(selfRole.checked,true);assert.equal(selfRole.disabled,false);
 assert.equal(p.$('personRoles').querySelector('input[value="Secretary"]').disabled,true);
});

test('clicking dialog padding keeps the form open while a backdrop click closes it',async t=>{
 const p=await portal(t);p.activate();p.client.openTask();p.$('taskTitle').value='Unsaved assignment';const dialog=p.$('taskDialog');dialog.getBoundingClientRect=()=>({left:100,right:500,top:100,bottom:500});
 dialog.dispatchEvent(new p.w.MouseEvent('click',{bubbles:true,clientX:110,clientY:110}));assert.equal(dialog.open,true);assert.equal(p.$('taskTitle').value,'Unsaved assignment');
 dialog.dispatchEvent(new p.w.MouseEvent('click',{bubbles:true,clientX:90,clientY:200}));assert.equal(dialog.open,false);
});

test('a form submission without a submitter still saves the task',async t=>{
 const p=await portal(t,url=>url==='/api/tasks'?json({id:'102'},201):url==='/api/overview?active=1'?json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[]}):undefined);p.activate();p.client.openTask();p.$('taskTitle').value='Submit without a button';
 p.$('taskForm').dispatchEvent(new p.w.SubmitEvent('submit',{bubbles:true,cancelable:true}));await turn();await turn();assert.equal(p.requests.filter(r=>r.url==='/api/tasks').length,1);assert.equal(p.$('taskDialog').open,false);assert.equal(p.$('taskForm').querySelector('button[type="submit"]').disabled,false);
});

test('late assignment mutations cannot close a new editor or overwrite its errors',async t=>{
 let finish;
 const a={id:'101',person_id:'1',title:'Assignment A',status:'current'},b={id:'102',person_id:'1',title:'Assignment B',status:'current'};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/tasks/101'||url==='/api/tasks/102')return new Promise(resolve=>{finish=resolve;});
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],ranks:['President'],tasks:[a,b]});
 });
 p.activate();p.w.confirm=()=>true;
 const dialog=p.$('taskDialog'),submit=p.$('taskForm').querySelector('button[type="submit"]'),remove=p.$('deleteTask');
 const save=()=>p.$('taskForm').dispatchEvent(new p.w.SubmitEvent('submit',{bubbles:true,cancelable:true,submitter:submit}));
 p.client.openTask(a);save();await turn();
 assert.equal(submit.disabled,true);assert.equal(remove.disabled,true);remove.click();assert.equal(p.requests.filter(r=>r.url==='/api/tasks/101').length,1);
 const finishSave=finish;
 dialog.close();p.client.openTask(b);p.$('taskTitle').value='Unsaved draft B';
 assert.equal(submit.disabled,false);assert.equal(remove.disabled,false);
 finishSave(json({ok:true}));await turn();await turn();
 assert.equal(dialog.open,true);assert.equal(p.$('taskTitle').value,'Unsaved draft B');
 remove.click();await turn();assert.equal(submit.disabled,true);save();await turn();
 assert.equal(p.requests.filter(r=>r.url==='/api/tasks/102').length,1);
 const finishDelete=finish;
 dialog.close();p.client.openTask(a);p.$('taskTitle').value='New draft A';
 finishDelete(json({error:'Delete failed.'},503));await turn();await turn();
 assert.equal(dialog.open,true);assert.equal(p.$('taskTitle').value,'New draft A');assert.equal(p.$('taskError').textContent,'');
 assert.equal(submit.disabled,false);assert.equal(remove.disabled,false);
 save();await turn();const finishAfterLock=finish;
 p.client.screen('locked');p.activate();p.client.openTask(b);
 finishAfterLock(json({error:'Old request failed.'},503));await turn();await turn();
 assert.equal(dialog.open,true);assert.equal(p.$('taskTitle').value,b.title);assert.equal(p.$('taskError').textContent,'');assert.equal(submit.disabled,false);
});

test('changed background reads preserve open cycle history, keyboard focus, and older archive pages',async t=>{
 let data,finishHistory;const p=await portal(t,url=>url==='/api/overview?active=1'?json(data):url==='/api/tasks/101/history?before=older-cycle'?new Promise(resolve=>{finishHistory=resolve;}):url==='/api/tasks/101/history'?json({cycles:[]}):undefined);p.activate();Object.assign(p.client.state.tasks[0],{goal_count:35,progress_count:4,repeat_days:7,has_history:true,cycle_started_at:'2026-11-07T12:00:00Z'});p.client.render();
 const details=p.$('leaders').querySelector('.cycle-history');details.dataset.loaded='true';details.querySelector('.cycle-history-list').innerHTML='<p>Prior cycle: 35 of 35</p><button data-cycle-more data-cursor="older-cycle">Show older cycles</button>';details.open=true;details.querySelector('summary').focus();
 Object.assign(p.client.archive,{loaded:true,nextCursor:'older-page',tasks:[{id:'201',person_id:'1',title:'Older archived assignment'}]});p.$('archiveToggle').open=true;await turn();
 data=JSON.parse(JSON.stringify({people:p.client.state.people,tasks:p.client.state.tasks,ranks:p.client.state.ranks}));data.tasks[0].progress_count=18;const archived=p.$('archivedTasks').firstElementChild;await p.client.reload({background:true});await turn();
 const restored=p.$('leaders').querySelector('.cycle-history');assert.equal(restored.open,true);assert.match(restored.textContent,/Prior cycle: 35 of 35/);assert.equal(p.w.document.activeElement,restored.querySelector('summary'));assert.equal(p.$('archivedTasks').firstElementChild,archived);assert.equal(p.$('leaders').querySelector('progress').value,18);
 assert.equal(restored,details,'reuse the live history element');
 restored.querySelector('[data-cycle-more]').click();await turn();
 assert.equal(typeof finishHistory,'function');
 data.tasks[0].progress_count=19;await p.client.reload({background:true});
 assert.equal(p.$('leaders').querySelector('.cycle-history'),details);
 finishHistory(json({cycles:[{cycle_started_at:'2026-10-31T12:00:00Z',ended_at:'2026-11-07T12:00:00Z',progress_count:2,goal_count:35,person_name:'Synthetic Admin'}]}));await turn();await turn();
 assert.match(details.textContent,/Prior cycle: 35 of 35/);
 assert.match(details.textContent,/2 of 35/);
 assert.equal(p.requests.filter(request=>request.url==='/api/tasks/101/history?before=older-cycle').length,1);
});

test('a new cycle reloads expanded history rather than reusing the old cycle cache',async t=>{
 let data;const p=await portal(t,url=>url==='/api/overview?active=1'?json(data):url==='/api/tasks/101/history'?json({cycles:[{cycle_started_at:'2026-11-07T12:00:00Z',ended_at:'2026-11-14T12:00:00Z',progress_count:18,goal_count:35,person_name:'Synthetic Admin'}]}):undefined);p.activate();Object.assign(p.client.state.tasks[0],{goal_count:35,progress_count:18,has_history:true,cycle_started_at:'2026-11-07T12:00:00Z'});p.client.render();
 const before=p.$('leaders').querySelector('.cycle-history');before.dataset.loaded='true';before.querySelector('.cycle-history-list').textContent='Old cached history';before.open=true;
 data=JSON.parse(JSON.stringify({people:p.client.state.people,tasks:p.client.state.tasks,ranks:p.client.state.ranks}));data.tasks[0].cycle_started_at='2026-11-14T12:00:00Z';data.tasks[0].progress_count=0;await p.client.reload({background:true});const after=p.$('leaders').querySelector('.cycle-history');after.dispatchEvent(new p.w.Event('toggle'));await turn();await turn();
 assert.equal(after.open,true);assert.match(after.textContent,/Incomplete/);assert.match(after.textContent,/18 of 35/);assert.doesNotMatch(after.textContent,/Old cached history/);
});

test('repeat Done clicks remain blocked through a render and can retry after a failed request',async t=>{
 let finish;const p=await portal(t,url=>url==='/api/tasks/101/complete'?new Promise(resolve=>{finish=resolve;}):undefined);p.activate();const first=p.$('leaders').querySelector('[data-action="complete"]');first.click();first.click();await turn();assert.equal(p.requests.filter(r=>r.url==='/api/tasks/101/complete').length,1);
 p.client.render();const replaced=p.$('leaders').querySelector('[data-action="complete"]');assert.equal(replaced.disabled,true);replaced.dispatchEvent(new p.w.MouseEvent('click',{bubbles:true}));await turn();assert.equal(p.requests.filter(r=>r.url==='/api/tasks/101/complete').length,1);
 finish(json({error:'Try again.'},503));await turn();await turn();assert.equal(replaced.disabled,false);replaced.click();await turn();assert.equal(p.requests.filter(r=>r.url==='/api/tasks/101/complete').length,2);finish(json({error:'Try again.'},503));await turn();
});

test('assignment responses and issue controls can retry after a failed save',async t=>{
 const pending=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/tasks/101/response'||url==='/api/tasks/101/blocked'){
   return new Promise(resolve=>pending.push({body:JSON.parse(options.body),resolve}));
  }
 });
 p.activate();
 p.w.prompt=()=> 'Test note';
 const selector=()=>p.$('assignment-101').querySelector('[data-response-for]');
 const button=action=>p.$('assignment-101').querySelector('[data-action="'+action+'"]');
 const reject=async()=>{
  pending.at(-1).resolve(json({error:'Try again.'},503));
  await turn();
  await turn();
 };
 const select=selector();
 select.value='need_help';
 select.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(select.disabled,true);
 assert.deepEqual(pending.at(-1).body,{status:'need_help',note:''});
 await reject();
 assert.equal(select.value,'accepted');
 assert.equal(select.disabled,false);
 select.value='cant_do';
 select.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(pending.length,2);
 p.client.render();
 assert.equal(selector().disabled,true);
 await reject();
 assert.equal(selector().disabled,false);

 p.client.state.tasks[0].response_status='need_help';
 p.client.render();
 for(const action of ['response-note','block','unblock']){
  if(action==='unblock'){
   p.client.state.tasks[0].blocked_at=new Date().toISOString();
   p.client.render();
  }
  const control=button(action);
  const before=pending.length;
  for(let i=0;i<2;i++){
   control.click();
   assert.equal(pending.length,before+i+1);
   assert.equal(control.disabled,true);
   await reject();
   assert.equal(control.disabled,false,action+' is available to retry');
  }
 }
});

test('Undo can retry from a completion toast and after the archive rerenders',async t=>{
 const task={id:'101',person_id:'1',title:'Recently completed',status:'completed',completed_at:new Date().toISOString()};
 let finish;
 const p=await portal(t,url=>{
  if(url==='/api/tasks/101/complete')return json({ok:true});
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],tasks:[],ranks:['President']});
  if(url==='/api/archive')return json({tasks:[task],nextCursor:null});
  if(url==='/api/tasks/101/undo')return new Promise(resolve=>{finish=resolve;});
 });
 p.activate();
 p.$('assignment-101').querySelector('[data-action="complete"]').click();
 await turn();await turn();
 const toast=()=>p.$('notice').querySelector('[data-undo-id]');
 toast().click();
 finish(json({error:'Try again.'},503));await turn();await turn();
 assert.equal(toast()?.disabled,false);
 assert.match(p.$('notice').textContent,/Try again/);
 toast().click();
 assert.equal(p.requests.filter(r=>r.url==='/api/tasks/101/undo').length,2);
 finish(json({error:'Try again.'},503));await turn();await turn();

 p.$('archiveToggle').open=true;
 await p.client.loadArchive();
 const undo=()=>p.$('archivedTasks').querySelector('[data-action="undo"]');
 undo().click();
 p.client.render();
 assert.equal(undo().disabled,true);
 finish(json({error:'Try again.'},503));await turn();await turn();
 assert.equal(undo().disabled,false);
 undo().click();
 assert.equal(p.requests.filter(r=>r.url==='/api/tasks/101/undo').length,4);
 finish(json({error:'Undo expired.'},409));await turn();
});

test('notifications show at most 15 and retain the feed after failed refreshes',async t=>{
 let failed=false;const items=Array.from({length:20},(_,i)=>({id:String(20-i),actor_id:'2',actor_name:'Member',task_title:'Task '+(20-i),created_at:'2026-11-14T17:00:00Z',read_at:null}));
 const p=await portal(t,url=>url==='/api/notifications'?(failed?json({error:'Unavailable'},503):json({notifications:items,unread_count:20})):undefined);p.activate();await p.client.refreshNotifications();assert.equal(p.$('notificationsList').querySelectorAll('article').length,15);assert.equal(p.$('notificationBadge').textContent,'20','badge should report all unread notifications, not just the visible 15');assert.doesNotMatch(p.$('notificationsList').textContent,/Task 5[”]/);
 const displayed=p.$('notificationsList').textContent;
 await p.client.refreshNotifications();assert.equal(p.$('notificationsList').textContent,displayed);
 failed=true;p.client.toggleNotifications(true);await p.client.refreshNotifications();
 assert.equal(p.$('notificationsList').textContent,displayed);
 assert.equal(p.$('notificationsList').querySelectorAll('article').length,15);
 assert.match(p.$('notificationsHistoryError').textContent,/Couldn’t refresh notifications/);
 failed=false;await p.client.refreshNotifications();
 assert.equal(p.$('notificationsList').querySelectorAll('article').length,15);
 assert.equal(p.$('notificationsHistoryError').textContent,'','Successful refresh clears the transient error');
});

test('older notifications load in pages without duplicate cards and survive background refreshes',async t=>{
 const item=id=>({id:String(id),actor_id:'2',actor_name:'Member',task_title:'Task '+id,created_at:'2026-11-16T12:00:00Z',read_at:null});
 let newest=31,read=false;
 const p=await portal(t,url=>{
  const list=items=>items.map(value=>({...value,read_at:read?'2026-11-16T13:00:00Z':value.read_at}));
  if(url==='/api/notifications')return json({notifications:list(Array.from({length:15},(_,i)=>item(newest-i))),next_cursor:String(newest-14),unread_count:31});
  if(url==='/api/notifications?before=17')return json({notifications:list(Array.from({length:15},(_,i)=>item(16-i))),next_cursor:'2'});
  if(url==='/api/notifications?before=2')return json({notifications:list([item(1)]),next_cursor:null});
  if(url==='/api/notifications/read'){read=true;return json({ok:true});}
 });
 p.activate();await p.client.refreshNotifications();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,15);
 assert.equal(p.$('loadNotificationsMore').classList.contains('hidden'),false);
 p.$('loadNotificationsMore').click();await turn();await turn();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,30);
 assert.equal(p.$('loadNotificationsMore').classList.contains('hidden'),false);
 p.$('loadNotificationsMore').click();await turn();await turn();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,31);
 assert.equal(p.$('loadNotificationsMore').classList.contains('hidden'),true);
 newest=32;await p.client.refreshNotifications();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,32,'polling must retain manually loaded history');
 assert.equal(new Set([...p.client.notifications.items].map(n=>n.id)).size,32);
 p.$('markNotificationsRead').click();await turn();await turn();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item.unread').length,0,'mark all read updates previously fetched pages');
 assert.equal(p.$('loadNotificationsMore').classList.contains('hidden'),true);
});

test('read status in loaded history follows another session marking all notifications read',async t=>{
 const item=id=>({id:String(id),actor_id:'2',actor_name:'Member',task_title:'Note '+id,
  created_at:'2026-11-16T12:00:00Z',read_at:null});
 let unread=17;
 const p=await portal(t,url=>{
  if(url==='/api/notifications')return json({
   notifications:Array.from({length:15},(_,i)=>({...item(17-i),read_at:unread===0?'2026-11-16T13:00:00Z':null})),
   next_cursor:'3',unread_count:unread
  });
  if(url==='/api/notifications?before=3')return json({notifications:[item(2),item(1)],next_cursor:null});
 });
 p.activate();await p.client.refreshNotifications();p.$('loadNotificationsMore').click();await turn();await turn();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item.unread').length,17);
 unread=0;await p.client.refreshNotifications();
 assert.equal(p.$('notificationBadge').classList.contains('hidden'),true);
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item.unread').length,0,
  'cached older items must not contradict the server unread count');
});

test('new notifications cannot drop history during an in-flight older page',async t=>{
 const notification=id=>({id:String(id),actor_id:'2',actor_name:'Member',task_title:'Note '+id,created_at:'2026-11-16T12:00:00Z',read_at:null});
 let newest=30,finishOlder;
 const p=await portal(t,url=>{
  if(url==='/api/notifications')return json({
   notifications:Array.from({length:15},(_,i)=>notification(newest-i)),
   next_cursor:String(newest-14),unread_count:30
  });
  if(url==='/api/notifications?before=16')
   return new Promise(resolve=>{finishOlder=resolve;});
 });
 p.activate();await p.client.refreshNotifications();
 p.$('loadNotificationsMore').click();await turn();
 assert.equal(typeof finishOlder,'function');
 newest=31;await p.client.refreshNotifications();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,16,
  'polling must preserve the former oldest item while history is loading');
 finishOlder(json({notifications:Array.from({length:15},(_,i)=>notification(15-i)),next_cursor:null}));
 await turn();await turn();
 const ids=[...p.client.notifications.items].map(item=>Number(item.id));
 assert.equal(ids.length,31,'all original and incoming messages remain present');
 assert.deepEqual(ids,Array.from({length:31},(_,i)=>31-i));
});

test('a completely new newest page restarts history instead of silently skipping messages',async t=>{
 const message=id=>({id:String(id),actor_id:'2',actor_name:'Member',task_title:'Note '+id,created_at:'2026-11-16T12:00:00Z',read_at:null});
 let newest=30;
 const p=await portal(t,url=>{
  if(url==='/api/notifications')return json({
   notifications:Array.from({length:15},(_,i)=>message(newest-i)),
   next_cursor:String(newest-14),unread_count:30
  });
  if(url==='/api/notifications?before=16')return json({
   notifications:Array.from({length:15},(_,i)=>message(15-i)),next_cursor:null
  });
 });
 p.activate();await p.client.refreshNotifications();p.$('loadNotificationsMore').click();await turn();await turn();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,30);
 newest=50;await p.client.refreshNotifications();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,15);
 assert.equal(p.$('loadNotificationsMore').classList.contains('hidden'),false,
  'the user can reload a continuous history from the newest page');
});

test('stale older-page request cannot append across an entirely replaced newest page',async t=>{
 const message=id=>({id:String(id),actor_id:'2',actor_name:'Member',task_title:'Note '+id,created_at:'2026-11-16T12:00:00Z',read_at:null});
 let newest=30,resolveOld;
 const p=await portal(t,url=>{
  if(url==='/api/notifications')return json({notifications:Array.from({length:15},(_,i)=>message(newest-i)),
   next_cursor:String(newest-14),unread_count:30});
  if(url==='/api/notifications?before=16')return new Promise(resolve=>{resolveOld=resolve;});
 });
 p.activate();await p.client.refreshNotifications();p.$('loadNotificationsMore').click();await turn();
 newest=50;await p.client.refreshNotifications();
 resolveOld(json({notifications:Array.from({length:15},(_,i)=>message(15-i)),next_cursor:null}));
 await turn();await turn();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,15);
 assert.equal(p.$('loadNotificationsMore').disabled,false);
});

test('older notifications support retry without losing already loaded messages',async t=>{
 const item={id:'8',actor_id:'2',actor_name:'Member',task_title:'Latest note',created_at:'2026-11-16T12:00:00Z',read_at:null};
 let error=true;
 const p=await portal(t,url=>{
  if(url==='/api/notifications')return json({notifications:[item],next_cursor:'8',unread_count:1});
  if(url==='/api/notifications?before=8')return error?json({error:'Temporarily unavailable'},503):
   json({notifications:[{...item,id:'7',task_title:'Older note'}],next_cursor:null});
 });
 p.activate();await p.client.refreshNotifications();
 p.$('loadNotificationsMore').click();await turn();await turn();
 assert.match(p.$('notificationsHistoryError').textContent,/Temporarily unavailable/);
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,1);
 assert.equal(p.$('loadNotificationsMore').disabled,false);
 error=false;p.$('loadNotificationsMore').click();await turn();await turn();
 assert.equal(p.$('notificationsList').querySelectorAll('.notification-item').length,2);
 assert.equal(p.$('notificationsHistoryError').textContent,'');
 assert.equal(p.$('loadNotificationsMore').classList.contains('hidden'),true);
});

test('late older-notification responses cannot reappear after Lock',async t=>{
 const item={id:'8',actor_id:'2',actor_name:'Member',task_title:'Private latest',created_at:'2026-11-16T12:00:00Z',read_at:null};
 let finish;
 const p=await portal(t,url=>url==='/api/notifications'?json({notifications:[item],next_cursor:'8',unread_count:1}):
  url==='/api/notifications?before=8'?new Promise(resolve=>{finish=resolve;}):undefined);
 p.activate();await p.client.refreshNotifications();
 p.$('loadNotificationsMore').click();await turn();
 assert.equal(typeof finish,'function');
 p.client.screen('locked');
 finish(json({notifications:[{...item,id:'7',task_title:'Private older'}],next_cursor:null}));
 await turn();await turn();
 assert.equal(p.$('notificationsList').textContent,'');
 assert.equal(p.$('notificationsFooter').classList.contains('hidden'),true);
 assert.deepEqual([...p.client.notifications.items],[]);
});

test('Restore cannot be submitted twice while the first restore is pending',async t=>{
 let finish;const p=await portal(t,url=>url==='/api/tasks/201'?new Promise(resolve=>{finish=resolve;}):undefined);p.activate();Object.assign(p.client.archive,{loaded:true,nextCursor:null,tasks:[{id:'201',person_id:'1',title:'Archived task',status:'completed'}]});p.$('archiveToggle').open=true;await new Promise(resolve=>p.w.setTimeout(resolve,0));await turn();const button=p.$('archivedTasks').querySelector('[data-action="restore"]');assert.ok(button);
 button.click();button.click();await turn();assert.equal(p.requests.filter(r=>r.url==='/api/tasks/201').length,1);assert.equal(button.disabled,true);finish(json({error:'Try again'},503));await turn();await turn();assert.equal(button.disabled,false);
});

test('Settings is in the account menu and contains email and administrator backup actions',async t=>{
 const p=await portal(t,url=>url==='/api/push'?json({configured:false,publicKey:null}):url==='/api/email-preferences'?json({configured:true,email:'member@example.org',enabled:true,pending:''}):undefined);
 p.activate();p.client.render();
 assert.equal(p.$('openSettings').closest('#accountMenu')?.id,'accountMenu');
 assert.equal(p.$('emailSettingsButton').closest('#settingsDialog')?.id,'settingsDialog');
 assert.equal(p.$('downloadBackup').closest('#settingsDialog')?.id,'settingsDialog');
 assert.equal(p.$('downloadBackup').classList.contains('hidden'),false);
 assert.ok(p.$('settingsDialog').querySelector('a[href="/roles"]'));
 assert.equal(p.$('installHomeButton').textContent,'Add to home screen');
 assert.equal(p.$('accountMenu').contains(p.$('emailSettingsButton')),false);
 p.$('accountMenuButton').click();p.$('openSettings').click();
 await turn();await turn();
 assert.equal(p.$('settingsDialog').open,true);
 assert.equal(p.$('accountMenu').classList.contains('hidden'),true);
 p.w.document.querySelector('.portal-sidebar [data-page-link="home"]').click();
 assert.equal(p.$('settingsDialog').open,false,'Home leaves the Settings page');
 p.$('openSettings').click();await turn();await turn();
 assert.equal(p.$('settingsDialog').open,true);
 p.$('emailSettingsButton').click();await turn();await turn();
 assert.equal(p.$('settingsDialog').open,true,'Settings must remain open beneath Email alerts');
 assert.equal(p.$('emailDialog').open,true);
 assert.equal(p.$('emailSkip'),null);
 assert.equal(p.$('emailSave').disabled,false);
 p.$('emailDialog').querySelector('button[data-close]').click();
 assert.equal(p.$('emailDialog').open,false);
 assert.equal(p.$('settingsDialog').open,true,'Closing Email alerts should return to Settings');
 p.$('pushSettingsButton').click();await turn();await turn();
 assert.equal(p.$('pushDialog').open,true);
 assert.equal(p.$('settingsDialog').open,true);
 p.$('pushDialog').querySelector('button[data-close]').click();
 assert.equal(p.$('pushDialog').open,false);
 assert.equal(p.$('settingsDialog').open,true,'Closing Push notifications should also return to Settings');
});

test('personal display settings change dark mode, time and date rendering and reset on Lock',async t=>{
 let saved={appearance:'light',timeFormat:'12h',dateFormat:'short'};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/settings'&&options?.method==='PATCH'){
   saved=JSON.parse(options.body);
   return json({preferences:saved});
  }
  if(url==='/api/settings')return json({preferences:saved});
 });
 p.activate();
 p.$('openSettings').click();await turn();await turn();
 p.$('settingsAppearance').value='dark';
 p.$('settingsTimeFormat').value='24h';
 p.$('settingsDateFormat').value='dmy';
 p.$('settingsForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.deepEqual(saved,{appearance:'dark',timeFormat:'24h',dateFormat:'dmy',timeZone:'auto'});
 assert.equal(p.w.document.documentElement.dataset.theme,'dark');
 assert.match(p.client.dateTimeString('2026-11-15T13:30:00'),/15\/11\/2026.*13:30/);
 assert.equal(p.client.dateString('2026-11-15'),'15/11/2026');
 p.client.screen('locked');
 assert.equal(p.w.document.documentElement.dataset.theme,'light');
 assert.equal(p.$('settingsDialog').open,false);
});

test('system appearance follows OS changes and preferred zone converts instants, not date-only deadlines',async t=>{
 let saved={appearance:'light',timeFormat:'24h',dateFormat:'iso',timeZone:'auto'},listener;
 const media={matches:true,addEventListener(type,fn){if(type==='change')listener=fn;}};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/settings'){
   if(options?.method==='PATCH')saved=JSON.parse(options.body);
   return json({preferences:saved});
  }
 },{matchMedia:query=>query.includes('prefers-color-scheme')?media:{matches:false}});
 p.activate();p.$('openSettings').click();await turn();await turn();
 p.$('settingsAppearance').value='system';p.$('settingsTimeZone').value='America/Los_Angeles';
 p.$('settingsForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();
 assert.equal(saved.timeZone,'America/Los_Angeles');
 assert.equal(p.w.document.documentElement.dataset.theme,'dark');
 assert.match(p.client.dateTimeString('2026-11-01T01:30:00Z'),/2026-10-31.*18:30/);
 assert.match(p.client.dateTimeString('2026-12-01T01:30:00Z'),/2026-11-30.*17:30/);
 assert.equal(p.client.dateString('2026-11-01'),'2026-11-01');
 media.matches=false;listener();assert.equal(p.w.document.documentElement.dataset.theme,'light');
 p.client.screen('locked');media.matches=true;listener();
 assert.equal(p.w.document.documentElement.dataset.theme,'light');
});

test('preferred time zone places events on the correct calendar day and defaults new event editors',async t=>{
 const now=new Date();
 const localMonth=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',year:'numeric',month:'numeric'}).formatToParts(now);
 const year=Number(localMonth.find(part=>part.type==='year').value),month=Number(localMonth.find(part=>part.type==='month').value);
 const starts=new Date(Date.UTC(year,month,1,1)).toISOString(),ends=new Date(Date.UTC(year,month,1,2)).toISOString();
 const item={id:'61',kind:'event',title:'Month boundary',description:'',audience:'all',mode:'in_person',
  location:'Hall',meeting_url:'',time_zone:'UTC',starts_at:starts,ends_at:ends,deadline:null,capacity:null,taken:0,response:null,published:true,archived_at:null};
 const p=await portal(t,url=>{
  if(url==='/api/settings')return json({preferences:{appearance:'light',timeFormat:'24h',dateFormat:'iso',timeZone:'America/Los_Angeles'}});
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url.startsWith('/api/hub/events'))return json({items:[item],canManage:true});
 },{withHub:true});
 p.activate();p.$('openSettings').click();await turn();await turn();
 p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 assert.equal(p.$('hubDialogContent').querySelector('select[name="time_zone"]').value,'America/Los_Angeles');
 p.$('hubDialogContent').querySelector('[data-hub="activity-calendar"]').click();await turn();await turn();
 const day=p.$('hubDialogContent').querySelector('.hub-cal-event').closest('li').querySelector('time').textContent;
 assert.equal(Number(day),new Date(Date.UTC(year,month,0)).getUTCDate());
});

test('calendar includes every occupied date, including events spanning months',async t=>{
 const now=new Date(),year=now.getUTCFullYear(),month=now.getUTCMonth();
 const iso=(day,hour=12)=>new Date(Date.UTC(year,month,day,hour)).toISOString();
 const event=(id,title,starts_at,ends_at)=>({id,kind:'event',title,description:'',audience:'all',mode:'in_person',
  location:'Hall',meeting_url:'',time_zone:'UTC',starts_at,ends_at,capacity:null,taken:0,response:null,published:true,archived_at:null});
 const lastDay=new Date(Date.UTC(year,month+1,0)).getUTCDate();
 const items=[
  event('71','Carryover',iso(0),iso(2)),
  event('72','Multi-day',iso(4),iso(6)),
  event('73','Midnight end',iso(8),iso(10,0)),
  event('74','No end',iso(11),null),
  event('75','Next month carryover',iso(lastDay),iso(lastDay+2)),
  event('76','Outside month',iso(-2),iso(-1))
 ];
 const p=await portal(t,url=>{
  if(url==='/api/settings')return json({preferences:{appearance:'light',timeFormat:'24h',dateFormat:'iso',timeZone:'UTC'}});
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url.startsWith('/api/hub/events'))return json({items,canManage:true});
 },{withHub:true});
 p.activate();p.$('openSettings').click();await turn();await turn();
 p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 p.$('hubDialogContent').querySelector('[data-hub="activity-calendar"]').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 const verifyGrid=(year,month)=>{
  const cells=[...content.querySelectorAll('.hub-calendar-day')];
  const first=new Date(Date.UTC(year,month,1)).getUTCDay();
  const count=new Date(Date.UTC(year,month+1,0)).getUTCDate();
  assert.equal(cells.length,Math.ceil((first+count)/7)*7);
  for(const [i,cell] of cells.entries()){
   const date=new Date(Date.UTC(year,month,i-first+1));
   const outside=i<first||i>=first+count;
   assert.equal(Number(cell.querySelector('time').textContent),date.getUTCDate());
   assert.equal(cell.classList.contains('hub-calendar-outside'),outside);
   if(outside){
    assert.equal(cell.querySelector('time').dateTime,date.toISOString().slice(0,10));
    assert.equal(cell.querySelector('button,a,[data-hub]'),null);
    assert.ok([...cell.querySelectorAll('.hub-cal-event')].every(event=>event.matches('span.hub-cal-event-preview')));
   }
  }
 };
 verifyGrid(year,month);
 const firstWeekday=new Date(Date.UTC(year,month,1)).getUTCDay();
 const nextWeekday=new Date(Date.UTC(year,month+1,1)).getUTCDay();
 const previews=title=>[...content.querySelectorAll('.hub-cal-event-preview')].filter(event=>event.textContent===title).length;
 assert.equal(previews('Carryover'),firstWeekday?1:0);
 assert.equal(previews('Next month carryover'),Math.min(2,(7-nextWeekday)%7));
 const dateOnly=day=>new Date(Date.UTC(year,month,day)).toISOString().slice(0,10);
 assert.ok(p.requests.some(r=>r.url==='/api/hub/events?start='+dateOnly(-firstWeekday)+'&end='+dateOnly(lastDay+2+(7-nextWeekday)%7)));
 const dates=id=>[...content.querySelectorAll('.hub-cal-event[data-item="'+id+'"]')].map(button=>Number(button.closest('li').querySelector('time').textContent));
 assert.deepEqual(dates('71'),[1,2]);
 assert.deepEqual(dates('72'),[4,5,6]);
 assert.deepEqual(dates('73'),[8,9]);
 assert.deepEqual(dates('74'),[11]);
 assert.deepEqual(dates('75'),[lastDay]);
 assert.deepEqual(dates('76'),[]);
 assert.equal(content.querySelectorAll('.hub-calendar-list #hub-item-72').length,1);
 assert.equal(content.querySelector('.hub-calendar-list #hub-item-76'),null);
 content.querySelector('[data-hub="month"][data-value="1"]').click();await turn();await turn();
 verifyGrid(year,month+1);
 assert.deepEqual(dates('75'),[1,2]);
 assert.deepEqual(dates('72'),[]);
});

test('event details wait for saved time zone even when event response arrives first',async t=>{
 let resolveSettings;
 const pending=new Promise(resolve=>{resolveSettings=resolve;});
 const item={id:'61',kind:'event',title:'Saved time zone',description:'',audience:'all',mode:'in_person',
  location:'Hall',meeting_url:'',time_zone:'UTC',starts_at:'2026-11-30T01:30:00Z',ends_at:'2026-11-30T02:30:00Z',capacity:null,taken:0,response:null,published:true};
 const p=await portal(t,url=>{
  if(url==='/api/settings')return pending;
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events/61')return json({item,canManage:true});
 },{withHub:true});
 p.w.location.hash='#event-61';p.activate();await turn();await turn();
 assert.doesNotMatch(p.$('hubDialogContent').textContent,/Saved time zone/);
 resolveSettings(json({preferences:{appearance:'light',timeFormat:'24h',dateFormat:'iso',timeZone:'America/Los_Angeles'}}));
 await turn();await turn();
 assert.match(p.$('hubDialogContent').textContent,/2026-11-29.*17:30/);
 assert.equal(p.$('hubDialogContent').querySelector('select[name="time_zone"]').value,'UTC');
});

test('reopening settings during a pending save waits for the committed values',async t=>{
 let resolveSave,saved={appearance:'light',timeFormat:'12h',dateFormat:'short',timeZone:'auto'};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/settings'){
   if(options?.method==='PATCH'){const next=JSON.parse(options.body);return new Promise(resolve=>{resolveSave=()=>{saved=next;resolve(json({preferences:saved}));};});}
   return json({preferences:saved});
  }
 });
 p.activate();p.$('openSettings').click();await turn();await turn();
 p.$('settingsAppearance').value='dark';
 p.$('settingsForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 p.w.document.querySelector('.portal-sidebar [data-page-link="home"]').click();p.$('openSettings').click();await turn();
 assert.equal(p.$('settingsSave').disabled,true);
 resolveSave();await turn();await turn();
 assert.equal(p.$('settingsAppearance').value,'dark');assert.equal(p.$('settingsSave').disabled,false);
});

test('events opened during a time-zone preference save wait for the new preference',async t=>{
 let resolveSave,saved={appearance:'light',timeFormat:'24h',dateFormat:'iso',timeZone:'auto'};
 const item={id:'61',kind:'event',title:'Time zone change',description:'',audience:'all',mode:'in_person',
  location:'Hall',meeting_url:'',time_zone:'UTC',starts_at:'2026-11-30T01:30:00Z',ends_at:'2026-11-30T02:30:00Z',capacity:null,taken:0,response:null,published:true};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/settings'){
   if(options?.method==='PATCH'){const next=JSON.parse(options.body);return new Promise(resolve=>{resolveSave=()=>{saved=next;resolve(json({preferences:saved}));};});}
   return json({preferences:saved});
  }
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events')return json({items:[item],canManage:true});
 },{withHub:true});
 p.activate();p.$('openSettings').click();await turn();await turn();
 p.$('settingsTimeZone').value='America/Los_Angeles';
 p.$('settingsForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 assert.doesNotMatch(p.$('hubDialogContent').textContent,/Time zone change/);
 resolveSave();await turn();await turn();
 assert.match(p.$('hubDialogContent').textContent,/2026-11-29.*17:30/);
 assert.equal(p.$('hubDialogContent').querySelector('select[name="time_zone"]').value,'America/Los_Angeles');
});

test('password visibility controls remain present and remask on resets, submission and lock',async t=>{
 const p=await portal(t);
 const fields=[...p.w.document.querySelectorAll('input[type=password]')];
 assert.ok(fields.length>0);
 for(const field of fields){
  const button=field.parentElement.querySelector('[data-password-toggle]');
  assert.equal(button.type,'button');assert.equal(button.getAttribute('aria-controls'),field.id);
  assert.equal(button.getAttribute('aria-label'),'Show password');
  field.value='test-password';button.click();
  assert.equal(field.type,'text');assert.equal(field.value,'test-password');
  assert.equal(button.getAttribute('aria-pressed'),'true');
  field.blur();assert.equal(button.isConnected,true);
  button.click();assert.equal(field.type,'password');
  button.click();field.form.reset();
  assert.equal(field.type,'password');assert.equal(button.getAttribute('aria-pressed'),'false');
 }
 p.client.screen('identity');
 const field=p.$('memberPassword'),button=field.parentElement.querySelector('button');
 field.value='test-password';button.click();
 p.$('memberForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 assert.equal(field.type,'password');
 button.click();p.client.screen('locked');
 assert.equal(field.value,'');assert.equal(field.type,'password');
 p.activate();p.$('openSettings').click();await turn();await turn();
 p.$('changePasswordButton').click();
 const current=p.$('currentPassword');current.value='old-password';current.parentElement.querySelector('button').click();
 p.$('changePasswordCancel').click();
 assert.equal(current.type,'password');assert.equal(current.value,'');
});

test('poll and feedback management controls stay collapsed until needed without hiding voting',async t=>{
 const poll={id:'15',question:'Choose a day',options:['Saturday','Sunday'],anonymous:false,closed:false,option_index:null};
 const suggestion={id:'16',kind:'feedback',title:'Suggestion',body:'Plan another event',status:'submitted'};
 let manages=true,moderated=false;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/engagement')return json({polls:[poll],suggestions:[suggestion],canManage:manages});
  if(url==='/api/hub/polls/15/responses')return json({items:[{name:'Synthetic Member',option_index:0}]});
  if(url==='/api/hub/suggestions/16'&&options?.method==='PATCH'){assert.deepEqual(JSON.parse(options.body),{status:'planned'});moderated=true;return json({ok:true});}
 },{withHub:true});
 p.activate();p.w.document.querySelector('[data-page-link="engagement"]').click();await turn();await turn();
 const c=p.$('hubDialogContent'),vote=c.querySelector('form[data-hub-form="vote"]'),responses=c.querySelector('[data-hub="poll-responses"]');
 assert.equal(vote.closest('details'),null);assert.equal(responses.closest('details').open,false);
 responses.closest('details').open=true;responses.click();await turn();await turn();
 assert.match(c.querySelector('#hub-poll-15').textContent,/Synthetic Member: Saturday/);
 const moderate=c.querySelector('form[data-hub-form="moderate"]');assert.equal(moderate.closest('details').open,false);
 moderate.closest('details').open=true;moderate.elements.status.value='planned';moderate.dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();assert.equal(moderated,true);
 manages=false;p.w.document.querySelector('[data-page-link="engagement"]').click();await turn();await turn();
 assert.equal(c.querySelector('[data-hub="poll-responses"]'),null);assert.equal(c.querySelector('form[data-hub-form="moderate"]'),null);
 assert.ok(c.querySelector('form[data-hub-form="vote"]'));
});

test('poll creation starts with three fields and adds options up to the existing limit',async t=>{
 const writes=[];
 const existing={id:'15',question:'Existing poll',options:['Yes','No'],anonymous:true,closes_at:'2027-02-01T18:00:00Z',closed:false,option_index:null};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/engagement')return json({polls:[existing],suggestions:[],canManage:true});
  if(url==='/api/hub/polls'&&options?.method==='POST'){writes.push(JSON.parse(options.body));return json({item:{id:'16'}},201);}
 },{withHub:true});
 p.activate();p.w.document.querySelector('[data-page-link="engagement"]').click();await turn();await turn();
 const content=p.$('hubDialogContent'),form=content.querySelector('form[data-hub-form="poll"]');
 const voteOptions=content.querySelector('form[data-hub-form="vote"] select[name="option"]').options;
 assert.deepEqual([...voteOptions].map(option=>[option.value,option.textContent]),[['0','Yes'],['1','No']]);
 const fields=()=>[...form.querySelectorAll('input[name="options"]')];
 assert.equal(fields().length,3);assert.ok(fields().every(field=>field.value===''&&field.maxLength===130));
 const add=form.querySelector('[data-poll-add]');assert.equal(add.type,'button');
 form.closest('details').open=true;
 fields()[0].value=' First ';fields()[1].value='Second';
 add.click();assert.equal(fields().length,4);assert.equal(p.w.document.activeElement,fields()[3]);
 fields()[3].value='Fourth';
 for(let i=0;i<5;i++)add.click();
 assert.equal(fields().length,8);assert.equal(add.disabled,true);
 form.elements.namedItem('question').value='New poll';
 form.elements.namedItem('closes').value='2027-02-01T13:00';
 form.dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();
 assert.equal(writes.length,1);assert.deepEqual(writes[0].options,['First','Second','Fourth']);
 assert.equal(writes[0].closes,'2027-02-01T13:00');assert.equal(writes[0].anonymous,true);
 assert.equal(content.querySelectorAll('form[data-hub-form="poll"] input[name="options"]').length,3);
});

test('expanded hybrid events offer a join link and management controls',async t=>{
 const item={id:'51',kind:'event',title:'Hybrid event',description:'',audience:'all',mode:'hybrid',
  location:'Hall',meeting_url:'https://meet.example.com/event',time_zone:'America/New_York',
  starts_at:'2027-02-01T18:00:00Z',ends_at:'2027-02-01T19:00:00Z',capacity:null,taken:0,response:'going',published:true};
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events')return json({items:[item],canManage:true,publicCalendar:'/tmc-events.ics'});
  if(url==='/api/hub/events/51')return json({item,canManage:true});
 },{withHub:true});
 p.activate();p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 const shortcut=p.$('hubDialogContent').querySelector('[data-hub="edit-event"]');
 assert.ok(shortcut);
 assert.equal(shortcut.getAttribute('aria-label'),'Edit event: Hybrid event');
 shortcut.click();await turn();await turn();
 const card=p.$('hub-item-51'),actions=card.querySelector('.hub-event-actions');
 assert.equal(actions.querySelector(':scope > a').textContent,'Join online');
 assert.equal(actions.querySelector(':scope > a').getAttribute('href'),item.meeting_url);
 assert.deepEqual([...actions.querySelectorAll(':scope > details > summary')].map(el=>el.textContent),['Add to calendar']);
 assert.deepEqual([...actions.querySelectorAll('.hub-event-response button')].map(el=>el.textContent),['Going','Maybe','Can’t go']);
 assert.equal(actions.querySelector('.hub-event-response [aria-pressed="true"]')?.textContent,'Going');
 const manage=card.querySelector('.hub-manage-action');assert.equal(manage.querySelector('summary').textContent,'Manage event');
 assert.equal(manage.open,false);assert.ok(manage.querySelector('[data-hub="participants"]'));
 const edit=card.querySelector('.hub-edit-event');
 assert.equal(edit.open,true);assert.equal(edit.parentElement,card);
 assert.equal(edit.querySelector('form').elements.title.value,item.title);
 assert.equal(card.querySelectorAll('form[data-hub-form="activity"]').length,1);
 p.$('hubDialogContent').querySelector('[data-hub="back"]').click();await turn();await turn();
 p.$('hubDialogContent').querySelector('.hub-item-link').click();await turn();await turn();
 assert.equal(p.$('hub-item-51').querySelector('.hub-edit-event').open,false);
});

test('self-service password form validates confirmation and clears credentials on sign out',async t=>{
 const writes=[];let resolveChange;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/account/password'){writes.push(JSON.parse(options.body));if(writes.length===1)return json({error:'Incorrect personal password.'},403);return new Promise(resolve=>{resolveChange=()=>resolve(json({ok:true}));});}
 });
 p.activate();p.$('openSettings').click();await turn();await turn();
 p.$('changePasswordButton').click();
 const submit=()=>p.$('changePasswordForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 p.$('currentPassword').value='old-password';p.$('newPassword').value='new-password';p.$('confirmPassword').value='different';
 submit();assert.equal(writes.length,0);assert.match(p.$('changePasswordMessage').textContent,/do not match/);
 p.$('confirmPassword').value='new-password';submit();await turn();await turn();
 assert.equal(writes.length,1);assert.match(p.$('changePasswordMessage').textContent,/Incorrect/);
 submit();await turn();
 assert.equal(p.$('changePasswordCancel').disabled,true);
 assert.equal(p.$('currentPassword').disabled,true);
 assert.equal(p.$('changePasswordDialog').dispatchEvent(new p.w.Event('cancel',{cancelable:true})),false);
 assert.equal(p.$('changePasswordDialog').open,true);
 resolveChange();await turn();await turn();
 assert.equal(writes.length,2);assert.equal(p.client.state.stage,'locked');assert.equal(p.$('changePasswordDialog').open,false);
 for(const id of ['currentPassword','newPassword','confirmPassword'])assert.equal(p.$(id).value,'');
});

test('deactivation requires user confirmation and locks the portal on success',async t=>{
 const requests=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/settings')return json({preferences:{appearance:'light',timeFormat:'12h',dateFormat:'short'}});
  if(url==='/api/account/deactivate'){requests.push(JSON.parse(options.body));return json({ok:true});}
 });
 p.activate();p.$('openSettings').click();await turn();await turn();
 p.$('deactivateAccount').click();
 assert.equal(p.$('settingsDialog').open,false);
 assert.equal(p.$('deactivateDialog').open,true);
 p.$('deactivatePassword').value='test-password';
 p.$('deactivateConfirmation').value='DEACTIVATE';
 p.$('deactivateForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.deepEqual(requests,[{password:'test-password',confirm:'DEACTIVATE'}]);
 assert.equal(p.client.state.stage,'locked');
 assert.equal(p.$('deactivateDialog').open,false);
 assert.equal(p.$('deactivatePassword').value,'');
});

test('announcements collapse older notices and keep expansion and focused rows on refresh',async t=>{
 let items=Array.from({length:12},(_,i)=>({id:String(12-i),title:'Notice '+(12-i),body:'Body',audience:'all',requires_ack:false,pinned:false,is_read:false,is_acknowledged:false,created_at:'2026-11-16T14:00:00Z'}));
 const p=await portal(t,url=>url.startsWith('/api/announcements')?json({items}):url==='/api/rules'?json({acknowledged:true}):undefined,{withContent:true});
 p.activate();p.$('shortcutUpdates').click();await turn();await turn();
 const list=p.$('announcementsList'),older=()=>p.$('olderAnnouncements');
 assert.equal(list.querySelectorAll(':scope > .announcement-row').length,5);
 assert.equal(older().open,false);
 assert.equal(older().querySelectorAll('.announcement-row').length,7);
 assert.match(older().querySelector('summary').textContent,/Older announcements \(7\)/);
 assert.equal(list.querySelectorAll('.announcement-row').length,12);
 older().open=true;const button=p.$('announcement-2').querySelector('[data-ann-action="read"]');button.focus();
 items=[{...items[0],id:'13',title:'New notice'},...items];
 await p.w.TMCContent.refreshAnnouncementList(true);
 assert.equal(older().open,true);
 assert.equal(p.w.document.activeElement.closest('.announcement-row').id,'announcement-2');
 assert.equal(older().querySelectorAll('.announcement-row').length,8);
 older().open=false;
 p.w.TMCContent.focusAnnouncement('1',true);await turn();await turn();
 assert.equal(older().open,true);
 assert.equal(p.w.document.activeElement.id,'announcement-1');
 p.$('announcementsDialog').close();
 items=items.slice(0,5);p.$('shortcutUpdates').click();await turn();await turn();
 assert.equal(older(),null);assert.equal(list.querySelectorAll('.announcement-row').length,5);
 items=items.slice(0,4);await p.w.TMCContent.refreshAnnouncementList(true);
 assert.equal(older(),null);assert.equal(list.querySelectorAll('.announcement-row').length,4);
 items=[];await p.w.TMCContent.refreshAnnouncementList(true);
 assert.equal(older(),null);assert.equal(list.querySelectorAll('.announcement-row').length,0);
 assert.match(p.$('announcementsMessage').textContent,/no announcements/i);
 await p.client.lockPortal();assert.equal(older(),null);
});

test('announcement email deep link opens its exact notice after member sign-in',async t=>{
 const p=await portal(t,url=>{
  if(url.startsWith('/api/announcements'))return json({items:url.endsWith('focus=42')?[{id:'42',title:'Friday gathering',body:'Please attend.',audience:'all',
   requires_ack:false,pinned:false,is_read:false,is_acknowledged:false,created_at:'2026-11-16T14:00:00Z'}]:[]});
  if(url==='/api/rules')return json({acknowledged:true,version:'1'});
  if(url==='/api/resources?scope=member')return json({configured:false,files:[]});
 },{withContent:true});
 p.w.location.hash='#announcement-42';
 await turn();
 assert.equal(p.$('announcementsDialog').open,false,'the URL hash cannot bypass sign-in');
 p.activate();await turn();await turn();
 assert.equal(p.$('announcementsDialog').open,true);
 assert.equal(p.requests.filter(r=>r.url==='/api/announcements?focus=42').length,1,'deep links should not require a duplicate list request');
 const row=p.$('announcement-42');
 assert.ok(row,'linked notice is present');
 assert.match(row.textContent,/Friday gathering/);
 assert.equal(p.w.document.activeElement,row,'linked notice receives keyboard focus');
 p.$('announcementsDialog').close();
 p.w.location.hash='#announcement-99';p.w.dispatchEvent(new p.w.Event('hashchange'));
 await turn();await turn();
 assert.equal(p.$('announcementsDialog').open,true);
 assert.match(p.$('announcementsMessage').textContent,/not available to your account/);
});

test('announcement opened from portal notifications does not rebuild or jump on the read refresh',async t=>{
 let read=false,holdRefresh=false,finishRead,finishRefresh;
 const linked={id:'5',title:'Notification announcement',body:'Please review.',audience:'all',requires_ack:true,
  pinned:false,revision:1,is_acknowledged:false,created_at:'2026-11-16T14:00:00Z'};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/announcements/5/read'&&options?.method==='POST')return new Promise(resolve=>{finishRead=()=>{read=true;resolve(json({ok:true}));};});
  if(url==='/api/announcements?focus=5'&&holdRefresh&&!read)
   return new Promise(resolve=>{finishRefresh=()=>resolve(json({items:[{...linked,is_read:false}]}));});
  if(url.startsWith('/api/announcements'))return json({items:[{...linked,is_read:read}]});
  if(url==='/api/notifications')return json({notifications:[],unread_count:read?0:1,announcement_unread:read?0:1});
  if(url==='/api/rules')return json({acknowledged:true});
 },{withContent:true,withHub:true});
 p.activate();await turn();await turn();await p.client.refreshNotifications();
 p.$('notificationsButton').click();await turn();
 const notification=p.w.document.querySelector('[data-hub="announcement"][data-item="5"]');
 assert.ok(notification);notification.click();await turn();await turn();
 const row=p.$('announcement-5');
 assert.ok(row);assert.equal(p.$('announcementsDialog').open,true);
 assert.equal(p.w.document.activeElement,row);
 assert.ok(row.classList.contains('hub-highlight'));
 holdRefresh=true;
 const refresh=p.w.TMCContent.refreshAnnouncementList(true);await turn();
 assert.equal(p.$('announcementsMessage').textContent,'');
 assert.equal(p.$('announcement-5'),row);
 finishRead();await turn();await turn();
 assert.equal(p.$('announcement-5'),row);
 assert.equal(row.querySelector('[data-ann-action="read"]'),null);
 finishRefresh();await refresh;await turn();
 assert.equal(p.$('announcement-5'),row,'an older GET must not replace the focused row or undo a successful read');
 assert.equal(row.querySelector('[data-ann-action="read"]'),null);
 assert.equal(p.w.document.activeElement,row);
 assert.ok(row.classList.contains('hub-highlight'));
 assert.ok(row.querySelector('[data-ann-action="ack"]'));
});

test('older deep-linked announcement remains available after marking it read',async t=>{
 let read=false;
 const linked={id:'5',title:'Older notice',body:'Please review.',audience:'all',requires_ack:true,
  pinned:false,is_acknowledged:false,created_at:'2026-11-16T14:00:00Z'};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/announcements/5/read'&&options?.method==='POST'){read=true;return json({ok:true});}
  if(url==='/api/announcements?focus=5')return json({items:[{...linked,is_read:read}]});
  if(url==='/api/announcements')return json({items:[]});
  if(url==='/api/rules')return json({acknowledged:true});
  if(url==='/api/resources?scope=member')return json({configured:false,files:[]});
 },{withContent:true});
 p.w.location.hash='#announcement-5';
 p.activate();await turn();await turn();
 assert.ok(p.$('announcement-5'));
 assert.equal(read,true);
 assert.ok(p.$('announcement-5').classList.contains('hub-highlight'));
 assert.equal(p.$('announcement-5').querySelector('button[data-ann-action="read"]'),null);
 assert.ok(p.$('announcement-5').querySelector('button[data-ann-action="ack"]'),'acknowledgment remains available');
 assert.equal(p.requests.filter(r=>r.url==='/api/announcements?focus=5').length,1);
 p.$('announcementsDialog').close();
 p.$('shortcutUpdates').click();await turn();await turn();
 assert.equal(p.$('announcement-5'),null,'ordinary browsing should restore the normal recent list');
 assert.ok(p.requests.some(r=>r.url==='/api/announcements'),'normal browsing should not keep the focus');
});

test('member hub initiates authenticated task navigation from one notification and keeps other notices unread',async t=>{
 let opened=false;
 const notices=[
  {id:'8',task_id:'101',kind:'assigned',task_title:'Specific <assignment>',actor_name:'Another member',created_at:'2026-11-26T17:00:00Z'},
  {id:'7',task_id:'102',kind:'assigned',task_title:'Other assignment',actor_name:'Another member',created_at:'2026-11-26T16:00:00Z'}
 ];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[],onboarding:true});
  if(url==='/api/hub/notices')return json({items:[],nextCursor:null});
  if(url==='/api/notifications')return json({notifications:notices.map(item=>({...item,read_at:opened&&item.id==='8'?'2026-11-26T18:00:00Z':null})),unread_count:opened?1:2});
  if(url==='/api/notifications/8/open'&&options.method==='POST'){opened=true;return json({id:'101',status:'current',personId:'1'});}
 },{withHub:true});
 p.activate();await p.client.refreshNotifications();
 p.client.state.tasks=[{id:'101',person_id:'1',title:'Specific <assignment>',status:'current',due_date:'2026-11-28'}];
 p.client.render();
 const row=p.$('assignment-101');
 assert.match(p.$('hubWelcome').textContent,/Synthetic/);
 assert.equal(p.$('hubGettingStarted').classList.contains('hidden'),false);

 assert.equal(p.w.document.querySelector('.hub-nav,.portal-shortcuts'),null);
 assert.equal(p.$('shortcutResources').getAttribute('aria-controls'),'resourcesDialog');
 assert.ok(p.$('hubGettingStarted').querySelector('[data-hub=onboarding]'));
 assert.ok(p.$('shortcutResources').closest('.hub-utility'));
 p.$('notificationsList').querySelector('button[data-item="8"]').click();
 await turn();await turn();
 assert.ok(opened);
 assert.equal(p.$('hubAssignmentDialog').open,false);
 assert.equal(p.$('assignment-101'),row,'opening an already visible task reuses its row');
 assert.equal(p.requests.some(request=>request.url==='/api/tasks/101/detail'||request.url==='/api/overview?active=1'),false);
 assert.ok(row.querySelector('button[aria-controls="hubAssignmentDialog"]'),'calendar options remain available on the assignment');
 assert.equal(p.$('notificationBadge').textContent,'1');
 assert.equal(p.$('notificationsList').querySelector('.unread button').dataset.item,'7');
 assert.ok(p.$('assignment-101').classList.contains('hub-highlight'));
 assert.equal(p.w.document.activeElement,p.$('assignment-101'));
 p.client.render();
 assert.ok(p.$('assignment-101').classList.contains('hub-highlight'));
 assert.equal(p.w.document.activeElement,p.$('assignment-101'));
});

test('a notification link after sign-in uses the in-flight overview and opens the future assignment',async t=>{
 let finishOverview;
 const future={id:'204',person_id:'1',title:'Future assignment from email',status:'future'};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/notifications/9/open'&&options.method==='POST')return json({id:future.id,status:'future',personId:'1'});
  if(url==='/api/overview?active=1')return new Promise(resolve=>{finishOverview=resolve;});
 },{withHub:true});
 p.w.location.hash='#notice-9';
 await turn();
 assert.equal(p.requests.some(request=>request.url==='/api/notifications/9/open'),false);
 p.activate();
 const initialOverview=p.client.reload({background:true});
 await turn();
 finishOverview(json({people:p.client.state.people,tasks:[future],ranks:p.client.state.ranks}));
 await initialOverview;await turn();
 assert.ok(p.$('assignment-204').classList.contains('hub-highlight'));
 assert.equal(p.w.document.activeElement,p.$('assignment-204'));
 assert.equal(p.$('hubAssignmentDialog').open,false);
 assert.equal(p.w.document.querySelector('[data-view="future"]').getAttribute('aria-selected'),'true');
 assert.equal(p.requests.filter(request=>request.url==='/api/overview?active=1').length,1);
 assert.equal(p.requests.some(request=>request.url.startsWith('/api/tasks/')),false);
 p.$('leaders').querySelector('[data-action="toggleassignments"][data-id="1"]').click();
 assert.equal(p.$('person-assignments-1').classList.contains('hidden'),true);
 p.w.location.hash='';await turn();
 p.w.location.hash='#task-204';await turn();await turn();
 assert.equal(p.$('person-assignments-1').classList.contains('hidden'),false);
 assert.equal(p.w.document.activeElement,p.$('assignment-204'));
});

test('assignment notices open completed tasks in their archive and handle inaccessible targets',async t=>{
 const completedTask={id:'303',person_id:'1',title:'Older completed assignment',notes:'Saved archive notes',
  status:'completed',completed_at:'2026-11-03T12:00:00Z',owner:'Synthetic Admin'};
 const items=[
  {id:'3',task_id:'303',kind:'completed',task_title:completedTask.title,actor_name:'Synthetic Admin',created_at:'2026-11-26T17:00:00Z'},
  {id:'2',task_id:'101',kind:'unassigned',task_title:'Assignment handed off',actor_name:'Synthetic Admin',created_at:'2026-11-26T16:00:00Z'}
 ];
 const read=new Set();
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/notifications')return json({notifications:items.map(item=>({...item,read_at:read.has(item.id)?'2026-11-26T18:00:00Z':null})),unread_count:items.length-read.size});
  if(url==='/api/notifications/3/open'&&options.method==='POST'){read.add('3');return json({id:'303',status:'completed',personId:'1',completedTask});}
  if(url==='/api/notifications/2/open'&&options.method==='POST'){read.add('2');return json({id:'101',status:null});}
  if(url==='/api/archive?before=older-page')return json({tasks:[completedTask],nextCursor:null});
 },{withHub:true});
 p.activate();await p.client.refreshNotifications();
 Object.assign(p.client.archive,{loaded:true,nextCursor:'older-page',tasks:[{...completedTask,id:'304',title:'Latest completed assignment'}]});
 p.$('notificationsList').querySelector('button[data-item="3"]').click();
 await turn();await turn();
 assert.equal(p.$('hubAssignmentDialog').open,false);
 assert.equal(p.$('archiveToggle').open,true);
 assert.match(p.$('completed-assignment-303').textContent,/Saved archive notes/);
 assert.equal(p.w.document.activeElement,p.$('completed-assignment-303'));
 await p.client.loadArchive();
 assert.equal(p.w.document.querySelectorAll('#completed-assignment-303').length,1);
 assert.equal(p.w.document.activeElement,p.$('completed-assignment-303'));
 p.$('notificationsList').querySelector('button[data-item="2"]').click();
 await turn();await turn();
 assert.equal(p.$('assignment-101').classList.contains('hub-highlight'),false);
 assert.match(p.$('notice').textContent,/assignment is unavailable/);
 assert.equal(p.$('notificationBadge').classList.contains('hidden'),true);
 assert.equal(p.requests.some(request=>request.url.startsWith('/api/tasks/')),false);
});

test('member hub resolves a retained event deep link after sign-in and changes an RSVP',async t=>{
 let responded=false,failFirst;
 const attempts=[];
 const item={id:'42',kind:'event',title:'Member orientation',description:'TMC welcomes you.',mode:'remote',
  starts_at:new Date(Date.now()+86400000).toISOString(),ends_at:new Date(Date.now()+90000000).toISOString(),
  location:'',meeting_url:'https://meet.example/synthetic',time_zone:'UTC',capacity:2,taken:0};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[item],opportunities:[]});
  if(url==='/api/hub/events/42')return json({item:{...item,response:responded?'going':null},canManage:false});
  if(url==='/api/hub/events/42/response'&&options.method==='POST'){
   attempts.push(JSON.parse(options.body).response);
   if(attempts.length===1)return new Promise(resolve=>{failFirst=resolve;});
   responded=true;return json({response:'going'});
  }
 },{withHub:true});
 p.w.location.hash='#event-42';
 await turn();
 assert.equal(p.$('hubDialog').open,false);
 p.activate();await turn();await turn();
 assert.equal(p.$('hubDialog').open,true);
 assert.equal(p.w.document.activeElement,p.$('hub-item-42'));
 assert.match(p.$('hubDialogContent').textContent,/Member orientation/);
 const reply=value=>p.$('hubDialogContent').querySelector('[data-hub="rsvp"][data-value="'+value+'"]');
 const going=()=>reply('going');
 going().focus();going().click();
 reply('maybe').click();await turn();
 assert.deepEqual(attempts,['going']);
 assert.equal(reply('maybe').getAttribute('aria-disabled'),'true');
 p.w.document.querySelector('.portal-sidebar [data-page-link="home"]').click();
 p.$('hubEvents').querySelector('[data-item="42"]').click();await turn();await turn();
 assert.equal(reply('maybe').getAttribute('aria-disabled'),'true');
 reply('maybe').click();await turn();
 assert.deepEqual(attempts,['going']);
 going().focus();
 failFirst(json({error:'Couldn’t save your RSVP. Try again.'},503));await turn();await turn();
 assert.match(p.$('hubDialogContent').querySelector('.hub-rsvp-feedback').textContent,/Try again/);
 assert.equal(reply('maybe').hasAttribute('aria-disabled'),false);
 assert.equal(p.w.document.activeElement,going());
 going().click();
 await turn();await turn();
 assert.deepEqual(attempts,['going','going']);
 assert.match(p.$('hubDialogContent').textContent,/Your response: Going/);
 assert.equal(going().getAttribute('aria-pressed'),'true');
 assert.equal(p.w.document.activeElement,going());
 await p.client.lockPortal();
 assert.equal(p.$('hubDialogContent').textContent,'');
 assert.equal(p.$('hubEvents').textContent,'');
});

test('event editor preserves both occurrences of a repeated local time',async t=>{
 const item={id:'42',kind:'event',title:'Clock change',description:'Test DST',mode:'remote',
  starts_at:'2026-11-01T05:30:00.000Z',ends_at:'2026-11-01T06:30:00.000Z',
  location:'',meeting_url:'',time_zone:'America/New_York',capacity:null,taken:0};
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[item],opportunities:[]});
  if(url==='/api/hub/events/42')return json({item,canManage:true});
 },{withHub:true});
 p.w.location.hash='#event-42';p.activate();await turn();await turn();
 const editor=p.$('hubDialogContent').querySelector('form[data-hub-form="activity"]');
 assert.ok(editor);
 assert.equal(editor.elements.starts.value,'2026-11-01');
 assert.equal(editor.elements.starts_time.value,'01:30');
 assert.equal(editor.elements.ends.value,'2026-11-01');
 assert.equal(editor.elements.ends_time.value,'01:30');
 assert.equal(editor.elements.occurrence.value,'earlier');
 assert.equal(editor.elements.end_occurrence.value,'later');
});

test('top member Resources opens the library and a later-page resource deep link focuses the right file',async t=>{
 const first={id:'resource_first_12345',name:'First flyer',mimeType:'image/png'};
 const linked={id:'resource_linked_12345',name:'Linked guide',mimeType:'application/pdf'};
 const rootPath=[{id:'resource_root_12345',name:'Resources'}];
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/resources/'+linked.id+'/location?scope=member')return json({file:linked,path:rootPath});
  if(url==='/api/resources?scope=member')return json({configured:true,files:[first],path:rootPath,nextPageToken:'next'});
  if(url==='/api/resources?scope=member&pageToken=next')return json({configured:true,files:[linked],path:rootPath,nextPageToken:null});
 },{withHub:true});
 p.activate();
 p.$('shortcutResources').click();await turn();await turn();
 assert.equal(p.$('resourcesDialog').open,true);
 assert.equal(p.$('hubDialog').open,false);
 p.$('resourcesDialog').close();
 p.w.location.hash='#resource-'+linked.id;
 await turn();await turn();
 const row=p.$('resource-'+linked.id);
 assert.ok(row,'a linked file outside the first page is rendered');
 assert.equal(p.$('resourcesList').querySelectorAll('#resource-'+first.id).length,1);
 assert.equal(p.w.document.activeElement,row);
 assert.ok(row.classList.contains('hub-highlight'));
 p.$('resourcesMore').click();await turn();await turn();
 assert.equal(p.$('resourcesList').querySelectorAll('#resource-'+linked.id).length,1);
 assert.equal(p.$('resourcesList').querySelectorAll('.resource-row').length,2);
 p.$('resourcesSearch').value='Linked';
 p.$('resourcesSearch').dispatchEvent(new p.w.Event('input'));
 assert.equal(row.hidden,false);
 assert.equal(p.$('resource-'+first.id).hidden,true);
});

test('member hub refreshes its dashboard on the existing notification poll after one minute',async t=>{
 let calls=0,clock=Date.now();
 const start=new Date(clock+30*60000).toISOString();
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard'){
   calls++;
   return json({events:calls===1?[]:[{id:'42',title:'New event',starts_at:start}],opportunities:[],pendingApplicationCount:calls===1?12:13});
  }
 },{withHub:true});
 p.w.Date.now=()=>clock;
 p.activate();await turn();await turn();
 assert.equal(calls,1);assert.equal(p.$('hubPendingApplications').textContent,'12');
 clock+=30000;await p.client.refreshNotifications({force:true});await turn();
 assert.equal(calls,1);
 clock+=31000;await p.client.refreshNotifications({force:true});await turn();
 assert.equal(calls,2);assert.equal(p.$('hubPendingApplications').textContent,'13');
 assert.match(p.$('hubEvents').textContent,/New event/);
 const row=p.$('hubEvents').querySelector('.hub-dashboard-row');
 assert.match(row.querySelector('.hub-event-urgent').textContent,/Starts in 29m/);
 let visibility='hidden';
 Object.defineProperty(p.w.document,'visibilityState',{get:()=>visibility});
 clock+=61000;
 p.w.TMCHub.onNotificationCounts({});await turn();
 assert.equal(calls,2,'hidden tabs must not initiate a dashboard request');
 visibility='visible';
 p.w.TMCHub.onNotificationCounts({});await turn();await turn();
 assert.equal(calls,3);
 assert.equal(p.$('hubEvents').querySelector('.hub-dashboard-row'),row,'updating the countdown must preserve the dashboard row');
 assert.match(row.querySelector('.hub-event-urgent').textContent,/Starts in 28m/);
});

test('members can access and copy the public calendar URL directly from Events',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events')return json({items:[],canManage:false,publicCalendar:'/tmc-events.ics'});
 },{withHub:true});
 let clipboard='';
 Object.defineProperty(p.w.navigator,'clipboard',{value:{async writeText(value){clipboard=value;}}});
 p.activate();
 p.$('hubEventsHeading').parentElement.querySelector('button').click();
 await turn();await turn();
 assert.equal(p.$('hubCalendarUrl').value,'https://portal.example/tmc-events.ics');
 const subscription=p.$('hubCalendarUrl').closest('details');
 assert.equal(subscription.open,false);
 subscription.querySelector('summary').click();
 assert.equal(subscription.open,true);
 const googleLink=subscription.querySelector('a[href^="https://calendar.google.com/"]');
 assert.equal(googleLink.href,'https://calendar.google.com/calendar/r/settings/addbyurl');
 assert.equal(googleLink.target,'_blank');
 assert.equal(subscription.querySelector('a[href="/tmc-events.ics"]').href,'https://portal.example/tmc-events.ics');
 p.$('hubDialogContent').querySelector('[data-hub="copy-calendar"]').click();
 await turn();
 assert.equal(clipboard,'https://portal.example/tmc-events.ics');
 assert.equal(p.$('hubStatus').textContent,'Copied.');
 p.w.navigator.clipboard.writeText=async()=>{throw Error('Clipboard denied');};
 p.$('hubDialogContent').querySelector('[data-hub="copy-calendar"]').click();await turn();
 assert.equal(p.$('hubStatus').textContent,'Calendar URL selected.');
 assert.equal(p.w.document.activeElement,p.$('hubCalendarUrl'));
 assert.equal(p.$('hubCalendarUrl').selectionEnd,p.$('hubCalendarUrl').value.length);
 let resolveCopy;
 p.w.navigator.clipboard.writeText=()=>new Promise(resolve=>{resolveCopy=resolve;});
 p.$('hubDialogContent').querySelector('[data-hub="copy-calendar"]').click();
 p.$('hubDialogContent').querySelector('[data-hub="activity-calendar"]').click();await turn();await turn();
 resolveCopy();await turn();
 assert.notEqual(p.$('hubStatus').textContent,'Copied.');
});

test('Getting started saves checklist progress independently of participation preferences',async t=>{
 const saved=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[],onboarding:true,onboardingCompleted:0});
  if(url==='/api/hub/profile')return json({profile:{onboarding_steps:[],onboarding_dismissed:false,participation:null,
   interests:'',skills:'',recognition_enabled:false}});
  if(url==='/api/hub/onboarding/rules'&&options.method==='PATCH'){
   saved.push(JSON.parse(options.body));return json({steps:['rules']});
  }
  if(url==='/api/hub/onboarding/resources'&&options.method==='PATCH')return json({error:'Try again.'},503);
 },{withHub:true});
 p.activate();await turn();
 p.$('hubGettingStarted').querySelector('[data-hub=onboarding]').click();
 await turn();await turn();
 assert.equal(p.$('hubSetupCount').textContent,'0 of 5 complete');
 const rules=p.w.document.querySelector('[data-onboarding-step="rules"]');
 rules.click();await turn();await turn();
 assert.deepEqual(saved,[{complete:true}]);
 assert.equal(p.$('hubSetupCount').textContent,'1 of 5 complete');
 assert.equal(p.$('hubSetupProgress').value,1);
 assert.equal(p.$('hubDashboardSetupCount').textContent,'1 of 5 complete');
 const preferences=p.w.document.querySelector('[data-hub-form="onboarding"]');
 assert.equal(preferences.closest('details').open,false);
 const recognition=preferences.querySelector('input[name="recognition_enabled"]');
 assert.equal(recognition.type,'checkbox');
 assert.match(recognition.nextElementSibling.textContent,/Show anniversary and contribution recognition/);
 assert.match(p.$('hubDialogContent').querySelector('.hub-setup-reminder').textContent,/first 30 days, until you complete it/);
 assert.equal(p.$('hubDialogContent').querySelector('[data-hub="dismiss"]').textContent,'Hide setup reminder');
 const resourcesCheckbox=p.w.document.querySelector('[data-onboarding-step="resources"]');
 resourcesCheckbox.click();await turn();await turn();
 assert.equal(resourcesCheckbox.checked,false);
 assert.equal(p.$('hubSetupCount').textContent,'1 of 5 complete');
 assert.match(p.$('hubStatus').textContent,/Try again/);
});

test('setup reminder and participation preferences save in place without reopening the popup',async t=>{
 const saved=[];
 let dismissed=false;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[],onboarding:!dismissed,onboardingCompleted:0});
  if(url==='/api/hub/profile'&&options.method==='PATCH'){
   const body=JSON.parse(options.body);saved.push(body);
   if(Object.hasOwn(body,'onboarding_dismissed'))dismissed=body.onboarding_dismissed;
   return json({ok:true});
  }
  if(url==='/api/hub/profile')return json({profile:{onboarding_steps:[],onboarding_dismissed:dismissed,participation:null,
   interests:'',skills:'',recognition_enabled:false}});
 },{withHub:true});
 p.activate();await turn();await turn();
 p.$('hubGettingStarted').querySelector('[data-hub=onboarding]').click();await turn();await turn();
 const reminder=p.w.document.querySelector('[data-hub="dismiss"]');
 const form=p.w.document.querySelector('[data-hub-form="onboarding"]');
 const details=form.closest('details');
 assert.equal(details.open,false);
 details.open=true;
 form.elements.namedItem('interests').value='Unsaved interests';
 const checklist=p.$('hubSetupCount');
 reminder.click();await turn();await turn();
 assert.equal(reminder.textContent,'Show setup reminder');
 assert.equal(p.w.document.querySelector('[data-hub="dismiss"]'),reminder);
 assert.equal(p.$('hubSetupCount'),checklist);
 assert.equal(details.open,true);
 assert.equal(form.elements.namedItem('interests').value,'Unsaved interests');
 assert.equal(p.$('hubGettingStarted').classList.contains('hidden'),true);
 reminder.click();await turn();await turn();
 assert.equal(reminder.textContent,'Hide setup reminder');
 assert.equal(p.$('hubGettingStarted').classList.contains('hidden'),false);
 form.elements.namedItem('recognition_enabled').checked=true;
 form.dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.equal(p.w.document.querySelector('[data-hub-form="onboarding"]'),form);
 assert.equal(details.open,true);
 assert.equal(form.elements.namedItem('recognition_enabled').checked,true);
 assert.equal(p.$('hubStatus').textContent,'Preferences saved.');
 assert.deepEqual(saved,[{onboarding_dismissed:true},{onboarding_dismissed:false},
  {interests:'Unsaved interests',skills:'',participation:null,recognition_enabled:true}]);
 assert.equal(p.requests.filter(r=>r.url==='/api/hub/profile'&&(!r.options.method||r.options.method==='GET')).length,1);
});

test('recruitment displays and downloads a personal QR code and supports copying the referral link',async t=>{
 const link='https://portal.example/?ref=ABCDEF23';
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/recruitment')return json({code:'ABCDEF23',link,qr:['110','011','101'],campaigns:[],referrals:[],canManage:false});
 },{withHub:true});
 p.activate();await turn();
 p.w.document.querySelector('[data-hub="recruitment"]').click();await turn();await turn();
 const invite=p.$('hubDialogContent').querySelector('.hub-invite');
 assert.ok(invite.querySelector('.hub-invite-methods [data-hub=copy-link]'));
 assert.ok(invite.querySelector('.hub-invite-code [data-hub=copy-referral]'));
 assert.ok(invite.querySelector('.hub-invite-qr [data-hub=download-qr]'));
 assert.equal(invite.querySelector('output.hub-code').textContent,'ABCDEF23');
 const qr=p.$('hubDialogContent').querySelector('svg.hub-referral-qr');
 assert.ok(qr);
 assert.equal(qr.getAttribute('viewBox'),'0 0 11 11');
 assert.equal(qr.querySelector('path').getAttribute('d'),'M4 4h2v1h-2zM5 5h2v1h-2zM4 6h1v1h-1zM6 6h1v1h-1z');
 const download=qr.nextElementSibling;
 assert.equal(download.dataset.hub,'download-qr');
 assert.ok(download.textContent.trim());
 let downloaded=null;
 const rectangles=[];
 p.w.HTMLCanvasElement.prototype.getContext=()=>({fillRect(...args){rectangles.push(args);}});
 p.w.HTMLCanvasElement.prototype.toDataURL=type=>{
  assert.equal(type,'image/png');return 'data:image/png;base64,AA==';
 };
 p.w.HTMLAnchorElement.prototype.click=function(){downloaded={href:this.href,name:this.download};};
 download.click();await turn();
 assert.deepEqual(downloaded,{href:'data:image/png;base64,AA==',name:'TMC-recruitment-QR.png'});
 assert.deepEqual(rectangles,[[0,0,1034,1034],[376,376,188,94],[470,470,188,94],[376,564,94,94],[564,564,94,94]]);
 assert.equal(p.w.document.querySelector('a[download="TMC-recruitment-QR.png"]'),null);
 assert.equal(download.disabled,false);
 let copied='',fallback='';
 Object.defineProperty(p.w.navigator,'clipboard',{value:{async writeText(value){copied=value;}}});
 const copyLink=p.$('hubDialogContent').querySelector('[data-hub="copy-link"]');
 copyLink.click();await turn();await turn();
 assert.equal(copied,link);
 assert.equal(p.$('hubStatus').textContent,'Copied.');
 p.w.navigator.clipboard.writeText=async()=>{throw Error('Clipboard denied');};
 p.w.prompt=(_label,value)=>{fallback=value;};
 copyLink.click();await turn();await turn();
 assert.equal(fallback,copied);
});

test('membership staff can assign an overlapping campaign to an approved referral',async t=>{
 const campaigns=[{id:'1',title:'First campaign',starts_on:'2026-11-01',ends_on:'2026-11-30'},
  {id:'2',title:'Second campaign',starts_on:'2026-11-01',ends_on:'2026-11-30'},
  {id:'3',title:'Past campaign',starts_on:'2026-10-01',ends_on:'2026-10-31'}];
 let saved;
 const p=await portal(t,(url,opts)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/recruitment')return json({code:'ABCDEF23',campaigns,canManage:true,
   referrals:[{referred_id:'12',referred_name:'Applicant',referrer_name:'Recruiter',status:'approved',
    campaign:saved?'Second campaign':null,reward_ready:!!saved,created_at:'2026-11-26T12:00:00Z',referral_date:'2026-11-26'}]});
  if(url==='/api/hub/recruitment/referrals/12'){saved=JSON.parse(opts.body);return json({ok:true});}
 },{withHub:true});
 p.activate();await turn();
 p.w.document.querySelector('[data-hub="recruitment"]').click();await turn();await turn();
 const editor=p.$('hubDialogContent').querySelector('[data-hub-form="referral-campaign"]');
 assert.ok(editor);
 const field=editor.elements.namedItem('campaign_id');
 assert.deepEqual([...field.options].map(o=>o.value).sort(),['','1','2']);
 assert.equal(field.value,'');
 field.value='2';
 editor.dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();
 assert.deepEqual(saved,{status:'approved',campaign_id:'2'});
 assert.ok(p.$('hubDialogContent').querySelector('[data-hub="reward-referral"]'));
 assert.equal(p.$('hubDialogContent').querySelector('[data-hub="referral-review"]'),null);
});

test('campaign retention settings are editable and rewards show waiting requirements',async t=>{
 let saved;
 const campaign={id:'1',title:'Recruitment',reward:'Gift',starts_on:'2026-11-01',ends_on:'2026-11-30',minimum_days:7,minimum_visits:3};
 const p=await portal(t,(url,opts)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/recruitment')return json({code:'ABCDEF23',campaigns:[campaign],canManage:true,
   referrals:[{referred_id:'12',status:'approved',campaign:'Recruitment',created_at:'2026-11-26T12:00:00Z',
    reward_eligible_at:'2026-12-03T12:00:00Z',minimum_visits:3,visit_days:1,reward_ready:false}]});
  if(url==='/api/hub/recruitment/campaigns/1'){saved=JSON.parse(opts.body);return json({ok:true});}
 },{withHub:true});
 p.activate();await turn();await turn();
 p.w.document.querySelector('[data-hub="recruitment"]').click();await turn();await turn();
 const content=p.$('hubDialogContent'),editor=content.querySelector('[data-hub-form="campaign"][data-item="1"]');
 assert.equal(editor.elements.namedItem('minimum_days').value,'7');
 assert.equal(editor.elements.namedItem('minimum_visits').value,'3');
 assert.match(content.textContent,/1\/3 visit days/);
 assert.equal(content.querySelector('[data-hub="reward-referral"]'),null);
 editor.elements.namedItem('minimum_days').value='30';
 editor.elements.namedItem('minimum_visits').value='5';
 editor.dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();
 assert.equal(saved.minimum_days,30);assert.equal(saved.minimum_visits,5);
});

test('administrators can confirm or cancel disqualifying an approved referral',async t=>{
 let outcome='approved',requests=0;
 const p=await portal(t,(url,opts)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/recruitment')return json({code:'ABCDEF23',campaigns:[],canManage:true,canDisqualify:true,
   referrals:[{referred_id:'12',status:outcome,referred_name:'Applicant',referrer_name:'Recruiter',created_at:'2026-11-26T12:00:00Z'}]});
  if(url==='/api/hub/recruitment/referrals/12'){requests++;outcome=JSON.parse(opts.body).status;return json({ok:true});}
 },{withHub:true});
 p.activate();await turn();await turn();
 p.w.document.querySelector('[data-hub="recruitment"]').click();await turn();await turn();
 const control=p.$('hubDialogContent').querySelector('[data-value="rejected"]');
 assert.equal(control.textContent,'Disqualify');
 assert.equal(p.$('hubDialogContent').querySelector('[data-value="approved"]'),null);
 p.w.confirm=()=>false;control.click();await turn();assert.equal(requests,0);
 p.w.confirm=()=>true;control.click();await turn();await turn();
 assert.equal(requests,1);assert.equal(outcome,'rejected');
 assert.match(p.$('hubDialogContent').textContent,/Disqualified/);
 assert.equal(p.$('hubDialogContent').querySelector('[data-value="rejected"]'),null);
});

test('membership card shows a recorded date when available and an eight-character ID',async t=>{
 let memberSince=null;
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/card')return json({name:'Test member',category:'member',member_since:memberSince,
   membership_id:'ABCDEF23',expires_on:'2027-01-01',verification:'/verify-membership?card=example'});
 },{withHub:true});
 p.activate();
 const card=p.$('hubHome').querySelector('[data-hub="card"]');
 const dialog=p.$('membershipCardDialog'),content=p.$('membershipCardContent');
 const page=p.$('app').dataset.page,path=p.w.location.pathname;
 card.click();await turn();await turn();
 assert.equal(dialog.open,true);
 assert.equal(p.$('app').dataset.page,page);
 assert.equal(p.w.location.pathname,path);
 assert.match(content.textContent,/ABCDEF23/);
 assert.doesNotMatch(content.textContent,/Member since|pending verification/i);
 dialog.close();
 assert.equal(content.textContent,'');
 memberSince='2023-10-02';
 card.click();await turn();await turn();
 assert.match(content.textContent,/Member sinceOct 2, 2023/);
});

test('email preferences can enable announcement-only delivery and default it off',async t=>{
 let saved=null;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/email-preferences'&&(!options?.method||options.method==='GET'))
   return json({configured:true,email:'member@example.org',enabled:true,announcementsEnabled:false,pending:''});
  if(url==='/api/email-preferences'&&options?.method==='POST'){
   saved=JSON.parse(options.body);
   return json({ok:true,verified:true,enabled:saved.enabled,announcementsEnabled:saved.announcementsEnabled});
  }
 });
 p.activate();
 assert.equal(p.$('dashboardAnnouncements'),null,'duplicate dashboard button must be removed');
 assert.equal(p.$('shortcutUpdates').getAttribute('aria-label'),'View all announcements');
 p.$('emailSettingsButton').click();await turn();await turn();
 assert.equal(p.$('emailEnabled').checked,true);
 assert.equal(p.$('emailAnnouncementsEnabled').checked,false,'announcements are opted out by default');
 assert.match(p.$('emailEnabled').closest('label').textContent,/Assignments and deadlines/);
 assert.match(p.$('emailAnnouncementsEnabled').closest('label').textContent,/Announcements/);
 assert.match(p.$('emailMessage').textContent,/Alerts are enabled for your email\./);
 p.$('emailEnabled').checked=false;
 p.$('emailAnnouncementsEnabled').checked=true;
 p.$('emailForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.deepEqual(saved,{email:'member@example.org',enabled:false,announcementsEnabled:true,inactivityEnabled:false});
 assert.equal(p.$('emailDialog').open,false);
});

test('email preferences stay read-only when loading fails',async t=>{
 const p=await portal(t,url=>url==='/api/email-preferences'?json({error:'Service unavailable'},503):undefined);
 p.activate();
 p.$('emailSettingsButton').click();await turn();await turn();
 assert.equal(p.$('emailDialog').open,true);
 assert.match(p.$('emailMessage').textContent,/Couldn’t load email preferences/);
 assert.equal(p.$('emailSave').disabled,true);
 p.$('emailForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();
 assert.equal(p.requests.some(r=>r.url==='/api/email-preferences'&&r.options?.method==='POST'),false);
});

test('first-time setup opens a skippable four-option notification form',async t=>{
 let skipped=0;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President'],portal_type:'leadership'}],tasks:[],ranks:['President']});
  if(url==='/api/email-preferences')return json({configured:true,email:'',enabled:false,pending:''});
  if(url==='/api/push')return json({configured:false,publicKey:null});
  if(url==='/api/email-preferences/skip'&&options?.method==='POST'){skipped++;return json({ok:true});}
 });
 p.activate();
 p.client.state.needsEmailPrompt=true;
 await p.client.reload();await turn();await turn();
 assert.equal(p.$('notificationSetupDialog').open,true);
 assert.equal(p.$('emailDialog').open,false);
 for(const id of ['setupTasksEmail','setupTasksPush','setupAnnouncementsEmail','setupAnnouncementsPush'])
  assert.equal(p.$(id).checked,true,id+' must default to selected');
 assert.equal(p.$('notificationSetupSave').disabled,false);
 assert.match(p.$('notificationSetupDialog').textContent,/Tasks and Deadlines/);
 assert.match(p.$('notificationSetupDialog').textContent,/Announcements/);
 assert.equal(p.$('notificationSetupSkip').classList.contains('hidden'),false);
 p.$('notificationSetupSkip').click();await turn();await turn();
 assert.equal(skipped,1);
 assert.equal(p.$('notificationSetupDialog').open,false);
 await p.client.reload();await turn();
 assert.equal(p.$('notificationSetupDialog').open,false);
});

test('email confirmation closes the prompt and shows a 24-hour reminder instead',async t=>{
 const prefs={configured:true,email:'',enabled:false,pending:'',resendAfter:null,expiresAt:null};
 let calls=0;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/email-preferences'&&(!options?.method||options.method==='GET'))return json(prefs);
  if(url==='/api/email-preferences'&&options.method==='POST'){
   calls++;
   const email=JSON.parse(options.body).email;
   Object.assign(prefs,{pending:email,resendAfter:new Date(Date.now()+5*60_000).toISOString(),expiresAt:new Date(Date.now()+24*60*60_000).toISOString()});
   return json({ok:true,verified:false,...prefs});
  }
 });
 p.activate();
 p.$('emailSettingsButton').click();await turn();await turn();
 assert.equal(p.$('emailDialog').open,true);
 p.$('emailAddress').value='user@example.org';
 p.$('emailForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.equal(calls,1);
 assert.equal(p.$('emailDialog').open,false,'saving should close the modal');
 assert.equal(p.$('emailPendingNotice').classList.contains('hidden'),false);
 assert.match(p.$('emailPendingNotice').textContent,/Check your email/);
 assert.match(p.$('emailPendingNotice').textContent,/24 hours/);
 assert.match(p.$('emailPendingNotice').textContent,/user@example.org/);
 assert.equal(p.$('emailPendingResend').disabled,true,'cooldown should prevent immediate resend');
});

test('pending email confirmation can be resent after cooldown and cleared on verification',async t=>{
 let resends=0;
 let prefs={configured:true,email:'',enabled:false,pending:'pending@example.org',resendAfter:new Date(Date.now()-1000).toISOString(),expiresAt:new Date(Date.now()+3600_000).toISOString()};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/overview?active=1')return json({people:[],tasks:[],ranks:['President']});
  if(url==='/api/email-preferences'&&(!options?.method||options.method==='GET'))return json(prefs);
  if(url==='/api/email-preferences'&&options.method==='POST'){
   resends++;
   prefs={...prefs,resendAfter:new Date(Date.now()+5*60_000).toISOString(),expiresAt:new Date(Date.now()+24*3600_000).toISOString()};
   return json({ok:true,verified:false,...prefs});
  }
 });
 p.activate();
 await p.client.reload();await turn();await turn();
 assert.equal(p.$('emailPendingNotice').classList.contains('hidden'),false);
 assert.equal(p.$('emailPendingResend').disabled,false);
 p.$('emailPendingResend').click();await turn();await turn();
 assert.equal(resends,1);
 assert.equal(p.$('emailPendingResend').disabled,true);
 assert.match(p.$('emailPendingMessage').textContent,/new verification email was sent/);
 prefs={...prefs,pending:'',enabled:true,email:'pending@example.org',resendAfter:null,expiresAt:null};
 await p.client.refreshEmailStatus();
 assert.equal(p.$('emailPendingNotice').classList.contains('hidden'),true);
});

test('task responses default to Accepted and update without expanding controls',async t=>{
 const posts=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President'],portal_type:'leadership'}],tasks:[{id:'101',person_id:'1',title:'Private task',status:'current',response_status:'need_help'}],ranks:['President']});
  if(url==='/api/tasks/101/response'){posts.push(JSON.parse(options.body));return json({ok:true,response_status:'need_help'});}
 });
 p.activate();p.client.render();
 let select=p.$('leaders').querySelector('select[data-response-for="101"]');
 assert.equal(select.value,'accepted');
 p.client.state.tasks[0].response_status='cant_do';p.client.render();
 assert.ok(p.$('leaders').textContent.includes('Can’t Do'));
 select=p.$('leaders').querySelector('select[data-response-for="101"]');
 assert.equal(select.value,'cant_do');
 select.value='need_help';select.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 await turn();await turn();
 assert.deepEqual(posts,[{status:'need_help',note:''}]);
});

test('Member resources only show readable files to regular members and clear on Lock',async t=>{
 const fileId='1saPzq4v1GdKX6T23bYT';
 const p=await portal(t,url=>url==='/api/resources?scope=member'?json({configured:true,files:[{id:fileId,name:'Handbook.pdf',mimeType:'application/pdf',size:15360}],canManage:false}):undefined);
 p.activate();
 Object.assign(p.client.state,{stage:'member',admin:false,personId:'2',personName:'Member'});
 p.client.render();
 p.$('shortcutResources').click();
 await turn();await turn();
 assert.equal(p.$('resourcesDialog').open,true);
 assert.ok(p.$('resourcesList').textContent.includes('Handbook.pdf'));
 assert.equal(p.$('resourcesScope').classList.contains('hidden'),true);
 assert.equal(p.$('resourcesScope').value,'member');
 assert.equal(p.$('resourcesUploadPanel').classList.contains('hidden'),true);
 assert.equal(p.$('resourcesList').querySelectorAll('button[data-resource-action]').length,0);
 assert.match(p.$('resourcesList').querySelector('a').href,/\/api\/resources\/1saPzq4v1GdKX6T23bYT\/file\?scope=member$/);
 p.client.screen('locked');
 assert.equal(p.$('resourcesDialog').open,false);
 assert.equal(p.$('resourcesList').textContent,'');
});

test('Drive administrator controls are visible only when a connection is available',async t=>{
 const p=await portal(t,url=>url==='/api/resources?scope=member'?json({configured:false,files:[]}):undefined);
 p.activate();
 p.$('shortcutResources').click();
 await turn();await turn();
 assert.equal(p.$('resourcesUploadPanel').classList.contains('hidden'),true);
 assert.match(p.$('resourcesMessage').textContent,/Google Drive is not connected.*Diagnostics/);
 Object.assign(p.client.state,{stage:'member',admin:false,personId:'2',personName:'Member'});
 p.client.render();p.$('resourcesRefresh').click();await turn();await turn();
 assert.equal(p.$('resourcesMessage').textContent,'Resources are temporarily unavailable. Please try again later.');
});


test('announcement submit button distinguishes new and edited announcements',async t=>{
 let completeSend;
 const item={id:'7',title:'Original announcement',body:'Original message',audience:'all',
  requires_ack:false,pinned:false,is_read:false,is_acknowledged:false,
  created_at:'2026-11-15T12:00:00Z'};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/announcements'&&options?.method==='POST')return new Promise(resolve=>{completeSend=resolve;});
  if(url==='/api/announcements')return json({items:[item]});
  if(url==='/api/rules')return json({acknowledged:false});
  if(url==='/api/resources?scope=member')return json({configured:false,files:[]});
  if(url==='/api/announcements/7'&&options?.method==='PATCH')return json({item});
 },{withContent:true});
 p.activate();await turn();await turn();
 p.$('shortcutUpdates').click();await turn();await turn();
 const composer=p.$('announcementsEditor');
 p.$('announcementsNew').click();
 assert.equal(composer.classList.contains('hidden'),false);
 assert.equal(p.$('announcementId').value,'');
 p.$('announcementsList').querySelector('button[data-ann-action="edit"]').click();
 assert.equal(p.$('announcementId').value,'7');
 p.$('announcementCancel').click();
 p.$('announcementsNew').click();
 p.$('announcementTitle').value='Follow-up announcement';
 p.$('announcementBody').value='The meeting details.';
 const submit=()=>p.$('announcementsForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 submit();submit();await turn();
 assert.equal(p.requests.filter(r=>r.url==='/api/announcements'&&r.options?.method==='POST').length,1,
  'A pending send must block duplicate form submissions');
 assert.equal(p.$('announcementSave').disabled,true);
 completeSend(json({item}));await turn();await turn();
 assert.equal(p.$('announcementSave').disabled,false);
});

test('a completed announcement save does not reset or unlock a newer editor',async t=>{
 const item={id:'7',title:'Original announcement',body:'Original message',audience:'all',
  requires_ack:false,pinned:false,is_read:true,is_acknowledged:false,created_at:'2026-11-15T12:00:00Z'};
 const saves=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/announcements'&&!options?.method)return json({items:[item]});
  if((url==='/api/announcements'&&options?.method==='POST')||
     (url==='/api/announcements/7'&&options?.method==='PATCH')){
   return new Promise(resolve=>saves.push(resolve));
  }
 },{withContent:true});
 p.activate();p.$('shortcutUpdates').click();await turn();await turn();
 const submit=()=>p.$('announcementsForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 p.$('announcementsNew').click();
 p.$('announcementTitle').value='First draft';p.$('announcementBody').value='First message';
 submit();
 assert.equal(p.$('announcementTitle').disabled,true);
 p.$('announcementsList').querySelector('[data-ann-action="edit"]').click();
 assert.equal(p.$('announcementTitle').disabled,false);
 p.$('announcementTitle').value='Second draft';
 submit();
 assert.equal(saves.length,2);
 saves[0](json({item},201));await turn();await turn();
 assert.equal(p.$('announcementsEditor').classList.contains('hidden'),false);
 assert.equal(p.$('announcementTitle').value,'Second draft');
 assert.equal(p.$('announcementSave').disabled,true);
 saves[1](json({item}));await turn();await turn();
 assert.equal(p.$('announcementsEditor').classList.contains('hidden'),true);
});

test('a confirmed announcement read survives stale refreshes and edits',async t=>{
 const item={id:'7',title:'Unread announcement',body:'Text',audience:'all',requires_ack:false,
  is_read:false,is_acknowledged:false,created_at:'2026-11-15T12:00:00Z'};
 let fail=false,revision=1;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/announcements')return fail?json({error:'Refresh unavailable.'},503):json({items:[{...item,revision}]});
  if(url==='/api/announcements/7/read'){
   fail=true;
   assert.equal(options.body,undefined);
   return json({ok:true});
  }
 },{withContent:true});
 p.activate();p.$('shortcutUpdates').click();await turn();await turn();
 const mark=()=>p.$('announcementsList').querySelector('[data-ann-action="read"]');
 mark().focus();
 mark().click();await turn();await turn();
 assert.equal(mark(),null);
 assert.equal(p.w.document.activeElement,p.$('announcement-7'));
 assert.equal(p.$('dashboardUnread').textContent,'0');
 assert.match(p.$('announcementsMessage').textContent,/Refresh unavailable/);
 fail=false;
 await p.w.TMCContent.refreshAnnouncementList(true);
 assert.equal(mark(),null);
 assert.equal(p.$('dashboardUnread').textContent,'0');
 revision=2;
 await p.w.TMCContent.refreshAnnouncementList(true);
 assert.equal(mark(),null);
 assert.equal(p.$('dashboardUnread').textContent,'0');
});

test('an edited announcement must be reviewed before acknowledging its new revision',async t=>{
 let revision=1,acknowledged=false;
 const posts=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/announcements')return json({items:[{id:'7',title:'Announcement',body:'Revision '+revision,
   revision,audience:'all',requires_ack:true,is_read:true,is_acknowledged:acknowledged,created_at:'2026-11-15T12:00:00Z'}]});
  if(url==='/api/announcements/7/acknowledge'){
   const body=JSON.parse(options.body);
   posts.push(body.revision);
   if(body.revision!==revision)return json({error:'Review the updated announcement.'},409);
   acknowledged=true;return json({ok:true});
  }
 },{withContent:true});
 p.activate();p.$('shortcutUpdates').click();await turn();await turn();
 const ack=()=>p.$('announcementsList').querySelector('[data-ann-action="ack"]');
 revision=2;
 ack().click();await turn();await turn();
 assert.deepEqual(posts,[1]);
 assert.match(p.$('announcementsList').textContent,/Revision 2/);
 assert.match(p.$('announcementsMessage').textContent,/Review the updated announcement/);
 assert.equal(ack().disabled,false);
 ack().click();await turn();await turn();
 assert.deepEqual(posts,[1,2]);
 assert.equal(ack(),null);
});


test('dashboard, announcements, rules and recently added Drive files stay personal',async t=>{
 const id='11';
 const state={read:false,ack:false};
 const p=await portal(t,url=>{
  if(url==='/api/announcements')return json({items:[{id,title:'Important update',body:'Attend the next meeting.',audience:'all',
   pinned:true,requires_ack:true,revision:1,is_read:state.read,is_acknowledged:state.ack,created_at:new Date().toISOString()}]});
  if(url==='/api/rules')return json({acknowledged:false,version:'1'});
  if(url==='/api/resources/recent-count?scope=member')return json({configured:true,count:1});
  if(url==='/api/announcements/'+id+'/read'){state.read=true;return json({ok:true});}
  if(url==='/api/announcements/'+id+'/acknowledge'){state.ack=true;state.read=true;return json({ok:true});}
  return undefined;
 },{withContent:true});
 p.activate();
 await turn();await turn();await turn();await turn();
 assert.equal(p.$('dashboardCurrent').textContent,'1');
 assert.equal(p.$('dashboardUnread').textContent,'1');
 assert.equal(p.$('dashboardNewFiles').textContent,'1');
 p.$('shortcutUpdates').click();
 await turn();await turn();
 assert.ok(p.$('announcementsList').textContent.includes('Important update'));
 const ack=p.$('announcementsList').querySelector('button[data-ann-action="ack"]');
 assert.ok(ack);
 ack.click();
 await turn();await turn();await turn();
 assert.equal(state.ack,true);
 assert.equal(state.read,true);
 assert.equal(p.requests.filter(x=>x.url==='/api/announcements/'+id+'/acknowledge').length,1);
 assert.deepEqual(JSON.parse(p.requests.find(x=>x.url==='/api/announcements/'+id+'/acknowledge').options.body),{revision:1});
 assert.equal(p.requests.filter(x=>x.url==='/api/announcements/'+id+'/read').length,0);
 assert.equal(p.$('dashboardUnread').textContent,'0');
 p.client.screen('locked');
 assert.equal(p.$('announcementsDialog').open,false);
 assert.equal(p.$('announcementsList').textContent,'');
});

test('Home keeps a read bulletin in Needs attention until it is acknowledged',async t=>{
 const id='902';
 let acknowledged=false;
 const p=await portal(t,url=>{
  if(url==='/api/announcements'||url==='/api/announcements?focus='+id)return json({items:[{id,title:'Please confirm the new guidelines',body:'Review the guidelines.',
   audience:'all',revision:1,requires_ack:true,is_read:true,is_acknowledged:acknowledged,created_at:new Date().toISOString()}]});
  if(url==='/api/announcements/'+id+'/acknowledge'){acknowledged=true;return json({ok:true});}
 },{withContent:true,withHub:true});
 p.activate();
 p.client.state.tasks=[
  {id:'903',person_id:'1',title:'Blocked assignment',status:'current',due_date:'2026-12-01',blocked_at:'2026-11-30T12:00:00Z'},
  {id:'904',person_id:'1',title:'Declined assignment',status:'current',due_date:'2026-12-01',response_status:'cant_do'},
  ...p.client.state.tasks
 ];
 p.client.screen('admin');
 await p.w.TMCContent.refreshAnnouncementList(true);
 const priority=p.$('hubPriority'),action=p.$('hubPriorityAction');
 assert.equal(priority.hidden,false);
 assert.equal(p.$('hubPriorityTitle').textContent,'Needs attention');
 assert.ok(priority.compareDocumentPosition(p.$('hubGettingStarted'))&p.w.Node.DOCUMENT_POSITION_FOLLOWING);
 action.querySelector('[data-hub=announcement]').click();
 await turn();await turn();
 const button=p.$('announcementsList').querySelector('button.primary[data-ann-action=ack]');
 assert.equal(button.textContent,'Acknowledge');
 button.click();
 await turn();await turn();await turn();
 assert.equal(acknowledged,true);
 assert.equal(p.$('hubPriorityTitle').textContent,'Up next');
 const next=action.querySelector('[data-hub=task-workspace]');
 assert.equal(next.dataset.item,'101');
 next.click();await turn();
 assert.equal(p.w.location.pathname,'/assignments');
 assert.equal(p.w.location.hash,'#task-101');
 assert.equal(p.w.document.activeElement,p.$('assignment-101'));
 assert.equal(p.$('hubAssignmentDialog').open,false);
});

test('dashboard cards navigate to their sections and upcoming deadlines show only tasks due within a week',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/announcements')return json({items:[]});
  if(url==='/api/rules')return json({acknowledged:true});
  if(url==='/api/resources?scope=member')return json({configured:true,files:[]});
  if(url==='/api/resources/recent-count?scope=member')return json({configured:true,count:0});
 },{withContent:true});
 p.activate();
 const now=Date.now();
 p.client.state.tasks=[
  {id:'1',person_id:'1',title:'Past due',status:'current',due_at:new Date(now-3600_000).toISOString()},
  {id:'2',person_id:'1',title:'Due this week',status:'current',due_at:new Date(now+3600_000).toISOString()},
  {id:'3',person_id:'1',title:'Due later',status:'current',due_at:new Date(now+9*86400_000).toISOString()},
  {id:'4',person_id:'2',title:'Other member deadline',status:'current',due_at:new Date(now-3600_000).toISOString()},
  {id:'5',person_id:'1',title:'Completed assignment',status:'completed',due_at:new Date(now-3600_000).toISOString()},
  {id:'6',person_id:'2',title:'Other member upcoming deadline',status:'current',due_at:new Date(now+3600_000).toISOString()}
 ];
 p.client.render();p.w.TMCContent.onRender();
 assert.equal(p.$('dashboardCurrent').textContent,'3');
 assert.equal(p.$('dashboardUpcoming').textContent,'1');
 assert.match(p.$('dashboardNotice').textContent,/1 overdue task/);
 const cards=[...p.$('memberDashboard').querySelectorAll('.dashboard-grid button')];
 assert.deepEqual(cards.map(card=>card.id),[
  'dashboardCurrentCard','dashboardUpcomingCard','dashboardUnreadCard','dashboardNewFilesCard'
 ]);
 assert.ok(cards.every(card=>card.type==='button'));
 p.$('dashboardUpcomingCard').click();
 assert.equal(p.client.state.mineOnly,true);
 assert.equal(p.$('taskPageTitle').textContent,'Upcoming deadlines');
 assert.match(p.$('leaders').textContent,/Due this week/);
 assert.doesNotMatch(p.$('leaders').textContent,/Past due|Due later|Other member (?:upcoming )?deadline/);
 p.$('peopleSearch').value='Synthetic Member';
 p.$('peopleSearch').dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(p.client.state.upcomingOnly,false,'searching people clears the dashboard-only deadline filter');
 assert.equal(p.client.state.mineOnly,false);
 assert.match(p.$('leaders').textContent,/Other member deadline/);
 p.$('dashboardCurrentCard').click();
 assert.equal(p.$('taskPageTitle').textContent,'Assignments');
 assert.match(p.$('leaders').textContent,/Past due|Due later/);
 assert.doesNotMatch(p.$('leaders').textContent,/Other member deadline/);
 p.$('dashboardUnreadCard').click();await turn();
 assert.equal(p.$('announcementsDialog').open,true);
 p.$('announcementsDialog').close();
 p.$('dashboardNewFilesCard').click();await turn();
 assert.equal(p.$('resourcesDialog').open,true);
});

test('upcoming deadlines refresh when a task becomes overdue',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/announcements')return json({items:[]});
  if(url==='/api/rules')return json({acknowledged:true});
  if(url==='/api/resources/recent-count?scope=member')return json({configured:true,count:0});
 },{withContent:true});
 p.activate();
 const now=Date.now();
 p.client.state.tasks=[
  {id:'10',person_id:'1',title:'Due soon',status:'current',due_at:new Date(now+3600_000).toISOString()},
  {id:'11',person_id:'1',title:'Due much later',status:'current',due_at:new Date(now+9*86400_000).toISOString()}
 ];
 p.client.render();
 p.$('dashboardUpcomingCard').click();
 assert.match(p.$('leaders').textContent,/Due soon/);
 const originalNow=p.w.Date.now;
 p.w.Date.now=()=>now+7200_000;
 try{p.client.refreshDeadlines();}finally{p.w.Date.now=originalNow;}
 assert.doesNotMatch(p.$('leaders').textContent,/Due soon|Due much later/);
 assert.match(p.$('leaders').textContent,/No deadlines in the next 7 days/);
});

test('background refresh recalculates dashboard time windows',async t=>{
 let data;
 const p=await portal(t,url=>url==='/api/overview?active=1'?json(data):undefined,{withContent:true});
 p.activate();
 const now=Date.now();
 p.client.state.tasks=[
  {id:'91',person_id:'1',title:'Due shortly',status:'current',due_at:new Date(now+60_000).toISOString()},
  {id:'92',person_id:'1',title:'Entering the next week',status:'current',due_at:new Date(now+7*86400_000+60_000).toISOString()}
 ];
 p.client.render();p.w.TMCContent.onRender();
 assert.equal(p.$('dashboardUpcoming').textContent,'1');
 assert.doesNotMatch(p.$('dashboardNotice').textContent,/overdue/);
 data=JSON.parse(JSON.stringify({people:p.client.state.people,tasks:p.client.state.tasks,ranks:p.client.state.ranks}));
 const originalNow=p.w.Date.now;
 p.w.Date.now=()=>now+120_000;
 try{await p.client.reload({background:true});}finally{p.w.Date.now=originalNow;}
 assert.equal(p.$('dashboardUpcoming').textContent,'1','rolling week includes the newly qualifying task');
 assert.match(p.$('dashboardNotice').textContent,/1 overdue task/);
});

test('dashboard gets a complete file count independently of the resource folder listing',async t=>{
 let finishResources;
 const pending=new Promise(resolve=>{finishResources=resolve;});
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return pending;
  if(url==='/api/resources/recent-count?scope=member')return json({configured:true,count:43});
  if(url==='/api/announcements')return json({items:[]});
  if(url==='/api/rules')return json({acknowledged:true,version:'1'});
 },{withContent:true});
 p.activate();await turn();await turn();
 assert.equal(p.$('dashboardNewFiles').textContent,'43');
 p.$('shortcutResources').click();await turn();
 assert.equal(p.requests.filter(x=>x.url==='/api/resources?scope=member').length,1);
 finishResources(json({configured:true,files:[{id:'1saPzq4v1GdKX6T23bYT',name:'Folder',
  mimeType:'application/vnd.google-apps.folder',createdTime:new Date().toISOString()}],canManage:true}));
 await turn();await turn();await turn();
 assert.match(p.$('resourcesList').textContent,/Folder/);
 assert.equal(p.$('dashboardNewFiles').textContent,'43',
  'root category folders must not overwrite the total from their descendants');
 p.$('resourcesRefresh').click();await turn();await turn();
 assert.equal(p.requests.filter(x=>x.url==='/api/resources?scope=member').length,2);
});
test('member video uploads use the server limit and refresh shared resources',async t=>{
 const limit=40*1024**2;
 const p=await portal(t,(url,options)=>{
  if(url!=='/api/resources?scope=member')return;
  if(options.method==='POST')return json({file:{id:'new_video_file_12345',name:'clip.mov'}},201);
  return json({configured:true,canManage:false,files:[],upload:{maxBytes:limit,videoOnly:true}});
 });
 p.activate();
 Object.assign(p.client.state,{stage:'member',admin:false,gateType:'other'});
 p.client.screen('member');
 p.$('shortcutResources').click();await turn();await turn();
 assert.equal(p.$('resourcesUploadPanel').classList.contains('hidden'),false);
 assert.equal(p.$('resourcesUploadLabel').textContent,'Upload a video (40 MB max)');
 assert.equal(p.$('resourcesUploadPanel').open,false);p.$('resourcesUploadPanel').open=true;
 assert.equal(p.$('resourcesFile').accept,'.mp4,.webm,.mov');
 const input=p.$('resourcesFile'),posts=()=>p.requests.filter(r=>r.options.method==='POST');
 Object.defineProperty(input,'files',{configurable:true,value:[{name:'big.mov',size:limit+1}]});
 p.$('resourcesUpload').click();
 assert.match(p.$('resourcesMessage').textContent,/up to 40 MB/);
 assert.equal(posts().length,0);
 const file=new p.w.File(['synthetic video'],'clip.mov',{type:'video/quicktime'});
 Object.defineProperty(input,'files',{value:[file]});
 p.$('resourcesUpload').click();await turn();await turn();
 assert.equal(posts().length,1);
 assert.equal(posts()[0].options.body,file);
 assert.equal(posts()[0].options.headers['X-Resource-Name'],'clip.mov');
 assert.equal(p.$('resourcesMessage').textContent,'Uploaded clip.mov.');
 assert.equal(p.$('resourcesUploadPanel').open,false);
 assert.equal(p.requests.filter(r=>r.url==='/api/resources?scope=member'&&!r.options.method).length,2);
});

test('resource folders open nested files, preserve navigation, and reset when scope changes',async t=>{
 const folder='1TnC38wNAd8PPkn9eXYz';
 const file='1saPzq4v1GdKX6T23bYT';
 const root={configured:true,canManage:true,path:[{id:'1lFHOZEj-lpi_Eg4CE0KVRD_dB-TJ5i39',name:'Resources'}],
  files:[{id:folder,name:'Promotions',mimeType:'application/vnd.google-apps.folder'},
   {id:file,name:'Handbook.pdf',mimeType:'application/pdf'}]};
 const nested={configured:true,canManage:true,path:[...root.path,{id:folder,name:'Promotions'}],
  files:[{id:file,name:'Flyer.pdf',mimeType:'application/pdf'}]};
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json(root);
  if(url==='/api/resources?scope=member&folder='+folder)return json(nested);
  if(url==='/api/resources?scope=admin')return json({configured:true,canManage:true,files:[],path:[]});
 });
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 assert.equal(p.$('resourcesScope').classList.contains('hidden'),false);
 const folderCard=[...p.$('resourcesList').querySelectorAll('article')].find(el=>el.textContent.includes('Promotions'));
 assert.ok(folderCard);
 assert.equal(folderCard.querySelector('a[download]'),null,'Folders must not be downloaded as files');
 assert.equal(folderCard.querySelector('[data-resource-preview]'),null,'Folders must not open the file preview');
 assert.equal(folderCard.querySelector('.resource-actions [data-resource-open]'),null);
 assert.equal(folderCard.querySelectorAll('.resource-actions [data-resource-action]').length,2,'Admin folder management remains available');
 assert.equal(folderCard.querySelectorAll('button[data-resource-open]').length,1);
 p.$('resourcesUploadPanel').open=true;
 folderCard.querySelector('button[data-resource-open]').click();await turn();await turn();
 assert.equal(p.$('resourcesUploadPanel').open,false);
 assert.match(p.$('resourcesList').textContent,/Flyer.pdf/);
 assert.equal(p.$('resourcesList').querySelectorAll('a[download]').length,1);
 assert.equal(p.$('resourcesPath').querySelectorAll('button').length,2);
 const current=p.$('resourcesPath').querySelector('[aria-current=location]');
 assert.equal(current.disabled,true);
 assert.equal(current.hasAttribute('data-resource-folder'),false);
 const requestCount=p.requests.length;current.click();await turn();assert.equal(p.requests.length,requestCount);
 assert.equal(p.$('resourcesPath').querySelector('button[data-resource-folder]').disabled,false);
 const uploaded=p.$('resourcesList').querySelector('a[download]');
 assert.match(uploaded.href,/scope=member/);assert.equal(uploaded.textContent,'Download');
 p.$('resourcesPath').querySelector('[data-resource-folder=""]').click();await turn();await turn();
 assert.match(p.$('resourcesList').textContent,/Handbook.pdf/);
 assert.equal(p.$('resourcesPath').querySelectorAll('button').length,1);
 assert.equal(p.$('resourcesPath').querySelector('[aria-current=location]').textContent,'Shared resources');
 assert.equal(p.$('resourcesPath').querySelector('[aria-current=location]').disabled,true);
 p.$('resourcesList').querySelector('[data-resource-open]').click();await turn();await turn();
 p.$('resourcesUploadPanel').open=true;
 p.$('resourcesScope').value='admin';p.$('resourcesScope').dispatchEvent(new p.w.Event('change'));
 await turn();await turn();
 assert.equal(p.$('resourcesUploadPanel').open,false);
 assert.equal(p.$('resourcesPath').querySelectorAll('button').length,1);
 assert.equal(p.$('resourcesPath').querySelector('[aria-current=location]').textContent,'Admin-only resources');
 assert.equal(p.$('resourcesPath').querySelector('[aria-current=location]').disabled,true);
 assert.ok(!p.requests.some(request=>request.url==='/api/resources?scope=admin&folder='+folder));
});

test('member folders remain accessible without file or management actions',async t=>{
 const folder='1TnC38wNAd8PPkn9eXYz';
 const root={configured:true,canManage:false,files:[{id:folder,name:'Folder',mimeType:'application/vnd.google-apps.folder'}]};
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json(root);
  if(url==='/api/resources?scope=member&folder='+folder)return json({configured:true,canManage:false,files:[]});
 });
 p.activate();Object.assign(p.client.state,{stage:'member',admin:false,gateType:'other'});p.client.screen('member');
 p.$('shortcutResources').click();await turn();await turn();
 const card=p.$('resourcesList').querySelector('article');
 assert.ok(card);assert.equal(card.querySelectorAll('button[data-resource-action],a[download],[data-hub="favorite"]').length,0);
 assert.equal(card.querySelector('.resource-title').textContent,'Folder');
 assert.equal(card.querySelectorAll('button[data-resource-open]').length,1);
 card.querySelector('.resource-thumbnail-button[data-resource-open]').click();await turn();await turn();
 assert.ok(p.requests.some(r=>r.url==='/api/resources?scope=member&folder='+folder));
});

test('Resources show visual thumbnails and preview images, PDFs, and Office thumbnails securely',async t=>{
 const items=[
  {id:'1saPzq4v1GdKX6T23bYT',name:'Fundraising Flyer.png',mimeType:'image/png',hasThumbnail:true,size:1048},
  {id:'1TnC38wNAd8PPkn9eXYz',name:'Newsletter.pdf',mimeType:'application/pdf',hasThumbnail:true,size:2056},
  {id:'18cf67M28ph2QdkJ99L',name:'Recruitment Plan.docx',
   mimeType:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',hasThumbnail:true}
 ];
 const p=await portal(t,url=>url==='/api/resources?scope=member'?
  json({configured:true,files:items,canManage:true}):undefined);
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 assert.equal(p.$('resourcesList').querySelectorAll('article.resource-row').length,3);
 const search=p.$('resourcesSearch');search.value='Newsletter';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(p.$('resourcesList').querySelectorAll('.resource-row:not([hidden])').length,1);
 p.$('clearResourcesSearch').click();assert.equal(search.value,'');assert.equal(p.w.document.activeElement,search);
 assert.equal(p.$('resourcesList').querySelectorAll('.resource-row:not([hidden])').length,3);
 assert.equal(p.$('resourcesList').querySelectorAll('img.resource-thumbnail[loading="lazy"]').length,3);
 assert.match(p.$('resourcesList').querySelector('img').getAttribute('src'),
  /^\/api\/resources\/1saPzq4v1GdKX6T23bYT\/thumbnail\?scope=member$/);
 assert.equal(p.$('resourcesList').querySelectorAll('a[download]').length,3);
 const thumb=p.$('resourcesList').querySelector('[data-resource-preview="1saPzq4v1GdKX6T23bYT"]');
 thumb.click();
 assert.equal(p.$('resourcePreviewDialog').open,true);
 assert.match(p.$('resourcePreviewHeading').textContent,/Fundraising Flyer/);
 assert.equal(p.$('resourcePreviewStage').querySelector('img').getAttribute('src'),
  '/api/resources/1saPzq4v1GdKX6T23bYT/preview?scope=member');
 assert.equal(p.$('resourcePreviewDownload').getAttribute('href'),
  '/api/resources/1saPzq4v1GdKX6T23bYT/file?scope=member');
 p.$('resourcePreviewDialog').close();
 assert.equal(p.$('resourcePreviewStage').children.length,0);
 p.$('resourcesList').querySelector('[data-resource-preview="1TnC38wNAd8PPkn9eXYz"]').click();
 assert.equal(p.$('resourcePreviewStage').querySelector('iframe').getAttribute('src'),
  '/api/resources/1TnC38wNAd8PPkn9eXYz/preview?scope=member');
 p.$('resourcePreviewDialog').close();
 p.$('resourcesList').querySelector('[data-resource-preview="18cf67M28ph2QdkJ99L"]').click();
 assert.equal(p.$('resourcePreviewStage').querySelector('img').getAttribute('src'),
  '/api/resources/18cf67M28ph2QdkJ99L/thumbnail?scope=member');
 assert.match(p.$('resourcePreviewMessage').textContent,/Thumbnail preview only/);
 p.client.screen('locked');
 assert.equal(p.$('resourcePreviewDialog').open,false);
 assert.equal(p.$('resourcePreviewStage').children.length,0);
});

test('resource search matches loaded files without requesting them again',async t=>{
 const p=await portal(t,url=>url==='/api/resources?scope=member'?json({configured:true,files:[
  {id:'1saPzq4v1GdKX6T23bYT',name:'Handbook.pdf',mimeType:'application/pdf',hasThumbnail:true},
  {id:'1TnC38wNAd8PPkn9eXYz',name:'Meeting.pdf',mimeType:'application/pdf',hasThumbnail:true}
 ]}):undefined);
 p.activate();p.$('shortcutResources').click();
 await turn();await turn();
 const visibleFiles=()=>[...p.$('resourcesList').querySelectorAll('article.resource-row:not([hidden])')]
  .map(card=>card.querySelector('.resource-title').textContent);
 const count=p.requests.filter(x=>x.url==='/api/resources?scope=member').length;
 const search=term=>{
  p.$('resourcesSearch').value=term;
  p.$('resourcesSearch').dispatchEvent(new p.w.Event('input',{bubbles:true}));
 };
 search('hand');
 assert.deepEqual(visibleFiles(),['Handbook.pdf']);
 search('MEET');
 assert.deepEqual(visibleFiles(),['Meeting.pdf']);
 search('unmatched');
 assert.deepEqual(visibleFiles(),[]);
 assert.equal(p.$('resourcesList').querySelector('.resource-search-empty').hidden,false);
 search('');
 assert.deepEqual(visibleFiles(),['Handbook.pdf','Meeting.pdf']);
 assert.equal(p.$('resourcesList').querySelector('.resource-search-empty').hidden,true);
 assert.equal(p.requests.filter(x=>x.url==='/api/resources?scope=member').length,count);
 p.$('resourcesRefresh').click();await turn();await turn();
 assert.equal(p.requests.filter(x=>x.url==='/api/resources?scope=member').length,count+1);
});


test('hidden member directory filters cannot reveal another profile',async t=>{
 const p=await portal(t);
 Object.assign(p.client.state,{personId:'1',personName:'Current Member',gateType:'other',
  people:[{id:'1',name:'Current Member',portal_type:'other'},{id:'2',name:'Renée Silva',portal_type:'other'}]});
 p.client.screen('member');
 const names=()=>[...p.$('leaders').querySelectorAll('.person h2')].map(h=>h.textContent.trim());
 assert.deepEqual(names(),['Current Member You']);
 const search=p.$('peopleSearch'),requests=p.requests.length;
 search.focus();search.value='  RENEE   sil  ';search.dispatchEvent(new p.w.Event('input'));
 assert.deepEqual(names(),[],'another member stays private even if a hidden search is invoked');
 assert.equal(p.client.state.mineOnly,true);
 assert.equal(p.requests.length,requests);
 search.value='';search.dispatchEvent(new p.w.Event('input'));
 assert.deepEqual(names(),['Current Member You']);
 await p.client.lockPortal();
 assert.equal(search.value,'');assert.deepEqual(names(),[]);
});

test('admin name search combines with the selected people group and My tasks still shows the owner',async t=>{
 const p=await portal(t);p.activate();
 p.client.state.people=[{id:'1',name:'Sam Leader',portal_type:'leadership'},
  {id:'2',name:'Sam Member',portal_type:'other'},{id:'3',name:'Third Member',portal_type:'other'}];
 p.client.render();
 const names=()=>[...p.$('leaders').querySelectorAll('.person h2')].map(h=>h.textContent.trim());
 const search=p.$('peopleSearch'),clear=p.$('clearPeopleSearch');
 assert.equal(clear.classList.contains('hidden'),true);
 search.value='sam';search.dispatchEvent(new p.w.Event('input'));
 assert.deepEqual(names(),['Sam Leader You','Sam Member']);
 assert.equal(clear.classList.contains('hidden'),false);
 clear.click();
 assert.equal(search.value,'');
 assert.equal(p.w.document.activeElement,search);
 assert.equal(clear.classList.contains('hidden'),true);
 assert.deepEqual(names(),['Sam Leader You','Sam Member','Third Member']);
 search.value='sam';search.dispatchEvent(new p.w.Event('input'));
 const group=p.$('areaFilter');group.value='other';group.dispatchEvent(new p.w.Event('change'));
 assert.deepEqual(names(),['Sam Member']);
 p.$('mineFilter').click();assert.deepEqual(names(),['Sam Leader You']);
 p.$('teamFilter').click();assert.deepEqual(names(),['Sam Member','Third Member']);
});

test('first-time member can activate account using a one-time code without an administrator assigning a password',async t=>{
 let submitted;
 const p=await portal(t,(url,opts)=>{
  if(url==='/api/activate'){
   submitted=JSON.parse(opts.body);
   if(submitted.code!=='123456')return json({error:'Invalid activation code.'},401);
   return json({ok:true,admin:false,personId:'2',personName:'New Member',gateType:'other'});
  }
  if(url==='/api/overview?active=1')return json({ranks:[],people:[{id:'2',name:'New Member',roles:[],portal_type:'other'}],tasks:[]});
  return undefined;
 },{initialUrl:'https://portal.example/?ref=abcdef23'});
 p.client.state.gateType='other';
 p.client.screen('identity');typeSignInName(p,'New Member');p.$('showActivation').click();
 assert.equal(p.client.state.stage,'activation');
 assert.equal(p.$('activationReferral').value,'ABCDEF23');
 assert.equal(p.$('activationReferral').required,false);
 assert.equal(p.$('activationFullName').value,'New Member');
 p.$('activationCode').value='000000';
 p.$('activationPassword').value='PASSWORD_ONE';
 p.$('activationConfirm').value='PASSWORD_DIFFERENT';
 p.$('activationForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();
 assert.ok(p.$('activationError').textContent.includes('do not match'));
 assert.equal(p.requests.some(x=>x.url==='/api/activate'),false);
 p.$('activationConfirm').value='PASSWORD_ONE';
 p.$('activationForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.equal(p.client.state.stage,'activation');
 assert.match(p.$('activationError').textContent,/Invalid activation code/);
 p.$('activationCode').value='123456';
 p.$('activationForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();await turn();await turn();
 assert.equal(p.client.state.stage,'member');
 assert.equal(p.client.state.mineOnly,true);
 assert.equal(p.requests.filter(x=>x.url==='/api/activate').length,2);
 assert.equal(submitted.entry_type,'other');
 assert.equal(submitted.referral_code,'ABCDEF23');
 assert.equal(new URL(p.w.location.href).searchParams.has('ref'),false);
 assert.equal(p.$('activationReferral').value,'');
 assert.equal(p.$('activationPassword').value,'');
});

test('admin can issue activation code and deactivate member without deleting profile',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/people/2/activation')return json({code:'A'.repeat(32),expiresAt:new Date().toISOString()});
  if(url==='/api/people/2/active')return json({ok:true,active:false});
  if(url==='/api/overview?active=1')return json({ranks:['President'],people:[
   {id:'1',name:'Synthetic Admin',roles:['President'],has_password:true,is_active:true},
   {id:'2',name:'New Member',roles:[],has_password:false,is_active:false}],
   tasks:[]});
  return undefined;
 });
 p.activate();p.client.state.people[1].has_password=false;p.client.state.people[1].is_active=true;
 p.client.render();
 p.client.openPerson(p.client.state.people[1]);
 assert.equal(p.$('issueActivation').classList.contains('hidden'),false);
 p.$('issueActivation').click();await turn();await turn();
 assert.equal(p.$('activationIssuedCode').textContent,'A'.repeat(32));
 p.w.confirm=()=>true;
 p.$('personActiveToggle').click();await turn();await turn();await turn();
 assert.ok(p.$('leaders').textContent.includes('Inactive'));
});


test('resource activity coalesces overlapping pages and refreshes after a mutation',async t=>{
 const pending=[];
 const p=await portal(t,url=>{
  if(url.startsWith('/api/resources/activity'))return new Promise(resolve=>pending.push({url,resolve}));
 });
 p.activate();
 p.$('resourcesDialog').showModal();
 const entry=(id,subject)=>({id,actor_name:'Test Admin',action:'resource_added',subject,created_at:'2026-11-15T12:00:00Z'});
 const first=p.client.loadResourceActivity();
 await p.client.loadResourceActivity();
 assert.equal(pending.length,1,'Duplicate initial history requests must share the same in-flight read');
 assert.equal(p.$('resourcesHistoryMore').disabled,true);
 pending.shift().resolve(json({items:[entry('10','First file')],nextCursor:'10'}));
 await first;
 assert.equal(p.$('resourcesHistoryMore').disabled,false);
 assert.equal(p.$('resourcesHistoryList').querySelectorAll('.resources-history-item').length,1);

 const more=p.client.loadResourceActivity(true);
 await p.client.loadResourceActivity(true);
 assert.equal(pending.length,1,'Repeated pagination clicks must not request or append the same page twice');
 assert.ok(pending[0].url.includes('before=10'));
 pending.shift().resolve(json({items:[entry('9','Second file')],nextCursor:null}));
 await more;
 assert.equal(p.$('resourcesHistoryList').querySelectorAll('.resources-history-item').length,2);

 const stale=p.client.loadResourceActivity();
 await p.client.loadResourceActivity(false,true);
 assert.equal(pending.length,1,'A mutation during an outstanding request should queue a refresh, not overlap requests');
 pending.shift().resolve(json({items:[entry('10','Stale file')],nextCursor:'10'}));
 await stale;
 await turn();
 assert.equal(pending.length,1,'Exactly one follow-up refresh should run after a mutation');
 pending.shift().resolve(json({items:[entry('11','Updated file')],nextCursor:null}));
 await turn();await turn();
 const entries=[...p.$('resourcesHistoryList').querySelectorAll('.resources-history-item')];
 assert.equal(entries.length,1,'Queued refresh should replace stale activity rather than duplicate it');
 assert.ok(entries[0].textContent.includes('Updated file'));
});


test('announcement refreshes share in-flight reads and discard stale results',async t=>{
 const announcementReplies=[],rulesReplies=[];
 const p=await portal(t,url=>{
  if(url==='/api/announcements')return new Promise(resolve=>announcementReplies.push(resolve));
  if(url==='/api/rules')return new Promise(resolve=>rulesReplies.push(resolve));
  if(url==='/api/resources?scope=member')return json({configured:false,files:[]});
 },{withContent:true});
 p.activate();
 assert.equal(announcementReplies.length,1);
 assert.equal(rulesReplies.length,1);
 p.$('shortcutUpdates').click();
 p.$('shortcutUpdates').click();
 assert.equal(announcementReplies.length,1,'Opening the dialog during dashboard loading must share the announcement request');
 assert.equal(rulesReplies.length,1,'Opening the dialog must share the member-rules request');

 p.$('announcementsRefresh').click();
 assert.equal(announcementReplies.length,2);
 assert.equal(rulesReplies.length,2);
 const item=(title)=>({
  id:'15',title,body:'Text',audience:'all',requires_ack:false,pinned:false,
  is_read:false,is_acknowledged:false,created_at:'2026-11-15T12:00:00Z'
 });
 announcementReplies[1](json({items:[item('Newest announcement')]}));
 rulesReplies[1](json({acknowledged:true}));
 await turn();await turn();
 assert.ok(p.$('announcementsList').textContent.includes('Newest announcement'));
 assert.equal(p.$('rulesStatus').textContent,'Acknowledged for current version');
 announcementReplies[0](json({items:[item('Outdated announcement')]}));
 rulesReplies[0](json({acknowledged:false}));
 await turn();await turn();
 assert.ok(p.$('announcementsList').textContent.includes('Newest announcement'),
  'An older response must not replace the manually refreshed announcement');
 assert.ok(!p.$('announcementsList').textContent.includes('Outdated announcement'));
 assert.equal(p.$('rulesStatus').textContent,'Acknowledged for current version',
  'An older rules response must not undo a fresh acknowledgment status');

 // Coalescing is only in-flight; subsequent openings must still check the server.
 p.$('shortcutUpdates').click();
 assert.equal(announcementReplies.length,3);
 assert.equal(rulesReplies.length,3);
 announcementReplies[2](json({items:[item('Newest announcement')]}));
 rulesReplies[2](json({acknowledged:true}));
 await turn();await turn();
});

test('a changed announcement count refreshes the list past an older in-flight request',async t=>{
 const replies=[];
 let unread=0;
 const p=await portal(t,url=>{
  if(url==='/api/announcements')return new Promise(resolve=>replies.push(resolve));
  if(url==='/api/notifications')return json({notifications:[],unread_count:unread,announcement_unread:unread});
  if(url==='/api/rules')return json({acknowledged:true});
  if(url==='/api/resources?scope=member')return json({configured:false,files:[]});
 },{withContent:true,withHub:true});
 const item={id:'15',title:'Original text',body:'Text',audience:'all',requires_ack:false,pinned:false,
  revision:1,is_read:true,is_acknowledged:false,created_at:'2026-11-15T12:00:00Z'};
 p.activate();
 await p.client.refreshNotifications({force:true});
 assert.equal(replies.length,1);
 unread=1;
 await p.client.refreshNotifications({force:true});
 assert.equal(replies.length,2);
 replies[1](json({items:[{...item,id:'16',title:'New announcement',is_read:false},{...item,title:'Edited text',revision:2}]}));
 await turn();await turn();
 replies[0](json({items:[item]}));
 await turn();await turn();
 assert.match(p.$('announcementsList').textContent,/Edited text/);
 assert.equal(p.$('dashboardUnread').textContent,'1');
 assert.match(p.$('notificationsPanel').textContent,/New announcement/);
 assert.equal(p.$('announcement-15').querySelector('[data-ann-action="read"]'),null);
});



test('switching acknowledgment reports cannot display a stale response',async t=>{
 const responses=[];
 const p=await portal(t,url=>{
  if(url.includes('/acknowledgments'))return new Promise(resolve=>responses.push({url,resolve}));
  if(url==='/api/announcements')return json({items:['10','11','12'].map(id=>({id,title:'Announcement '+id,body:'Text',audience:'all',requires_ack:true,pinned:false,is_read:true,is_acknowledged:false,created_at:'2026-11-15T12:00:00Z'}))});
  if(url==='/api/rules')return json({acknowledged:true});
  if(url==='/api/resources?scope=member')return json({configured:false,files:[]});
 },{withContent:true});
 p.activate();p.$('shortcutUpdates').click();await turn();await turn();
 const report=id=>p.$('announcement-'+id).querySelector('[data-ann-action=report]').click();
 report('10');report('11');
 assert.equal(responses.length,2);
 responses[1].resolve(json({title:'Current report',people:[{name:'Current member',portal_type:'leadership',acknowledged_at:null}]}));
 await turn();await turn();
 assert.equal(p.$('acknowledgmentsReportHeading').textContent,'Current report');
 responses[0].resolve(json({title:'Outdated report',people:[{name:'Old member',portal_type:'leadership',acknowledged_at:null}]}));
 await turn();await turn();
 assert.equal(p.$('acknowledgmentsReportHeading').textContent,'Current report');
 assert.ok(p.$('acknowledgmentsReportContent').textContent.includes('Current member'));
 assert.ok(!p.$('acknowledgmentsReportContent').textContent.includes('Old member'));

 p.$('rulesReview').click();
 p.$('acknowledgmentsClose').click();
 responses[2].resolve(json({title:'Closed report',people:[{name:'Hidden member',portal_type:'other',acknowledged_at:null}]}));
 await turn();await turn();
 assert.equal(p.$('acknowledgmentsReport').classList.contains('hidden'),true);
 assert.equal(p.$('acknowledgmentsReportContent').textContent,'');
 report('12');
 p.$('announcementsDialog').close();
 responses[3].resolve(json({title:'Dialog closed',people:[{name:'Another member',portal_type:'other',acknowledged_at:null}]}));
 await turn();await turn();
 assert.equal(p.$('acknowledgmentsReportContent').textContent,'');
});

test('reopened resource history discards stale responses from the closed dialog',async t=>{
 const responses=[];
 const p=await portal(t,url=>{
  if(url.startsWith('/api/resources/activity'))return new Promise(resolve=>responses.push(resolve));
  if(url==='/api/resources?scope=member')return json({configured:false,files:[]});
 });
 p.activate();
 p.$('resourcesDialog').showModal();
 const oldRequest=p.client.loadResourceActivity();
 assert.equal(responses.length,1);
 p.$('resourcesDialog').close();
 p.$('resourcesDialog').showModal();
 const newRequest=p.client.loadResourceActivity();
 assert.equal(responses.length,2,'Reopening must not reuse the in-flight history request from a closed dialog');
 const entry=(id,subject)=>({id,actor_name:'Admin',action:'resource_added',subject,created_at:'2026-11-15T12:00:00Z'});
 responses[1](json({items:[entry('12','New activity')],nextCursor:null}));
 await newRequest;
 responses[0](json({items:[entry('11','Old activity')],nextCursor:null}));
 await oldRequest;
 assert.ok(p.$('resourcesHistoryList').textContent.includes('New activity'));
 assert.ok(!p.$('resourcesHistoryList').textContent.includes('Old activity'));
 assert.equal(p.$('resourcesHistoryList').querySelectorAll('.resources-history-item').length,1);
 assert.equal(p.$('resourcesHistoryMore').disabled,false);
});

test('image resources load a private preview even when Drive lists no thumbnail',async t=>{
 const id='1saPzq4v1GdKX6T23bYT';
 const p=await portal(t,url=>url==='/api/resources?scope=member'?
  json({configured:true,files:[{id,name:'Coalition graphic.png',mimeType:'image/png',
   size:1250000,hasThumbnail:false}]}):undefined);
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 const thumbnail=p.$('resourcesList').querySelector('img.resource-thumbnail');
 assert.ok(thumbnail,'Image files should request a preview regardless of Drive hasThumbnail flag');
 assert.equal(thumbnail.getAttribute('src'),'/api/resources/'+id+'/thumbnail?scope=member');
 p.$('resourcesList').querySelector('[data-resource-preview]').click();
 assert.equal(p.$('resourcePreviewDialog').open,true);
 assert.equal(p.$('resourcePreviewStage').querySelector('img').getAttribute('src'),
  '/api/resources/'+id+'/preview?scope=member');
});


test('PDF resources without Google thumbnail metadata render actual first-page previews',async t=>{
 const id='1saPzq4v1GdKX6T23bYT';
 const p=await portal(t,url=>url==='/api/resources?scope=member'?json({configured:true,files:[
  {id,name:'Member brochure.pdf',mimeType:'application/pdf',hasThumbnail:false,size:200000}
 ]}):undefined);
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 const card=p.$('resourcesList').querySelector('.resource-row');
 const frame=card.querySelector('iframe.resource-thumbnail-frame');
 assert.ok(frame,'PDF should embed a real page preview rather than only an icon');
 assert.match(frame.getAttribute('src'),/^\/api\/resources\/1saPzq4v1GdKX6T23bYT\/preview\?scope=member#toolbar=0/);
 assert.equal(frame.getAttribute('loading'),'lazy');
 assert.equal(frame.getAttribute('tabindex'),'-1');
 assert.equal(frame.closest('button'),null,'PDF frame must not be nested inside an interactive button');
 assert.ok(card.querySelector('button.resource-thumbnail-button[aria-label]'));
 card.querySelector('button.resource-thumbnail-button').click();
 assert.equal(p.$('resourcePreviewDialog').open,true);
 assert.equal(p.$('resourcePreviewStage').querySelector('iframe.resource-preview-frame').getAttribute('src'),
  '/api/resources/'+id+'/preview?scope=member');
});

test('failed thumbnails retry images directly and render PDF first pages instead of silently showing icons',async t=>{
 const images=[
  {id:'1saPzq4v1GdKX6T23bYT',name:'Poster.png',mimeType:'image/png',hasThumbnail:true},
  {id:'1TnC38wNAd8PPkn9eXYz',name:'Handbook.pdf',mimeType:'application/pdf',hasThumbnail:true}
 ];
 const p=await portal(t,url=>url==='/api/resources?scope=member'?
  json({configured:true,files:images}):undefined);
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 const cards=[...p.$('resourcesList').querySelectorAll('.resource-row')];
 const image=cards[0].querySelector('img.resource-thumbnail');
 image.dispatchEvent(new p.w.Event('error'));
 assert.equal(image.getAttribute('src'),
  '/api/resources/1saPzq4v1GdKX6T23bYT/preview?scope=member');
 assert.equal(image.dataset.triedOriginal,'true');
 image.dispatchEvent(new p.w.Event('error'));
 assert.equal(cards[0].querySelector('img.resource-thumbnail'),null);
 assert.match(cards[0].textContent,/Preview unavailable/);
 const pdf=cards[1].querySelector('img.resource-thumbnail');
 pdf.dispatchEvent(new p.w.Event('error'));
 assert.equal(cards[1].querySelector('img.resource-thumbnail'),null);
 assert.ok(cards[1].querySelector('iframe.resource-thumbnail-frame'));
 assert.ok(cards[1].querySelector('button.resource-thumbnail-button'));
});

test('large private videos use separate playback and direct-download URLs',async t=>{
 const id='1saPzq4v1GdKX6T23bYT',files=[{id,name:'Meeting.mp4',mimeType:'video/mp4',size:1073741824,hasThumbnail:true}];
 const ticketPath='/api/resources/'+id+'/video-ticket?scope=member';
 const watchUrl='https://video.example.workers.dev/video/'+id+'?mode=watch&ticket=watch-test';
 const downloadUrl='https://video.example.workers.dev/video/'+id+'?mode=download&ticket=download-test';
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files,canManage:false});
  if(url.startsWith(ticketPath))return json({watchUrl,downloadUrl,expiresAt:Date.now()+60000});
 });
 p.activate();
 p.$('shortcutResources').click();await turn();await turn();
 const item=p.$('resourcesList').querySelector('.resource-row');
 assert.match(item.textContent,/Meeting.mp4/);
 assert.match(item.textContent,/1024.0 MB/);
 assert.equal(item.querySelector('a[download]'),null,'large videos bypass the legacy 50 MB endpoint');
 const download=item.querySelector('button[data-resource-download]');
 assert.equal(download.getAttribute('aria-label'),'Download');assert.equal(download.textContent,'Download');
 item.querySelector('[data-resource-preview]').click();await turn();await turn();
 const video=p.$('resourcePreviewStage').querySelector('video');
 assert.ok(video,'a native HTML5 video player should appear');
 assert.equal(video.src,watchUrl);
 assert.equal(video.controls,true);
 assert.equal(video.preload,'metadata');
 assert.equal(video.playsInline,true);
 assert.equal(p.$('resourcePreviewDownload').href,downloadUrl);assert.equal(p.$('resourcePreviewDownload').textContent,'Download');
 let paused=0,released=0;
 video.pause=()=>{paused++;};video.load=()=>{released++;};
 p.$('resourcePreviewDialog').close();
 assert.equal(paused,1);
 assert.equal(released,1);
 assert.equal(video.getAttribute('src'),null,'closing the player releases its media source');
 let downloaded=null;
 p.w.HTMLAnchorElement.prototype.click=function(){downloaded=this.href;};
 item.querySelector('button[data-resource-download]').click();
 await turn();await turn();
 assert.equal(downloaded,downloadUrl);
 const viewRequests=p.requests.filter(x=>x.url.startsWith(ticketPath));
 assert.equal(viewRequests.length,2);
 for(const request of viewRequests)assert.match(new URL(request.url,'https://portal.example').searchParams.get('view'),/^[a-f0-9-]{12,64}$/i);
 assert.notEqual(new URL(viewRequests[0].url,'https://portal.example').searchParams.get('view'),new URL(viewRequests[1].url,'https://portal.example').searchParams.get('view'));
 p.client.screen('locked');
 assert.equal(p.$('resourcePreviewStage').querySelector('video'),null);
 assert.equal(p.$('resourcesList').querySelector('video'),null);
});

test('a video with audio-only metadata switches to the compatible copy and keeps the original download',async t=>{
 const id='1saPzq4v1GdKX6T23bYT',ticketPath='/api/resources/'+id+'/video-ticket?scope=member';
 const preparePath='/api/resources/'+id+'/video-compatible?scope=member';
 const original='https://video.example/video/original',compatible='https://video.example/video/compatible';
 const downloadUrl='https://video.example/video/original-download';
 const p=await portal(t,(url,options)=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files:[{id,name:'Recording.mp4',mimeType:'video/mp4',size:1024**3,hasThumbnail:false}]});
  if(url.startsWith(ticketPath)||url===preparePath){
   if(url===preparePath)assert.equal(options.method,'POST');
   return json({watchUrl:url===preparePath?compatible:original,downloadUrl,expiresAt:Date.now()+60000});
  }
 });
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 const card=p.$('resourcesList').querySelector('.resource-row');
 const thumbnail=card.querySelector('img.resource-thumbnail');
 assert.equal(thumbnail.getAttribute('src'),'/api/resources/'+id+'/thumbnail?scope=member');
 thumbnail.dispatchEvent(new p.w.Event('error'));assert.match(card.textContent,/Play video/);
 card.querySelector('[data-resource-preview]').click();await turn();await turn();
 const video=p.$('resourcePreviewStage').querySelector('video');let pauses=0;video.load=()=>{};video.pause=()=>{pauses++;};video.play=()=>Promise.resolve();
 assert.equal(video.src,original);
 video.dispatchEvent(new p.w.Event('loadedmetadata'));await turn();await turn();
 assert.equal(pauses,1,'the audio-only source stops before preparation');
 assert.equal(video.src,compatible);
 assert.equal(p.$('resourcePreviewDownload').href,downloadUrl);
 Object.defineProperty(video,'videoWidth',{value:320});
 video.dispatchEvent(new p.w.Event('loadedmetadata'));await turn();
 assert.equal(p.requests.filter(request=>request.url===preparePath).length,1);
});

test('a high-bitrate video shows preparation without loading or playing the original',async t=>{
 const id='resource_video_high',base='/api/resources/'+id,original='https://video.example/original';
 const playback='https://video.example/playback',downloadUrl='https://video.example/download';
 let finishPreparation;
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files:[{id,name:'4K recording.mp4',mimeType:'video/mp4',size:46000000}]});
  if(url.startsWith(base+'/video-ticket?scope=member'))return json({watchUrl:original,downloadUrl,expiresAt:Date.now()+60000,prepareFirst:true});
  if(url===base+'/video-compatible?scope=member')return new Promise(resolve=>{finishPreparation=resolve;});
 });
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 p.$('resourcesList').querySelector('[data-resource-preview]').click();await turn();await turn();
 const stage=p.$('resourcePreviewStage'),video=stage.querySelector('video');
 assert.equal(video.getAttribute('src'),null);assert.ok(video.classList.contains('hidden'));
 assert.match(stage.textContent,/Preparing a playable version/);
 assert.equal(p.$('resourcePreviewDownload').href,downloadUrl);
 finishPreparation(json({watchUrl:playback,downloadUrl,expiresAt:Date.now()+60000}));await turn();await turn();
 assert.equal(video.src,playback);
 let playCalls=0;video.play=()=>{playCalls++;return Promise.resolve();};
 Object.defineProperty(video,'videoWidth',{value:1280});video.dispatchEvent(new p.w.Event('loadedmetadata'));
 assert.equal(video.classList.contains('hidden'),false);assert.equal(playCalls,1);
});

test('a failed Worker video automatically retries the signed-in portal stream',async t=>{
 const id='1saPzq4v1GdKX6T23bYT',ticketPath='/api/resources/'+id+'/video-ticket?scope=member';
 const watchUrl='https://video.example/video/original';
 const directWatchUrl='/api/resources/'+id+'/video-stream?scope=member&mode=watch';
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files:[{id,name:'Recording.mp4',mimeType:'video/mp4',size:128}]});
  if(url.startsWith(ticketPath))return json({watchUrl,directWatchUrl,downloadUrl:'https://video.example/download',expiresAt:Date.now()+60000});
 });
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 p.$('resourcesList').querySelector('[data-resource-preview]').click();await turn();await turn();
 const video=p.$('resourcePreviewStage').querySelector('video');video.load=()=>{};
 assert.equal(video.src,watchUrl);
 video.dispatchEvent(new p.w.Event('error'));
 assert.equal(video.src,'https://portal.example'+directWatchUrl);
 Object.defineProperty(video,'videoWidth',{value:320});
 video.dispatchEvent(new p.w.Event('loadedmetadata'));
 assert.equal(p.requests.some(request=>request.url.includes('/video-compatible')),false);
});

test('resource name and size sorts use every page and preserve search and cards',async t=>{
 const files=[
  {id:'resource_alpha',name:'Alpha report.pdf',mimeType:'application/pdf',size:60,hasThumbnail:true},
  {id:'resource_bravo',name:'Bravo report.pdf',mimeType:'application/pdf',size:300,hasThumbnail:true},
  {id:'resource_charlie',name:'Charlie report.pdf',mimeType:'application/pdf',size:10,hasThumbnail:true},
  {id:'resource_delta',name:'Delta folder',mimeType:'application/vnd.google-apps.folder',size:null}
 ];
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files:files.slice(0,2),nextPageToken:'second'});
  if(url==='/api/resources?scope=member&pageToken=second')return json({configured:true,files:files.slice(2),nextPageToken:null});
 });
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 const original=p.$('resourcesList').querySelector('img');
 const search=p.$('resourcesSearch'),sort=p.$('resourcesSort');
 const names=()=>[...p.$('resourcesList').querySelectorAll('.resource-row:not([hidden]) .resource-title')].map(b=>b.textContent);
 const change=order=>{sort.value=order;sort.dispatchEvent(new p.w.Event('change'));};
 search.value='report';search.dispatchEvent(new p.w.Event('input'));
 change('size-asc');await turn();await turn();
 assert.deepEqual(names(),['Charlie report.pdf','Alpha report.pdf','Bravo report.pdf']);
 assert.equal(p.$('resourcesList').querySelector("[data-resource-preview='resource_alpha']").closest('.resource-row').querySelector('img'),original);
 assert.equal(search.value,'report');
 search.value='';search.dispatchEvent(new p.w.Event('input'));
 change('size-desc');assert.deepEqual(names(),['Bravo report.pdf','Alpha report.pdf','Charlie report.pdf','Delta folder']);
 change('name-desc');assert.deepEqual(names(),['Delta folder','Charlie report.pdf','Bravo report.pdf','Alpha report.pdf']);
 change('name-asc');assert.deepEqual(names(),files.map(file=>file.name));
 assert.equal(p.requests.filter(r=>r.url.includes('pageToken=second')).length,1);
});

test('resources paginate beyond 100 items, deduplicate and retry failed pages',async t=>{
 const files=Array.from({length:100},(_,i)=>({id:'resource_file_'+i,name:'Guide '+i,mimeType:'application/pdf',hasThumbnail:true}));
 let resolveMore,attempts=0;
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files:[...files,files[0]],nextPageToken:'page-two'});
  if(url==='/api/resources?scope=member&pageToken=page-two')return new Promise(resolve=>{resolveMore=resolve;});
  if(url==='/api/resources?scope=member&pageToken=page-three')return ++attempts===1?json({error:'Try again'},503):json({configured:true,files:[],nextPageToken:null});
 });
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 assert.equal(p.$('resourcesList').querySelectorAll('.resource-row').length,100);
 assert.equal(p.$('resourcesMore').classList.contains('hidden'),false);

 p.$('resourcesSearch').value='Final file';p.$('resourcesSearch').dispatchEvent(new p.w.Event('input'));
 p.$('resourcesMore').click();p.$('resourcesMore').click();await turn();
 assert.equal(p.requests.filter(r=>r.url.includes('pageToken=page-two')).length,1);
 resolveMore(json({configured:true,files:[files[0],{id:'last_file_12345',name:'Final file',mimeType:'video/mp4',size:1073741824}],nextPageToken:'page-three'}));
 await turn();await turn();
 assert.equal(p.$('resourcesList').querySelectorAll('.resource-row').length,101);
 const visible=p.$('resourcesList').querySelectorAll('.resource-row:not([hidden])');
 assert.equal(visible.length,1);
 assert.match(visible[0].textContent,/Final file/);
 p.$('resourcesMore').click();await turn();await turn();
 assert.match(p.$('resourcesMessage').textContent,/Try again/);
 assert.equal(p.$('resourcesMore').disabled,false);
 p.$('resourcesMore').click();await turn();await turn();
 assert.equal(p.$('resourcesList').querySelectorAll('.resource-row').length,101);
 assert.equal(p.$('resourcesMore').classList.contains('hidden'),true);
 p.client.screen('locked');
 assert.equal(p.$('resourcesList').textContent,'');
});

test('a pending resource page cannot appear in a different folder or after logout',async t=>{
 let finish;
 const folder='nested_folder_12345';
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files:[{id:folder,name:'Folder',mimeType:'application/vnd.google-apps.folder'}],nextPageToken:'next'});
  if(url==='/api/resources?scope=member&pageToken=next')return new Promise(resolve=>{finish=resolve;});
  if(url==='/api/resources?scope=member&folder='+folder)return json({configured:true,files:[],path:[{id:folder,name:'Folder'}]});
 });
 p.activate();p.$('shortcutResources').click();await turn();await turn();
 p.$('resourcesMore').click();await turn();
 p.$('resourcesList').querySelector('[data-resource-open]').click();await turn();await turn();
 finish(json({configured:true,files:[{id:'stale_file_12345',name:'Old scope file'}]}));await turn();await turn();
 assert.equal(p.$('resourcesList').textContent.includes('Old scope file'),false);
 p.client.screen('locked');
 assert.equal(p.$('resourcesMore').classList.contains('hidden'),true);
});

test('late resource changes do not replace another folder or show its errors there',async t=>{
 const folder='nested_folder_12345',file='root_file_12345',nested='nested_file_12345';
 let finish,folderReads=0;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/resources/'+file+'?scope=member'&&options.method==='PATCH')return new Promise(resolve=>{finish=resolve;});
  if(url==='/api/resources?scope=member')return json({configured:true,files:[
   {id:folder,name:'Folder',mimeType:'application/vnd.google-apps.folder'},
   {id:file,name:'Root document',mimeType:'text/plain'}
  ]});
  if(url==='/api/resources?scope=member&folder='+folder){
   folderReads++;
   return json({configured:true,files:[{id:nested,name:'Nested document',mimeType:'text/plain'}]});
  }
 });
 p.activate();p.w.prompt=()=> 'Renamed document';
 for(const response of [json({error:'Rename unavailable.'},503),json({file:{id:file,name:'Renamed document'}})]){
  p.$('shortcutResources').click();await turn();await turn();
  p.$('resource-'+file).querySelector('[data-resource-action="rename"]').click();
  p.$('resource-'+folder).querySelector('[data-resource-open]').click();await turn();await turn();
  const card=p.$('resource-'+nested),reads=folderReads;
  assert.ok(card);
  finish(response);await turn();await turn();
  assert.equal(p.$('resourcesMessage').textContent,'');
  assert.equal(folderReads,reads);
  assert.equal(p.$('resource-'+nested),card);
 }
});

test('resource pagination rejects a loop across separate Show more clicks',async t=>{
 let retry=false;
 const file=(id,name)=>({id,name,mimeType:'application/pdf'});
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files:[file('initial_resource','First')],nextPageToken:'a'});
  if(url==='/api/resources?scope=member&pageToken=a')return json({configured:true,files:[file('second_resource','Second')],nextPageToken:'b'});
  if(url==='/api/resources?scope=member&pageToken=b')return json({
   configured:true,files:[file('final_resource','Final')],nextPageToken:retry?null:'a'
  });
 });
 p.activate();p.$('shortcutResources').click();await turn();
 const search=p.$('resourcesSearch');
 search.value='final';
 search.dispatchEvent(new p.w.Event('input'));
 assert.match(p.$('resourcesList').textContent,/No matches in loaded files/);
 p.$('resourcesMore').click();await turn();
 p.$('resourcesMore').click();await turn();
 assert.match(p.$('resourcesMessage').textContent,/incomplete page/);
 assert.equal(p.$('resource-final_resource'),null);
 retry=true;
 p.$('resourcesMore').click();await turn();
 assert.equal(p.$('resource-final_resource').hidden,false);
 assert.ok(p.$('resourcesMore').classList.contains('hidden'));
});

test('expired video previews renew seeks and download buttons request fresh links',async t=>{
 const id='1saPzq4v1GdKX6T23bYT',ticketPath='/api/resources/'+id+'/video-ticket?scope=member';
 let tickets=0,downloaded=null;
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')return json({configured:true,files:[{id,name:'Recording.mp4',mimeType:'video/mp4',size:1024**3}],canManage:false});
  if(url.startsWith(ticketPath)){
   tickets++;
   return json({
    watchUrl:'https://video.example/video/'+id+'?mode=watch&ticket=watch-'+tickets,
    downloadUrl:'https://video.example/video/'+id+'?mode=download&ticket=download-'+tickets,
    expiresAt:Date.now()+1000
   });
  }
 });
 p.activate();
 p.$('shortcutResources').click();await turn();await turn();
 p.$('resourcesList').querySelector('[data-resource-preview]').click();
 await turn();await turn();
 const video=p.$('resourcePreviewStage').querySelector('video');
 assert.ok(video);
 assert.equal(tickets,1);
 video.load=()=>{};
 video.dispatchEvent(new p.w.Event('seeking'));
 await turn();await turn();
 assert.equal(tickets,2);
 assert.match(video.src,/ticket=watch-2/);
 p.w.HTMLAnchorElement.prototype.click=function(){downloaded=this.href;};
 p.$('resourcePreviewDownload').dispatchEvent(new p.w.MouseEvent('click',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.equal(tickets,3);
 const views=p.requests.filter(x=>x.url.startsWith(ticketPath)).map(x=>new URL(x.url,'https://portal.example').searchParams.get('view'));
 assert.equal(views.length,3);
 assert.match(views[0],/^[a-f0-9-]{12,64}$/i);
 assert.ok(views.every(view=>view===views[0]));
 assert.match(downloaded,/ticket=download-3/);
 p.$('resourcePreviewDialog').close();
});

test('small videos retain the original download route when no Worker is configured',async t=>{
 const id='1saPzq4v1GdKX6T23bYT';
 const p=await portal(t,url=>{
  if(url==='/api/resources?scope=member')
   return json({configured:true,files:[{id,name:'Short.mp4',mimeType:'video/mp4',size:10*1024*1024}],canManage:false});
  if(url.startsWith('/api/resources/'+id+'/video-ticket?scope=member'))
   return json({error:'Video streaming is not configured yet.'},503);
 });
 p.activate();
 p.$('shortcutResources').click();await turn();await turn();
 const card=p.$('resourcesList').querySelector('.resource-row');
 assert.equal(card.querySelector('[data-resource-download]'),null);
 assert.equal(card.querySelector('a[download]').getAttribute('href'),'/api/resources/'+id+'/file?scope=member');
 card.querySelector('[data-resource-preview]').click();
 await turn();await turn();
 assert.equal(p.$('resourcePreviewDownload').getAttribute('href'),'/api/resources/'+id+'/file?scope=member');
 assert.equal(p.$('resourcePreviewDownload').dataset.videoId,undefined);
 assert.match(p.$('resourcePreviewMessage').textContent,/download this file/);
});

test('dashboard refreshes the server count when the resource directory is refreshed',async t=>{
 let count=2;
 const p=await portal(t,url=>{
  if(url==='/api/resources/recent-count?scope=member')return json({configured:true,count});
  if(url==='/api/resources?scope=member')return json({configured:true,canManage:true,
   files:[{id:'folder_resources_12345',name:'Graphics',mimeType:'application/vnd.google-apps.folder'}]});
 },{withContent:true});
 p.activate();await turn();await turn();await turn();
 assert.equal(p.$('dashboardNewFiles').textContent,'2');
 p.$('shortcutResources').click();await turn();await turn();
 count=3;
 p.$('resourcesRefresh').click();await turn();await turn();await turn();
 assert.equal(p.$('dashboardNewFiles').textContent,'3');
 p.client.screen('locked');
 assert.equal(p.$('dashboardNewFiles').textContent,'3');
 p.activate();await turn();await turn();
 assert.equal(p.$('dashboardNewFiles').textContent,'3');
});
test('members and volunteers share a private profile-only layout',async t=>{
 for(const label of ['member','volunteer']){
  const p=await portal(t);
  p.activate();
  p.client.screen('locked');
  const self={id:'21',name:'Taylor Example',portal_type:'other',other_label:label,participation_mode:'remote',roles:[]};
  Object.assign(p.client.state,{stage:'member',admin:false,gateType:'other',personId:'21',personName:self.name,
   people:[self,{id:'22',name:'Different Account',portal_type:'other',other_label:'member',roles:[]}],
   tasks:[{id:'41',person_id:'21',title:'Personal assignment',status:'current'},
          {id:'42',person_id:'22',title:'Private peer assignment',status:'current'},
          {id:'43',person_id:'21',title:'Upcoming assignment',status:'future'},
          {id:'44',person_id:'21',title:'Overdue assignment',status:'current',due_date:'2020-01-01'},
          {id:'45',person_id:'22',title:'Overdue peer assignment',status:'current',due_date:'2020-01-01'},
          {id:'46',person_id:'21',title:'Completed assignment',status:'completed',due_date:'2020-01-01'},
          {id:'47',person_id:'21',title:'Repeating assignment',status:'current',repeat_days:7,due_date:'2020-01-01'}]});
  p.client.screen('member');
  assert.equal(p.$('personalProfile').classList.contains('hidden'),false);
  assert.equal(p.$('assignmentsWorkspace').parentElement,p.$('profileAssignments'));
  assert.equal(p.$('profileName').textContent,'Taylor Example');
  assert.equal(p.$('profileType').textContent,label==='volunteer'?'Volunteer':'Member');
  assert.equal(p.$('profileParticipation').textContent,'Remote');
  assert.equal(p.$('profileCurrent').textContent,'3');
  assert.equal(p.$('profileFuture').textContent,'1');
  assert.equal(p.$('profileOverdue').textContent,'1');
  assert.equal(p.$('leaders').textContent.includes('Personal assignment'),true);
  assert.doesNotMatch(p.$('leaders').textContent,/Private peer assignment|Overdue peer assignment/);
  assert.equal(p.client.state.mineOnly,true);
  p.$('teamFilter').click();
  assert.equal(p.client.state.mineOnly,true,'hidden team control must not expose peer assignments');
  assert.doesNotMatch(p.$('leaders').textContent,/Private peer assignment|Overdue peer assignment/);
  p.$('shortcutTasks').click();
  assert.equal(p.client.state.mineOnly,true);
  assert.doesNotMatch(p.$('leaders').textContent,/Private peer assignment|Overdue peer assignment/);
  assert.equal(p.$('donationLog').hidden,true);
  p.$('profileEditSettings').click();await turn();
  assert.equal(p.$('settingsDialog').open,true);
 }
});
test('delayed notification opening cannot override newer portal navigation',async t=>{
 let finish;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/notices')return json({items:[],nextCursor:null});
  if(url==='/api/notifications')return json({notifications:[{id:'8',task_id:'101',kind:'assigned',task_title:'Private task',actor_name:'Another member',created_at:'2026-11-26T17:00:00Z'}],unread_count:1});
  if(url==='/api/notifications/8/open'&&options.method==='POST')return new Promise(resolve=>{finish=()=>resolve(json({id:'101',status:'current',personId:'1'}));});
 },{withHub:true});
 p.activate();await p.client.refreshNotifications({force:true});
 p.$('notificationsButton').click();
 p.$('notificationsList').querySelector('button[data-item="8"]').click();await turn();
 p.w.document.querySelector('.portal-mobile-nav [data-page-link="more"]').click();
 finish();await turn();await turn();
 assert.equal(p.$('app').dataset.page,'more');
});

test('new deep links invalidate delayed notification navigation before resources finish loading',async t=>{
 let finishNotice,finishResource;
 const resourceId='resource-file-12345';
 const p=await portal(t,url=>{
  if(url==='/api/session')return json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin',gateType:'leadership'});
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],tasks:[],ranks:['President']});
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/notifications/8/open')return new Promise(resolve=>{finishNotice=resolve;});
  if(url==='/api/hub/resources/'+resourceId+'/location?scope=member')return new Promise(resolve=>{finishResource=resolve;});
 },{withHub:true});
 await turn();await turn();
 const jump=hash=>{p.w.history.pushState(null,'','/'+hash);p.w.dispatchEvent(new p.w.PopStateEvent('popstate'));};
 jump('#notice-8');await turn();
 assert.equal(typeof finishNotice,'function');
 jump('#resource-'+resourceId);await turn();
 assert.equal(typeof finishResource,'function');
 finishNotice(json({id:'101',status:'current',personId:'1'}));await turn();await turn();
 assert.equal(p.w.location.hash,'#resource-'+resourceId);
 assert.notEqual(p.$('app').dataset.page,'tasks');
 p.w.document.querySelector('.portal-sidebar [data-page-link=home]').click();
 finishResource(json({path:[],file:{id:resourceId,name:'Delayed file'}}));await turn();await turn();
 assert.equal(p.$('app').dataset.page,'home');assert.equal(p.w.location.hash,'');
 p.w.history.pushState(null,'','/more#event-not-a-number');p.w.dispatchEvent(new p.w.PopStateEvent('popstate'));
 assert.equal(p.$('app').dataset.page,'more');
});

test('responsive portal routes major workspaces without modal navigation and preserves the task workspace',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/opportunities')return json({items:[],canManage:false});
  if(url==='/api/hub/rules')return json({rules:{intro:'Welcome',heading:'Member rules',items:[{label:'Rule 1',text:'Be respectful.'}]},acknowledged:true});
  if(url.startsWith('/api/announcements'))return json({items:[]});
  if(url==='/api/rules')return json({acknowledged:true});
  if(url==='/api/hub/profile')return json({profile:{onboarding_steps:[],onboarding_dismissed:false,participation:null,interests:'',skills:'',recognition_enabled:false},history:[],person:{name:'Synthetic Admin'},canManage:false});
  if(url==='/api/resources?scope=member')return json({configured:false,files:[]});
 },{withHub:true,withContent:true});
 p.activate();await turn();
 const sidebar=p.w.document.querySelector('.portal-sidebar');
 const mobile=p.w.document.querySelector('.portal-mobile-nav');
 assert.ok(sidebar);assert.equal(mobile.querySelectorAll('a[data-page-link]').length,5);

 assert.deepEqual([...mobile.querySelectorAll('a')].map(link=>link.textContent),['Home','Assignments','Events','Announcements','More']);
 assert.equal(sidebar.querySelector('[data-page-link=home]').textContent,'Home');
 assert.deepEqual([...p.$('portalMore').querySelectorAll('.mobile-nav-duplicate')].map(link=>link.dataset.pageLink),['tasks','events','announcements']);
 for(const root of [sidebar,p.$('portalMore')])assert.equal(root.querySelector('[data-hub="opportunities"]').textContent,'Get Involved');
 assert.equal(p.$('hubVolunteerHeading').textContent,'Get Involved');
 assert.equal(p.$('hubUpdatesHeading').parentElement.querySelector('button').getAttribute('aria-label'),'View all announcements');
 assert.equal(sidebar.querySelector('[data-page-link="home"]').getAttribute('aria-current'),'page');
 assert.equal(mobile.querySelector('[data-page-link="home"]').getAttribute('aria-current'),'page');
 assert.equal(sidebar.querySelector('[data-page-link="account"]').hidden,true);
 assert.equal(sidebar.querySelector('[data-page-link="donations"]').hidden,false);
 const select=(root,key)=>root.querySelector('[data-page-link="'+key+'"]').click();
 p.$('accountMenuButton').click();select(p.$('accountMenu'),'rules');await turn();await turn();
 assert.equal(p.$('app').dataset.page,'rules');
 assert.equal(p.w.location.pathname,'/member-rules');
 assert.equal(p.$('accountMenu').classList.contains('hidden'),true);
 assert.match(p.$('hubDialogContent').textContent,/Be respectful/);
 select(sidebar,'opportunities');await turn();await turn();
 assert.equal(p.$('app').dataset.page,'opportunities');
 assert.equal(p.$('portalPageTitle').textContent,'Get Involved');
 assert.equal(p.$('hubDialogTitle').textContent,'Get Involved');
 select(sidebar,'announcements');await turn();
 assert.equal(p.$('app').dataset.page,'announcements');
 assert.equal(p.$('announcementsDialog').open,true);
 assert.equal(p.$('announcementsDialog').parentElement,p.$('portalPageHost'));
 assert.equal(p.$('announcementsDialog').querySelector('[data-close]'),null);
 assert.ok(mobile.querySelector('[data-page-link="home"]'));
 select(sidebar,'library');await turn();
 assert.equal(p.$('app').dataset.page,'library');
 assert.equal(p.$('announcementsDialog').open,false);
 assert.equal(p.$('resourcesDialog').open,true);

 select(mobile,'tasks');await turn();
 assert.equal(p.$('app').dataset.page,'tasks');
 assert.equal(p.$('resourcesDialog').open,false);
 assert.equal(mobile.querySelector('[data-page-link=tasks]').getAttribute('aria-current'),'page');
 assert.equal(mobile.querySelector('[data-page-link=more]').hasAttribute('aria-current'),false);
 assert.equal(p.w.document.activeElement,p.$('taskPageTitle'));
 assert.ok(p.$('assignmentsWorkspace').contains(p.$('leaders')));
 select(sidebar,'notifications');await turn();
 assert.equal(p.$('app').dataset.page,'notifications');
 assert.equal(p.$('notificationsPanel').parentElement,p.$('portalNotificationsHost'));
 assert.equal(p.$('notificationsPanel').lastElementChild,p.$('portalAllNotifications'));
 assert.ok(p.$('notificationsList').parentElement.contains(p.$('notificationsFooter')));
 assert.equal(p.$('notificationsPanel').classList.contains('hidden'),false);
 p.$('notificationsButton').click();
 assert.equal(p.$('app').dataset.page,'home');
 assert.equal(p.$('notificationsPanel').classList.contains('hidden'),true);
 select(sidebar,'notifications');await turn();
 select(mobile,'more');
 assert.equal(p.$('app').dataset.page,'more');
 assert.equal(p.$('notificationsPanel').parentElement,p.$('portalNotificationAnchor'));
 assert.equal(p.$('notificationsPanel').classList.contains('hidden'),true);
 select(mobile,'home');
 assert.equal(p.$('app').dataset.page,'home');
 assert.equal(mobile.querySelector('[data-page-link="home"]').getAttribute('aria-current'),'page');
});

test('direct workspace URLs, refresh and browser history preserve navigation after authentication',async t=>{
 const item={id:'42',kind:'event',title:'Linked event',description:'Details',audience:'all',mode:'in_person',starts_at:'2027-01-02T14:00:00Z',ends_at:null,location:'Hall',time_zone:'UTC',capacity:null,taken:0,revision:1};
 let signedIn=false;
 const people=[{id:'1',name:'Synthetic Admin',roles:['President'],portal_type:'leadership'}];
 const p=await portal(t,url=>{
  if(url==='/api/session'&&signedIn)return json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin',gateType:'leadership'});
  if(url==='/api/overview?active=1')return json({people,tasks:[],ranks:['President']});
  if(url==='/api/hub/dashboard')return json({events:[item],opportunities:[]});
  if(url==='/api/hub/events')return json({items:[item],canManage:false});
  if(url==='/api/hub/events/42')return json({item,canManage:false});
  if(url.startsWith('/api/announcements'))return json({items:[]});
  if(url==='/api/rules')return json({acknowledged:true});
 },{withHub:true,withContent:true,initialUrl:'https://portal.example/events'});
 assert.equal(p.w.location.pathname,'/events');
 assert.equal(p.client.state.stage,'locked');
 signedIn=true;await p.client.refreshSession();await p.client.reload();await turn();await turn();
 assert.equal(p.$('app').dataset.page,'events');
 assert.equal(p.$('hubDialog').open,true);
 assert.match(p.$('hubDialogContent').textContent,/Linked event/);
 const historyLength=p.w.history.length;
 const sidebar=p.w.document.querySelector('.portal-sidebar');
 const events=sidebar.querySelector('[data-page-link=events]');
 assert.equal(events.getAttribute('href'),'/events');
 const entry=p.$('hubDialogContent').querySelector('[data-hub=events][data-item="42"]');
 entry.click();await turn();await turn();
 assert.equal(p.w.location.pathname,'/events');assert.equal(p.w.location.hash,'#event-42');
 assert.equal(p.w.history.length,historyLength+1);
 sidebar.querySelector('[data-page-link=announcements]').click();await turn();
 assert.equal(p.w.location.pathname,'/announcements');assert.equal(p.w.location.hash,'');
 const travel=async direction=>{
  await new Promise(resolve=>{p.w.addEventListener('popstate',resolve,{once:true});p.w.history[direction]();});
  await turn();await turn();
 };
 await travel('back');
 assert.equal(p.w.location.hash,'#event-42');assert.equal(p.$('app').dataset.page,'events');
 assert.match(p.$('hubDialogContent').textContent,/Details/);
 await travel('back');
 assert.equal(p.w.location.hash,'');assert.equal(p.$('app').dataset.page,'events');
 assert.ok(p.$('hubDialogContent').querySelector('[data-item="42"]'));
 await travel('forward');
 assert.equal(p.w.location.hash,'#event-42');
 assert.match(p.$('hubDialogContent').textContent,/Details/);
 await travel('forward');
 assert.equal(p.$('app').dataset.page,'announcements');
 assert.equal(p.w.history.length,historyLength+2);
 p.client.screen('locked');assert.equal(p.w.location.pathname,'/announcements');
});

test('direct workspace links respect account permissions before requesting restricted data',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/session')return json({stage:'member',admin:false,personId:'2',personName:'Synthetic Volunteer',gateType:'other'});
  if(url==='/api/overview?active=1')return json({people:[{id:'2',name:'Synthetic Volunteer',other_label:'volunteer',portal_type:'other'}],tasks:[],ranks:[]});
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
 },{withHub:true,initialUrl:'https://portal.example/membership-card'});
 await turn();await turn();
 assert.equal(p.$('app').dataset.page,'home');assert.equal(p.w.location.pathname,'/');
 assert.equal(p.requests.some(r=>r.url==='/api/hub/card'),false);
 p.w.history.pushState(null,'','/donations');p.w.dispatchEvent(new p.w.PopStateEvent('popstate'));
 assert.equal(p.$('app').dataset.page,'home');assert.equal(p.w.location.pathname,'/');
 assert.equal(p.requests.some(r=>r.url.startsWith('/api/donation-sheet')),false);
 p.w.history.pushState(null,'','/account');p.w.dispatchEvent(new p.w.PopStateEvent('popstate'));
 assert.equal(p.$('app').dataset.page,'account');
});

test('portal navigation exposes account overview but not donations to ordinary members',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
 },{withHub:true});
 p.activate();
 Object.assign(p.client.state,{admin:false,personId:'2',personName:'Synthetic Member',gateType:'other'});
 p.client.screen('member');
 const sidebar=p.w.document.querySelector('.portal-sidebar'),more=p.$('portalMore');
 for(const nav of [sidebar,more]){
  assert.equal(nav.querySelector('[data-page-link="account"]').hidden,false);
  assert.equal(nav.querySelector('[data-page-link="donations"]').hidden,true);
 }
 sidebar.querySelector('[data-page-link="tasks"]').click();
 assert.equal(p.$('app').dataset.page,'tasks');
 assert.equal(p.$('assignmentsWorkspace').parentElement,p.$('profileAssignments'));
 sidebar.querySelector('[data-page-link="account"]').click();
 assert.equal(p.$('app').dataset.page,'account');
 assert.equal(p.$('personalProfile').classList.contains('hidden'),false);
 assert.equal(p.$('profilePortalLink').textContent,'Back to dashboard');
 assert.equal(p.$('profilePortalLink').getAttribute('href'),'/');
 p.$('profilePortalLink').click();
 assert.equal(p.$('app').dataset.page,'home');
 assert.equal(p.w.location.pathname,'/');
});

test('participation shortcut opens and focuses the preferences form',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/profile')return json({person:{name:'Synthetic Admin'},profile:{onboarding_steps:[]},history:[],canManage:false});
 },{withHub:true});
 p.activate();await turn();
 p.w.document.querySelector('.portal-sidebar [data-page-link="profile"]').click();await turn();await turn();
 const links=p.$('hubDialogContent').querySelector('.portal-profile-links');
 assert.deepEqual([...links.querySelectorAll('button')].map(b=>b.textContent),['Participation preferences','Resources','Recruitment','Account settings']);
 links.querySelector('[data-hub="participation-preferences"]').click();await turn();await turn();
 const preferences=p.$('hubDialogContent').querySelector('form[data-hub-form="onboarding"]').closest('details');
 assert.equal(preferences.open,true);
 assert.equal(p.w.document.activeElement,preferences.querySelector('summary'));
});

test('dashboard selects the same three earliest tasks, preserving stable ties and undated order',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
 },{withHub:true});
 p.activate();
 const current=(id,title,due_date)=>({id,person_id:'1',title,status:'current',due_date});
 p.client.state.tasks=[
  current('101','Later','2027-03-01'),current('102','First tie','2027-01-01'),
  {...current('103','Future tie','2027-01-01'),status:'future'},
  current('104','Second tie','2027-01-01'),current('105','Undated',null)
 ];
 p.client.render();p.w.TMCHub.onRender();
 const titles=()=>[...p.$('hubAssignments').querySelectorAll('strong')].map(el=>el.textContent);
 assert.deepEqual(titles(),['First tie','Second tie','Future tie']);
 p.client.state.tasks=[current('106','First undated',null),{...current('107','Future undated',null),status:'future'},current('108','Second undated',null),current('109','Third undated',null)];
 p.client.render();p.w.TMCHub.onRender();
 assert.deepEqual(titles(),['First undated','Second undated','Third undated']);
});

test('volunteers cannot see or open membership card controls but members can',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/profile')return json({person:{name:'Synthetic Volunteer',category:'volunteer',membership_id:null},profile:{onboarding_steps:[]},history:[],canManage:false});
 },{withHub:true});
 p.activate();
 Object.assign(p.client.state,{admin:false,gateType:'other',personId:'2',personName:'Synthetic Volunteer',people:[{id:'2',name:'Synthetic Volunteer',portal_type:'other',other_label:'volunteer'}]});
 p.client.screen('member');
 for(const el of p.w.document.querySelectorAll('[data-hub="card"]'))assert.equal(el.hidden,true);
 p.$('hubHome').querySelector('[data-hub="card"]').click();await turn();
 assert.equal(p.requests.some(r=>r.url==='/api/hub/card'),false);
 p.w.document.querySelector('.portal-sidebar [data-page-link="profile"]').click();await turn();await turn();
 assert.equal(p.$('hubDialogContent').querySelector('[data-hub="card"]'),null);
 assert.equal(p.$('hubDialogContent').querySelector('.portal-member-id'),null);
 p.client.state.people[0].other_label='member';
 p.client.render();
 assert.equal(p.$('hubHome').querySelector('[data-hub="card"]').hidden,false);
});

test('mark all read invalidates an in-flight membership notification list',async t=>{
 let marked=false,finishOld,loads=0;
 const item={id:'8',kind:'event',reason:'reminder-1',created_at:'2026-11-26T17:00:00Z',read_at:null};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/notifications')return json({notifications:[],unread_count:marked?0:1,hub_unread:marked?0:1});
  if(url==='/api/hub/notices'){
   loads++;
   if(!marked)return new Promise(resolve=>{finishOld=resolve;});
   return json({items:[{...item,read_at:'2026-11-26T18:00:00Z'}],nextCursor:null});
  }
  if(url==='/api/notifications/read'&&options.method==='POST'){marked=true;return json({ok:true});}
 },{withHub:true});
 p.activate();await p.client.refreshNotifications();
 p.$('notificationsButton').click();await turn();await turn();
 assert.equal(typeof finishOld,'function');
 p.$('markNotificationsRead').click();await turn();await turn();
 finishOld(json({items:[item],nextCursor:null}));await turn();await turn();
 assert.equal(loads,2,'marking everything read must trigger a fresh membership notification request');
 assert.ok(p.w.document.querySelector('.hub-extra-notices [data-item="8"]'));
 assert.equal(p.w.document.querySelector('.hub-extra-notices .unread'),null);
 assert.equal(p.$('notificationBadge').classList.contains('hidden'),true);
});

test('opening a membership notification ignores an outdated unread snapshot',async t=>{
 let opened=false,count=1,loads=0,finishOld;
 const item={id:'8',kind:'event',reason:'reminder-1',created_at:'2026-11-26T17:00:00Z',read_at:null};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/notifications')return json({notifications:[],unread_count:count,hub_unread:count});
  if(url==='/api/hub/notices'){
   loads++;
   if(loads===2)return new Promise(resolve=>{finishOld=resolve;});
   return json({items:[{...item,read_at:opened?'2026-11-26T18:00:00Z':null}],nextCursor:null});
  }
  if(url==='/api/hub/notices/8/open'&&options.method==='POST'){
   opened=true;count=1;return json({kind:'event',id:'10'});
  }
  if(url==='/api/hub/events/10')return json({item:{id:'10',kind:'event',title:'Test event',mode:'remote',capacity:null,starts_at:'2026-11-27T17:00:00Z',ends_at:'2026-11-27T18:00:00Z',time_zone:'America/New_York'},canManage:false});
 },{withHub:true});
 p.activate();await p.client.refreshNotifications();
 p.$('notificationsButton').click();await turn();await turn();
 count=2;await p.client.refreshNotifications();await turn();
 assert.equal(typeof finishOld,'function');
 p.w.document.querySelector('.hub-extra-notices [data-item="8"]').click();await turn();await turn();
 assert.equal(opened,true);
 finishOld(json({items:[item],nextCursor:null}));await turn();await turn();
 assert.equal(p.w.document.querySelector('.hub-extra-notices [data-item="8"]').classList.contains('unread'),false);
});

test('event creation works through the real form button and shows errors next to it',async t=>{
 let finish,attempts=0,posted;
 const item={id:'42',kind:'event',title:'Synthetic event',description:'A test event',audience:'all',mode:'in_person',
  starts_at:'2027-01-02T14:00:00Z',ends_at:null,location:'Meeting hall',meeting_url:'',
  time_zone:'UTC',capacity:null,taken:0,revision:1,published:true};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events'&&options?.method==='POST'){
   attempts++;posted=JSON.parse(options.body);
   if(attempts===1)return new Promise(resolve=>{finish=resolve;});
   return json({item:{id:'42'}},201);
  }
  if(url==='/api/hub/events')return json({items:[],canManage:true,publicCalendar:'/tmc-events.ics'});
  if(url==='/api/hub/events/42')return json({item,canManage:true,publicCalendar:'/tmc-events.ics'});
 },{withHub:true});
 p.activate();p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 const editor=p.$('hubDialogContent').querySelector('form[data-hub-form="activity"]');
 editor.closest('details').open=true;
 const submit=editor.querySelector('[type=submit]'),error=editor.querySelector('.hub-form-error');
 assert.doesNotMatch(editor.textContent,/Daylight saving time options|Everyone events publish by default/);
 assert.equal(editor.elements.namedItem('published').checked,true);
 assert.equal(editor.querySelector('[data-occurrence-for="occurrence"]').classList.contains('hidden'),true);
 submit.click();
 assert.equal(attempts,0);
 assert.match(error.textContent,/Title:/);
 Object.assign(editor.elements.title,{value:item.title});
 editor.elements.description.value=item.description;
 editor.elements.starts.value='2027-01-02';editor.elements.starts_time.value='14:00';
 assert.equal(editor.elements.ends.required,false);
 assert.equal(editor.elements.ends_time.required,false);
 assert.equal(editor.elements.ends.value,'');
 editor.elements.ends.value='2027-01-02';
 editor.elements.ends.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(editor.elements.ends_time.validity.valueMissing,true);
 editor.elements.ends.value='';
 editor.elements.ends.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(editor.elements.ends_time.required,false);
 editor.elements.ends_time.value='15:00';
 editor.elements.ends_time.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(editor.elements.ends.validity.valueMissing,true);
 editor.elements.ends_time.value='';
 editor.elements.ends_time.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(editor.elements.ends.required,false);
 editor.elements.time_zone.value='UTC';
 assert.equal(editor.elements.location.required,true);
 editor.elements.mode.value='remote';
 editor.elements.mode.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(editor.elements.location.required,false);
 assert.equal(editor.elements.meeting_url.required,true);
 editor.elements.mode.value='in_person';
 editor.elements.mode.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 editor.elements.location.value=item.location;
 const capacity=editor.elements.capacity,more=capacity.closest('details');
 more.open=false;capacity.value='0';submit.click();
 assert.equal(attempts,0);assert.equal(more.open,true);assert.match(error.textContent,/Maximum participants/);
 capacity.value='';more.open=false;
 assert.equal(editor.checkValidity(),true);
 submit.click();await turn();
 assert.equal(attempts,1);
 assert.equal(submit.disabled,true);
 assert.equal(submit.textContent,'Creating event...');
 assert.equal(posted.title,item.title);
 assert.equal(posted.ends,'');
 assert.equal(posted.starts,'2027-01-02T14:00');
 assert.equal(Object.hasOwn(posted,'starts_time'),false);
 assert.equal(Object.hasOwn(posted,'ends_time'),false);
 assert.equal(posted.occurrence,'earlier');
 assert.equal(posted.published,true);
 finish(json({error:'The event must end after it starts.'},400));await turn();await turn();
 assert.equal(submit.disabled,false);
 assert.equal(submit.textContent,'Create event');
 assert.equal(error.textContent,'The event must end after it starts.');
 assert.equal(editor.elements.title.value,item.title);
 submit.click();await turn();await turn();
 assert.equal(attempts,2);
 assert.match(p.$('hubDialogContent').textContent,/Synthetic event/);
 assert.equal(p.$('hubStatus').textContent,'Event created.');
 assert.doesNotMatch(p.$('hubDialogContent').querySelector('article > p.muted').textContent,/ to |1970/);
 assert.equal(p.$('hubDialogContent').querySelector('form[data-hub-form="activity"]').elements.ends.value,'');
});

test('membership management moves from profile to the roster editor and saves restricted fields',async t=>{
 const item={id:'2',name:'Synthetic Member',portal_type:'other',other_label:'member',member_since:'2026-04-27',recognition_note:'Private note'};
 const writes=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/profile')return json({person:{name:'Synthetic Director'},profile:{},history:[],canManage:true});
  if(url==='/api/hub/roster')return json({items:[item]});
  if(url==='/api/hub/members/2'){
   if(options.method==='PATCH'){writes.push(JSON.parse(options.body));Object.assign(item,writes.at(-1));return json({ok:true});}
   return json(item);
  }
 },{withHub:true});
 p.activate();Object.assign(p.client.state,{stage:'member',admin:false,gateType:'leadership',personId:'1',people:[{id:'1',name:'Synthetic Director',roles:['Membership Director']}]});
 p.client.screen('member');
 p.w.document.querySelector('[data-hub="profile"]').click();await turn();await turn();
 assert.doesNotMatch(p.$('hubDialogContent').textContent,/Manage membership dates and recognition/);
 p.w.document.querySelector('[data-page-link="roster"]').click();await turn();await turn();
 p.$('hubDialogContent').querySelector('[data-hub="roster-edit"]').click();await turn();await turn();
 assert.equal(p.$('personDialog').open,true);
 assert.equal(p.$('personAccountFields').disabled,true);
 assert.equal(p.$('personAccountFields').classList.contains('hidden'),true);
 assert.equal(p.$('personAccessFields').disabled,true);
 assert.equal(p.$('personAccessFields').classList.contains('hidden'),true);
 assert.equal(p.$('personAdvanced').querySelector('summary').textContent,'Account & access');
 assert.equal(p.$('personMembershipFields').open,true);
 assert.equal(p.$('personMemberSince').value,'2026-04-27');
 assert.equal(p.$('personRecognition').value,'Private note');
 p.$('personRecognition').value='Updated note';p.$('personMemberSince').value='2026-01-01';
 p.$('personForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 for(let i=0;i<6;i++)await turn();
 assert.deepEqual(writes,[{member_since:'2026-01-01',recognition_note:'Updated note'}]);
 assert.equal(p.$('personDialog').open,false);
 assert.match(p.$('hubDialogContent').querySelector('time').getAttribute('datetime'),/2026-01-01/);
 assert.equal(p.requests.some(r=>r.url==='/api/people/2'),false);
 p.$('hubDialogContent').querySelector('[data-hub=roster-edit]').click();await turn();await turn();
 assert.equal(p.$('personRecognition').value,'Updated note');
 p.client.state.people[0].roles=['Secretary'];p.client.render();
 assert.equal(p.$('personDialog').open,false);assert.equal(p.$('personRecognition').value,'');
 assert.equal(p.$('personMemberSince').value,'');
});
test('roster member details ignore stale lookups and clear private notes on lock',async t=>{
 let finishOld,finishLocked,holdLocked=false;
 const rows=[{id:'1',name:'Synthetic Admin',portal_type:'leadership'},{id:'2',name:'Synthetic Member',portal_type:'other'}];
 const p=await portal(t,(url)=>{
  if(url==='/api/hub/roster')return json({items:rows});
  if(url==='/api/hub/members/1')return new Promise(resolve=>{finishOld=resolve;});
  if(url==='/api/hub/members/2')return holdLocked?new Promise(resolve=>{finishLocked=resolve;}):json({id:'2',name:'Synthetic Member',recognition_note:'Current note'});
 },{withHub:true});
 p.activate();p.w.document.querySelector('[data-page-link="roster"]').click();await turn();await turn();
 const click=id=>p.$('hubDialogContent').querySelector('[data-hub="roster-edit"][data-item="'+id+'"]').click();
 click('1');await turn();click('2');await turn();await turn();
 assert.equal(p.$('personId').value,'2');assert.equal(p.$('personRecognition').value,'Current note');
 finishOld(json({id:'1',recognition_note:'Old note'}));await turn();await turn();
 assert.equal(p.$('personId').value,'2');assert.equal(p.$('personRecognition').value,'Current note');
 p.$('personDialog').close();holdLocked=true;click('2');await turn();assert.equal(typeof finishLocked,'function');
 await p.client.lockPortal();finishLocked(json({id:'2',recognition_note:'Late private note'}));await turn();await turn();
 assert.equal(p.$('personRecognition').value,'');assert.equal(p.$('personDialog').open,false);
});

test('membership notification refresh does not miss a new count during an in-flight list',async t=>{
 let count=1,loads=0,finishOld;
 const item=id=>({id,kind:'event',reason:'reminder-1',created_at:'2026-11-26T17:00:00Z',read_at:null});
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/notifications')return json({notifications:[],unread_count:count,hub_unread:count});
  if(url==='/api/hub/notices'){
   loads++;
   if(loads===1)return new Promise(resolve=>{finishOld=resolve;});
   return json({items:[item('9'),item('8')],nextCursor:null});
  }
 },{withHub:true});
 p.activate();await p.client.refreshNotifications();
 p.$('notificationsButton').click();await turn();await turn();
 assert.equal(typeof finishOld,'function');
 count=2;await p.client.refreshNotifications();await turn();
 finishOld(json({items:[item('8')],nextCursor:null}));await turn();await turn();
 assert.equal(loads,2);
 assert.equal(p.w.document.querySelectorAll('.hub-extra-notices .unread').length,2);
 assert.equal(p.$('notificationBadge').textContent,'2');
});
test('a stale membership save cannot close a different person editor',async t=>{
 let finishSave;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/people/2'&&options.method==='PATCH')return new Promise(resolve=>{finishSave=resolve;});
 },{withHub:true});
 p.activate();p.client.openPerson(p.client.state.people[1],{member_since:'2026-04-27',recognition_note:'Old note'});
 p.$('personRecognition').value='New note';
 p.$('personForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();
 assert.equal(typeof finishSave,'function');
 p.$('personDialog').close();p.client.openPerson(p.client.state.people[0],{member_since:'2026-01-01',recognition_note:'Other note'});
 finishSave(json({ok:true}));await turn();await turn();
 assert.equal(p.$('personDialog').open,true);assert.equal(p.$('personId').value,'1');assert.equal(p.$('personRecognition').value,'Other note');
});

test('event time zone selector shows readable abbreviations, UTC and date-sensitive labels',async t=>{
 const item={id:'42',kind:'event',title:'Winter event',description:'Test',audience:'all',mode:'in_person',location:'Hall',
  starts_at:'2026-12-01T23:30:00Z',ends_at:'2026-12-02T00:30:00Z',time_zone:'America/New_York',capacity:null,taken:0,revision:1};
 let saved;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events/42'&&options?.method==='PATCH'){saved=JSON.parse(options.body);return json({ok:true});}
  if(url==='/api/hub/events/42')return json({item,canManage:true});
 },{withHub:true});
 p.w.location.hash='#event-42';p.activate();await turn();await turn();
 assert.match(p.$('hubDialogContent').textContent,/Organizer time zone: New York \(EST\)/);
 const editor=p.$('hubDialogContent').querySelector('form[data-hub-form="activity"]');
 const picker=editor.elements.time_zone;
 assert.equal(picker.value,'America/New_York');
 const label=id=>[...picker.options].find(option=>option.value===id)?.textContent;
 assert.equal(label('America/New_York'),'New York (EST)');
 assert.equal(label('America/Los_Angeles'),'Los Angeles (PST)');
 assert.match(label('UTC'),/^UTC/);
 editor.elements.starts.value='2027-07-01';editor.elements.starts_time.value='18:30';
 editor.elements.starts.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(label('America/New_York'),'New York (EDT)');
 assert.equal(label('America/Los_Angeles'),'Los Angeles (PDT)');
 editor.elements.ends.value='2027-12-01';editor.elements.ends_time.value='19:30';
 editor.elements.ends.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 editor.elements.ends.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(label('America/New_York'),'New York (EDT)');
 assert.equal(picker.value,'America/New_York');
 editor.elements.starts.value='2027-07-02';editor.elements.starts_time.value='18:45';
 editor.elements.starts.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 editor.elements.starts.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(editor.elements.starts.value,'2027-07-02');
 assert.equal(editor.elements.starts_time.value,'18:45');
 assert.equal(editor.elements.starts.type,'date');
 assert.equal(editor.elements.starts_time.type,'time');
 editor.elements.starts_time.value='';
 editor.elements.starts_time.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(editor.elements.starts.value,'2027-07-02','the native date control retains its date without a time');
 assert.equal(editor.elements.starts_time.validity.valueMissing,true);
 editor.elements.starts_time.value='18:45';
 editor.elements.starts_time.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 editor.elements.ends.value='2027-07-02';editor.elements.ends_time.value='19:45';
 editor.elements.ends.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 editor.elements.ends.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(editor.elements.ends.value,'2027-07-02');
 assert.equal(editor.elements.ends_time.value,'19:45');
 picker.value='UTC';
 editor.querySelector('[type=submit]').click();await turn();await turn();
 assert.equal(saved.time_zone,'UTC');
 assert.equal(saved.starts,'2027-07-02T18:45');
 assert.equal(saved.ends,'2027-07-02T19:45');
 assert.equal(saved.occurrence,'earlier');
});

test('organizers can keep an Everyone event off the public calendar',async t=>{
 let posted;
 const item={id:'43',kind:'event',title:'Private workshop',description:'Details',audience:'all',mode:'in_person',
  starts_at:'2027-01-02T14:00:00Z',ends_at:'2027-01-02T15:00:00Z',location:'Meeting hall',meeting_url:'',
  time_zone:'UTC',capacity:null,taken:0,revision:1,published:false};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events'&&options?.method==='POST'){posted=JSON.parse(options.body);return json({item:{id:'43'}},201);}
  if(url==='/api/hub/events')return json({items:[],canManage:true,publicCalendar:'/tmc-events.ics'});
  if(url==='/api/hub/events/43')return json({item,canManage:true,publicCalendar:'/tmc-events.ics'});
 },{withHub:true});
 p.activate();p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 const editor=p.$('hubDialogContent').querySelector('form[data-hub-form="activity"]');
 editor.closest('details').open=true;
 editor.elements.title.value=item.title;editor.elements.description.value=item.description;
 editor.elements.starts.value='2027-01-02';editor.elements.starts_time.value='14:00';editor.elements.ends.value='2027-01-02';editor.elements.ends_time.value='15:00';
 editor.elements.location.value=item.location;
 const publicWarning=editor.querySelector('[data-public-event-warning]');
 assert.equal(publicWarning.hidden,false);
 editor.elements.published.checked=false;
 editor.elements.published.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(publicWarning.hidden,true);
 editor.elements.event_tag.value='outside_event';
 editor.querySelector('[type=submit]').click();await turn();await turn();
 assert.equal(posted.published,false);
 assert.equal(posted.event_tag,'outside_event');
});

test('event photo selection reads only shared resources and saves a compressed photo',async t=>{
 const item={id:'73',kind:'event',title:'Photo test',description:'Test',audience:'all',mode:'in_person',location:'Hall',meeting_url:'',starts_at:'2027-01-02T14:00:00Z',ends_at:'2027-01-02T15:00:00Z',time_zone:'UTC',capacity:null,taken:0,revision:1,published:true,has_photo:true};
 let saved,listRequests=0,folderRequests=0,finishRoot;
 const id='examplephoto123';
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events/73'&&options?.method==='PATCH'){saved=JSON.parse(options.body);return json({ok:true});}
  if(url==='/api/hub/events/73')return json({item,canManage:true});
  if(url==='/api/resources?scope=member'){
   if(++listRequests===1)return json({configured:false,files:[]});
   const result={configured:true,path:[{id:'sharedroot123',name:'Resources'}],files:[{id:'eventfolder123',name:'Event photos',mimeType:'application/vnd.google-apps.folder'},{id,name:'Photo.png',mimeType:'image/png'},{id:'otherfile12345',name:'Text',mimeType:'text/plain'}]};
   if(listRequests===2)return new Promise(resolve=>{finishRoot=()=>resolve(json(result));});
   return json(result);
  }
  if(url==='/api/resources?scope=member&folder=eventfolder123'){
   if(++folderRequests===1)return json({configured:false,files:[]});
   return json({configured:true,path:[{id:'sharedroot123',name:'Resources'},{id:'eventfolder123',name:'Event photos'}],files:[{id,name:'Photo.png',mimeType:'image/png'}]});
  }
  if(url==='/api/resources/'+id+'/file?scope=member')return new Response(Uint8Array.of(1,2,3),{headers:{'Content-Type':'image/png'}});
 },{withHub:true});
 p.w.createImageBitmap=async()=>({width:1200,height:600,close(){}});
 p.w.HTMLCanvasElement.prototype.getContext=()=>({fillRect(){},drawImage(){}});
 p.w.HTMLCanvasElement.prototype.toDataURL=function(){assert.equal(this.width,1000);assert.equal(this.height,500);return 'data:image/jpeg;base64,abc=';};
 p.w.location.hash='#event-73';p.activate();await turn();await turn();
 const form=p.$('hubDialogContent').querySelector('form[data-hub-form="activity"]');
 const picker=form.querySelector('[data-photo-resources]');
 const togglePicker=async open=>{
  const toggled=new Promise(resolve=>picker.addEventListener('toggle',resolve,{once:true}));
  picker.open=open;await toggled;await turn();
 };
 await togglePicker(true);
 assert.match(picker.textContent,/Shared Resources are unavailable/);
 await togglePicker(false);
 const concurrentRoot=p.client.getMemberResources();
 await togglePicker(true);
 assert.equal(listRequests,2);
 finishRoot();await concurrentRoot;await turn();
 assert.equal(picker.querySelectorAll('[data-photo-resource]').length,1);
 assert.equal(picker.querySelector('.hub-photo-directory').firstElementChild.dataset.photoFolder,'eventfolder123');
 assert.equal(picker.querySelector('[aria-current="location"]').textContent,'Shared Resources');
 picker.querySelector('[data-photo-folder="eventfolder123"]').click();await turn();await turn();
 assert.match(picker.textContent,/Shared Resources are unavailable/);
 await togglePicker(false);await togglePicker(true);
 assert.equal(folderRequests,2);assert.equal(listRequests,2);
 assert.equal(picker.querySelector('[aria-current="location"]').textContent,'Event photos');
 await togglePicker(false);await togglePicker(true);
 assert.equal(folderRequests,2);
 picker.querySelector('nav [data-photo-folder=""]').click();await turn();await turn();
 assert.equal(picker.querySelector('[aria-current="location"]').textContent,'Shared Resources');
 assert.equal(picker.querySelectorAll('.hub-photo-file').length,2);
 picker.querySelector('[data-photo-resource]').click();await turn();await turn();await turn();
 assert.match(form.querySelector('[data-photo-status]').textContent,/Photo.png selected/);
 assert.equal(picker.querySelector('[data-photo-resource]').hasAttribute('aria-pressed'),false);
 assert.equal(picker.querySelector('[data-photo-resource] img'),null);
 assert.equal(form.querySelector('[data-photo-preview]'),null);
 const remove=form.querySelector('[data-photo-remove]');
 assert.ok(remove.querySelector('svg[aria-hidden="true"]'));
 assert.equal(remove.getAttribute('aria-label'),'Remove photo');assert.equal(remove.hidden,false);
 remove.click();assert.equal(remove.hidden,true);
 assert.equal(form.querySelector('[data-photo-status]').textContent,'');
 assert.match(form.querySelector('.hub-event-photo-editor').textContent,/If no photo is selected, a placeholder will be used\./);
 picker.querySelector('[data-photo-resource]').click();await turn();await turn();await turn();
 assert.equal(remove.hidden,false);
 form.querySelector('[type=submit]').click();await turn();await turn();
 assert.equal(saved.photo_data,'abc=');
});

test('recap photo previews, selection, inline count and removal',async t=>{
 const item={id:'83',title:'Completed event',revision:1,recap_description:'A great event.',has_recap_photo:true,published:true};
 let saved;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[],...(!saved?{recap:item}:{})});
  if(url==='/api/hub/events/83/recap'&&options?.method==='PATCH'){saved=JSON.parse(options.body);return json({ok:true});}
  if(url==='/api/resources?scope=member')return json({configured:true,files:[{id:'eventfolder123',name:'Event photos',mimeType:'application/vnd.google-apps.folder'},{id:'examplephoto123',name:'Photo.png',mimeType:'image/png'},{id:'anotherphoto123',name:'Second.png',mimeType:'image/png'}]});
  if(url==='/api/resources?scope=member&folder=eventfolder123')return json({configured:true,files:[{id:'examplephoto123',name:'Photo.png',mimeType:'image/png'}]});
  if(/^\/api\/resources\/(examplephoto123|anotherphoto123)\/file\?scope=member$/.test(url))return new Response(Uint8Array.of(1,2,3),{headers:{'Content-Type':'image/png'}});
 },{withHub:true});
 p.w.createImageBitmap=async()=>({width:1200,height:600,close(){}});
 p.w.HTMLCanvasElement.prototype.getContext=()=>({fillRect(){},drawImage(){}});
 p.w.HTMLCanvasElement.prototype.toDataURL=()=> 'data:image/jpeg;base64,abc=';
 p.activate();await turn();await turn();
 const popup=p.w.document.querySelector('dialog[aria-label="Event recap"]');
 const remove=popup.querySelector('[data-photo-remove]');
 const description=popup.querySelector('textarea[name=description]');
 const counter=popup.querySelector('[data-recap-count]');
 assert.equal(counter.parentElement,description.parentElement);
 assert.equal(counter.textContent,'14 / 120 characters');
 description.value='Updated recap';
 description.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(counter.textContent,'13 / 120 characters');
 const preview=popup.querySelector('[data-photo-preview]');
 assert.equal(preview.getAttribute('src'),'/api/hub/events/83/recap-photo');
 const picker=popup.querySelector('[data-photo-resources]');
 const toggled=new Promise(resolve=>picker.addEventListener('toggle',resolve,{once:true}));
 picker.open=true;await toggled;await turn();
 const first=picker.querySelector('[data-photo-resource="examplephoto123"]');
 const second=picker.querySelector('[data-photo-resource="anotherphoto123"]');
 const thumbnail=first.querySelector('img');
 assert.equal(thumbnail.getAttribute('src'),'/api/resources/examplephoto123/thumbnail?scope=member');
 thumbnail.dispatchEvent(new p.w.Event('error'));
 assert.equal(thumbnail.getAttribute('src'),'/api/resources/examplephoto123/preview?scope=member');
 thumbnail.dispatchEvent(new p.w.Event('error'));
 assert.equal(first.querySelector('img'),null);
 first.click();await turn();await turn();await turn();
 assert.equal(first.getAttribute('aria-pressed'),'true');
 assert.equal(second.getAttribute('aria-pressed'),'false');
 assert.equal(preview.getAttribute('src'),'data:image/jpeg;base64,abc=');
 second.click();await turn();await turn();await turn();
 assert.equal(first.getAttribute('aria-pressed'),'false');
 assert.equal(second.getAttribute('aria-pressed'),'true');
 first.click();await turn();await turn();await turn();
 picker.querySelector('[data-photo-folder="eventfolder123"]').click();await turn();await turn();
 assert.equal(picker.querySelector('[data-photo-resource]').getAttribute('aria-pressed'),'true');
 assert.equal(remove.hidden,false);
 remove.click();assert.equal(remove.hidden,true);
 assert.equal(preview.hidden,true);
 assert.equal(picker.querySelector('[data-photo-resource]').getAttribute('aria-pressed'),'false');
 popup.querySelector('[type=submit]').click();await turn();await turn();
 assert.equal(saved.photo_data,'');assert.equal(popup.open,false);
});

test('attendance and RSVPs can be opened, closed and reopened',async t=>{
 const item={id:'84',kind:'event',title:'Event',description:'Test',audience:'all',mode:'in_person',location:'Hall',meeting_url:'',starts_at:'2027-01-02T14:00:00Z',ends_at:'2027-01-02T15:00:00Z',time_zone:'UTC',capacity:null,taken:0,revision:1,published:true};
 let reads=0,finishOld;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events/84')return json({item,canManage:true});
  if(url==='/api/hub/events/84/participants/1'&&options?.method==='PATCH')return json({ok:true});
  if(url==='/api/hub/events/84/participants'){
   if(++reads===3)return new Promise(resolve=>{finishOld=resolve;});
   return json({items:[{person_id:'1',name:'Test member',response:'going',...(reads===4?{attended_at:'2027-01-02T14:30:00Z'}:{})}]});
  }
 },{withHub:true});
 p.w.location.hash='#event-84';p.activate();await turn();await turn();
 const control=p.$('hubDialogContent').querySelector('[data-hub="participants"]'),panel=p.$('hubParticipants');
 control.click();await turn();await turn();
 assert.equal(control.getAttribute('aria-expanded'),'true');assert.match(panel.textContent,/Test member/);
 control.click();await turn();
 assert.equal(control.getAttribute('aria-expanded'),'false');assert.ok(panel.classList.contains('hidden'));assert.equal(reads,1);
 control.click();await turn();await turn();
 assert.equal(control.getAttribute('aria-expanded'),'true');assert.equal(reads,2);
 panel.querySelector('[data-hub="attendance"]').click();await turn();await turn();
 assert.equal(reads,3);
 control.click();await turn();
 control.click();await turn();await turn();
 assert.equal(reads,4);assert.match(panel.textContent,/Remove attendance/);
 finishOld(json({items:[{person_id:'1',name:'Stale member',response:'going'}]}));
 await turn();await turn();
 assert.match(panel.textContent,/Remove attendance/);assert.doesNotMatch(panel.textContent,/Stale member/);
});

test('event recap prompt closes when the manager snoozes it',async t=>{
 let snoozed=false;
 const item={id:'81',title:'Completed event',revision:1,recap_description:'',has_recap_photo:false,published:true};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[],...(snoozed?{}:{recap:item})});
  if(url==='/api/hub/events/81/recap'&&options?.method==='PATCH'){
   assert.deepEqual(JSON.parse(options.body),{snooze:true});snoozed=true;return json({ok:true});
  }
 },{withHub:true});
 p.activate();await turn();await turn();
 const popup=p.w.document.querySelector('dialog[aria-label="Event recap"]');
 assert.equal(popup.open,true);
 assert.equal(popup.querySelector('textarea').maxLength,120);
 assert.ok(popup.querySelector('[data-photo-upload]'));
 popup.querySelector('[data-recap-snooze]').click();await turn();await turn();
 assert.equal(snoozed,true);assert.equal(popup.open,false);
});

test('saving an event recap refreshes the event list and prevents duplicate requests',async t=>{
 const item={id:'82',kind:'event',title:'Completed event',description:'Original invitation',audience:'all',mode:'in_person',location:'Hall',meeting_url:'',time_zone:'UTC',starts_at:'2020-01-01T14:00:00Z',ends_at:'2020-01-01T15:00:00Z',capacity:null,taken:0,revision:1,published:true,recap_description:'',has_recap_photo:false};
 let writes=0,reads=0;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events'||url==='/api/hub/events?past=1&archived=1'){reads++;return json({items:[item],canManage:true});}
  if(url==='/api/hub/events/82/recap'&&options?.method==='PATCH'){
   writes++;const body=JSON.parse(options.body);assert.equal(body.revision,item.revision);
   item.recap_description=body.description;item.revision++;
   return json({ok:true});
  }
 },{withHub:true});
 p.activate();p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 p.$('hubDialogContent').querySelector('[data-hub="event-recap"]').click();
 const popup=p.w.document.querySelector('dialog[aria-label="Event recap"]');
 const form=popup.querySelector('form');
 form.elements.description.value='A great event.';
 form.dispatchEvent(new p.w.Event('submit',{cancelable:true,bubbles:true}));
 form.dispatchEvent(new p.w.Event('submit',{cancelable:true,bubbles:true}));
 await turn();await turn();await turn();
 assert.equal(writes,1);assert.equal(reads,2);assert.equal(popup.open,false);
 p.$('hubDialogContent').querySelector('[data-hub="event-recap"]').click();
 assert.equal(popup.querySelector('[name="revision"]').value,'2');
 assert.equal(popup.querySelector('textarea').value,'A great event.');
});

test('event list cards keep actions in event details',async t=>{
 const item={id:'51',kind:'event',title:'Community service day',description:'',audience:'all',mode:'in_person',event_tag:'tmc_hosted',
  location:'Hall',meeting_url:'',time_zone:'America/New_York',starts_at:new Date(Date.now()+30*60000).toISOString(),
  ends_at:new Date(Date.now()+90000000).toISOString(),deadline:null,capacity:null,taken:0,response:null,published:true,archived_at:null};
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events')return json({items:[item],canManage:false,publicCalendar:'/tmc-events.ics'});
  if(url==='/api/hub/events/51')return json({item,canManage:false});
 },{withHub:true});
 p.activate();p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 const card=p.$('hubDialogContent').querySelector('.hub-entry');
 assert.equal(card.querySelector('[data-hub="edit-event"]'),null);
 assert.equal(card.querySelector('.hub-event-tag').textContent,'TMC Hosted');
 const urgent=card.querySelector('.hub-event-urgent');
 assert.match(urgent.textContent,/^Starts in [0-9]+m$/);
 urgent.dataset.eventStart=String(Date.now()-60000);
 p.w.TMCHub.onNotificationCounts({});
 assert.equal(urgent.classList.contains('hidden'),true);
 card.querySelector('.hub-item-link').click();await turn();await turn();
 const expanded=p.$('hub-item-51');
 const rsvp=expanded.querySelector('[data-hub="rsvp"][data-value="going"]');
 assert.ok(rsvp.closest('.hub-event-response'));assert.equal(rsvp.closest('details'),null);
 const calendar=[...expanded.querySelectorAll('details')].find(item=>item.querySelector('summary')?.textContent==='Add to calendar');
 assert.ok(calendar);assert.equal(calendar.open,false);
 assert.ok([...calendar.querySelectorAll('a')].some(link=>link.textContent==='Add to Google Calendar'));
 assert.ok([...calendar.querySelectorAll('a')].some(link=>link.textContent==='Download calendar file (.ics)'));
});

test('the later repeated DST time remains selectable only when the clock repeats',async t=>{
 const item={id:'52',kind:'event',title:'Fall-back event',description:'Test',audience:'all',mode:'in_person',location:'Hall',
  starts_at:'2026-11-01T05:30:00Z',ends_at:'2026-11-01T07:00:00Z',time_zone:'America/New_York',
  capacity:null,taken:0,revision:1,published:true};
 let saved;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events/52'&&options?.method==='PATCH'){saved=JSON.parse(options.body);return json({ok:true});}
  if(url==='/api/hub/events/52')return json({item,canManage:true,publicCalendar:'/tmc-events.ics'});
 },{withHub:true});
 p.w.location.hash='#event-52';p.activate();await turn();await turn();
 const editor=p.$('hubDialogContent').querySelector('form[data-hub-form="activity"]');
 const control=editor.querySelector('[data-occurrence-for="occurrence"]');
 assert.equal(control.classList.contains('hidden'),false);
 assert.equal(editor.elements.occurrence.value,'earlier');
 const label=id=>[...editor.elements.time_zone.options].find(option=>option.value===id)?.textContent;
 assert.equal(label('America/New_York'),'New York (EDT)');
 // Keep the original 1:30 AM wall-clock time unchanged; only choose its second occurrence.
 editor.elements.occurrence.value='later';
 editor.elements.occurrence.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(label('America/New_York'),'New York (EST)');
 editor.elements.ends.value='2026-11-01';editor.elements.ends_time.value='03:00';
 editor.elements.ends.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 editor.elements.ends.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 assert.equal(editor.elements.occurrence.value,'later');
 editor.querySelector('[type=submit]').click();await turn();await turn();
 assert.equal(saved.occurrence,'later');
});

test('Resources preserves Browse folder, search and scope when switching to Saved files',async t=>{
 const folder={id:'testing_folder_1234',name:'Review files',mimeType:'application/vnd.google-apps.folder'};
 const file={id:'testing_file_1234',name:'Checklist',mimeType:'text/plain',size:12};
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/resources?scope=member')return json({configured:true,files:[]});
  if(url==='/api/resources?scope=admin')return json({configured:true,files:[folder]});
  if(url==='/api/resources?scope=admin&folder='+folder.id)return json({configured:true,path:[{id:'root'},folder],files:[file]});
  if(url==='/api/hub/resources?scope=admin')return json({favorites:[file],recent:[]});
 },{withHub:true});
 const button=p.$('resourceViewLinks').querySelector('[data-hub="resources"]');
 assert.ok(button);
 assert.equal(button.textContent,'Saved files');
 p.activate();await turn();p.$('shortcutResources').click();await turn();
 const scope=p.$('resourcesScope'),search=p.$('resourcesSearch');
 scope.value='admin';scope.dispatchEvent(new p.w.Event('change'));await turn();
 p.$('resourcesList').querySelector('[data-resource-open]').click();await turn();
 search.value='Check';search.dispatchEvent(new p.w.Event('input'));
 button.click();await turn();await turn();
 assert.equal(p.$('hubDialogTitle').textContent,'Resources');
 assert.equal(p.$('hubDialog').open,true);
 assert.equal(p.$('resourcesDialog').open,false);
 assert.match(p.$('hubDialogContent').textContent,/Admin-only resources/);
 assert.match(p.$('hubDialogContent').textContent,/Recently viewed/);
 assert.equal(p.w.location.pathname,'/saved-files');
 assert.equal(button.getAttribute('aria-current'),'page');
 assert.equal(p.w.document.querySelector('.portal-sidebar [data-page-link="library"]').getAttribute('aria-current'),'location');
 const browse=p.$('hubResourceViews').querySelector('[data-hub="library"]');
 assert.equal(browse.textContent,'Browse');
 browse.click();await turn();
 assert.equal(p.$('app').dataset.page,'library');
 assert.equal(p.w.location.pathname,'/resources');
 assert.equal(browse.getAttribute('aria-current'),'page');
 assert.equal(p.$('resourcesDialog').open,true);
 assert.equal(p.$('hubDialog').open,false);
 assert.equal(scope.value,'admin');
 assert.equal(search.value,'Check');
 assert.equal(p.$('resourcesPath').querySelector('[aria-current="location"]').textContent,folder.name);
 assert.equal(p.$('resource-'+file.id).hidden,false);
 const requests=p.requests.length;
 browse.click();await turn();
 assert.equal(p.requests.length,requests);
});

test('event archive, calendar, and upcoming tabs remain mutually exclusive',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url.startsWith('/api/hub/events'))return json({items:[],canManage:true,publicCalendar:null});
 },{withHub:true});
 p.activate();p.$('hubEventsHeading').parentElement.querySelector('button').click();await turn();await turn();
 assert.equal(p.$('hubCalendarUrl'),null);
 const select=async action=>{
  p.$('hubDialogContent').querySelector('[data-hub="'+action+'"]').click();await turn();await turn();
  const active=[...p.$('hubDialogContent').querySelectorAll('.hub-view-button[aria-pressed="true"]')];
  assert.deepEqual(active.map(button=>button.dataset.hub),[action]);
  const url=new URL(p.requests.filter(r=>r.url.startsWith('/api/hub/events')).at(-1).url,'https://portal.example');
  assert.equal(url.searchParams.has('past'),action==='event-archive');
  assert.equal(url.searchParams.has('archived'),action==='event-archive');
  assert.equal(url.searchParams.has('start'),action==='activity-calendar');
  assert.match(p.$('hubDialogContent').textContent,action==='activity-calendar'?/No events this month\./:/There are no events in this view\./);
 };
 await select('event-archive');await select('activity-calendar');await select('event-archive');await select('activity-list');await select('activity-calendar');await select('activity-list');
});

test('event location editor suggests saved locations and supports keyboard selection',async t=>{
 const item={id:'71',kind:'event',title:'Location test',description:'Test',audience:'all',mode:'in_person',
  starts_at:new Date(Date.now()+86400000).toISOString(),ends_at:new Date(Date.now()+90000000).toISOString(),
  location:'Meeting hall',meeting_url:'',time_zone:'UTC',capacity:null,taken:0,revision:1,published:true};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events/71')return json({item,canManage:true});
  if(url==='/api/hub/events/locations?q=Meet')return json({items:['Meeting hall','Meeting room']});
  if(url==='/api/hub/events/71'&&options?.method==='PATCH')return json({ok:true});
 },{withHub:true});
 p.w.location.hash='#event-71';p.activate();await turn();await turn();
 const manage=[...p.$('hubDialogContent').querySelectorAll('details')].find(el=>el.querySelector('summary')?.textContent==='Manage event');
 assert.ok(manage);manage.open=true;
 const edit=p.$('hubDialogContent').querySelector('.hub-edit-event');
 assert.ok(edit);edit.open=true;
 const form=edit.querySelector('form[data-hub-form="activity"]');
 const location=form.elements.location;
 location.value='Meet';location.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 await new Promise(resolve=>setTimeout(resolve,250));await turn();
 const options=p.$('hubLocationSuggestions').querySelectorAll('[role=option]');
 assert.equal(options.length,2);
 for(const key of ['ArrowDown','ArrowDown','ArrowUp'])location.dispatchEvent(new p.w.KeyboardEvent('keydown',{key,bubbles:true,cancelable:true}));
 assert.equal(options[0].getAttribute('aria-selected'),'true');
 assert.equal(options[1].getAttribute('aria-selected'),'false');
 assert.equal(location.getAttribute('aria-activedescendant'),options[0].id);
 location.dispatchEvent(new p.w.KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
 assert.equal(location.value,'Meeting hall');
 assert.equal(location.getAttribute('aria-expanded'),'false');
});

test('volunteer opportunity location accepts typing without event autocomplete or errors',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/opportunities')return json({items:[],canManage:true});
 },{withHub:true});
 const errors=[];p.w.addEventListener('error',event=>errors.push(event.message));
 p.activate();p.$('hubVolunteerHeading').parentElement.querySelector('button').click();await turn();await turn();
 const editor=p.$('hubDialogContent').querySelector('form[data-hub-form="activity"]');
 assert.ok(editor);
 editor.elements.location.value='Community hall';
 editor.elements.location.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.deepEqual(errors,[]);
 assert.equal(editor.elements.location.value,'Community hall');
 assert.equal(p.requests.some(r=>r.url.startsWith('/api/hub/events/locations')),false);
});

test('ordinary accounts can submit opportunities and only managers see review controls',async t=>{
 let manages=false,reviewed=false,edited=false,expired=false,finishReview;
 const item={id:'42',kind:'opportunity',title:'Help the community',description:'Pack supplies.',mode:'remote',
  audience:'all',time_zone:'UTC',deadline:null,capacity:null,
  review_status:'pending',creator_name:'Synthetic Member',revision:1,approval_required:true,make_assignment:true};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/opportunities'&&options?.method==='POST'){assert.equal(JSON.parse(options.body).deadline,'');return json({item:{id:item.id,review_status:'pending'}},201);}
  if(url==='/api/hub/opportunities/42/review'&&options?.method==='PATCH'){assert.deepEqual(JSON.parse(options.body),{decision:'approved',revision:1});reviewed=true;return new Promise(resolve=>{finishReview=resolve;});}
  if(url==='/api/hub/opportunities/42'&&options?.method==='PATCH'){edited=true;return json({ok:true});}
  if(url==='/api/hub/opportunities')return json({items:[],submissions:[reviewed?{...item,id:'43',title:'Another submission'}:item],canManage:manages});
  if(url==='/api/hub/opportunities/42')return json({item:expired?{...item,deadline:'2000-01-01T00:00:00Z'}:item,canManage:manages});
 },{withHub:true});
 p.activate();
 p.$('hubVolunteerHeading').parentElement.querySelector('button').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 const editor=content.querySelector('form[data-hub-form="activity"]');
 assert.equal(editor.querySelector('[type="submit"]').textContent,'Submit for approval');
 assert.match(content.textContent,/Your opportunity will be reviewed before it appears to others/);
 const advanced=editor.elements.approval_required.closest('details');
 assert.equal(advanced.open,false);
 assert.match(content.textContent,/Your submissions/);
 assert.equal(content.querySelector('.hub-submissions').open,false);
 assert.match(content.textContent,/Pending approval/);
 assert.equal(content.querySelector('[data-hub="signup"]'),null);
 editor.elements.title.value=item.title;
 editor.elements.description.value=item.description;
 assert.equal(editor.elements.deadline.required,false);
 editor.dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.match(p.$('hubStatus').textContent,/Submitted for approval/);
 assert.equal(content.querySelector('[data-hub="review-opportunity"]'),null);
 manages=true;expired=true;
 content.querySelector('[data-hub="back"]').click();await turn();await turn();
 content.querySelector('.hub-submissions').open=true;
 content.querySelector('[data-hub="opportunities"][data-item="42"]').click();await turn();await turn();
 assert.match(content.textContent,/deadline has passed/);assert.equal(content.querySelector('[data-hub="review-opportunity"][data-value="approved"]'),null);
 expired=false;content.querySelector('[data-hub="back"]').click();await turn();await turn();
 content.querySelector('[data-hub="opportunities"][data-item="42"]').click();await turn();await turn();
 assert.equal(content.querySelector('[data-hub="review-opportunity"][data-value="approved"]').textContent,'Approve and publish');
 assert.equal(content.querySelector('[data-hub="review-opportunity"][data-value="denied"]').textContent,'Decline');
 assert.equal(content.querySelector('[data-hub="signup"]'),null);
 const summary=content.querySelector('.hub-review-summary');assert.match(summary.textContent,/Audience/);assert.match(summary.textContent,/Require approval/);assert.match(summary.textContent,/Created on confirmation/);
 content.querySelector('form[data-hub-form="activity"]').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.equal(edited,true,'saving an existing opportunity must work with review controls present');
 content.querySelector('[data-hub="review-opportunity"][data-value="approved"]').click();await turn();
 assert.equal(content.querySelector('[data-hub="review-opportunity"][data-value="denied"]').disabled,true);
 assert.equal(content.querySelector('form[data-hub-form="activity"] button[type="submit"]').disabled,true);
 finishReview(json({ok:true}));await turn();await turn();
 assert.equal(reviewed,true);assert.equal(content.querySelector('.hub-submissions').open,true);assert.match(p.$('hubStatus').textContent,/Opportunity published/);
});

test('opportunity review refreshes the dashboard after navigating away without reopening the old page',async t=>{
 let finishReview,reviewed=false,notifications=0;
 const item={id:'42',kind:'opportunity',title:'Community event',description:'Pack supplies.',mode:'remote',audience:'all',time_zone:'UTC',
  deadline:new Date(Date.now()+86400000).toISOString(),capacity:5,taken:0,review_status:'pending',revision:1};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:reviewed?[{...item,review_status:'approved'}]:[]});
  if(url==='/api/hub/opportunities')return json({items:[],submissions:[item],canManage:true});
  if(url==='/api/hub/opportunities/42')return json({item,canManage:true});
  if(url==='/api/hub/opportunities/42/review'&&options.method==='PATCH')return new Promise(resolve=>{finishReview=()=>{reviewed=true;resolve(json({ok:true}));};});
  if(url==='/api/notifications'){notifications++;return json({notifications:[],unread_count:0,hub_unread:0});}
  if(url==='/api/hub/socials')return json({items:[['Discord','https://discord.com/invite/example','Community']]});
 },{withHub:true});
 p.activate();await turn();await turn();
 p.$('hubVolunteerHeading').parentElement.querySelector('button').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 assert.doesNotMatch(content.querySelector('.hub-submissions').textContent,/places left/);
 content.querySelector('.hub-submissions').open=true;
 content.querySelector('[data-hub="opportunities"][data-item="42"]').click();await turn();await turn();
 content.querySelector('[data-hub="review-opportunity"][data-value="approved"]').click();await turn();
 p.w.document.querySelector('[data-page-link="socials"]').click();await turn();await turn();
 const before=notifications;
 finishReview();await turn();await turn();
 assert.equal(p.w.location.pathname,'/socials');assert.match(content.textContent,/Discord/);
 assert.match(p.$('hubVolunteer').textContent,/Community event/);
 assert.ok(notifications>before);
});

test('real activity can be reported immediately without waiting for the session timer',async t=>{
 const p=await portal(t,(url,options)=>{
  if(url==='/api/session'&&options?.keepalive)return json({stage:'admin',portalVisitRecorded:true});
 });
 p.activate();
 const count=()=>p.requests.filter(r=>r.url==='/api/session'&&r.options?.keepalive).length;
 p.client.markPortalVisit({isTrusted:false,type:'pointerdown'});
 assert.equal(count(),0);
 p.client.markPortalVisit({isTrusted:true,type:'pointerdown'});
 assert.equal(count(),1);
 assert.equal(p.requests.find(r=>r.options?.keepalive).options.headers['X-TMC-Portal-Visit'],'1');
 p.client.markPortalVisit({isTrusted:true,type:'keydown'});
 assert.equal(count(),1,'activity reports are throttled');
 await turn();
 p.client.screen('locked');p.activate();
 p.client.markPortalVisit({isTrusted:true,type:'pointerdown'});
 assert.equal(count(),2,'a new session is not throttled by the previous account');
 await turn();
});
test('application review is admin-only, escapes application text and clears it on sign-out',async t=>{
 const id='11111111-1111-4111-8111-111111111111';
 let pending=true;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[],pendingApplicationCount:pending?1:0});
  if(url==='/api/hub/portal-applications')return json({configured:true,canDecide:true,items:pending?[{id,minor:true,name:'Test Applicant',reason:'<img src=x onerror=alert(1)>',consent:'Terms/Privacy test',submitted:'2026-11-30T01:08:25Z'}]:[],nextCursor:null});
  if(url==='/api/hub/portal-applications/'+id&&options.method==='POST'){assert.deepEqual(JSON.parse(options.body),{decision:'approve'});pending=false;return json({ok:true});}
 },{withHub:true});
 p.activate();await turn();await turn();
 const badge=p.$('hubPendingApplications'),card=badge.closest('button');
 assert.equal(badge.hidden,false);assert.equal(badge.textContent,'1');
 assert.match(card.getAttribute('aria-label'),/1 pending application\./);
 const nav=p.w.document.querySelector('[data-page-link="applications"]');
 assert.equal(nav.hidden,false);
 nav.click();await turn();await turn();
 const content=p.$('hubDialogContent');
 assert.match(content.textContent,/Test Applicant/);
 assert.match(content.textContent,/<img src=x onerror=alert\(1\)>/);
 assert.equal(content.querySelector('img'),null);
 assert.match(content.textContent,/Terms\/Privacy test/);
 assert.equal(content.querySelector('[name=parentalPermission]'),null);
 assert.equal(p.w.location.pathname,'/applications');
 p.w.confirm=()=>false;
 content.querySelector('[data-value="approve"]').click();await turn();
 assert.equal(pending,true);assert.equal(badge.textContent,'1');
 let expire;const originalTimer=p.w.setTimeout.bind(p.w);p.w.setTimeout=(fn,ms)=>ms===5000?(expire=fn,123456):originalTimer(fn,ms);
 p.w.confirm=()=>true;
 content.querySelector('[data-value="approve"]').click();await turn();await turn();await turn();
 assert.equal(pending,false);assert.equal(badge.hidden,true);assert.equal(badge.textContent,'');assert.equal(card.hasAttribute('aria-label'),false);
 assert.match(content.textContent,/No pending membership applications/);
 assert.equal(p.$('hubStatus').textContent,'Application approved.');assert.equal(typeof expire,'function');expire();assert.equal(p.$('hubStatus').textContent,'');
 pending=true;
 p.w.TMCHub.refreshChecklist();await turn();await turn();
 assert.equal(badge.textContent,'1');
 p.client.screen('locked');assert.equal(badge.hidden,true);assert.equal(badge.textContent,'');
 assert.equal(content.textContent,'');
 Object.assign(p.client.state,{stage:'member',admin:false,personId:'2',personName:'Ordinary member'});
 p.client.screen('member');
 await turn();await turn();
 assert.equal(nav.hidden,true);assert.equal(card.hidden,true);assert.equal(badge.hidden,true);assert.equal(badge.textContent,'');
 const previous=p.requests.filter(r=>r.url==='/api/hub/portal-applications').length;
 nav.click();await turn();
 assert.equal(p.requests.filter(r=>r.url==='/api/hub/portal-applications').length,previous);
});

test('application decisions and pagination cannot overlap and failed decisions restore controls',async t=>{
 const id='11111111-1111-4111-8111-111111111111';
 let finish,decisions=0;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[],pendingApplicationCount:11});
  if(url==='/api/hub/portal-applications')return json({configured:true,canDecide:true,items:[{id,name:'Test Applicant'}],nextCursor:id});
  if(url==='/api/hub/portal-applications/'+id&&options.method==='POST'){decisions++;return new Promise(resolve=>{finish=resolve;});}
 },{withHub:true});
 p.activate();await turn();await turn();
 p.w.document.querySelector('[data-page-link="applications"]').click();await turn();await turn();
 const content=p.$('hubDialogContent'),approve=content.querySelector('[data-value="approve"]'),reject=content.querySelector('[data-value="block"]'),more=content.querySelector('[data-hub="applications-next"]'),refresh=content.querySelector('[data-hub="applications"]');
 p.w.confirm=()=>true;approve.click();await turn();
 for(const button of [approve,reject,more,refresh])assert.equal(button.disabled,true);
 reject.click();more.click();refresh.click();await turn();
 assert.equal(decisions,1);
 assert.equal(p.requests.filter(r=>r.url.includes('portal-applications?')).length,0);
 finish(json({error:'Try again.'},503));await turn();await turn();
 assert.match(p.$('hubStatus').textContent,/Try again/);
 for(const button of [approve,reject,more,refresh])assert.equal(button.disabled,false);
});

test('refreshing membership applications and a competing decision also refresh the homepage count',async t=>{
 const id='11111111-1111-4111-8111-111111111111';
 let count=2;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[],pendingApplicationCount:count});
  if(url==='/api/hub/portal-applications')return json({configured:true,canDecide:true,items:[{id,name:'Applicant'}],nextCursor:null});
  if(url==='/api/hub/portal-applications/'+id&&options.method==='POST'){count=0;return json({error:'This application is no longer pending. Refresh the list.'},409);}
 },{withHub:true});
 p.activate();await turn();await turn();
 const badge=p.$('hubPendingApplications'),content=p.$('hubDialogContent');
 assert.equal(badge.textContent,'2');
 count=1;p.w.document.querySelector('[data-page-link="applications"]').click();await turn();await turn();
 assert.equal(badge.textContent,'1');
 count=2;content.querySelector('[data-hub="applications"]').click();await turn();await turn();
 assert.equal(badge.textContent,'2');
 p.w.confirm=()=>true;content.querySelector('[data-value="approve"]').click();await turn();await turn();
 assert.equal(badge.hidden,true);assert.match(p.$('hubStatus').textContent,/no longer pending/);
 assert.equal(content.querySelector('[data-value="approve"]').disabled,false);
});

test('a failed application request shows errors only in the view that started it',async t=>{
 let finish;
 const p=await portal(t,url=>{
  if(url==='/api/hub/portal-applications')return json({configured:true,canDecide:true,items:[],nextCursor:'00000000-0000-4000-8000-000000000010'});
  if(url==='/api/hub/portal-applications?before=00000000-0000-4000-8000-000000000010')return new Promise(resolve=>{finish=resolve;});
  if(url==='/api/hub/socials')return json({items:[['Discord','https://discord.com/invite/example','Community']]});
 },{withHub:true});
 p.activate();
 const open=name=>p.$('portalMore').querySelector('[data-page-link="'+name+'"]').click();
 open('applications');await turn();await turn();
 const more=p.$('hubDialogContent').querySelector('[data-hub="applications-next"]');
 more.click();
 finish(json({error:'Application history unavailable.'},503));await turn();await turn();
 assert.equal(p.$('hubStatus').textContent,'Application history unavailable.');
 assert.equal(more.disabled,false);

 more.click();
 open('socials');await turn();await turn();
 finish(json({error:'Application history unavailable.'},503));await turn();await turn();
 assert.equal(p.w.location.pathname,'/socials');
 assert.equal(p.$('hubStatus').textContent,'');
 assert.match(p.$('hubDialogContent').textContent,/Discord/);
});

test('application review follows the last application cursor through later pages',async t=>{
 const first='11111111-1111-4111-8111-111111111111', second='11111111-1111-4111-8111-111111111112';
 const p=await portal(t,url=>{
  if(url==='/api/hub/portal-applications')return json({configured:true,canDecide:true,items:[{id:first,name:'First application'}],nextCursor:first});
  if(url==='/api/hub/portal-applications?before='+first)return json({configured:true,canDecide:true,items:[{id:second,name:'Second application'}],nextCursor:second});
  if(url==='/api/hub/portal-applications?before='+second)return json({configured:true,canDecide:true,items:[],nextCursor:null});
 },{withHub:true});
 p.activate();p.$('portalMore').querySelector('[data-page-link="applications"]').click();await turn();await turn();
 const content=p.$('hubDialogContent'),more=()=>content.querySelector('[data-hub="applications-next"]');
 more().click();await turn();await turn();
 assert.match(content.textContent,/First application/);
 assert.match(content.textContent,/Second application/);
 more().click();await turn();await turn();
 assert.equal(more(),null);
});

test('membership applications show unverified applicants below pending applications',async t=>{
 const id='11111111-1111-4111-8111-111111111111',failedId='11111111-1111-4111-8111-111111111112';
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/portal-applications')return json({configured:true,canDecide:true,items:[],nextCursor:null,
   unverified:[
    {id,name:'Waiting Applicant',email:'waiting@example.invalid',phone:'+15555550100',birthdate:'2000-01-01',
     address:'South Jersey',reason:'I want to help.',submitted:'2026-12-06T12:00:00Z',consent:'Terms 2026',
     subscription:'No newsletter opt-in recorded',verifyStatus:'Sent',verifySentAt:'2026-12-06T12:01:00Z',
     verifyExpiresAt:'2026-12-07T12:01:00Z'},
    {id:failedId,name:'Failed Applicant',email:'failed@example.invalid',phone:'',birthdate:'2000-01-01',
     address:'',reason:'',submitted:'2026-12-06T12:00:00Z',consent:'Terms 2026',
     subscription:'No newsletter opt-in recorded',verifyStatus:'Delivery failed',verifySentAt:null,
     verifyExpiresAt:'2026-12-07T12:01:00Z',verifyError:'delivery_failed'}
   ],
   emailHistory:[{id:'1',applicationId:id,name:'Waiting Applicant',email:'waiting@example.invalid',
    kind:'verify',sentAt:'2026-12-06T12:01:00Z',canResend:true}]
  });
  return undefined;
 },{withHub:true});
 p.activate();
 p.$('portalMore').querySelector('[data-page-link="applications"]').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 assert.match(content.textContent,/Awaiting email verification \(2\)/);
 assert.match(content.textContent,/Waiting Applicant/);
 assert.match(content.textContent,/Failed Applicant/);
 assert.match(content.textContent,/waiting@example.invalid/);
 assert.doesNotMatch(content.textContent,/Recent application email history/);
 assert.ok(content.textContent.indexOf('No pending membership applications.')<content.textContent.indexOf('Awaiting email verification'));
 assert.match(content.textContent,/1 failed/);
 assert.match(content.textContent,/Sent/);
 assert.match(content.textContent,/Delivery failed/);
 assert.match(content.querySelector('.hub-application-error').textContent,/delivery_failed/);
 assert.equal(content.querySelector('button[data-hub="application-resend"]'),null);
});

test('roster search ranks names beginning with the query ahead of surname matches',async t=>{
 const p=await portal(t,url=>url==='/api/hub/roster'?json({items:[
  {id:'1',name:'Aaron Janes',roles:[],portal_type:'other'},
  {id:'2',name:'Jan Miller',roles:[],portal_type:'other'},
  {id:'3',name:'Janet Smith',roles:[],portal_type:'other'}
 ]}):undefined,{withHub:true});
 p.activate();
 p.w.document.querySelector('[data-page-link="roster"]').click();await turn();await turn();
 const content=p.$('hubDialogContent'),search=content.querySelector('[name="rosterSearch"]');
 search.value='jan';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 const results=[...content.querySelectorAll('[data-roster-member]:not([hidden])')].map(row=>row.dataset.memberName);
 assert.deepEqual(results,['Jan Miller','Janet Smith','Aaron Janes']);
});

test('roster search prioritizes the best match across active and other-account groups',async t=>{
 const p=await portal(t,url=>url==='/api/hub/roster'?json({
  items:[{id:'1',name:'Aaron Janes',roles:[],portal_type:'other'}],
  otherAccounts:[{id:'2',name:'Jan Miller',roles:[],portal_type:'other',is_active:false}]
 }):undefined,{withHub:true});
 p.activate();
 p.w.document.querySelector('[data-page-link="roster"]').click();await turn();await turn();
 const content=p.$('hubDialogContent'),search=content.querySelector('[name="rosterSearch"]');
 search.value='jan';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 const results=[...content.querySelectorAll('[data-roster-member]:not([hidden])')].map(row=>row.dataset.memberName);
 assert.deepEqual(results,['Jan Miller','Aaron Janes']);
 assert.match(content.querySelector('[data-roster-group]').textContent,/Other accounts/);
});

test('roster email dropdown sends an applicable email and disables automatic retries',async t=>{
 const personId='2',applicationId='11111111-1111-4111-8111-111111111111';
 let resent=null,confirmation='';
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/roster')return json({items:[{id:personId,name:'Example Member',roles:[],portal_type:'other',email:'member@example.invalid',
   applicationId,emailOptions:[{kind:'activate',label:'Account activation',sent:true,deliveryFailed:true,disabled:false},{kind:'onboarding',label:'Getting started',disabled:true,reason:'Automatic retry in progress'}]}]});
  if(url==='/api/hub/members/'+personId)return json({member_since:'2026-01-01'});
  if(url==='/api/hub/portal-applications/'+applicationId+'/resend'){resent=JSON.parse(options.body);return json({ok:true});}
  return undefined;
 },{withHub:true});
 p.w.confirm=message=>{confirmation=message;return true;};
 p.activate();p.w.document.querySelector('[data-page-link="roster"]').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 assert.equal(content.querySelector('[data-roster-email-kind]'),null);
 content.querySelector('[data-hub=roster-edit]').click();await turn();await turn();
 const select=p.$('personEmailKind');
 assert.equal(select.options[1].textContent,'Account activation (failed)');
 assert.equal(select.options[2].disabled,true);
 select.value='activate';select.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 p.$('personEmailSend').click();await turn();await turn();await turn();
 assert.match(confirmation,/account activation email to member@example\.invalid/);
 assert.deepEqual(resent,{kind:'activate'});
});

test('person editor email controls send reminders, preserve focus/filters, guard races and restrict non-admins',async t=>{
 let resolveReminder,failReminder=false,confirmation='',refreshSort,refreshParticipation;
 const rosterItem={id:'2',name:'Example Member',roles:[],portal_type:'other',email:'member@example.invalid',has_password:true,
  emailOptions:[{kind:'reminder',label:'Inactivity reminder',sent:false,disabled:false}]};
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/roster'||url==='/api/hub/roster?person=2')return json({items:[rosterItem]});
  if(url==='/api/hub/members/2')return json({member_since:'2026-01-01',recognition_note:''});
  if(url==='/api/people/2/reminder'&&options?.method==='POST'){
   if(failReminder)return json({error:'Reminder unavailable.'},409);
   return new Promise(resolve=>{resolveReminder=resolve;});
  }
  return undefined;
 },{withHub:true});
 p.w.confirm=message=>{confirmation=message;return false;};
 p.activate();
 p.client.state.people=[{id:'1',name:'Admin',is_admin:true},{id:'2',name:'Example Member',has_password:true}];
 p.w.document.querySelector('[data-page-link="roster"]').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 content.querySelector('[name=rosterSort]').value='oldest';
 content.querySelector('[name=rosterParticipation]').value='remote';
 p.client.openPerson(p.client.state.people[1],{member_since:'2026-01-01'},rosterItem);
 const select=p.$('personEmailKind'),send=p.$('personEmailSend');
 select.value='reminder';select.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 send.click();
 assert.match(confirmation,/inactivity reminder email to member@example\.invalid/i);
 assert.equal(p.requests.some(r=>r.url==='/api/people/2/reminder'),false,'declining confirmation never sends');
 p.w.confirm=()=>true;failReminder=true;
 send.focus();
 send.click();await turn();await turn();
 assert.equal(p.$('personEmailStatus').textContent,'Reminder unavailable.');
 assert.equal(send.disabled,false,'failed send re-enables the button for retry');
 assert.equal(p.w.document.activeElement,select,'keyboard focus returns to the email selector after a failed send');
 failReminder=false;
 send.click();await turn();
 assert.equal(typeof resolveReminder,'function');
 p.$('personDialog').close();
 resolveReminder(json({ok:true}));await turn();await turn();
 assert.equal(p.$('personEmailStatus').textContent,'','late completion does not mutate closed editor');
 p.client.openPerson(p.client.state.people[1],{member_since:'2026-01-01'},rosterItem);
 p.$('personEmailKind').value='reminder';p.$('personEmailKind').dispatchEvent(new p.w.Event('change',{bubbles:true}));
 p.$('personEmailSend').click();await turn();
 resolveReminder(json({ok:true}));await turn();await turn();
 refreshSort=content.querySelector('[name=rosterSort]').value;
 refreshParticipation=content.querySelector('[name=rosterParticipation]').value;
 assert.equal(p.$('personEmailStatus').textContent,'Email sent.');
 assert.equal(p.w.document.activeElement,p.$('personEmailKind'),'focus moves back to selector when send disables');
 assert.equal(refreshSort,'oldest');assert.equal(refreshParticipation,'remote');
 p.client.state.admin=false;p.client.state.gateType='leadership';p.client.state.personId='1';
 p.client.state.people=[{id:'1',name:'Director',roles:['Membership Director']},{id:'2',name:'Example Member'}];
 p.client.openPerson(p.client.state.people[1],{member_since:'2026-01-01'},rosterItem);
 assert.equal(p.$('personEmailControls').classList.contains('hidden'),true,'non-admins never see email controls');
});

test('person email refresh ignores stale polling responses and refreshes eligibility after failure',async t=>{
 let finishStale,rosterReads=0,sendFails=false;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/roster?person=2'){
   rosterReads++;
   if(rosterReads===1)return new Promise(resolve=>{finishStale=resolve;});
   return json({items:[{id:'2',email:'member@example.invalid',emailOptions:[
    {kind:'reminder',label:'Inactivity reminder',sent:false,disabled:true,reason:'Try again in five minutes'}
   ]}]});
  }
  if(url==='/api/people/2/reminder'&&options?.method==='POST')
   return sendFails?json({error:'Reminder unavailable.'},409):json({ok:true});
  return undefined;
 });
 p.w.confirm=()=>true;
 p.activate();
 const originalTimer=p.w.setTimeout.bind(p.w);
 let poll;
 p.w.setTimeout=(callback,delay,...args)=>delay===30000?(poll=callback,123456):originalTimer(callback,delay,...args);
 p.client.openPerson(p.client.state.people[1],null,{id:'2',email:'member@example.invalid',emailOptions:[
  {kind:'onboarding',label:'Getting started',disabled:true,reason:'Try again in five minutes'},
  {kind:'reminder',label:'Inactivity reminder',disabled:false}
 ]});
 poll();await turn();
 assert.equal(typeof finishStale,'function');
 p.$('personEmailKind').value='reminder';
 p.$('personEmailKind').dispatchEvent(new p.w.Event('change',{bubbles:true}));
 p.$('personEmailSend').click();await turn();await turn();await turn();
 finishStale(json({items:[{id:'2',email:'member@example.invalid',emailOptions:[
  {kind:'reminder',label:'Inactivity reminder',disabled:false}
 ]}]}));
 await turn();await turn();
 assert.equal(p.$('personEmailKind').querySelector('option[value="reminder"]').disabled,true,'an older poll cannot overwrite the post-send server state');
 assert.equal(p.requests.some(request=>request.url==='/api/hub/roster'),false,'eligibility checks never fetch the full roster');
 assert.equal(rosterReads,2,'one targeted poll and one post-send eligibility refresh');

 p.$('personDialog').close();
 p.client.openPerson(p.client.state.people[1],null,{id:'2',email:'member@example.invalid',emailOptions:[
  {kind:'reminder',label:'Inactivity reminder',disabled:false}
 ]});
 sendFails=true;
 p.$('personEmailKind').value='reminder';
 p.$('personEmailKind').dispatchEvent(new p.w.Event('change',{bubbles:true}));
 p.$('personEmailSend').click();await turn();await turn();await turn();
 assert.equal(p.$('personEmailKind').querySelector('option[value="reminder"]').disabled,true,'a failed request refreshes server eligibility');
 assert.equal(rosterReads,3);
 assert.match(p.$('personEmailStatus').textContent,/Reminder unavailable\./);
});

test('roster applicant dropdown exposes verification but not acknowledgement emails',async t=>{
 const applicationId='11111111-1111-4111-8111-111111111111';
 let resent=null,confirmation='';
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/roster')return json({items:[],applicants:[{
   applicationId,name:'Waiting Applicant',email:'waiting@example.invalid',status:'unverified',
   options:[{kind:'verify',label:'Email verification',sent:true,disabled:false}]
  },{
   applicationId:'22222222-2222-4222-8222-222222222222',name:'Verified Applicant',email:'verified@example.invalid',status:'pending',
   options:[{kind:'acknowledge',label:'Application received',sent:false,disabled:false}]
  }]});
  if(url==='/api/hub/portal-applications/'+applicationId+'/resend'){resent=JSON.parse(options.body);return json({ok:true});}
  return undefined;
 },{withHub:true});
 p.w.confirm=message=>{confirmation=message;return true;};
 p.activate();p.w.document.querySelector('[data-page-link="roster"]').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 assert.match(content.textContent,/Applicants \(2\)/);
 assert.match(content.textContent,/Waiting Applicant/);
 assert.match(content.textContent,/Verified Applicant/);
 const verifiedRow=content.querySelector('[data-roster-applicant][data-roster-applicant-name="Verified Applicant"]');
 assert.equal(verifiedRow.querySelector('[data-roster-email-kind]'),null);
 const row=content.querySelector('[data-roster-applicant][data-roster-applicant-name="Waiting Applicant"]');
 const select=row.querySelector('[data-roster-email-kind]');select.value='verify';select.dispatchEvent(new p.w.Event('change',{bubbles:true}));
 row.querySelector('button[data-hub="roster-email"]').click();await turn();await turn();await turn();
 assert.match(confirmation,/email verification email to waiting@example\.invalid/);
 assert.deepEqual(resent,{kind:'verify'});
 const search=content.querySelector('[name="rosterSearch"]');
 search.value='verified@example.invalid';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(content.querySelector('[data-roster-applicant][data-roster-applicant-name="Waiting Applicant"]').hidden,true);
 assert.equal(content.querySelector('[data-roster-applicant][data-roster-applicant-name="Verified Applicant"]').hidden,false);
});

test('member roster is accessible to membership managers and search filters visible names',async t=>{
 const p=await portal(t,url=>url==='/api/hub/members/2'?json({id:'2',member_since:'2026-01-01',recognition_note:''}):url==='/api/hub/roster'?json({items:[
  {id:'1',name:'Example Leader',roles:['President'],portal_type:'leadership'},
  {id:'2',name:'Example Member',roles:[],portal_type:'other',member_since:'2026-01-01',participation_mode:'remote',has_password:false}
 ]}):undefined,{withHub:true});
 p.activate();
 const nav=p.w.document.querySelector('[data-page-link="roster"]');
 const shortcut=p.w.document.querySelector('.hub-tool-grid [data-hub="roster"]');
 assert.equal(nav.hidden,false);
 assert.equal(shortcut.hidden,false);
 shortcut.click();await turn();await turn();
 const content=p.$('hubDialogContent');
 assert.equal(p.w.location.pathname,'/member-roster');
 assert.equal(content.querySelectorAll('ul[aria-label="Active members"] > li[data-roster-member]').length,2);
 assert.equal(p.$('leaders').querySelector('[data-action=editperson]'),null);
 assert.equal(p.$('addPerson'),null);
 assert.equal(nav.closest('[data-management-group]').nextElementSibling.hasAttribute('data-membership-group'),true);
 content.querySelector('[data-hub=roster-add]').click();assert.equal(p.$('personDialog').open,true);p.$('personDialog').close();
 content.querySelector('[data-hub=roster-edit][data-item="2"]').click();await turn();await turn();assert.equal(p.$('personId').value,'2');p.$('personDialog').close();
 content.querySelector('[data-hub=roster-dashboard][data-item="2"]').click();assert.equal(p.$('adminMemberDashboard').open,true);assert.match(p.$('adminMemberHeading').textContent,/Synthetic Member/);p.$('adminMemberDashboard').close();
 assert.equal(content.querySelector('.hub-roster-date time').getAttribute('datetime'),'2026-01-01');
 assert.match(content.querySelector('.hub-roster-date').textContent,/Not recorded/);
 assert.match(content.querySelectorAll('[data-roster-member]')[1].textContent,/Remote · Awaiting activation/);
 const search=content.querySelector('[name="rosterSearch"]');
 search.value='Example Leader President';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(content.querySelectorAll('[data-roster-member]:not([hidden])').length,1);
 assert.match(content.querySelector('[data-roster-count]').textContent,/1 of 2/);
 search.value='Exampel Membre';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(content.querySelectorAll('[data-roster-member]:not([hidden])').length,1);
 assert.match(content.querySelector('[data-roster-member]:not([hidden])').textContent,/Example Member/);
 search.value='REMOTE';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(content.querySelectorAll('[data-roster-member]:not([hidden])').length,1);
 assert.match(content.querySelector('[data-roster-member]:not([hidden])').textContent,/Example Member/);
 search.value='No matching name';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(content.querySelectorAll('[data-roster-member]:not([hidden])').length,0);
 assert.equal(content.querySelector('[data-roster-empty]').hidden,false);
 search.nextElementSibling.click();
 assert.equal(search.value,'');
 assert.equal(p.w.document.activeElement,search);
 assert.equal(content.querySelectorAll('[data-roster-member]:not([hidden])').length,2);
 assert.equal(content.querySelector('[data-roster-empty]').hidden,true);
 p.client.screen('locked');
 Object.assign(p.client.state,{stage:'member',admin:false,personId:'2',personName:'Example Member',gateType:'other'});
 p.client.screen('member');
 assert.equal(nav.hidden,true);assert.equal(shortcut.hidden,true);
 assert.equal(nav.closest('[data-management-group]').previousElementSibling.hasAttribute('data-membership-group'),true);
 const prior=p.requests.filter(r=>r.url==='/api/hub/roster').length;
 nav.click();await turn();
 assert.equal(p.requests.filter(r=>r.url==='/api/hub/roster').length,prior);
 Object.assign(p.client.state,{stage:'member',admin:false,personId:'2',gateType:'leadership',people:[{id:'2',name:'Example Member',roles:['Membership Director']}]});
 p.client.screen('member');assert.equal(nav.hidden,false);
 assert.equal(nav.closest('[data-management-group]').nextElementSibling.hasAttribute('data-membership-group'),true);
 nav.click();await turn();await turn();
 assert.equal(content.querySelector('[data-hub=roster-add]'),null);
 assert.ok(content.querySelector('[data-hub=roster-edit]'));
 assert.equal(content.querySelector('[data-hub=roster-dashboard]'),null);
});

test('roster account edits refresh the list and preserve search including inactive volunteers',async t=>{
 let name='Synthetic Volunteer',writes=0,reads=0;
 const people=()=>[{id:'1',name:'Synthetic Admin',roles:['President'],portal_type:'leadership',is_active:true,has_password:true},{id:'2',name,roles:[],portal_type:'other',other_label:'volunteer',is_active:false,has_password:false,participation_mode:'remote'}];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/session')return json({stage:'admin',admin:true,personId:'1',personName:'Synthetic Admin',gateType:'leadership'});
  if(url==='/api/overview?active=1')return json({people:people(),tasks:[],ranks:['President','Secretary']});
  if(url==='/api/hub/roster'){reads++;const rows=people();return json({items:[rows[0]],otherAccounts:[rows[1]]});}
  if(url==='/api/people/2'&&options.method==='PATCH'){writes++;name=JSON.parse(options.body).name;return json({ok:true});}
 },{withHub:true});
 p.activate();p.client.state.gateType='leadership';p.client.state.people=people();p.client.render();
 p.w.document.querySelector('[data-page-link=roster]').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 assert.match(content.querySelector('ul[aria-label="Other accounts"]').textContent,/Volunteer · Remote · Inactive/);
 const search=content.querySelector('[name=rosterSearch]');search.value='Volunteer';search.dispatchEvent(new p.w.Event('input',{bubbles:true}));
 assert.equal(content.querySelector('ul[aria-label="Active members"]').closest('[data-roster-group]').hidden,true);
 content.querySelector('[data-hub=roster-edit][data-item="2"]').click();
 assert.equal(p.$('personActiveToggle').textContent,'Reactivate account');
 p.$('personFirstName').value='Updated';
 p.$('personForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 for(let i=0;i<8;i++)await turn();
 assert.equal(writes,1);assert.equal(reads,2);
 assert.equal(content.querySelector('[name=rosterSearch]').value,'Volunteer');
 assert.match(content.querySelector('ul[aria-label="Other accounts"]').textContent,/Updated Volunteer/);
 assert.equal(content.querySelector('ul[aria-label="Active members"]').closest('[data-roster-group]').hidden,true);
});

test('the name suggestions allow switching between identical names before activation',async t=>{
 let activation;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/people-options?entry_type=other')return json({people:[{id:'27',name:'Portal Applicant'},{id:'28',name:'Portal Applicant'}]});
  if(url==='/api/activate'&&options.method==='POST'){
   activation=JSON.parse(options.body);
   return json({ok:true,admin:false,personId:'28',personName:'Portal Applicant',gateType:'other',otherLabel:'member'});
  }
 });
 p.w.document.querySelector('#login [data-entry-type="other"]').click();await turn();await turn();
 typeSignInName(p,'Portal Applicant');
 assert.deepEqual([...p.$('signInSuggestions').children].map(option=>option.textContent),['Portal Applicant · #27','Portal Applicant · #28']);
 p.$('signInSuggestions').firstElementChild.click();
 p.$('memberPassword').value='old account password';
 p.$('signInFullName').focus();
 p.$('signInSuggestions').lastElementChild.click();
 assert.equal(p.$('memberPassword').value,'');
 p.$('showActivation').click();
 assert.equal(p.$('activationName').textContent,'Portal Applicant · #28');
 assert.equal(p.$('activationFullName').disabled,true);
 p.$('activationCode').value='123456';
 p.$('activationPassword').value='Sole-Portal-Password';
 p.$('activationConfirm').value='Sole-Portal-Password';
 p.$('activationForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.deepEqual(activation,{entry_type:'other',person_id:'28',code:'123456',password:'Sole-Portal-Password'});
});

test('rules and offers open from existing links and both navigation menus',async t=>{
 let acknowledged=false;
 const rules=require('../content/member-rules.json');
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/rules')return json({rules,acknowledged});
  if(url==='/api/rules')return json({acknowledged});
  if(url==='/api/rules/acknowledge'&&options.method==='POST'){acknowledged=true;return json({ok:true});}
  if(url==='/api/hub/offers')return json({items:[{id:'recruitment',title:'Recruitment offer'},{id:'donation',title:'Donation offer'}]});
 },{withHub:true,withContent:true});
 p.activate();
 const d=p.w.document,content=p.$('hubDialogContent');
 assert.equal(d.getElementById('rulesAcknowledge'),null,'Rules are acknowledged only on the rules page');
 assert.ok(d.querySelector('.portal-sidebar [data-page-link="rules"]'));
 assert.ok(d.querySelector('.portal-sidebar [data-page-link="offers"]'));
 assert.ok(d.querySelector('#portalMore [data-page-link="offers"]'));
 assert.ok(d.querySelector('#portalMore [data-page-link="rules"]'));
 d.querySelector('.portal-sidebar [data-page-link="rules"]').click();await turn();await turn();
 assert.equal(p.w.location.pathname,'/member-rules');
 assert.equal(content.querySelectorAll('ol li').length,6);
 content.querySelector('[data-hub="rules-acknowledge"]').click();await turn();await turn();await turn();
 assert.equal(acknowledged,true);
 assert.match(content.textContent,/Acknowledged for current version/);
 d.querySelector('.portal-sidebar [data-page-link="offers"]').click();await turn();await turn();
 assert.equal(p.w.location.pathname,'/offers');
 assert.deepEqual([...content.querySelectorAll('img')].map(x=>x.getAttribute('src')),['/api/hub/offers/recruitment/image','/api/hub/offers/donation/image']);
 p.client.screen('locked');assert.equal(content.textContent,'');
});
test('rule editor preserves unsaved edits during reordering and saves the requested acknowledgment choice',async t=>{
 const original=require('../content/member-rules.json');
 let rules=original,rev=0,submitted;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/rules'&&options.method==='PATCH'){submitted=JSON.parse(options.body);rules=submitted.rules;rev++;return json({ok:true});}
  if(url==='/api/hub/rules')return json({rules,revision:rev,version:'1',acknowledged:false});
  if(url==='/api/rules')return json({version:'1',acknowledged:false});
 },{withHub:true,withContent:true});
 p.activate();
 p.w.document.querySelector('.portal-sidebar [data-page-link="rules"]').click();await turn();await turn();
 const content=p.$('hubDialogContent'),form=content.querySelector('[data-hub-form="rules-edit"]');
 const rows=form.querySelector('[data-rule-rows]');
 assert.deepEqual([...form.querySelectorAll('input,textarea')].slice(0,2).map(field=>field.name),['heading','intro']);
 const down=rows.firstElementChild.querySelector('[data-value="down"]');
 assert.equal(down.getAttribute('aria-label'),'Move down');assert.equal(down.title,'Move down');assert.ok(down.querySelector('svg[aria-hidden="true"]'));
 assert.equal(rows.firstElementChild.querySelector('[data-value="up"]').classList.contains('hidden'),true);
 assert.equal(rows.lastElementChild.querySelector('[data-value="down"]').classList.contains('hidden'),true);
 rows.firstElementChild.querySelector('[name="text"]').value='Updated example rule.';
 rows.firstElementChild.querySelector('[data-value="down"]').click();
 form.querySelector('[data-hub="rule-add"]').click();
 const last=rows.lastElementChild;
 assert.equal(last.querySelector('[data-value="down"]').classList.contains('hidden'),true);
 assert.equal(last.previousElementSibling.querySelector('[data-value="down"]').classList.contains('hidden'),false);
 last.querySelector('[name="label"]').value='New rule';
 last.querySelector('[name="text"]').value='New guidance.';
 form.querySelector('[name="requireAcknowledgment"]').checked=true;
 form.dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();await turn();
 assert.equal(submitted.revision,0);
 assert.equal(submitted.rules.items[1].text,'Updated example rule.');
 assert.equal(submitted.rules.items.at(-1).label,'New rule');
 assert.equal(submitted.requireAcknowledgment,true);
 assert.match(content.textContent,/Updated example rule/);
});
test('offer editor supports title updates, removal confirmation and admin-only editing',async t=>{
 let items=[{id:'recruitment',title:'Original'},{id:'donation',title:'Second'}],revision=0,updates=[];
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/offers'&&options.method==='PATCH'){
   const body=JSON.parse(options.body);updates.push(body);revision++;
   if(body.action==='update')items=items.map(x=>x.id===body.id?{...x,title:body.title}:x);
   if(body.action==='remove')items=items.filter(x=>x.id!==body.id);
   return json({ok:true});
  }
  if(url==='/api/hub/offers')return json({items,revision});
 },{withHub:true});
 p.activate();
 p.w.document.querySelector('.portal-sidebar [data-page-link="offers"]').click();await turn();await turn();
 const content=p.$('hubDialogContent');
 const form=content.querySelector('[data-hub-form="offer-edit"][data-item="recruitment"]');
 const panel=form.closest('details');
 assert.equal(panel.open,false);
 assert.equal(panel.querySelector('summary').textContent,'Manage offer');
 assert.ok(panel.querySelector('[data-hub="offer-action"][data-value="remove"]'));
 panel.open=true;
 form.querySelector('[name="title"]').value='Updated title';
 form.dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();await turn();
 assert.deepEqual(updates[0],{revision:0,action:'update',id:'recruitment',title:'Updated title'});
 p.w.confirm=()=>false;
 content.querySelector('[data-hub="offer-action"][data-value="remove"]').click();await turn();
 assert.equal(updates.length,1);
 p.w.confirm=()=>true;
 content.querySelector('[data-hub="offer-action"][data-value="remove"]').click();await turn();await turn();
 assert.equal(items.length,1);
 p.client.screen('locked');
 Object.assign(p.client.state,{stage:'member',admin:false,personId:'2',personName:'Member'});
 p.client.screen('member');
 p.w.document.querySelector('.portal-sidebar [data-page-link="offers"]').click();await turn();await turn();
 assert.equal(content.querySelector('[data-hub-form="offer-edit"]'),null);
 assert.equal(content.querySelector('[data-hub="offer-action"]'),null);
});

test('notification setup uses the existing account email without asking for input or verification',async t=>{
 let submitted;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President'],portal_type:'leadership'}],tasks:[],ranks:['President']});
  if(url==='/api/email-preferences'&&options.method==='POST'){submitted=JSON.parse(options.body);return json({ok:true,verified:true,enabled:true,announcementsEnabled:true});}
  if(url==='/api/email-preferences')return json({configured:true,email:'wix@example.org',pending:'',enabled:false,prompt:true});
  if(url==='/api/push')return json({configured:false,publicKey:null});
 });
 p.activate();p.client.state.needsEmailPrompt=true;await p.client.reload();await turn();await turn();
 assert.equal(p.$('notificationSetupDialog').open,true);
 assert.equal(p.$('setupEmailLabel').classList.contains('hidden'),true);
 assert.equal(p.$('setupEmailAddress').classList.contains('hidden'),true);
 assert.equal(p.$('setupEmailConfirmation').classList.contains('hidden'),true);
 assert.match(p.$('setupExistingEmail').textContent,/wix@example.org/);
 p.$('notificationSetupForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();
 assert.deepEqual(submitted,{email:'wix@example.org',enabled:true,announcementsEnabled:true,inactivityEnabled:true});
 assert.equal(p.$('notificationSetupDialog').open,false);
 assert.equal(p.$('emailPendingNotice').classList.contains('hidden'),true);
 p.client.screen('locked');assert.equal(p.$('setupExistingEmail').textContent,'');
 assert.equal(p.$('setupEmailAddress').value,'');
});

test('notification setup retries unavailable email preferences without dismissing setup',async t=>{
 let fail=true,skips=0;
 const p=await portal(t,url=>{
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President'],portal_type:'leadership'}],tasks:[],ranks:['President']});
  if(url==='/api/email-preferences')return fail?json({error:'Temporary failure'},503):json({configured:true,email:'existing@example.org',pending:''});
  if(url==='/api/email-preferences/skip'){skips++;return json({ok:true});}
  if(url==='/api/push')return json({configured:false});
 });
 p.activate();p.client.state.needsEmailPrompt=true;await p.client.reload();await turn();await turn();
 assert.equal(p.$('notificationSetupSave').textContent,'Retry');
 assert.equal(p.$('notificationSetupDialog').open,true);
 fail=false;p.$('notificationSetupForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));await turn();await turn();
 assert.equal(skips,0);assert.notEqual(p.$('notificationSetupSave').textContent,'Retry');
 assert.equal(p.$('setupEmailAddress').value,'existing@example.org');
 assert.equal(p.$('setupEmailAddress').classList.contains('hidden'),true);
 assert.equal(p.$('notificationSetupDialog').open,true);
});

test('refresh and donation navigation controls have accessible names',t=>{
 const dom=new JSDOM(html);t.after(()=>dom.window.close());
 for(const id of ['donationRefresh','resourcesRefresh','announcementsRefresh','donationPrevious','donationNext','copyActivation']){
  assert.ok(dom.window.document.getElementById(id).getAttribute('aria-label')?.trim(),id);
 }
});

test('grouped More menu exposes socials and member diagnostics without transmitting device details',async t=>{
 const socialItems=[['Discord','https://discord.com/invite/example','Community'],['WhatsApp','https://chat.whatsapp.com/example','Community']];
 const p=await portal(t,(url)=>url==='/api/hub/diagnostics'?json({version:'abcdef123456',builtAt:'2026-11-30T04:23:59Z',serverMetrics:{cores:2,memoryTotalBytes:12*1024**3,memoryAvailableBytes:9*1024**3,processRssBytes:300*1024**2,cpuPercent:21.5,cpuP95:24,cpuSampleCount:10,observedMinutes:10,network:{receiveMbps:1.23,sendMbps:0.12},disk:{availableBytes:30*1024**3,totalBytes:50*1024**3},eventLoopP95Ms:20.1,uptimeSeconds:600},integrationHealth:{'Email alerts':'Configured','Google Calendar':'Operational','Member resources':'Unavailable','Push alerts':'Not configured'},databaseBackup:{status:'Verified',lastSuccess:'2026-11-30T04:00:00Z'},memoryReservation:{state:'Disabled',reservedBytes:0,residentBytes:0,targetPercent:20,supported:true,enabled:false}}):url==='/api/hub/socials'?json({items:socialItems}):undefined,{withHub:true});
 p.activate();const more=p.$('portalMore');
 assert.deepEqual([...more.querySelectorAll('.portal-more-group')].map(group=>[group.querySelector('h2').textContent,[...group.querySelectorAll('[data-page-link]')].map(link=>link.dataset.pageLink)]),[["Activities",["tasks","events","opportunities"]],["Community",["announcements","library","engagement","recruitment","socials"]],["Management",["applications","roster","donations"]],["Membership",["onboarding","rules","profile","offers"]],["Account & support",["account","notifications","settings","diagnostics","signout"]]]);
 const sidebar=p.w.document.querySelector('.portal-sidebar');
 const desktopGroups=[...sidebar.querySelectorAll('.portal-nav-group')];
 const mobileGroups=[...more.querySelectorAll('.portal-more-group')];
 const links=group=>[...group.querySelectorAll('[data-page-link]')].map(link=>[link.dataset.pageLink,link.textContent,link.getAttribute('href'),link.hidden]);
 assert.deepEqual(desktopGroups.map(group=>[group.querySelector('summary').textContent.trim(),links(group)]),mobileGroups.map(group=>[group.querySelector('h2').textContent,links(group)]));
 assert.ok(desktopGroups.every(group=>group.open));
 assert.equal(sidebar.querySelectorAll('[data-page-link=signout]').length,1);
 const community=desktopGroups[1],summary=community.querySelector('summary');
 summary.click();assert.equal(community.open,false);
 assert.equal(desktopGroups[0].open,true);
 summary.click();assert.equal(community.open,true);
 summary.click();assert.equal(community.open,false);
 assert.equal(more.querySelector('[data-page-link=applications]').hidden,false);
 assert.equal(more.querySelector('[data-page-link=donations]').hidden,false);
 assert.equal(more.querySelector('[data-page-link=account]').hidden,true);
 assert.ok(more.querySelector('[data-page-link=socials]'));assert.ok(more.querySelector('[data-page-link=diagnostics]'));assert.ok(more.querySelector('[data-page-link=offers]'));
 more.querySelector('[data-page-link=socials]').click();await turn();await turn();
 const content=p.$('hubDialogContent');assert.equal(p.w.location.pathname,'/socials');
 assert.equal(community.open,true,'Navigation to a page reveals its desktop category');
 assert.deepEqual([...content.querySelectorAll('.hub-social-link')].map(link=>link.href),socialItems.map(item=>item[1]));
 assert.ok(p.requests.some(r=>r.url==='/api/hub/socials'));
 more.querySelector('[data-page-link=diagnostics]').click();await turn();await turn();
 assert.equal(p.w.location.pathname,'/diagnostics');
 const serviceStatus=content.querySelector('a[href="https://status.themoralcoalition.org/"]');
 assert.equal(serviceStatus.textContent,'Service status');assert.equal(serviceStatus.target,'_blank');
 assert.ok(serviceStatus.relList.contains('noopener'));assert.ok(serviceStatus.relList.contains('noreferrer'));
 assert.equal(content.querySelector('[data-hub="diagnostics"]').getAttribute('aria-label'),'Refresh diagnostics');
 assert.deepEqual([...content.querySelectorAll('h3')].map(heading=>heading.textContent),['Portal','This device','Integrations','Server resources','Database backups','Owner controls']);
 assert.match(content.textContent,/abcdef123456/);assert.match(content.textContent,/Logical CPU cores/);assert.match(content.textContent,/for troubleshooting only/);assert.match(content.textContent,/not sent to or stored/);assert.match(content.textContent,/12.00 GiB/);assert.match(content.textContent,/21.5%/);assert.match(content.textContent,/25.0%/);assert.match(content.textContent,/1.23 Mbps/);for(const status of ['Operational','Configured','Unavailable','Not configured'])assert.ok([...content.querySelectorAll('dd')].some(el=>el.textContent===status));assert.doesNotMatch(content.textContent,/Optional artificial allocation|Oracle Cloud metrics are authoritative/);
 p.client.screen('locked');Object.assign(p.client.state,{stage:'member',admin:false,personId:'2',personName:'Member',gateType:'other'});p.client.screen('member');
 assert.equal(more.querySelector('[data-page-link=applications]').hidden,true);
 assert.equal(more.querySelector('[data-page-link=donations]').hidden,true);
 assert.equal(more.querySelector('[data-page-link=account]').hidden,false);
 assert.deepEqual(desktopGroups.map(links),mobileGroups.map(links),'Role-specific visibility is consistent');
 more.querySelector('[data-page-link=diagnostics]').click();await turn();await turn();assert.match(content.textContent,/abcdef123456/);assert.deepEqual([...content.querySelectorAll('h3')].map(heading=>heading.textContent),['Portal','This device']);
 assert.ok(p.requests.filter(r=>r.url==='/api/hub/diagnostics').length>=2);assert.ok(p.requests.filter(r=>r.url==='/api/hub/diagnostics').every(r=>!r.options?.body));
});

test('external service status remains available when diagnostics fails to load',async t=>{
 let fail=true;
 const p=await portal(t,url=>url==='/api/hub/diagnostics'?fail?json({error:'Diagnostics unavailable.'},503):json({version:'test'}):undefined,{withHub:true});
 p.activate();const content=p.$('hubDialogContent');
 const statusLink=()=>content.querySelector('a[href="https://status.themoralcoalition.org/"]');
 p.$('portalMore').querySelector('[data-page-link=diagnostics]').click();
 assert.ok(statusLink(),'Link is available while diagnostics loads');
 await turn();await turn();
 assert.ok(statusLink(),'Link remains available on failure');
 assert.ok(content.querySelector('[data-hub=retry-page]'));
 fail=false;content.querySelector('[data-hub=retry-page]').click();await turn();await turn();
 assert.ok(statusLink());assert.match(content.textContent,/test/);
 p.w.document.querySelector('.portal-sidebar [data-page-link=home]').click();
 assert.equal(p.$('hubDialog').open,false);
});

test('attendance can be closed while responses are loading',async t=>{
 const item={id:'84',kind:'event',title:'Event',description:'Test',audience:'all',mode:'in_person',location:'Hall',meeting_url:'',starts_at:'2027-01-02T14:00:00Z',ends_at:'2027-01-02T15:00:00Z',time_zone:'UTC',capacity:null,taken:0,revision:1,published:true};
 let finish;
 const p=await portal(t,url=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events/84')return json({item,canManage:true});
  if(url==='/api/hub/events/84/participants')return new Promise(resolve=>{finish=resolve;});
 },{withHub:true});
 p.w.location.hash='#event-84';p.activate();await turn();await turn();
 const control=p.$('hubDialogContent').querySelector('[data-hub="participants"]'),panel=p.$('hubParticipants');
 control.click();await turn();assert.equal(control.disabled,false);assert.equal(control.getAttribute('aria-expanded'),'true');assert.match(panel.textContent,/Loading responses/);
 control.click();assert.equal(control.getAttribute('aria-expanded'),'false');assert.ok(panel.classList.contains('hidden'));
 finish(json({items:[{person_id:'1',name:'Late response',response:'going'}]}));await turn();await turn();
 assert.ok(panel.classList.contains('hidden'));assert.doesNotMatch(panel.textContent,/Late response/);
});

test('failed hub pages can be retried without changing their route',async t=>{
 let requests=0;
 const p=await portal(t,url=>url==='/api/hub/socials'?++requests===1?json({error:'Temporarily unavailable'},503):json({items:[['Website','https://www.themoralcoalition.org','TMC']]}):undefined,{withHub:true});
 p.activate();p.$('portalMore').querySelector('[data-page-link=socials]').click();await turn();await turn();
 assert.equal(p.w.location.pathname,'/socials');
 assert.match(p.$('hubStatus').textContent,/Temporarily unavailable/);
 p.$('hubDialogContent').querySelector('[data-hub=retry-page]').click();await turn();await turn();
 assert.equal(requests,2);assert.equal(p.w.location.pathname,'/socials');
 assert.equal(p.$('hubDialogContent').querySelector('.hub-social-link').href,'https://www.themoralcoalition.org/');
 assert.equal(p.$('hubStatus').textContent,'');
});

test('a delayed clipboard failure cannot show an activation code after sign-out',async t=>{
 let rejectCopy,prompts=0;
 const p=await portal(t);
 p.activate();p.$('personDialog').showModal();p.$('activationIssuedCode').textContent='123456';
 Object.defineProperty(p.w.navigator,'clipboard',{value:{writeText:()=>new Promise((resolve,reject)=>{rejectCopy=reject;})}});
 p.w.prompt=()=>{prompts++;};
 p.$('copyActivation').click();assert.equal(typeof rejectCopy,'function');
 p.client.screen('locked');rejectCopy(Error('Clipboard denied'));await turn();await turn();
 assert.equal(prompts,0);
});

test('activation codes clear on close and late responses cannot appear in another person editor',async t=>{
 let resolveIssue;
 const p=await portal(t,url=>url==='/api/people/2/activation'?new Promise(resolve=>{resolveIssue=resolve;}):undefined);
 p.activate();p.client.state.people[1].has_password=false;
 p.client.openPerson(p.client.state.people[1]);
 p.$('issueActivation').click();assert.equal(typeof resolveIssue,'function');
 p.$('personDialog').close();
 p.client.openPerson(p.client.state.people[0]);
 resolveIssue(json({code:'123456'}));await turn();await turn();
 assert.equal(p.$('activationIssuedCode').textContent,'');
 assert.equal(p.$('activationIssued').classList.contains('hidden'),true);
 p.$('activationIssuedCode').textContent='654321';p.$('activationIssued').classList.remove('hidden');
 p.$('personPassword').value='new-password';
 p.$('personDialog').dispatchEvent(new p.w.Event('close'));
 assert.equal(p.$('activationIssuedCode').textContent,'654321');assert.equal(p.$('personPassword').value,'new-password');
 p.$('personDialog').close();assert.equal(p.$('activationIssuedCode').textContent,'');
 p.$('activationIssuedCode').textContent='stale-code';p.client.screen('locked');assert.equal(p.$('activationIssuedCode').textContent,'');
});

test('retrying an event edit retains the expanded editor',async t=>{
 const item={id:'42',kind:'event',title:'Retry event',description:'Test event',mode:'remote',
  starts_at:'2026-12-01T15:00:00.000Z',ends_at:'2026-12-01T16:00:00.000Z',
  location:'',meeting_url:'',time_zone:'America/New_York',capacity:null,taken:0};
 let requests=0;
 const p=await portal(t,url=>{
  if(url==='/api/hub/events')return json({items:[item],canManage:true});
  if(url==='/api/hub/events/42')return ++requests===1?json({error:'Temporary failure'},503):json({item,canManage:true});
 },{withHub:true});
 p.activate();p.$('portalMore').querySelector('[data-page-link=events]').click();await turn();await turn();
 p.$('hubDialogContent').querySelector('[data-hub=edit-event]').click();await turn();await turn();
 p.$('hubDialogContent').querySelector('[data-hub=retry-page]').click();await turn();await turn();
 assert.equal(requests,2);assert.equal(p.$('hubDialogContent').querySelector('.hub-edit-event').open,true);
});

test('admins can open another member dashboard from the roster without switching identity',async t=>{
 const p=await portal(t,url=>url==='/api/hub/roster'?json({items:[{id:'2',name:'Synthetic Member',roles:[],portal_type:'other'}]}):undefined,{withHub:true});p.activate();
 p.client.state.tasks=[{id:'101',person_id:'1',title:'Private admin task',status:'current'},{id:'102',person_id:'2',title:'Member current task',status:'current',goal_count:3,progress_count:1},{id:'103',person_id:'2',title:'Member future task',status:'future'}];
 p.client.render();p.$('leaders').querySelector('[data-action="toggleassignments"][data-id="2"]').click();
 assert.equal(p.$('person-assignments-2').classList.contains('hidden'),true);
 assert.equal(p.$('leaders').querySelector('[data-action="memberdashboard"]'),null);
 assert.equal(p.$('leaders').querySelector('[data-person-id="2"] h2 button'),null);
 p.w.document.querySelector('[data-page-link=roster]').click();await turn();await turn();
 p.$('hubDialogContent').querySelector('[data-hub=roster-dashboard][data-item="2"]').click();
 assert.equal(p.$('adminMemberDashboard').open,true);
 assert.match(p.$('adminMemberHeading').textContent,/Synthetic Member/);
 assert.match(p.$('adminMemberBody').textContent,/Member current task/);
 assert.match(p.$('adminMemberBody').textContent,/Member future task/);
 assert.doesNotMatch(p.$('adminMemberBody').textContent,/Private admin task/);
 assert.equal(p.client.state.personId,'1');
 p.$('adminMemberTasks').click();assert.equal(p.$('peopleSearch').value,'Synthetic Member');
 assert.equal(p.$('person-assignments-2').classList.contains('hidden'),false);
 assert.equal(p.client.state.personId,'1');assert.equal(p.$('app').dataset.page,'tasks');
});
test('past cycles mark zero and partial progress but leave reached goals unmarked',async t=>{
 const p=await portal(t,url=>url==='/api/tasks/101/history'?json({cycles:[
 {cycle_started_at:'2026-11-07T12:00:00Z',ended_at:'2026-11-14T12:00:00Z',progress_count:3,goal_count:5,person_name:'Synthetic Admin'},
 {cycle_started_at:'2026-11-14T12:00:00Z',ended_at:'2026-11-21T12:00:00Z',progress_count:5,goal_count:5,person_name:'Synthetic Admin'},
 {cycle_started_at:'2026-11-21T12:00:00Z',ended_at:'2026-11-28T12:00:00Z',progress_count:0,goal_count:5,person_name:'Synthetic Admin'},
 {cycle_started_at:'2026-11-28T12:00:00Z',ended_at:'2026-12-05T12:00:00Z',progress_count:7,goal_count:5,person_name:'Synthetic Admin'}]}):undefined);
 p.activate();Object.assign(p.client.state.tasks[0],{goal_count:5,progress_count:0,repeat_days:7,has_history:true,cycle_started_at:'2026-11-21T12:00:00Z'});p.client.render();
 const history=p.$('leaders').querySelector('.cycle-history');history.open=true;history.dispatchEvent(new p.w.Event('toggle'));await turn();await turn();
 const rows=history.querySelectorAll('.cycle-record');
 assert.equal(rows.length,4);
 assert.deepEqual([...rows].map(row=>row.querySelector('.overdue-label')?.textContent),['Incomplete',undefined,'Incomplete',undefined]);
 assert.equal(rows[1].querySelector('strong').textContent,'5 of 5');
 assert.equal(rows[3].querySelector('strong').textContent,'7 of 5');
});

test('deadline refresh keeps past Incomplete badges separate from live Overdue badges',async t=>{
 const now=Date.now();
 const p=await portal(t,url=>url==='/api/tasks/101/history'?json({cycles:[
  {cycle_started_at:'2026-11-07T12:00:00Z',ended_at:'2026-11-14T12:00:00Z',progress_count:0,goal_count:5,person_name:'Synthetic Admin'}
 ]}):undefined);
 p.activate();
 Object.assign(p.client.state.tasks[0],{due_at:new Date(now+3600_000).toISOString(),has_history:true});
 p.client.render();
 const task=p.w.document.querySelector('#assignment-101');
 const history=task.querySelector('details');
 history.open=true;history.dispatchEvent(new p.w.Event('toggle'));await turn();await turn();
 const originalNow=p.w.Date.now;
 try{
  p.w.Date.now=()=>now+7200_000;p.client.refreshDeadlines();
  assert.equal(task.querySelector('.task-copy > .overdue-label').textContent,'Overdue');
  assert.equal(history.querySelector('.overdue-label').textContent,'Incomplete');
  p.w.Date.now=()=>now;p.client.refreshDeadlines();
  assert.equal(task.querySelector('.task-copy > .overdue-label'),null);
  assert.equal(history.querySelector('.overdue-label').textContent,'Incomplete');
 }finally{p.w.Date.now=originalNow;}
});

test('first-time setup waits for preferences and saves turning off all alerts for a verified address',async t=>{
 let resolvePreferences,posted,skipped=0;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/overview?active=1')return json({people:[],tasks:[],ranks:[]});
  if(url==='/api/push')return json({configured:false});
  if(url==='/api/email-preferences'&&options.method==='POST'){posted=JSON.parse(options.body);return json({ok:true,inactivityEnabled:false});}
  if(url==='/api/email-preferences/skip'){skipped++;return json({ok:true});}
  if(url==='/api/email-preferences')return new Promise(resolve=>{resolvePreferences=resolve;});
 });
 p.activate();p.client.state.needsEmailPrompt=true;
 await p.client.reload();await turn();
 assert.equal(p.$('setupInactivityEmail').disabled,true);
 assert.equal(p.$('notificationSetupSave').disabled,true);
 resolvePreferences(json({configured:false,email:'verified@example.org',pending:'',inactivityEnabled:true,prompt:true}));
 await turn();await turn();
 assert.equal(p.$('setupInactivityEmail').disabled,false);
 assert.equal(p.$('setupInactivityEmail').checked,true);
 p.$('setupInactivityEmail').checked=false;
 p.$('notificationSetupForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 await turn();await turn();
 assert.deepEqual(posted,{email:'verified@example.org',enabled:false,announcementsEnabled:false,inactivityEnabled:false});
 assert.equal(skipped,0);
});

test('saving cannot race a pending Skip in notification setup',async t=>{
 let finishSkip,posted=0;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/overview?active=1')return json({people:[],tasks:[],ranks:[]});
  if(url==='/api/push')return json({configured:false});
  if(url==='/api/email-preferences'&&options.method==='POST'){posted++;return json({ok:true});}
  if(url==='/api/email-preferences/skip')return new Promise(resolve=>{finishSkip=resolve;});
  if(url==='/api/email-preferences')return json({configured:true,email:'verified@example.org',pending:'',prompt:true});
 });
 p.activate();p.client.state.needsEmailPrompt=true;await p.client.reload();await turn();
 p.$('notificationSetupSkip').click();
 assert.equal(p.$('notificationSetupSave').disabled,true);
 p.$('notificationSetupForm').dispatchEvent(new p.w.Event('submit',{bubbles:true,cancelable:true}));
 const cancel=new p.w.Event('cancel',{cancelable:true});
 p.$('notificationSetupDialog').dispatchEvent(cancel);
 assert.equal(cancel.defaultPrevented,true);
 const dialog=p.$('notificationSetupDialog');
 const close=dialog.querySelector('[data-close]');
 assert.equal(close.disabled,true);
 close.click();
 dialog.dispatchEvent(new p.w.MouseEvent('click',{bubbles:true,clientX:-1}));
 assert.equal(dialog.open,true);
 await turn();assert.equal(posted,0);
 finishSkip(json({ok:true}));await turn();await turn();
 assert.equal(p.$('notificationSetupDialog').open,false);
});

test('push enrollment does not carry a delayed permission response into another account',async t=>{
 let finishPermission,subscribed=0,posts=0;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/push')return json({configured:true,publicKey:'BAbQbXL'});
  if(url==='/api/push/subscription'&&options.method==='POST'){posts++;return json({ok:true});}
 });
 p.w.PushManager=class{};
 p.w.Notification={permission:'default',requestPermission:()=>new Promise(resolve=>{finishPermission=resolve;})};
 Object.defineProperty(p.w.navigator,'serviceWorker',{configurable:true,value:{ready:Promise.resolve({
  pushManager:{getSubscription:async()=>null,subscribe:async()=>{subscribed++;return {endpoint:'https://fcm.googleapis.com/fcm/send/late'};}}
 })}});
 p.activate();p.$('pushSettingsButton').click();await turn();await turn();
 p.$('pushEnable').click();assert.equal(typeof finishPermission,'function');
 p.client.screen('locked');p.activate();
 finishPermission('granted');await turn();await turn();
 assert.equal(subscribed,0);assert.equal(posts,0);
});

test('a same-page entry link closes the tour before it opens the requested event',async t=>{
 const p=await portal(t,url=>{
  if(url==='/api/overview?active=1')return json({people:[{id:'1',name:'Synthetic Admin',roles:['President']}],tasks:[],ranks:['President']});
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/hub/events'||url==='/api/hub/events/42')return json({items:[]});
 },{withHub:true});
 p.activate();await p.client.reload();
 p.w.document.querySelector('.portal-sidebar [data-page-link=events]').click();await turn();
 p.w.document.querySelector('[data-portal-tour]').click();await turn();await turn();
 assert.equal(p.$('portalTourDialog').open,true);
 p.w.history.pushState(null,'','/events#event-42');
 p.w.dispatchEvent(new p.w.PopStateEvent('popstate'));
 await turn();await turn();
 assert.equal(p.$('portalTourDialog').open,false);
 assert.equal(p.$('app').dataset.page,'events');
 assert.ok(p.requests.some(request=>request.url==='/api/hub/events/42'));
});

test('push settings recover when the service worker never becomes ready',async t=>{
 const p=await portal(t,url=>url==='/api/push'?json({configured:true,publicKey:'BAbQbXL'}):undefined);
 p.w.PushManager=class{};
 p.w.Notification={permission:'default'};
 Object.defineProperty(p.w.navigator,'serviceWorker',{configurable:true,value:{ready:new Promise(()=>{})}});
 const nativeTimeout=p.w.setTimeout.bind(p.w);
 p.w.setTimeout=(fn,delay)=>nativeTimeout(fn,delay===8000?10:delay);
 p.activate();p.$('pushSettingsButton').click();
 await new Promise(resolve=>setTimeout(resolve,60));
 assert.match(p.$('pushMessage').textContent,/hasn’t finished preparing push alerts/);
 assert.equal(p.$('pushEnable').disabled,true);
});

test('integration outage notifications identify the integration and open Diagnostics',async t=>{
 let restored=false;
 const p=await portal(t,(url,options)=>{
  if(url==='/api/hub/dashboard')return json({events:[],opportunities:[]});
  if(url==='/api/notifications')return json({notifications:[],unread_count:1,hub_unread:1,hub_latest_id:restored?'100':'99'});
  if(url==='/api/hub/notices')return json({items:[...(restored?[{id:'100',kind:'integration',reason:'integration_cleared-1',integration_name:'Member resources',created_at:'2026-12-04T17:10:00Z',read_at:null}]:[]),{id:'99',kind:'integration',reason:'integration-1',integration_name:'Member resources',created_at:'2026-12-04T17:00:00Z',read_at:restored?'2026-12-04T17:10:00Z':null}],nextCursor:null});
  if(url==='/api/hub/notices/99/open'&&options.method==='POST')return json({kind:'integration',id:'Member resources',reason:'integration-1'});
  if(url==='/api/hub/diagnostics')return json({integrationHealth:{'Member resources':'Unavailable'}});
 },{withHub:true});
 p.activate();await p.client.refreshNotifications();
 p.$('notificationsButton').click();await turn();await turn();
 const notice=p.w.document.querySelector('.hub-extra-notices [data-item="99"]');
 assert.match(notice.textContent,/Integration issue: Member resources/);
 restored=true;await p.client.refreshNotifications({force:true});await turn();await turn();
 assert.match(p.w.document.querySelector('.hub-extra-notices [data-item="100"]').textContent,/Integration restored: Member resources/);
 assert.equal(p.w.document.querySelector('.hub-extra-notices [data-item="99"]').classList.contains('unread'),false);
 p.w.document.querySelector('.hub-extra-notices [data-item="99"]').click();await turn();await turn();
 assert.equal(p.$('hubDialogTitle').textContent,'Diagnostics');
 assert.ok(p.requests.some(r=>r.url==='/api/hub/diagnostics'));
});
