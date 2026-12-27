'use strict';
const $=id=>document.getElementById(id);
function setPasswordVisible(input,visible){
 const button=input.parentElement.querySelector('[data-password-toggle]');
 input.type=visible?'text':'password';
 button.setAttribute('aria-pressed',String(visible));
 button.setAttribute('aria-label',visible?'Hide password':'Show password');
}
function maskPasswords(){
 for(const input of document.querySelectorAll('[data-password-input][type=text]'))setPasswordVisible(input,false);
}
for(const input of document.querySelectorAll('input[type=password]')){
 input.dataset.passwordInput='';
 const wrapper=document.createElement('div');
 wrapper.className='password-field';
 input.before(wrapper);wrapper.append(input);
 wrapper.insertAdjacentHTML('beforeend','<button type="button" class="password-reveal" data-password-toggle aria-label="Show password" aria-pressed="false" aria-controls="'+input.id+'"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="password-reveal-slash" d="M3 3l18 18"/></svg></button>');
 const button=wrapper.lastElementChild;
 button.addEventListener('click',()=>{if(!input.disabled)setPasswordVisible(input,input.type==='password');});
 input.form.addEventListener('reset',()=>setPasswordVisible(input,false));
 input.form.addEventListener('submit',()=>setPasswordVisible(input,false));
 input.closest('dialog')?.addEventListener('close',()=>{if(!input.closest('dialog').open)setPasswordVisible(input,false);});
}
const state={stage:'locked',admin:false,personId:null,personName:null,otherLabel:null,gateType:'leadership',view:'current',overdueOnly:false,upcomingOnly:false,mineOnly:false,peopleFilter:'all',ranks:[],people:[],tasks:[]};
const isSignedInStage=stage=>stage==='member'||stage==='admin';
const authenticated=()=>isSignedInStage(state.stage);
const portalPages={home:'Home',tasks:'Assignments',deadlines:'Deadlines',announcements:'Announcements',events:'Events',opportunities:'Get involved',library:'Resources',resources:'Resources',recruitment:'Recruitment',engagement:'Polls & feedback',profile:'Membership history',onboarding:'Getting started',account:'Account overview',settings:'Settings',donations:'Donation log',notifications:'Notifications',applications:'Membership applications',website:'Website management',roster:'Member roster',rules:'Member Rules',offers:'Member offers',socials:'Socials',diagnostics:'Diagnostics',pos:'Register',financials:'Financials',fundraisers:'Fundraisers',more:'More'};
const landingPages=["home","tasks","deadlines","events","opportunities","announcements","library","recruitment","engagement","profile","onboarding","account","settings","donations","notifications","applications","website","roster","rules","offers","socials","diagnostics"];
const portalPanels=['announcementsDialog','resourcesDialog','hubDialog','settingsDialog','donationDialog','websiteManagementPanel','posPanel'].map($);
const portalModalSelector='dialog[open]:not([data-active-page])';
const portalLinks=new Map([...document.querySelectorAll('.portal-sidebar a[data-page-link]')].map(link=>[link.dataset.pageLink,link]));
const deadlinesLink=portalLinks.get('tasks').cloneNode(true);
deadlinesLink.href='/deadlines';deadlinesLink.dataset.pageLink='deadlines';deadlinesLink.dataset.portalAction='deadlines';delete deadlinesLink.dataset.hub;
deadlinesLink.innerHTML='<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><use href="#i-schedule"/></svg><span>Deadlines</span>';
portalLinks.get('tasks').after(deadlinesLink);portalLinks.set('deadlines',deadlinesLink);
function el(tag,props={},...children){
 const node=Object.assign(document.createElement(tag),props);
 node.append(...children);
 return node;
}

const moreGroups=[
 ['Activities',['tasks','deadlines','events','opportunities','pos']],
 ['Community',['announcements','library','engagement','recruitment','socials']],
 ['Membership',['onboarding','rules','profile','offers'],'membershipGroup'],
 ['Management',['roster','applications','financials','donations','website'],'managementGroup'],
 ['Account & support',['account','notifications','settings','support','diagnostics','signout']]
];
for(const [label,keys,group] of moreGroups){
 const grid=el('div',{className:'portal-more-grid'});
 const section=el('section',{className:'portal-more-group'},el('h3',{},label),grid);
 if(group)section.dataset[group]='';
 for(const key of keys){
  const source=portalLinks.get(key)||(['support','signout'].includes(key)?$('portalSidebar').querySelector(
   key==='support'?'a[href^="mailto:"]':'button[data-page-link="signout"]'):null);
  if(!source)continue;
  const link=source.cloneNode(true);
  link.removeAttribute('id');
  grid.append(link);
 }
 $('portalMore').append(section);
}
const providerTemplate=$('phoneProviderTemplate');
for(const provider of ['baileys','whatsapp']){
 const copy=providerTemplate.content.cloneNode(true);
 for(const field of copy.querySelectorAll('[id]'))field.id=field.id.replace(/^whatsapp/,provider);
 if(provider==='baileys')copy.querySelector('.whatsapp-link-details p').textContent=
  'Send this code only in a private chat with the bot. Never share it in a group.';
 providerTemplate.before(copy);
}
providerTemplate.remove();
const compactNav=$('compactNav');
function setCompactNav(compact){
 $('portalSidebar').classList.toggle('compact',compact);
 compactNav.setAttribute('aria-pressed',String(compact));
 compactNav.title=compact?'Expand sidebar':'Collapse sidebar';
}
for(const item of $('portalSidebar').querySelectorAll('.portal-nav-item,summary'))item.title=item.textContent.trim();
try{setCompactNav(localStorage.getItem('tmc-compact-nav')==='1');}catch{}
compactNav.onclick=()=>{
 const compact=compactNav.getAttribute('aria-pressed')!=='true';
 setCompactNav(compact);
 try{localStorage.setItem('tmc-compact-nav',compact?'1':'0');}catch{}
};
const mobileNavigation=document.querySelector('.portal-mobile-nav');
const mobileLinks=new Map([...mobileNavigation.querySelectorAll('a[data-page-link]')].map(link=>[link.dataset.pageLink,link]));
const resourceViewLinks=$('resourceViewLinks');
portalLinks.set('more',mobileLinks.get('more'));
portalLinks.set('resources',resourceViewLinks.querySelector('[data-page-link="resources"]'));
for(const link of $('portalMore').querySelectorAll('a[data-page-link]')){
 if(mobileLinks.has(link.dataset.pageLink))link.classList.add('mobile-nav-duplicate');
}
let portalNavigationRevision=0,restoringInitialRoute=false;
function navigatePortal(page,panel=null,hash='',replace=false){
 const link=portalLinks.get(page)||(page==='fundraisers'?portalLinks.get('financials'):null);
 if(!link)return;
 const app=$('app'),changed=app.dataset.page!==page;
 if(page==='deadlines'){state.upcomingOnly=true;state.overdueOnly=false;}
 else if(page==='tasks')state.upcomingOnly=false;
 if((changed||hash!==location.hash)&&!tourNavigating&&$('portalTourDialog').open)closePortalTour(false,false);
 portalNavigationRevision++;
 if(changed&&['pos','financials','fundraisers'].includes(app.dataset.page)&&!['pos','financials','fundraisers'].includes(page))window.TMCPos?.close();
 app.dataset.page=page;
 if(authenticated()&&state.personId!==null){
  const url=new URL(location.href);
  url.pathname=page==='fundraisers'?'/fundraisers':link.pathname;url.hash=hash;
  if(page!=='website')url.searchParams.delete('article');
  if(url.href!==location.href){
   const sameEntry=hash===location.hash;
   const canonicalizing=sameEntry&&(hash||url.pathname+'/'===location.pathname)||hash&&/^#(?:notice|hub-notice)-[1-9][0-9]{0,17}$/.test(location.hash);
   history[replace||restoringInitialRoute||canonicalizing||(tourNavigating&&tourReplaceHistory)?'replaceState':'pushState'](null,'',url);
   if(tourNavigating)tourReplaceHistory=true;
  }
  window.TMCHub?.rememberHash();window.TMCContent?.rememberHash();
 }
 const noticePanel=$('notificationsPanel'),fullNotifications=page==='notifications';
 const notificationParent=$(fullNotifications?'portalNotificationsHost':'portalNotificationAnchor');
 if(noticePanel.parentElement!==notificationParent)notificationParent.append(noticePanel);
 $('closeNotifications').hidden=fullNotifications;
 if(fullNotifications)toggleNotifications(true);
 const resourceViewHost=$(page==='resources'?'hubResourceViews':'libraryResourceViews');
 if(resourceViewLinks.parentElement!==resourceViewHost)resourceViewHost.append(resourceViewLinks);
 if(changed){
  $('portalPageTitle').textContent=portalPages[page];
  const moreLink=mobileLinks.has(page)?null:mobileLinks.get('more');
  for(const item of app.querySelectorAll('[data-page-link]')){
   const active=item.dataset.pageLink===page||item===moreLink||
    (page==='resources'&&item.dataset.pageLink==='library'&&item.classList.contains('portal-nav-item'))||
    (page==='fundraisers'&&item.dataset.pageLink==='financials'&&item.classList.contains('portal-nav-item'));
   if(active){
    item.setAttribute('aria-current',item.dataset.pageLink===page||item===moreLink?'page':'location');
    const group=item.closest('.portal-nav-group');
    if(group)group.open=true;
   }else item.removeAttribute('aria-current');
  }
 }
 for(const other of portalPanels){
  if(other!==panel&&other.open){delete other.dataset.activePage;other.close();}
 }
 if(changed&&authenticated()){
  if(!fullNotifications)toggleNotifications(false);
  toggleAccountMenu(false);
  $('portalWorkspace').scrollIntoView?.({block:'start'});
  if(page==='home'){
   if(state.personId!==null)$('hubWelcome').focus({preventScroll:true});
   queueMicrotask(maybePromptEmail);
  }
  if(page==='more')$('portalMoreTitle').focus({preventScroll:true});
 }
}
function showPortalPage(panel,page,hash='',replace=false){
 if(!authenticated())return;
 const entering=$('app').dataset.page!==page||!panel.open;
 navigatePortal(page,panel,hash,replace);
 panel.dataset.activePage=page;
 if(!panel.open){
  if(typeof panel.show==='function')panel.show();else panel.open=true;
 }
 if(entering){
  const heading=panel.querySelector('.dialog-heading h2');
  if(heading){heading.tabIndex=-1;heading.focus({preventScroll:true});}
 }
}
function canAccessMembershipCard(){
 const person=state.people.find(p=>same(p.id,state.personId));
 return (person?.other_label??state.otherLabel)!=='volunteer';
}
const canDo=permission=>state.permissions?.includes(permission)??state.admin;
const canOpenWebsite=()=>['website','campaigns','automations','automationEmail'].some(canDo);
function canAccessRoster(){
 if(state.canAccessRoster!==undefined)return state.canAccessRoster;
 return state.admin||state.gateType==='leadership'&&state.people.find(p=>same(p.id,state.personId))?.roles?.some(role=>
  ['President','Vice President','Executive Director','Chief Membership Officer','Membership Director'].includes(role));
}
const nameInitials=name=>name.trim().split(/\s+/,2).map(part=>part[0]||'').join('').toUpperCase();
function updatePortalIdentity(){
 const name=state.personName||'Member';
 $('portalPersonName').textContent=name;
 $('portalAvatar').textContent=nameInitials(name);
 $('accountMenuButton').setAttribute('aria-label','Account menu for '+nameInitials(name));
 $('portalPersonRole').textContent=state.admin?'Administrator':state.gateType==='leadership'?'Leadership':'Member / volunteer';
 for(const item of $('app').querySelectorAll('[data-page-link="pos"]'))item.hidden=!canDo('register')&&!canDo('fundraisers');
 for(const item of $('app').querySelectorAll('[data-page-link="financials"]'))item.hidden=!canDo('fundraisers');
 const currentPage=$('app').dataset.page;
 if(['pos','financials','fundraisers'].includes(currentPage)&&portalLinks.get(currentPage==='fundraisers'?'financials':currentPage).hidden)navigatePortal('home',null,'',true);
 const personal=state.gateType==='other'&&!state.admin&&!canDo('assignments');
 for(const item of $('app').querySelectorAll('[data-personal-only]'))item.hidden=!personal;
 for(const item of $('app').querySelectorAll('[data-leadership-only]'))item.hidden=personal;
 for(const item of $('app').querySelectorAll('[data-admin-only]'))item.hidden=item.dataset.pageLink==='website'?!canOpenWebsite():!canDo('members');
 const rosterAllowed=Boolean(canAccessRoster());
 if(!rosterAllowed&&$('personDialog').open){clearPersonMembership();$('personDialog').close();}
 for(const group of $('app').querySelectorAll('[data-management-group]')){
  const membership=group.parentElement.querySelector('[data-membership-group]');
  if(rosterAllowed){if(group.nextElementSibling!==membership)membership.before(group);}
  else if(membership.nextElementSibling!==group)membership.after(group);
 }
 for(const item of $('app').querySelectorAll('[data-roster-only]'))item.hidden=!rosterAllowed;
 $('membershipManagementShortcuts').hidden=!rosterAllowed;
 if(!rosterAllowed&&$('app').dataset.page==='roster')navigatePortal('home',null,'',true);
 const cardAllowed=canAccessMembershipCard();
 for(const item of $('app').querySelectorAll('[data-hub="card"]'))item.hidden=!cardAllowed;
 if(!cardAllowed&&$('membershipCardDialog').open)$('membershipCardDialog').close();
 if(($('app').dataset.page==='applications'&&!canDo('members'))||($('app').dataset.page==='website'&&!canOpenWebsite()))navigatePortal('home',null,'',true);
 if(!personal&&$('app').dataset.page==='account')navigatePortal('home',null,'',true);
}
for(const panel of portalPanels){
 panel.addEventListener('close',()=>{
  if(panel.open||!authenticated())return;
  if(panel.dataset.activePage===$('app').dataset.page){delete panel.dataset.activePage;navigatePortal('home');}
 });
}
function availableLandingPages(){
 return landingPages.filter(page=>portalLinks.has(page)&&!portalLinks.get(page).hidden);
}
function populateLandingPages(){
 const select=$('settingsLandingPage'),pages=availableLandingPages();
 select.replaceChildren(...pages.map(page=>new Option(portalPages[page],page)));
 select.value=pages.includes(displaySettings.landingPage)?displaySettings.landingPage:'home';
}
function restorePortalRoute(){
 if(!authenticated()||!overviewLoaded)return;
 if($('portalTourDialog').open||!$('tourResume').hidden)closePortalTour(false,false);
 if(window.TMCHub?.hasEntryLink()){
  window.TMCHub.openHash();window.TMCContent?.openLinkedAnnouncement();return;
 }
 const path=location.pathname.replace(/\/$/,'')||'/';
 if(path==='/fundraisers'){
  const financials=portalLinks.get('financials');
  if(!financials||financials.hidden){navigatePortal('home',null,'',true);return;}
  window.TMCPos?.open('fundraisers');return;
 }
 const link=[...portalLinks.values()].find(item=>item.pathname===path);
 if(!link||link.hidden){navigatePortal('home',null,'',true);return;}
 if(link.dataset.pageLink==='website'){window.TMCWebsite?.open(location.hash);return;}
 link.click();
}
$('portalSkipLink').addEventListener('click',event=>{event.preventDefault();$('portalWorkspace').focus();});
window.addEventListener('popstate',restorePortalRoute);
window.addEventListener('hashchange',()=>{
 if($('portalTourDialog').open&&window.TMCHub?.hasEntryLink())closePortalTour(false,false);
});
document.addEventListener('click',event=>{
 const link=event.target.closest('a[data-page-link]');
 if(!link)return;
 if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey){event.stopImmediatePropagation();return;}
 if(authenticated())event.preventDefault();
},true);
function handleDocumentClick(event){
 const website=event.target.closest('a[data-page-link="website"]');
 if(website&&authenticated()&&canOpenWebsite()){window.TMCWebsite?.open();return;}
 const trigger=event.target.closest('[data-portal-action]');
 if(trigger&&authenticated()){
  const action=trigger.dataset.portalAction;
  if(trigger.closest('#accountMenu'))toggleAccountMenu(false);
  if(action==='home'||action==='more'||action==='account')navigatePortal(action);
  else if(action==='deadlines'){navigatePortal('deadlines');state.view='current';state.overdueOnly=false;memberAssignmentFilter=null;$('peopleSearch').value='';render();}
  else if(action==='notifications'){navigatePortal('notifications');void refreshNotifications({force:true});}
  else if(action==='settings')$('openSettings').click();
  else if(['pos','financials'].includes(action)&&!portalLinks.get(action).hidden)window.TMCPos?.open(action);
  else if(action==='donations')openDonations();
  else if(action==='signout')$('exitButton').click();
 }
 const anchor=event.target.closest('#personalProfile a[href="#taskPageTitle"]');
 if(anchor&&authenticated()){
  event.preventDefault();
  openMyTasks();
 }
 const clearButton=event.target.closest('[data-clear-search]');
 if(clearButton&&!clearButton.disabled){
  const search=clearButton.previousElementSibling;
  if((authenticated()||(state.stage==='identity'&&search?.id==='signInFullName'&&!search.disabled))&&search?.matches('input[type=search]')){
   search.value='';search.dispatchEvent(new Event('input',{bubbles:true}));search.focus();
  }
 }
 const start=event.target.closest('[data-portal-tour]'),install=event.target.closest('[data-portal-install]');
 if(start){
  if(start.id==='settingsTourButton'&&!$('tourResume').hidden)closePortalTour(false,false);
  if($('tourResume').hidden)void openPortalTour(false,start);
  else $('tourResumeButton').click();
 }else if(install){
  openInstallHome(install);
 }else if(event.target.closest('[data-dismiss-install]')){
  const promo=event.target.closest('[data-install-recommendation]');
  hideInstallRecommendation();
  (promo?.closest('dialog')?.querySelector('#notificationSetupSave,[data-portal-tour]')??$('hubWelcome')).focus({preventScroll:true});
 }
 const menu=$('resourcesList').querySelector('.resource-file-actions[open]');
 if(menu&&!menu.contains(event.target))menu.open=false;
 if(!event.target.closest('.notifications-area'))toggleNotifications(false);
 if(!event.target.closest('.account-menu-area'))toggleAccountMenu(false);
}
document.addEventListener('click',handleDocumentClick);

const entryButtons=document.querySelectorAll('#login [data-entry-type]');
let failedSignIns=0;
function resetSignInStatus(){failedSignIns=0;$('signInServiceStatus').classList.add('hidden');}
function signInControls(){
 return [$('memberForm').querySelector('button[type="submit"]'),...['identityBack','showActivation','memberPassword','signInAccountNumber','signInFullName','clearSignInSearch'].map($)];
}
let sessionVersion=0,overviewRevision=0,overviewLoaded=false,lockPending=false,emailPromptShownFor=null;
let emailPendingState=null,emailResendTimer=null,emailStatusRevision=0;
const DEFAULT_DISPLAY=Object.freeze({appearance:'light',timeFormat:'12h',dateFormat:'short',timeZone:'auto',landingPage:'home'});
const shortDateFormatter=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',year:'numeric'});
const numberFormatter=new Intl.NumberFormat();
const formatNumber=value=>numberFormatter.format(Number(value));
function downloadBlob(blob,filename,revokeMs=5000){
 const url=URL.createObjectURL(blob),link=document.createElement('a');
 try{
  link.href=url;link.download=filename;document.body.append(link);link.click();
 }finally{
  link.remove();setTimeout(()=>URL.revokeObjectURL(url),revokeMs);
 }
}
async function copyText(value){
 try{await navigator.clipboard.writeText(value);return true;}
 catch{return false;}
}
const timeFormatters=Object.freeze({
 '12h':new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit',hour12:true}),
 '24h':new Intl.DateTimeFormat(undefined,{hour:'numeric',minute:'2-digit',hour12:false})
});
let displaySettings={...DEFAULT_DISPLAY},settingsPersonId=null,settingsSavePending=null,discordAdminSavePending=null;
let whatsappAdminRevision=0,whatsappAdminRequest=null;
let preferredDateFormatter=null,preferredTimeFormatters=null,preferredDateParts=null;
const systemAppearance=window.matchMedia?.('(prefers-color-scheme: dark)');
const displayZone=()=>displaySettings.timeZone==='auto'?Intl.DateTimeFormat().resolvedOptions().timeZone||'UTC':displaySettings.timeZone;
const zoneCity=id=>id.split('/').at(-1).replaceAll('_',' ');
let availableZones;
function timeZoneIds(current){
 if(!availableZones){
  const common=['UTC','America/New_York','America/Chicago','America/Denver','America/Los_Angeles',
   'America/Phoenix','America/Anchorage','Pacific/Honolulu','America/Toronto','America/Vancouver',
   'Europe/London','Europe/Paris','Africa/Lagos','Asia/Kolkata','Asia/Tokyo','Australia/Sydney'];
  const supported=typeof Intl.supportedValuesOf==='function'?Intl.supportedValuesOf('timeZone'):[];
  availableZones=[...new Set([...common,...supported.sort((a,b)=>zoneCity(a).localeCompare(zoneCity(b)))])];
 }
 return availableZones.includes(current)?availableZones:[current,...availableZones];
}
function applyTheme(){const theme=displaySettings.appearance==='system'?(systemAppearance?.matches?'dark':'light'):displaySettings.appearance;document.documentElement.dataset.theme=theme;document.documentElement.style.colorScheme=theme;}
systemAppearance?.addEventListener?.('change',()=>{if(displaySettings.appearance==='system')applyTheme();});
function configureDisplayZone(zone){
 if(zone==='auto'){preferredDateFormatter=preferredTimeFormatters=preferredDateParts=null;return;}
 preferredDateFormatter=new Intl.DateTimeFormat(undefined,{timeZone:zone,month:'short',day:'numeric',year:'numeric'});
 preferredTimeFormatters={'12h':new Intl.DateTimeFormat(undefined,{timeZone:zone,hour:'numeric',minute:'2-digit',hour12:true}),'24h':new Intl.DateTimeFormat(undefined,{timeZone:zone,hour:'numeric',minute:'2-digit',hour12:false})};
 preferredDateParts=new Intl.DateTimeFormat('en-US',{timeZone:zone,calendar:'gregory',numberingSystem:'latn',year:'numeric',month:'2-digit',day:'2-digit'});
}
function displayDateParts(date){
 if(!preferredDateParts)return {year:date.getFullYear(),month:date.getMonth()+1,day:date.getDate()};
 const parts=Object.fromEntries(preferredDateParts.formatToParts(date).map(({type,value})=>[type,value]));
 return {year:Number(parts.year),month:Number(parts.month),day:Number(parts.day)};
}
const emptyResourceListing=()=>({
 files:[],searchNames:[],cards:[],emptyMessage:null,renderedOrder:'name-asc',visibleCount:0,lastSearchQuery:null,
 nextPageToken:null,loadedPageTokens:new Set(),loadingMore:false,upload:null,favoriteIds:new Set()
});
const resources={...emptyResourceListing(),fileById:new Map(),path:[],folderId:null,revision:0,scope:'member',
 historyCursor:null,historyLoaded:false,historyLoading:false,historyRefreshPending:false,historyRevision:0};
const resourceNameOrder=new Intl.Collator(undefined,{numeric:true,sensitivity:'base'});
const inFlight={};
function trackInFlight(owner,key,pending){
 owner[key]=pending;
 const clear=()=>{if(owner[key]===pending)owner[key]=null;};
 void pending.then(clear,clear);
 return pending;
}
function makeGuard(check){
 const version=sessionVersion;
 return ()=>version===sessionVersion&&check();
}
// Start work synchronously so browser permission prompts retain the user gesture.
async function runAction(setBusy,onError,work,guard=()=>true){
 const version=sessionVersion;
 const active=()=>version===sessionVersion&&guard();
 setBusy(true);
 try{await work(version);}
 catch(error){if(active())onError(error.message);}
 finally{if(active())setBusy(false);}
}
function renderDl(className,fields,{rowClass='',format=escapeHtml}={}){
 const attr=rowClass?' class="'+rowClass+'"':'';
 const rows=fields.map(([label,value])=>`<div${attr}><dt>${escapeHtml(label)}</dt><dd>${format(value)}</dd></div>`);
 return `<dl class="${className}">${rows.join('')}</dl>`;
}
function setControlsDisabled(controls,disabled){
 for(const control of controls)(typeof control==='string'?$(control):control).disabled=disabled;
}
function temporarilyDisable(controls){
 const enabled=[...controls].filter(control=>!control.disabled);
 setControlsDisabled(enabled,true);
 return ()=>setControlsDisabled(enabled.filter(control=>control.isConnected),false);
}
function setFormBusy(form,busy,selector='input:not([type="hidden"]),textarea,select,button[type="submit"]'){
 setControlsDisabled($(form).querySelectorAll(selector),busy);
}
const AUDIENCE_LABELS={all:'Everyone',leadership:'Leadership',other:'Members & volunteers'};
let videoPreviewRequest=0;
let activeVideoView=null,videoViewHeartbeat=null;
function createVideoViewId(){
 return window.crypto?.randomUUID?.()||Date.now().toString(16)+'-'+Math.random().toString(16).slice(2,18).padEnd(16,'0');
}
function videoTicketPath(id,viewId){
 return resourcePath('/'+encodeURIComponent(id)+'/video-ticket')+'&view='+encodeURIComponent(viewId);
}
async function requestVideoDownload(id){
 const current=activeVideoView;
 if(current?.id===id&&current.scope===resources.scope)return api(videoTicketPath(id,current.viewId));
 const view={id,scope:resources.scope,viewId:createVideoViewId()};
 try{return await api(videoTicketPath(id,view.viewId));}
 finally{releaseVideoView(view);}
}
function closeVideoView(){
 const view=activeVideoView;
 activeVideoView=null;
 clearInterval(videoViewHeartbeat);videoViewHeartbeat=null;
 if(view)releaseVideoView(view);
}
function releaseVideoView(view){
 // keepalive lets this cleanup request finish even while the page closes.
 const url='/api/resources/'+encodeURIComponent(view.id)+'/video-close?scope='+view.scope;
 void fetch(url,{method:'POST',credentials:'same-origin',cache:'no-store',keepalive:true,
  headers:{'Content-Type':'application/json'},body:JSON.stringify({view_id:view.viewId})}).catch(()=>{});
}
function clearResourcePreview(){
 closeVideoView();
 // Removing a playing element alone may leave its media fetch running.
 // Reset the source first so closing, replacing or locking releases it.
 const stage=$('resourcePreviewStage');
 for(const video of stage.querySelectorAll('video')){
  video.pause();video.removeAttribute('src');video.load();
 }
 stage.replaceChildren();
 stage.classList.remove('resource-alpha');
}
function resetResourceHistory(){
 resources.historyRevision++;
 resources.historyLoaded=false;resources.historyLoading=false;resources.historyRefreshPending=false;
 resources.historyCursor=null;
 $('resourcesHistoryList').replaceChildren();
 const more=$('resourcesHistoryMore');
 more.disabled=false;
 more.classList.add('hidden');
}
function getMemberResources(){
 return inFlight.resources||trackInFlight(inFlight,'resources',api('/api/resources?scope=member'));
}
const pendingRequests=new Map();
const sessionChannel=typeof BroadcastChannel==='function'?new BroadcastChannel('tmc-session'):null;
const tasksByPerson=new Map();
let indexedTasks=null,indexedTaskCount=0,upcomingRefreshAt=Infinity,lastTaskRenderAt=Date.now();
const archive={tasks:[],nextCursor:null,loaded:false,loading:false,revision:0,rendered:null,focusedId:null,focusedTask:null};
let highlightedTaskId=null;
const collapsedAssignments=new Map();
let archiveUndoTimer=null;
const trash={items:[],nextCursor:null,loaded:false,loading:false,revision:0};
const activity={items:[],nextCursor:null,loaded:false,loading:false,revision:0,renderedCount:0,renderDateFormat:null,renderTimeFormat:null};
const emptyNotifications=()=>({items:[],unread:0,latestId:null,initialized:false,loading:false,rendered:null,
 nextCursor:null,loadingMore:false,expanded:false,historyError:'',refreshError:''});
const notifications={...emptyNotifications(),revision:0,moreRevision:0};
const taskActions=new Set();
const donations={page:null,requested:null,cell:null,loading:false,saving:false,revision:0};

function resetPagedCollection(cache,key='items'){
 cache[key]=[];
 cache.nextCursor=null;
 cache.loaded=false;
 cache.loading=false;
 cache.revision++;
 if(key==='tasks'){
  cache.rendered=null;cache.focusedId=null;cache.focusedTask=null;
  clearTimeout(archiveUndoTimer);archiveUndoTimer=null;
 }
}

const personCategory=person=>person?.portal_type==='leadership'?'Leadership':person?.other_label==='volunteer'?'Volunteer':'Member';
const participationLabel=(mode,fallback='')=>mode==='in_person'?'In-person':mode==='remote'?'Remote':fallback;
const taskDueTimestamp=task=>{
 const date=task.due_at||(task.due_date?task.due_date+'T23:59:59':null);
 return date?Date.parse(date):NaN;
};
function resetTaskHistory(){
 resetPagedCollection(archive,'tasks');
 resetPagedCollection(trash);
 resetPagedCollection(activity);
}
const HTML_ESCAPES=Object.freeze({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'});
const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>HTML_ESCAPES[c]);
const controlIcons=Object.freeze({"refresh":"M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8 M21 3v5h-5 M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16 M8 16H3v5","up":"M12 19V5 M5 12l7-7 7 7","down":"M12 5v14 M5 12l7 7 7-7","left":"M15 18l-6-6 6-6","right":"M9 18l6-6-6-6","edit":"M13.5 6.5l4 4 M4 20l4.5-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20z","remove":"M6 6l12 12 M18 6L6 18","trash":"M4 7h16 M9 7V4h6v3 M6 7l1 13h10l1-13 M10 11v5 M14 11v5","copy":"M9 8h10v12H9z M15 8V4H5v12h4","link":"M10 13l4-4 M8 16l-1 1a4 4 0 0 1-6-6l4-4a4 4 0 0 1 6 0 M13 8l1-1a4 4 0 0 1 6 6l-4 4a4 4 0 0 1-6 0","download":"M12 3v12 M7 10l5 5 5-5 M4 16v4h16v-4","star":"m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z","external":"M14 3h7v7 M21 3 10 14 M10 3H3v18h18v-7",
 calendar:"M4 5h16v16H4z M4 10h16 M8 3v4 M16 3v4", more:"M5 12h.01 M12 12h.01 M19 12h.01"});
const controlIcon=name=>`<svg class="ui-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="${controlIcons[name]}"/></svg>`;
const same=(a,b)=>String(a)===String(b);
const personSearchText=name=>name.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase().trim().replace(/\s+/g,' ');
const normalizedPersonNames=new WeakMap();
function searchablePersonName(person){
 const cached=normalizedPersonNames.get(person);
 if(cached?.name===person.name)return cached.text;
 const text=personSearchText(person.name);
 normalizedPersonNames.set(person,{name:person.name,text});
 return text;
}
let rankedRoles=null,rolePositions=new Map();
function rolePosition(role){
 if(rankedRoles!==state.ranks){
  rankedRoles=state.ranks;
  rolePositions=new Map(state.ranks.map((name,index)=>[name,index]));
 }
 return rolePositions.get(role);
}
const rankOrder=p=>rolePosition(p.roles?.[0])??999;
const roleLabel=role=>{const index=rolePosition(role);return index===undefined?role:`${role} (#${index+1})`;};
const byRank=(a,b)=>rankOrder(a)-rankOrder(b)||a.name.localeCompare(b.name);
function tasksFor(personId,status){
 if(indexedTasks!==state.tasks||indexedTaskCount!==state.tasks.length){
  tasksByPerson.clear();
  for(const task of state.tasks){
   const id=String(task.person_id);
   let statuses=tasksByPerson.get(id);
   if(!statuses){statuses=new Map();tasksByPerson.set(id,statuses);}
   let group=statuses.get(task.status);
   if(!group){group=[];statuses.set(task.status,group);}
   group.push(task);
  }
  indexedTasks=state.tasks;
  indexedTaskCount=state.tasks.length;
 }
 return tasksByPerson.get(String(personId))?.get(status)||[];
}
function formattedDate(s,withTime=false){
 if(!s)return '';
 const instant=withTime||String(s).includes('T');
 const date=new Date(instant?s:String(s).slice(0,10)+'T12:00:00');
 if(!Number.isFinite(date.getTime()))return '';
 const {dateFormat,timeFormat}=displaySettings;
 let shown;
 if(dateFormat==='short')shown=(instant&&preferredDateFormatter?preferredDateFormatter:shortDateFormatter).format(date);
 else{
  const parts=instant?displayDateParts(date):{year:date.getFullYear(),month:date.getMonth()+1,day:date.getDate()};
  const m=String(parts.month).padStart(2,'0'),d=String(parts.day).padStart(2,'0'),y=parts.year;
  shown=dateFormat==='dmy'?d+'/'+m+'/'+y:dateFormat==='iso'?y+'-'+m+'-'+d:m+'/'+d+'/'+y;
 }
 if(withTime)shown+=' · '+(preferredTimeFormatters||timeFormatters)[timeFormat].format(date);
 return shown;
}
const dateString=s=>formattedDate(s);
const dateTimeString=s=>formattedDate(s,true);
function applyDisplaySettings(next,rerender=true){
 const updated={...DEFAULT_DISPLAY,...next};
 if(updated.timeZone!==displaySettings.timeZone){
  try{configureDisplayZone(updated.timeZone);}catch{updated.timeZone='auto';configureDisplayZone('auto');}
 }
 const changedFormats=updated.timeFormat!==displaySettings.timeFormat||
  updated.dateFormat!==displaySettings.dateFormat||updated.timeZone!==displaySettings.timeZone;
 displaySettings=updated;
 applyTheme();
 if(changedFormats&&rerender&&authenticated()){
  archive.rendered=null;
  for(const el of $('leaders').querySelectorAll('.cycle-record time[datetime]'))el.textContent=dateString(el.dateTime);
  render();
  if(trash.loaded)renderTrash();
  notifications.rendered=null;renderNotifications();
  window.TMCContent?.onDisplaySettingsChange?.();
  window.TMCHub?.onRender();window.TMCHub?.refreshNoticeTimes?.();
  for(const el of document.querySelectorAll('#resourcesHistoryList time[datetime],#activityEntries time[datetime]'))el.textContent=dateTimeString(el.dateTime);
  activity.renderDateFormat=displaySettings.dateFormat;activity.renderTimeFormat=displaySettings.timeFormat;
  if(emailPendingState)showPendingEmail(emailPendingState);
 }
}
async function loadAccountSettings(force=false){
 if(!authenticated())return null;
 restoreTourDraft();
 const id=String(state.personId),version=sessionVersion,tourRevision=tourPreferenceRevision;
 if(settingsSavePending){
  await settingsSavePending;
  if(version!==sessionVersion||id!==String(state.personId)||!authenticated())return null;
 }
 if(!force&&settingsPersonId===id)return displaySettings;
 if(inFlight.settings)return inFlight.settings;
 const pending=(async()=>{
  try{
   const data=await api('/api/settings');
   if(version!==sessionVersion||id!==String(state.personId))return null;
   if(!data.preferences||typeof data.preferences!=='object')throw Error('Invalid settings response.');
   settingsPersonId=id;
   if(data.portalTour==='complete')commitTourStep('complete');
   else if(!tourSavePending&&!tourStepUnsynced&&tourRevision===tourPreferenceRevision)portalTourStep=data.portalTour||null;
   if(tourStepUnsynced)saveTourStep(portalTourStep);
   updateStartActions();
   applyDisplaySettings(data.preferences);
   return displaySettings;
  }catch{return null;}
 })();
 return trackInFlight(inFlight,'settings',pending);
}
function overdueAt(now=Date.now()){
 const today=localDateParts(new Date(now)).date;
 return t=>t.status==='current'&&!t.repeat_days&&(t.due_at?new Date(t.due_at).getTime()<now:!!(t.due_date&&String(t.due_date)<today));
}
function localDateParts(value){const date=new Date(value),pad=n=>String(n).padStart(2,'0');return {date:`${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}`,time:`${pad(date.getHours())}:${pad(date.getMinutes())}`};}
function notice(msg,undoId=null){
 const el=$('notice');el.textContent=msg;
 if(undoId){const button=document.createElement('button');button.type='button';button.className='toast-undo';button.dataset.undoId=String(undoId);button.textContent='Undo';el.appendChild(button);}
 el.classList.remove('hidden');clearTimeout(notice.timer);
 notice.timer=setTimeout(()=>el.classList.add('hidden'),undoId?8500:3500);
}
function setTaskActionPending(id,pending){
 const key=String(id);
 if(pending)taskActions.add(key);else taskActions.delete(key);
 for(const row of [$('assignment-'+key),$('completed-assignment-'+key)]){
  for(const control of row?.querySelectorAll('[data-task-write]')||[])control.disabled=pending;
 }
 const undo=$('notice').querySelector('[data-undo-id]');
 if(undo?.dataset.undoId===key)undo.disabled=pending;
}
function finishTaskAction(id,version){if(version===sessionVersion)setTaskActionPending(id,false);}
let personEmailRefreshTimer;
function resetPersonEmailControls(){
 clearTimeout(personEmailRefreshTimer);
 const emailSelect=$('personEmailKind'),emailSend=$('personEmailSend');
 emailSelect.onchange=null;emailSend.onclick=null;
 emailSelect.disabled=false;emailSend.disabled=true;
 emailSelect.replaceChildren();$('personEmailStatus').textContent='';
}
function clearPrivateData(){
 window.TMCPos?.close();
 if($('pageFinder').open)$('pageFinder').close();
 $('findResults').replaceChildren();$('findQuery').value='';
 for(const group of document.querySelectorAll('.portal-nav-group'))group.open=false;
 videoPreviewRequest++;
 sessionVersion++;
 for(const panel of portalPanels)delete panel.dataset.activePage;
 portalVisitRevision=1;reportedPortalVisitRevision=0;lastVisitReportAt=0;
 resources.revision++;
 resources.scope='member';resources.path=[];resources.folderId=null;
 resetResourceHistory();
 inFlight.resources=null;
 resetResourceListing();
 $('resourcesScope').value='member';$('resourcesSearch').value='';$('resourcesSort').value='name-asc';$('resourcesHistoryPanel').open=false;
 pushPublicKey=null;setPushWriting(false);
 resetNotificationSetup();
 resetPortalTour();clearAdminMemberDashboard();
 memberAssignmentFilter=null;collapsedAssignments.clear();
 clearResourcePreview();
 $('resourcePreviewDownload').removeAttribute('href');
 resetResourceUpload();$('resourcesFile').disabled=false;$('resourcesUpload').disabled=false;
 window.TMCContent?.onLock();
 window.TMCHub?.clear();
 window.TMCWebsite?.clear();
 Object.assign(donations,{page:null,requested:null,cell:null,loading:false,saving:false,revision:donations.revision+1});
 $('donationValue').value='';
 updateDonationControls();
 for(const [controller,path] of pendingRequests)if(path!=='/api/lock')controller.abort();
 Object.assign(state,{admin:false,permissions:undefined,owner:false,permissionLabels:null,canAccessRoster:undefined,personId:null,personName:null,otherLabel:null,gateType:'leadership',view:'current',overdueOnly:false,upcomingOnly:false,mineOnly:false,peopleFilter:'all',ranks:[],people:[],tasks:[]});
 overviewLoaded=false;inFlight.overview=null;highlightedTaskId=null;
 $('peopleSearch').value='';
 tasksByPerson.clear();indexedTasks=null;indexedTaskCount=0;upcomingRefreshAt=Infinity;
 taskActions.clear();
 resetTaskHistory();
 Object.assign(notifications,emptyNotifications());
 notifications.revision++;notifications.moreRevision++;
 $('notificationsButton').setAttribute('aria-label','Notifications');toggleNotifications(false);
 resetSignInStatus();
 setControlsDisabled(signInControls(),false);
 $('app').classList.remove('personal-profile-mode');
 navigatePortal('home');
 document.querySelectorAll('[data-password-input],input[type="hidden"]').forEach(input=>{input.value='';});
 clearPersonMembership();clearActivationCode();resetPersonEmailControls();delete $('deletePerson').dataset.personName;
 setControlsDisabled(['issueActivation','personActiveToggle','deletePerson','emailPendingResend'],false);
 setTaskEditorBusy(false);$('progressForm').querySelector('button[type=submit]').disabled=false;
 $('archiveToggle').open=false;$('activityToggle').open=false;$('trashToggle').open=false;
 $('downloadBackup').removeAttribute('href');
 resetReportExport();
 emailPromptShownFor=null;emailStatusRevision++;inFlight.email=null;emailPendingState=null;clearTimeout(emailResendTimer);emailResendTimer=null;
 settingsPersonId=null;inFlight.settings=null;settingsSavePending=null;discordAdminSavePending=null;applyDisplaySettings(DEFAULT_DISPLAY,false);
 $('settingsLandingPage').replaceChildren(new Option('Home','home'));
 clearAccountSessions();
 $('discordSettingsButton').disabled=$('discordAdminButton').disabled=false;
 closeDiscordSettings();closeDiscordAdmin();clearWhatsappSettings();
 $('settingsAdmin').hidden=$('discordAdminSection').hidden=$('whatsappAdminSection').hidden=$('dataSettingsSection').hidden=true;
 resetSettingsSections();
 $('discordMessage').textContent=$('discordCounts').textContent='';

 $('changePasswordSave').disabled=false;$('changePasswordSave').textContent='Change password';$('changePasswordButton').disabled=false;
 setChangePasswordDisabled(false);
 clearTimeout(notice.timer);
 for(const id of ['pushDialog','notificationSetupDialog','installHomeDialog','resourcePreviewDialog','resourcesDialog','donationDialog','personDialog','taskDialog','progressDialog','emailDialog','settingsDialog','deactivateDialog','changePasswordDialog'])$(id).close();
 for(const id of ['memberForm','activationForm','personForm','taskForm','progressForm','emailForm','settingsForm','deactivateForm','changePasswordForm'])$(id).reset();
 for(const id of ['resourcesPath','donationGrid','donationTab','notificationsList','leaders','archivedTasks','activityEntries','trashEntries','taskPerson','personRoles'])$(id).replaceChildren();
 for(const id of ['resourcesScope','donationEdit','overviewError','clearPeopleSearch','notificationsFooter','loadNotificationsMore','notificationBadge','personalProfile','loadArchiveMore','loadActivityMore','activityToggle','overdueFilter','trashToggle','loadTrashMore','adminTools','downloadBackup','notice','emailPendingNotice'])$(id).classList.add('hidden');
 $('accountMenuButton').setAttribute('aria-label','Account menu');
 for(const id of ['pushMessage','installHomeInstructions','resourcePreviewMessage','resourcesMessage','donationMessage','notificationsHistoryError','notificationBadge','portalPersonName','portalPersonRole','portalAvatar','signedInName','loginError','memberError','personError','personVisitStats','taskError','progressError','progressTaskTitle','progressGoal','progressReset','notice','emailMessage','changePasswordMessage','settingsMessage','deactivateMessage','emailPendingMessage'])$(id).textContent='';
}
function setChangePasswordDisabled(disabled){
 setFormBusy('changePasswordDialog',disabled,'input,button[data-close],#changePasswordCancel,button[data-password-toggle]');
}
function toggleAccountMenu(open=false){
 $('accountMenu').classList.toggle('hidden',!open);
 $('accountMenuButton').setAttribute('aria-expanded',String(open));
}
function screen(stage){
 maskPasswords();
 toggleAccountMenu(false);
 const firstPersonalLogin=isSignedInStage(stage)&&!authenticated();
 if(stage==='locked'||(authenticated()&&!isSignedInStage(stage)))clearPrivateData();
 if(firstPersonalLogin)resetSignInStatus();
 state.stage=stage;
 if(firstPersonalLogin){state.mineOnly=stage==='member';state.view='current';state.overdueOnly=false;state.upcomingOnly=false;}
 for(const name of ['loading','login','identity','activation','app'])$(name).classList.add('hidden');
 $(stage==='locked'?'login':stage==='identity'?'identity':stage==='activation'?'activation':isSignedInStage(stage)?'app':'loading').classList.remove('hidden');
 if(authenticated()){render();updateStartActions();window.TMCContent?.onRender();window.TMCHub?.onRender();}
}
function lockStatus(message,retry=false){
 $('loginError').textContent=message;
 for(const button of entryButtons)button.disabled=lockPending;
 $('retryLock').classList.toggle('hidden',!retry);
}
function broadcastSession(type){sessionChannel?.postMessage({type});}
async function lockPortal(){
 if(inFlight.lock)return inFlight.lock;
 lockPending=true;screen('locked');lockStatus('Signing out…');broadcastSession('locking');
 return trackInFlight(inFlight,'lock',(async()=>{
  try{
   await api('/api/lock',{method:'POST'});
   lockPending=false;lockStatus('');broadcastSession('locked');
  }catch{
   lockStatus('Couldn’t finish signing out. Try again when you’re connected.',true);
   broadcastSession('lock-failed');
  }
 })());
}
function apiJson(path,method,body,options){
 return api(path,{method,...(body===undefined?{}:{body:JSON.stringify(body)}),...options});
}
async function api(path,{timeoutMs=15000,csv=false,...options}={}){
 if(lockPending&&path!=='/api/lock')throw Error('Please retry sign out before signing in.');
 const version=sessionVersion,controller=new AbortController();
 let timedOut=false;
 const timeout=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
 pendingRequests.set(controller,path);
 try{
  // A shared browser session can change before another tab learns about it.
  const expectedAccount=authenticated()&&state.personId!==null&&path!=='/api/session'&&path!=='/api/lock'
   ?{'X-TMC-Expected-Account':String(state.personId)}:{};
  const headers={Accept:'application/json',...(options.body?{'Content-Type':'application/json'}:{}),...expectedAccount,...options.headers};
  const r=await fetch(path,{...options,credentials:'same-origin',cache:'no-store',headers,signal:controller.signal});
  if(version!==sessionVersion&&path!=='/api/lock')throw Error('Session changed. Please sign in again.');
  let data={};
  if(csv&&r.ok){
   if(!/^text\/csv(?:;|$)/i.test(r.headers.get('content-type')||''))throw Error('Unexpected report response. Please try again.');
   data=await r.blob();
  }else if(r.status!==204){
   if(!/application\/(?:[\w.+-]+\+)?json\b/i.test(r.headers.get('content-type')||''))throw Error('Unexpected server response. Refresh the page and try again.');
   try{data=await r.json();}catch{throw Error('Invalid server response. Refresh the page and try again.');}
   if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid server response. Refresh the page and try again.');
  }
  if(version!==sessionVersion&&path!=='/api/lock')throw Error('Session changed. Please sign in again.');
  if(r.status===401&&!['/api/member','/api/activate','/api/session','/api/lock'].includes(path)){
   screen('locked');
   try{await refreshSession();}catch{}
  }
  if(r.status===409&&data.code==='account_changed'){
   try{
    await refreshSession();
    if(authenticated())void reload().catch(()=>{});
   }catch{screen('locked');}
  }
  if(!r.ok){
   const error=Error(data.error||(r.status===401?'Your session has ended. Please sign in again.':'Couldn’t save. Try again.'));
   error.status=r.status;
   throw error;
  }
  return data;
 }catch(error){
  if(timedOut)throw Error('Request timed out. Check your connection before trying again.');
  if(controller.signal.aborted)throw Error('Session changed. Please sign in again.');
  if(error instanceof TypeError)throw Error('Connection unavailable. Try again.');
  throw error;
 }finally{clearTimeout(timeout);pendingRequests.delete(controller);}
}
let portalVisitRevision=1,reportedPortalVisitRevision=0,lastVisitReportAt=0;
function reportPortalVisit(){
 if(!authenticated()||lockPending||portalVisitRevision===reportedPortalVisitRevision||Date.now()-lastVisitReportAt<60000)return;
 lastVisitReportAt=Date.now();
 const version=sessionVersion,revision=portalVisitRevision;
 // Keepalive requests are not aborted by the pagehide session cleanup.
 void fetch('/api/session',{credentials:'same-origin',cache:'no-store',keepalive:true,headers:{'X-TMC-Portal-Visit':'1'}})
  .then(async response=>{
   const recorded=response.ok&&(await response.json()).portalVisitRecorded===true;
   if(version!==sessionVersion)return;
   if(recorded)reportedPortalVisitRevision=Math.max(reportedPortalVisitRevision,revision);
   else lastVisitReportAt=0;
  })
  .catch(()=>{if(version===sessionVersion)lastVisitReportAt=0;});
}
function markPortalVisit(event){
 if(!event.isTrusted||document.visibilityState==='hidden')return;
 portalVisitRevision++;
 if(event.type!=='visibilitychange')reportPortalVisit();
}
for(const type of ['pointerdown','keydown','wheel','visibilitychange'])document.addEventListener(type,markPortalVisit,{passive:true});
function setAccess(user){
 state.permissions=user.permissions;
 state.owner=Boolean(user.owner);
 state.permissionLabels=user.permissionLabels;
 state.canAccessRoster=user.canAccessRoster;
 $('deactivateAccount').hidden=state.owner;
}
async function refreshSession(){
 const revision=portalVisitRevision;
 const report=revision!==reportedPortalVisitRevision&&document.visibilityState!=='hidden'&&
  (!authenticated()||Date.now()-lastVisitReportAt>=60000);
 const r=await api('/api/session',report?{headers:{'X-TMC-Portal-Visit':'1'}}:{});
 if(report&&r.stage!=='locked'&&r.portalVisitRecorded!==false){
  reportedPortalVisitRevision=Math.max(reportedPortalVisitRevision,revision);
  lastVisitReportAt=Date.now();
 }
 if(r.stage!=='locked'&&!isSignedInStage(r.stage))throw Error('Invalid session response.');
 const gateType=r.gateType||'leadership';
 const sameSession=authenticated()&&same(r.personId,state.personId)&&r.stage===state.stage&&
  gateType===state.gateType&&Boolean(r.admin)===state.admin&&Boolean(r.owner)===Boolean(state.owner)&&
  r.canAccessRoster===state.canAccessRoster&&JSON.stringify(r.permissions)===JSON.stringify(state.permissions);
 const redraw=!sameSession||r.personName!==state.personName||(r.otherLabel||null)!==state.otherLabel;
 if(authenticated()&&!sameSession)clearPrivateData();
 setAccess(r);
 Object.assign(state,{gateType,preview:r.preview===true,otherLabel:r.otherLabel||null,admin:Boolean(r.admin),
  personId:r.personId||null,personName:r.personName||null,needsEmailPrompt:Boolean(r.emailPrompt)});
 if(redraw)screen(r.stage);
 return r;
}
function signInIdentity(nameField,numberField){
 const accountNumber=$(numberField).value.trim().replace(/^#/,'');
 return {name:$(nameField).value.trim(),...(accountNumber?{account_number:accountNumber}:{})};
}
// Only prefixes within the edit limit can lead to a match. Preserve adjacent
// transpositions while skipping cells outside that diagonal band.
function nameDistance(a,b,limit){
 if(Math.abs(a.length-b.length)>limit)return Infinity;
 let previous=Array.from({length:Math.min(b.length,limit)+1},(_,i)=>i),older=null;
 for(let i=1;i<=a.length;i++){
  const row=[i];
  const start=Math.max(1,i-limit),end=Math.min(b.length,i+limit);
  for(let j=start;j<=end;j++){
   row[j]=Math.min((previous[j]??Infinity)+1,(row[j-1]??Infinity)+1,(previous[j-1]??Infinity)+(a[i-1]!==b[j-1]));
   if(i>1&&j>1&&a[i-1]===b[j-2]&&a[i-2]===b[j-1])row[j]=Math.min(row[j],(older[j-2]??Infinity)+1);
  }
  older=previous;previous=row;
 }
 return previous[b.length]<=limit?previous[b.length]:Infinity;
}
function nameMatchScore(query,name,tokens=query.split(' ')){
 if(name===query)return 0;
 if(name.startsWith(query))return 1;
 if(name.includes(query))return 2;
 if(tokens.every(token=>name.includes(token)))return 3;
 if(query.length<3)return Infinity;
 const limit=query.length>=6?2:1;
 const distance=Math.min(nameDistance(query,name,limit),nameDistance(query,name.slice(0,query.length),limit),
  ...(tokens.length===1?name.split(' ').map(word=>Math.min(nameDistance(query,word,limit),nameDistance(query,word.slice(0,query.length),limit))):[]));
 return Number.isFinite(distance)?4+distance:Infinity;
}
function refreshDeadlines(){
 if(!authenticated())return;
 const now=Date.now();
 let overdueChanged=false;
 if(state.overdueOnly||(!state.mineOnly&&state.view==='current')){
  const before=overdueAt(lastTaskRenderAt),after=overdueAt(now);
  overdueChanged=state.tasks.some(task=>before(task)!==after(task));
 }
 if(state.upcomingOnly&&now>=upcomingRefreshAt||overdueChanged){
  render();window.TMCContent?.onRender();return;
 }
 const today=localDateParts(new Date(now)).date;
 let filterChanged=false;
 for(const time of $('leaders').querySelectorAll('time.due[datetime]')){
  const late=state.view==='current'&&(time.dateTime.includes('T')?new Date(time.dateTime).getTime()<now:time.dateTime<today);
  const wasLate=time.classList.contains('overdue');
  time.classList.toggle('overdue',late);
  if(wasLate!==late){
   filterChanged=true;
   const task=time.closest('.task');
   const label=task?.querySelector('.task-copy > .overdue-label');
   if(late&&!label)task?.querySelector('.task-copy strong')?.insertAdjacentHTML('afterend','<span class="overdue-label">Overdue</span>');
   else if(!late)label?.remove();
  }
 }
 if(filterChanged&&(state.overdueOnly||(!state.mineOnly&&state.view==='current')))render();
 window.TMCContent?.onRender();
}
function reload(options){
 return trackInFlight(inFlight,'overview',loadOverview(options));
}
async function loadOverview({background=false}={}){
 const version=sessionVersion,revision=++overviewRevision,initialNavigation=portalNavigationRevision;
 const initialHome=location.pathname==='/'&&!location.search&&!location.hash;
 let d;
 try{
  d=await api('/api/overview?active=1');
  if(version!==sessionVersion||revision!==overviewRevision||!authenticated())return;
  if(!Array.isArray(d.people)||!Array.isArray(d.tasks)||!Array.isArray(d.ranks))throw Error('Invalid portal response.');
 }catch(error){
  if(version===sessionVersion&&revision===overviewRevision&&authenticated()&&!overviewLoaded&&!state.people.length&&!state.tasks.length)
   $('overviewError').classList.remove('hidden');
  throw error;
 }
 const firstOverview=!overviewLoaded;
 overviewLoaded=true;$('overviewError').classList.add('hidden');
 // Merge visit-only changes before comparing the profiles. Avoid copying
 // both rosters just to omit these two fields on each background poll.
 if(canDo('members')){
  if($('personDialog').open)updatePersonVisitStats(d.people.find(p=>same(p.id,$('personId').value)));
  if(background&&d.people.length===state.people.length){
   for(let i=0;i<d.people.length;i++){
    const person=state.people[i],next=d.people[i];
    if(person.id!==next.id)break;
    person.portal_visit_count=next.portal_visit_count;
    person.portal_activity_at=next.portal_activity_at;
   }
  }
 }
 const peopleChanged=background&&JSON.stringify(d.people)!==JSON.stringify(state.people);
 if(background&&!peopleChanged&&JSON.stringify(d.tasks)===JSON.stringify(state.tasks)&&JSON.stringify(d.ranks)===JSON.stringify(state.ranks)){
  refreshDeadlines();renderAdminMemberSummary();return;
 }
 let archiveChanged=!background||peopleChanged||d.tasks.length!==state.tasks.length;
 if(!archiveChanged){
  const previousIds=new Set(state.tasks.map(task=>String(task.id)));
  archiveChanged=d.tasks.some(task=>!previousIds.has(String(task.id)));
 }
 state.people=d.people;state.tasks=d.tasks;state.ranks=d.ranks;
 if(archiveChanged){
  resetTaskHistory();
 }
 render();renderAdminMemberSummary();window.TMCContent?.onRender();window.TMCHub?.onRender();
 if(firstOverview&&location.pathname!=='/'&&!window.TMCHub?.hasEntryLink()&&$('app').dataset.page==='home'){
  // Sign-in already started the dashboard requests. Only reuse those results
  // during this synchronous navigation, never on refresh or back/forward.
  restoringInitialRoute=true;
  try{restorePortalRoute();}finally{restoringInitialRoute=false;}
 }
 if(!background){
  const navRevision=portalNavigationRevision;
  const useLandingPage=firstOverview&&initialHome&&initialNavigation===navRevision&&!window.TMCHub?.hasEntryLink()&&$('app').dataset.page==='home';
  void loadAccountSettings().then(settings=>{
   if(!useLandingPage||version!==sessionVersion||navRevision!==portalNavigationRevision||!authenticated()||
    location.pathname!=='/'||location.search||location.hash||document.querySelector(portalModalSelector))return;
   const page=settings?.landingPage;
   if(page!=='home'&&availableLandingPages().includes(page)){
    restoringInitialRoute=true;
    try{portalLinks.get(page).click();}finally{restoringInitialRoute=false;}
   }
  });
  refreshNotifications();refreshEmailStatus();maybePromptEmail();
 }
}
function toggleNotifications(open){if($('app').dataset.page==='notifications')open=true;const panel=$('notificationsPanel');if(!open&&panel.contains(document.activeElement))$('notificationsButton').focus();panel.classList.toggle('hidden',!open);$('notificationsButton').setAttribute('aria-expanded',String(open));}
function notificationMessage(item){
 const who=same(item.actor_id,state.personId)?'You':item.actor_name;
 const title='“'+item.task_title+'”';
 switch(item.kind){
  case 'assigned':return who+' assigned you '+title+'.';
  case 'reassigned':return who+' reassigned '+title+' to you.';
  case 'unassigned':return who+' reassigned '+title+' to someone else.';
  case 'deadline':return who+' changed the deadline for '+title+'.';
  case 'reminder':return 'Reminder: '+title+' is due soon.';
  case 'automatic':return 'New assignment: '+title+'.';
  case 'missed':return 'The previous cycle of '+title+' was incomplete. Review the new cycle or request help.';
  case 'overdue':return title+' is overdue. Update your progress or request help.';
  case 'escalated':return title+' is at least a week overdue for '+who+'. Please follow up.';
  case 'blocked':return who+' reported '+title+' as blocked.';
  case 'unblocked':return who+' unblocked '+title+'.';
  case 'need_help':return who+' needs help with '+title+'.';
  case 'cant_do':return who+' cannot do '+title+'.';
  default:return who+' completed '+title+'.';
 }
}
function renderNotifications(){
 const badge=$('notificationBadge');badge.textContent=notifications.unread>99?'99+':String(notifications.unread);badge.classList.toggle('hidden',!notifications.unread);
 $('notificationsButton').setAttribute('aria-label',notifications.unread?`Notifications, ${notifications.unread} unread`:'Notifications');
 $('markNotificationsRead').disabled=!notifications.unread;
 const more=$('loadNotificationsMore');
 more.classList.toggle('hidden',!notifications.nextCursor);
 more.disabled=notifications.loadingMore;
 more.textContent=notifications.loadingMore?'Loading…':'Show older notifications';
 const errors=[notifications.historyError,notifications.refreshError].filter(Boolean).join(' ');
 $('notificationsHistoryError').textContent=errors;
 $('notificationsHistoryError').classList.toggle('hidden',!errors);
 $('notificationsFooter').classList.toggle('hidden',!notifications.nextCursor&&!errors);
 const content=JSON.stringify(notifications.items);
 if(content!==notifications.rendered){$('notificationsList').innerHTML=notifications.items.length?notifications.items.map(item=>`<article class="notification-item${item.read_at?'':' unread'}"><button type="button" class="hub-notice" data-hub="notice" data-item="${escapeHtml(item.id)}"><span>${escapeHtml(notificationMessage(item))}</span><time datetime="${escapeHtml(item.created_at)}">${dateTimeString(item.created_at)}</time></button></article>`).join(''):'<p class="notifications-empty portal-empty-state">No notifications yet.</p>';notifications.rendered=content;}
}
async function refreshNotifications({force=false}={}){
 if(!authenticated()||(notifications.loading&&!force)||document.visibilityState==='hidden')return;
 const version=sessionVersion,revision=++notifications.revision;notifications.loading=true;
 try{
  const data=await api('/api/notifications');if(version!==sessionVersion||revision!==notifications.revision||!authenticated())return;
  if(!Array.isArray(data.notifications)||!Number.isSafeInteger(data.unread_count)||data.unread_count<0)throw Error('Couldn’t load notifications.');
  const newest=data.notifications[0];
  const hasNew=notifications.initialized&&newest&&(notifications.latestId===null||BigInt(newest.id)>BigInt(notifications.latestId));
  if(hasNew&&!same(newest.actor_id,state.personId))notice(notificationMessage(newest));
  const latest=data.notifications.slice(0,15);
  const browsing=notifications.expanded||notifications.loadingMore;
  const recentIds=browsing?new Set(latest.map(item=>String(item.id))):null;
  if(browsing&&notifications.items.length&&!notifications.items.slice(0,15).some(item=>recentIds.has(String(item.id)))){
   // The newest page no longer overlaps this history. Restart from the fresh
   // cursor rather than silently hide a gap after many incoming notices.
   notifications.moreRevision++;notifications.loadingMore=false;notifications.expanded=false;
   notifications.items=latest;notifications.nextCursor=data.next_cursor||null;
   notifications.historyError='';
  }else if(browsing){
   // Preserve the old page boundary while an older-page fetch is in flight.
   let older=notifications.items.filter(item=>!recentIds.has(String(item.id)));
   if(data.unread_count===0&&older.some(item=>!item.read_at)){
    const readAt=latest[0]?.read_at||new Date().toISOString();
    older=older.map(item=>item.read_at?item:{...item,read_at:readAt});
   }
   notifications.items=[...latest,...older];
  }else{
   notifications.items=latest;
   notifications.nextCursor=data.next_cursor||null;
  }
  notifications.unread=data.unread_count;notifications.latestId=newest?.id||notifications.latestId;notifications.initialized=true;notifications.refreshError='';renderNotifications();
  window.TMCHub?.onNotificationCounts(data);
  if(hasNew)reload({background:true}).catch(()=>{});
 }catch{if(version===sessionVersion&&revision===notifications.revision&&!$('notificationsPanel').classList.contains('hidden')){
  if(notifications.items.length){notifications.refreshError='Couldn’t refresh notifications. Try again.';renderNotifications();}
  else{notifications.rendered=null;$('notificationsList').textContent='Couldn’t load notifications. Try again.';}
 }}
 finally{if(version===sessionVersion&&revision===notifications.revision)notifications.loading=false;}
}
async function loadOlderNotifications(){
 if(!authenticated()||notifications.loadingMore||!notifications.nextCursor)return;
 const version=sessionVersion,revision=++notifications.moreRevision,cursor=notifications.nextCursor;
 notifications.loadingMore=true;notifications.historyError='';renderNotifications();
 try{
  const data=await api('/api/notifications?before='+encodeURIComponent(cursor));
  if(version!==sessionVersion||revision!==notifications.moreRevision||!authenticated())return;
  if(!Array.isArray(data.notifications)||!('next_cursor' in data)||
   (data.next_cursor!==null&&!/^[1-9][0-9]{0,17}$/.test(data.next_cursor)))
   throw Error('Invalid notification history response.');
  const existing=new Set(notifications.items.map(item=>String(item.id)));
  const readAt=notifications.unread===0?new Date().toISOString():null;
  for(const item of data.notifications){
   if(!existing.has(String(item.id)))notifications.items.push(readAt&&!item.read_at?{...item,read_at:readAt}:item);
  }
  notifications.nextCursor=data.next_cursor;
  notifications.expanded=true;
  notifications.rendered=null;
 }catch(error){
  if(version===sessionVersion&&revision===notifications.moreRevision)
   notifications.historyError=error.message;
 }finally{
  if(version===sessionVersion&&revision===notifications.moreRevision){
   notifications.loadingMore=false;renderNotifications();
  }
 }
}
function taskProgress(t){
 const goal=Number(t.goal_count),count=Number(t.progress_count)||0;
 if(!(goal>0))return '';
 const percent=Math.min(100,Math.round(count/goal*100));
 return `<div class="task-progress"><div class="progress-count"><span>${formatNumber(count)} of ${formatNumber(goal)}</span><span>${percent}%</span></div><progress value="${Math.min(count,goal)}" max="${goal}" aria-label="${escapeHtml(t.title)} progress">${percent}%</progress></div>`;
}
function taskRow(t,p,isOverdue){
 const taskId=escapeHtml(t.id),taskTitle=escapeHtml(t.title);
 const disabled=taskActions.has(String(t.id))?' disabled':'';
 const owns=same(p.id,state.personId),repeating=!!t.repeat_days;
 const repeat=repeating?`<span class="due">Every ${t.repeat_days} ${t.repeat_days===1?'day':'days'}${t.repeat_at?' · Resets: '+dateTimeString(t.repeat_at):' · Starts when current'}</span>`:'';
 const progressAction=owns&&!t.blocked_at&&t.goal_count&&(!repeating||t.status==='current')?`<button class="primary" type="button" data-action="progress" data-id="${taskId}">Update progress</button>`:'';
 const doneAction=owns&&!t.blocked_at&&!t.goal_count?`<button class="primary" type="button" data-action="complete" data-id="${taskId}" data-task-write${disabled}>Done</button>`:'';
 const blockAction=owns&&!t.blocked_at?`<button class="inline-button" type="button" data-action="block" data-id="${taskId}" data-task-write${disabled}>Report an issue</button>`:'';
 const unblockAction=owns&&t.blocked_at?`<button class="primary" type="button" data-action="unblock" data-id="${taskId}" data-task-write${disabled}>Unblock</button>`:'';
 const blocked=t.blocked_at?`<span class="blocked-label">Blocked</span>${t.blocked_reason?`<p class="blocked-reason">${escapeHtml(t.blocked_reason)}</p>`:''}`:'';
 const response=t.response_status||'accepted';
 const responseText=response==='need_help'?'Need Help':response==='cant_do'?'Can’t Do':null;
 const responseLabel=responseText?`<span class="response-label">${responseText}</span>`:'';
 const responseNote=t.response_note?`<p class="response-note">Response note: ${escapeHtml(t.response_note)}</p>`:'';
 const noteAction=owns&&response!=='accepted'?`<button class="inline-button" type="button" data-action="response-note" data-id="${taskId}" data-task-write${disabled}>${t.response_note?'Edit note':'Add explanation'}</button>`:'';
 const help=owns?`<details class="task-help" data-task-id="${taskId}">
  <summary>Help &amp; status</summary><div class="task-help-actions">
   <label class="task-response">Response<select data-response-for="${taskId}" aria-label="Response to ${taskTitle}" data-task-write${disabled}>
    <option value="accepted"${response==='accepted'?' selected':''}>Accepted</option>
    <option value="need_help"${response==='need_help'?' selected':''}>Ask for help</option>
    <option value="cant_do"${response==='cant_do'?' selected':''}>Can’t complete</option>
   </select></label>${noteAction}${blockAction}
  </div></details>`:'';
 const edit=canDo('assignments')?`<button class="inline-button icon-control" type="button" data-action="edit" data-id="${taskId}" aria-label="Edit assignment" title="Edit assignment">${controlIcon('edit')}</button>`:'';
 const history=t.has_history?`<details class="cycle-history" data-task-id="${taskId}" data-cycle="${escapeHtml(t.cycle_started_at||t.repeat_at||'')}"><summary>Past cycles</summary><div class="cycle-history-list"></div></details>`:'';
 const late=isOverdue(t);
 const deadline=!repeating&&(t.due_at||t.due_date)?`<time class="due${late?' overdue':''}" datetime="${escapeHtml(t.due_at||t.due_date)}">Due ${t.due_at?dateTimeString(t.due_at):dateString(t.due_date)}</time>`:'';
 const calendar=owns&&(t.due_at||t.due_date)?`<button class="inline-button icon-control" type="button" data-hub="task" data-item="${taskId}" aria-haspopup="dialog" aria-controls="hubAssignmentDialog" aria-label="Calendar options for ${taskTitle}" title="Calendar options">${controlIcon('calendar')}</button>`:'';
 const lateLabel=late?'<span class="overdue-label">Overdue</span>':'';
 const schedule=repeat||deadline+(t.repeat_months?' · '+({1:'Monthly',3:'Quarterly',12:'Annually'})[t.repeat_months]:'');
 const dueRow=schedule?`<div class="task-deadline">${schedule}${calendar}</div>`:'';
 return `<li class="task${same(t.id,highlightedTaskId)?' hub-highlight':''}" id="assignment-${taskId}" tabindex="-1"><div class="task-copy"><strong>${taskTitle}</strong>${lateLabel}${responseLabel}${responseNote}${blocked}${taskDocument(t)}${t.notes?`<p>${escapeHtml(t.notes)}</p>`:''}${taskProgress(t)}${dueRow}${history}${help}</div><div class="task-actions">${edit}${unblockAction}${progressAction}${doneAction}</div></li>`;
}
function setPersonAssignmentsCollapsed(id,collapsed){
 id=String(id);
 collapsedAssignments.set(id,collapsed);
 const list=$('person-assignments-'+id);
 if(!list)return;
 list.classList.toggle('hidden',collapsed);
 list.closest('.person').querySelector('[data-action="toggleassignments"]')?.setAttribute('aria-expanded',String(!collapsed));
}
function render(){
 if(!authenticated())return;
 const profileOnly=state.gateType==='other'&&!state.admin&&!canDo('assignments');
 $('app').classList.toggle('personal-profile-mode',profileOnly);
 $('personalProfile').classList.toggle('hidden',!profileOnly);
 const destination=profileOnly?$('profileAssignments'):$('mainAssignmentsAnchor');
 const workspace=$('assignmentsWorkspace');
 if(workspace.parentElement!==destination)destination.append(workspace);
 if(profileOnly)state.mineOnly=true;
 const leaders=$('leaders'),active=document.activeElement;
 const focusedButton=leaders.contains(active)&&active.matches('button[data-action]')?{...active.dataset}:null;
 const focusedHistory=leaders.contains(active)?active.closest('.cycle-history')?.dataset.taskId:null;
 const focusedHelp=leaders.contains(active)?active.closest('.task-help')?.dataset.taskId:null;
 const focusedResponse=focusedHelp&&active.matches('select[data-response-for]');
 const focusedAssignment=highlightedTaskId&&active?.id==='assignment-'+highlightedTaskId?active.id:null;
 const histories=new Map([...leaders.querySelectorAll('.cycle-history[open]')].map(details=>[details.dataset.taskId,details]));
 const openHelp=new Set([...leaders.querySelectorAll('.task-help[open]')].map(details=>details.dataset.taskId));
 lastTaskRenderAt=Date.now();
 const isOverdue=overdueAt(lastTaskRenderAt);
 upcomingRefreshAt=Infinity;
 const upcomingCache=state.upcomingOnly?new Map():null;
 const now=Date.now(),week=now+7*86400000;
 const upcomingFor=person=>{
  const id=String(person.id);
  if(!upcomingCache.has(id)){
   upcomingCache.set(id,tasksFor(id,'current').filter(task=>{
    const due=taskDueTimestamp(task);
    if(!Number.isFinite(due))return false;
    upcomingRefreshAt=Math.min(upcomingRefreshAt,due>week?due-7*86400000:due>=now?due+1:Infinity);
    return due>=now&&due<=week;
   }));
  }
  return upcomingCache.get(id);
 };
 state.admin=state.stage==='admin';$('adminTools').classList.toggle('hidden',!canDo('assignments'));
 $('activityToggle').classList.toggle('hidden',!canDo('reports'));
 $('trashToggle').classList.toggle('hidden',!canDo('assignments'));
 $('donationOriginal').classList.toggle('hidden',!state.admin);
 $('mineFilter').setAttribute('aria-pressed',String(state.mineOnly));
 $('teamFilter').setAttribute('aria-pressed',String(!state.mineOnly));
 $('peopleSearch').closest('.people-search-wrap').hidden=state.mineOnly&&!$('peopleSearch').value;
 const windowButton=$('clearTaskWindow');
 windowButton.hidden=!state.upcomingOnly&&(!state.overdueOnly||canDo('assignments'));
 if(!windowButton.hidden)windowButton.textContent=(state.upcomingOnly?'Due within 7 days':'Overdue')+' — Show all';
 const overdueFilter=$('overdueFilter');
 overdueFilter.classList.toggle('hidden',!canDo('assignments'));
 const reports=canDo('reports'),backupLink=$('downloadBackup');
 backupLink.classList.toggle('hidden',!reports);if(reports)backupLink.setAttribute('href','/api/admin/export');else backupLink.removeAttribute('href');
 $('settingsAdmin').hidden=!state.admin&&!reports;
 if(!state.admin&&!$('discordAdminSection').hidden)closeDiscordAdmin();
 $('discordAdminSection').hidden=!state.admin;$('dataSettingsSection').hidden=!reports;
 if(!state.admin&&!$('whatsappAdminSection').hidden)closeWhatsappAdmin();
 $('whatsappAdminSection').hidden=!state.admin;
 if($('settingsDialog').querySelector('[data-settings-tab][aria-current=true]')?.closest('[hidden]'))resetSettingsSections();
 else syncSettingsMobileNav();
 $('areaFilterGroup').classList.toggle('hidden',!canDo('assignments')||state.mineOnly);
 $('areaFilter').value=canDo('assignments')?state.peopleFilter:'all';
 overdueFilter.setAttribute('aria-pressed',String(state.overdueOnly));
 overdueFilter.classList.toggle('selected',state.overdueOnly);
 $('signedInName').textContent=state.personName||'';
 updatePortalIdentity();
 $('taskPageTitle').textContent=state.upcomingOnly?'Upcoming deadlines':profileOnly?'My assignments':'Assignments';
 if(profileOnly){
  const person=state.people.find(p=>same(p.id,state.personId));
  const name=state.personName||person?.name||'My profile';
  const initials=nameInitials(name);
  const participation=person?.participation_mode;
  const ownCurrent=tasksFor(state.personId,'current');
  const currentCount=ownCurrent.length,futureCount=tasksFor(state.personId,'future').length;
  let overdueCount=0;
  for(const task of ownCurrent)if(isOverdue(task))overdueCount++;
  $('profileName').textContent=name;
  $('profileAvatar').textContent=initials;
  $('profileType').textContent=person?.other_label==='volunteer'?'Volunteer':'Member';
  const participationText=participationLabel(participation);
  $('profileParticipation').textContent=participationText;
  $('profileParticipation').classList.toggle('hidden',!participationText);
  $('profileCurrent').textContent=formatNumber(currentCount);
  $('profileFuture').textContent=formatNumber(futureCount);
  $('profileOverdue').textContent=formatNumber(overdueCount);
 }
 for(const tab of $('assignmentTabs').querySelectorAll('[role=tab]')){
  const selected=tab.dataset.view===state.view;
  tab.classList.toggle('selected',selected);tab.setAttribute('aria-selected',String(selected));
  tab.tabIndex=selected?0:-1;
  if(selected)leaders.setAttribute('aria-labelledby',tab.id);
 }
 const query=personSearchText($('peopleSearch').value);
 $('clearPeopleSearch').classList.toggle('hidden',!$('peopleSearch').value);
 let matchedPeople=false;
 const people=state.people.filter(person=>{
  if((state.mineOnly||profileOnly)&&!same(person.id,state.personId))return false;
  if(!state.mineOnly&&canDo('assignments')&&state.peopleFilter!=='all'&&person.portal_type!==state.peopleFilter)return false;
  if(memberAssignmentFilter!==null&&!same(person.id,memberAssignmentFilter))return false;
  if(query&&!searchablePersonName(person).includes(query))return false;
  matchedPeople=true;
  return (!state.overdueOnly||tasksFor(person.id,'current').some(isOverdue))&&
   (!state.upcomingOnly||upcomingFor(person).length>0);
 }).sort(byRank);
 const emptyPeopleMessage=!overviewLoaded&&!state.people.length&&!state.tasks.length?'Loading tasks…':
  query&&!matchedPeople?'No people match your search.':state.upcomingOnly?'No deadlines in the next 7 days.':state.overdueOnly?(query?'No overdue tasks for matching people.':'No overdue tasks.'):
  state.mineOnly?'No tasks assigned to you.':canDo('assignments')&&state.peopleFilter!=='all'?'No people in this group.':'No people added yet.';
 leaders.innerHTML=people.length?people.map(p=>{
  const roles=(p.roles?.length?p.roles:[personCategory(p)]).map((role,i,roles)=>`<span class="role">${escapeHtml(roleLabel(role))}${i<roles.length-1?",":""}</span>`).join('')+
   (p.participation_mode==='in_person'||p.participation_mode==='remote'?`<span class="role participation-label">${participationLabel(p.participation_mode)}</span>`:'')+
   (canDo('members')&&p.is_active===false?'<span class="inactive-badge">Inactive</span>':'');
  const tasks=state.overdueOnly?tasksFor(p.id,state.view).filter(isOverdue):state.upcomingOnly?upcomingFor(p):tasksFor(p.id,state.view);
  const collapsed=!profileOnly&&(collapsedAssignments.get(String(p.id))??(!state.mineOnly&&!state.overdueOnly&&!memberAssignmentFilter&&state.view==='current'&&tasks.length>0&&tasks.every(isOverdue)));
  const countLabel=`${formatNumber(tasks.length)} ${tasks.length===1?'assignment':'assignments'}`;
  const toggle=!profileOnly&&tasks.length?`<button type="button" class="inline-button assignment-collapse" data-action="toggleassignments" data-id="${p.id}" aria-controls="person-assignments-${p.id}" aria-expanded="${!collapsed}" aria-label="${countLabel} for ${escapeHtml(p.name)}">${countLabel} ${controlIcon('right')}</button>`:'';
  return `<section class="person" data-person-id="${p.id}"><div class="person-head"><div class="person-title"><h2>${escapeHtml(p.name)} ${same(p.id,state.personId)?'<span class="you">You</span>':''}</h2><div class="rank">${roles}</div>${canDo('members')&&p.has_password===false?'<span class="needs-password">Awaiting activation</span>':''}</div>${canDo('assignments')||toggle?`<div class="person-actions">${toggle}${canDo('assignments')?`<button type="button" class="inline-button" data-action="newtask" data-id="${p.id}">+ Assignment</button>`:''}</div>`:''}</div>
 ${tasks.length?`<ul id="person-assignments-${p.id}" class="task-list${collapsed?' hidden':''}">${tasks.map(t=>taskRow(t,p,isOverdue)).join('')}</ul>`:`<p class="empty portal-empty-state">No ${state.view} assignments</p>`}</section>`;
 }).join(''):`<p class="no-people${emptyPeopleMessage==='Loading tasks…'?'':' portal-empty-state'}">${emptyPeopleMessage}</p>`;
 if(histories.size){
  for(const details of leaders.querySelectorAll('.cycle-history')){
   const saved=histories.get(details.dataset.taskId);
   if(!saved)continue;
   if(saved.dataset.cycle===details.dataset.cycle)details.replaceWith(saved);
   else details.open=true;
  }
 }
 for(const details of leaders.querySelectorAll('.task-help'))details.open=openHelp.has(details.dataset.taskId);
 if(focusedButton||focusedHistory||focusedHelp){
  const help=focusedHelp&&$('assignment-'+focusedHelp)?.querySelector('.task-help');
  const helpFallback=help?help.querySelector(focusedResponse?'select':'summary'):null;
  const target=focusedButton?[...leaders.querySelectorAll('button[data-action]')].find(button=>button.dataset.action===focusedButton.action&&button.dataset.id===focusedButton.id):
   focusedHistory?(leaders.contains(active)&&!active.disabled?active:[...leaders.querySelectorAll('.cycle-history')].find(details=>details.dataset.taskId===focusedHistory)?.querySelector('summary')):helpFallback;
  (target&&!target.disabled?target:helpFallback??document.querySelector('.tab.selected')).focus({preventScroll:true});
 }
 if(focusedAssignment)$(focusedAssignment)?.focus({preventScroll:true});
 if($('archiveToggle').open){if(archive.loaded)renderArchive();else loadArchive();}
 if(canDo('assignments')&&$('trashToggle').open&&!trash.loaded)loadTrash();
 if(canDo('reports')&&$('activityToggle').open&&!activity.loaded)loadActivity();
}
async function loadPagedSection(cache,{endpoint,listId,buttonId,loadingText,permission=null,active=()=>true,onData,onError}){
 if((permission&&!canDo(permission))||!authenticated()||cache.loading||(cache.loaded&&!cache.nextCursor))return;
 const revision=cache.revision,more=$(buttonId),list=$(listId);
 const current=makeGuard(()=>revision===cache.revision);
 const accessible=()=>current()&&authenticated()&&(!permission||canDo(permission));
 cache.loading=true;more.disabled=true;
 if(loadingText&&active())list.textContent=loadingText;
 try{
  const data=await api(endpoint+(cache.nextCursor?'?before='+encodeURIComponent(cache.nextCursor):''));
  if(!accessible())return;
  onData(data,list);
 }catch(error){
  if(accessible()){
   onError(error,list);
   more.textContent='Retry';more.classList.remove('hidden');
  }
 }finally{if(current()){cache.loading=false;more.disabled=false;}}
}
function loadArchive(){
 return loadPagedSection(archive,{
  endpoint:'/api/archive',
  listId:'archivedTasks',
  buttonId:'loadArchiveMore',
  loadingText:!archive.loaded&&!archive.focusedTask?'Loading completed tasks…':'',
  onData(data){
   if(!Array.isArray(data.tasks)||(data.nextCursor!==null&&typeof data.nextCursor!=='string'))throw Error('Invalid archive response.');
   archive.tasks.push(...data.tasks);archive.nextCursor=data.nextCursor;archive.loaded=true;renderArchive();
  },
  onError(error,list){
   if(!archive.loaded&&!archive.focusedTask)list.textContent='Unable to load completed tasks.';
   notice(error.message);
  }
 });
}
function renderArchive(){
 if(!authenticated())return;
 const includesFocused=archive.focusedTask&&archive.tasks.some(task=>same(task.id,archive.focusedId));
 const completed=archive.focusedTask&&!includesFocused?[archive.focusedTask,...archive.tasks]:archive.tasks;
 const now=Date.now(),undoWindow=5*60_000;
 const undoableTasks=new Set();
 let nextExpiry=Infinity;
 for(const task of completed){
  if(!same(task.person_id,state.personId))continue;
  const completedAt=Date.parse(task.completed_at);
  const expires=completedAt+undoWindow;
  if(Number.isFinite(expires)&&completedAt<=now&&expires>=now){
   undoableTasks.add(String(task.id));
   nextExpiry=Math.min(nextExpiry,expires);
  }
 }
 const content=JSON.stringify([canDo('assignments'),state.personId,completed,archive.focusedId,state.people.map(p=>[p.id,p.name]),completed.map(t=>taskActions.has(String(t.id))),[...undoableTasks]]);
 if(content!==archive.rendered){
  const focusedRow=archive.focusedId?'completed-assignment-'+archive.focusedId:null;
  const restoreFocus=focusedRow&&document.activeElement.id===focusedRow;
  const peopleById=new Map(state.people.map(person=>[String(person.id),person]));
  $('archivedTasks').innerHTML=completed.length?completed.map(t=>{
   const p=peopleById.get(String(t.person_id)),busy=taskActions.has(String(t.id));
   const restore=canDo('assignments')&&!t.retained&&!t.obligation?`<button class="inline-button" type="button" data-action="restore" data-id="${escapeHtml(t.id)}" data-task-write${busy?' disabled':''}>Restore</button>`:'';
   const undo=undoableTasks.has(String(t.id))?`<button class="inline-button" type="button" data-action="undo" data-id="${escapeHtml(t.id)}" data-task-write${busy?' disabled':''}>Undo</button>`:'';
   const highlighted=same(t.id,archive.focusedId)?' hub-highlight':'';
   return `<div class="archived${highlighted}" id="completed-assignment-${escapeHtml(t.id)}" tabindex="-1"><strong>${escapeHtml(t.title)}</strong>${taskDocument(t)}${t.notes?`<p>${escapeHtml(t.notes)}</p>`:''}${t.goal_count?`<p>${formatNumber(t.progress_count||0)} of ${formatNumber(t.goal_count)}</p>`:''}<div class="archive-meta"><span>${escapeHtml(p?.name||t.owner||'Unknown')}${t.completed_at?' · '+dateString(t.completed_at):''}</span><div class="archive-actions">${undo}${restore}</div></div></div>`;
  }).join(''):'<p class="archive-empty portal-empty-state">No completed tasks.</p>';
  if(restoreFocus){
   const row=$(focusedRow);
   row?.focus({preventScroll:true});
   row?.scrollIntoView?.({block:'nearest'});
  }
  archive.rendered=content;
 }
 clearTimeout(archiveUndoTimer);archiveUndoTimer=null;
 if(Number.isFinite(nextExpiry)&&$('archiveToggle').open){
  archiveUndoTimer=setTimeout(()=>{archiveUndoTimer=null;renderArchive();},Math.max(1,nextExpiry-now+1));
 }
 $('loadArchiveMore').textContent='Show more assignments';$('loadArchiveMore').classList.toggle('hidden',!archive.nextCursor);
}
function archivedTask(id){
 return archive.tasks.find(task=>same(task.id,id))||(same(archive.focusedTask?.id,id)?archive.focusedTask:null);
}
function showArchivedAssignment(task){
 archive.focusedId=String(task.id);
 const index=archive.tasks.findIndex(entry=>same(entry.id,task.id));
 if(index>=0){
  if(archive.tasks[index]!==task)archive.tasks[index]={...archive.tasks[index],...task};
  archive.focusedTask=null;
 }else archive.focusedTask=task;
 $('archiveToggle').open=true;
 renderArchive();
 return $('completed-assignment-'+task.id);
}
async function undoCompletion(id,fromToast=false){
 if(taskActions.has(String(id)))return;
 const version=sessionVersion;
 setTaskActionPending(id,true);
 let undone=false;
 try{
  await api(`/api/tasks/${id}/undo`,{method:'POST'});
  undone=true;
  await reload();
  if(version===sessionVersion)notice('Completion undone.');
 }catch(error){
  if(version===sessionVersion){
   const retry=fromToast&&!undone&&(!error.status||error.status>=500);
   notice(error.message,retry?id:null);
  }
 }
 finally{finishTaskAction(id,version);}
}
function renderTrash(){
 if(!canDo('assignments')||!authenticated())return;
 $('trashEntries').innerHTML=trash.items.length?trash.items.map(t=>`<article class="trash-entry"><strong>${escapeHtml(t.title)}</strong><p>${escapeHtml(t.person_name)} · Deleted: ${dateString(t.deleted_at)}</p><button class="inline-button" type="button" data-recover-id="${escapeHtml(t.id)}">Recover</button></article>`).join(''):'<p class="archive-empty portal-empty-state">No deleted tasks.</p>';
 const more=$('loadTrashMore');more.textContent='Show more deleted assignments';more.classList.toggle('hidden',!trash.nextCursor);
}
function loadTrash(){
 return loadPagedSection(trash,{
  endpoint:'/api/trash',
  listId:'trashEntries',
  buttonId:'loadTrashMore',
  loadingText:!trash.loaded?'Loading deleted tasks…':'',
  permission:'assignments',
  onData(data){
   if(!Array.isArray(data.items)||(data.nextCursor!==null&&typeof data.nextCursor!=='string'))throw Error('Invalid trash response.');
   const seen=new Set(trash.items.map(item=>String(item.id)));
   trash.items.push(...data.items.filter(item=>!seen.has(String(item.id))));
   trash.nextCursor=data.nextCursor;trash.loaded=true;renderTrash();
  },
  onError(error,list){
   if(!trash.loaded)list.textContent=error.message;else notice(error.message);
  }
 });
}
function fillTaskPeople(){
 $('taskPerson').innerHTML='<option value="" disabled>Choose a person</option>'+
  state.people.slice().sort(byRank).map(p=>`<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');
}
function updatePersonVisitStats(p){
 const stats=$('personVisitStats');
 const visible=Boolean(p&&canDo('members'));
 stats.classList.toggle('hidden',!visible);
 const text=visible?'Portal visits: '+(p.portal_visit_count??0)+' | Last visit: '+(p.portal_activity_at?dateTimeString(p.portal_activity_at):'Not recorded'):'';
 if(stats.textContent!==text)stats.textContent=text;
}
let personEditorRevision=0,personMembershipOriginal=null,personPermissionsEditable=false;
function clearPersonMembership(){personMembershipOriginal=null;$('personMemberSince').value='';$('personRecognition').value='';}
function clearActivationCode(){
 $('activationIssued').classList.add('hidden');$('activationIssuedCode').textContent='';
}
function showPermissions(person){
 const admin=$('personAdmin'),list=$('permissionChoices');
 personPermissionsEditable=Boolean(state.permissionLabels&&!person?.owner&&!$('personAccessFields').disabled);
 $('extraPermissions').open=false;
 admin.checked=admin.defaultChecked=Boolean(person?.is_admin);admin.disabled=!state.owner;
 list.replaceChildren();
 if(!personPermissionsEditable)return;
 const saved=[person?.is_admin?'Administrator':'',person?.has_extra_permissions?'Has Extra Perms':''].filter(Boolean);
 $('permissionSummary').textContent='Saved: '+(saved.join(', ')||'None');
 for(const [key,text] of Object.entries(state.permissionLabels)){
  const label=document.createElement('label'),box=document.createElement('input');
  label.className='role-check';
  box.type='checkbox';box.value=key;
  box.checked=box.defaultChecked=person?.extra_permissions?.includes(key)??admin.checked;
  label.append(box,document.createTextNode(text));list.append(label);
 }
}
function openPerson(p=null,membership=null,roster=null){
 if(!authenticated()||(!canDo('members')&&(!membership||!canAccessRoster())))return;
 if(p?.protected&&!membership){notice('Only the owner can edit this account.');return;}
 personEditorRevision++;
 $('personForm').reset();
 const emailControls=$('personEmailControls'),emailSelect=$('personEmailKind'),emailSend=$('personEmailSend'),emailStatus=$('personEmailStatus');
 let options=canDo('members')?(roster?.emailOptions||[]).filter(o=>['activate','onboarding','reminder'].includes(o.kind)):[];
 resetPersonEmailControls();
 const revision=personEditorRevision,version=sessionVersion;
 const current=()=>version===sessionVersion&&revision===personEditorRevision&&canDo('members')&&$('personDialog').open;
 let busy=false,emailEligibilityRevision=0;
 const renderEmails=()=>{
  const value=emailSelect.value;
  emailControls.classList.toggle('hidden',!options.length);
  emailSelect.replaceChildren(new Option('Choose an email\u2026',''));
  for(const o of options){const option=new Option(o.label+(o.deliveryFailed?' (failed)':o.sent?' (sent)':' (not sent)')+(o.reason?': '+o.reason:''),o.kind);option.disabled=Boolean(o.disabled);emailSelect.add(option);}
  emailSelect.value=options.some(o=>o.kind===value&&!o.disabled)?value:'';
  emailSend.disabled=busy||!emailSelect.value;
 };
 async function refreshEmailOptions(reportFailure=false){
  clearTimeout(personEmailRefreshTimer);
  const request=++emailEligibilityRevision;
  try{
   const data=await api('/api/hub/roster?person='+encodeURIComponent(p.id));
   if(!current()||busy||request!==emailEligibilityRevision)return;
   roster=[...(data.items||[]),...(data.otherAccounts||[])].find(row=>same(row.id,p.id));
   options=(roster?.emailOptions||[]).filter(o=>['activate','onboarding','reminder'].includes(o.kind));
   renderEmails();
  }catch(error){
   if(reportFailure&&current()&&request===emailEligibilityRevision)emailStatus.textContent+=' Eligibility refresh failed: '+error.message;
  }finally{
   if(current()&&request===emailEligibilityRevision)scheduleEmailRefresh();
  }
 }
 const scheduleEmailRefresh=()=>{
  clearTimeout(personEmailRefreshTimer);
  if(!options.some(o=>o.disabled))return;
  personEmailRefreshTimer=setTimeout(async()=>{
   if(!current())return;
   if(busy){scheduleEmailRefresh();return;}
   await refreshEmailOptions();
  },30000);
 };
 renderEmails();scheduleEmailRefresh();
 emailSelect.onchange=()=>{emailSend.disabled=busy||!emailSelect.value;};
 emailSend.onclick=async()=>{
  const o=options.find(x=>x.kind===emailSelect.value);
  if(!current()||!authenticated()||emailSend.disabled||!o||o.disabled||!confirm('Send the '+o.label.toLowerCase()+' email to '+roster.email+'?'))return;
  const restoreEmailFocus=document.activeElement===emailSend;
  busy=true;emailEligibilityRevision++;clearTimeout(personEmailRefreshTimer);emailSend.disabled=true;emailSelect.disabled=true;let sentNow=false;
  try{
   const sent=await apiJson(o.kind==='reminder'?'/api/people/'+encodeURIComponent(p.id)+'/reminder':o.manual?'/api/people/'+encodeURIComponent(p.id)+'/membership-email':'/api/hub/portal-applications/'+roster.applicationId+'/resend','POST',{kind:o.kind});
   if(current()){
    emailStatus.textContent=sent?.simulated?'Simulated in preview (no email sent).':o.kind==='reminder'||o.manual?'Email sent.':'Email queued.';
    o.deliveryFailed=false;
    if(o.kind==='reminder'||o.manual)o.sent=true;
    if(o.kind==='activate'||!o.manual&&o.kind!=='reminder'){o.disabled=true;o.reason='Try again in five minutes';}
    emailSelect.value='';renderEmails();sentNow=true;scheduleEmailRefresh();
   }
   if(version===sessionVersion&&canDo('members')&&authenticated())void window.TMCHub?.refreshRoster();
  }catch(e){if(current())emailStatus.textContent=e.message;}
  finally{busy=false;if(current()){emailSelect.disabled=false;emailSend.disabled=!emailSelect.value;if(sentNow||restoreEmailFocus)emailSelect.focus({preventScroll:true});void refreshEmailOptions(!sentNow);}}
 };
 setControlsDisabled(['issueActivation','personActiveToggle','deletePerson'],false);
 const account=$('personAccountFields'),details=$('personMembershipFields');
 for(const fields of [account,$('personAccessFields')]){
  fields.disabled=!canDo('members')||Boolean(p?.protected);fields.classList.toggle('hidden',fields.disabled);
 }
 personMembershipOriginal=membership;
 $('personForm').querySelector('button[type=submit]').disabled=false;
 details.classList.toggle('hidden',!membership);details.open=Boolean(membership&&account.disabled);
 $('personMemberSince').required=Boolean(membership?.member_since);$('personMemberSince').value=membership?.member_since||'';$('personMemberSince').max=new Date().toISOString().slice(0,10);
 $('personRecognition').value=membership?.recognition_note||'';
 clearActivationCode();
 $('personAccountControls').classList.toggle('hidden',!p);
 $('issueActivation').classList.toggle('hidden',!p||p.has_password!==false||p.is_active===false);
 $('personActiveToggle').classList.toggle('hidden',!p||same(p.id,state.personId));
 $('personActiveToggle').textContent=p?.is_active===false?'Reactivate account':'Deactivate account';
 updatePersonVisitStats(p);
 $('personStatus').textContent=p?.is_active!==false&&p?.has_password===false?'Awaiting activation. Generate a new code only if needed; it replaces any previous code.':'';
const personName=String(p?.name||'').trim(),lastSpace=personName.lastIndexOf(' ');
 $('personId').value=p?.id||'';
 $('personFirstName').value=lastSpace<0?personName:personName.slice(0,lastSpace);
 $('personLastName').value=lastSpace<0?'':personName.slice(lastSpace+1);
 $('personLastName').required=!p||lastSpace>=0;
 $('personError').textContent='';$('personHeading').textContent=account.disabled?'Edit membership: '+p.name:p?'Edit person: #'+p.id:'Add person';
 $('passwordOptional').textContent='(optional)';$('personPassword').required=false;
 $('personPasswordHelp').textContent=p?'Leave blank to keep the current password. Change it only if a reset is needed; this signs the person out.':'Leave blank so the person can create their own password using an activation code.';
 showPermissions(p);
 $('personPortalType').value=p?.portal_type||(p?(state.gateType||'leadership'):'other');
 $('personOtherLabel').value=p?.other_label||'member';
 $('personParticipationMode').value=p?.participation_mode||'';
 $('leadershipRoleFields').open=false;
 $('personAdvanced').open=Boolean(p&&p.has_password===false);
 const ownedRoles=new Map();
 for(const other of state.people){
  if(p&&same(other.id,p.id))continue;
  for(const role of (other.roles??[]))ownedRoles.set(role,other.name);
 }
 $('personRoles').innerHTML=state.ranks.map(role=>{
  const owner=ownedRoles.get(role);
  const checked=(p?.roles??[]).includes(role);
  return `<label class="role-check${owner?' assigned-role':''}"><input type="checkbox" name="roles" value="${escapeHtml(role)}" ${checked?'checked':''} ${owner?'disabled':''}><span>${escapeHtml(roleLabel(role))}</span>${owner?`<small>Assigned to ${escapeHtml(owner)}</small>`:''}</label>`;
 }).join('');
 updatePersonRolesSummary();
 personAreaFields();$('personDeleteControls').classList.toggle('hidden',!p||same(p.id,state.personId)||account.disabled);$('deletePerson').dataset.personName=personName;$('personDialog').showModal();(!account.disabled?$('personFirstName'):$('personMemberSince')).focus();
}
function personAreaFields(){
 const other=$('personPortalType').value==='other',permissions=$('extraPermissions');
 $('leadershipRoleFields').classList.toggle('hidden',other||!state.permissionLabels);
 $('otherLabelFields').classList.toggle('hidden',!other);
 permissions.classList.toggle('hidden',!personPermissionsEditable);
 if(!personPermissionsEditable)permissions.open=false;
}
function updatePersonRolesSummary(){
 const count=$('personRoles').querySelectorAll('input:checked').length;
 $('personRolesSummary').textContent=count?count+' selected':'Optional';
}
$('personMembershipFields').addEventListener('invalid',()=>$('personMembershipFields').open=true,true);
$('personPortalType').addEventListener('change',personAreaFields);
$('extraPermissions').querySelector('summary').addEventListener('click',event=>{
 if(!$('extraPermissions').open&&$('personPortalType').value==='other'&&
  !window.confirm('Extra permissions are intended primarily for leadership accounts. Members and volunteers should generally only receive additional access when there is a clear need. Do you want to continue?'))event.preventDefault();
});
$('personRoles').addEventListener('change',updatePersonRolesSummary);
function personEditorGuard(id){
 const revision=personEditorRevision;
 return makeGuard(()=>revision===personEditorRevision&&canDo('members')&&$('personDialog').open&&$('personId').value===id);
}
async function mutatePerson(id,button,work,message){
 const version=sessionVersion,revision=personEditorRevision;
 const current=personEditorGuard(id);
 button.disabled=true;
 try{
  await work();
  if(version!==sessionVersion||!canDo('members')||!authenticated())return;
  if(current())$('personDialog').close();
  notice(message);
  await reload();
  window.TMCHub?.refreshRoster();
 }catch(error){
  if(current())showError('personError',error);
  else if(version===sessionVersion)notice(error.message||'Could not refresh portal data.');
 }finally{if(version===sessionVersion&&revision===personEditorRevision)button.disabled=false;}
}
$('issueActivation').addEventListener('click',async()=>{
 const id=$('personId').value;
 const button=$('issueActivation');
 if(!canDo('members')||!authenticated()||!$('personDialog').open||!id||button.disabled)return;
 const current=personEditorGuard(id);
 await runAction(busy=>{if(current())button.disabled=busy;},error=>{if(current())showError('personError',{message:error});},async()=>{
  const result=await api('/api/people/'+encodeURIComponent(id)+'/activation',{method:'POST'});
  if(!current())return;
  $('activationIssuedCode').textContent=result.code;
  $('activationIssued').classList.remove('hidden');
  $('personError').textContent='';
 });
});
$('copyActivation').addEventListener('click',async()=>{
 const code=$('activationIssuedCode').textContent,version=sessionVersion,revision=personEditorRevision;
 if(!canDo('members')||!authenticated()||!$('personDialog').open||!code)return;
 const current=()=>version===sessionVersion&&revision===personEditorRevision&&canDo('members')&&$('personDialog').open&&$('activationIssuedCode').textContent===code;
 if(await copyText(code)){if(current())notice('Activation code copied. Share it privately.');}
 else if(current())window.prompt('Copy this one-time activation code',code);
});
$('personActiveToggle').addEventListener('click',async()=>{
 const id=$('personId').value,profile=state.people.find(p=>same(p.id,id)),button=$('personActiveToggle');
 if(!canDo('members')||!authenticated()||!$('personDialog').open||!profile||same(id,state.personId)||button.disabled)return;
 const active=profile.is_active===false;
 if(!window.confirm(active?'Reactivate this account?':'Deactivate this account? They will be signed out, but their tasks and history will remain.'))return;
 await mutatePerson(id,button,()=>apiJson('/api/people/'+encodeURIComponent(id)+'/active','PATCH',{active}),
  active?'Account reactivated.':'Account deactivated; existing sessions revoked.');
});
function taskDocument(t){
 return t.document_url&&/^https:\/\/(drive|docs)\.google\.com\//.test(t.document_url)?
  '<a target="_blank" rel="noopener noreferrer" href="'+escapeHtml(t.document_url)+'">Supporting document</a>':'';
}
function repeatOptions(){
 const repeating=$('taskRepeat').value!=='',monthly=$('taskMonths').value!=='';
 $('taskDate').disabled=$('taskMonths').disabled=repeating;
 $('taskTime').disabled=repeating||monthly;
 $('taskGoal').disabled=$('taskRepeat').disabled=monthly;
 $('taskDateGroup').classList.toggle('hidden',repeating);
}
let taskEditorRevision=0;
function setTaskEditorBusy(busy){
 setControlsDisabled([$('taskForm').querySelector('button[type="submit"]'),'deleteTask'],busy);
}
function openTask(t=null,personId=null){
 if(!state.people.length){notice('Add a person first.');return;}
 taskEditorRevision++;setTaskEditorBusy(false);$('taskForm').reset();
 $('taskExtras').open=Boolean(t?.due_date||t?.due_at||t?.document_url||t?.notes||t?.goal_count||t?.repeat_days);
 $('taskError').textContent='';$('taskId').value=t?.id||'';
 $('taskHeading').textContent=t?'Edit assignment':'Add assignment';
 fillTaskPeople();$('taskPerson').value=t?.person_id??personId??'';
 $('taskMonths').value=t?.repeat_months??'';$('taskDocument').value=t?.document_url??'';
 $('taskTitle').value=t?.title||'';$('taskNotes').value=t?.notes||'';
 $('taskStatus').value=t?.status==='completed'?'current':t?.status||state.view;
 const deadline=t?.due_at?localDateParts(t.due_at):{date:t?.due_date||'',time:''};
 $('taskDate').value=deadline.date;$('taskTime').value=deadline.time;
 $('taskGoal').value=t?.goal_count??'';$('taskRepeat').value=t?.repeat_days??'';
 repeatOptions();$('deleteTask').classList.toggle('hidden',!t);
 $('taskDialog').showModal();$($('taskPerson').value?'taskTitle':'taskPerson').focus();
}
let progressEditorRevision=0;
function openProgress(t){
 if(!same(t.person_id,state.personId)||!t.goal_count)return;
 progressEditorRevision++;$('progressForm').querySelector('button[type=submit]').disabled=false;
 $('progressForm').reset();$('progressError').textContent='';$('progressTaskId').value=t.id;$('progressVersion').value=t.progress_version;
 $('progressTaskTitle').textContent=t.title;$('progressCount').value=t.progress_count||0;$('progressGoal').textContent='of '+formatNumber(t.goal_count);
 $('progressReset').textContent=t.repeat_at?'Resets '+dateTimeString(t.repeat_at):'';
 if(!$('progressDialog').open)$('progressDialog').showModal();$('progressCount').focus();$('progressCount').select();
}
function showError(id,e){$(id).textContent=e.message||String(e);}
function dismissDialog(dialog){
 if((dialog.id==='changePasswordDialog'&&$('changePasswordSave').disabled)||
    (dialog.id==='notificationSetupDialog'&&setupWriting))return;
 if(dialog.id==='portalTourDialog')closePortalTour();
 else if(dialog.hasAttribute('data-portal-panel'))navigatePortal('home');
 else dialog.close();
}
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>dismissDialog(b.closest('dialog'))));
document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click',e=>{
 if(e.target!==d||d.hasAttribute('data-portal-panel'))return;
 const bounds=d.getBoundingClientRect();
 if(e.clientX<bounds.left||e.clientX>bounds.right||e.clientY<bounds.top||e.clientY>bounds.bottom)dismissDialog(d);
}));
 $('personDialog').addEventListener('close',()=>{if($('personDialog').open)return;personEditorRevision++;clearPersonMembership();clearActivationCode();resetPersonEmailControls();delete $('deletePerson').dataset.personName;$('personPassword').value='';});
for(const button of entryButtons)button.addEventListener('click',()=>{
 if(lockPending||state.stage!=='locked')return;
 state.gateType=button.dataset.entryType;
 $('identityHeading').textContent=button.textContent.trim()+' sign-in';
 screen('identity');$('signInFullName').focus();
});
for(const id of ['signInFullName','signInAccountNumber'])$(id).addEventListener('input',()=>{$('memberError').textContent='';});
$('identityBack').addEventListener('click',()=>{
 const area=state.gateType;
 screen('locked');
 for(const button of entryButtons)if(button.dataset.entryType===area)button.focus();
});
$('showActivation').addEventListener('click',()=>{
 if(!$('signInFullName').value.trim()){showError('memberError','Enter your name first.');return;}
 $('activationError').textContent='';$('activationForm').reset();
 $('activationFullName').value=$('signInFullName').value;
 $('activationAccountNumber').value=$('signInAccountNumber').value;
 const referral=new URLSearchParams(location.search).get('ref')||'';
 if(/^[2-9A-HJ-NP-Z]{8}$/i.test(referral))$('activationReferral').value=referral.toUpperCase();
 screen('activation');$('activationCode').focus();
});
$('activationBack').addEventListener('click',()=>{
 $('activationForm').reset();$('activationError').textContent='';
 screen('identity');$('showActivation').focus();
});
$('activationForm').addEventListener('submit',async event=>{
 event.preventDefault();if(state.stage!=='activation')return;
 const button=event.submitter||event.currentTarget.querySelector('button[type="submit"]');
 if(button.disabled)return;
 const password=$('activationPassword').value,referral=$('activationReferral').value.trim();
 if(password!==$('activationConfirm').value){showError('activationError','Passwords do not match.');return;}
 setControlsDisabled([button,'activationBack'],true);$('activationError').textContent='';
 try{
  const user=await apiJson('/api/activate','POST',{
   entry_type:state.gateType,...signInIdentity('activationFullName','activationAccountNumber'),
   code:$('activationCode').value.trim(),password,...(referral?{referral_code:referral}:{})
  });
  $('activationForm').reset();state.personId=user.personId;state.personName=user.personName;
  const url=new URL(location.href);
  if(url.searchParams.has('ref')){
   url.searchParams.delete('ref');history.replaceState(history.state,'',url);
   $('hubReferralEntry').classList.add('hidden');$('hubReferralCode').textContent='';
  }
  state.gateType=user.gateType||state.gateType;state.otherLabel=user.otherLabel||null;state.admin=Boolean(user.admin);setAccess(user);
  screen(user.admin?'admin':'member');
  state.needsEmailPrompt=true;
  if(activationLanding())await openPortalTour(true);
  else notice('Account activated. Use your new password next time you sign in.');
  await reload();
 }catch(error){showError('activationError',error);}
 finally{setControlsDisabled([button,'activationBack'],false);}
});
$('memberForm').addEventListener('submit',async event=>{
 event.preventDefault();
 const button=event.submitter||event.currentTarget.querySelector('button[type="submit"]');
 const identity=signInIdentity('signInFullName','signInAccountNumber');
 if(button.disabled||state.stage!=='identity'||!identity.name)return;
 const version=sessionVersion,restore=temporarilyDisable(signInControls());
 let rejected=false;
 $('memberError').textContent='';
 try{
  try{
   await apiJson('/api/member','POST',{entry_type:state.gateType,...identity,password:$('memberPassword').value});
  }catch(error){
   if(error.status===401&&version===sessionVersion&&state.stage==='identity'){
    if(++failedSignIns>=3)$('signInServiceStatus').classList.remove('hidden');
    $('memberPassword').value='';rejected=true;
   }
   throw error;
  }
  resetSignInStatus();$('memberPassword').value='';await refreshSession();
  if(!authenticated())throw Error('Personal sign-in did not establish a session.');
  await reload();
 }catch(error){if(version===sessionVersion)showError('memberError',error);}
 finally{
  if(version===sessionVersion){
   restore();
   if(rejected&&state.stage==='identity')$('memberPassword').focus();
  }
 }
});
for(const [button,target] of [
 ['profileEditSettings','openSettings'],['profileAnnouncements','shortcutUpdates'],
 ['profileResources','shortcutResources'],['profileEmail','emailSettingsButton'],
 ['profilePush','pushSettingsButton']
])$(button).addEventListener('click',()=>{if(authenticated())$(target).click();});
let donationPolling=false;
async function donationStatus(){
 if(document.hidden||donationPolling||!authenticated()||!$('donationDialog').open||!donations.page||donations.loading||donations.saving)return;
 donationPolling=true;
 const page=donations.page,version=sessionVersion;
 try{
  const status=await api('/api/donation-sheet/status');
  if(version!==sessionVersion||page!==donations.page||donations.loading||donations.saving)return;
  if(page.change!==status.change){
   const fresh=await api('/api/donation-sheet?'+new URLSearchParams({start:page.start,sheetId:page.sheetId}));
   if(version===sessionVersion&&page===donations.page&&$('donationDialog').open&&!donations.loading&&!donations.saving){renderDonationPage(fresh);updateDonationControls();}
  }
 }catch{}finally{donationPolling=false;}
}
setInterval(donationStatus,2000);
function openDonations(){
 if(!authenticated())return;
 toggleAccountMenu(false);showPortalPage($('donationDialog'),'donations');void loadDonations();
}
$('donationOriginal').addEventListener('click',async()=>{if(!state.admin)return;try{const {url}=await api('/api/donation-log');if(typeof url!=='string'||!url.startsWith('https://docs.google.com/spreadsheets/'))throw Error('Donation log link is unavailable.');window.location.assign(url);}catch(err){notice(err.message);}});
function donationCellMarkup(cell){
 const address=escapeHtml(cell.address);
 return `<td><button type="button" class="sheet-cell" data-cell="${address}" aria-label="Edit ${address}">${escapeHtml(cell.display)||'&nbsp;'}</button></td>`;
}
function updateDonationControls(){
 const {loading,saving,page}=donations;
 const pagingUnavailable=loading||saving||!page;
 $('donationPrevious').closest('.donation-toolbar').hidden=!page||page.totalRows<=25;
 $('donationGrid').hidden=!page;
 $('donationTab').hidden=$('donationDialog').querySelector('label[for=donationTab]').hidden=$('donationTab').options.length<2;
 $('donationPrevious').disabled=pagingUnavailable||page.start<=1;
 $('donationNext').disabled=pagingUnavailable||page.end>=page.totalRows;
 setControlsDisabled(['donationTab','donationRefresh','donationSave','donationValue'],saving);
}
function renderDonationPage(page){
  if(!Array.isArray(page.rows)||!Array.isArray(page.columns)||!Array.isArray(page.sheets))throw Error('Invalid donation log response.');
  donations.requested={start:page.start,sheetId:page.sheetId};
  donations.page=page;$('donationTab').innerHTML=page.sheets.map(s=>`<option value="${escapeHtml(s.id)}">${escapeHtml(s.title)}</option>`).join('');$('donationTab').value=String(page.sheetId);
  $('donationGrid').innerHTML='<table><thead><tr><th scope="col">Row</th>'+page.columns.map(c=>`<th scope="col">${escapeHtml(c)}</th>`).join('')+'</tr></thead><tbody>'+page.rows.map(row=>`<tr><th scope="row">${row.number}</th>${row.cells.map(donationCellMarkup).join('')}</tr>`).join('')+'</tbody></table>';
  $('donationMessage').textContent=`Rows ${page.start}–${page.end} of ${page.totalRows}. Select a cell to edit.`;
}
async function loadDonations(start=1,sheetId=donations.requested?.sheetId){
 if(!authenticated()||donations.saving)return;
 const version=sessionVersion,revision=++donations.revision;
 donations.requested={start,sheetId};
 donations.cell=null;donations.loading=true;$('donationEdit').classList.add('hidden');$('donationMessage').textContent='Loading…';$('donationGrid').replaceChildren();
 updateDonationControls();
 try{
  const params=new URLSearchParams({start:String(start)});if(sheetId!==undefined&&sheetId!==null)params.set('sheetId',String(sheetId));
  const page=await api('/api/donation-sheet?'+params);
  if(version!==sessionVersion||revision!==donations.revision)return;
  renderDonationPage(page);
 }catch(error){if(version===sessionVersion&&revision===donations.revision){donations.page=null;$('donationMessage').textContent=error.message;}}
 finally{if(version===sessionVersion&&revision===donations.revision){donations.loading=false;updateDonationControls();}}
}
$('donationRefresh').addEventListener('click',()=>loadDonations(donations.requested?.start,donations.requested?.sheetId));
$('donationPrevious').addEventListener('click',()=>{if(donations.page)loadDonations(Math.max(1,donations.page.start-25));});
$('donationNext').addEventListener('click',()=>{if(donations.page)loadDonations(donations.page.end+1);});
$('donationTab').addEventListener('change',()=>loadDonations(1,$('donationTab').value));
$('donationGrid').addEventListener('click',event=>{
 if(donations.loading||donations.saving)return;
 const address=event.target.closest('[data-cell]')?.dataset.cell;
 if(!address)return;
 let cell;
 for(const row of donations.page?.rows||[]){
  cell=row.cells.find(c=>c.address===address);
  if(cell)break;
 }
 if(!cell)return;
 donations.cell=cell;$('donationCellLabel').textContent='Cell '+cell.address;$('donationValue').value=cell.value;$('donationEdit').classList.remove('hidden');$('donationValue').focus();
});
$('donationEdit').addEventListener('submit',async event=>{
 event.preventDefault();if(!donations.cell||donations.saving||donations.loading||!authenticated())return;
 const revision=donations.revision,page=donations.page,cell=donations.cell;
 const current=makeGuard(()=>revision===donations.revision);
 await runAction(busy=>{if(current()){donations.saving=busy;updateDonationControls();if(busy)$('donationMessage').textContent='Saving…';}},
  error=>{if(current())$('donationMessage').textContent=error+' Refresh before trying again.';},async()=>{
   const result=await apiJson('/api/donation-sheet','PATCH',{sheetId:page.sheetId,address:cell.address,value:$('donationValue').value,revision:cell.revision,start:page.start});
   if(current()){renderDonationPage({...result.page,change:result.change});donations.cell=null;$('donationEdit').classList.add('hidden');}
  });

});
// Member resources are loaded only when opened; Drive never receives member login cookies.
function resourceSize(bytes){
 if(bytes==null)return '';
 const size=Number(bytes);
 if(!Number.isFinite(size)||size<0)return '';
 return size<1024?size+' B':size<1048576?Math.round(size/1024)+' KB':(size/1048576).toFixed(1)+' MB';
}
function resourcePath(suffix='',withFolder=false){
 return '/api/resources'+suffix+'?scope='+resources.scope+
  (withFolder&&resources.folderId?'&folder='+encodeURIComponent(resources.folderId):'');
}
function isCurrentResourceFolder(version,scope,folderId){
 return version===sessionVersion&&scope===resources.scope&&folderId===resources.folderId&&$('resourcesDialog').open;
}
const RESOURCE_FOLDER_TYPE='application/vnd.google-apps.folder';
function renderResourceBreadcrumb(nav,path,rootLabel,{photo=false}={}){
 nav.replaceChildren();
 path.forEach((folder,index)=>{
  if(index){
   const separator=el('span',{className:'separator'});
   separator.setAttribute('aria-hidden','true');
   if(photo)separator.textContent='/';
   else separator.innerHTML='<svg class="ui-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><use href="#i-chevron-r"/></svg>';
   nav.append(separator);
  }
  const last=index===path.length-1;
  const item=photo&&last?el('span'):el('button',{type:'button',className:'text-btn',disabled:last});
  item.textContent=index?folder.name:rootLabel;
  if(last)item.setAttribute('aria-current','location');
  else item.dataset[photo?'photoFolder':'resourceFolder']=index?folder.id:'';
  nav.append(item);
 });
}
function renderResourcePath(){
 const root=resources.scope==='admin'?'Admin-only resources':'Shared resources';
 renderResourceBreadcrumb($('resourcesPath'),resources.path.length?resources.path:[{id:null}],root);
}
function resetResourceUpload(){
 $('resourcesUploadPanel').open=false;$('resourcesFile').value='';
}
function openResourceFolder(folderId){
 resetResourceUpload();
 resources.folderId=folderId||null;
 $('resourcesSearch').value='';
 return loadResources();
}
const RESOURCE_IMAGE_TYPES=new Set(['image/png','image/jpeg','image/webp']);
const RESOURCE_ALPHA_TYPES=new Set(['image/png','image/webp']);
const RESOURCE_VIDEO_TYPES=new Set(['video/mp4','video/webm','video/quicktime']);
function resourceVisual(file){
 const mime=file.mimeType||'';
 if(mime===RESOURCE_FOLDER_TYPE)return {icon:'📁',label:'Folder',preview:'folder'};
 if(RESOURCE_IMAGE_TYPES.has(mime))return {icon:'🖼️',label:'Image',preview:'image'};
 if(RESOURCE_VIDEO_TYPES.has(mime))return {icon:'🎬',label:'Video',preview:'video'};
 if(mime==='application/pdf')return {icon:'📕',label:'PDF',preview:'document'};
 if(mime.startsWith('application/vnd.google-apps.'))return {icon:'📄',label:'Google file',preview:'document'};
 if(mime.includes('presentation'))return {icon:'📽️',label:'Presentation',preview:'thumbnail'};
 if(mime.includes('spreadsheet')||mime.includes('excel')||mime==='text/csv')
  return {icon:'📊',label:'Spreadsheet',preview:mime==='text/csv'?'document':'thumbnail'};
 if(mime.includes('wordprocessing')||mime==='text/plain')
  return {icon:'📝',label:'Document',preview:mime==='text/plain'?'document':'thumbnail'};
 return {icon:'📎',label:'File',preview:'thumbnail'};
}
function resourceCardMarkup(file){
 const id=encodeURIComponent(file.id),name=escapeHtml(file.name),visual=resourceVisual(file);
 const kind=file.mimeType==='application/pdf'?'pdf':visual.preview;
 const folder=kind==='folder',interaction=folder?'data-resource-open':'data-resource-preview';
 const thumbnail=!folder&&(file.hasThumbnail||kind==='image'||kind==='video')?`<img class="resource-thumbnail" data-preview-kind="${kind}" src="${resourcePath('/'+id+'/thumbnail')}"
  alt="" loading="lazy" decoding="async">`:kind==='pdf'?`<iframe class="resource-thumbnail-frame" loading="lazy" tabindex="-1" aria-hidden="true"
  title="PDF page preview" src="${resourcePath('/'+id+'/preview')}#toolbar=0&amp;navpanes=0&amp;scrollbar=0&amp;page=1&amp;zoom=page-width"></iframe>`:'';
 const manage=canDo('resources')?`<details class="resource-file-actions" name="resource-file-actions">
  <summary class="small-btn icon-control" aria-label="Actions for ${name}" title="File actions">${controlIcon('more')}</summary>
  <div class="resource-file-menu">
   <button class="text-btn" type="button" data-resource-action="rename" data-id="${id}">Rename</button>
   <button class="text-btn" type="button" data-resource-action="remove" data-id="${id}">Move to trash</button>
  </div></details>`:'';
 const largeVideo=kind==='video'&&Number(file.size)>50*1024*1024;
 const downloadAction=folder?'':
 largeVideo?`<button class="small-btn icon-control download-button" type="button" data-resource-download="${id}" aria-label="Download" title="Download">${controlIcon('download')}<span>Download</span></button>`:
  `<a class="small-btn icon-control download-button" href="${resourcePath('/'+id+'/file')}" download aria-label="Download" title="Download">${controlIcon('download')}<span>Download</span></a>`;
 const favorite=!folder&&Boolean(resources.favoriteIds?.has(file.id));
 return `<article class="resource-row" id="resource-${id}" tabindex="-1">
  <div class="resource-open-area">
   <div class="resource-thumbnail-area${kind==='image'&&RESOURCE_ALPHA_TYPES.has(file.mimeType)?' resource-alpha':''}">
    <span class="resource-thumbnail-fallback" aria-hidden="true"><span class="resource-file-glyph">${visual.icon}</span><span>${visual.label}</span></span>
    ${thumbnail}
   </div>
   <div class="resource-info">
    <span class="resource-title">${name}</span>
    <span class="muted">${folder?'Folder':visual.label+': '+(resourceSize(file.size)||'Google document')}</span>
   </div>
   <button class="resource-thumbnail-button" type="button" ${interaction}="${id}" aria-label="${folder?'Open':'Preview'} ${name}"></button>
  </div>
  ${folder&&!manage?'':`<div class="resource-actions">
   ${downloadAction}
   ${folder?'':`<button class="inline-button icon-control" type="button" data-hub="favorite" data-item="${id}" aria-pressed="${favorite}" aria-label="Favorite" title="${favorite?'Remove favorite':'Add favorite'}">${controlIcon('star')}</button>`}
   ${manage}
  </div>`}
 </article>`;
}
function renderResourceFiles(){
 const query=$('resourcesSearch').value.trim().toLocaleLowerCase();
 const previousCount=resources.cards.length;
 if(!resources.emptyMessage){
  const emptyMessage=document.createElement('p');
  emptyMessage.className='resource-search-empty portal-empty-state';
  emptyMessage.hidden=true;
  $('resourcesList').append(emptyMessage);
  resources.emptyMessage=emptyMessage;
 }
 if(resources.files.length>previousCount){
  const added=resources.files.slice(previousCount);
  const template=document.createElement('template');
  template.innerHTML=added.map(resourceCardMarkup).join('');
  resources.cards.push(...template.content.children);
  resources.searchNames.push(...added.map(file=>file.name.toLocaleLowerCase()));
  resources.emptyMessage.before(template.content);
 }
 const sameSearch=query===resources.lastSearchQuery;
 const start=sameSearch?previousCount:0;
 let matched=sameSearch?resources.visibleCount:0;
 for(let i=start;i<resources.cards.length;i++){
  const card=resources.cards[i];
  const hidden=Boolean(query)&&!resources.searchNames[i].includes(query);
  if(card.hidden!==hidden)card.hidden=hidden;
  if(!hidden)matched++;
 }
 resources.visibleCount=matched;
 resources.lastSearchQuery=query;
 const hideEmptyMessage=matched>0||resources.files.length===0;
 if(resources.emptyMessage.hidden!==hideEmptyMessage)resources.emptyMessage.hidden=hideEmptyMessage;
 if(!hideEmptyMessage){
  const message=resources.nextPageToken?'No matches in loaded files. Show more files to keep looking.':'No matching resources.';
  if(resources.emptyMessage.textContent!==message)resources.emptyMessage.textContent=message;
 }
}
function applyResourceSort(){
 if(resources.nextPageToken&&$('resourcesSort').value!=='name-asc')void loadMoreResources();
 else sortResourceCards();
}
function syncChildOrder(parent,nodes,next=null){
 for(let i=nodes.length-1;i>=0;i--){
  const node=nodes[i];
  if(node.nextElementSibling!==next){
   if(typeof parent.moveBefore==='function')parent.moveBefore(node,next);
   else parent.insertBefore(node,next);
  }
  next=node;
 }
}
function sortResourceCards(){
 const order=$('resourcesSort').value;
 if(resources.nextPageToken||resources.renderedOrder===order||!resources.emptyMessage)return;
 const indexes=order==='name-asc'?null:resources.files.map((_,i)=>i).sort((i,j)=>{
  const a=resources.files[i],b=resources.files[j];
  if(order==='name-desc')return resourceNameOrder.compare(b.name,a.name);
  const aSized=Number.isFinite(a.size),bSized=Number.isFinite(b.size);
  if(aSized!==bSized)return aSized?-1:1;
  if(aSized&&a.size!==b.size)return order==='size-asc'?a.size-b.size:b.size-a.size;
  return resourceNameOrder.compare(a.name,b.name);
 });
 const cards=indexes?indexes.map(index=>resources.cards[index]):resources.cards;
 syncChildOrder($('resourcesList'),cards,resources.emptyMessage);
 resources.renderedOrder=order;
}
async function openResourcePreview(file){
 if(!authenticated()||!file||file.mimeType===RESOURCE_FOLDER_TYPE||!$('resourcesDialog').open)return;
 const dialog=$('resourcePreviewDialog'),visual=resourceVisual(file),id=encodeURIComponent(file.id);
 const requestNumber=++videoPreviewRequest,version=sessionVersion;
 const stage=$('resourcePreviewStage');
 clearResourcePreview();
 $('resourcePreviewHeading').textContent=file.name;
 $('resourcePreviewDownload').dataset.videoId=visual.preview==='video'?file.id:'';
 $('resourcePreviewDownload').href=visual.preview==='video'?'#':resourcePath('/'+id+'/file');
 $('resourcePreviewMessage').textContent='';
 if(visual.preview==='video'){
  stage.textContent='Loading video…';
  dialog.showModal();
  try{
   const viewId=createVideoViewId();
   const view={id:file.id,scope:resources.scope,viewId};
   activeVideoView=view;
   const ticketPath=videoTicketPath(file.id,viewId);
   const result=await api(ticketPath);
   if(requestNumber!==videoPreviewRequest||version!==sessionVersion||!dialog.open||!authenticated()){
    // If the close request raced the initial ticket, release the late lease too.
    if(activeVideoView===view)closeVideoView();
    else releaseVideoView(view);
    return;
   }
   videoViewHeartbeat=setInterval(()=>{
    if(activeVideoView!==view)return;
    void fetch(resourcePath('/'+id+'/video-keepalive'),{
     method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},
     body:JSON.stringify({view_id:viewId})
    }).catch(()=>{});
   },60_000);
   const video=document.createElement('video');
   video.className='resource-preview-video';
   video.controls=true;video.playsInline=true;video.preload='metadata';
   if(result.posterUrl)video.poster=result.posterUrl;
   const message=$('resourcePreviewMessage');
   const preparationPath=resourcePath('/'+id+'/video-compatible');
   const placeholder=document.createElement('div'),preparationLabel=document.createElement('p'),retry=document.createElement('button');
   placeholder.className='resource-video-preparation hidden';
   preparationLabel.className='muted';preparationLabel.setAttribute('role','status');
   retry.type='button';retry.className='small-btn hidden';retry.textContent='Retry playback';
   placeholder.append(preparationLabel,retry);
   let expiry=result.expiresAt,directWatchUrl=result.directWatchUrl;
   let renewing=false,compatible=Boolean(result.compatible),triedCompatible=compatible,usingDirect=result.watchUrl.startsWith('/');
   let restorePosition=0,resumePlayback=false,loadTimer;
   const current=()=>requestNumber===videoPreviewRequest&&version===sessionVersion&&dialog.open&&video.isConnected;
   const expired=()=>!usingDirect&&Number.isFinite(expiry)&&Date.now()>=expiry-30000;
   function playSource(url,fromBeginning=false){
    clearTimeout(loadTimer);
    restorePosition=fromBeginning?0:video.currentTime||0;resumePlayback=fromBeginning||!video.paused;
    const replacing=video.hasAttribute('src');
    video.src=url;
    if(replacing)video.load();
    if(!usingDirect&&directWatchUrl)loadTimer=setTimeout(()=>{if(current()&&video.readyState===0)switchToDirect();},8000);
   }
   function switchToDirect(){
    if(usingDirect||!directWatchUrl||renewing)return false;
    usingDirect=true;message.textContent='Retrying video playback…';
    playSource(directWatchUrl,!placeholder.classList.contains('hidden'));
    return true;
   }
   async function renew(useCompatible=compatible){
    if(renewing||!current())return;
    renewing=true;
    try{
     const deadline=Date.now()+22*60_000;
     const compatibleOptions={method:'POST',body:JSON.stringify({view_id:viewId})};
     let next=useCompatible?await api(preparationPath,compatibleOptions):await api(ticketPath);
     let pollDelay=1000;
     while(next.preparing&&current()){
      preparationLabel.textContent='Preparing a playable version…';
      if(Date.now()>=deadline)throw Error('This video is still being prepared. Open it again shortly.');
      await new Promise(resolve=>setTimeout(resolve,pollDelay));
      pollDelay=3000;
      if(!current())return;
      next=await api(preparationPath,compatibleOptions);
     }
     if(!current())return;
     const switched=(useCompatible||next.compatible)&&!compatible;
     compatible=useCompatible||Boolean(next.compatible);
     expiry=next.expiresAt;
     directWatchUrl=next.directWatchUrl;
     if(next.posterUrl)video.poster=next.posterUrl;
     $('resourcePreviewDownload').href=next.downloadUrl;
     if(switched)preparationLabel.textContent='Loading playable video…';
     if(next.watchUrl.startsWith('/'))usingDirect=true;
     playSource(usingDirect&&directWatchUrl?directWatchUrl:next.watchUrl,switched);
    }catch(error){
     if(current()){
      if(!placeholder.classList.contains('hidden')){preparationLabel.textContent=error.message;retry.classList.remove('hidden');}
      else message.textContent=error.message+' You can still download the original.';
     }
    }finally{renewing=false;}
   }
   function showPreparation(status,failed=false){
    clearTimeout(loadTimer);
    video.classList.add('hidden');placeholder.classList.remove('hidden');retry.classList.toggle('hidden',!failed);
    preparationLabel.textContent=status;message.textContent='';
    if(video.hasAttribute('src')){video.pause();video.removeAttribute('src');video.load();}
   }
   function tryCompatible(){
    if(triedCompatible||renewing)return false;
    triedCompatible=true;
    showPreparation('Preparing a playable version…');
    void renew(true);
    return true;
   }
   retry.addEventListener('click',()=>{if(current()){triedCompatible=false;compatible=false;tryCompatible();}});
   video.addEventListener('loadedmetadata',()=>{
    if(!current())return;
    clearTimeout(loadTimer);
    if(!video.videoWidth){
     if(!tryCompatible()&&compatible)showPreparation('This browser couldn’t display the video.',true);
     return;
    }
    video.classList.remove('hidden');placeholder.classList.add('hidden');
    if(restorePosition>0&&Number.isFinite(video.duration)&&restorePosition<video.duration)video.currentTime=restorePosition;
    if(resumePlayback)void video.play().catch(()=>{});
    message.textContent=compatible?'Playing the compatible copy. Download saves the original.':
     'Use the video controls to play, pause, seek or go fullscreen.';
   });
   video.addEventListener('seeking',()=>{
    if(expired())void renew();
   });
   video.addEventListener('stalled',()=>{
    if(!current()||usingDirect||!directWatchUrl)return;
    clearTimeout(loadTimer);
    loadTimer=setTimeout(()=>{
     if(current()&&video.readyState<3&&(!video.paused||video.readyState===0))switchToDirect();
    },8000);
   });
   video.addEventListener('error',()=>{
    if(!current()||renewing||!video.hasAttribute('src'))return;
    clearTimeout(loadTimer);
    if(expired()){void renew();return;}
    if(!switchToDirect()&&!tryCompatible()){
     if(compatible)showPreparation('Video playback was interrupted.',true);
     else message.textContent='Video playback was interrupted. You can still download the original.';
    }
   });
   stage.replaceChildren(video,placeholder);
   $('resourcePreviewDownload').href=result.downloadUrl;
   message.textContent='Use the video controls to play, pause, seek or go fullscreen.';
   if(result.prepareFirst)tryCompatible();
   else playSource(result.watchUrl);
  }catch(error){
   if(requestNumber===videoPreviewRequest&&version===sessionVersion&&dialog.open){
    stage.textContent='Video unavailable.';
    if(Number(file.size)>0&&Number(file.size)<=50*1024*1024){
     // Video playback needs the Worker; retain the small-file
     // download when the Worker is unavailable.
     $('resourcePreviewDownload').href=resourcePath('/'+id+'/file');
     delete $('resourcePreviewDownload').dataset.videoId;
     $('resourcePreviewMessage').textContent='Video preview is unavailable. You can still download this file.';
    }else $('resourcePreviewMessage').textContent=error.message;
   }
  }
  return;
 }
 if(visual.preview==='image'){
  stage.classList.toggle('resource-alpha',RESOURCE_ALPHA_TYPES.has(file.mimeType));
  const img=document.createElement('img');
  img.src=resourcePath('/'+id+'/preview');
  img.alt=file.name;
  img.className='resource-preview-image';
  img.addEventListener('error',()=>{
   if(dialog.open){stage.textContent='Image preview unavailable. Download the file to view it.';}
  },{once:true});
  stage.append(img);
 }else if(visual.preview==='document'){
  const frame=document.createElement('iframe');
  frame.title='Preview of '+file.name;
  frame.className='resource-preview-frame';
  frame.referrerPolicy='no-referrer';
  frame.src=resourcePath('/'+id+'/preview');
  stage.append(frame);
  $('resourcePreviewMessage').textContent='If the preview does not display, use Download.';
 }else if(file.hasThumbnail){
  const img=document.createElement('img');
  img.className='resource-preview-image';
  img.alt='Google Drive preview of '+file.name;
  img.src=resourcePath('/'+id+'/thumbnail');
  img.addEventListener('error',()=>{
   if(dialog.open)stage.innerHTML='<p class="portal-empty-state">No preview is available for this file. Download it to open it.</p>';
  },{once:true});
  stage.append(img);
  $('resourcePreviewMessage').textContent='Thumbnail preview only. Download the file to view its full contents.';
 }else{
  const icon=document.createElement('span');
  icon.className='resource-file-glyph resource-preview-glyph';icon.textContent=visual.icon;
  stage.append(icon);
  $('resourcePreviewMessage').textContent='A preview is not available for this file type. Download it to open it.';
 }
 dialog.showModal();
}
function resetResourceListing(){
 Object.assign(resources,emptyResourceListing());
 resources.fileById.clear();
 renderResourcePagination();
 $('resourcesList').replaceChildren();
 $('resourcesUploadPanel').classList.add('hidden');
}
function appendResourceFiles(files){
 for(const file of files){
  if(resources.fileById.has(file.id))continue;
  resources.fileById.set(file.id,file);
  resources.files.push(file);
 }
}
async function loadResources(){
 const initial=restoringInitialRoute;
 if(!authenticated())return;
 const version=sessionVersion,revision=++resources.revision;
 const scope=resources.scope,folderId=resources.folderId;
 $('resourcesMessage').textContent='Loading resources…';
 resetResourceListing();
 $('resourcesHistory').classList.toggle('hidden',!canDo('resources'));
 try{
  const result=await (scope==='member'&&!folderId?getMemberResources():api(resourcePath('',true)));
  if(revision!==resources.revision||!isCurrentResourceFolder(version,scope,folderId))return;
  if(!result.configured){$('resourcesMessage').textContent=state.admin?'Google Drive is not connected. Check the integration in Diagnostics.':'Resources are temporarily unavailable. Please try again later.';return;}
  resources.upload=result.upload||null;
  if(resources.upload){
   const {maxBytes,videoOnly}=resources.upload;
   const videoExtensions='.mp4,.webm,.mov';
   $('resourcesFile').accept=videoOnly?videoExtensions:videoExtensions+',.pdf,.png,.jpg,.jpeg,.webp,.txt,.csv,.docx,.xlsx,.pptx';
   $('resourcesUploadLabel').textContent=(videoOnly?'Upload a video':'Upload a resource')+' ('+maxBytes/1048576+' MB max)';
   $('resourcesUploadTypes').textContent=videoOnly?'MP4, WebM or MOV.':'Accepts MP4, WebM, MOV, PDF, images, text, CSV and Office files.';
   $('resourcesUploadPanel').classList.remove('hidden');
  }
  if(Array.isArray(result.files))appendResourceFiles(result.files);
  resources.favoriteIds=new Set(result.favoriteIds||[]);
  resources.nextPageToken=result.nextPageToken||null;renderResourcePagination();
  resources.path=Array.isArray(result.path)?result.path:[];
  renderResourcePath();
  if(resources.files.length||resources.nextPageToken)$('resourcesMessage').textContent=resources.files.length?'':'Show more files to continue browsing.';
   else $('resourcesMessage').innerHTML='<span class="portal-empty-state">'+(folderId?'This folder is empty.':'No resources have been added yet.')+'</span>';
  renderResourceFiles();
  if(scope==='member'&&!folderId&&!initial)window.TMCContent?.onResources();
  applyResourceSort();
 }catch(error){
  if(revision===resources.revision&&isCurrentResourceFolder(version,scope,folderId))$('resourcesMessage').textContent=error.message;
 }
}
function renderResourcePagination(){
 const more=$('resourcesMore'),partial=Boolean(resources.nextPageToken);
 more.classList.toggle('hidden',!partial);more.disabled=resources.loadingMore;
 more.textContent=resources.loadingMore?'Loading…':'Show more files';
 $('resourcesSearch').placeholder=partial?'Search loaded files…':'Search files…';
}
async function loadMoreResources(){
 if(!authenticated()||!$('resourcesDialog').open||resources.loadingMore||!resources.nextPageToken)return;
 const version=sessionVersion,revision=resources.revision,scope=resources.scope,folderId=resources.folderId;
 const current=()=>revision===resources.revision&&isCurrentResourceFolder(version,scope,folderId);
 let loaded=false;
 resources.loadingMore=true;renderResourcePagination();
 if($('resourcesSort').value!=='name-asc')$('resourcesMessage').textContent='Loading all files to sort…';
 try{
  do{
   const cursor=resources.nextPageToken;
   const result=await api(resourcePath('',true)+'&pageToken='+encodeURIComponent(cursor));
   if(!current())return;
   const next=result.nextPageToken;
   if(!result.configured||!Array.isArray(result.files)||(next!=null&&(typeof next!=='string'||next===cursor||resources.loadedPageTokens.has(next))))
    throw Error('The folder returned an incomplete page. Refresh the folder and try again.');
   resources.loadedPageTokens.add(cursor);
   appendResourceFiles(result.files);
   resources.nextPageToken=next||null;loaded=true;
  }while(resources.nextPageToken&&$('resourcesSort').value!=='name-asc');
  $('resourcesMessage').textContent='';
 }catch(error){if(current())$('resourcesMessage').textContent=error.message;}
 finally{
  if(current()){
   resources.loadingMore=false;renderResourcePagination();
   if(loaded){
    renderResourceFiles();sortResourceCards();
   }
  }
 }
}
async function loadResourceActivity(more=false,refresh=false){
 if(!canDo('resources')||!authenticated())return;
 // A repeated click/toggle should not download the same page twice. A file
 // mutation during a pending read instead schedules one subsequent refresh.
 if(resources.historyLoading){
  if(refresh)resources.historyRefreshPending=true;
  return;
 }
 if(!more){resources.historyCursor=null;resources.historyLoaded=false;$('resourcesHistoryList').replaceChildren();}
 if(more&&!resources.historyCursor)return;
 const version=sessionVersion,historyRevision=resources.historyRevision,moreButton=$('resourcesHistoryMore');
 resources.historyLoading=true;moreButton.disabled=true;
 try{
  const q=resources.historyCursor?'?before='+encodeURIComponent(resources.historyCursor):'';
  const result=await api('/api/resources/activity'+q);
  if(version!==sessionVersion||historyRevision!==resources.historyRevision||!$('resourcesDialog').open)return;
  const fragment=document.createDocumentFragment();
  for(const item of result.items||[]){
   const entry=document.createElement('div');entry.className='resources-history-item';
   const text=document.createElement('span');
   text.textContent=item.actor_name+': '+item.action.replaceAll('_',' ')+' · '+item.subject;
   const date=document.createElement('time');date.dateTime=item.created_at;date.textContent=dateTimeString(item.created_at);
   entry.append(text,date);fragment.append(entry);
  }
  if(fragment.children.length)$('resourcesHistoryList').querySelector('.portal-empty-state')?.remove();
  $('resourcesHistoryList').append(fragment);
  resources.historyCursor=result.nextCursor||null;resources.historyLoaded=true;
  moreButton.classList.toggle('hidden',!resources.historyCursor);
  if(!$('resourcesHistoryList').children.length)$('resourcesHistoryList').innerHTML='<p class="portal-empty-state">No resource changes yet.</p>';
 }catch(error){if(version===sessionVersion&&historyRevision===resources.historyRevision&&$('resourcesDialog').open)$('resourcesMessage').textContent=error.message;}
 finally{
  if(version===sessionVersion&&historyRevision===resources.historyRevision){
   resources.historyLoading=false;moreButton.disabled=false;
   if(resources.historyRefreshPending){
    resources.historyRefreshPending=false;
    if(canDo('resources')&&authenticated()&&$('resourcesDialog').open)void loadResourceActivity();
   }
  }
 }
}
function updateResourceScopeControl(){
 const select=$('resourcesScope');
 select.classList.toggle('hidden',!state.admin);
 select.querySelector('[value="admin"]').classList.toggle('hidden',!state.admin);
}
$('shortcutResources').addEventListener('click',()=>{
 toggleAccountMenu(false);
 if(!authenticated())return;
 if($('app').dataset.page!=='resources'){
  resetResourceUpload();
  resources.scope='member';resources.folderId=null;resources.path=[];
  $('resourcesScope').value='member';$('resourcesSearch').value='';renderResourcePath();
 }
 updateResourceScopeControl();
 showPortalPage($('resourcesDialog'),'library');
 loadResources();
 if(canDo('resources')&&$('resourcesHistoryPanel').open)void loadResourceActivity();
});
$('resourcesScope').addEventListener('change',()=>{
 if(!state.admin&&$('resourcesScope').value==='admin'){$('resourcesScope').value='member';return;}
 resetResourceUpload();
 resources.scope=$('resourcesScope').value;
 resources.folderId=null;resources.path=[];renderResourcePath();
 $('resourcesSearch').value='';loadResources();
});
$('resourcesPath').addEventListener('click',event=>{
 const button=event.target.closest('button[data-resource-folder]');
 if(!button||!authenticated())return;
 const id=button.dataset.resourceFolder;
 if(id&&!resources.path.some(entry=>entry.id===id))return;
 void openResourceFolder(id);
});
$('resourcesSearch').addEventListener('input',renderResourceFiles);
$('resourcesSort').addEventListener('change',applyResourceSort);
$('resourcesRefresh').addEventListener('click',loadResources);
$('resourcesMore').addEventListener('click',loadMoreResources);
$('resourcesHistoryPanel').addEventListener('toggle',()=>{
 if($('resourcesHistoryPanel').open&&!resources.historyLoaded)loadResourceActivity();
});
$('resourcesHistoryMore').addEventListener('click',()=>loadResourceActivity(true));
$('resourcesUpload').addEventListener('click',async()=>{
 if(!authenticated()||!resources.upload)return;
 const input=$('resourcesFile'),file=input.files?.[0],button=$('resourcesUpload');
 const {maxBytes}=resources.upload;
 if(!file?.size){$('resourcesMessage').textContent='Select a nonempty file first.';return;}
 if(file.size>maxBytes){$('resourcesMessage').textContent='Choose a file up to '+maxBytes/1048576+' MB.';return;}
 if(!input.accept.split(',').includes(file.name.slice(file.name.lastIndexOf('.')).toLowerCase())){
  $('resourcesMessage').textContent='Choose a supported file type.';return;
 }
 const version=sessionVersion,scope=resources.scope,folderId=resources.folderId;
 const sameFolder=()=>isCurrentResourceFolder(version,scope,folderId);
 setControlsDisabled([button,input],true);$('resourcesMessage').textContent='Uploading…';
 try{
  await api(resourcePath('',true),{method:'POST',headers:{'Content-Type':'application/octet-stream','X-Resource-Name':encodeURIComponent(file.name)},body:file,timeoutMs:15*60_000});
  if(version!==sessionVersion)return;
  input.value='';
  if(scope==='member'&&(folderId||!sameFolder()))window.TMCContent?.onResources();
  if(sameFolder()){
   await loadResources();
   if(sameFolder()){
    const panel=$('resourcesUploadPanel'),restoreFocus=panel.contains(document.activeElement);
    panel.open=false;
    if(restoreFocus&&!panel.classList.contains('hidden'))$('resourcesUploadLabel').focus();
    $('resourcesMessage').textContent='Uploaded '+file.name+'.';
   }
  }
  if(resources.historyLoaded&&$('resourcesDialog').open)void loadResourceActivity(false,true);
 }catch(error){if(sameFolder())$('resourcesMessage').textContent=error.message;}
 finally{if(version===sessionVersion){setControlsDisabled([button,input],false);}}
});
function startResourceDownload(url,name){
 const link=document.createElement('a');
 link.href=url;link.rel='noreferrer';link.download=name;
 document.body.append(link);
 try{link.click();}
 finally{link.remove();}
}
$('resourcesList').addEventListener('click',async event=>{
 if(!authenticated())return;
 const download=event.target.closest('button[data-resource-download]');
 if(download){
  const file=resources.fileById.get(decodeURIComponent(download.dataset.resourceDownload));
  if(!file||!RESOURCE_VIDEO_TYPES.has(file.mimeType)||download.disabled)return;
  const version=sessionVersion;download.disabled=true;
  try{
   const result=await requestVideoDownload(file.id);
   if(version!==sessionVersion||!authenticated())return;
   startResourceDownload(result.downloadUrl,file.name);
  }catch(error){if(version===sessionVersion)$('resourcesMessage').textContent=error.message;}
  finally{download.disabled=false;}
  return;
 }
 const actionButton=event.target.closest('button[data-resource-action]');
 if(actionButton){
  const id=actionButton.dataset.id,record=resources.fileById.get(decodeURIComponent(id));
  if(!record||!canDo('resources'))return;
  const action=actionButton.dataset.resourceAction;
  const menu=actionButton.closest('.resource-file-actions');
  menu.open=false;
  menu.querySelector('summary').focus({preventScroll:true});
  let name;
  if(action==='rename'){
   name=window.prompt(record.mimeType===RESOURCE_FOLDER_TYPE?'New folder name':'New file name',record.name);
   if(!name||name===record.name)return;
  }else if(action==='remove'){
   if(!window.confirm(record.mimeType===RESOURCE_FOLDER_TYPE?'Move folder "'+record.name+'" and all its contents to Google Drive trash?':'Move "'+record.name+'" to Google Drive trash?'))return;
  }
  const version=sessionVersion,scope=resources.scope,folder=resources.folderId;
  const sameFolder=()=>isCurrentResourceFolder(version,scope,folder);
  actionButton.disabled=true;$('resourcesMessage').textContent='Saving…';
  try{
   if(action==='rename')await apiJson(resourcePath('/'+id),'PATCH',{name});
   else if(action==='remove')await api(resourcePath('/'+id),{method:'DELETE'});
   else return;
   if(version!==sessionVersion)return;
   if(scope==='member'){
    if(!folder)inFlight.resources=null;
    if(action==='remove'&&(folder||!sameFolder()))window.TMCContent?.onResources();
   }
   if(sameFolder()){
    await loadResources();
    if(sameFolder()&&document.activeElement===document.body){
     const replacement=$('resource-'+id)?.querySelector('.resource-file-actions summary');
     (replacement??$('resourcesSearch')).focus({preventScroll:true});
    }
   }
   if(version===sessionVersion&&canDo('resources')&&resources.historyLoaded&&$('resourcesDialog').open)void loadResourceActivity(false,true);
  }catch(error){if(sameFolder())$('resourcesMessage').textContent=error.message;}
  finally{actionButton.disabled=false;}
  return;
 }
 const folderButton=event.target.closest('button[data-resource-open]');
 if(folderButton){
  const folder=resources.fileById.get(decodeURIComponent(folderButton.dataset.resourceOpen));
  if(folder?.mimeType===RESOURCE_FOLDER_TYPE)void openResourceFolder(folder.id);
  return;
 }
 const button=event.target.closest('button[data-resource-preview]');
 if(!button)return;
 const file=resources.fileById.get(decodeURIComponent(button.dataset.resourcePreview));
 openResourcePreview(file);
});
function retryImagePreview(img){
 if(img.dataset.triedOriginal)return false;
 img.dataset.triedOriginal='true';
 img.src=(img.getAttribute('src')||'').replace('/thumbnail?','/preview?');
 return true;
}
$('resourcesList').addEventListener('error',event=>{
 const img=event.target;
 if(!img.matches?.('img.resource-thumbnail'))return;
 const original=img.getAttribute('src')||'';
 const kind=img.dataset.previewKind;
 if(kind==='image'&&retryImagePreview(img))return;
 if(kind==='pdf'){
  // Drive often omits or rejects PDF thumbnails. Use the browser's PDF
  // first-page renderer instead of reverting to the generic PDF icon.
  const frame=document.createElement('iframe');
  frame.className='resource-thumbnail-frame';
  frame.title='PDF page preview';
  frame.loading='lazy';frame.tabIndex=-1;frame.setAttribute('aria-hidden','true');
  frame.referrerPolicy='no-referrer';
  frame.src=original.replace('/thumbnail?','/preview?')+
   '#toolbar=0&navpanes=0&scrollbar=0&page=1&zoom=page-width';
  img.replaceWith(frame);
  return;
 }
 const area=img.closest?.('.resource-thumbnail-area');
 const fallback=area?.querySelector('.resource-thumbnail-fallback');
 area?.classList.remove('resource-alpha');
 img.remove();
 if(fallback)fallback.querySelector('span:last-child').textContent=kind==='video'?'Play video':'Preview unavailable';
},true);
$('resourcesDialog').addEventListener('close',()=>{
 if($('resourcesDialog').open)return;
 // A response started in an earlier dialog session must not populate a newly
 // opened activity list or block its next page request.
 resetResourceHistory();
 $('resourcePreviewDialog').close();
});
$('resourcePreviewDialog').addEventListener('close',()=>{
 videoPreviewRequest++;
 clearResourcePreview();
 const download=$('resourcePreviewDownload');
 download.removeAttribute('href');
 delete download.dataset.videoId;
});
$('resourcePreviewDownload').addEventListener('click',async event=>{
 const button=$('resourcePreviewDownload'),id=button.dataset.videoId;
 if(!id)return;
 // Generate a fresh download link when clicked, even if preview has been
 // open for longer than the signed media URL's lifetime.
 event.preventDefault();
 if(!authenticated()||button.dataset.loading==='true')return;
 const version=sessionVersion,requestNumber=videoPreviewRequest;
 button.dataset.loading='true';
 try{
  const next=await requestVideoDownload(id);
  if(version!==sessionVersion||requestNumber!==videoPreviewRequest||!authenticated())return;
  const file=resources.fileById.get(id);
  startResourceDownload(next.downloadUrl,file?.name||'video');
 }catch(error){
  if(version===sessionVersion&&requestNumber===videoPreviewRequest)
   $('resourcePreviewMessage').textContent=error.message;
 }finally{delete button.dataset.loading;}
});
$('resourcesList').addEventListener('keydown',event=>{
 const menu=event.target.closest('.resource-file-actions[open]');
 if(!menu||event.key!=='Escape')return;
 event.preventDefault();
 menu.open=false;
 menu.querySelector('summary').focus();
});
let populatedTimeZones=null;
function populateSettingsTimeZones(current){
 const select=$('settingsTimeZone');
 const ids=timeZoneIds(displayZone());
 if(populatedTimeZones!==ids){
  const fragment=document.createDocumentFragment();
  for(const id of ['auto',...ids]){
   const option=document.createElement('option');option.value=id;
   option.textContent=id==='auto'?'Use device time zone':id.replaceAll('_',' ');
   fragment.append(option);
  }
  select.replaceChildren(fragment);
  populatedTimeZones=ids;
 }
 select.value=current;
}
const settingsTabs=$('settingsDialog').querySelectorAll('[data-settings-tab]');
function syncSettingsMobileNav(){
 const select=$('settingsMobileSection'),visible=[...settingsTabs].filter(button=>!button.closest('[hidden]'));
 const signature=visible.map(button=>button.getAttribute('aria-controls')).join(',');
 if(select.dataset.sections!==signature){
  const groups=new Map();
  for(const button of visible){
   const label=button.closest('.settings-nav-group').querySelector('h3').textContent;
   if(!groups.has(label)){
    const group=document.createElement('optgroup');group.label=label;groups.set(label,group);
   }
   groups.get(label).append(new Option(button.textContent.trim(),button.getAttribute('aria-controls')));
  }
  select.replaceChildren(...groups.values());
  select.dataset.sections=signature;
 }
 const active=visible.find(button=>button.hasAttribute('aria-current'));
 if(active)select.value=active.getAttribute('aria-controls');
}
function selectSettingsSection(selected){
 if(!selected||selected.closest('[hidden]'))return;
 const previous=[...settingsTabs].find(button=>button.hasAttribute('aria-current'));
 if(previous?.getAttribute('aria-controls')==='securitySettings'&&selected!==previous)clearAccountSessions();
 if(previous===$('discordSettingsButton')&&selected!==previous)clearWhatsappMemberLinks();
 if(previous===$('discordAdminButton')&&selected!==previous)closeDiscordAdmin();
 if(previous===$('whatsappAdminButton')&&selected!==previous)closeWhatsappAdmin();
 for(const button of settingsTabs){
  const active=button===selected;
  if(active)button.setAttribute('aria-current','true');
  else button.removeAttribute('aria-current');
  $(button.getAttribute('aria-controls')).hidden=!active;
 }
 syncSettingsMobileNav();
}
let accountSessionsRequest=null;
function clearAccountSessions(){
 accountSessionsRequest=null;
 $('accountSessionsList').replaceChildren();
 $('accountSessionsMessage').textContent='';
 $('signOutOtherSessions').hidden=true;
}
function renderAccountSessions(items){
 const fragment=document.createDocumentFragment();
 for(const item of items){
  const row=document.createElement('li'),summary=document.createElement('div'),title=document.createElement('strong'),activity=document.createElement('span');
  title.textContent=item.device;
  activity.textContent=item.last_active_at?'Last active '+dateTimeString(item.last_active_at):'Activity unavailable';
  summary.append(title,activity);row.append(summary);
  if(item.current){
   const badge=document.createElement('span');badge.className='settings-session-current';badge.textContent='This device';row.append(badge);
  }else{
   const button=document.createElement('button');button.type='button';button.className='small-btn';button.textContent='Sign out';
   button.setAttribute('aria-label','Sign out '+item.device);button.dataset.sessionReference=item.reference;row.append(button);
  }
  fragment.append(row);
 }
 $('accountSessionsList').replaceChildren(fragment);
 $('signOutOtherSessions').hidden=!items.some(item=>!item.current);
}
async function loadAccountSessions(reference=null){
 if(!authenticated()||accountSessionsRequest)return;
 const request={};
 accountSessionsRequest=request;
 const active=makeGuard(()=>accountSessionsRequest===request);
 const message=$('accountSessionsMessage');
 const setBusy=busy=>setFormBusy('securitySettings',busy,'#accountSessionsList button,#signOutOtherSessions');
 setBusy(true);
 message.textContent=reference?'Signing out…':'Loading sessions…';
 let revoked=false;
 try{
  if(reference){await api('/api/account/sessions/'+encodeURIComponent(reference),{method:'DELETE'});revoked=true;}
  const result=await api('/api/account/sessions');
  if(!active())return;
  renderAccountSessions(result.sessions);
  message.textContent=reference?(reference==='others'?'Other sessions signed out.':'Session signed out.'):'';
 }catch(error){
  if(active()){
   if(revoked){$('accountSessionsList').replaceChildren();$('signOutOtherSessions').hidden=true;}
   message.textContent=error.message;
  }
 }finally{
  if(active()){
   accountSessionsRequest=null;
   setBusy(false);
  }
 }
}
$('accountSessionsList').addEventListener('click',event=>{
 const button=event.target.closest('[data-session-reference]');
 if(button&&!button.disabled&&confirm('Sign out this session?'))void loadAccountSessions(button.dataset.sessionReference);
});
$('signOutOtherSessions').addEventListener('click',()=>{
 if(!$('signOutOtherSessions').disabled&&confirm('Sign out all other sessions? This device will stay signed in.'))void loadAccountSessions('others');
});

function activateSettingsTab(button){
 if(!authenticated()||!button||button.closest('[hidden]'))return;
 selectSettingsSection(button);
 if(button===$('discordSettingsButton')){void discordSettings();void whatsappSettings();void whatsappSettings('GET','baileys');}
 if(button.getAttribute('aria-controls')==='securitySettings')void loadAccountSessions();
 if(button===$('discordAdminButton')){void openDiscordAdmin();void botIntegration('discord');void openBotCommandSettings('discord');}
 if(button===$('whatsappAdminButton')){void openWhatsappAdmin();openBaileysAdmin();void botIntegration('whatsapp');void openBotCommandSettings('whatsapp');}
}
for(const button of settingsTabs)button.addEventListener('click',()=>activateSettingsTab(button));
$('settingsMobileSection').addEventListener('change',event=>activateSettingsTab([...settingsTabs].find(button=>button.getAttribute('aria-controls')===event.target.value)));

const botIntegrationViews={discord:{},whatsapp:{}};
function closeBotIntegration(platform){
 const view=botIntegrationViews[platform];
 view.active=null;
 const toggle=$(platform+'IntegrationToggle');toggle.hidden=true;toggle.disabled=false;
 $(platform+'IntegrationStatus').textContent='';
 if(platform==='discord'){
  $('discordSyncCommands').hidden=$('discordSyncHint').hidden=true;$('discordSyncCommands').disabled=false;$('discordSyncMessage').textContent='';
 }
}
function integrationCurrent(platform,active){
 return botIntegrationViews[platform].active===active&&active.version===sessionVersion&&authenticated()&&state.admin&&!$(platform+'AdminPanel').hidden;
}
function renderBotIntegration(platform,active,result){
 const status=result[platform],toggle=$(platform+'IntegrationToggle'),message=$(platform+'IntegrationStatus');
 if(!status||typeof status.enabled!=='boolean'||typeof status.configured!=='boolean')throw Error('Unable to load bot controls.');
 active.status=status;
 toggle.hidden=!status.configured;
 toggle.title=status.enabled?(platform==='whatsapp'?'Pause Cloud API':'Pause bot'):(platform==='whatsapp'?'Resume Cloud API':'Resume bot');toggle.setAttribute('aria-label',toggle.title);
 toggle.querySelector('path').setAttribute('d',status.enabled?'M9 5v14M15 5v14':'m8 5 11 7-11 7z');
 message.textContent=status.configured&&!status.enabled&&platform==='discord'?'Commands and scheduled posts paused; role sync continues.':'';
 if(platform==='discord'){$('discordSyncCommands').hidden=$('discordSyncHint').hidden=!status.configured;$('discordSyncCommands').disabled=botIntegrationViews.discord.sync?.version===sessionVersion;}
}
async function botIntegration(platform,toggle=false,refresh=false){
 const view=botIntegrationViews[platform],button=$(platform+'IntegrationToggle');
 if(!state.admin||!authenticated()||$(platform+'AdminPanel').hidden)return;
 if(toggle&&(!view.active?.status?.configured||button.disabled))return;
 if(!toggle&&view.active&&!refresh)return;
 if(view.active&&button.disabled)return;
 const active=view.active||{version:sessionVersion};view.active=active;
 button.disabled=true;
 try{
  if(view.pending?.version===active.version)await view.pending.promise.catch(()=>{});
  if(!integrationCurrent(platform,active))return;
  const options=toggle?{method:'PATCH',body:JSON.stringify({platform,enabled:!active.status.enabled})}:undefined;
  const request={version:active.version,promise:api('/api/admin/bot-integrations',options)};view.pending=request;
  let result;try{result=await request.promise;}finally{if(view.pending===request)view.pending=null;}
  if(!integrationCurrent(platform,active))return;
  renderBotIntegration(platform,active,result);
  if(toggle){
   if(platform==='discord')void openDiscordAdmin();
   else void openWhatsappAdmin();
  }
 }catch(error){if(integrationCurrent(platform,active))$(platform+'IntegrationStatus').textContent=error.status===404?'Bot controls unavailable.':error.message;}
 finally{if(integrationCurrent(platform,active))button.disabled=false;}
}
for(const platform of Object.keys(botIntegrationViews))
 $(platform+'IntegrationToggle').addEventListener('click',()=>void botIntegration(platform,true));
$('discordSyncCommands').addEventListener('click',async()=>{
 const view=botIntegrationViews.discord,active=view.active,button=$('discordSyncCommands'),message=$('discordSyncMessage');
 if(!active||!integrationCurrent('discord',active)||!active.status?.configured||button.disabled||view.sync?.version===sessionVersion)return;
 button.disabled=true;message.textContent='Syncing commands…';
 const sync={version:sessionVersion,promise:api('/api/admin/discord/sync-commands',{method:'POST'})};view.sync=sync;
 try{
  const result=await sync.promise;
  if(integrationCurrent('discord',active))message.textContent=result.changed?'Commands synced.':'Commands are up to date.';
 }catch(error){if(integrationCurrent('discord',active))message.textContent=error.message;}
 finally{
  if(view.sync===sync)view.sync=null;
  if(view.active&&integrationCurrent('discord',view.active))button.disabled=false;
 }
});
const botCommandViews={discord:{},whatsapp:{}};
function clearBotCommandSettings(platform){
 botCommandViews[platform].view=null;
 $(platform+'CommandList').replaceChildren();$(platform+'CommandStatus').textContent='';
}
function renderBotCommands(platform,commands){
 const list=$(platform+'CommandList');list.replaceChildren();
 for(const command of commands){
  if(command.required)continue;
  const label=document.createElement('label'),input=document.createElement('input'),text=document.createElement('span'),description=document.createElement('small');
  label.className='bot-command-option';input.type='checkbox';input.checked=command.enabled;input.dataset.command=command.name;
  text.textContent=(platform==='discord'?'/':'!')+command.name;description.textContent=command.description;text.append(description);label.append(input,text);list.append(label);
 }
}
function botCommandCurrent(platform,view,version){return version===sessionVersion&&botCommandViews[platform].view===view&&state.admin&&authenticated()&&!$(platform+'AdminPanel').hidden;}
async function openBotCommandSettings(platform){
 const settings=botCommandViews[platform],version=sessionVersion,view={};settings.view=view;
 const list=$(platform+'CommandList'),status=$(platform+'CommandStatus');list.replaceChildren();status.textContent='Loading commands…';
 try{
  if(settings.pending)await settings.pending;
  if(!botCommandCurrent(platform,view,version))return;
  const result=await api('/api/admin/'+platform+'/commands');
  if(!botCommandCurrent(platform,view,version))return;
  renderBotCommands(platform,result.commands);status.textContent='';
 }catch(error){if(botCommandCurrent(platform,view,version))status.textContent=error.message;}
}
for(const platform of ['discord','whatsapp'])$(platform+'CommandList').addEventListener('change',async event=>{
 const input=event.target,settings=botCommandViews[platform],view=settings.view,version=sessionVersion,list=event.currentTarget,status=$(platform+'CommandStatus');
 if(!input.dataset.command||settings.pending||!botCommandCurrent(platform,view,version))return;
 const name=input.dataset.command,enabled=input.checked,focused=document.activeElement===input;
 setControlsDisabled(list.querySelectorAll('input'),true);
 status.textContent='Saving…';
 try{
  const request=apiJson('/api/admin/'+platform+'/commands','PATCH',{name,enabled});
  settings.pending=request.then(()=>{},()=>{});
  const result=await request;
  if(!botCommandCurrent(platform,view,version))return;
  renderBotCommands(platform,result.commands);status.textContent='Saved.';
  if(focused)[...list.querySelectorAll('input')].find(field=>field.dataset.command===name)?.focus({preventScroll:true});
 }catch(error){if(botCommandCurrent(platform,view,version)){input.checked=!enabled;status.textContent=error.message;}}
 finally{settings.pending=null;if(botCommandCurrent(platform,view,version))setControlsDisabled(list.querySelectorAll('input'),false);}
});
function resetSettingsSections(){
 selectSettingsSection(settingsTabs[0]);
}
$('openSettings').addEventListener('click',async()=>{
 toggleAccountMenu(false);
 if(!authenticated())return;
 showPortalPage($('settingsDialog'),'settings');
 $('settingsSave').disabled=true;$('settingsMessage').textContent='Loading settings…';
 populateLandingPages();
 const version=sessionVersion;
 if(discordIntent||whatsappIntent){discordIntent=whatsappIntent=false;activateSettingsTab($('discordSettingsButton'));}
 else if(!$('securitySettings').hidden)void loadAccountSessions();
 const result=await loadAccountSettings();
 if(version!==sessionVersion||!$('settingsDialog').open)return;
 $('settingsAppearance').value=displaySettings.appearance;
 populateSettingsTimeZones(displaySettings.timeZone);
 $('settingsTimeFormat').value=displaySettings.timeFormat;
 $('settingsDateFormat').value=displaySettings.dateFormat;
 populateLandingPages();
 $('settingsMessage').textContent=result?'':'Unable to load settings. Try reopening settings.';
 $('settingsSave').disabled=!result;
});
const reportHints={
 roster:'Current accounts and membership details.',
 'volunteer-hours':'Verified volunteer time by verification date (Eastern time).',
 'event-attendance':'Recorded member and guest attendance by event date (Eastern time).',
 'task-completion':'Completed assignments and finished recurring cycles by completion date (Eastern time).'
};
function setReportExportBusy(busy){
 const roster=$('reportExportType').value==='roster';
 $('reportExportType').disabled=$('reportExportDownload').disabled=busy;
 $('reportExportFrom').disabled=$('reportExportTo').disabled=busy||roster;
}
function updateReportExport(){
 const type=$('reportExportType').value;
 $('reportExportDates').hidden=type==='roster';
 $('reportExportHint').textContent=reportHints[type]||'';
 $('reportExportMessage').textContent='';
 setReportExportBusy(false);
}
function resetReportExport(){
 $('reportExportForm').reset();
 updateReportExport();
}
$('reportExportType').addEventListener('change',updateReportExport);
$('reportExportForm').addEventListener('submit',async event=>{
 event.preventDefault();
 const button=$('reportExportDownload'),message=$('reportExportMessage');
 if(!authenticated()||!canDo('reports')||button.disabled)return;
 const type=$('reportExportType').value;
 if(!Object.hasOwn(reportHints,type))return;
 const query=new URLSearchParams({report:type});
 if(type!=='roster'){
  const from=$('reportExportFrom').value,to=$('reportExportTo').value;
  if(from&&to&&from>to){message.textContent='The end date must not precede the start date.';return;}
  if(from)query.set('from',from);
  if(to)query.set('to',to);
 }
 message.textContent='Preparing report…';
 await runAction(setReportExportBusy,text=>{message.textContent=text;},async version=>{
  const blob=await api('/api/admin/reports.csv?'+query.toString(),{csv:true,headers:{Accept:'text/csv'}});
  if(version!==sessionVersion||!canDo('reports'))return;
  downloadBlob(blob,'tmc-'+type+'.csv',1000);
  message.textContent='Download started.';
 });
});
$('settingsForm').addEventListener('submit',async event=>{
 event.preventDefault();
 if(!authenticated()||$('settingsSave').disabled)return;
 const next={appearance:$('settingsAppearance').value,timeFormat:$('settingsTimeFormat').value,dateFormat:$('settingsDateFormat').value,timeZone:$('settingsTimeZone').value};
 const landingPage=$('settingsLandingPage').value;
 if(landingPage!==displaySettings.landingPage&&availableLandingPages().includes(landingPage))next.landingPage=landingPage;
 $('settingsMessage').textContent='Saving settings…';
 const setBusy=busy=>{
  $('settingsSave').disabled=busy;
  if(!busy)settingsSavePending=null;
 };
 await runAction(setBusy,text=>{$('settingsMessage').textContent=text;},async version=>{
  const pending=apiJson('/api/settings','PATCH',next);
  settingsSavePending=pending.then(()=>{},()=>{});
  const result=await pending;
  if(version!==sessionVersion)return;
  settingsPersonId=String(state.personId);
  applyDisplaySettings(result.preferences);
  $('settingsMessage').textContent='Settings saved.';
 });
});
const discordQuery=new URLSearchParams(location.search);
let whatsappIntent=location.pathname.replace(/\/$/,'')==='/settings'&&discordQuery.get('whatsapp')==='connect';
if(whatsappIntent){
 const url=new URL(location.href);url.searchParams.delete('whatsapp');history.replaceState(history.state,'',url);
}
let discordIntent=location.pathname.replace(/\/$/,'')==='/settings'&&(discordQuery.get('discord')==='connect'||discordQuery.has('code')&&discordQuery.has('state')||discordQuery.has('error'));
let discordAuthorization=discordIntent&&discordQuery.has('code')&&discordQuery.has('state')?{code:discordQuery.get('code'),state:discordQuery.get('state')}:null;
let discordDenied=discordIntent&&discordQuery.has('error');
if(discordIntent){
 const url=new URL(location.href);
 for(const key of ['discord','code','state','error','error_description','iss'])url.searchParams.delete(key);
 history.replaceState(history.state,'',url);
}
async function discordSettings(action='GET'){
 const version=sessionVersion,button=$('discordSettingsButton'),message=$('discordMessage');
 if(!authenticated()||button.disabled)return;
 button.disabled=true;
 $('discordConnect').hidden=$('discordDisconnect').hidden=true;
 message.textContent='Loading…';
 try{
  let result;
  if(action==='start'){
   result=await api('/api/account/discord/start',{method:'POST'});
   if(version===sessionVersion)location.assign(result.url);
   return;
  }
  if(discordAuthorization){
   action= 'finish';const authorization=discordAuthorization;discordAuthorization=null;
   result=await apiJson('/api/account/discord/finish','POST',authorization);
  }else result=await api('/api/account/discord',{method:action});
  if(version!==sessionVersion)return;
  message.textContent=!result.available?accountUnavailable():result.enabled===false?(result.linked?'Linked; bot is paused.':'Bot is paused.'):result.linked?'Connected.':discordDenied?'Discord authorization was cancelled.':'Sync your membership roles.';
  $('discordConnect').hidden=!result.available||result.enabled===false||result.linked;
  $('discordDisconnect').hidden=!result.available||!result.linked;
  discordDenied=false;
 }catch(error){
  if(version===sessionVersion){
   message.textContent=error.message;
   if(action==='DELETE')$('discordDisconnect').hidden=false;
   else if(action==='start'||action==='finish')$('discordConnect').hidden=false;
  }
 }finally{if(version===sessionVersion)button.disabled=false;}
}
async function openDiscordAdmin(){
 const button=$('discordAdminButton'),status=$('discordAdminStatus'),version=sessionVersion;
 if(!authenticated()||!state.admin||button.disabled)return;
 button.disabled=true;$('discordAdmin').hidden=true;
 status.textContent='Loading…';
 try{
  if(discordAdminSavePending)await discordAdminSavePending;
  if(version!==sessionVersion||!state.admin||$('discordAdminPanel').hidden)return;
  const result=await api('/api/admin/discord');
  if(version!==sessionVersion||!state.admin||$('discordAdminPanel').hidden)return;
  const form=$('discordAdmin');
  status.textContent='';
  $('discordAdminMessage').textContent=result.online?'':'Unable to reach Discord. Check the bot connection.';
  form.querySelector('button[type=submit]').disabled=!result.online;
  const positions=result.positions||[];
  $('discordPositionRoles').replaceChildren(...positions.map(position=>{
   const label=document.createElement('label'),select=document.createElement('select');
   label.textContent=position.name;select.name=position.key;label.append(select);return label;
  }));
  for(const [key,choices] of Object.entries({verseChannel:result.channels,eventsChannel:result.channels,memberRole:result.roles,leaderRole:result.roles,...Object.fromEntries(positions.map(position=>[position.key,result.roles]))})){
   const field=form.elements.namedItem(key),selected=result.settings[key];
   const isRole=key==='memberRole'||key==='leaderRole'||key.startsWith('positionRole_'),options=[new Option('None','')];
   if(isRole){
    const available=document.createElement('optgroup'),unavailable=document.createElement('optgroup');
    available.label='Available roles';unavailable.label='Unavailable roles';
    for(const item of choices){
     const disabled=item.eligible===false,option=new Option(item.name+(disabled?' — '+(item.reason||'Unavailable'):''),item.id);
     option.disabled=disabled;(disabled?unavailable:available).append(option);
    }
    if(selected&&!choices.some(item=>item.id===selected)){
     const missing=new Option('Unavailable ('+selected+')',selected);missing.disabled=true;unavailable.append(missing);
    }
    if(available.children.length)options.push(available);
    if(unavailable.children.length)options.push(unavailable);
   }else{
    options.push(...choices.map(item=>new Option('#'+item.name,item.id)));
    if(selected&&!choices.some(item=>item.id===selected))options.push(new Option('Unavailable ('+selected+')',selected));
   }
   field.replaceChildren(...options);
  }
  for(const [key,value] of Object.entries(result.settings)){
   const field=form.elements.namedItem(key);
   if(!field)continue;
   if(field.type==='checkbox')field.checked=value;
   else field.value=value;
  }
  $('discordCounts').textContent=result.linked+(result.linked===1?' linked member':' linked members')+(result.disconnecting?', '+result.disconnecting+' disconnecting':'');
  form.hidden=false;
 }catch(error){
  if(version===sessionVersion&&state.admin&&!$('discordAdminPanel').hidden)status.textContent=error.status===404?'Discord is not configured. Set up the bot and OAuth connection on the server.':error.message;
 }finally{if(version===sessionVersion)button.disabled=false;}
}
function closeDiscordAdmin(){
 closeBotIntegration('discord');
 clearBotCommandSettings('discord');
 $('discordAdminPanel').hidden=true;$('discordAdmin').hidden=true;
 $('discordAdminStatus').textContent=$('discordAdminMessage').textContent=$('discordCounts').textContent='';
 $('discordAdmin').reset();
 $('discordPositionRoles').parentElement.open=false;
 $('discordPositionRoles').replaceChildren();
 for(const select of $('discordAdmin').querySelectorAll('select'))select.replaceChildren();
}

$('discordConnect').addEventListener('click',()=>void discordSettings('start'));
$('discordDisconnect').addEventListener('click',()=>{if(confirm('Disconnect your Discord account?'))void discordSettings('DELETE');});
$('discordAdmin').addEventListener('submit',async event=>{
 event.preventDefault();
 if(!authenticated()||!state.admin)return;
 const version=sessionVersion,form=event.currentTarget,button=form.querySelector('button[type=submit]');
 if(button.disabled)return;
 button.disabled=true;
 const next=Object.fromEntries([...form.elements].filter(field=>field.name).map(field=>[field.name,field.type==='checkbox'?field.checked:field.value.trim()]));
 try{
  const pending=apiJson('/api/admin/discord','PATCH',next);
  discordAdminSavePending=pending.then(()=>{},()=>{});
  await pending;
  if(version===sessionVersion&&state.admin&&!$('discordAdminPanel').hidden)$('discordAdminMessage').textContent='Discord settings saved.';
 }catch(error){if(version===sessionVersion&&state.admin&&!$('discordAdminPanel').hidden)$('discordAdminMessage').textContent=error.message;}
 finally{if(version===sessionVersion){discordAdminSavePending=null;button.disabled=false;}}
});
function closeDiscordSettings(){$('discordSettings').hidden=true;clearWhatsappMemberLinks();}
function accountUnavailable(){
 return state.preview?'Account linking is disabled in this preview.':'Account linking is not configured.';
}
const whatsappLinkViews={whatsapp:{},baileys:{}};
const whatsappControlNames=['Connect','Check','Confirm','Disconnect'];
function clearWhatsappLink(provider){
 const view=whatsappLinkViews[provider],el=name=>$(provider+name);
 view.link=null;el('LinkDetails').hidden=true;
 el('LinkMessage').textContent=el('Expiry').textContent='';
 el('OpenChat').removeAttribute('href');
}
function clearWhatsappMemberLinks(){
 for(const provider of Object.keys(whatsappLinkViews)){whatsappLinkViews[provider].request=null;clearWhatsappLink(provider);for(const name of whatsappControlNames)$(provider+name).disabled=false;}
}
function clearWhatsappSettings(){
 whatsappAdminRequest=null;
 for(const [provider,view] of Object.entries(whatsappLinkViews)){
  view.available=false;view.request=null;view.failed=false;
  $(provider+'Provider').hidden=true;$(provider+'Message').textContent='';
  for(const name of whatsappControlNames){const control=$(provider+name);control.hidden=true;control.disabled=false;}
  clearWhatsappLink(provider);
 }
 closeWhatsappAdmin();
}
function setWhatsappAvailability(provider,available){
 whatsappLinkViews[provider].available=available;
 if(!available){
  clearWhatsappLink(provider);
  for(const name of whatsappControlNames)$(provider+name).hidden=true;
 }
}
function renderWhatsappProviders(){
 const {whatsapp,baileys}=whatsappLinkViews;
 const both=whatsapp.available&&baileys.available;
 $('whatsappTitle').textContent=both?'WhatsApp Cloud API':'WhatsApp';
 $('baileysTitle').textContent=both?'WhatsApp linked device':'WhatsApp';
 $('whatsappProvider').hidden=!whatsapp.available&&!!baileys.available;
 $('baileysProvider').hidden=!baileys.available;
 if(!whatsapp.available&&!baileys.available){
  $('whatsappMessage').textContent=whatsapp.request||baileys.request?'Checking availability…':
   whatsapp.failed||baileys.failed?'Unable to check WhatsApp. Reopen this section to retry.':accountUnavailable();
 }
}
function whatsappStatus(provider,result){
 const view=whatsappLinkViews[provider],el=name=>$(provider+name);
 const linking=result.linking,linked=result.linked===true,paused=result.enabled===false||result.connected===false;
 const offline=result.enabled===false?'paused':'offline';
 setWhatsappAvailability(provider,result.available===true||linked);
 if(!view.available)return;
 if(paused||linked||linking!=='waiting'||view.link&&result.expiresAt&&+new Date(result.expiresAt)!==view.link.expiresAt)clearWhatsappLink(provider);
 el('Message').textContent=paused?(linked?'Linked; bot is '+offline+'.':'Bot is '+offline+'.'):linked?'Connected.':linking==='confirm'?(result.senderHint?'Message received ('+result.senderHint+'). Confirm if this is your account.':'Message received. Confirm to connect your account.'):linking==='waiting'?'Waiting for your private message.':'Use the member bot in WhatsApp.';
 el('Connect').hidden=paused||linked||linking==='confirm';
 el('Connect').textContent=linking==='waiting'?'New code':'Connect';
 el('Check').hidden=paused||linked||linking!=='waiting';
 el('Confirm').hidden=paused||linked||linking!=='confirm';
 el('Disconnect').hidden=!linked;
 el('LinkDetails').hidden=paused||linking!=='waiting'||!view.link;
}
async function whatsappSettings(action='GET',provider='whatsapp'){
 const view=whatsappLinkViews[provider],el=name=>$(provider+name);
 if(!authenticated()||view.request)return;
 const version=sessionVersion,request={};view.request=request;view.failed=false;
 renderWhatsappProviders();
 const current=()=>version===sessionVersion&&view.request===request&&authenticated();
 setControlsDisabled(whatsappControlNames.map(el),true);
 if(view.available)el('Message').textContent=action==='confirm'?'Confirming link…':action==='DELETE'?'Disconnecting…':'Checking WhatsApp…';
 try{
  const path='/api/account/'+provider;
  let result;
  if(action==='start'){
   result=await api(path+'/start',{method:'POST'});
   if(!current())return;
   if(!result.available){setWhatsappAvailability(provider,false);return;}
   const {challenge,phoneNumber,expiresAt}=result;
   const validPhone=typeof phoneNumber==='string'&&/^\+[1-9]\d{7,14}$/.test(phoneNumber);
   if(typeof challenge!=='string'||!/^[a-f0-9]{16}$/.test(challenge)||(!validPhone&&(provider!=='baileys'||phoneNumber!==null)))throw Error('Unable to open the WhatsApp link. Try again.');
   const command='!link '+challenge,expiry=new Date(expiresAt);
   if(!Number.isFinite(+expiry)||+expiry<=Date.now())throw Error('The link code expired. Try again.');
   view.link={expiresAt:+expiry};
   el('LinkMessage').textContent=command;
   el('OpenChat').hidden=!validPhone;
   if(validPhone)el('OpenChat').href='https://wa.me/'+phoneNumber.slice(1)+'?text='+encodeURIComponent(command);
   else el('OpenChat').removeAttribute('href');
   el('Expiry').textContent='Expires '+expiry.toLocaleString();
   result={available:true,linked:false,linking:'waiting'};
  }else if(action==='confirm')result=await api(path+'/confirm',{method:'POST'});
  else result=await api(path,{method:action});
  if(current())whatsappStatus(provider,result);
 }catch(error){
  if(current()){
   if(error.status===404)setWhatsappAvailability(provider,false);
   else if(view.available)el('Message').textContent=error.message;
   else view.failed=true;
  }
 }finally{
  if(current()){view.request=null;renderWhatsappProviders();setControlsDisabled(whatsappControlNames.map(el),false);}
 }
}

let baileysAdminView=null,baileysAdminPending=null,baileysPoll=null;
const baileysButtons=['baileysAdminRefresh','baileysAdminConnect','baileysAdminDisable','baileysAdminForget','baileysAdminPair','baileysAdminCopy'];
function closeBaileysAdmin(){
 clearTimeout(baileysPoll);baileysPoll=null;baileysAdminView=null;
 for(const id of ['baileysAdminStatus','baileysAdminAccount','baileysAdminError','baileysGroupsMessage'])$(id).textContent='';
 for(const id of ['baileysAdminActions','baileysAdminPairing','baileysAdminPairForm','baileysGroups'])$(id).hidden=true;
 $('baileysAdminCode').textContent='';$('baileysAdminPhone').value='';
 $('baileysGroupList').replaceChildren();
 setControlsDisabled(baileysButtons,false);
 $('baileysGroupsSave').disabled=true;
}
const baileysGroupChecks=()=>[...$('baileysGroupList').querySelectorAll('input[type=checkbox]')];
function baileysSelectedGroups(){return baileysGroupChecks().filter(input=>input.checked).map(input=>input.value);}
function baileysGroupsDirty(view){
 const approved=view?.approved||[],selected=baileysSelectedGroups();
 return approved.length!==selected.length||selected.some(id=>!approved.includes(id));
}
function syncBaileysControls(view){
 const busy=Boolean(view?.busy);
 setControlsDisabled([...baileysButtons,'baileysAdminPhone',...baileysGroupChecks()],busy);
 $('baileysGroupsSave').disabled=busy||!view?.result?.connected||!baileysGroupsDirty(view);
}
function renderBaileysStatus(view,result){
 view.result=result;
 const available=result.available===true,enabled=result.enabled===true,connected=result.connected===true,hasSession=Boolean(result.hasSession??result.paired??result.account);
 const status={disabled:'Disabled. No messages are sent.',connecting:'Connecting…',pairing:'Waiting for the pairing code to be entered in WhatsApp.',connected:'Connected.',reconnecting:'Reconnecting…',needs_pairing:'Pairing is required.',unavailable:'Linked-device integration is unavailable.'};
 $('baileysAdminStatus').textContent=!available?'Linked-device support is unavailable.':status[result.status]||'Connection status unknown.';
 const account=String(result.account||''),phone=/^([1-9]\d{7,14})@s\.whatsapp\.net$/.exec(account),label=phone?'+'+phone[1]:account.includes('@')?'':account;
 $('baileysAdminAccount').textContent=label||result.accountName?'Account: '+[result.accountName,label].filter(Boolean).join(' · '):'';
 $('baileysAdminError').textContent=result.lastError?String(result.lastError):(result.groupsTruncated?'Only the first 500 groups are shown.':'');
 $('baileysAdminActions').hidden=!available;
 const waiting=enabled&&['connecting','pairing','reconnecting'].includes(result.status);
 $('baileysAdminPairForm').hidden=!available||connected||waiting||hasSession;
 $('baileysAdminConnect').hidden=!available||!hasSession||connected||waiting||result.status==='needs_pairing';
 if(connected)$('baileysAdminPhone').value='';
 $('baileysAdminDisable').hidden=!available||!enabled;
 $('baileysAdminForget').hidden=!available||!hasSession&&!enabled&&result.status!=='needs_pairing';
 const code=available&&enabled&&result.status==='pairing'&&typeof result.pairingCode==='string'&&/^[A-Z0-9]{8}$/.test(result.pairingCode)&&Number(result.pairingExpiresAt)>Date.now()?result.pairingCode:null;
 $('baileysAdminPairing').hidden=!code;
 $('baileysAdminCode').textContent=code?code.slice(0,4)+'-'+code.slice(4):'';
 const groups=Array.isArray(result.groups)?result.groups.filter(group=>typeof group.id==='string'):[];
 const list=$('baileysGroupList');list.replaceChildren();
 view.approved=groups.filter(group=>group.approved).map(group=>group.id);
 $('baileysGroups').hidden=!available||!connected;
 if(connected){
  if(!groups.length){const p=document.createElement('p');p.className='muted';p.textContent='No groups detected. Add the dedicated number to a group, then refresh.';list.append(p);}
  for(const group of groups){
   const label=document.createElement('label'),input=document.createElement('input'),name=document.createElement('span');
   label.className='bot-command-option';input.type='checkbox';input.value=group.id;input.checked=Boolean(group.approved);
   name.textContent=group.label||group.name||group.id;label.append(input,name);list.append(label);
  }
 }
 syncBaileysControls(view);
}
function currentBaileysView(view){
 return view===baileysAdminView&&view.version===sessionVersion&&authenticated()&&state.admin&&!$('whatsappAdminPanel').hidden;
}
function openBaileysAdmin(){
 if(!authenticated()||!state.admin||$('whatsappAdminPanel').hidden)return;
 if(!baileysAdminView){baileysAdminView={version:sessionVersion,approved:[]};void requestBaileysAdmin();}
}
async function requestBaileysAdmin(action='GET',value){
 const view=baileysAdminView;
 if(!view||!currentBaileysView(view)||view.busy)return;
 clearTimeout(baileysPoll);baileysPoll=null;
 view.busy=true;syncBaileysControls(view);
 const status=$('baileysAdminStatus'),message=$('baileysGroupsMessage');
 if(action==='groups')message.textContent='Saving groups…';
 else if(action!=='poll')status.textContent=action==='GET'||action==='refresh'?'Loading…':action==='connect'?'Connecting…':action==='disable'?'Disabling…':'Revoking link…';
 try{
  if(baileysAdminPending?.version===view.version)await baileysAdminPending.promise.catch(()=>{});
  if(!currentBaileysView(view))return;
  const base='/api/admin/baileys';
  const endpoint=action==='refresh'?base+'?refresh=1':action==='connect'||action==='disable'||action==='groups'?base+'/'+action:base;
  const options=action==='connect'?{method:'POST',body:JSON.stringify(value?{phoneNumber:value}:{})}:action==='disable'?{method:'POST'}:action==='forget'?{method:'DELETE'}:action==='groups'?{method:'PATCH',body:JSON.stringify({groups:value})}:undefined;
  const request={version:view.version,promise:api(endpoint,options)};baileysAdminPending=request;
  let result;
  try{result=await request.promise;}finally{if(baileysAdminPending===request)baileysAdminPending=null;}
  if(!currentBaileysView(view))return;
  renderBaileysStatus(view,result);
  if(action==='groups')message.textContent='Groups saved.';
  else message.textContent='';
  if(action==='forget')status.textContent='Link revoked. Remove the linked device on the phone if it still appears.';
 }catch(error){
  if(currentBaileysView(view)){
   if(action==='groups')message.textContent=error.message;
   else status.textContent=error.status===404?'Linked-device support is unavailable.':error.message;
   if(action!=='groups'){$('baileysAdminPairing').hidden=true;$('baileysAdminCode').textContent='';}
  }
 }finally{
  if(currentBaileysView(view)){
   view.busy=false;syncBaileysControls(view);
   if(view.result?.enabled&&['connecting','pairing','reconnecting'].includes(view.result.status))
    baileysPoll=setTimeout(()=>void requestBaileysAdmin('poll'),2500);
  }
 }
}
$('baileysAdminRefresh').addEventListener('click',()=>{
 const view=baileysAdminView;
 if(view&&(!baileysGroupsDirty(view)||confirm('Discard unsaved group changes and refresh?')))void requestBaileysAdmin('refresh');
});
$('baileysAdminConnect').addEventListener('click',()=>void requestBaileysAdmin('connect'));
$('baileysAdminPairForm').addEventListener('submit',event=>{
 event.preventDefault();
 if($('baileysAdminPair').disabled)return;
 const phone=$('baileysAdminPhone'),digits=phone.value.trim().replace(/^\+/,'').replace(/[ ().-]/g,'');
 if(!/^[1-9]\d{7,14}$/.test(digits)){
  $('baileysAdminError').textContent='Enter a valid WhatsApp number, including its country code.';phone.focus();return;
 }
 phone.value=digits;$('baileysAdminError').textContent='';
 void requestBaileysAdmin('connect',digits);
});
$('baileysAdminCopy').addEventListener('click',async()=>{
 const view=baileysAdminView,code=$('baileysAdminCode').textContent.replace('-','');
 if(!view||!currentBaileysView(view)||!code||$('baileysAdminPairing').hidden)return;
 if(!await copyText(code)&&currentBaileysView(view))$('baileysAdminError').textContent='Copy the displayed code manually.';
});
$('baileysAdminDisable').addEventListener('click',()=>void requestBaileysAdmin('disable'));
$('baileysAdminForget').addEventListener('click',()=>{
 if(confirm('Revoke this linked device and clear approved groups and member links? You and members will need to reconnect. Remove the device on the phone if it still appears.'))void requestBaileysAdmin('forget');
});
$('baileysGroupList').addEventListener('change',()=>{
 if(!baileysAdminView)return;
 $('baileysGroupsMessage').textContent='';syncBaileysControls(baileysAdminView);
});
$('baileysGroups').addEventListener('submit',event=>{
 event.preventDefault();
 if(!$('baileysGroupsSave').disabled)void requestBaileysAdmin('groups',baileysSelectedGroups());
});
function closeWhatsappAdmin(){
 closeBotIntegration('whatsapp');
 clearBotCommandSettings('whatsapp');
 closeBaileysAdmin();
 whatsappAdminRevision++;
 $('whatsappAdminPanel').hidden=$('whatsappAdminDetails').hidden=true;
 for(const id of ['whatsappAdminStatus','whatsappAdminNumber','whatsappAdminLinked','whatsappAdminMonth','whatsappAdminUsage','whatsappAdminReceivedAt','whatsappAdminRepliedAt','whatsappAdminReceived','whatsappAdminReplies','whatsappAdminFailed','whatsappAdminRate','whatsappAdminRemaining','whatsappAdminErrors'])$(id).textContent='';
 $('whatsappAdminRefresh').disabled=false;$('whatsappAdminDetails').open=false;
}
async function openWhatsappAdmin(){
 const button=$('whatsappAdminRefresh'),status=$('whatsappAdminStatus'),details=$('whatsappAdminDetails');
 if(!authenticated()||!state.admin||button.disabled||$('whatsappAdminPanel').hidden)return;
 const version=sessionVersion,revision=++whatsappAdminRevision;
 const current=()=>version===sessionVersion&&revision===whatsappAdminRevision&&state.admin&&authenticated()&&!$('whatsappAdminPanel').hidden;
 button.disabled=true;
 status.textContent=details.hidden?'Loading…':'Refreshing…';
 const request=whatsappAdminRequest?.version===version?whatsappAdminRequest:(whatsappAdminRequest={version,promise:api('/api/admin/whatsapp')});
 try{
  const result=await request.promise;
  if(!current())return;
  if(!result.available){details.hidden=true;status.textContent='Cloud API is not configured. Set up the test number and webhook on the server.';return;}
  const connectionStatus={configured:'Configured; waiting for a message.',received:'Message received; no completed reply yet.',reply_accepted:'Last reply accepted by Meta.',reply_failed:'Last reply failed.'};
  status.textContent='Test number: '+(result.enabled===false?'Paused.':connectionStatus[result.connection]||connectionStatus.configured);
  $('whatsappAdminNumber').textContent=result.phoneNumber||'Not configured';
  $('whatsappAdminLinked').textContent=String(result.linked??0);
  $('whatsappAdminMonth').textContent=result.month||'Current month';
  $('whatsappAdminUsage').textContent=String(result.attempted??0)+' / '+String(result.limit??1000);
  $('whatsappAdminReceivedAt').textContent=result.lastReceivedAt?dateTimeString(result.lastReceivedAt):'Not recorded';
  $('whatsappAdminRepliedAt').textContent=result.lastSuccessfulReplyAt?dateTimeString(result.lastSuccessfulReplyAt):'Not recorded';
  $('whatsappAdminReceived').textContent=String(result.received??0);
  const accepted=Number(result.succeeded??0),failed=Number(result.failed??0);
  $('whatsappAdminReplies').textContent=String(accepted);
  $('whatsappAdminFailed').textContent=String(failed);
  $('whatsappAdminRate').textContent=accepted+failed?(100*accepted/(accepted+failed)).toFixed(1)+'%':'Not recorded';
  $('whatsappAdminRemaining').textContent=String(Math.max(0,Number(result.limit??1000)-Number(result.attempted??0)));
  const errors=Array.isArray(result.recentErrors)?result.recentErrors.slice(0,10):[];
  const items=errors.map(error=>{
   const details=error.kind==='http'?[Number.isInteger(error.status)?'HTTP '+error.status:'HTTP error',Number.isInteger(error.code)?'Code '+error.code:null,Number.isInteger(error.subcode)?'Subcode '+error.subcode:null].filter(Boolean).join(' · '):error.kind==='timeout'?'Request timed out':'Network error';
   return el('li',{},details+(error.at?' — '+dateTimeString(error.at):''));
  });
  if(!items.length)items.push(el('li',{},'No errors recorded.'));
  $('whatsappAdminErrors').replaceChildren(...items);
  details.hidden=false;
 }catch(error){if(current())status.textContent=(details.hidden?'':'Could not refresh. Showing last results. ')+error.message;}
 finally{
  if(whatsappAdminRequest===request)whatsappAdminRequest=null;
  if(current())button.disabled=false;
 }
}
$('whatsappAdminRefresh').addEventListener('click',()=>{void openWhatsappAdmin();void botIntegration('whatsapp',false,true);});
for(const provider of Object.keys(whatsappLinkViews)){
 $(provider+'Connect').addEventListener('click',()=>void whatsappSettings('start',provider));
 $(provider+'Check').addEventListener('click',()=>void whatsappSettings('GET',provider));
 $(provider+'Confirm').addEventListener('click',()=>void whatsappSettings('confirm',provider));
 $(provider+'CopyCode').addEventListener('click',async()=>{
  const text=$(provider+'LinkMessage').textContent;
  if(!text||$(provider+'LinkDetails').hidden)return;
  $(provider+'Message').textContent=await copyText(text)?'Message copied. Send it privately to the bot.':'Copy the displayed message manually.';
 });
 $(provider+'Disconnect').addEventListener('click',()=>{if(confirm('Disconnect this WhatsApp account?'))void whatsappSettings('DELETE',provider);});
}
$('settingsDialog').addEventListener('close',()=>{closeDiscordSettings();closeDiscordAdmin();closeWhatsappAdmin();clearAccountSessions();resetSettingsSections();});

$('changePasswordButton').addEventListener('click',()=>{
 if(!authenticated()||$('changePasswordSave').disabled)return;
 $('changePasswordForm').reset();$('changePasswordMessage').textContent='';
 $('changePasswordDialog').showModal();$('currentPassword').focus();
});
$('changePasswordCancel').addEventListener('click',()=>{if(!$('changePasswordSave').disabled)$('changePasswordDialog').close();});
$('changePasswordDialog').addEventListener('cancel',event=>{if($('changePasswordSave').disabled)event.preventDefault();});
$('changePasswordDialog').addEventListener('close',()=>{$('changePasswordForm').reset();$('changePasswordMessage').textContent='';});
$('changePasswordForm').addEventListener('submit',async event=>{
 event.preventDefault();
 const button=$('changePasswordSave'),opener=$('changePasswordButton');
 if(!authenticated()||button.disabled)return;
 const currentPassword=$('currentPassword').value,newPassword=$('newPassword').value;
 const message=$('changePasswordMessage');
 if(newPassword!==$('confirmPassword').value){message.textContent='New passwords do not match.';return;}
 if(newPassword===currentPassword||newPassword.length<8||newPassword.length>128){message.textContent='Choose a different new password of 8 to 128 characters.';return;}
 await runAction(
  busy=>{
   button.disabled=opener.disabled=busy;
   button.textContent=busy?'Changing password…':'Change password';
   setChangePasswordDisabled(busy);
   if(busy)message.textContent='';
  },
  error=>{if($('changePasswordDialog').open)message.textContent=error;},
  async version=>{
   const result=await apiJson('/api/account/password','POST',{currentPassword,newPassword});
   if(version!==sessionVersion||!result.ok)return;
   screen('locked');broadcastSession('locked');lockStatus('Password changed. Sign in with your new password.');
  }
 );
});
$('deactivateAccount').addEventListener('click',()=>{
 if(!authenticated())return;
 $('settingsDialog').close();
 $('deactivateForm').reset();$('deactivateMessage').textContent='';
 $('deactivateDialog').showModal();
 $('deactivatePassword').focus();
});
$('deactivateCancel').addEventListener('click',()=>{
 $('deactivateDialog').close();
 if(authenticated())showPortalPage($('settingsDialog'),'settings');
});
$('deactivateForm').addEventListener('submit',async event=>{
 event.preventDefault();
 if(!authenticated()||$('deactivateSubmit').disabled)return;
 const button=$('deactivateSubmit');
 await runAction(busy=>{button.disabled=busy;if(busy)$('deactivateMessage').textContent='';},error=>{$('deactivateMessage').textContent=error;},async version=>{
  const result=await apiJson('/api/account/deactivate','POST',{password:$('deactivatePassword').value,confirm:$('deactivateConfirmation').value});
  if(version!==sessionVersion||!result.ok)return;
  screen('locked');
  broadcastSession('locked');
  notice('Your account is deactivated. Ask an administrator to reactivate it.');
 });
});
function showPendingEmail(preferences){
 clearTimeout(emailResendTimer);emailResendTimer=null;
 emailPendingState=preferences?.pending?preferences:null;
 const pending=Boolean(authenticated()&&emailPendingState);
 $('emailPendingNotice').classList.toggle('hidden',!pending);
 if(!pending){$('emailPendingMessage').textContent='';return;}
 $('emailPendingAddress').textContent=emailPendingState.pending;
 const expiry=Date.parse(emailPendingState.expiresAt||'');
 $('emailPendingExpiry').textContent=Number.isFinite(expiry)?
  (expiry<=Date.now()?'The current link has expired.':'Expires '+dateTimeString(emailPendingState.expiresAt)+'.'):'';
 const deadline=Date.parse(emailPendingState.resendAfter||'');
 const delay=Number.isFinite(deadline)?Math.max(0,deadline-Date.now()):0;
 const button=$('emailPendingResend');
 button.disabled=delay>0;
 button.textContent=delay>0?'Resend in '+Math.ceil(delay/60000)+' min':'Resend verification email';
 if(delay>0)emailResendTimer=setTimeout(()=>{
  if(authenticated()&&emailPendingState)showPendingEmail(emailPendingState);
 },Math.min(delay+100,60_000));
}
function refreshEmailStatus(){
 if(!authenticated())return Promise.resolve(null);
 // Sign-in and the optional email prompt can happen together. Share their
 // read instead of sending duplicate requests, but discard stale responses.
 if(inFlight.email)return inFlight.email;
 const version=sessionVersion,revision=++emailStatusRevision;
 const pending=(async()=>{
  try{
   const preferences=await api('/api/email-preferences');
   if(version!==sessionVersion||revision!==emailStatusRevision)return null;
   showPendingEmail(preferences);
   return preferences;
  }catch{return null;}
 })();
 return trackInFlight(inFlight,'email',pending);
}
async function saveEmailPreferences(payload,version){
 const result=await apiJson('/api/email-preferences','POST',payload);
 if(version!==sessionVersion)return null;
 emailStatusRevision++;inFlight.email=null;
 showPendingEmail(result);
 return result;
}
$('emailPendingResend').addEventListener('click',async()=>{
 if(!authenticated()||!emailPendingState?.pending||$('emailPendingResend').disabled)return;
 const version=sessionVersion,address=emailPendingState.pending,button=$('emailPendingResend');
 button.disabled=true;$('emailPendingMessage').textContent='Sending a new link…';
 try{
  const result=await saveEmailPreferences({email:address,enabled:emailPendingState.pendingTasks??true,announcementsEnabled:emailPendingState.pendingAnnouncements??false,inactivityEnabled:emailPendingState.pendingInactivity??false},version);
  if(!result)return;
  $('emailPendingMessage').textContent=result.pending?(result.simulated?'Preview mode: email confirmation simulated (no email sent).':'A new verification email was sent. Your old link is no longer valid.'):'Email alerts are enabled.';
 }catch(error){
  if(version!==sessionVersion)return;
  $('emailPendingMessage').textContent=error.message;
  await refreshEmailStatus();
  if(version===sessionVersion)$('emailPendingMessage').textContent=error.message;
 }finally{if(version===sessionVersion){if(emailPendingState)showPendingEmail(emailPendingState);else button.disabled=false;}}
});
async function openEmailPreferences(){
 toggleAccountMenu(false);
 if(!authenticated())return;
 const version=sessionVersion;
 $('emailDialog').showModal();$('emailSave').disabled=true;$('emailEnabled').checked=true;$('emailAnnouncementsEnabled').checked=false;$('emailInactivityEnabled').checked=false;$('emailMessage').textContent='Loading preferences…';
 const prefs=await refreshEmailStatus();
 if(version!==sessionVersion||!$('emailDialog').open)return;
 if(!prefs){$('emailMessage').textContent='Couldn’t load email preferences. Close this window and try again.';return;}
 $('emailAddress').value=prefs.pending||prefs.email||'';
 $('emailEnabled').checked=prefs.pending?prefs.pendingTasks!==false:Boolean(prefs.enabled||(!prefs.email&&!prefs.pending));
 $('emailAnnouncementsEnabled').checked=prefs.pending?Boolean(prefs.pendingAnnouncements):Boolean(prefs.announcementsEnabled);
 $('emailInactivityEnabled').checked=prefs.pending?Boolean(prefs.pendingInactivity):Boolean(prefs.inactivityEnabled);
 $('emailMessage').textContent=prefs.pending?'Check '+prefs.pending+' for your verification link. It expires 24 hours after sending. Close this window to use the resend button on your dashboard.':!prefs.configured?(state.admin?'Email delivery is not configured. Check the integration in Diagnostics.':'Email delivery is currently unavailable. Please try again later.'):prefs.enabled||prefs.announcementsEnabled||prefs.inactivityEnabled?'Alerts are enabled for your email.':prefs.email?'Choose which alerts to receive. Changing your email requires confirmation.':'Enter your email to receive a confirmation link, or change your alert preferences.';
 $('emailSave').disabled=false;
}
$('emailSettingsButton').addEventListener('click',()=>{void openEmailPreferences();});
let pushPublicKey=null,setupPushPublicKey=null,setupEmailOptions=null;
let setupLoading=false,setupWriting=false;
let deferredInstallPrompt=null,installHandled=false,installPromptPending=false;
const homeDisplayMode=window.matchMedia?.('(display-mode: standalone)');
const installPreference='tmc-hide-install-suggestion';
const installReminderDelay=7*24*60*60*1000;
const installConfirmedPreference='tmc-install-confirmed';
function isAppleMobile(){
 return /iPad|iPhone|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
}
function isMacSafari(){
 return /Macintosh/.test(navigator.userAgent)&&/Version\/.*Safari/.test(navigator.userAgent)&&!isAppleMobile();
}
function isInstalledHome(){
 return navigator.standalone===true||Boolean(homeDisplayMode?.matches)||installHandled;
}
function hideInstallRecommendation(){
 installReminderUntil=Date.now()+installReminderDelay;
 try{localStorage.setItem(installPreference,String(installReminderUntil));}catch{}
 updateStartActions();
}
let installReminderUntil=0,installConfirmed=false;
try{
 installReminderUntil=Number(localStorage.getItem(installPreference))||0;
 installConfirmed=localStorage.getItem(installConfirmedPreference)==='1';
}catch{}
function rememberInstallConfirmation(confirmed){
 installConfirmed=confirmed;
 try{
  if(confirmed)localStorage.setItem(installConfirmedPreference,'1');
  else localStorage.removeItem(installConfirmedPreference);
 }catch{}
}
function updateStartActions(root=document){
 const installed=isInstalledHome();
 const suggest=Boolean(authenticated()&&!installed&&Date.now()>=installReminderUntil&&!installConfirmed&&(
  deferredInstallPrompt||isAppleMobile()||isMacSafari()||/Android|(?:Chrome|Chromium|Edg)\//i.test(navigator.userAgent)));
 for(const promo of root.querySelectorAll('[data-install-recommendation]'))promo.hidden=!suggest;
 for(const button of root.querySelectorAll('[data-portal-install],#installHomeButton,#setupInstallHome,#profileInstall')){
  button.disabled=installPromptPending||(button.id==='setupInstallHome'&&setupWriting);
 }
 if(tourDialog.open&&activeTourSteps[tourIndex]?.id==='install'){
  $('tourInstall').hidden=installed;
  if(installed)$('tourDescription').textContent='TMC Portal is ready in your Home Screen or app launcher. Open it there for quick access.';
 }
 const label=portalTourStep==='complete'?'Replay tour':portalTourStep?'Resume tour':'Start tour';
 for(const button of root.querySelectorAll('[data-portal-tour]')){
  const text=button.id==='settingsTourButton'?(portalTourStep&&portalTourStep!=='welcome'?'Restart tour':'Start tour'):label;
  if(button.textContent!==text)button.textContent=text;
 }
}
window.addEventListener('beforeinstallprompt',event=>{
 event.preventDefault();
 if(!isInstalledHome()){
  deferredInstallPrompt=event;
  if(installConfirmed)rememberInstallConfirmation(false);
 }
 updateStartActions();
});
window.addEventListener('appinstalled',()=>{
 deferredInstallPrompt=null;installHandled=true;rememberInstallConfirmation(true);updateStartActions();
});
homeDisplayMode?.addEventListener?.('change',()=>updateStartActions());
window.addEventListener('focus',()=>updateStartActions());
window.addEventListener('storage',event=>{
 if(event.key===installPreference||event.key===null)installReminderUntil=Number(event.newValue)||0;
 if(event.key===installConfirmedPreference||event.key===null)installConfirmed=event.newValue==='1';
 if(event.key===installPreference||event.key===installConfirmedPreference||event.key===null)updateStartActions();
});
function canOpenInstallHome(){
 return authenticated()&&!document.querySelector(portalModalSelector+':not(#notificationSetupDialog):not(#portalTourDialog):not(#settingsDialog)');
}
function openInstallHome(source){
 if(!canOpenInstallHome()||installPromptPending)return;
 if(deferredInstallPrompt&&!isInstalledHome()){
  const prompt=deferredInstallPrompt,version=sessionVersion,navigation=portalNavigationRevision;
  const trigger=document.activeElement,originDialog=source?.closest('dialog');
  deferredInstallPrompt=null;
  installPromptPending=true;
  try{
   const result=prompt.prompt();
   updateStartActions();
   void Promise.resolve(result).then(choice=>prompt.userChoice??choice).then(choice=>{
    if(choice?.outcome==='accepted'&&version===sessionVersion){
     if(source===$('tourInstall')&&originDialog.open)$('tourNext').focus();
     notice(isInstalledHome()?'TMC Portal was added to your device.':'Installation requested. Follow any remaining browser instructions.');
    }
   }).catch(()=>{
    if(version===sessionVersion&&navigation===portalNavigationRevision&&(!originDialog||originDialog.open))
     showInstallInstructions();
   }).finally(()=>{
    installPromptPending=false;updateStartActions();
    if(version===sessionVersion&&document.activeElement===document.body&&trigger?.getClientRects().length)
     trigger.focus({preventScroll:true});
   });
   return;
  }catch{installPromptPending=false;updateStartActions();}
 }
 showInstallInstructions();
}
function showInstallInstructions(){
 if(!canOpenInstallHome())return;
 const installed=isInstalledHome(),apple=!installed&&isAppleMobile();
 $('installHomeHeading').textContent=installed?'TMC Portal is installed':apple?'Add TMC Portal to Home Screen':'Install TMC Portal';
 $('iosInstallGuide').classList.toggle('hidden',!apple);
 $('iosInstallHelp').classList.toggle('hidden',!apple);
 $('installHomeInstructions').textContent=installed?'Open TMC Portal from your Home Screen or app launcher.':
  apple?'Add the portal in Safari for quick access and push alerts on supported iPhone and iPad versions.':
  isMacSafari()?'In Safari, choose File → Add to Dock, then click Add. If the option is unavailable, bookmark the portal.':
  /Android/i.test(navigator.userAgent)?'In your browser menu, look for Install app or Add to Home screen. If available, confirm and open TMC Portal from your Home Screen.':
  'Look for an install icon in the address bar or an Install option in your browser menu. If neither is available, bookmark the portal for quick access.';
 $('installHomeDialog').showModal();
}
for(const id of ['installHomeButton','setupInstallHome','profileInstall'])
 $(id).addEventListener('click',event=>openInstallHome(event.currentTarget));
function pushSupported(){
 return 'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window&&
  window.location.protocol==='https:';
}
const PREVIEW_PUSH_SAVED='Preview only: push settings saved, but no real alerts will be sent.';
const NO_PUSH_CATEGORIES='No push notification categories are enabled on this device.';
function pushStatus(text){$('pushMessage').textContent=text;}
function pushSubscriptionKey(value){
 const padded=value.replace(/-/g,'+').replace(/_/g,'/');
 const binary=atob(padded.padEnd(Math.ceil(padded.length/4)*4,'='));
 return Uint8Array.from(binary,ch=>ch.charCodeAt(0));
}
async function currentPushSubscription(){
 let timer;
 try{
  return await Promise.race([
   navigator.serviceWorker.ready.then(async registration=>({registration,subscription:await registration.pushManager.getSubscription()})),
   new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('This browser hasn’t finished preparing push alerts. Try again in Settings.')),8000);
   })
  ]);
 }finally{clearTimeout(timer);}
}
function pushKeyMatches(subscription,publicKey){
 const bound=subscription.options?.applicationServerKey;
 if(!bound)return true;
 const current=new Uint8Array(bound),expected=pushSubscriptionKey(publicKey);
 return current.length===expected.length&&current.every((byte,index)=>byte===expected[index]);
}
async function preparePushSubscription(registration,existing,publicKey,version){
 if(existing){
  const status=await apiJson('/api/push/status','POST',{endpoint:existing.endpoint});
  if(version!==sessionVersion)return null;
  if(!status.configured)throw Error('Push notifications are not configured on the server yet.');
  if(status.subscribed&&pushKeyMatches(existing,publicKey))return existing;
  // An expired provider endpoint or changed VAPID key needs a fresh subscription.
  await existing.unsubscribe();
  if(version!==sessionVersion)return null;
  if(status.subscribed)await apiJson('/api/push/subscription','DELETE',{endpoint:existing.endpoint});
  if(version!==sessionVersion)return null;
 }
 return registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:pushSubscriptionKey(publicKey)});
}
let pushLoadRevision=0;
async function loadPhoneNotifications(){
 if(!authenticated())return;
 const version=sessionVersion,revision=++pushLoadRevision;
 const current=()=>version===sessionVersion&&revision===pushLoadRevision&&$('pushDialog').open;
 $('pushEnable').disabled=true;$('pushDisable').classList.add('hidden');
 pushStatus('Checking this device…');
 try{
  const config=await api('/api/push');
  if(!current())return;
  if(!config.configured){pushStatus('Push notifications are not configured on the server yet.');return;}
  pushPublicKey=config.publicKey;
  if(!pushSupported()){pushStatus('This browser does not support push notifications. On iPhone, open the portal from its Home Screen icon.');return;}
  const {subscription}=await currentPushSubscription();
  if(!current())return;
  if(Notification.permission==='denied'){pushStatus('Notifications are blocked. Allow them in your phone or browser settings.');return;}
  if(!subscription){pushStatus(config.simulated?'Preview only: notification setup can be tested, but real push alerts are not sent.':'Notifications are off on this device.');$('pushEnable').disabled=false;return;}
  const status=await apiJson('/api/push/status','POST',{endpoint:subscription.endpoint});
  if(!current())return;
  $('pushTasks').checked=status.tasksEnabled??true;
  $('pushAnnouncements').checked=status.announcementsEnabled??false;
  $('pushHub').checked=status.hubEnabled??false;
  const needsRepair=status.subscribed&&(status.needsRepair||!pushKeyMatches(subscription,config.publicKey));
  $('pushEnable').textContent=needsRepair?'Repair notifications':status.subscribed?'Save preferences':'Enable notifications';
  $('pushDisable').classList.toggle('hidden',!status.subscribed);
  $('pushEnable').disabled=false;
  const enabled=$('pushTasks').checked||$('pushAnnouncements').checked||$('pushHub').checked;
  if(config.simulated)pushStatus('Preview only: push alerts are not delivered.');
  else if(needsRepair)pushStatus('Notifications need to be repaired on this device.');
  else if(!status.subscribed)pushStatus('Notifications are off on this device.');
  else if(!enabled)pushStatus(NO_PUSH_CATEGORIES);
  else if(status.deliveryFailed)pushStatus('A recent push delivery failed. Pending alerts are retried automatically.');
  else pushStatus('Notifications are enabled on this device.');
 }catch(error){if(current())pushStatus(error.message);}
}
let pushWriting=false;
function setPushWriting(writing){
 pushWriting=writing;
 $('pushEnable').disabled=$('pushDisable').disabled=writing;
}
$('pushSettingsButton').addEventListener('click',()=>{
 if(!authenticated()||$('pushDialog').open)return;
 if(pushWriting){$('pushDialog').showModal();return;}
 pushPublicKey=null;
 $('pushEnable').textContent='Enable notifications';
 $('pushTasks').checked=true;$('pushAnnouncements').checked=false;$('pushHub').checked=false;
 $('pushDialog').showModal();void loadPhoneNotifications();
});
function pushAction(id,work){
 $(id).addEventListener('click',()=>{
  if(!authenticated()||!pushSupported()||pushWriting||$(id).disabled)return;
  if(id==='pushEnable'&&!pushPublicKey)return;
  return runAction(setPushWriting,pushStatus,work);
 });
}
pushAction('pushEnable',async version=>{
 const publicKey=pushPublicKey;
 const choices={tasksEnabled:$('pushTasks').checked,announcementsEnabled:$('pushAnnouncements').checked,hubEnabled:$('pushHub').checked};
 // Invoke permission directly from the user's click (required on iOS).
 const permission=Notification.permission==='granted'?'granted':await Notification.requestPermission();
 if(version!==sessionVersion)return;
 if(permission!=='granted')throw Error('Allow notifications in your browser settings to enable alerts.');
 pushStatus('Saving notification choices…');
 const result=await savePushSubscription(publicKey,choices,version);
 if(!result)return;
 $('pushEnable').textContent='Save preferences';
 $('pushDisable').classList.remove('hidden');
 const enabled=choices.tasksEnabled||choices.announcementsEnabled||choices.hubEnabled;
 pushStatus(result.simulated?PREVIEW_PUSH_SAVED:enabled?'Push notifications are enabled.':NO_PUSH_CATEGORIES);
 $('pushDialog').close();
 if(result.simulated||!enabled)notice(result.simulated?PREVIEW_PUSH_SAVED:NO_PUSH_CATEGORIES);
 void recordNotificationsSetup();
});
pushAction('pushDisable',async version=>{
 const {subscription}=await currentPushSubscription();
 if(version!==sessionVersion)return;
 if(subscription){
  await apiJson('/api/push/subscription','DELETE',{endpoint:subscription.endpoint});
  if(version!==sessionVersion)return;
  await subscription.unsubscribe();
 }
 if(version!==sessionVersion)return;
 $('pushDisable').classList.add('hidden');$('pushEnable').textContent='Enable notifications';
 pushStatus('Notifications are off on this device.');
 void recordNotificationsSetup();
});
async function savePushSubscription(publicKey,choices,version){
 const {registration,subscription:existing}=await currentPushSubscription();
 if(version!==sessionVersion)return false;
 const subscription=await preparePushSubscription(registration,existing,publicKey,version);
 if(version!==sessionVersion)return false;
 const result=await apiJson('/api/push/subscription','POST',{
  endpoint:subscription.endpoint,...choices,
  keys:subscription.toJSON?.().keys
 });
 return version===sessionVersion?result:false;
}
function resetSetupEmail(email=''){
 const existing=Boolean(email);
 $('setupEmailLabel').classList.toggle('hidden',existing);
 const address=$('setupEmailAddress');
 address.classList.toggle('hidden',existing);
 address.readOnly=existing;
 address.value=email;
 const summary=$('setupExistingEmail');
 summary.classList.toggle('hidden',!existing);
 summary.textContent=existing?'Email alerts will use '+email+'.':'';
 $('setupEmailConfirmation').classList.toggle('hidden',existing);
}
function resetNotificationSetup(){
 setupPushPublicKey=setupEmailOptions=null;
 setupLoading=setupWriting=false;
 $('notificationSetupForm').reset();resetSetupEmail();
 $('notificationSetupMessage').textContent='';
}
function syncSetupControls(){
 $('notificationSetupSave').disabled=setupLoading||setupWriting;
 $('notificationSetupSkip').disabled=setupWriting;
 $('notificationSetupDialog').querySelector('[data-close]').disabled=setupWriting;
 $('setupInstallHome').disabled=setupWriting||installPromptPending;
 setFormBusy('notificationSetupForm',!setupEmailOptions||setupWriting,'input');
}
$('notificationSetupDialog').addEventListener('cancel',event=>{
 if(setupWriting)event.preventDefault();
});
async function openNotificationSetup(){
 if(!authenticated()||document.querySelector(portalModalSelector))return;
 emailPromptShownFor=state.personId;
 resetNotificationSetup();
 updateStartActions($('notificationSetupDialog'));
 $('notificationSetupDialog').showModal();
 $('notificationSetupHeading').focus({preventScroll:true});
 await loadNotificationSetupOptions();
}
async function loadNotificationSetupOptions(){
 const version=sessionVersion,button=$('notificationSetupSave');
 setupLoading=true;syncSetupControls();button.textContent='Save preferences';
 $('notificationSetupMessage').textContent='Checking notification options…';
 const [email,push]=await Promise.all([
  refreshEmailStatus(),
  api('/api/push').catch(()=>null)
 ]);
 if(version!==sessionVersion||!$('notificationSetupDialog').open)return;
 setupLoading=false;
 setupEmailOptions=email?{available:Boolean(email.configured),hasAddress:Boolean(email.email||email.pending)}:null;
 syncSetupControls();
 if(!email){
  $('notificationSetupMessage').textContent='Could not load email preferences. Retry, or skip setup for now.';
  button.textContent='Retry';return;
 }
 setupPushPublicKey=push?.configured?push.publicKey:null;
 resetSetupEmail(email.email&&!email.pending?email.email:'');
 if(email.pending)$('setupEmailAddress').value=email.pending;
 if(email.prompt===false||email.pending||email.enabled||email.announcementsEnabled||email.inactivityEnabled){
  $('setupTasksEmail').checked=Boolean(email.pending?email.pendingTasks:email.enabled);
  $('setupAnnouncementsEmail').checked=Boolean(email.pending?email.pendingAnnouncements:email.announcementsEnabled);
  $('setupInactivityEmail').checked=Boolean(email.pending?email.pendingInactivity:email.inactivityEnabled);
 }
 const warnings=[];
 if(!setupEmailOptions.available)warnings.push('Email delivery is unavailable. You can enable email alerts later in Settings.');
 if(push?.simulated)warnings.push('Push delivery is simulated in preview. Enable real push alerts on the live portal.');
 else if(!setupPushPublicKey)warnings.push('Push alerts have not been configured yet.');
 else if(!pushSupported())warnings.push('To enable push alerts on an iPhone, first install the Home Screen app. Other unsupported browsers can use email.');
 $('notificationSetupMessage').textContent=warnings.join(' ');
}
function maybePromptEmail(){
 if(!authenticated()||!state.needsEmailPrompt||emailPromptShownFor===state.personId)return;
 if(activeTourSteps.length||!activationLanding()||$('app').dataset.page!=='home')return;
 void openNotificationSetup();
}
function setSetupWriting(busy){
 setupWriting=busy;
 syncSetupControls();
}
function setupError(message){
 $('notificationSetupMessage').textContent=message;
}
$('notificationSetupSkip').addEventListener('click',async()=>{
 if(!authenticated()||!$('notificationSetupDialog').open||setupWriting)return;
 await runAction(setSetupWriting,setupError,async version=>{
  await api('/api/email-preferences/skip',{method:'POST'});
  if(version!==sessionVersion)return;
  state.needsEmailPrompt=false;
  $('notificationSetupDialog').close();
 });
});
$('notificationSetupForm').addEventListener('submit',async event=>{
 event.preventDefault();
 if(!authenticated()||!$('notificationSetupDialog').open||$('notificationSetupSave').disabled)return;
 if(!setupEmailOptions){void loadNotificationSetupOptions();return;}
 const {available:emailAvailable,hasAddress:hasEmail}=setupEmailOptions;
 const emailTasks=$('setupTasksEmail').checked,emailAnnouncements=$('setupAnnouncementsEmail').checked,emailInactivity=$('setupInactivityEmail').checked;
 const pushTasks=$('setupTasksPush').checked,pushAnnouncements=$('setupAnnouncementsPush').checked;
 const emailRequested=emailTasks||emailAnnouncements||emailInactivity,pushRequested=pushTasks||pushAnnouncements;
 const address=$('setupEmailAddress').value.trim();
 if(emailRequested&&emailAvailable&&(!address||!$('setupEmailAddress').checkValidity())){
  $('notificationSetupMessage').textContent='Enter a valid email address, or uncheck the Email options.';
  return;
 }
 const version=sessionVersion;
 setSetupWriting(true);
 // Browser permission must be requested directly from this submit gesture.
 let permissionPromise=Promise.resolve(null);
 if(pushRequested&&setupPushPublicKey&&pushSupported()){
  try{
   permissionPromise=Notification.permission==='granted'?Promise.resolve('granted'):Promise.resolve(Notification.requestPermission()).catch(()=>'denied');
  }catch{permissionPromise=Promise.resolve('denied');}
 }
 $('notificationSetupMessage').textContent='Saving your notification preferences…';
 const warnings=[];
 let emailResult=null,emailFailed=false,pushSaved=false;
 try{
  if(emailRequested?emailAvailable:hasEmail){
   emailResult=await saveEmailPreferences({
    email:address,enabled:emailTasks,announcementsEnabled:emailAnnouncements,inactivityEnabled:emailInactivity
   },version);
   if(!emailResult)return;
  }else{
   await api('/api/email-preferences/skip',{method:'POST'});
   if(emailRequested)warnings.push('Email alerts are not configured. Enable them later in Settings.');
  }
 }catch(error){emailFailed=true;warnings.push('Email settings: '+error.message);}
 if(version!==sessionVersion)return;
 if(pushRequested){
  if(!setupPushPublicKey)warnings.push('Push alerts are not configured on the server.');
  else if(!pushSupported())warnings.push('Push not enabled on this device. Add the portal to your Home Screen and enable it in Settings.');
  else{
   try{
    const permission=await permissionPromise;
    if(version!==sessionVersion)return;
    if(permission!=='granted')warnings.push('Push permission was not granted. Enable it in your browser settings.');
    else{
     const result=await savePushSubscription(setupPushPublicKey,{tasksEnabled:pushTasks,announcementsEnabled:pushAnnouncements},version);
     pushSaved=Boolean(result);
     if(result?.simulated)warnings.push(PREVIEW_PUSH_SAVED);
    }
   }catch(error){warnings.push('Push settings: '+error.message);}
  }
 }
 if(version===sessionVersion){
  if(emailFailed){
   $('notificationSetupMessage').textContent=warnings.join(' ');
  }else{
   state.needsEmailPrompt=false;
   if(emailResult||pushSaved||(!emailRequested&&!pushRequested))void recordNotificationsSetup();
   $('notificationSetupDialog').close();
   notice(warnings.join(' ')||(emailResult?.pending?
    'Notification choices saved. Check your email to verify alerts.':'Notification choices saved.'));
  }
  setSetupWriting(false);
 }
});
$('emailForm').addEventListener('submit',async event=>{
 event.preventDefault();
 if(!authenticated()||$('emailSave').disabled)return;
 $('emailMessage').textContent='Saving…';
 await runAction(busy=>{$('emailSave').disabled=busy;},text=>{$('emailMessage').textContent=text;},async version=>{
  const result=await saveEmailPreferences({email:$('emailAddress').value,enabled:$('emailEnabled').checked,announcementsEnabled:$('emailAnnouncementsEnabled').checked,inactivityEnabled:$('emailInactivityEnabled').checked},version);
  if(!result)return;
  state.needsEmailPrompt=false;
  void recordNotificationsSetup();
  $('emailDialog').close();
  notice(result.pending?(result.simulated?'Preview mode: email confirmation simulated (no email sent).':'Check your email for the verification link. It expires in 24 hours.'):result.enabled||result.announcementsEnabled||result.inactivityEnabled?'Email alerts enabled.':'Email alerts disabled.');
 });
});
$('accountMenuButton').addEventListener('click',()=>{
 const open=$('accountMenu').classList.contains('hidden');
 toggleNotifications(false);
 toggleAccountMenu(open);
});
$('exitButton').addEventListener('click',lockPortal);
$('retryLock').addEventListener('click',lockPortal);
$('addTask').addEventListener('click',()=>openTask());
$('personForm').addEventListener('submit',async e=>{
 e.preventDefault();
 const b=e.submitter||e.currentTarget.querySelector('button[type="submit"]'),id=$('personId').value;
 if(b.disabled||!authenticated()||(!canDo('members')&&(!personMembershipOriginal||!canAccessRoster())))return;
 const version=sessionVersion,revision=personEditorRevision,admin=canDo('members')&&!$('personAccountFields').disabled;
 const current=()=>version===sessionVersion&&revision===personEditorRevision&&$('personDialog').open&&$('personId').value===id;
 const changesOwnPassword=admin&&!!id&&same(id,state.personId)&&!!$('personPassword').value;
 b.disabled=true;$('personError').textContent='';
 try{
  const membership={};
  if(personMembershipOriginal){
   const date=$('personMemberSince').value,recognition=$('personRecognition').value.trim();
   if(!date&&personMembershipOriginal.member_since)throw Error('Enter a membership start date.');
   if(date&&date!==(personMembershipOriginal.member_since||''))membership.member_since=date;
   if(recognition!==(personMembershipOriginal.recognition_note||''))membership.recognition_note=recognition;
  }
  if(admin){
   const first=$('personFirstName').value.trim(),last=$('personLastName').value.trim(),name=last?first+' '+last:first;
   if(name.length>100||!first||(!last&&$('personLastName').required))throw Error('Enter a first and last name (100 characters total maximum).');
   const roles=[...$('personRoles').querySelectorAll('input:checked')].map(x=>x.value);
   const body={name,roles:$('personPortalType').value==='other'?[]:roles,is_admin:Boolean(state.people.find(p=>same(p.id,id))?.is_admin),portal_type:$('personPortalType').value,other_label:$('personPortalType').value==='other'?$('personOtherLabel').value:null,participation_mode:$('personParticipationMode').value||null};
   if(personPermissionsEditable){
    const adminBox=$('personAdmin'),boxes=[...$('permissionChoices').querySelectorAll('input')];
    if(adminBox.checked!==adminBox.defaultChecked||boxes.some(box=>box.checked!==box.defaultChecked)){
     body.is_admin=adminBox.checked;
     if(body.is_admin&&!adminBox.defaultChecked&&!window.confirm('Grant administrator access to '+name+'? This grants elevated account permissions.'))return;
     const checked=boxes.filter(box=>box.checked).map(box=>box.value);
     body.extra_permissions=body.is_admin&&checked.length===boxes.length?null:checked;
    }
   }
   if($('personPassword').value)body.password=$('personPassword').value;
   if(Object.keys(membership).length)body.membership=membership;
   await apiJson(id?'/api/people/'+id:'/api/people',id?'PATCH':'POST',body);
  }else if(Object.keys(membership).length)await apiJson('/api/hub/members/'+id,'PATCH',membership);
  if(!current())return;
  $('personPassword').value='';$('personDialog').close();
  if(changesOwnPassword){await refreshSession();notice('Password updated. Please sign in again.');}
  else if(admin){await refreshSession();if(authenticated()){await reload();window.TMCHub?.refreshRoster();}notice(id?'Person updated.':'Person added.');}
  else {await window.TMCHub?.refreshRoster();if(version===sessionVersion)notice('Membership details saved.');}
 }catch(err){
  if(current())showError('personError',err);
  else if(version===sessionVersion&&!$('personDialog').open)notice(err.message||'Could not refresh portal data.');
 }finally{if(current()||!$('personDialog').open)b.disabled=false;}
});
$('deletePerson').addEventListener('click',async()=>{
 const id=$('personId').value,button=$('deletePerson');
 if(!canDo('members')||!authenticated()||!$('personDialog').open||!id||same(id,state.personId)||button.disabled||$('personAccessFields').disabled||$('personDeleteControls').classList.contains('hidden'))return;
 const name=button.dataset.personName;
 if(!name)return;
 const confirmation=window.prompt('Permanently remove this person and ALL of their tasks?\nThese tasks cannot be recovered from the 30-day trash.\n\nType the full name exactly as shown to confirm: '+name);
 if(confirmation===null)return;
 if(confirmation.trim()!==name){showError('personError','Name does not match. No person was deleted.');return;}
 await mutatePerson(id,button,()=>api('/api/people/'+encodeURIComponent(id),{method:'DELETE'}),'Person removed.');
});
$('taskMonths').addEventListener('change',repeatOptions);
$('taskRepeat').addEventListener('input',repeatOptions);
$('taskExtras').addEventListener('invalid',()=>$('taskExtras').open=true,true);
async function mutateTaskEditor(work,deleted=false){
 const version=sessionVersion,revision=taskEditorRevision;
 const current=()=>version===sessionVersion&&revision===taskEditorRevision&&$('taskDialog').open;
 setTaskEditorBusy(true);$('taskError').textContent='';
 try{
  await work();
  if(version!==sessionVersion)return;
  if(current())$('taskDialog').close();
  await reload();
  if(deleted&&version===sessionVersion)notice('Task moved to trash.');
 }catch(error){if(current())showError('taskError',error);}
 finally{if(version===sessionVersion&&revision===taskEditorRevision)setTaskEditorBusy(false);}
}
$('taskForm').addEventListener('submit',async e=>{
 e.preventDefault();
 const b=e.submitter||e.currentTarget.querySelector('button[type="submit"]'),id=$('taskId').value;
 if(b.disabled||!authenticated()||!canDo('assignments')||!$('taskDialog').open||!$('taskPerson').reportValidity())return;
 await mutateTaskEditor(async()=>{
  let dueAt=null;const date=$('taskDate').value,time=$('taskTime').value;
  if(!$('taskRepeat').value&&!$('taskMonths').value&&time){if(!date){$('taskExtras').open=true;$('taskDate').focus();throw Error('Choose a date for the deadline.');}const local=new Date(date+'T'+time);const parts=localDateParts(local);if(!Number.isFinite(local.getTime())||parts.date!==date||parts.time!==time){$('taskExtras').open=true;$('taskTime').focus();throw Error('Choose a valid local date and time.');}dueAt=local.toISOString();}
  await apiJson(id?`/api/tasks/${id}`:'/api/tasks',id?'PATCH':'POST',{person_id:$('taskPerson').value,title:$('taskTitle').value,status:$('taskStatus').value,due_date:$('taskRepeat').value||dueAt?null:date||null,due_at:dueAt,notes:$('taskNotes').value,document_url:$('taskDocument').value.trim()||null,repeat_months:Number($('taskMonths').value)||null,goal_count:$('taskMonths').value||$('taskGoal').value===''?null:$('taskGoal').valueAsNumber,repeat_days:$('taskRepeat').value===''?null:$('taskRepeat').valueAsNumber});
 });
});
$('progressForm').addEventListener('submit',async e=>{
 e.preventDefault();
 const button=e.submitter||e.currentTarget.querySelector('button[type="submit"]'),id=$('progressTaskId').value;
 if(button.disabled||!authenticated()||!$('progressDialog').open||!id)return;
 const version=sessionVersion,revision=progressEditorRevision;
 const current=()=>version===sessionVersion&&revision===progressEditorRevision&&$('progressDialog').open;
 button.disabled=true;$('progressError').textContent='';
 try{
  const result=await apiJson(`/api/tasks/${id}/progress`,'PATCH',{progress_count:$('progressCount').valueAsNumber,progress_version:Number($('progressVersion').value)});
  if(version!==sessionVersion)return;
  if(current())$('progressDialog').close();
  await reload();
  if(version===sessionVersion)notice(result.status==='completed'?'Task completed.':'Progress saved.',result.status==='completed'?id:null);
 }catch(error){
  if(!current())return;
  if(error.status===409){
   try{
    await reload();
    if(!current())return;
    const task=state.tasks.find(t=>same(t.id,id)&&same(t.person_id,state.personId)&&t.goal_count);
    if(task){openProgress(task);showError('progressError',error);}else $('progressDialog').close();
    return;
   }catch{}
  }
  if(current())showError('progressError',error);
 }finally{if(version===sessionVersion&&revision===progressEditorRevision)button.disabled=false;}
});
$('deleteTask').addEventListener('click',async()=>{
 const id=$('taskId').value;
 if($('deleteTask').disabled||!id||!authenticated()||!canDo('assignments')||!$('taskDialog').open||!confirm('Move this task to the 30-day trash?'))return;
 await mutateTaskEditor(()=>api(`/api/tasks/${id}`,{method:'DELETE'}),true);
});
async function runTaskAction(id,work,onSuccess,onError){
 if(taskActions.has(String(id)))return;
 const version=sessionVersion;
 setTaskActionPending(id,true);
 try{
  await work();
  await reload();
  if(version===sessionVersion)onSuccess?.();
 }catch(error){
  if(version===sessionVersion){
   onError?.(error);
   notice(error.message);
  }
 }finally{finishTaskAction(id,version);}
}
$('leaders').addEventListener('change',async event=>{
 const select=event.target.closest('select[data-response-for]');if(!select||!authenticated())return;
 const id=select.dataset.responseFor,t=state.tasks.find(item=>same(item.id,id));
 if(!t||!same(t.person_id,state.personId))return;
 const status=select.value;
 await runTaskAction(id,
  ()=>apiJson(`/api/tasks/${id}/response`,'POST',{status,note:''}),
  ()=>notice(status==='accepted'?'Task accepted.':'Task response updated. You can add an explanation if needed.'),
  ()=>{select.value=t.response_status||'accepted';}
 );
});
$('leaders').addEventListener('click',async e=>{const b=e.target.closest('button[data-action]');if(!b)return;const {id,action}=b.dataset;if(action==='toggleassignments'&&authenticated())return setPersonAssignmentsCollapsed(id,b.getAttribute('aria-expanded')==='true');if(action==='newtask'&&canDo('assignments'))return openTask(null,id);const t=state.tasks.find(t=>same(t.id,id));if(!t)return;if(action==='edit'&&canDo('assignments'))return openTask(t);
 if(action==='progress')return openProgress(t);
 if(action==='response-note'){
  if(!same(t.person_id,state.personId)||taskActions.has(String(t.id)))return;
  const note=window.prompt('Explanation (up to 500 characters)',t.response_note||'');
  if(note===null)return;
  if(note.length>500){notice('Use an explanation under 500 characters.');return;}
  await runTaskAction(t.id,
   ()=>apiJson(`/api/tasks/${t.id}/response`,'POST',{status:t.response_status||'accepted',note}),
   ()=>notice('Response explanation saved.')
  );
  return;
 }
 if(action==='block'||action==='unblock'){
  if(!same(t.person_id,state.personId)||taskActions.has(String(t.id)))return;
  const blocked=action==='block';
  const reason=blocked?window.prompt('Describe the issue blocking this assignment (optional).',''):'';
  if(blocked&&reason===null)return;
  if(blocked&&reason.length>500){notice('Use a reason under 500 characters.');return;}
  await runTaskAction(t.id,
   ()=>apiJson(`/api/tasks/${t.id}/blocked`,'POST',{blocked,reason}),
   ()=>notice(blocked?'Task marked blocked.':'Task unblocked.')
  );
  return;
 }
 if(action==='complete'){
  if(!same(t.person_id,state.personId))return;
  if(t.obligation&&!window.confirm('Confirm that “'+t.title+'” is complete and any required filing or approval has occurred outside the portal.'))return;
  await runTaskAction(t.id,
   ()=>api(`/api/tasks/${t.id}/complete`,{method:'POST'}),
   ()=>notice('Task completed.',t.id)
  );
 }
});
function cycleHistoryRecord(c){
 return '<div class="cycle-record"><span><time datetime="'+escapeHtml(c.cycle_started_at)+'">'+dateString(c.cycle_started_at)+'</time> &ndash; <time datetime="'+
  escapeHtml(c.ended_at)+'">'+dateString(c.ended_at)+'</time></span><strong>'+
  (Number(c.progress_count)<Number(c.goal_count)?'<span class="overdue-label">Incomplete</span>':'')+
  '<span>'+formatNumber(c.progress_count)+' of '+formatNumber(c.goal_count)+'</span></strong><span>'+escapeHtml(c.person_name)+'</span></div>';
}
async function loadCycleHistory(details,control=null){
 if(details.dataset.loaded==='loading')return;
 const list=details.querySelector('.cycle-history-list'),version=sessionVersion,cursor=control?.dataset.cursor;
 const current=()=>version===sessionVersion&&authenticated()&&details.isConnected;
 details.dataset.loaded='loading';
 if(control){control.disabled=true;control.textContent='Loading…';}
 else list.textContent='Loading…';
 try{
  const data=await api('/api/tasks/'+encodeURIComponent(details.dataset.taskId)+'/history'+(cursor?'?before='+encodeURIComponent(cursor):''));
  if(!current())return;
  const template=document.createElement('template');
  template.innerHTML=data.cycles.map(cycleHistoryRecord).join('');
  const firstRecord=template.content.firstElementChild;
  if(cursor)control.remove();else list.replaceChildren();
  list.append(template.content);
  if(!cursor&&!firstRecord)list.innerHTML='<p class="portal-empty-state">No past cycles.</p>';
  if(data.nextCursor){
   const next=document.createElement('button');next.type='button';next.className='text-btn';next.dataset.cycleMore='';
   next.dataset.cursor=data.nextCursor;next.textContent='Show older cycles';list.append(next);
  }
  details.dataset.loaded='true';
  if(control){
   if(firstRecord){firstRecord.tabIndex=-1;firstRecord.focus();}
   else details.querySelector('summary').focus();
  }
 }catch(error){
  if(!current())return;
  if(!control){
   list.textContent='';
   control=document.createElement('button');control.type='button';control.className='text-btn';control.dataset.cycleMore='';
   list.append(control);
  }
  control.disabled=false;control.textContent='Retry loading cycles';
  let status=list.querySelector('[data-cycle-error]');
  if(!status){status=document.createElement('p');status.dataset.cycleError='';status.setAttribute('role','status');control.before(status);}
  status.textContent=error.message;details.dataset.loaded='true';
 }
}
$('leaders').addEventListener('toggle',event=>{
 const details=event.target;
 if(details.matches('details.cycle-history')&&details.open&&!details.dataset.loaded)void loadCycleHistory(details);
},true);
$('leaders').addEventListener('click',event=>{
 const control=event.target.closest('[data-cycle-more]');
 if(!control)return;
 const status=control.previousElementSibling;
 if(status?.matches('[data-cycle-error]'))status.remove();
 void loadCycleHistory(control.closest('details'),control);
});
$('archiveToggle').addEventListener('toggle',()=>{if($('archiveToggle').open){if(archive.loaded)renderArchive();else loadArchive();}else{clearTimeout(archiveUndoTimer);archiveUndoTimer=null;}});
function loadActivity(){
 return loadPagedSection(activity,{
  endpoint:'/api/activity',
  listId:'activityEntries',
  buttonId:'loadActivityMore',
  permission:'reports',
  active:()=>{
   if(activity.loaded)return false;
   activity.renderedCount=0;activity.renderDateFormat=null;activity.renderTimeFormat=null;
   return true;
  },
  loadingText:'Loading activity…',
  onData(data,list){
   if(!Array.isArray(data.items)||(data.nextCursor!==null&&typeof data.nextCursor!=='string'))throw Error('Invalid activity response.');
   const seen=new Set(activity.items.map(item=>item.id));
   const added=data.items.filter(item=>!seen.has(item.id));
   activity.items.push(...added);
   activity.nextCursor=data.nextCursor||null;activity.loaded=true;
   const detailMarkup=item=>{
    const detail=String(item.detail??'');
    const prefix=item.action==='person_edited'?'Roles: ':item.action==='task_edited'||item.action==='task_reassigned'?'Status: ':null;
    if(!prefix||!detail.includes(' → '))return escapeHtml(detail);
    return detail.split('; ').map(part=>{
     const escaped=escapeHtml(part);
     return part.startsWith(prefix)?escaped.replaceAll(' → ',' <svg class="ui-arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" role="img" aria-label="to" focusable="false"><path d="M5 12h14 M12 5l7 7-7 7"/></svg> '):escaped;
    }).join('; ');
   };
   const itemMarkup=item=>`<article class="activity-entry"><strong>${escapeHtml(item.actor_name)}</strong>: ${escapeHtml(item.action.replaceAll('_',' '))} <span>${escapeHtml(item.subject)}</span>${item.detail?`<p>${detailMarkup(item)}</p>`:''}<time datetime="${escapeHtml(item.created_at)}">${dateTimeString(item.created_at)}</time></article>`;
   const append=activity.renderedCount>0&&activity.renderedCount===activity.items.length-added.length&&
    activity.renderDateFormat===displaySettings.dateFormat&&activity.renderTimeFormat===displaySettings.timeFormat;
   if(append){
    if(added.length)list.insertAdjacentHTML('beforeend',added.map(itemMarkup).join(''));
   }else{
    list.innerHTML=activity.items.length?activity.items.map(itemMarkup).join(''):'<p class="archive-empty portal-empty-state">No activity yet.</p>';
   }
   activity.renderedCount=activity.items.length;
   activity.renderDateFormat=displaySettings.dateFormat;activity.renderTimeFormat=displaySettings.timeFormat;
   const more=$('loadActivityMore');
   more.textContent='Show older activity';more.classList.toggle('hidden',!activity.nextCursor);
  },
  onError(error,list){
   if(!activity.loaded)list.textContent=error.message;else notice(error.message);
  }
 });
}
$('activityToggle').addEventListener('toggle',()=>{if($('activityToggle').open&&!activity.loaded)loadActivity();});
$('loadActivityMore').addEventListener('click',loadActivity);

$('trashToggle').addEventListener('toggle',()=>{if($('trashToggle').open&&!trash.loaded)loadTrash();});
$('loadTrashMore').addEventListener('click',loadTrash);
$('trashEntries').addEventListener('click',async e=>{
 const b=e.target.closest('button[data-recover-id]');if(!b||!canDo('assignments')||b.disabled)return;
 const id=b.dataset.recoverId;b.disabled=true;
 try{await api(`/api/tasks/${id}/recover`,{method:'POST'});await reload();notice('Task recovered.');}
 catch(err){notice(err.message);}finally{b.disabled=false;}
});
$('notice').addEventListener('click',async e=>{
 const b=e.target.closest('button[data-undo-id]');if(!b||b.disabled)return;
 await undoCompletion(b.dataset.undoId,true);
});
$('loadArchiveMore').addEventListener('click',loadArchive);
$('archivedTasks').addEventListener('click',async e=>{
 const b=e.target.closest('button[data-action]');if(!b)return;
 const t=archivedTask(b.dataset.id);if(!t)return;
 if(b.dataset.action==='undo'){if(same(t.person_id,state.personId))await undoCompletion(t.id);return;}
 if(b.dataset.action!=='restore'||!canDo('assignments'))return;
 await runTaskAction(t.id,
  ()=>apiJson(`/api/tasks/${t.id}`,'PATCH',{...t,status:'current'}),
  ()=>notice('Task restored.')
 );
});
function showMyTasks(upcoming=false){
 memberAssignmentFilter=null;
 state.mineOnly=true;state.upcomingOnly=upcoming;
 $('peopleSearch').value='';
 render();
}
$('mineFilter').addEventListener('click',()=>{if(authenticated())showMyTasks();});
$('teamFilter').addEventListener('click',()=>{if(!authenticated()||(state.gateType==='other'&&!state.admin&&!canDo('assignments')))return;if(memberAssignmentFilter!==null)$('peopleSearch').value='';memberAssignmentFilter=null;state.mineOnly=false;state.upcomingOnly=false;render();});
$('peopleSearch').addEventListener('input',()=>{
 if(!authenticated())return;
 memberAssignmentFilter=null;
 if($('peopleSearch').value.trim()){state.mineOnly=false;state.upcomingOnly=false;}
 render();
});
function openMyTasks(upcoming=false){
 if(!authenticated())return;
 const entering=$('app').dataset.page!=='tasks';
 navigatePortal('tasks');
 state.view='current';state.overdueOnly=false;
 collapsedAssignments.delete(String(state.personId));
 showMyTasks(upcoming);
 if(entering)$('taskPageTitle').focus({preventScroll:true});
}
$('shortcutTasks').addEventListener('click',()=>openMyTasks());
$('clearTaskWindow').onclick=()=>openMyTasks();
$('showDeadlines').onclick=()=>openMyTasks(true);
$('dashboardUpcomingCard').addEventListener('click',()=>openMyTasks(true));
for(const [card,shortcut] of [
 ['dashboardCurrentCard','shortcutTasks'],
 ['dashboardUnreadCard','shortcutUpdates'],
 ['dashboardNewFilesCard','shortcutResources']
])$(card).addEventListener('click',()=>$(shortcut).click());
$('assignmentTabs').addEventListener('click',event=>{
 const tab=event.target.closest('[role=tab]');
 if(!authenticated()||!tab)return;
 state.view=tab.dataset.view;state.overdueOnly=false;state.upcomingOnly=false;render();
});
$('assignmentTabs').addEventListener('keydown',event=>{
 if(!event.target.matches('[role=tab]')||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
 event.preventDefault();
 const tab=event.key==='Home'?$('currentAssignmentsTab'):event.key==='End'?$('futureAssignmentsTab'):
  event.target.dataset.view==='current'?$('futureAssignmentsTab'):$('currentAssignmentsTab');
 tab.click();tab.focus();
});
$('overdueFilter').addEventListener('click',()=>{if(!canDo('assignments'))return;state.upcomingOnly=false;state.overdueOnly=!state.overdueOnly;if(state.overdueOnly)state.view='current';render();});
$('areaFilter').addEventListener('change',()=>{if(!canDo('assignments'))return;const value=$('areaFilter').value;state.peopleFilter=['all','leadership','other'].includes(value)?value:'all';render();});
$('notificationsButton').addEventListener('click',()=>{
 if(!authenticated())return;
 if($('app').dataset.page==='notifications'){navigatePortal('home');return;}
 const open=$('notificationsPanel').classList.contains('hidden');toggleAccountMenu(false);toggleNotifications(open);if(open)refreshNotifications();
});
$('closeNotifications').addEventListener('click',()=>{if($('app').dataset.page==='notifications')navigatePortal('home');else toggleNotifications(false);});
$('loadNotificationsMore').addEventListener('click',loadOlderNotifications);
$('markNotificationsRead').addEventListener('click',async()=>{
 const button=$('markNotificationsRead');button.disabled=true;
 try{
  await api('/api/notifications/read',{method:'POST'});
  notifications.moreRevision++;notifications.loadingMore=false;
  const markedAt=new Date().toISOString();
  notifications.items=notifications.items.map(item=>item.read_at?item:{...item,read_at:markedAt});
  notifications.unread=0;notifications.rendered=null;renderNotifications();
  window.TMCHub?.allNoticesRead();
  await refreshNotifications({force:true});
 }catch(error){notice(error.message);}
 finally{if(authenticated())button.disabled=!notifications.unread;}
});
document.addEventListener('keydown',event=>{if(event.key==='Escape'){const menuWasOpen=!$('accountMenu').classList.contains('hidden');toggleNotifications(false);toggleAccountMenu(false);if(menuWasOpen)$('accountMenuButton').focus();}});
document.addEventListener('visibilitychange',()=>{if(document.visibilityState!=='hidden'){refreshNotifications();checkVisibleSession();}});
setInterval(refreshNotifications,15000);
if(sessionChannel)sessionChannel.onmessage=({data})=>{
 if(!['locking','locked','lock-failed'].includes(data?.type))return;
 lockPending=data.type!=='locked';screen('locked');
 lockStatus(data.type==='locking'?'Signing out in another tab…':data.type==='lock-failed'?'Couldn’t finish signing out. Try again when you’re connected.':'',data.type==='lock-failed');
};
async function checkVisibleSession(){
 if(!authenticated()||lockPending||inFlight.sessionCheck||document.visibilityState==='hidden')return;
 const version=sessionVersion;
 return trackInFlight(inFlight,'sessionCheck',(async()=>{
  try{
   await refreshSession();
   if(!authenticated())return;
   await reload({background:true});
   if(emailPendingState?.pending)await refreshEmailStatus();
  }catch(error){
   if(version!==sessionVersion||!authenticated())return;
   if(error.status===401)screen('locked');
   else notice('Couldn’t refresh the portal. Retrying automatically.');
  }
 })());
}
window.addEventListener('pagehide',()=>{reportPortalVisit();clearPrivateData();state.stage='loading';screen('loading');});
window.addEventListener('pageshow',event=>{if(event.persisted)restorePortal();});
setInterval(checkVisibleSession,60000);
$('retryPortal').addEventListener('click',restorePortal);
$('retryOverview').addEventListener('click',async()=>{
 const button=$('retryOverview');
 if(!authenticated()||button.disabled)return;
 await runAction(busy=>{button.disabled=busy;},error=>{if(authenticated())notice(error);},()=>reload());
});
async function restorePortal(){
 if(lockPending)return;
 const version=sessionVersion;
 $('retryPortal').classList.add('hidden');
 $('loadingMessage').textContent='Loading…';
 try{
  await refreshSession();
  if(authenticated())await reload();
 }catch(error){
  if(version!==sessionVersion)return;
  if(error.status===401){screen('locked');return;}
  if(authenticated()){
   notice(overviewLoaded?'Couldn’t refresh portal data. Retrying automatically.':'Couldn’t load portal data. Try again.');
   return;
  }
  screen('loading');
  $('loadingMessage').textContent='Couldn’t connect to the portal.';
  $('retryPortal').classList.remove('hidden');
 }
}
const tourDialog=$('portalTourDialog');
const tourSteps=[
 {id:'welcome',title:'Welcome to The Moral Coalition',copy:'The Moral Coalition is a youth-led organization grounded in Christian faith, fidelity, and personal responsibility. We put these values into practice through peaceful advocacy, education and community action.'},
 {id:'organization',title:'Meet your organization',copy:'The Board governs The Moral Coalition. Officers lead their teams, and members and volunteers help with local gatherings, fundraisers and online outreach. For membership or portal help, email themoralcoalition@gmail.com.'},
 {id:'home',target:'#hubAssignments',fallback:'#hubWelcome',title:'Your dashboard',copy:'See your schedule, deadlines and updates. Select View all under My assignments to see all your work.'},
 {id:'tasks',target:'[data-view="future"]',fallback:'#taskPageTitle',title:'Assignments',copy:'Switch between Current and Future to see what is due now and what is coming up.'},
 {id:'events',target:'#hubDialogContent [data-hub="activity-calendar"]',fallback:'#hubDialogTitle',title:'Events',copy:'Switch to Calendar for a monthly view. Open an event for details and to respond (RSVP).'},
 {id:'opportunities',target:'#hubDialogContent [aria-label="Views"]',fallback:'#hubDialogTitle',title:'Get involved',copy:'The Open view lists ways to volunteer. Choose an opportunity to see how to take part. You can also submit your own.'},
 {id:'announcements',target:'#announcementsList .announcement-title',fallback:'#announcementsHeading',title:'Announcements',copy:'Read updates from The Moral Coalition and confirm you’ve read them when requested.'},
 {id:'library',target:'#resourcesList [data-resource-open][aria-label="Open Graphics" i]',fallback:'#resourcesHeading',title:'Resources',copy:'Open the Graphics folder to browse graphics. Use Saved files to find your favorites.'},
 {id:'notifications',target:'#notificationsPanel .notifications-heading h2',title:'Notifications',copy:'View portal updates. Choose which email and device alerts you receive in Settings.'},
 {id:'recruitment',target:'#hubDialogContent [data-hub="copy-link"]',fallback:'#hubDialogTitle',title:'Recruitment',copy:'Copy your referral link to share it with someone. Campaigns and referral progress are on this page.'},
 {id:'profile',target:'#hubContributionHeading',fallback:'#hubDialogTitle',title:'Membership history',copy:'Contribution history shows recorded event attendance, volunteer time and completed assignments.'},
 {id:'card',page:'profile',target:'#hubDialogContent [data-hub="card"]',fallback:'#hubDialogTitle',title:'Membership card',copy:'Select View membership card to open your digital card, print it, or save it as a PDF.'},
 {id:'applications',target:'#hubDialogContent [data-hub="applications"]',fallback:'#hubDialogTitle',title:'Membership applications',copy:'Administrators can review membership applications here.'},
 {id:'onboarding',target:'#hubSetupChecklist [data-hub="rules"]',fallback:'#hubDialogTitle',title:'Your setup checklist',copy:'Use Getting started to review the member rules, connect with the community and set your preferences. You can reopen this tour here or in Settings.'},
 {id:'install',title:'Take the TMC Portal with you',copy:'Add TMC Portal to your Home Screen or app launcher so assignments, events and updates are one tap away.'}
];
let portalTourStep=null,tourSavePending=null,tourStepUnsynced=false,tourPreferenceRevision=0;
let tourIndex=0,activeTourSteps=[],tourTarget=null,tourFrame=null;
let tourForActivation=false,tourReturnFocus=null,tourNavigating=false,tourReplaceHistory=false;
const tourObserver=new MutationObserver(queueTourTargetUpdate);
function activationLanding(){
 return location.pathname==='/'&&!location.hash;
}
const tourDraftKey=()=> 'tmc-unsaved-tour:'+state.personId;
function restoreTourDraft(){
 if(!state.personId||portalTourStep)return;
 try{
  const draft=sessionStorage.getItem(tourDraftKey());
  if(draft==='complete'||tourSteps.some(step=>step.id===draft)){
   portalTourStep=draft;tourStepUnsynced=true;tourPreferenceRevision++;
  }
 }catch{}
}
function commitTourStep(step){
 portalTourStep=step;tourStepUnsynced=false;
 try{sessionStorage.removeItem(tourDraftKey());}catch{}
 $('tourSaveStatus').textContent='';
 updateStartActions();
}
function saveTourStep(step){
 if(!step||(portalTourStep==='complete'&&step!=='complete'))return;
 if(step==='welcome'&&portalTourStep&&portalTourStep!=='welcome')step=portalTourStep;
 if(portalTourStep!==step){
  portalTourStep=step;tourStepUnsynced=true;tourPreferenceRevision++;
  try{sessionStorage.setItem(tourDraftKey(),step);}catch{}
  updateStartActions();
 }
 if(!tourStepUnsynced||tourSavePending)return;
 const version=sessionVersion;
 const pending=(async()=>{
  while(version===sessionVersion&&tourStepUnsynced){
   const step=portalTourStep,revision=tourPreferenceRevision;
   try{
    const result=await apiJson('/api/settings/tour','PATCH',{step},{keepalive:true});
    if(version!==sessionVersion)return;
    if(result.step!==step&&result.step!=='complete'&&!(step==='welcome'&&tourSteps.some(item=>item.id===result.step)))throw Error('Unexpected tour save response.');
    if(result.step==='complete'||(revision===tourPreferenceRevision&&tourStepUnsynced))commitTourStep(result.step);
   }catch{
    if(version!==sessionVersion||!tourStepUnsynced)return;
    if(revision!==tourPreferenceRevision)continue;
    if(tourDialog.open)$('tourSaveStatus').textContent='Tour progress couldn’t sync. Continue to try again.';
    else if(step==='complete')notice('The tour finished. Your completion couldn’t sync.');
    break;
   }
  }
 })();
 tourSavePending=pending;
 void pending.then(()=>{if(tourSavePending===pending)tourSavePending=null;});
}
function hideTourSpotlight(){
 $('tourSpotlight').hidden=true;
 delete tourDialog.dataset.placement;
 delete tourDialog.dataset.compact;
}
function clearTourTarget(){
 if(tourFrame!==null)window.cancelAnimationFrame?.(tourFrame);
 tourFrame=null;
 tourObserver.disconnect();
 tourTarget?.classList.remove('tour-target');tourTarget=null;
 hideTourSpotlight();
}
function openTourPage(page){
 const link=portalLinks.get(page);
 if(!link||link.hidden||($('app').dataset.page===page&&!location.hash))return;
 tourNavigating=true;
 try{link.click();}finally{tourNavigating=false;}
}
function syncTourTarget(){
 const step=activeTourSteps[tourIndex];
 if(!tourDialog.open||!step?.target||$('app').dataset.page!==(step.page||step.id))return;
 const control=document.querySelector(step.target);
 const ready=control&&!control.closest('[hidden],.hidden');
 const hubPending=!ready&&step.fallback==='#hubDialogTitle';
 const retry=hubPending?document.querySelector('#hubDialogContent [data-hub="retry-page"]'):null;
 const target=ready?control:retry??(step.fallback&&document.querySelector(step.fallback));
 const status=hubPending?$('hubStatus').textContent:'';
 if($('tourPageStatus').textContent!==status)$('tourPageStatus').textContent=status;
 $('tourVisit').textContent=retry?'Show retry control':ready?'Try it on this page':'Explore this page';
 if(tourTarget!==target){
  tourTarget?.classList.remove('tour-target');tourTarget=target;
  target?.classList.add('tour-target');
  target?.scrollIntoView?.({block:'center',inline:'nearest',behavior:'instant'});
 }
 const bounds=target?.getBoundingClientRect(),spotlight=$('tourSpotlight');
 if(!bounds?.width||!bounds.height){hideTourSpotlight();return;}
 const viewport=window.visualViewport;
 const top=viewport?.offsetTop??0,left=viewport?.offsetLeft??0;
 const right=left+(viewport?.width??window.innerWidth),bottom=top+(viewport?.height??window.innerHeight);
 const x=Math.max(left,bounds.left-5),y=Math.max(top,bounds.top-5);
 const endX=Math.min(right,bounds.right+5),endY=Math.min(bottom,bounds.bottom+5);
 if(endX<=x||endY<=y){hideTourSpotlight();return;}
 Object.assign(spotlight.style,{left:x+'px',top:y+'px',width:(endX-x)+'px',height:(endY-y)+'px'});
 const above=y-top,below=bottom-endY,roomLeft=x-left,roomRight=right-endX;
 const sideRoom=Math.max(roomLeft,roomRight);
 const side=sideRoom>=320;
 const placement=side?(roomRight>=roomLeft?'right':'left'):below>=above?'bottom':'top';
 const room=(side?sideRoom:Math.max(above,below))-22;
 if(!side&&room<135){hideTourSpotlight();return;}
 spotlight.hidden=false;
 tourDialog.dataset.placement=placement;
 tourDialog.toggleAttribute('data-compact',(side?bottom-top:room)<300);
 const offset=placement==='top'?window.innerHeight-y:placement==='bottom'?endY:
  placement==='left'?window.innerWidth-x:endX;
 tourDialog.style.setProperty('--tour-offset',(offset+12)+'px');
 tourDialog.style.setProperty('--tour-room',room+'px');
}
function queueTourTargetUpdate(){
 if(!tourDialog.open||!activeTourSteps[tourIndex]?.target||tourFrame!==null)return;
 if(!window.requestAnimationFrame){syncTourTarget();return;}
 tourFrame=window.requestAnimationFrame(()=>{tourFrame=null;syncTourTarget();});
}
function renderPortalTour(){
 const step=activeTourSteps[tourIndex],last=tourIndex===activeTourSteps.length-1;
 clearTourTarget();
 openTourPage(step.target?(step.page||step.id):'home');
 $('tourPosition').textContent='Step '+(tourIndex+1)+' of '+activeTourSteps.length;
 $('tourProgress').max=activeTourSteps.length;$('tourProgress').value=tourIndex+1;
 $('tourTitle').textContent=step.id==='welcome'&&state.personName?'Welcome, '+state.personName.trim().split(/\s+/)[0]+'!':step.title;
 $('tourDescription').textContent=step.copy;
 const person=state.people.find(p=>same(p.id,state.personId));
 const role=state.gateType==='leadership'||state.admin?'leadership':(person?.other_label??state.otherLabel);
 $('tourTip').textContent=step.id!=='welcome'?'':role==='volunteer'?'Start with an event or volunteer opportunity that fits your schedule.':
  role==='leadership'?'Use the portal to coordinate your work and support members and volunteers.':'Start by exploring opportunities or joining an upcoming event.';
 $('tourTip').hidden=!$('tourTip').textContent;
 $('tourSources').hidden=step.id!=='organization';
 $('tourPageStatus').textContent='';
 $('tourVisit').hidden=!step.target||$('app').dataset.page!==(step.page||step.id);
 $('tourInstall').hidden=step.id!=='install'||isInstalledHome();
 if(step.id==='install')updateStartActions(tourDialog);
 $('tourBack').disabled=tourIndex===0;
 $('tourNext').textContent=last?'Finish tour':'Next';
 syncTourTarget();
 if(step.target)tourObserver.observe($('portalWorkspace'),{childList:true,subtree:true});
 tourDialog.querySelector('.tour-body').scrollTop=0;
 $('tourTitle').focus({preventScroll:true});
}
async function openPortalTour(first=false,trigger=document.activeElement){
 if(!authenticated()||!$('tourResume').hidden||document.querySelector(portalModalSelector))return;
 const version=sessionVersion,navRevision=portalNavigationRevision;
 if(!first)await loadAccountSettings();
 if(version!==sessionVersion||navRevision!==portalNavigationRevision||!authenticated()||
  document.querySelector(portalModalSelector))return;
 tourForActivation=first;tourReturnFocus=trigger;
 tourReplaceHistory=false;
 activeTourSteps=tourSteps.filter(step=>step.id==='card'?canAccessMembershipCard():step.id==='applications'?canDo('members'):true);
 tourIndex=first||trigger?.id==='settingsTourButton'?0:Math.max(0,activeTourSteps.findIndex(step=>step.id===portalTourStep));
 $('tourSaveStatus').textContent='';
 tourDialog.showModal();
 renderPortalTour();
 saveTourStep(portalTourStep||activeTourSteps[tourIndex].id);
}
function closePortalTour(prompt=true,restoreFocus=true){
 if(!tourDialog.open&&$('tourResume').hidden)return;
 const offerSetup=tourForActivation&&prompt;
 const previous=tourReturnFocus;
 tourForActivation=false;tourReturnFocus=null;clearTourTarget();
 $('tourResume').hidden=true;
 activeTourSteps=[];
 tourDialog.close();
 if(offerSetup&&!document.querySelector(portalModalSelector)){
  navigatePortal('home',null,'',true);maybePromptEmail();
 }
 if(!restoreFocus||!authenticated()||document.querySelector(portalModalSelector))return;
 if(previous?.isConnected&&previous.getClientRects().length)previous.focus();
 else{
  const page=$('app').dataset.page;
  const heading=page==='home'?$('hubWelcome'):page==='tasks'?$('taskPageTitle'):
   page==='notifications'?$('notificationsPanel').querySelector('h2'):page==='more'?$('portalMoreTitle'):
   $('portalWorkspace').querySelector('.portal-panel[open] .dialog-heading h2');
  if(heading){heading.tabIndex=-1;heading.focus();}
 }
}
function resetPortalTour(){
 closePortalTour(false,false);
 portalTourStep=null;tourSavePending=null;tourStepUnsynced=false;tourIndex=0;
 for(const id of ['tourTitle','tourDescription','tourTip','tourSaveStatus'])$(id).textContent='';
}
window.addEventListener('resize',queueTourTargetUpdate);
window.addEventListener('scroll',queueTourTargetUpdate,{passive:true});
window.addEventListener('online',()=>{if(authenticated()&&tourStepUnsynced)saveTourStep(portalTourStep);});
window.visualViewport?.addEventListener('resize',queueTourTargetUpdate);
window.visualViewport?.addEventListener('scroll',queueTourTargetUpdate,{passive:true});
tourDialog.addEventListener('cancel',event=>{event.preventDefault();closePortalTour();});
$('tourClose').addEventListener('click',()=>closePortalTour());
$('tourBack').addEventListener('click',()=>{
 if(!tourIndex)return;
 tourIndex--;renderPortalTour();saveTourStep(activeTourSteps[tourIndex].id);
});
$('tourNext').addEventListener('click',()=>{
 if(tourIndex===activeTourSteps.length-1){saveTourStep('complete');closePortalTour();}
 else{tourIndex++;renderPortalTour();saveTourStep(activeTourSteps[tourIndex].id);}
});
$('tourVisit').addEventListener('click',()=>{
 const target=tourTarget;
 clearTourTarget();
 $('tourResume').hidden=false;
 tourDialog.close();
 if(!target){$('tourResumeButton').focus();return;}
 const focusable='button:not(:disabled),input:not(:disabled),a[href],[tabindex]';
 const control=target.matches(focusable)?target:target.querySelector(focusable);
 if(!control)target.tabIndex=-1;
 (control??target).focus({preventScroll:true});
 target.scrollIntoView?.({block:'center',inline:'nearest',behavior:'instant'});
});
$('tourResumeButton').addEventListener('click',()=>{
 if(!authenticated()||!activeTourSteps.length||document.querySelector(portalModalSelector))return;
 $('tourResume').hidden=true;
 if($('app').dataset.page!==(activeTourSteps[tourIndex].page||activeTourSteps[tourIndex].id)||location.hash)tourReplaceHistory=false;
 tourDialog.showModal();
 renderPortalTour();
});
$('tourEndExploring').addEventListener('click',()=>closePortalTour());
async function recordNotificationsSetup(){
 const version=sessionVersion;
 try{await apiJson('/api/hub/onboarding/notifications','PATCH',{complete:true});
  if(version===sessionVersion)window.TMCHub?.refreshChecklist();
 }catch{}
}
const adminDashboard=$('adminMemberDashboard');
let adminDashboardPerson=null,adminDashboardRevision=0,adminDashboardSummary='',adminDashboardTrigger=null;
let memberAssignmentFilter=null;
function clearAdminMemberDashboard(){
 adminDashboardRevision++;adminDashboardPerson=null;adminDashboardSummary='';adminDashboardTrigger=null;
 if(adminDashboard.open)adminDashboard.close();
 $('adminMemberHeading').textContent='Member dashboard';
 $('adminMemberBody').replaceChildren();$('adminMemberHistory').replaceChildren();
}
function renderAdminMemberSummary(){
 if(!canDo('members')||!adminDashboard.open)return;
 const person=state.people.find(p=>same(p.id,adminDashboardPerson));
 if(!person){clearAdminMemberDashboard();return;}
 const current=tasksFor(person.id,'current'),future=tasksFor(person.id,'future');
 const overdue=overdueAt();
 const category=personCategory(person);
 const fields=[
  ['Account status',person.is_active===false?'Inactive':'Active'],
  ['Activation',person.has_password===false?'Awaiting activation':'Activated'],
  ['Category',category],
  [person.other_label==='volunteer'?'Volunteer since':'Member since',person.member_since?dateString(person.member_since):'Not recorded'],
  ['Participation',participationLabel(person.participation_mode,'No preference recorded')],
  ['Portal visits',formatNumber(person.portal_visit_count??0)],
  ['Last portal activity',person.portal_activity_at?dateTimeString(person.portal_activity_at):'Not recorded']
 ];
 const row=t=>'<li><div><strong>'+escapeHtml(t.title)+'</strong>'+(overdue(t)?' <span class="overdue-label">Overdue</span>':'')+
  (t.blocked_at?' <span class="blocked-label">Blocked</span>':'')+'</div>'+taskProgress(t)+'</li>';
 const group=(label,tasks)=>'<section><h3>'+label+' <span>'+formatNumber(tasks.length)+'</span></h3>'+
  (tasks.length?'<ul class="admin-assignment-list">'+tasks.map(row).join('')+'</ul>':'<p class="portal-empty-state">No assignments in this section.</p>')+'</section>';
 const heading=person.name+' — dashboard';
 if($('adminMemberHeading').textContent!==heading)$('adminMemberHeading').textContent=heading;
 const summary=renderDl('admin-member-details',fields)+
  group('Current assignments',current)+group('Upcoming assignments',future);
 if(summary!==adminDashboardSummary){$('adminMemberBody').innerHTML=summary;adminDashboardSummary=summary;}
}
async function loadAdminContributionHistory(){
 const id=adminDashboardPerson,revision=++adminDashboardRevision,version=sessionVersion,body=$('adminMemberHistory');
 const current=()=>revision===adminDashboardRevision&&version===sessionVersion&&canDo('members')&&adminDashboard.open;
 body.textContent='Loading recent contributions…';
 try{
  const {history}=await api('/api/hub/admin/members/'+encodeURIComponent(id)+'/overview');
  if(!current())return;
  const labels={assignment:'Assignment',event:'Event attendance',opportunity:'Volunteer work',referral:'Referral'};
  body.innerHTML=history.length?'<ul class="admin-contribution-list">'+history.map(item=>'<li><strong>'+escapeHtml(item.title)+'</strong><span class="muted">'+
   escapeHtml([labels[item.kind]||'Contribution',dateTimeString(item.at),item.minutes==null?null:formatNumber(item.minutes)+' min'].filter(Boolean).join(' · '))+'</span></li>').join('')+'</ul>':
   '<p class="portal-empty-state">No contributions recorded yet.</p>';
 }catch(error){
  if(!current())return;
  body.textContent=error.message+' ';
  const retry=document.createElement('button');retry.type='button';retry.className='text-btn';retry.textContent='Retry contributions';
  retry.addEventListener('click',()=>void loadAdminContributionHistory());body.append(retry);
 }
}
function openAdminMemberDashboard(id){
 if(!canDo('members')||!authenticated()||adminDashboard.open)return;
 const person=state.people.find(p=>same(p.id,id));
 if(!person){notice('This account is unavailable. Refresh the portal and try again.');return;}
 adminDashboardPerson=person.id;adminDashboardTrigger=document.activeElement;
 $('adminMemberHeading').textContent=person.name+' — dashboard';
 $('adminMemberAddTask').hidden=!canDo('assignments');
 $('adminMemberTasks').hidden=!canDo('assignments')&&!state.admin;
 adminDashboard.showModal();renderAdminMemberSummary();$('adminMemberHeading').focus({preventScroll:true});
 void loadAdminContributionHistory();
}
adminDashboard.addEventListener('close',()=>{
 if(adminDashboard.open||!adminDashboardPerson)return;
 const id=adminDashboardPerson,trigger=adminDashboardTrigger;
 clearAdminMemberDashboard();
 if(document.querySelector(portalModalSelector))return;
 if(trigger?.isConnected){trigger.focus();return;}
 const replacement=Array.from(document.querySelectorAll('[data-hub=roster-dashboard]')).find(button=>same(button.dataset.item,id));
 replacement?.focus();
});
for(const [id,action] of [
 ['adminMemberAddTask',person=>openTask(null,person.id)],
 ['adminMemberTasks',person=>{
  state.mineOnly=false;state.peopleFilter='all';state.overdueOnly=false;state.upcomingOnly=false;state.view='current';
  collapsedAssignments.delete(String(person.id));
  memberAssignmentFilter=person.id;$('peopleSearch').value=person.name;navigatePortal('tasks');render();
  $('peopleSearch').focus();
 }]
]){
 $(id).addEventListener('click',()=>{
  if(!canDo('members'))return;
  const person=state.people.find(p=>same(p.id,adminDashboardPerson));if(!person)return;
  clearAdminMemberDashboard();action(person);
 });
}

function showFinderResults(){
 const search=$('findQuery').value.toLowerCase().trim().split(/\s+/);
 const results=$('findResults');
 results.replaceChildren();
 function add(label,go){
  if(!search.every(word=>label.toLowerCase().includes(word)))return;
  const button=document.createElement('button');
  button.type='button';button.textContent=label;
  button.onclick=()=>{$('pageFinder').close();go();};
  results.append(button);
 }
 for(const [key,link] of portalLinks){
  if(!link.hidden&&key!=='more')add(key==='resources'?'Saved files':portalPages[key],()=>{if(!link.hidden)link.click();});
 }
 for(const tab of settingsTabs){
  if(tab.closest('[hidden]'))continue;
  add('Settings / '+tab.textContent.trim(),()=>{
   $('openSettings').click();activateSettingsTab(tab);
   $(tab.getAttribute('aria-controls')).querySelector('h3')?.scrollIntoView?.({block:'center'});
  });
 }
 if(!results.children.length)results.textContent='No matching pages.';
}
$('findPage').onclick=()=>{
 if(!authenticated()||$('app').dataset.page==='pos')return;
 toggleAccountMenu(false);toggleNotifications(false);
 $('findQuery').value='';showFinderResults();$('pageFinder').showModal();$('findQuery').focus();
};
$('findQuery').oninput=showFinderResults;
$('closeFinder').onclick=()=>$('pageFinder').close();
$('pageFinder').addEventListener('keydown',event=>{
 const first=$('findResults').firstElementChild;
 if(event.key==='Enter'&&event.target===$('findQuery')){event.preventDefault();first?.click();}
 if(event.key==='ArrowDown'||event.key==='ArrowUp'){
  event.preventDefault();
  const item=event.target.closest('#findResults button');
  if(event.key==='ArrowDown')(item?.nextElementSibling||first)?.focus();
  else (item?.previousElementSibling||$('findQuery')).focus();
 }
});
document.addEventListener('keydown',event=>{
 if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='k'&&authenticated()&&!document.querySelector(portalModalSelector)&&$('app').dataset.page!=='pos'){
  event.preventDefault();$('findPage').click();
 }
});
restorePortal();
