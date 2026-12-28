'use strict';
(() => {
 const dialog = $('hubDialog');
 const content = $('hubDialogContent');
 const taskDialog = $('hubAssignmentDialog');
 const cardDialog=$('membershipCardDialog'),cardContent=$('membershipCardContent');
 let cardRevision=0;
 const recapDialog=document.createElement('dialog');
 recapDialog.className='modal hub-dialog';
 recapDialog.setAttribute('aria-label','Event recap');
 document.body.append(recapDialog);
 const eventTags = {'':'No tag',tmc_hosted:'TMC Hosted',outside_event:'Outside Event',member_hosted:'Member Hosted'};
 const modes = {in_person:'In-person',remote:'Remote',hybrid:'Hybrid'};
 const labels = {going:'Going',maybe:'Maybe',declined:'Can’t go',approved:'Confirmed',pending:'Waiting for approval',
  withdrawn:'Withdrawn',denied:'Not approved',
  submitted:'Submitted',reviewing:'In review',planned:'Planned',closed:'Closed'};
 const audience=AUDIENCE_LABELS;
 const idPattern = /^[1-9][0-9]{0,17}$/;
 const resourcePattern = /^[A-Za-z0-9_-]{10,120}$/;
 const entryHash = /^#(task|event-registration|event|opportunity|notice|hub-notice|resource|announcement)-([A-Za-z0-9_-]{1,120})$/;
 const rosterNameOrder=new Intl.Collator(undefined,{sensitivity:'base'});
 const rosterSearchCache=new WeakMap();
 const calendarMonthFormat=new Intl.DateTimeFormat(undefined,{month:'long',year:'numeric',timeZone:'UTC'});
 const calendarDateFormat=new Intl.DateTimeFormat(undefined,{dateStyle:'long',timeZone:'UTC'});
 const calendarWeekdayFormat=new Intl.DateTimeFormat(undefined,{weekday:'short',timeZone:'UTC'});
 const disclosureArrow='<svg class="ui-arrow arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="m6 9 6 6 6-6"/></svg>';
 const avatarBadge=name=>'<span class="hub-roster-avatar" aria-hidden="true">'+esc(nameInitials(name))+'</span>';
 const zoneLabelCaches=new Map();
 const zoneFormatters=new Map();
 function zoneFormatter(id) {
  if(!zoneFormatters.has(id))zoneFormatters.set(id,new Intl.DateTimeFormat('en-US',{
   timeZone:id,timeZoneName:'short',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
  }));
  return zoneFormatters.get(id);
 }
 function zoneWallTime(formatter,instant){
  const parts=Object.fromEntries(formatter.formatToParts(instant).map(({type,value})=>[type,value]));
  return parts.year+'-'+parts.month+'-'+parts.day+'T'+parts.hour+':'+parts.minute;
 }
 function zoneLabel(id,date=new Date(),local=false,occurrence='earlier') {
  if(!id)return '';
  if(id==='UTC')return 'UTC (Coordinated Universal Time)';
  try{
   const formatter=zoneFormatter(id);
   let instant=date?+new Date(date):Date.now();
   if(!Number.isFinite(instant))instant=Date.now();
   if(local){
    const value=new Date(instant).toISOString().slice(0,16);
    const matches=localTimeCandidates(value,id);
    if(matches.length)instant=occurrence==='later'?matches.at(-1):matches[0];
    else {
     // A nonexistent wall time has no valid offset; keep the label approximate
     // while the server reports the actual scheduling validation error.
     const wall=Date.parse(zoneWallTime(formatter,instant)+'Z');
     instant+=instant-wall;
    }
   }
   const abbreviation=formatter.formatToParts(instant).find(part=>part.type==='timeZoneName')?.value;
   return zoneCity(id)+(abbreviation?' ('+abbreviation+')':'');
  }catch{return zoneCity(id);}
 }
 function zoneOptions(current,date) {
  // Retain valid legacy aliases and local zones absent from supportedValuesOf.
  const instant=date?+new Date(date):Math.floor(Date.now()/60000)*60000;
  const ids=timeZoneIds(current);
  const labels=zoneLabelsFor(zoneLabelCacheKey(instant,false,'earlier'));
  return '<label>Time zone<select name="time_zone" required>'+ids.map(id=>
   '<option value="'+esc(id)+'"'+(id===current?' selected':'')+'>'+esc(cachedZoneLabel(labels,id,instant))+'</option>').join('')+'</select></label>';
 }
 function zoneLabelCacheKey(instant,local,occurrence) {
  const date=new Date(Number.isFinite(instant)?instant:Date.now());
  const minute=Math.floor(date.getUTCMinutes()/15)*15;
  return date.toISOString().slice(0,13)+':'+minute+':'+local+':'+occurrence;
 }
 function zoneLabelsFor(key) {
  let labels=zoneLabelCaches.get(key);
  if(!labels){
   labels=new Map();zoneLabelCaches.set(key,labels);
   if(zoneLabelCaches.size>8)zoneLabelCaches.delete(zoneLabelCaches.keys().next().value);
  }
  return labels;
 }
 function cachedZoneLabel(labels,id,instant,local=false,occurrence='earlier') {
  if(!labels.has(id))labels.set(id,zoneLabel(id,instant,local,occurrence));
  return labels.get(id);
 }
 function refreshZoneLabels(element,field) {
  const select=element.elements.namedItem('time_zone');
  const value=activityTime(element,field.name);
  const instant=value?Date.parse(value+'Z'):Math.floor(Date.now()/60000)*60000;
  const occurrence=element.elements.namedItem('occurrence')?.value||'earlier';
  const local=Boolean(value),key=zoneLabelCacheKey(instant,local,occurrence);
  if(!select||select.dataset.labelDate===key)return;
  select.dataset.labelDate=key;
  const labels=zoneLabelsFor(key);
  for(const option of select.options){
   const label=cachedZoneLabel(labels,option.value,instant,local,occurrence);
   if(option.textContent!==label)option.textContent=label;
  }
 }
 const esc = escapeHtml;
 const calendarWeekdays=Array.from({length:7},(_,i)=>`<span>${esc(calendarWeekdayFormat.format(new Date(Date.UTC(2026,0,4+i))))}</span>`).join('');
 const apiRoot = '/api/hub/';
 function request(path,method,body){
  const slow=/^portal-applications\b/.test(path)||path==='offers'&&method==='PATCH';
  return apiJson(apiRoot+path,method,body,slow?{timeoutMs:30000}:undefined);
 }
 const empty = text => '<p class="muted hub-empty'+(text==='Loading assignments…'||text==='Use the section link to try again.'?'':' portal-empty-state')+'">' + esc(text) + '</p>';
 const button = (action,text,id='',value='',style='small-btn',icon='') => `<button type="button" class="${style}${icon?' icon-control':''}" data-hub="${action}" data-item="${esc(id)}" data-value="${esc(value)}"${icon?' aria-label="'+esc(text)+'" title="'+esc(text)+'"':''}>${icon?controlIcon(icon):esc(text)}</button>`;
 const iconButton = (action,text,icon,id='',value='') => button(action,text,id,value,'small-btn',icon);
 const viewButton = (action,text,selected) => `<button type="button" class="small-btn hub-view-button" data-hub="${action}" aria-pressed="${selected}">${esc(text)}</button>`;
 const link = (href,label) => `<a class="small-btn" href="${esc(href)}">${esc(label)}</a>`;
 const details = (name,html,expanded=false,extraClass='') => `<details class="hub-details${extraClass?' '+extraClass:''}"${expanded?' open':''}><summary>${esc(name)}</summary>${html}</details>`;
 const optionList = (choices,current) => Object.entries(choices).map(([value,label]) =>
  `<option value="${esc(value)}"${value===String(current)?' selected':''}>${esc(label)}</option>`).join('');
 const select = (name,label,values,current) => `<label>${label}<select name="${name}">${optionList(values,current)}</select></label>`;
 const input = (name,label,value='',attrs='') => `<label>${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
 const locationInput = value => '<div class="hub-location-field"><label>Location<input name="location" value="'+esc(value||'')+'" maxlength="300" autocomplete="off" spellcheck="false" role="combobox" aria-autocomplete="list" aria-controls="hubLocationSuggestions" aria-expanded="false"></label><div class="hub-location-suggestions hidden"><div id="hubLocationSuggestions" role="listbox" aria-label="Saved TMC locations"></div><p class="hub-member-search-status muted" role="status"></p></div></div>';
 const check = (name,label,checked) => `<label class="hub-check"><input type="checkbox" name="${name}"${checked?' checked':''}><span>${esc(label)}</span></label>`;
 const textarea = (name,label,value='',max=3000,required=false) => `<label>${label}<textarea name="${name}" maxlength="${max}" rows="3"${required?' required':''}>${esc(value)}</textarea></label>`;
 const form = (action,fields,submit,id='',actions='') => `<form class="hub-form" data-hub-form="${action}" data-item="${esc(id)}">${fields}${actions?'<div class="form-actions hub-recap-actions">':''}<button type="submit" class="primary">${submit}</button>${actions?actions+'</div>':''}</form>`;
 const hidden = (name,value) => `<input type="hidden" name="${name}" value="${esc(value)}">`;
 let statusTimer;
 const status = (text,timeout=0) => {
  clearTimeout(statusTimer);$('hubStatus').textContent=text;
  if(timeout)statusTimer=setTimeout(()=>{$('hubStatus').textContent='';},timeout);
 };
 const validId = id => idPattern.test(id || '');
 function entryLink(){
  const match=entryHash.exec(location.hash);
  return match&&(match[1]==='resource'?resourcePattern.test(match[2]):validId(match[2]))?match:null;
 }
 const refCode = new URLSearchParams(location.search).get('ref') || '';
 const hasReferral = /^[2-9A-HJ-NP-Z]{8}$/i.test(refCode);
 if (hasReferral) {
  $('hubReferralCode').textContent=refCode;
  $('hubReferralApply').href='https://www.themoralcoalition.org/apply?ref='+encodeURIComponent(refCode.toUpperCase());
  $('hubReferralEntry').classList.remove('hidden');
 }
 let view = '', focused = '', data = null, revision = 0, month = null, past = false;
 let dashboard = null, dashboardPending = null, dashboardPerson = null, lastHash = null, dashboardCheckedAt = 0;
 let nextAssignment=null,requiredAnnouncement=null;
 const pendingEventResponses=new Set();
 let unreadHub = null, latestHubId=null, hubNotices = [], hubCursor = null, noticeRequest = null, hubNeedsRefresh = true;
 let taskJumpRevision=0, resourceJumpRevision=0, highlightedAssignment=null;
 let rosterEditRevision=0,locationSearch=null;
 const renderedLists = new Map();

 function cardList(target,html,label) {
  const next=html || (label?empty(label):'');
  if (renderedLists.get(target)===next) return;
  target.innerHTML=next;
  renderedLists.set(target,next);
 }

 function eventUrgency(start,now=Date.now()) {
  const minutes=Math.ceil((start-now)/60000);
  if(minutes<=0||minutes>1440||!Number.isFinite(minutes))return '';
  return 'Starts in '+(minutes<60?minutes+'m':Math.floor(minutes/60)+'h'+(minutes%60?' '+minutes%60+'m':''));
 }
 function eventBadges(item) {
  const start=Date.parse(item.starts_at);
  return (item.event_tag&&eventTags[item.event_tag]?'<span class="hub-event-tag">'+esc(eventTags[item.event_tag])+'</span>':'')+
   (!item.archived_at&&Number.isFinite(start)?'<span class="hub-event-urgent hidden" data-event-start="'+start+'"></span>':'');
 }
 function updateEventUrgency(container) {
  const now=Date.now();
  for(const badge of container.querySelectorAll('[data-event-start]')){
   const label=eventUrgency(Number(badge.dataset.eventStart),now);
   if(badge.textContent!==label)badge.textContent=label;
   badge.classList.toggle('hidden',!label);
  }
 }
 function dashboardRow(action,title,id,caption,badges='',late=false,leading='') {
  return `<button class="hub-dashboard-row${late?' late':''}" type="button" data-hub="${action}" data-item="${esc(id)}">
   ${leading}<strong${badges?' class="hub-event-title-row"':''}>${badges?'<span class="hub-event-title">'+esc(title)+'</span>'+badges:esc(title)}</strong><span>${esc(caption)}</span></button>`;
 }

 function firstUnread(items,limit) {
  const result=[];
  for (const item of items) {
   if (item.is_read) continue;
   result.push(item);
   if (result.length===limit) break;
  }
  return result;
 }

 function announcements(items) {
  if (!authenticated()) return;
  const html = items.slice(0,3).map(item=>
   dashboardRow('announcement',item.title,item.id,item.requires_ack&&!item.is_acknowledged?'Acknowledgment requested':dateString(item.created_at))).join('');
  cardList($('hubUpdates'),html,'You’re caught up.');
 }

 function assignmentCaption(task) {
  if(task.due_at)return 'Due '+dateTimeString(task.due_at);
  if(task.due_date)return 'Due '+dateString(task.due_date);
  if(task.repeat_at)return 'Resets '+dateTimeString(task.repeat_at);
  return task.status==='future'?'Future assignment':'Ready to work on';
 }

 function clockLabel(value){
  return (preferredTimeFormatters||timeFormatters)[displaySettings.timeFormat].format(new Date(value));
 }
 function timeRange(item){
  if(!item.starts_at)return '';
  const end=item.ends_at;
  const until=end&&(dateString(item.starts_at)===dateString(end)?clockLabel(end):dateTimeString(end));
  return clockLabel(item.starts_at)+(until?' – '+until:'');
 }
 function renderDashboardPriority(){
  if(!authenticated())return;
  const today=dateString(new Date().toISOString());
  const events=(dashboard?.events||[]).filter(item=>item.response!=='declined'&&item.starts_at&&
   (dateString(item.starts_at)===today||Date.parse(item.starts_at)<=Date.now()&&Date.parse(item.ends_at)>Date.now()));
  const tasks=tasksFor(state.personId,'current').filter(task=>dateString(task.due_at||task.due_date)===today);
  const agenda=[
   ...events.map(event=>({at:Date.parse(event.starts_at),row:dashboardRow('events',event.title,event.id,timeRange(event))})),
   ...tasks.map(task=>({at:Date.parse(task.due_at)||Infinity,row:dashboardRow('task-workspace',task.title,task.id,task.due_at?'Due '+clockLabel(task.due_at):'Due today')}))
  ].sort((a,b)=>a.at-b.at);
  const rows=agenda.slice(0,4).map(entry=>entry.row);
  if(requiredAnnouncement)rows.unshift(dashboardRow('announcement',requiredAnnouncement.title,requiredAnnouncement.id,'Acknowledgment required'));
  if(nextAssignment&&!tasks.includes(nextAssignment)&&(!agenda.length||overdueAt()(nextAssignment))){
   rows.unshift(dashboardRow('task-workspace',nextAssignment.title,nextAssignment.id,overdueAt()(nextAssignment)?'Overdue':'Next assignment: '+assignmentCaption(nextAssignment)));
  }
  if(!agenda.length&&dashboard)rows.unshift('<div class="day-clear"><p>Your schedule is clear today.</p><button type="button" class="text-btn" data-hub="socials"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M22 21v-2a4 4 0 0 0-3-4 M16 3a4 4 0 0 1 0 8"/></svg>Connect with members</button><button type="button" class="text-btn" data-hub="opportunities"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 14c1.5-1.5 4-3.5 4-6a3.5 3.5 0 0 0-6-2.5A3.5 3.5 0 0 0 10 8c0 2.5 2.5 4.5 6 7.5M4 17l3-3h5a2 2 0 0 1 0 4H9m3 0h3l4-3a2 2 0 0 1 3 2l-6 5H7l-3-2V17"/></svg>Explore ways to get involved</button></div>');
  if(agenda.length>4)rows.push('<details><summary>Show '+(agenda.length-4)+' more today</summary>'+agenda.slice(4).map(entry=>entry.row).join('')+'</details>');
  $('hubPriority').hidden=false;
  cardList($('hubPriorityAction'),rows.join(''),'Loading today’s schedule…');
 }
 function featuredEvent(item){
  if(!item)return '';
  const symbols={date:'M4 4h16v17H4zM4 9h16M8 2v4m8-4v4',time:'M12 2a10 10 0 100 20 10 10 0 000-20ZM12 6v6l4 2',place:'M12 22S4 15 4 10a8 8 0 0116 0c0 5-8 12-8 12ZM12 7a3 3 0 100 6 3 3 0 000-6Z'};
  const line=(icon,label)=>label?'<span class="event-line"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+symbols[icon]+'"/></svg>'+esc(label)+'</span>':'';
  const date=item.starts_at?dateString(item.starts_at):'';
  return '<button type="button" class="hub-dashboard-row" data-hub="events" data-item="'+esc(item.id)+'">'+
   '<strong>'+esc(item.title)+'</strong><span class="event-flags">'+eventBadges(item)+(item.response==='going'?'<span>Going</span>':'')+'</span>'+
   '<span class="event-times">'+line('date',date)+line('time',timeRange(item))+line('place',item.location||modes[item.mode])+'</span>'+
   '<span class="view-event">View event</span>'+
   (item.summary?'<span class="event-intro">'+esc(item.summary)+'</span>':'')+'</button>';
 }

 function renderApplicationCount(){
  const badge=$('hubPendingApplications'),card=badge.closest('button');
  const count=authenticated()&&canDo('members')?dashboard?.pendingApplicationCount:0;
  const visible=Number.isSafeInteger(count)&&count>0;
  const text=visible?String(count):'';
  if(badge.textContent===text)return;
  badge.hidden=!visible;
  badge.textContent=text;
  if(visible){
   const label=count+' pending '+(count===1?'application':'applications');
   badge.title=label;
   card.setAttribute('aria-label','Membership applications, '+label+'. Review new applicants.');
  }else{
   badge.removeAttribute('title');
   card.removeAttribute('aria-label');
  }
 }
 function renderDashboard() {
  renderApplicationCount();
  if (!authenticated()) return;
  const zone=displayZone(),now=new Date();
  $('homeDate').textContent=new Intl.DateTimeFormat('en-US',{weekday:'short',month:'short',day:'numeric',year:'numeric',timeZone:zone}).format(now);
  const hour=Number(new Intl.DateTimeFormat('en-US',{hour:'numeric',hourCycle:'h23',timeZone:zone}).format(now));
  const name=state.personName?.trim().split(/\s+/)[0];
  const welcome='Good '+(hour<12?'morning':hour<18?'afternoon':'evening')+(name?', '+name:'')+'!';
  if($('hubWelcome').textContent!==welcome)$('hubWelcome').textContent=welcome;
  const assigned=[...tasksFor(state.personId,'current'),...tasksFor(state.personId,'future')];
  const ranked=[];
  let next=null;
  const compare=(a,b)=>a.deadline-b.deadline||Number(a.task.status==='future')-Number(b.task.status==='future');
  for (const task of assigned) {
   const deadline=Date.parse(task.due_at||task.due_date||task.repeat_at);
   const entry={task,deadline:Number.isFinite(deadline)?deadline:Infinity};
   if(task.status==='current'&&!task.blocked_at&&task.response_status!=='cant_do'&&(!next||entry.deadline<next.deadline))next=entry;
   let index=ranked.findIndex(other=>compare(entry,other)<0);
   if(index<0)index=ranked.length;
   if(index>=3)continue;
   ranked.splice(index,0,entry);
   if(ranked.length>3)ranked.pop();
  }
  const late=overdueAt(),today=dateString(now.toISOString());
  const html = ranked.map(({task})=>{
   const due=task.due_at||task.due_date;
   const label=late(task)?'Overdue':due&&dateString(due)===today?'Due today':due?'Due '+dateString(due):assignmentCaption(task);
   const overdue=late(task),recurring=Boolean(task.repeat_days);
   const path=overdue?'<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 3h.01"/>':recurring?'<path d="m17 2 4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4m14-1v2a3 3 0 0 1-3 3H3"/>':'<rect x="8" y="3" width="8" height="4" rx="1"/><path d="M16 5h2a2 2 0 0 1 2 2v13a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a2 2 0 0 1 2-2h2m2 7h6m-6 4h6M7 12h.01M7 16h.01"/>';
   const icon='<svg class="assignment-status-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+path+'</svg>';
   return dashboardRow('task',task.title,task.id,recurring?label+' · Recurring':label,'',overdue,icon);
  }).join('');
  cardList($('hubAssignments'),html,overviewLoaded?'You have no open assignments.':'Loading assignments…');
  const orgAlerts=$('hubOrgAlerts'),orgAlertsList=$('hubOrgAlertsList');
  if(orgAlerts&&orgAlertsList){
   const issues=(dashboard?.attention||[]).map(issue=>issue.event?
    dashboardRow('events',issue.message,issue.event,'Manage staffing'):
    '<div class="hub-dashboard-row hub-org-alert-row"><span>'+esc(issue.message)+'</span></div>').join('');
   orgAlerts.hidden=!issues;
   if(issues)orgAlertsList.innerHTML=issues;else orgAlertsList.replaceChildren();
  }
  nextAssignment=next?.task??null;
  renderDashboardPriority();
  if (!dashboard) return;
  $('hubGettingStarted').classList.toggle('hidden',!dashboard.onboarding);
  const progress=dashboard.onboarding?setupProgress(dashboard.onboardingCompleted??0):'';
  if($('hubDashboardSetupCount').textContent!==progress)$('hubDashboardSetupCount').textContent=progress;
  $('hubDashboardSetupProgress').value=dashboard.onboardingCompleted??0;
  cardList($('hubEvents'),featuredEvent(dashboard.events[0]),'No upcoming events are scheduled.');
  updateEventUrgency($('hubEvents'));
  cardList($('hubVolunteer'),dashboard.opportunities.slice(0,3).map(item=>dashboardRow('opportunities',item.title,item.id,
   (labels[item.response] || opportunityDeadline(item.deadline))+' · '+modes[item.mode])).join(''),'No opportunities are listed right now.');
 }

 async function refreshDashboard(force=false) {
  if (!authenticated() || document.visibilityState==='hidden' || (dashboardPending && !force)) return;
  const version = sessionVersion;
  dashboardCheckedAt=Date.now();
  const pending = request('dashboard');
  dashboardPending = pending;
  try {
   const result = await pending;
   if (version!==sessionVersion || dashboardPending!==pending) return;
   if(result.nextEvent&&result.events[0]?.id===result.nextEvent.id)Object.assign(result.events[0],result.nextEvent);
   dashboard = result;
   renderDashboard();
   if(result.recap&&location.pathname==='/'&&!location.hash&&!document.querySelector('dialog[open]'))showRecap(result.recap,true);
  } catch {
   if (version===sessionVersion && !dashboard) {
    if(dashboardPending===pending)for (const id of ['hubEvents','hubVolunteer']) cardList($(id),'','Use the section link to try again.');
   }
  } finally { if (dashboardPending===pending) dashboardPending=null; }
 }

 function onRender() {
  if (!authenticated()) return;
  renderDashboard();
  if (dashboardPerson!==String(state.personId)) {
   dashboardPerson = String(state.personId);
   void refreshDashboard();
  }
  void openHash();
 }

 function fresh(token,version) {
  return token===revision && version===sessionVersion && dialog.open && authenticated();
 }

 async function open(section,id='',preserve=false,expandForm=false,registration=false) {
  if (!authenticated() || !Object.hasOwn(renderers,section)) return;
  if(section==='applications'&&!canDo('members'))return;
  if(section==='roster'&&!canAccessRoster())return;
  closeLocationSearch();
  if (!preserve) { month=null; past=false; }
  view=section;focused=id;data=null;
  const token=++revision,version=sessionVersion;
  toggleAccountMenu(false);
  content.innerHTML=section==='diagnostics'?diagnosticsActions():section==='applications'?applicationControls():'';$('hubDialogTitle').textContent=portalPages[section];
  status('Loading…');
  showPortalPage(dialog,section,id&&['events','opportunities'].includes(section)?'#'+(registration?'event-registration':section==='events'?'event':'opportunity')+'-'+id:'');
  if(section==='applications'&&(!restoringInitialRoute||!dashboard&&!dashboardPending))void refreshDashboard(true);
  try {
   const target = section==='onboarding'?'profile':section==='applications'?'portal-applications':section;
   const dateOnly = ms => new Date(ms).toISOString().slice(0,10);
   const next=month&&adjacentMonth(month,1);
   const range = month ? '?start='+dateOnly(+month-(month.getUTCDay()+1)*86400000)+'&end='+dateOnly(+next+((7-next.getUTCDay())%7+1)*86400000) : '';
   const path = target==='resources' ? 'resources?scope='+resources.scope :
    id ? target+'/'+id : target+(range || (past?'?past=1&archived=1':''));
   // Load account display preferences alongside the page so deep links never
   // render timestamps or new editors in the wrong time zone.
   const [result] = await Promise.all([request(path),['socials','rules','offers'].includes(section)?null:loadAccountSettings()]);
   if (!fresh(token,version)) return;
   data=result;
   renderView();
   if(expandForm&&(section==='onboarding'||section==='opportunities'&&!focused)){
    const preferences=content.querySelector(section==='onboarding'?'form[data-hub-form="onboarding"]':'.hub-submissions')?.closest('details');
    if(preferences){
     preferences.open=true;
     preferences.querySelector('summary')?.focus({preventScroll:true});
     preferences.scrollIntoView?.({block:'nearest'});
    }
   }
   status('');
   if(registration&&data.canManage&&data.item){
    await openRegistration(data.item.id);
    return token;
   }
   if(registration)showPortalPage(dialog,section,'#event-'+id,true);
   if (focused) {
    const row=$('hub-item-'+focused);
    const editor=section==='events'&&expandForm?row?.querySelector('.hub-edit-event'):null;
    if(editor)editor.open=true;
    const focusTarget=editor?.querySelector('summary')||row;
    focusTarget?.focus();focusTarget?.scrollIntoView?.({block:'nearest'});
   }
  } catch (error) {
   if(fresh(token,version)){
    status(error.message);
    const retry=button('retry-page','Retry','',registration?'registration':expandForm?'expand':'');
    content.innerHTML=section==='diagnostics'?diagnosticsActions(retry):retry;
   }
  }
  return token;
 }

 function adjacentMonth(date,delta) {
  return new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+delta,1));
 }

 function clockChoice(date, wallTime) {
  if (!date) return 'earlier';
  const instant=+new Date(date), previous=instant-86400000;
  const current=wallTime(instant);
  const currentWall=Date.parse(current+'Z'), previousWall=Date.parse(wallTime(previous)+'Z');
  const earlier=currentWall-(previousWall-previous);
  return earlier<instant && wallTime(earlier)===current ? 'later' : 'earlier';
 }

 function localTimeCandidates(value,timeZone) {
  if(!value||!timeZone)return [];
  const reference=Date.parse(value+'Z');
  if(!Number.isFinite(reference))return [];
  const formatter=zoneFormatter(timeZone);
  const wallTime=instant=>zoneWallTime(formatter,instant);
  const offsets=new Set([-86400000,86400000].map(delta=>{
   const sample=reference+delta;
   return Date.parse(wallTime(sample)+'Z')-sample;
  }));
  return [...offsets].map(offset=>reference-offset).filter(candidate=>wallTime(candidate)===value).sort((a,b)=>a-b);
 }

 function occurrenceControl(name,label,value='earlier',initialValue='',timeZone='UTC') {
  return '<label class="hub-occurrence hidden" data-occurrence-for="'+name+'">'+esc(label)+
   '<select name="'+name+'" data-initial-value="'+esc(initialValue)+'" data-initial-zone="'+esc(timeZone)+
   '" data-initial-occurrence="'+value+'"><option value="earlier"'+(value==='earlier'?' selected':'')+
   '>First occurrence</option><option value="later"'+(value==='later'?' selected':'')+
   '>Second occurrence</option></select></label>';
 }

 function activityTime(element,name,property='value') {
  const date=element.elements.namedItem(name)?.[property]||(name==='ends'?element.elements.namedItem('starts')?.[property]:'')||'';
  const time=element.elements.namedItem(name+'_time');
  return time?(date&&time[property]?date+'T'+time[property]:''):date;
 }

 function syncEndRequirements(element) {
  const {ends,ends_time:time}=element.elements;
  if(!time)return;
  time.required=Boolean(ends.value||ends.validity.badInput);
 }

 function syncOccurrenceControls(element) {
  const zoneField=element.elements.namedItem('time_zone');
  if(!zoneField)return;
  const timeZone=zoneField.value;
  const fields=element.elements.namedItem('starts')?
   [['starts','occurrence'],['ends','end_occurrence']]:
   [[element.elements.namedItem('deadline')?'deadline':'closes','occurrence']];
  for(const [fieldName,occurrenceName] of fields){
   const field=element.elements.namedItem(fieldName),select=element.elements.namedItem(occurrenceName);
   const control=element.querySelector('[data-occurrence-for="'+occurrenceName+'"]');
   if(!field||!select||!control)continue;
   const value=activityTime(element,fieldName);
   if(select.dataset.lastValue===value&&select.dataset.lastZone===timeZone)continue;
   const matches=localTimeCandidates(value,timeZone);
   const unchanged=value===select.dataset.initialValue&&timeZone===select.dataset.initialZone;
   select.value=matches.length>1&&unchanged?select.dataset.initialOccurrence||'earlier':'earlier';
   control.classList.toggle('hidden',matches.length<2);
   select.dataset.lastValue=value;select.dataset.lastZone=timeZone;
  }
 }

 function activityEditor(item) {
  const event=view==='events', timeZone=item?.time_zone || displayZone();
  const formatter=zoneFormatter(timeZone);
  const wallTime=date=>date?zoneWallTime(formatter,+new Date(date)):'';
  const startValue=item?.starts_at?wallTime(item.starts_at):'';
  const endValue=item?.ends_at?wallTime(item.ends_at):'';
  const deadlineValue=item?.deadline?wallTime(item.deadline):'';
  const startOccurrence=clockChoice(item?.starts_at || item?.deadline,wallTime);
  const endOccurrence=clockChoice(item?.ends_at,wallTime);
  const when=event?
   input('starts','Start date',startValue.slice(0,10),'type="date" required')+
   input('starts_time','Start time',startValue.slice(11),'type="time" required')+
   input('ends','End date (optional)',endValue.slice(0,10),'type="date"')+
   input('ends_time','End time (optional)',endValue.slice(11),'type="time"'):
   input('deadline','Signup deadline (optional)',deadlineValue,'type="datetime-local"');
  const options=zoneOptions(timeZone,item?.starts_at || item?.deadline)+
   input('capacity','Maximum participants (optional)',item?.capacity??'','type="number" min="1" max="10000"')+
   (event?input('staff_required','Minimum staff (optional)',item?.staff_required??'','type="number" min="1" max="10000"'):'')+
   occurrenceControl('occurrence',event?'Repeated start time':'Repeated deadline time',startOccurrence,event?startValue:deadlineValue,timeZone)+
   (event?occurrenceControl('end_occurrence','Repeated end time',endOccurrence,endValue,timeZone):
    '<div class="hub-opportunity-options">'+check('approval_required','Review volunteer signups before confirming',item?.approval_required)+
    check('make_assignment','Create a personal assignment when a signup is confirmed',item?.make_assignment)+'</div>');
  return form('activity',input('title','Title',item?.title,'maxlength="180" required')+
   textarea('description','Description',item?.description,3000,true)+'<div class="hub-fields">'+
   select('audience','Who can see this in the portal?',audience,item?.audience)+select('mode','How to take part',modes,item?.mode)+
   (event?locationInput(item?.location):input('location','Location',item?.location,'maxlength="300"'))+
   input('meeting_url',event?'Meeting link (optional)':'Meeting link',item?.meeting_url,'type="text" inputmode="url" autocomplete="url" autocapitalize="none" spellcheck="false" maxlength="2000"')+
   when+'</div>'+(event?select('event_tag','Event tag',eventTags,item?.event_tag||'')+
    check('published','Publish on the public website and calendar',item?.published??true)+
    '<p data-public-event-warning class="muted hub-tools-description">The title, description, location, date and selected photo will be public. Meeting links are excluded from public listings.</p>'+
    details('Event photo (optional)',photoEditor(item),false,'hub-event-photo'):'')+details(event?'Time zone & participant limit':'Time zone, participant limit & signup options',options,false,'hub-activity-settings')+
   (item?hidden('revision',item.revision):'')+'<p class="error hub-form-error" role="alert"></p>',
   item?'Save changes':event?'Create event':data.canManage?'Post opportunity':'Submit for approval',item?.id);
 }
 function showRecap(item,automatic=false) {
  if(recapDialog.open)return;
  recapDialog.innerHTML='<div class="dialog-heading"><h2>Event recap</h2><button type="button" class="close" data-recap-close'+(automatic?' data-recap-skip':'')+' aria-label="'+(automatic?'Dismiss recap reminder':'Close recap')+'"><svg class="close-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="m7 7 10 10 M17 7 7 17"/></svg></button></div><p><strong>'+esc(item.title)+'</strong></p>'+
   '<p class="muted">Briefly describe what happened and use a photo taken at the event, not its promotional image. Public event recaps appear on the website.</p>'+
   form('recap','<label for="recapDescription">Recap description</label><div class="hub-recap-description">'+
    '<textarea id="recapDescription" name="description" maxlength="120" rows="3" required aria-describedby="recapCount">'+esc(item.recap_description)+'</textarea>'+
    '<output id="recapCount" for="recapDescription" class="hub-character-count" data-recap-count aria-live="off"></output></div>'+
    photoEditor({id:item.id,has_photo:item.has_recap_photo},true)+hidden('revision',item.revision)+
    '<p class="error hub-form-error" role="alert"></p>','Save recap',item.id,
   '<button type="button" class="small-btn" data-recap-snooze>Remind me in an hour</button>');
  updateRecapCount();
  recapDialog.showModal();
 }
 async function saveRecap(element,action="save") {
  if(!recapDialog.open||!element?.isConnected||element.dataset.saving)return;
  element.dataset.saving='true';
  const id=element.dataset.item,version=sessionVersion;
  const error=element.querySelector('.hub-form-error');
  const restore=temporarilyDisable(recapDialog.querySelectorAll('button'));
  error.textContent='';
  try{
   const body=action==="snooze"?{snooze:true}:action==="skip"?{skip:true}:{description:element.elements.description.value,revision:Number(element.elements.revision.value)};
   if(action==="save")applyPhoto(element,body);
   await request('events/'+id+'/recap','PATCH',body);
   if(version!==sessionVersion||!element.isConnected||!recapDialog.open)return;
   recapDialog.close();
   if(view==='events'&&dialog.open&&action==="save"&&(!focused||focused===id))await open('events',focused,true);
   void refreshDashboard(true);
  }catch(e){if(element.isConnected)error.textContent=e.message;}
  finally{delete element.dataset.saving;restore();}
 }
 function applyPhoto(element,body) {
  const photo=photoSelections.get(element);
  if(photo?.pending)throw Error('Wait for the photo to finish preparing.');
  if(photo?.error)throw Error(photo.error);
  if(photo?.data!==undefined)body.photo_data=photo.data;
 }
 function updateRecapCount(){
  const field=recapDialog.querySelector('textarea[name="description"]');
  if(field)recapDialog.querySelector('[data-recap-count]').textContent=field.value.length+' / '+field.maxLength+' characters';
 }
 recapDialog.addEventListener('input',event=>{if(event.target.matches('textarea[name="description"]'))updateRecapCount();});
 recapDialog.addEventListener('submit',event=>{
  event.preventDefault();void saveRecap(event.target);
 });
 recapDialog.addEventListener('click',event=>{
  if(event.target.closest('[data-recap-skip]'))void saveRecap(recapDialog.querySelector('form'),'skip');
  else if(event.target.closest('[data-recap-close]'))recapDialog.close();
  else if(event.target.closest('[data-recap-snooze]'))void saveRecap(recapDialog.querySelector('form'),'snooze');
 });
 recapDialog.addEventListener('cancel',event=>{
  event.preventDefault();
  const close=recapDialog.querySelector('[data-recap-close]');
  if(!close||close.disabled)return;
  if(close.hasAttribute('data-recap-skip'))void saveRecap(recapDialog.querySelector('form'),'snooze');
  else recapDialog.close();
 });
 recapDialog.addEventListener('close',()=>{if(!recapDialog.open)recapDialog.replaceChildren();});
 function photoEditor(item,recap=false) {
  const existing=recap&&item?.has_photo&&validId(String(item.id))?'/api/hub/events/'+encodeURIComponent(item.id)+'/recap-photo':'';
  return '<div class="hub-event-photo-editor"><p class="muted">Public event photos appear on the website. Only select photos approved for public use. If no photo is selected, a placeholder will be used.</p>'+
   '<div class="hub-photo-status-row"><p data-photo-status role="status">'+(item?.has_photo?'Existing photo selected.':'')+'</p>'+
   '<button type="button" class="text-btn hub-photo-remove" data-photo-remove aria-label="Remove photo" title="Remove photo"'+(item?.has_photo?'':' hidden')+'>'+controlIcon('remove')+'</button></div>'+
   (recap?'<img class="hub-photo-preview" data-photo-preview alt="Selected event photo"'+(existing?' src="'+existing+'"':' hidden')+'>':'')+
   '<label>Upload photo<input type="file" data-photo-upload accept="image/jpeg,image/png,image/webp,image/gif"></label>'+
   '<details class="hub-details" data-photo-resources><summary>Choose from shared Resources</summary><div data-photo-list></div></details></div>';
 }
 const photoSelections=new WeakMap();
 const maxPhotoBytes=40*1024*1024;
 const photoMime=/^image\/(jpeg|png|webp|gif)$/;
 const invalidPhoto='Choose a JPEG, PNG, WebP or GIF image up to 40 MB.';
 async function encodeEventPhoto(blob) {
  if(!blob || blob.size>maxPhotoBytes || !photoMime.test(blob.type))throw Error(invalidPhoto);
  const image=await createImageBitmap(blob);
  try{
   const ratio=Math.min(1,1000/Math.max(image.width,image.height));
   const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.width*ratio));canvas.height=Math.max(1,Math.round(image.height*ratio));
   const context=canvas.getContext('2d');context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0,canvas.width,canvas.height);
   for(const quality of [.85,.7,.5,.3]){
    const data=canvas.toDataURL('image/jpeg',quality).split(',')[1];
    if(data&&data.length<=400000)return data;
   }
   throw Error('Photo could not be reduced to the upload limit.');
  }finally{image.close();}
 }
 function syncPhotoHighlight(form){
  const selected=photoSelections.get(form)?.resourceId;
  for(const row of form.querySelectorAll('[data-photo-resource]'))row.setAttribute('aria-pressed',String(row.dataset.photoResource===selected));
 }
 function setPhotoPreview(form,src=''){
  const preview=form.querySelector('[data-photo-preview]');
  if(!preview)return;
  preview.hidden=!src;
  if(src)preview.src=src;else preview.removeAttribute('src');
 }
 function beginPhotoSelection(form,text,resourceId){
  const selection={pending:true,resourceId};photoSelections.set(form,selection);
  setPhotoPreview(form);
  syncPhotoHighlight(form);
  form.querySelector('[data-photo-remove]').hidden=false;
  form.querySelector('[data-photo-status]').textContent=text;
  return selection;
 }
 async function chooseEventPhoto(form,blob,label,selection=beginPhotoSelection(form,'Preparing photo…')) {
  const message=form.querySelector('[data-photo-status]');
  try{
   const data=await encodeEventPhoto(blob);
   if(photoSelections.get(form)!==selection||!form.isConnected)return;
   selection.data=data;
   setPhotoPreview(form,'data:image/jpeg;base64,'+data);
   message.textContent=label+' selected.';
  }catch(error){
   if(photoSelections.get(form)===selection&&form.isConnected){selection.error=error.message;delete selection.resourceId;syncPhotoHighlight(form);message.textContent=error.message;}
  }finally{delete selection.pending;}
 }
 async function showPhotoResources(panel,folder='',page=''){
  const list=panel.querySelector('[data-photo-list]');
  const token=String((Number(list.dataset.load)||0)+1);list.dataset.load=token;
  list.dataset.folder=folder;list.dataset.page=page;delete list.dataset.retry;
  list.textContent='Loading shared Resources…';
  try{
   const query=new URLSearchParams({scope:'member'});
   if(folder)query.set('folder',folder);if(page)query.set('pageToken',page);
   const result=await (!folder&&!page?getMemberResources():api('/api/resources?'+query));
   if(!list.isConnected||list.dataset.load!==token)return;
   if(!result.configured){list.textContent='Shared Resources are unavailable.';list.dataset.retry='true';return;}
   const folders=[],photos=[];
   for(const file of result.files){
    if(file.mimeType==='application/vnd.google-apps.folder')folders.push(file);
    else if(photoMime.test(file.mimeType))photos.push(file);
   }
   const path=result.path?.length?result.path:[{id:'',name:'Resources'},...(folder?[{id:folder,name:'Folder'}]:[])];
   const nav=el('nav',{className:'resources-path'});
   nav.setAttribute('aria-label','Photo directory');
   renderResourceBreadcrumb(nav,path,'Shared Resources',{photo:true});
   const row=(file,isFolder)=>'<button type="button" class="hub-photo-file" '+(isFolder?'data-photo-folder':'data-photo-resource')+'="'+esc(file.id)+'"'+(!isFolder?' aria-pressed="false"':'')+' aria-label="'+(isFolder?'Open folder: ':'Select photo: ')+esc(file.name)+'">'+
    (!isFolder?'<span class="hub-photo-thumbnail">':'')+'<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">'+
    (isFolder?'<path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>':
     '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>')+
    '</svg>'+(!isFolder?'<img src="/api/resources/'+encodeURIComponent(file.id)+'/thumbnail?scope=member" alt="" loading="lazy" decoding="async"'+(file.mimeType==='image/gif'?'':' data-original-preview')+'></span>':'')+'<span>'+esc(file.name)+'</span><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="m9 18 6-6-6-6"/></svg></button>';
   list.innerHTML=
    (folders.length||photos.length?'<div class="hub-photo-directory">'+folders.map(file=>row(file,true)).join('')+photos.map(file=>row(file,false)).join('')+'</div>':
     '<p class="portal-empty-state">No compatible photos here.</p>')+
    (page?'<button type="button" class="text-btn" data-photo-folder="'+esc(folder)+'">First page</button>':'')+
    (result.nextPageToken?'<button type="button" class="text-btn" data-photo-folder="'+esc(folder)+'" data-photo-page="'+esc(result.nextPageToken)+'">Next page</button>':'');
   list.prepend(nav);
   syncPhotoHighlight(panel.closest('form'));
  }catch(error){if(list.isConnected&&list.dataset.load===token){list.textContent=error.message;list.dataset.retry='true';}}
 }
 for(const root of [content,recapDialog]){
 root.addEventListener('error',event=>{
  const img=event.target;
  if(img.matches?.('.hub-photo-thumbnail img')){
   if(!img.hasAttribute('data-original-preview')||!retryImagePreview(img))img.remove();
  }else if(img.matches?.('[data-photo-preview]'))img.hidden=true;
 },true);
 root.addEventListener('toggle',event=>{
  const panel=event.target;
  if(!panel.matches('[data-photo-resources]')||!panel.open)return;
  const list=panel.querySelector('[data-photo-list]');
  if(!list.hasChildNodes()||list.dataset.retry)void showPhotoResources(panel,list.dataset.folder,list.dataset.page);
 },true);
 root.addEventListener('change',event=>{
  const field=event.target;
  if(field.matches('[data-photo-upload]')&&field.files[0])void chooseEventPhoto(field.form,field.files[0],field.files[0].name);
 });
 root.addEventListener('click',async event=>{
  const target=event.target.closest('[data-photo-remove],[data-photo-folder],[data-photo-resource]');
  if(!target||target.disabled)return;
  const form=target.form;
  if(target.hasAttribute('data-photo-remove')){
   photoSelections.set(form,{data:''});
   setPhotoPreview(form);
   syncPhotoHighlight(form);
   form.querySelector('[data-photo-upload]').value='';
   form.querySelector('[data-photo-status]').textContent='';
   target.hidden=true;
   form.querySelector('[data-photo-upload]').focus();
   return;
  }
  const panel=target.closest('[data-photo-resources]');
  if(target.hasAttribute('data-photo-folder'))return showPhotoResources(panel,target.dataset.photoFolder,target.dataset.photoPage||'');
  if(!resourcePattern.test(target.dataset.photoResource))return;
  target.disabled=true;
  form.querySelector('[data-photo-upload]').value='';
  const pending=beginPhotoSelection(form,'Loading shared photo…',target.dataset.photoResource);
  try{
   const response=await fetch('/api/resources/'+encodeURIComponent(target.dataset.photoResource)+'/file?scope=member',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(20000)});
   if(photoSelections.get(form)!==pending||!form.isConnected){await response.body?.cancel();return;}
   if(!response.ok){await response.body?.cancel();throw Error('Could not read this shared photo.');}
   const mime=response.headers.get('content-type')?.split(';')[0]||'';
   if(!photoMime.test(mime)||Number(response.headers.get('content-length'))>maxPhotoBytes){
    await response.body?.cancel();throw Error(invalidPhoto);
   }
   const reader=response.body.getReader(),chunks=[];
   let bytes=0;
   try{
    while(true){
     const {done,value}=await reader.read();
     if(done)break;
     if(photoSelections.get(form)!==pending||!form.isConnected){await reader.cancel();return;}
     bytes+=value.byteLength;
     if(bytes>maxPhotoBytes){await reader.cancel();throw Error(invalidPhoto);}
     chunks.push(value);
    }
   }finally{reader.releaseLock();}
   const blob=new Blob(chunks,{type:mime});
   if(form.isConnected&&authenticated()&&photoSelections.get(form)===pending){
    form.querySelector('[data-photo-status]').textContent='Preparing photo…';
    await chooseEventPhoto(form,blob,target.textContent,pending);
   }
  }catch(error){if(form.isConnected&&photoSelections.get(form)===pending){photoSelections.set(form,{error:error.message});syncPhotoHighlight(form);form.querySelector('[data-photo-status]').textContent=error.message;}}
  finally{target.disabled=false;}
 });
 }
 function activities() {
  const event=view==='events';
  if (data.item) return button('back',event?'All events':'All opportunities','',view,'text-btn')+
   (data.item.restricted?'<article id="hub-item-'+esc(data.item.id)+'" tabindex="-1" class="hub-entry"><p class="hub-state">Approved</p><p>Your opportunity was approved, but it is shared with a different audience.</p></article>':activityCard(data.item,true));
  const items=data.items;
  const editor=(!event||data.canManage)?details(event?'Create an event':data.canManage?'Post an opportunity':'Submit an opportunity',
   (!event&&!data.canManage?'<p class="muted">Your opportunity will be reviewed before it appears to others.</p>':'')+activityEditor(null),false,'hub-centered-summary'):'';
  const submissions=!event&&!past&&data.submissions?.length?
   details((data.canManage?'Review submissions':'Your submissions')+' ('+data.submissions.length+(data.submissions.length===100?' shown':'')+')',
    data.submissions.map(item=>activityCard(item,false)).join(''),false,'hub-submissions'):'';
  const feedPath=event&&data.publicCalendar;
  const subscription=feedPath?details('Subscribe to our public events',`
   <p class="muted">On a computer, copy the calendar URL and paste it into Google Calendar's From URL settings. It will then appear on your phone. Use the same URL to subscribe in Apple Calendar, Outlook, or another calendar app.</p>
   <label class="hub-feed-label">Calendar subscription URL
    <input id="hubCalendarUrl" type="url" readonly value="${esc(new URL(feedPath,location.origin).href)}">
   </label>
   <div class="hub-tools">${iconButton('copy-calendar','Copy calendar URL','copy')}
    <a class="small-btn" href="https://calendar.google.com/calendar/r/settings/addbyurl" target="_blank" rel="noopener noreferrer">Open Google Calendar</a>
    ${link(feedPath,'Download calendar file (.ics)')}
   </div>`,false,'hub-centered-summary'):'';
  const controls=event?
   viewButton('activity-list','Upcoming',!month&&!past)+viewButton('activity-calendar','Calendar',Boolean(month))+
   (data.canManage?viewButton('event-archive','Past & cancelled',past&&!month):'') :
   viewButton('activity-list','Open',!past)+viewButton('opportunity-past','Past',past);
  return '<div class="hub-tools hub-activity-views" role="group" aria-label="Views">'+controls+'</div>'+
   editor+submissions+(month?calendarView(items):items.map(item=>activityCard(item,false)).join('') ||
   empty(event?'There are no events in this view.':'There are no opportunities in this view.'))+subscription;
 }
 function calendarView(items) {
  const name=calendarMonthFormat.format(month);
  const start=month.getUTCDay(), count= new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth()+1,0)).getUTCDate();
  // Map local dates to day indices without assuming local days are 24 hours long.
  const dayIndex=instant=>{
   const {year,month:localMonth,day}=displayDateParts(new Date(instant));
   return (Date.UTC(year,localMonth-1,day)-month)/86400000;
  };
  const trailingCount=(7-(start+count)%7)%7;
  const byDay=Array.from({length:start+count+trailingCount},()=>[]), visibleItems=[];
  for(const item of items){
   const starts=+new Date(item.starts_at), first=dayIndex(starts);
   // An event ending exactly at midnight does not occupy the next day.
   const last=item.ends_at?dayIndex(Math.max(starts,+new Date(item.ends_at)-1)):first;
   const from=Math.max(-start,first), to=Math.min(count+trailingCount-1,last);
   if(from>to)continue;
   if(first<count&&last>=0)visibleItems.push(item);
   for(let i=from;i<=to;i++)byDay[i+start].push(item);
  }
  const days=byDay.map((matches,i)=>{
   const day=i-start, outside=day<0||day>=count;
   const date=new Date(Date.UTC(month.getUTCFullYear(),month.getUTCMonth(),day+1));
   const events=matches.map(item=>{
    const title=esc(item.title);
    return outside?`<span class="hub-cal-event hub-cal-event-preview" title="${title}"><span>${title}</span></span>`:
     `<button type="button" class="hub-cal-event" data-hub="events" data-item="${esc(item.id)}" title="${title}"><span>${title}</span></button>`;
   }).join('');
   return `<li class="hub-calendar-day${outside?' hub-calendar-outside':''}"><time datetime="${date.toISOString().slice(0,10)}" aria-label="${esc(calendarDateFormat.format(date))}">${date.getUTCDate()}</time>${events}</li>`;
  }).join('');
  return `<div class="hub-month-nav">${iconButton('month','Previous month','left','','-1')}<h3>${esc(name)}</h3>${iconButton('month','Next month','right','','1')}</div>
   <p class="muted">${esc(zoneLabel(displayZone(),month))}</p>
   <div class="hub-weekday" aria-hidden="true">${calendarWeekdays}</div><ol class="hub-calendar" aria-label="${esc(name)}">
    ${days}</ol>
   <div class="hub-calendar-list">${visibleItems.map(item=>activityCard(item,false)).join('') || empty('No events this month.')}</div>`;
 }

 function eventDateRange(start,end) {
  const startText=dateTimeString(start).replace(' · ', ', ');
  if(!end)return startText;
  const first=displayDateParts(new Date(start)),last=displayDateParts(new Date(end));
  const sameDay=first.year===last.year&&first.month===last.month&&first.day===last.day;
  const endText=sameDay?(preferredTimeFormatters||timeFormatters)[displaySettings.timeFormat].format(new Date(end)):dateTimeString(end).replace(' · ', ', ');
  return startText+' – '+endText;
 }
 function opportunityDeadline(deadline){return deadline?'Sign up by '+dateTimeString(deadline):'No signup deadline';}
 function activityCard(item,expanded) {
  const event=item.kind==='event', time=item.starts_at||item.deadline, now=Date.now(), pastStart=Date.parse(time)<=now;
  const archived=Boolean(item.archived_at), review=!event&&['pending','denied'].includes(item.review_status), closed=archived||review||item.can_respond===false||pastStart;
  const heading=expanded?esc(item.title):button(view,item.title,item.id,'','hub-item-link');
  const timeText=event?eventDateRange(time,item.ends_at):opportunityDeadline(time);
  const seats=review||item.capacity===null?'':Math.max(item.capacity-item.taken,0)+' places left';
  const responsePending=pendingEventResponses.has(item.id)?' aria-disabled="true"':'';
  const responses=closed?'':event?
   '<fieldset class="hub-event-response"><legend>RSVP</legend><div class="hub-tools hub-response-tools">'+
    ['going','maybe','declined'].map(response=>`<button type="button" class="${item.response===response?'primary':'small-btn'}"
     data-hub="rsvp" data-item="${esc(item.id)}" data-value="${response}" aria-pressed="${item.response===response}"${responsePending}>${labels[response]}</button>`).join('')+
    '</div><p class="error hub-rsvp-feedback" role="status"></p></fieldset>':
   ['pending','approved'].includes(item.response)?(item.task_id?'':button('signup','Withdraw',item.id,'withdrawn')):
   item.response==='denied'?'':button('signup',item.approval_required?'Request to join':'Sign up',item.id,'join','primary');
  const calendar=event&&expanded&&!archived?
   details('Add to calendar','<div class="hub-tools">'+calendarLinks('event',item.id)+'</div>',false,'hub-add-calendar'):'';
  const tools=event&&!expanded?'':responses+calendar;
  const expiredSubmission=review&&pastStart;
  const reviewTools=expanded&&data.canManage&&review&&item.review_status==='pending'?
   (expiredSubmission?'<p class="muted">The signup deadline has passed. Edit it before approving.</p>':'')+
   '<div class="hub-tools">'+(expiredSubmission?'':button('review-opportunity','Approve and publish',item.id,'approved','primary'))+
    button('review-opportunity','Decline',item.id,'denied')+'</div>'+
    details('Edit opportunity',activityEditor(item)):'';
  const manage=expanded&&data.canManage&&!review?
   details(event?'Manage event':'Manage opportunity',
    '<div class="hub-tools">'+(event?
     '<a class="small-btn" data-event-registration aria-controls="hubEventRegistration" href="/events#event-registration-'+esc(item.id)+'">Registration &amp; attendees</a>':
     '<button type="button" class="small-btn" data-hub="participants" data-item="'+esc(item.id)+'" aria-controls="hubParticipants" aria-expanded="false">Manage signups</button>')+
    (archived?'':button('archive',event?'Cancel event':'Archive opportunity',item.id))+'</div>'+
    (event?'<section id="hubEventRegistration" aria-labelledby="hubRegistrationHeading" hidden></section>':'<div id="hubParticipants" class="hidden"></div>'),false,event?'hub-manage-action':'')+
    (archived?'':details(event?'Edit event':'Edit opportunity',activityEditor(item),false,event?'hub-edit-event':'')):'';
  const edit=event&&data.canManage&&!archived&&!expanded?(
   `<button type="button" class="hub-event-edit-button" data-hub="edit-event" data-item="${esc(item.id)}" aria-label="Edit event: ${esc(item.title)}" title="Edit event"><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m16 3 5 5M4 15l12-12a2 2 0 0 1 3 0l2 2a2 2 0 0 1 0 3L9 20l-6 1z"/></svg></button>`):'';
  return '<article id="hub-item-'+esc(item.id)+'" tabindex="-1" class="hub-entry'+(expanded?' hub-highlight':'')+'">'+
   '<h3'+(event?' class="hub-event-title-row"':'')+'>'+ (event?'<span class="hub-event-title">'+heading+'</span>'+eventBadges(item)+edit:heading)+'</h3><p class="muted">'+esc(timeText)+' · '+esc(modes[item.mode])+(seats?' · '+esc(seats):'')+'</p>'+
   (archived?'<p class="hub-state">'+(event?'Cancelled':'Archived')+'</p>':'')+
   (!event&&item.creator_name?'<p class="muted">'+(review?'Submitted by ':'Posted by ')+esc(item.creator_name)+'</p>':'')+
   (review?'<p class="hub-state">'+(item.review_status==='pending'?'Pending approval':'Declined')+'</p>':'')+
   (item.response?'<p class="hub-state">Your response: '+esc(labels[item.response])+'</p>':'')+
   (!expanded&&event&&item.location?'<p class="muted">'+esc(item.location)+'</p>':'')+
   (expanded?'<p class="hub-copy">'+esc(item.description)+'</p>'+(item.location?'<p>'+esc(item.location)+'</p>':'')+
    '<p class="muted">Organizer time zone: '+esc(zoneLabel(item.time_zone,time))+'</p>'+
    (event&&!archived&&item.mode!=='in_person'&&!item.meeting_url&&Date.parse(item.ends_at||item.starts_at)>now?'<p class="muted">Meeting link not available yet.</p>':'')+
    (review?'<dl class="hub-review-summary"><dt>Audience</dt><dd>'+esc(audience[item.audience])+'</dd>'+
     '<dt>Capacity</dt><dd>'+esc(item.capacity??'Unlimited')+'</dd><dt>Signups</dt><dd>'+
     (item.approval_required?'Require approval':'Automatically confirmed')+'</dd><dt>Personal assignment</dt><dd>'+
     (item.make_assignment?'Created on confirmation':'Not created')+'</dd></dl>':''): '')+
   (expanded||tools?'<div class="hub-event-actions">'+(expanded&&item.meeting_url&&!archived?link(item.meeting_url,review?'Meeting link':'Join online'):'')+tools+
    (expanded&&item.task_id?button('task','Open assignment',item.task_id):'')+'</div>':'')+
   (event&&!archived&&data.canManage&&Date.parse(item.ends_at||item.starts_at)<=now?
    '<div class="hub-tools">'+button('event-recap',item.recap_description?'Edit event recap':'Add event recap',item.id)+'</div>':'')+
   reviewTools+manage+'</article>';
 }

 async function saveEventResponse(id,response,trigger){
  const group=trigger.closest('.hub-event-response');
  if(!group||pendingEventResponses.has(id))return;
  const version=sessionVersion;
  const controls=()=>$('hub-item-'+id)?.querySelector('.hub-event-response');
  const currentDetail=()=>version===sessionVersion&&dialog.open&&view==='events'&&focused===id;
  pendingEventResponses.add(id);
  for(const button of group.querySelectorAll('button'))button.setAttribute('aria-disabled','true');
  group.querySelector('.hub-rsvp-feedback').textContent='';
  try{
   await request('events/'+id+'/response','POST',{response});
   if(version!==sessionVersion)return;
   void refreshDashboard(true);
   if(!currentDetail())return;
   const restoreFocus=document.activeElement===trigger||document.activeElement===document.body;
   const opening=open('events',id,true);
   const opened=revision;
   await opening;
   if(restoreFocus&&fresh(opened,version)&&document.activeElement===$('hub-item-'+id))
    controls()?.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
  }catch(error){
   const feedback=currentDetail()&&controls()?.querySelector('.hub-rsvp-feedback');
   if(feedback)feedback.textContent=error.message;
  }finally{
   if(version===sessionVersion){
    pendingEventResponses.delete(id);
    for(const button of controls()?.querySelectorAll('button')??[])button.removeAttribute('aria-disabled');
   }
  }
 }
 function calendarLinks(kind,id) {
  const endpoint=apiRoot+'calendar/'+kind+'/'+id;
  return link(endpoint+'?format=google','Add to Google Calendar')+link(endpoint,'Download calendar file (.ics)');
 }

 async function openTask(id) {
  if (!validId(id)) return;
  taskJumpRevision++;
  const version=sessionVersion, token=++taskRevision;
  $('hubAssignmentTitle').textContent='Assignment';
  $('hubAssignmentContent').textContent='Loading…';
  if (!taskDialog.open) taskDialog.showModal();
  try {
   const {task}=await api('/api/tasks/'+id+'/detail');
   if (version!==sessionVersion || token!==taskRevision || !taskDialog.open) return;
   $('hubAssignmentTitle').textContent=task.title;
   const due=task.due_at||task.due_date;
   $('hubAssignmentContent').innerHTML=`<div class="hub-entry hub-highlight"><p class="muted">${esc(task.owner)} · ${esc(task.status)}</p>
    <p class="hub-copy">${esc(task.notes)}</p>${taskDocument(task)}${due?'<p>Due '+esc(task.due_at?dateTimeString(due):dateString(due))+'</p>':''}</div>
    <div class="hub-tools">${due&&same(task.person_id,state.personId)?calendarLinks('task',id):''}
    ${task.status!=='completed'?button('task-workspace','Go to assignment',id,task.status):''}</div>`;
  } catch(error) { if (version===sessionVersion && token===taskRevision) $('hubAssignmentContent').textContent=error.message; }
 }
 let taskRevision=0;

 async function goToAssignment(id,target={},token=++taskJumpRevision) {
  if (!validId(id)) return;
  if (target.status===null) throw Error('This assignment is unavailable.');
  const version=sessionVersion;
  navigatePortal('tasks',null,'#task-'+id);
  const navigation=portalNavigationRevision;
  const current=()=>version===sessionVersion&&token===taskJumpRevision&&navigation===portalNavigationRevision&&authenticated();
  const activeTask=()=>state.tasks.find(task=>same(task.id,id)&&(task.status==='current'||task.status==='future'));
  const cached=()=>{
   const task=target.status==='completed'?archivedTask(id):activeTask()||(!target.status&&archivedTask(id));
   return task&&(!target.status||task.status===target.status)&&(!target.personId||same(task.person_id,target.personId))?task:null;
  };
  if (taskDialog.open) taskDialog.close();
  let task=target.completedTask||cached();
  if (!task && target.status!=='completed' && inFlight.overview) {
   await inFlight.overview.catch(()=>{});
   if (!current()) return;
   task=cached();
  }
  if (!task && (target.status==='current'||target.status==='future')) {
   await reload({background:true});
   if (!current()) return;
   task=activeTask();
  }
  if (!task) {
   const {task:detail}=await api('/api/tasks/'+id+'/detail');
   if (!current()) return;
   if (detail.status==='completed') task=detail;
   else {
    if (!activeTask()) await (inFlight.overview||reload({background:true}));
    if (!current()) return;
    task=activeTask();
   }
  }
  if (!task) throw Error('This assignment is unavailable.');
  let row;
  if (task.status==='completed' && !overviewLoaded && inFlight.overview) {
   await inFlight.overview.catch(()=>{});
   if (!current()) return;
  }
  if (highlightedTaskId) $('assignment-'+highlightedTaskId)?.classList.remove('hub-highlight');
  highlightedTaskId=task.status==='completed'?null:id;
  if (task.status==='completed') row=showArchivedAssignment(task);
  else {
   row=$('assignment-'+id);
   if (!row) {
    state.view=task.status;state.overdueOnly=false;state.upcomingOnly=false;
    state.mineOnly=same(task.person_id,state.personId);state.peopleFilter='all';memberAssignmentFilter=null;
    $('peopleSearch').value='';
    render();
    row=$('assignment-'+id);
   }
  }
  if (!row) throw Error('This assignment is unavailable.');
  if (task.status!=='completed')setPersonAssignmentsCollapsed(task.person_id,false);
  if (highlightedAssignment!==row) highlightedAssignment?.classList.remove('hub-highlight');
  highlightedAssignment=row;
  row.classList.add('hub-highlight');
  row.focus({preventScroll:true});
  row.scrollIntoView?.({block:'center'});
 }

 let participantLoad=0;
 const registrationDrafts=new Map();
 window.addEventListener('beforeunload',event=>{
  if(registrationDrafts.size){event.preventDefault();event.returnValue=true;}
 });
 async function openRegistration(id){
  const panel=$('hubEventRegistration');
  if(!panel||!data.canManage)return;
  const controls=panel.closest('details'),trigger=controls.querySelector('[data-event-registration]');
  controls.open=true;
  trigger.hidden=true;
  showPortalPage(dialog,'events','#event-registration-'+id);
  panel.hidden=false;
  panel.innerHTML='<div class="hub-registration-heading"><h4 id="hubRegistrationHeading" tabindex="-1">Registration &amp; attendees</h4><button class="small-btn" type="button" data-registration-close>Close</button></div>'+
   '<div data-registration-content><p class="muted" role="status">Loading registration…</p></div>';
  const heading=$('hubRegistrationHeading');
  heading.focus({preventScroll:true});
  panel.scrollIntoView?.({block:'nearest'});
  const token=revision,version=sessionVersion;
  const region=panel.querySelector('[data-registration-content]');
  const current=()=>fresh(token,version)&&region.isConnected&&!panel.hidden;
  const endpoint='events/'+id+'/registration';
  panel.querySelector('[data-registration-close]').onclick=()=>{
   panel.hidden=true;
   trigger.hidden=false;
   showPortalPage(dialog,'events','#event-'+id);
   trigger.focus();
  };
  try{
   const result=await request(endpoint);
   if(current())renderRegistration(region,id,endpoint,result,current);
  }catch(error){
   if(!current())return;
   region.innerHTML='<p class="error" role="alert">'+esc(error.message)+'</p><button type="button" class="small-btn">Retry</button>';
   region.querySelector('button').onclick=()=>openRegistration(id);
  }
 }
 function renderRegistration(region,id,endpoint,{settings,items,total,previous:previousPage,next},current){
  const {editable,timeZone}=settings;
  const wall=instant=>instant?zoneWallTime(zoneFormatter(timeZone),+new Date(instant)):'';
  const deadline=wall(settings.deadline);
  const occurrence=clockChoice(settings.deadline,wall);
  region.innerHTML=(settings.issues.length&&editable?'<aside class="hub-registration-notice"><strong>Guest registration is unavailable</strong><ul>'+
   settings.issues.map(issue=>'<li>'+esc(issue)+'</li>').join('')+'</ul></aside>':'')+
   '<div class="hub-registration-section"><h5>Guest registration</h5>'+
   (editable?'<form class="hub-form" data-registration-settings aria-label="Guest registration settings">'+
    '<p class="muted">Public events automatically accept guest registration.</p>'+
    check('required','Require registration',settings.required)+
    '<p class="muted" id="hubRegistrationTimeZone">Optional deadline. Registration otherwise closes at the event start. '+esc(zoneLabel(timeZone,settings.deadline||settings.startsAt))+'.</p>'+
    '<div class="hub-fields">'+input('deadline','Deadline date',deadline.slice(0,10),'type="date" aria-describedby="hubRegistrationTimeZone"')+
    input('deadline_time','Deadline time',deadline.slice(11),'type="time" aria-describedby="hubRegistrationTimeZone"')+
    occurrenceControl('occurrence','Repeated deadline time',occurrence,deadline,timeZone)+'</div>'+hidden('time_zone',timeZone)+
    '<div class="hub-tools"><button class="primary" type="submit">Save settings</button><button type="reset" class="small-btn" hidden>Discard changes</button></div>'+
    '<p class="muted" role="status"></p></form>':
    '<p class="muted">Registration settings can be edited for upcoming public events. '+(settings.enabled?'Guest registration was enabled.':'Guest registration is off.')+'</p>')+
   '<a class="small-btn" data-registration-public hidden>Open public registration</a></div>'+
   '<div class="hub-registration-section"><h5>Attendees</h5>'+
   '<form class="hub-form hub-registration-search" aria-label="Search attendees"><label>Search name or guest email<input type="search" name="q" maxlength="254"></label>'+
   '<button type="submit" class="small-btn">Search</button><a class="small-btn" href="/event-registration/'+esc(id)+'/manage/export">Export CSV</a></form>'+
   '<p class="muted" data-registration-status role="status"></p><div data-registration-roster aria-busy="false"></div>'+
   '<div class="hub-tools"><button class="small-btn" type="button" data-previous hidden>Previous</button><button class="small-btn" type="button" data-next hidden>Next</button></div></div>';
  const publicLink=region.querySelector('[data-registration-public]');
  const updateLink=url=>{publicLink.hidden=!url;if(url)publicLink.href=url;else publicLink.removeAttribute('href');};
  updateLink(settings.publicUrl);
  const element=region.querySelector('[data-registration-settings]');
  if(element){
   const fields=element.elements,feedback=element.querySelector('[role=status]'),save=element.querySelector('button[type=submit]');
   const discard=element.querySelector('button[type=reset]');
   const timeLabel=$('hubRegistrationTimeZone');
   const values=()=>({required:fields.required.checked,
    day:fields.deadline.value,time:fields.deadline_time.value,occurrence:fields.occurrence.value});
   let baseline={...values(),occurrence};
   const sync=()=>{
    fields.deadline.required=Boolean(fields.deadline_time.value||fields.deadline_time.validity.badInput);
    fields.deadline_time.required=Boolean(fields.deadline.value||fields.deadline.validity.badInput);
    syncOccurrenceControls(element);
    const local=activityTime(element,'deadline');
    timeLabel.textContent='Optional deadline. Registration otherwise closes at the event start. '+
     zoneLabel(timeZone,local||settings.startsAt,Boolean(local),fields.occurrence.value)+'.';
    const changed=JSON.stringify(values())!==JSON.stringify(baseline);
    save.disabled=discard.hidden=!changed;
    if(changed)registrationDrafts.set(id,values());else registrationDrafts.delete(id);
   };
   const setValues=value=>{
    fields.required.checked=value.required;
    fields.deadline.value=value.day;fields.deadline_time.value=value.time;
    syncOccurrenceControls(element);fields.occurrence.value=value.occurrence;
   };
   setValues(registrationDrafts.get(id)||baseline);
   sync();
   element.oninput=sync;
   element.onreset=event=>{
    event.preventDefault();setValues(baseline);sync();
    feedback.classList.remove('error');feedback.textContent='Changes discarded.';
    fields.required.focus();
   };
   element.onsubmit=async event=>{
    event.preventDefault();
    const saved=values();
    const restore=temporarilyDisable(element.querySelectorAll('input,select,button'));
    feedback.classList.remove('error');
    feedback.textContent='Saving…';
    try{
     const result=await request(endpoint,'PATCH',{required:saved.required,deadline:saved.day?saved.day+'T'+saved.time:'',occurrence:saved.occurrence});
     baseline=saved;
     registrationDrafts.delete(id);
     if(current()){updateLink(result.publicUrl);feedback.textContent='Registration settings saved.';}
    }catch(error){if(current()){feedback.classList.add('error');feedback.textContent=error.message;}}
    finally{restore();if(current())sync();}
   };
  }
  const search=region.querySelector('.hub-registration-search'),list=region.querySelector('[data-registration-roster]');
  const message=region.querySelector('[data-registration-status]'),previous=region.querySelector('[data-previous]'),following=region.querySelector('[data-next]');
  let offset=0,query='',previousOffset=previousPage??null,nextOffset=next,pending=false;
  function display(records){
   list.innerHTML=records.length?'<ul class="hub-roster-list hub-attendee-list" aria-label="Attendee roster">'+records.map(item=>{
    const guest=Boolean(item.guest),person=guest?item.guest:item.member_id;
    const canMark=settings.attendance&&(!guest||item.status==='going');
    const attendance=item.attended_at?'Attended':settings.attendance&&(item.status==='going'||!guest)?'Not marked':'';
    const label=guest?({going:'Confirmed',cancelled:'Cancelled',pending:'Awaiting verification'})[item.status]:labels[item.status];
    return '<li class="hub-roster-row"><div class="hub-roster-identity">'+avatarBadge(item.name)+
     '<div class="hub-roster-applicant-copy"><strong>'+esc(item.name)+'</strong><span class="hub-roster-applicant-email">'+
     (guest?'Guest'+(item.email?': '+esc(item.email):''):'Member')+'</span></div></div><div class="hub-roster-meta">'+
     '<span class="hub-event-badge">'+esc(label||item.status)+'</span>'+(attendance?'<span class="muted">'+attendance+'</span>':'')+
     (!guest&&settings.staffRequired&&item.status==='going'?'<button type="button" class="small-btn" data-attendee="'+esc(person)+'" data-staff="1" aria-pressed="'+Boolean(item.staff)+'" aria-label="Staff for '+esc(item.name)+'">'+(item.staff?'Remove from staff':'Confirm staff')+'</button>':'')+
     (canMark?'<button type="button" class="small-btn" data-attendee="'+esc(person)+'" data-guest="'+guest+'" aria-pressed="'+Boolean(item.attended_at)+
      '" aria-label="Attendance for '+esc(item.name)+'">'+(item.attended_at?'Remove attendance':'Mark attended')+'</button>':'')+'</div></li>';
   }).join('')+'</ul>':empty(query?'No attendees match this search.':'No responses or guest registrations yet.');
   previous.hidden=previousOffset===null;following.hidden=nextOffset===null;
   message.textContent='Showing '+(offset&&records.length?(offset+1)+'\u2013':'')+(records.length?Math.min(offset+records.length,total):0)+'/'+total+' '+(total===1?'attendee.':'attendees.');
  }
  async function load(page,term,focus=false){
   if(pending)return;
   pending=true;list.setAttribute('aria-busy','true');message.textContent='Loading attendees…';
   const restore=temporarilyDisable([previous,following,search.querySelector('button')]);
   try{
    const result=await request(endpoint+'?'+new URLSearchParams({q:term,offset:page}));
    if(!current())return;
    query=term;offset=page;total=result.total;previousOffset=result.previous;nextOffset=result.next;display(result.items);
    if(focus){list.tabIndex=-1;list.focus({preventScroll:true});}
    return true;
   }catch(error){if(current())message.textContent=error.message;}
   finally{pending=false;restore();list.setAttribute('aria-busy','false');}
  }
  display(items);
  search.onsubmit=event=>{event.preventDefault();void load(0,search.elements.q.value.trim());};
  previous.onclick=()=>load(previousOffset,query,true);
  following.onclick=()=>load(nextOffset,query,true);
  list.onclick=async event=>{
   const control=event.target.closest('[data-attendee]');
   if(!control||pending||control.disabled)return;
   const {attendee,guest}=control.dataset;
   const attended=control.getAttribute('aria-pressed')!=='true';
   const target=guest==='true'?endpoint+'/guests/'+attendee:'events/'+id+'/participants/'+attendee;
   const restore=temporarilyDisable([control]);
   try{
    await request(target,'PATCH',control.dataset.staff?{staff:attended}:{attended});
    if(current()&&await load(offset,query)&&current()){
     list.querySelector('[data-attendee="'+CSS.escape(attendee)+'"]')?.focus();
     message.textContent=control.dataset.staff?'Staffing updated.':attended?'Attendance recorded.':'Attendance removed.';
    }
   }catch(error){if(current())message.textContent=error.message;}
   finally{restore();}
  };
 }
 async function participants(id,initialButton) {
  const token=revision,version=sessionVersion,activeView=view;
  const panel=$('hubParticipants'),control=initialButton||content.querySelector('[data-hub="participants"]');
  if(!panel||!control)return;
  if(initialButton&&control.getAttribute('aria-expanded')==='true'){
   participantLoad++;
   control.setAttribute('aria-expanded','false');panel.classList.add('hidden');panel.replaceChildren();return;
  }
  if(!initialButton&&control.getAttribute('aria-expanded')!=='true')return;
  const load=++participantLoad;
  if(initialButton){control.setAttribute('aria-expanded','true');panel.classList.remove('hidden');panel.innerHTML=empty('Loading responses…');}
  const current=()=>load===participantLoad&&fresh(token,version)&&panel.isConnected;
  let items;
  try{({items}=await request(activeView+'/'+id+'/participants'));}
  catch(error){if(current()){if(initialButton){control.setAttribute('aria-expanded','false');panel.classList.add('hidden');panel.replaceChildren();}throw error;}return;}
  if(!current())return;
  control.setAttribute('aria-expanded','true');panel.classList.remove('hidden');
  const archived=Boolean(data?.item?.archived_at);
  panel.innerHTML=items.map(person=>{
   const key=id+'/'+person.person_id;
   const actions=archived?'':
    person.response==='pending'?button('decision','Approve',key,'approved')+button('decision','Decline',key,'denied'):
     person.response==='approved'?`<form class="hub-form" data-hub-form="minutes" data-item="${esc(key)}">
       <label for="hub-minutes-${esc(key)}">Verified minutes</label>
       <div class="hub-minutes-controls"><input id="hub-minutes-${esc(key)}" name="minutes" value="${esc(person.verified_minutes??'')}" type="number" min="0" max="60000" required>
        <button type="submit" class="primary">Save</button>${button('decision','Withdraw signup',key,'withdrawn')}</div>
      </form>`:'';
   return `<div class="hub-entry"><strong>${esc(person.name)}</strong><p class="muted">${esc(labels[person.response])}${person.attended_at?' · Attended':''}</p><div class="hub-tools">${actions}</div></div>`;
  }).join('') || empty('No responses yet.');
  if (initialButton) panel.firstElementChild?.scrollIntoView?.({block:'nearest'});
 }

 async function openMembershipCard(){
  if(!authenticated()||!canAccessMembershipCard())return;
  const token=++cardRevision,version=sessionVersion;
  const current=()=>cardDialog.open&&token===cardRevision&&version===sessionVersion&&authenticated()&&canAccessMembershipCard();
  cardContent.innerHTML=empty('Loading…');
  if(!cardDialog.open)cardDialog.showModal();
  try{
   const [card]=await Promise.all([request('card'),loadAccountSettings()]);
   if(current())cardContent.innerHTML=memberCard(card);
  }catch(error){
   if(current())cardContent.innerHTML=empty(error.message)+button('retry-card','Retry');
  }
 }
 function memberCard(data) {
  const nameLength=data.name.length;
  const printSize=nameLength>65?7:nameLength>45?9:nameLength>25?11:13;
  return `<div class="hub-digital-card"><div class="hub-card-brand">
   <img src="/assets/tmc-logo-74.3e213b97ea2f.webp" alt="" width="48" height="48"><strong>The Moral Coalition</strong>
   </div><h3 class="hub-card-name-${printSize}">${esc(data.name)} <span class="hub-card-account-number"><span class="sr-only">Account number </span><span aria-hidden="true">#</span>${esc(state.personId)}</span></h3><p>Active · ${esc(data.category==='member'?'Member':data.category)}</p>
   <dl>${data.member_since?`<div><dt>Member since</dt><dd>${esc(dateString(data.member_since))}</dd></div>`:''}
    <div><dt>Valid through</dt><dd>${esc(dateString(new Date(Date.parse(data.expires_on+'T00:00Z')-86400000).toISOString().slice(0,10)))}</dd></div>
    <div class="hub-card-id"><dt>Membership ID</dt><dd>${esc(data.membership_id)}</dd></div></dl>
   <a href="${esc(data.verification)}">Verify active membership</a></div>
   <div class="hub-tools hub-print-actions">${button('print','Print or save as PDF','','','primary')}</div>`;
 }

 function profile() {
  const p=data.person, settings=data.profile;
  const names={assignment:'Assignment completed',event:'Event attended',opportunity:'Volunteer time verified',referral:'Referral approved'};
  const year = +String(p.member_since || '').slice(0,4);
  const today = new Date().toISOString().slice(0,10);
  const anniversaries = year ? +today.slice(0,4)-year-Number(today.slice(5)<p.member_since.slice(5)) : 0;
  const recognition = settings.recognition_enabled && anniversaries>0 ?
   `<p class="hub-state">Thank you for ${anniversaries} ${anniversaries===1?'year':'years'} with The Moral Coalition.</p>`:'';
  return `<div class="portal-member-summary">
   <div class="portal-member-summary-brand"><img src="/assets/tmc-logo-74.3e213b97ea2f.webp" alt="" width="36" height="36"><span>The Moral Coalition</span><span class="portal-member-active">Active</span></div>
   <h3>${esc(p.name)} <span class="portal-member-account"><span class="sr-only">Account number </span><span aria-hidden="true">#</span>${esc(state.personId)}</span></h3><p>${esc(p.category||'Member')}${p.member_since?' · Member since: '+esc(dateString(p.member_since)):''}</p>
   ${p.category!=='volunteer'&&p.membership_id?'<p class="portal-member-id">Membership ID <strong>'+esc(p.membership_id)+'</strong></p>':''}
   ${p.category!=='volunteer'?'<button type="button" class="small-btn" data-hub="card" aria-haspopup="dialog" aria-controls="membershipCardDialog">View membership card</button>':''}</div>
   ${recognition}${settings.recognition_note?'<p class="hub-copy">'+esc(settings.recognition_note)+'</p>':''}
   <div class="portal-profile-links" role="group" aria-label="Member shortcuts">
    ${button('participation-preferences','Participation preferences')}${button('library','Resources')}${button('recruitment','Recruitment')}${button('preferences','Account settings')}
    ${state.gateType==='other'&&!state.admin&&!canDo('assignments')?'<button class="small-btn" type="button" data-portal-action="account">Account overview</button>':''}
   </div>
   <h3 id="hubContributionHeading">Contribution history</h3>${data.history.map(item=>`<article class="hub-entry"><strong>${esc(item.title)}</strong>
    <p class="muted">${names[item.kind]} · ${esc(dateString(item.at))}${item.minutes!==null?' · '+esc(formatNumber(item.minutes/60))+' hours':''}</p></article>`).join('') || empty('Verified contributions will appear here.')}
   `;
 }

 const setupSteps = [
  ['rules','Read the member rules','Member rules','rules'],
  ['resources','Explore member resources','Open resources','library'],
  ['notifications','Choose your notifications','Open settings','preferences'],
  ['communication','Connect on Discord or WhatsApp','Get connected','socials'],
  ['participation','Find a way to take part','Browse opportunities','opportunities']
 ];
 const setupProgress = completed => completed + ' of ' + setupSteps.length + ' complete';

 function onboarding() {
  const settings=data.profile;
  const completed=settings.onboarding_steps.length;
  const checklist=setupSteps.map(([key,title,label,target])=>{
   const action=button(target,label,'','','text-btn');
   return `<li><label><input type="checkbox" data-onboarding-step="${key}"${settings.onboarding_steps.includes(key)?' checked':''}>
    <span>${esc(title)}</span></label>${action}</li>`;
  }).join('');
  const preferences=form('onboarding','<div class="hub-fields">'+textarea('interests','Interests',settings.interests,400)+
   textarea('skills','Skills',settings.skills,400)+'</div>'+
   select('participation','Preferred participation',{'':'No preference',...modes},settings.participation??'')+
   check('recognition_enabled','Show anniversary and contribution recognition on my profile',settings.recognition_enabled),
  'Save preferences');
  return `<div class="hub-setup">
   <div class="hub-setup-progress"><label for="hubSetupProgress">Your progress</label>
    <output id="hubSetupCount" aria-live="polite">${setupProgress(completed)}</output>
    <progress id="hubSetupProgress" value="${completed}" max="${setupSteps.length}"></progress></div>
   <ul id="hubSetupChecklist" class="hub-setup-list">${checklist}</ul></div>
   <section class="install-promo" aria-label="Portal tour"><strong>Explore the portal</strong><p>Learn to use the portal by trying its tools in an interactive tour.</p>
    <button type="button" class="small-btn" data-portal-tour>Start tour</button></section>
   <aside class="install-promo" aria-label="Install TMC Portal" data-install-recommendation hidden>
    <strong>Keep TMC Portal one tap away</strong><p>Add it to this device for quick access and push alerts on supported devices.</p>
    <div class="onboarding-actions"><button type="button" class="primary" data-portal-install>Add to Home Screen</button></div><button type="button" class="icon-control install-promo-corner" data-dismiss-install aria-label="Remind me in a week" title="Remind me in a week"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="m7 7 10 10 M17 7 7 17"/></svg></button>
   </aside>
    ${details('Participation preferences',preferences)}
   ${button('dismiss',settings.onboarding_dismissed?'Show setup reminder':'Hide setup reminder',
    '',settings.onboarding_dismissed?'no':'yes','text-btn hub-setup-dismiss')}`;
 }

 content.addEventListener('change',async event=>{
  const input=event.target.closest('input[data-onboarding-step]');
  if (!input || view!=='onboarding' || !authenticated()) return;
  const token=revision,version=sessionVersion,step=input.dataset.onboardingStep,complete=input.checked;
  input.disabled=true;
  status('');
  try {
   await request('onboarding/'+step,'PATCH',{complete});
   if (!fresh(token,version)) return;
   const steps=new Set(data.profile.onboarding_steps);
   const wasComplete=steps.size===setupSteps.length;
   if (complete) steps.add(step);else steps.delete(step);
   data.profile.onboarding_steps=[...steps];
   $('hubSetupCount').textContent=setupProgress(steps.size);
   $('hubSetupProgress').value=steps.size;
   if (wasComplete || steps.size===setupSteps.length) void refreshDashboard(true);
   else if (dashboard) {
    dashboard.onboardingCompleted=steps.size;
    renderDashboard();
   }
  } catch (error) {
   if (fresh(token,version)) { input.checked=!complete;status(error.message); }
  } finally { if (input.isConnected) input.disabled=false; }
 });

 function campaignForm(item) {
  return form('campaign',input('title','Campaign name',item?.title,'maxlength="160" required')+
   textarea('reward','Reward and qualifying criteria',item?.reward,500)+'<div class="hub-fields">'+
   input('starts_on','Starts',item?.starts_on,'type="date" required')+input('ends_on','Ends',item?.ends_on,'type="date" required')+'</div><div class="hub-fields">'+
   input('minimum_days','Minimum days after activation',item?.minimum_days??0,'type="number" min="0" max="3650" step="1" required')+
   input('minimum_visits','Minimum days with a portal visit',item?.minimum_visits??0,'type="number" min="0" max="3650" step="1" required')+
   '</div><p class="muted">Use 0 for no requirement. Activation counts as the first visit. After that, at most one visit counts per UTC day.</p>'+
   (item?check('archived','Archive this campaign',item.archived):''),item?'Save campaign':'Create campaign',item?.id);
 }

 function forEachQRRun(rows,draw) {
  for(let y=0;y<rows.length;y++){
   const row=rows[y];
   for(let x=0;x<rows.length;){
    if(row[x]!=='1'){x++;continue;}
    const start=x;
    do{x++;}while(x<rows.length&&row[x]==='1');
    draw(start+4,y+4,x-start);
   }
  }
 }
 function referralQR(rows) {
  if(!Array.isArray(rows)||!rows.length)return '<p class="muted">QR code unavailable. Use your referral link instead.</p>';
  const size=rows.length+8,path=[];
  forEachQRRun(rows,(x,y,width)=>path.push(`M${x} ${y}h${width}v1h-${width}z`));
  return `<div class="hub-qr-tools"><svg class="hub-referral-qr" viewBox="0 0 ${size} ${size}" role="img" aria-label="Your personal recruitment QR code" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="white"/><path d="${path.join('')}" fill="black"/></svg><button type="button" class="small-btn download-button" data-hub="download-qr" aria-label="Download QR code" title="Download QR code">${controlIcon('download')}<span>Download</span></button></div>`;
 }

 function downloadReferralQR(rows) {
  if(!Array.isArray(rows)||!rows.length)return;
  const size=rows.length+8,scale=Math.ceil(1024/size);
  const canvas=document.createElement('canvas');
  canvas.width=canvas.height=size*scale;
  const ctx=canvas.getContext('2d');
  if(!ctx)throw Error('QR code download unavailable.');
  ctx.fillStyle='white';
  ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.fillStyle='black';
  forEachQRRun(rows,(x,y,width)=>ctx.fillRect(x*scale,y*scale,width*scale,scale));
  startResourceDownload(canvas.toDataURL('image/png'),'TMC-recruitment-QR.png');
 }

 function recruitment() {
  const campaignList=data.campaigns.map(item=>`<article class="hub-entry"><h4 class="hub-item-heading">${esc(item.title)}</h4><p class="muted">
   ${esc(dateString(item.starts_on))} to ${esc(dateString(item.ends_on))}${item.archived?' · Archived':''}</p>
   <p class="hub-copy">${esc(item.reward)}</p>${item.minimum_days||item.minimum_visits?`<p class="muted">Minimum: ${item.minimum_days||0} days after activation · ${item.minimum_visits||0} visit days</p>`:''}${data.canManage?details('Edit campaign',campaignForm(item)):''}</article>`).join('');
  const referrals=data.referrals.map(item=>{
   const campaigns=!item.campaign&&item.referral_date?data.campaigns.filter(c=>c.starts_on<=item.referral_date&&c.ends_on>=item.referral_date):[];
   const actions=item.referred_id&&item.status!=='rejected'?
    (!item.rewarded_at&&campaigns.length?details('Assign campaign',form('referral-campaign',
     select('campaign_id','Campaign',{'':'Select campaign',...Object.fromEntries(campaigns.map(c=>[c.id,c.title]))},''),'Assign',item.referred_id)):'')+
    (!item.rewarded_at&&item.reward_ready?button('reward-referral','Mark reward delivered',item.referred_id):'')+
    (data.canDisqualify?button('referral-review','Disqualify',item.referred_id,'rejected'):''):'';
   const label=item.referred_name?item.referred_name+' — Referred by: '+item.referrer_name:item.campaign||'Membership referral';
   return `<article class="hub-entry"><strong>${esc(label)}</strong><p class="muted">${esc(item.status==='rejected'?'Disqualified':'Approved')} · ${esc(dateString(item.created_at))}${item.rewarded_at?' · Reward delivered':''}</p>
    ${item.status!=='rejected'&&!item.rewarded_at&&item.reward_eligible_at?`<p class="muted">${item.reward_ready?'Reward eligible':'Reward requirements pending'} · Eligible no earlier than: ${esc(dateTimeString(item.reward_eligible_at))}${item.minimum_visits?` · ${esc(item.visit_days)}/${esc(item.minimum_visits)} visit days`:''}</p>`:''}
    ${actions?'<div class="hub-tools">'+actions+'</div>':''}</article>`;
  }).join('');
  return `<section class="hub-entry hub-invite" aria-labelledby="hubInviteHeading"><h3 id="hubInviteHeading">Invite someone to The Moral Coalition</h3>
   <div class="hub-invite-grid">
    <div class="hub-invite-methods">
     <div class="hub-invite-link"><h4>Invite link</h4>${button('copy-link','Copy invite link','','','primary')}</div>
     <div class="hub-invite-code"><h4>Referral code</h4><div class="hub-referral-code"><output class="hub-code" aria-label="Referral code">${esc(data.code)}</output>${iconButton('copy-referral','Copy code','copy')}</div>
      <p class="muted">New members can enter this code when activating their portal account.</p></div>
    </div>
    <div class="hub-invite-qr"><h4>Invite QR code</h4>${referralQR(data.qr)}</div>
   </div></section>
   <h3>Campaigns</h3>${data.canManage?details('Create a campaign',campaignForm()):''}${campaignList||empty('No recruitment campaigns to show.')}
   <h3>${data.canManage?'Referral review':'Your referrals'}</h3>${referrals||empty('No referrals recorded yet.')}`;
 }

 const MAX_POLL_OPTIONS=8;
 const pollOptionField=index=>input('options','Option '+index,'','maxlength="130"');
 function engagement() {
  const polls=data.polls.map(poll=>{
   const choices=poll.options.map((option,index)=>esc(option)+(poll.results?': '+esc(poll.results[index]||0):''));
   const canVote=!poll.closed&&poll.option_index===null;
   const options=canVote?form('vote','<fieldset class="hub-poll-choices"><legend>Your choice</legend>'+
    choices.map((choice,index)=>`<label class="hub-check"><input type="radio" name="option" value="${index}" required><span>${choice}</span></label>`).join('')+
    '</fieldset>','Vote',poll.id):'<ul>'+choices.map(choice=>'<li>'+choice+'</li>').join('')+'</ul>';
   const vote=poll.option_index===null?'':`<p class="muted">Your vote: ${esc(poll.options[poll.option_index])}</p>`;
   const actions=(data.canManage&&!poll.closed?button('poll-close','End poll',poll.id):'')+
    (data.canManage&&!poll.anonymous?button('poll-responses','View responses',poll.id):'');
   return `<article class="hub-entry"><h4 class="hub-item-heading">${esc(poll.question)}</h4><p class="muted">
    ${poll.anonymous?'Anonymous':'Named'} · ${poll.closed?'Closed':poll.closes_at?'Ends: '+esc(dateTimeString(poll.closes_at)):'Open'}</p>
    ${options}${vote}${actions?details('Manage poll','<div class="hub-tools">'+actions+'</div><div id="hub-poll-'+esc(poll.id)+'"></div>'):''}</article>`;
  }).join('');
  const kinds={suggestion:'Suggestion',feedback:'Feedback',event:'Event proposal'};
  const suggestions=data.suggestions.map(item=>`<article class="hub-entry"><h4 class="hub-item-heading">${esc(item.title)}</h4><p class="muted">
   ${kinds[item.kind]} · ${labels[item.status]}${item.name?' · '+esc(item.name):''}</p><p class="hub-copy">${esc(item.body)}</p>
   ${data.canManage?details('Review submission',form('moderate',select('status','Review status',{submitted:'Submitted',reviewing:'In review',planned:'Planned',closed:'Closed'},item.status),'Update status',item.id)):''}</article>`).join('');
  const editor=data.canManage?details('Create a poll',form('poll',input('question','Question','','maxlength="180" required')+
   '<div class="hub-poll-options" data-poll-options>'+[1,2,3].map(pollOptionField).join('')+'</div>'+
   '<button type="button" class="small-btn hub-poll-add" data-poll-add><svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>Add option</button><p class="muted">Enter 2 to 8 options. Blank options are ignored.</p>'+select('audience','Audience',audience,'all')+
   check('anonymous','Anonymous voting',true)+input('closes','Ends (optional)','','type="datetime-local"')+
   zoneOptions(displayZone())+occurrenceControl('occurrence','Repeated end time','earlier','',displayZone()),'Create poll')):'';
  return '<h3>Polls</h3>'+editor+(polls||empty('No polls to show.'))+
   '<h3>Suggestions &amp; feedback</h3>'+details('Send a message to leadership',form('suggestion',select('kind','Type',kinds,'suggestion')+
   input('title','Title','','maxlength="180" required')+textarea('body','Message'),'Send message'))+
   (suggestions||empty('No submissions to show.'));
 }

 function resourceShortcuts() {
  const more=data.nextOffset?button('more-favorites','More favorites','',''+data.nextOffset,'text-btn'):'';
  const scope=resources.scope==='admin'?'<p class="muted">Admin-only resources</p>':'';
  return scope+'<h3>Favorites</h3>'+(data.favorites.map(item=>
   dashboardRow('resource',item.name,item.id,'Locate file')).join('')||empty('Favorite a file while browsing to find it here.'))+more;
 }

 const socialIcons={Website:'<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M3 12h18M12 3a15 15 0 0 1 0 18 15 15 0 0 1 0-18Z" fill="none" stroke="currentColor" stroke-width="1.7"/>',Discord:'<path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.946 2.4189-2.1568 2.4189Z"/>',WhatsApp:'<path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413Z"/>',Facebook:'<path d="M9.101 23.691v-7.98H6.627v-3.667h2.474v-1.58c0-4.085 1.848-5.978 5.858-5.978.401 0 .955.042 1.468.103a8.68 8.68 0 0 1 1.141.195v3.325a8.623 8.623 0 0 0-.653-.036 26.805 26.805 0 0 0-.733-.009c-.707 0-1.259.096-1.675.309a1.686 1.686 0 0 0-.679.622c-.258.42-.374.995-.374 1.752v1.297h3.919l-.386 2.103-.287 1.564h-3.246v8.245C19.396 23.238 24 18.179 24 12.044c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.628 3.874 10.35 9.101 11.647Z"/>',Instagram:'<path d="M7.0301.084c-1.2768.0602-2.1487.264-2.911.5634-.7888.3075-1.4575.72-2.1228 1.3877-.6652.6677-1.075 1.3368-1.3802 2.127-.2954.7638-.4956 1.6365-.552 2.914-.0564 1.2775-.0689 1.6882-.0626 4.947.0062 3.2586.0206 3.6671.0825 4.9473.061 1.2765.264 2.1482.5635 2.9107.308.7889.72 1.4573 1.388 2.1228.6679.6655 1.3365 1.0743 2.1285 1.38.7632.295 1.6361.4961 2.9134.552 1.2773.056 1.6884.069 4.9462.0627 3.2578-.0062 3.668-.0207 4.9478-.0814 1.28-.0607 2.147-.2652 2.9098-.5633.7889-.3086 1.4578-.72 2.1228-1.3881.665-.6682 1.0745-1.3378 1.3795-2.1284.2957-.7632.4966-1.636.552-2.9124.056-1.2809.0692-1.6898.063-4.948-.0063-3.2583-.021-3.6668-.0817-4.9465-.0607-1.2797-.264-2.1487-.5633-2.9117-.3084-.7889-.72-1.4568-1.3876-2.1228C21.2982 1.33 20.628.9208 19.8378.6165 19.074.321 18.2017.1197 16.9244.0645 15.6471.0093 15.236-.005 11.977.0014 8.718.0076 8.31.0215 7.0301.0839m.1402 21.6932c-1.17-.0509-1.8053-.2453-2.2287-.408-.5606-.216-.96-.4771-1.3819-.895-.422-.4178-.6811-.8186-.9-1.378-.1644-.4234-.3624-1.058-.4171-2.228-.0595-1.2645-.072-1.6442-.079-4.848-.007-3.2037.0053-3.583.0607-4.848.05-1.169.2456-1.805.408-2.2282.216-.5613.4762-.96.895-1.3816.4188-.4217.8184-.6814 1.3783-.9003.423-.1651 1.0575-.3614 2.227-.4171 1.2655-.06 1.6447-.072 4.848-.079 3.2033-.007 3.5835.005 4.8495.0608 1.169.0508 1.8053.2445 2.228.408.5608.216.96.4754 1.3816.895.4217.4194.6816.8176.9005 1.3787.1653.4217.3617 1.056.4169 2.2263.0602 1.2655.0739 1.645.0796 4.848.0058 3.203-.0055 3.5834-.061 4.848-.051 1.17-.245 1.8055-.408 2.2294-.216.5604-.4763.96-.8954 1.3814-.419.4215-.8181.6811-1.3783.9-.4224.1649-1.0577.3617-2.2262.4174-1.2656.0595-1.6448.072-4.8493.079-3.2045.007-3.5825-.006-4.848-.0608M16.953 5.5864A1.44 1.44 0 1 0 18.39 4.144a1.44 1.44 0 0 0-1.437 1.4424M5.8385 12.012c.0067 3.4032 2.7706 6.1557 6.173 6.1493 3.4026-.0065 6.157-2.7701 6.1506-6.1733-.0065-3.4032-2.771-6.1565-6.174-6.1498-3.403.0067-6.156 2.771-6.1496 6.1738M8 12.0077a4 4 0 1 1 4.008 3.9921A3.9996 3.9996 0 0 1 8 12.0077"/>',TikTok:'<path d="M12.525.02c1.31-.02 2.61-.01 3.91-.02.08 1.53.63 3.09 1.75 4.17 1.12 1.11 2.7 1.62 4.24 1.79v4.03c-1.44-.05-2.89-.35-4.2-.97-.57-.26-1.1-.59-1.62-.93-.01 2.92.01 5.84-.02 8.75-.08 1.4-.54 2.79-1.35 3.94-1.31 1.92-3.58 3.17-5.91 3.21-1.43.08-2.86-.31-4.08-1.03-2.02-1.19-3.44-3.37-3.65-5.71-.02-.5-.03-1-.01-1.49.18-1.9 1.12-3.72 2.58-4.96 1.66-1.44 3.98-2.13 6.15-1.72.02 1.48-.04 2.96-.04 4.44-.99-.32-2.15-.23-3.02.37-.63.41-1.11 1.04-1.36 1.75-.21.51-.15 1.07-.14 1.61.24 1.64 1.82 3.02 3.5 2.87 1.12-.01 2.19-.66 2.77-1.61.19-.33.4-.67.41-1.06.1-1.79.06-3.57.07-5.36.01-4.03-.01-8.05.02-12.07z"/>',YouTube:'<path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>',X:'<path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z"/>',Reddit:'<path d="M12 0C5.373 0 0 5.373 0 12c0 3.314 1.343 6.314 3.515 8.485l-2.286 2.286C.775 23.225 1.097 24 1.738 24H12c6.627 0 12-5.373 12-12S18.627 0 12 0Zm4.388 3.199c1.104 0 1.999.895 1.999 1.999 0 1.105-.895 2-1.999 2-.946 0-1.739-.657-1.947-1.539v.002c-1.147.162-2.032 1.15-2.032 2.341v.007c1.776.067 3.4.567 4.686 1.363.473-.363 1.064-.58 1.707-.58 1.547 0 2.802 1.254 2.802 2.802 0 1.117-.655 2.081-1.601 2.531-.088 3.256-3.637 5.876-7.997 5.876-4.361 0-7.905-2.617-7.998-5.87-.954-.447-1.614-1.415-1.614-2.538 0-1.548 1.255-2.802 2.803-2.802.645 0 1.239.218 1.712.585 1.275-.79 2.881-1.291 4.64-1.365v-.01c0-1.663 1.263-3.034 2.88-3.207.188-.911.993-1.595 1.959-1.595Zm-8.085 8.376c-.784 0-1.459.78-1.506 1.797-.047 1.016.64 1.429 1.426 1.429.786 0 1.371-.369 1.418-1.385.047-1.017-.553-1.841-1.338-1.841Zm7.406 0c-.786 0-1.385.824-1.338 1.841.047 1.017.634 1.385 1.418 1.385.785 0 1.473-.413 1.426-1.429-.046-1.017-.721-1.797-1.506-1.797Zm-3.703 4.013c-.974 0-1.907.048-2.77.135-.147.015-.241.168-.183.305.483 1.154 1.622 1.964 2.953 1.964 1.33 0 2.47-.81 2.953-1.964.057-.137-.037-.29-.184-.305-.863-.087-1.795-.135-2.769-.135Z"/>'};
 function socialIcon(name){return '<svg class="hub-social-icon" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false">'+(socialIcons[name.split(' ')[0]]||socialIcons.Website)+'</svg>';}
 function socialLinks(){
  return '<div class="hub-social-list">'+data.items.map(([name,url,handle])=>'<a class="hub-panel hub-social-link" href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+socialIcon(name)+'<div><strong>'+esc(name)+'</strong><span class="muted">'+esc(handle)+'</span></div>'+controlIcon('external')+'</a>').join('')+'</div>';
 }
 function diagnosticsActions(control=''){
  return '<div class="hub-tools">'+control+'<a class="small-btn" href="https://status.themoralcoalition.org/" target="_blank" rel="noopener noreferrer" aria-label="Service status (opens in a new tab)">Service status</a></div>';
 }
 function integrationBadge(value){
  const tone=['Access verified','Reachable','No queue issues'].includes(value)?'is-sent':value==='Unavailable'?'is-failed':['Configured','Simulated'].includes(value)?'is-neutral':'';
  return `<span class="hub-verify-badge ${tone}">${esc(value)}</span>`;
 }
 function diagnosticContent(values,footer='',format=esc){
  return renderDl('hub-diagnostics-list',values,{format:value=>format(value??'Not reported')})+footer;
 }
 function diagnosticPanel(title,values,footer='',format=esc){
  return `<section class="hub-panel hub-diagnostic"><h3>${title}</h3>${diagnosticContent(values,footer,format)}</section>`;
 }
 function diagnostics(){
  const n=navigator,ua=n.userAgentData;
  const notification=typeof window.Notification==='undefined'?'Unsupported':({granted:'Allowed',denied:'Blocked',default:'Not granted'})[window.Notification.permission]||'Unknown';
  let worker='Unsupported';
  try{if(n.serviceWorker)worker=n.serviceWorker.controller?'Controlling page':'Not controlling page';}catch{worker='Unavailable';}
  const viewport=window.innerWidth+' × '+window.innerHeight+' CSS px';
  const device=[
   ['Platform',ua?.platform||n.platform||null],
   ['Browser',ua?.brands?.map(b=>b.brand+' '+b.version).join(', ')||n.userAgent||null],
   ['Viewport',viewport],['Pixel ratio',window.devicePixelRatio||null],
   ['Device time zone',Intl.DateTimeFormat().resolvedOptions().timeZone||null],
   ['Notifications',notification+' \u00b7 Service worker: '+worker],
   ['Display mode',window.matchMedia?.('(display-mode: standalone)')?.matches||n.standalone===true?'Installed app':'Browser']
  ];
  const release=[['Portal version',data.version||'Local / unknown'],['Deployment build time',data.builtAt?dateTimeString(data.builtAt):'Not recorded']];
  const host=data.serverMetrics,reservation=data.memoryReservation;
  const gb=value=>Number.isFinite(value)?(value/1024**3).toFixed(2)+' GiB':null;
  const percent=value=>Number.isFinite(value)?value.toFixed(1)+'%':null;
  const used=host&&Number.isFinite(host.memoryTotalBytes)&&Number.isFinite(host.memoryAvailableBytes)&&host.memoryAvailableBytes>=0&&host.memoryAvailableBytes<=host.memoryTotalBytes?host.memoryTotalBytes-host.memoryAvailableBytes:null;
  const memoryUsed=used!==null&&host.memoryTotalBytes>0?percent(100*used/host.memoryTotalBytes):null;
  const readings=(...values)=>values.filter(value=>value!==null&&value!==undefined).join(' \u00b7 ')||null;
  const sampleCount=count=>Number.isInteger(count)?count+(count===1?' sample':' samples'):null;
  const rate=(value,label)=>Number.isFinite(value)?value+' Mbps '+label:null;
  const labeled=(value,label)=>value===null?null:value+' '+label;
  const ratio=(value,total,label,totalLabel='total')=>{
   const a=gb(value),b=gb(total);
   return a!==null&&b!==null?labeled(a+' / '+b,label):readings(labeled(a,label),labeled(b,totalLabel));
  };
  const duration=seconds=>{
   if(!Number.isFinite(seconds)||seconds<0)return null;
   const minutes=Math.floor(seconds/60),days=Math.floor(minutes/1440),hours=Math.floor(minutes%1440/60);
   return [days?days+' d':null,hours?hours+' h':null,minutes%60+' min'].filter(Boolean).join(' ');
  };
  const pool=host?.database?.pool,probe=host?.database?.probe,swap=host?.swap;
  const swapActivity=swap?.recent?readings(swap.recent.input||swap.recent.output?'Activity: '+[swap.recent.input?'in':null,swap.recent.output?'out':null].filter(Boolean).join(' / '):'No activity',Number.isFinite(swap.recent.seconds)?swap.recent.seconds+' s interval':null,Number.isFinite(swap.recent.at)?'ending '+dateTimeString(new Date(swap.recent.at).toISOString()):null):'Activity not sampled';
  const hostRows=host?[
   ['Available CPU cores',host.cores],['CPU utilization (last sample)',percent(host.cpuPercent)],
   ['CPU 95th percentile (up to 7 days)',readings(percent(host.cpuP95),sampleCount(host.cpuSampleCount))],
   ['Observation window',Number.isFinite(host.observedMinutes)?Math.floor(host.observedMinutes/60)+' h '+host.observedMinutes%60+' min':null],
   ['System RAM',readings(ratio(used,host.memoryTotalBytes,'used'),memoryUsed,labeled(gb(host.memoryAvailableBytes),'available'))],
   ['Swap',swap?readings(ratio(swap.usedBytes,swap.totalBytes,'used'),swapActivity):null],
   ['RAM utilization (min / avg / max, up to 7 days)',readings(host.memorySampleCount>0?[host.memoryMin,host.memoryAverage,host.memoryMax].map(value=>percent(value)??'Not reported').join(' / '):null,sampleCount(host.memorySampleCount))],
   ['Network (last sample)',readings(rate(host.network?.receiveMbps,'receive'),rate(host.network?.sendMbps,'send'))],
   ['Portal process RAM',gb(host.processRssBytes)],
   ['Temporary volume',ratio(host.disk?.availableBytes,host.disk?.totalBytes,'available')],
   ['Event loop delay (95th percentile)',Number.isFinite(host.eventLoopP95Ms)?host.eventLoopP95Ms+' ms':null],
   ['Uptime',readings(labeled(duration(host.hostUptimeSeconds),'host'),labeled(duration(host.uptimeSeconds),'portal'))],
   ['Database round-trip',probe?readings(Number.isFinite(probe.roundTripMs)?probe.roundTripMs+' ms':probe.status,probe.checkedAt?'Sampled '+dateTimeString(probe.checkedAt):null):'Not sampled'],
   ['Database pool',pool?readings(pool.inUse+' in use',pool.idle+' idle',pool.waiting+' waiting',pool.max+' max'):null]
  ]:[];
  const backup=data.databaseBackup;
  const integrationRows=Object.entries(data.integrationHealth||{})
   .sort(([a],[b])=>a.localeCompare(b,undefined,{sensitivity:'base'}))
   .map(([name,status])=>[name,{status,detail:data.integrationDetails?.[name]}]);
  const formatIntegration=({status,detail})=>{
   const counts=detail?readings(Number.isInteger(detail.failed)&&detail.failed>0?detail.failed+' failed':null,Number.isInteger(detail.overdue)&&detail.overdue>0?detail.overdue+' overdue':null):null;
   return integrationBadge(status)+(counts?'<div class="muted">'+esc(counts)+'</div>':'');
  };
  const integrations=state.admin&&data.integrationHealth?diagnosticPanel('Integrations',integrationRows,
   '<p class="muted">Last checked: '+esc(data.integrationCheckedAt?dateTimeString(data.integrationCheckedAt):'Not reported')+'. Results are cached for five minutes.</p>',formatIntegration):'';
  const backups=state.admin&&backup?diagnosticPanel('Database backups',[
   ['Backup status',backup.status],['Last verified backup',backup.lastSuccess?dateTimeString(backup.lastSuccess):null]
  ],'<p class="muted">Backups are scheduled every three hours.</p>'):'';
  const server=state.admin&&host?diagnosticContent(hostRows,
   '<p class="muted">CPU and RAM history resets on restart. RAM includes reservations. These are local readings, not Oracle Cloud metrics.</p>'):'';
  const excludingWorker=Number.isFinite(used)&&Number.isFinite(reservation?.residentBytes)&&reservation.residentBytes<=used?used-reservation.residentBytes:null;
  const owner=state.admin&&reservation?diagnosticPanel('Owner controls',[
   ['Artificial RAM reservation',reservation.state],
   ...(reservation.reason?[['Reason',reservation.reason]]:[]),
   ...(reservation.retryInSeconds>0?[['Cooldown remaining',Math.ceil(reservation.retryInSeconds/60)+' min or less']]:[]),
   ['Allocated buffers / limit (last report)',ratio(reservation.reservedBytes,reservation.maxBytes,'allocated','limit')],
   ['Worker resident RAM (anonymous)',gb(reservation.residentBytes)],
   ['RAM excluding worker anonymous memory (est.)',gb(excludingWorker)],['Target system RAM usage',reservation.targetPercent+'%']
  ],reservation.supported||reservation.enabled?button('memory-reservation',reservation.enabled?'Turn reservation off':'Turn reservation on','',reservation.enabled?'off':'on'):
   '<p class="muted">RAM reservation is unavailable on this server.</p>'):'';
  const local=diagnosticContent(device,
   '<p class="muted">Device readings are not sent to or stored by The Moral Coalition.</p>');
  return diagnosticsActions(iconButton('diagnostics','Refresh diagnostics','refresh'))+
   diagnosticPanel('Portal',release)+integrations+backups+details('Device information',local,false,'diagnostics-details')+
   (server?details('Server performance',server,false,'diagnostics-details'):'')+(owner?details('Advanced controls',owner,false,'diagnostics-details'):'');
 }
 const renderers={socials:socialLinks,diagnostics,rules:memberRules,offers:memberOffers,applications,roster,events:activities,opportunities:activities,profile,onboarding,recruitment,engagement,resources:resourceShortcuts};
 function ruleEditorRow(item={label:'',text:''}){
  return '<div class="hub-rule-editor-row" data-rule-row>'+input('label','Rule title',item.label,'maxlength="180" required')+
   textarea('text','Rule text',item.text,1500,true)+'<div class="hub-tools">'+iconButton('rule-move','Move up','up','','up')+
   iconButton('rule-move','Move down','down','','down')+iconButton('rule-remove','Remove rule','remove')+'</div></div>';
 }
 function syncRuleControls(rows){
  if(!rows)return;
  const count=rows.children.length;
  for(const [i,row] of Array.from(rows.children).entries()){
   row.querySelector('[data-value="up"]').classList.toggle('hidden',i===0);
   row.querySelector('[data-value="down"]').classList.toggle('hidden',i===count-1);
   row.querySelector('[data-hub="rule-remove"]').classList.toggle('hidden',count===1);
  }
  rows.parentElement.querySelector('[data-hub="rule-add"]').classList.toggle('hidden',count>=20);
 }
 function ruleEditor(r){
  return details('Edit member rules',form('rules-edit',
   input('heading','Heading',r.heading,'maxlength="180" required')+textarea('intro','Introduction',r.intro,1500)+
   '<div data-rule-rows>'+r.items.map(ruleEditorRow).join('')+'</div>'+button('rule-add','Add rule')+
   textarea('closing','Closing text',r.closing,2000)+textarea('note','Note',r.note,1500)+
   check('requireAcknowledgment','Require members to acknowledge the rules again',false)+
   '<p class="muted">Leave unchecked to keep members’ existing confirmations.</p>'+
   '<p class="hub-form-error error" role="status"></p>','Save rules'));
 }
 function memberRules() {
  const r=data.rules;
  const terms='Terms & Conditions',index=r.intro.indexOf(terms);
  const intro=index<0?esc(r.intro):esc(r.intro.slice(0,index))+'<a href="https://www.themoralcoalition.org/terms-conditions" target="_blank" rel="noopener noreferrer">'+esc(terms)+'</a>'+esc(r.intro.slice(index+terms.length));
  return (canDo('content')?ruleEditor(r):'')+'<article class="hub-panel hub-member-rules">'+(intro?'<p>'+intro+'</p>':'')+'<h3>'+esc(r.heading)+'</h3><ol>'+r.items.map(item=>'<li><strong>'+esc(item.label)+'</strong> '+esc(item.text)+'</li>').join('')+'</ol>'+
   (r.closing?'<p><em>'+esc(r.closing)+'</em></p>':'')+(r.note?'<p>'+esc(r.note)+'</p>':'')+'</article>'+
   '<div class="hub-tools">'+(data.acknowledged?'<span class="muted">Acknowledged for current version</span>':button('rules-acknowledge','I have read these rules','','','primary'))+'</div>';
 }
 function offerEditor(item,index){
  const fields=input('title','Offer title',item?.title||'','maxlength="180" required')+
   '<label>'+ (item?'Replace image (optional)':'Offer image')+'<input type="file" name="image" accept="image/png,image/jpeg,image/webp"'+(item?'':' required')+'></label>'+
   '<p class="muted">PNG, JPEG or WebP, up to 4 MB.</p><p class="hub-form-error error" role="status"></p>';
  const actions=item?'<div class="hub-tools">'+
   (index>0?iconButton('offer-action','Move up','up',item.id,'up'):'')+(index<data.items.length-1?iconButton('offer-action','Move down','down',item.id,'down'):'')+
   iconButton('offer-action','Remove offer','trash',item.id,'remove')+'</div>':'';
  return details(item?'Manage offer':'Add offer',form('offer-edit',fields,item?'Save offer':'Add offer',item?.id||'')+actions);
 }
 function memberOffers() {
  return (canDo('content')&&data.items.length<10?offerEditor():'')+
   (data.items.length?'<div class="hub-offer-list">'+data.items.map((item,i)=>'<figure class="hub-panel hub-offer"><img loading="lazy" decoding="async" src="/api/hub/offers/'+encodeURIComponent(item.id)+'/image" alt="'+esc(item.title)+'"><figcaption>'+esc(item.title)+'</figcaption>'+
   (canDo('content')?'<div class="hub-offer-editor">'+offerEditor(item,i)+'</div>':'')+'</figure>').join('')+'</div>':empty('No member offers are currently listed.'));
 }
 function offerImage(file){
  if(!file||file.size===0)return Promise.resolve(undefined);
  if(file.size>4*1024*1024||(file.type&&!['image/png','image/jpeg','image/webp'].includes(file.type)))return Promise.reject(Error('Choose a PNG, JPEG or WebP image up to 4 MB.'));
  return new Promise((resolve,reject)=>{
   const reader=new FileReader();
   reader.onload=()=>resolve(String(reader.result).split(',')[1]);
   reader.onerror=()=>reject(Error('The image could not be read.'));
   reader.onabort=()=>reject(Error('The image could not be read.'));
   reader.readAsDataURL(file);
  });
 }
 function applicationControls(){return '<div class="hub-tools">'+iconButton('applications','Refresh applications','refresh')+'</div>';}
 function rosterEmailControl(label,itemId,options){
  options=options?.filter(option=>option.kind==='verify');
  if(!options?.length)return '';
  const optionMarkup=options.map(option=>'<option value="'+esc(option.kind)+'"'+(option.disabled?' disabled':'')+'>'+esc(option.label+(option.deliveryFailed?' (failed)':option.sent?' (sent)':' (not sent)')+(option.reason?': '+option.reason:''))+'</option>').join('');
  return '<div class="hub-roster-email"><select aria-label="'+esc(label)+'" data-roster-email-kind><option value="">Send an email…</option>'+optionMarkup+'</select><button type="button" class="small-btn" data-hub="roster-email" data-item="'+esc(itemId)+'" disabled>Send</button></div>';
 }
 function roster(){
  const rows=data.items||[],others=canDo('members')?(data.otherAccounts||[]):[],applicants=canDo('members')?(data.applicants||[]):[];
  const count=rows.length+others.length;
  const countLabel=canDo('members')?'account':'active member';
  const row=item=>{
   const role=item.roles?.length?item.roles.join(', '):personCategory(item);
   const description=[role,participationLabel(item.participation_mode),item.is_active===false?'Inactive':item.has_password===false?'Awaiting activation':''].filter(Boolean).join(' · ');
   const badges=[item.is_admin?'Administrator':'',item.has_extra_permissions?'Has Extra Perms':''].filter(Boolean)
    .map(text=>'<span class="hub-event-badge">'+text+'</span>').join(' ');
   const edit=iconButton('roster-edit','Edit '+item.name,'edit',item.id);
   const name=canDo('members')?'<button type="button" class="hub-roster-dashboard" data-hub="roster-dashboard" data-item="'+esc(item.id)+'" aria-label="View dashboard for '+esc(item.name)+'" aria-haspopup="dialog" aria-controls="adminMemberDashboard">'+esc(item.name)+'</button>':'<strong>'+esc(item.name)+'</strong>';
   return '<li class="hub-roster-row" data-roster-member data-member-name="'+esc(item.name)+'" data-member-date="'+esc(item.member_since||'')+'" data-participation="'+(item.participation_mode==='remote'?'remote':item.participation_mode==='in_person'?'in_person':'none')+'"><div class="hub-roster-identity">'+avatarBadge(item.name)+'<div class="hub-roster-name">'+name+(badges?'<div>'+badges+'</div>':'')+' <span>'+esc(description)+'</span></div></div><div class="hub-roster-meta"><div class="hub-roster-date"'+(item.other_label==='volunteer'?' data-volunteer-date':'')+'><span class="hub-roster-date-label">'+(item.other_label==='volunteer'?'Volunteer since':'Member since')+'</span>'+(item.member_since?'<time datetime="'+esc(item.member_since)+'">'+esc(dateString(item.member_since))+'</time>':'<span class="muted">Not recorded</span>')+'</div>'+edit+'</div></li>';
  };
  const group=(items,label)=>items.length?'<section class="hub-roster-group" data-roster-group><div class="hub-roster-heading" aria-hidden="true"><span>'+label+'</span><span>'+(items.some(item=>item.other_label==='volunteer')?'Date joined':'Member since')+'</span></div><ul aria-label="'+label+'">'+items.map(row).join('')+'</ul></section>':'';
  const applicantRow=item=>{
   const unverified=item.status==='unverified';
   const statusLabel=unverified?'Awaiting email verification':'Verified, awaiting review';
   const badgeClass='hub-verify-badge '+(unverified?'is-pending':'is-sent');
   const submitted=item.submitted_at?'<span>Applied '+esc(dateString(item.submitted_at))+'</span>':'';
   return '<div class="hub-roster-applicant" data-roster-applicant data-roster-applicant-name="'+esc(item.name)+'" data-roster-applicant-email="'+esc(item.email||'')+'">'+
    '<div class="hub-roster-applicant-identity">'+avatarBadge(item.name)+'<div class="hub-roster-applicant-copy"><strong>'+esc(item.name)+'</strong><span class="hub-roster-applicant-email">'+esc(item.email)+'</span><div class="hub-roster-applicant-meta"><span class="'+badgeClass+'">'+esc(statusLabel)+'</span>'+submitted+'</div></div></div>'+
    rosterEmailControl('Email options for applicant '+item.name,item.applicationId,item.options)+(unverified?button('application-dismiss','Dismiss unverified application',item.applicationId,'','hub-application-dismiss','remove'):'')+'</div>';
  };
  const applicantList=applicants.length?'<details class="archive-toggle hub-roster-applicants"><summary>Applicants ('+applicants.length+') '+disclosureArrow+'</summary><div class="archive-list">'+applicants.map(applicantRow).join('')+'</div></details>':'';
  return '<div class="hub-roster-toolbar"><div class="hub-roster-search-group"><div class="hub-roster-search"><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></svg><input type="search" name="rosterSearch" aria-label="Search members" placeholder="Search by name or role" autocomplete="off"><button class="search-clear" data-clear-search type="button" aria-label="Clear search" title="Clear search"><svg class="close-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="m7 7 10 10 M17 7 7 17"/></svg></button></div><div class="roster-options" role="group" aria-label="Roster controls"><label class="roster-option"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M7 4v16m-4-4 4 4 4-4M17 20V4m-4 4 4-4 4 4"/></svg><span>Sort</span><select name="rosterSort" aria-label="Sort members"><option value="name">Name A–Z</option><option value="name_desc">Name Z–A</option><option value="newest">Date joined (newest)</option><option value="oldest">Date joined (oldest)</option></select></label><label class="roster-option"><svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="2" fill="var(--portal-surface)"/><circle cx="15" cy="17" r="2" fill="var(--portal-surface)"/></svg><span>Filter</span><select name="rosterParticipation" aria-label="Filter by participation"><option value="all">All participation</option><option value="remote">Remote</option><option value="in_person">In-person</option><option value="none">Not specified</option></select></label></div><div class="hub-roster-actions">'+(canDo('members')?button('roster-add','+ Person','','','primary'):'')+'<p class="muted" role="status" data-roster-count>'+count+' '+countLabel+(count===1?'':'s')+'</p></div></div></div>'+
   (count?'<div class="hub-roster-list">'+group(rows,'Active members')+group(others,'Other accounts')+'<p class="hub-roster-empty muted portal-empty-state" data-roster-empty hidden>No matching members.</p></div>':empty('No active members.'))+applicantList;
 }
 function applicationFields(item,fields){
  const values=fields.map(([label,key])=>[label,key==='submitted'&&item[key]?dateTimeString(item[key]):item[key]||'Not provided']);
  return renderDl('hub-application-fields',values,{rowClass:'hub-application-field'});
 }
 function verifyTone(status){
  if(status==='Delivery failed')return 'is-failed';
  if(status==='Sent')return 'is-sent';
  if(status==='Sending'||status==='Retrying'||status==='Queued for resend')return 'is-pending';
  return 'is-neutral';
 }
 function unverifiedCard(item,fields,now){
  const status=item.verifyStatus||'Not sent yet';
  const expired=Boolean(item.verifyExpiresAt&&Date.parse(item.verifyExpiresAt)<=now);
  const tone=verifyTone(status);
  const summary='<summary class="hub-application-person-summary"><div class="hub-application-person-identity">'+avatarBadge(item.name)+'<div class="hub-application-person-copy"><strong>'+esc(item.name)+'</strong><span>'+esc(item.email||'No email')+'</span></div></div><div class="hub-application-person-meta"><span class="hub-verify-badge '+tone+'">'+esc(status)+'</span>'+(expired?'<span class="hub-verify-badge is-failed">Link expired</span>':'')+disclosureArrow+'</div></summary>';
  const verificationMeta=[
   '<div class="hub-application-verification-row"><strong>Verification delivery</strong><span class="hub-verify-badge '+tone+'">'+esc(status)+'</span></div>',
   item.verifySentAt?'<p class="hub-application-field"><strong>Last successfully sent:</strong> '+esc(dateTimeString(item.verifySentAt))+'</p>':'',
   item.verifyExpiresAt?'<p class="hub-application-field"><strong>'+(expired?'Link expired':'Link expires')+':</strong> '+esc(dateTimeString(item.verifyExpiresAt))+'</p>':'',
   item.verifyError?'<p class="hub-application-error"><strong>Last delivery error:</strong> '+esc(item.verifyError)+'</p>':''
  ].filter(Boolean).join('');
  return '<div class="hub-application-card"><details class="hub-application-person">'+summary+'<div class="hub-application-person-body"><div class="hub-application-verification">'+verificationMeta+'<div class="hub-tools">'+button('application-resend','Resend verification email',item.id)+'</div></div>'+applicationFields(item,fields)+'</div></details>'+button('application-dismiss','Dismiss unverified application',item.id,'','hub-application-dismiss','remove')+'</div>';
 }
 function applications() {
  if(!canDo('members'))return '';
  if(!data.configured)return applicationControls()+empty('Membership applications are currently unavailable.');
  const next=data.nextCursor,now=Date.now();
  const fields=[['Email','email'],['Phone','phone'],['Birthday','birthdate'],['Address','address'],['Reason for joining','reason'],['Terms / Privacy consent','consent'],['Email subscription status','subscription'],['Referral code','referral'],['Submitted','submitted']];
  const unverified=data.unverified||[];
  const failedCount=unverified.filter(item=>item.verifyStatus==='Delivery failed').length;
  const waitingSummary='<summary><span class="hub-application-waiting-title"><span>Awaiting email verification ('+unverified.length+')</span>'+(failedCount?'<span class="hub-verify-badge is-failed">'+failedCount+' failed</span>':'')+'</span>'+disclosureArrow+'</summary>';
  const waiting='<details class="archive-toggle hub-application-waiting">'+waitingSummary+'<div class="archive-list">'+
   (unverified.length?unverified.map(item=>unverifiedCard(item,fields,now)).join(''):'<p class="archive-empty portal-empty-state">No applicants are waiting for email verification.</p>')+
   '</div></details>';
  return applicationControls()+
   (!data.canDecide?'<p class="muted">You can view applications, but cannot approve or reject them right now.</p>':'')+
   (data.items.length?data.items.map(item=>details(item.name,applicationFields(item,fields)+
    (data.canDecide?'<div class="hub-tools">'+button('application-decision','Approve',item.id,'approve','primary')+button('application-decision','Reject',item.id,'reject')+button('application-decision','Reject and block',item.id,'block')+'</div>':''))).join(''):empty('No pending membership applications.'))+
   (next!=null?button('applications-next','Load more','',String(next)):'')+waiting;
 }
 function renderView() {
  content.innerHTML=renderers[view]();
  if(view==='onboarding')updateStartActions(content);
  if(view==='rules')syncRuleControls(content.querySelector('[data-rule-rows]'));
  if(view==='events')updateEventUrgency(content);
  if(view==='events'||view==='opportunities'){
   for(const editor of content.querySelectorAll('form[data-hub-form=activity]')){
    syncActivityRequirements(editor);syncEndRequirements(editor);syncOccurrenceControls(editor);
   }
  }else if(view==='engagement'){
   for(const editor of content.querySelectorAll('form[data-hub-form=poll]'))syncOccurrenceControls(editor);
  }
 }

 async function openResource(id,scope='member') {
  if (!resourcePattern.test(id)) return;
  const version=sessionVersion, jump=++resourceJumpRevision, initialListing=resources.revision;
  let navigation=++portalNavigationRevision;
  const current=()=>version===sessionVersion && jump===resourceJumpRevision && navigation===portalNavigationRevision && authenticated();
  const result=await request('resources/'+id+'/location?scope='+scope);
  if (!current() || initialListing!==resources.revision) return;
  const old=$('resourcesDialog');
  updateResourceScopeControl();
  showPortalPage(old,'library',scope==='member'?'#resource-'+id:'');
  navigation=portalNavigationRevision;
  resources.scope=scope;$('resourcesScope').value=scope;
  const folder=result.path.length>1?result.path.at(-1).id:null;
  const listing=openResourceFolder(folder), listingRevision=resources.revision;
  await listing;
  if (!current() || listingRevision!==resources.revision || !old.open || resources.scope!==scope || resources.folderId!==folder) return;
  if (!resources.fileById.has(id)) {
   // The renderer indexes append-only file and card arrays. A deep link can
   // refer to a later page, so append the verified file without shifting them.
   resources.fileById.set(id,result.file);resources.files.push(result.file);
   renderResourceFiles();
   $('resourcesMessage').textContent='';
  }
  const row=$('resource-'+id);
  if (row) { row.classList.add('hub-highlight');row.focus();row.scrollIntoView?.({block:'nearest'}); }
 }

 const extraNotices=document.createElement('div');
 extraNotices.className='hub-extra-notices';
 $('notificationsList').before(extraNotices);
 const noticeText = {
  resource:'A file was added to the resource library.',
  submission_pending:'A volunteer opportunity was submitted for review.',
  submission_approved:'Your volunteer opportunity was approved.',
  submission_denied:'Your volunteer opportunity was declined.',
  approved:'Your volunteer signup was approved.',
  denied:'Your volunteer signup was reviewed.',
  archived:'A volunteer opportunity you signed up for was archived.',
  withdrawn:'An organizer withdrew your volunteer signup.',
  cancelled:'An event you responded to was cancelled.',
  reminder:'An event you’re attending starts within 24 hours.',
  rescheduled:'An event you responded to was rescheduled.'
 };
 let announcementNotices=[];
 function renderNotices() {
  if (!authenticated()) return;
  const items=[
   ...hubNotices.map(item=>({...item,at:Date.parse(item.created_at),action:'hub-notice',message:item.kind==='integration'?(item.reason.startsWith('integration_cleared-')?'Integration check passed: ':'Integration issue: ')+(item.integration_name||'Portal integration'):item.automation_message||noticeText[item.kind==='resource'?'resource':item.reason.split('-')[0]] || 'You have a membership update.'})),
   ...announcementNotices.map(item=>({...item,at:Date.parse(item.created_at),action:'announcement',message:'Announcement: '+item.title}))
  ].sort((a,b)=>b.at-a.at);
  const html=items.map(item=>`<button type="button" class="notification-item hub-notice${item.read_at?'':' unread'}" data-hub="${item.action}" data-item="${esc(item.id)}">
   <span>${esc(item.message)}</span><time datetime="${esc(item.created_at)}">${esc(dateTimeString(item.created_at))}</time></button>`).join('')+
   (hubCursor?button('older-hub','Older membership updates','','','text-btn'):'');
  cardList(extraNotices,html);
  // Portal alerts and member activity arrive from separate endpoints. Merge
  // their rendered rows so the notification center is chronological as one list.
  const list=$('notificationsList');
  // Remove the previous hub rows first; the regular notification renderer may
  // reuse its DOM when its own data has not changed.
  list.querySelectorAll(':scope > [data-hub="older-hub"]').forEach(item=>item.remove());
  for(const item of list.querySelectorAll(':scope > .notification-item')){
   const action=item.querySelector('[data-hub]');
   if(action&&action.dataset.hub!=='notice')item.remove();
  }
  const rows=[...list.children,...extraNotices.children].filter(item=>item.matches('.notification-item'));
  if(rows.length){
   rows.sort((a,b)=>Date.parse(b.querySelector('time')?.dateTime||'')-Date.parse(a.querySelector('time')?.dateTime||''));
   const older=[...extraNotices.children].filter(item=>!item.matches('.notification-item'));
   list.replaceChildren(...rows,...older);
  }
 }

 async function loadNotices(older=false) {
  if (!authenticated() || noticeRequest || (older && !hubCursor)) return;
  const version=sessionVersion;
  const pending=request('notices'+(older?'?before='+hubCursor:''));
  noticeRequest=pending;
  try {
   const {items,nextCursor}=await pending;
   if (version!==sessionVersion || noticeRequest!==pending) return;
   hubNotices=older?[...hubNotices,...items]:items;
   hubCursor=nextCursor;hubNeedsRefresh=false;
   renderNotices();
  } catch(error) { if (version===sessionVersion && noticeRequest===pending) notice(error.message); }
  finally { if (noticeRequest===pending) noticeRequest=null; }
 }

 let unreadAnnouncements=null;
 function onNotificationCounts(counts) {
  updateEventUrgency($('hubEvents'));
  if(view==='events')updateEventUrgency(content);
  if (!dashboardPending && Date.now()-dashboardCheckedAt>=60000) void refreshDashboard();
  const hubCount=counts.hub_unread ?? 0;
  const announcementCount=counts.announcement_unread ?? 0;
  const latest=counts.hub_latest_id??null;
  if (hubCount!==unreadHub||latest!==latestHubId) {
   unreadHub=hubCount;latestHubId=latest;
   // A list requested before the count changed may not contain the new state.
   invalidateNoticeList();
  }
  if (announcementCount!==unreadAnnouncements) {
   if (unreadAnnouncements!==null) void window.TMCContent?.refreshAnnouncementList(true);
   unreadAnnouncements=announcementCount;
  }
  if (hubNeedsRefresh && !$('notificationsPanel').classList.contains('hidden')) void loadNotices();
 }

 function updateAnnouncements(items) {
  requiredAnnouncement=items.find(item=>item.requires_ack&&!item.is_acknowledged)??null;
  renderDashboardPriority();
  announcementNotices=firstUnread(items,8);
  announcements(announcementNotices);
  renderNotices();
 }

 function noticeRead() {
  notifications.unread=Math.max(0,notifications.unread-1);
  renderNotifications();
  void refreshNotifications({force:true});
 }

 function invalidateNoticeList() {
  noticeRequest=null;hubNeedsRefresh=true;
 }

 function allNoticesRead() {
  invalidateNoticeList();
  const at=new Date().toISOString();
  hubNotices=hubNotices.map(item=>({...item,read_at:item.read_at||at}));
  announcementNotices=[];
  renderNotices();
  void window.TMCContent?.refreshAnnouncementList(true);
 }

 async function openNotice(action,id) {
  if (!validId(id)) return;
  const version=sessionVersion,navigation=++portalNavigationRevision;
  const own=action==='notice';
  const jump=++taskJumpRevision;
  const cache=own?notifications.items:hubNotices;
  const item=cache.find(entry=>entry.id===id);
  toggleNotifications(false);
  const endpoint=own?'/api/notifications/':'/api/hub/notices/';
  const target=await api(endpoint+id+'/open',{method:'POST'});
  if (version!==sessionVersion) return;
  if (!own && (!item || !item.read_at)) invalidateNoticeList();
  if (item && !item.read_at) {
   item.read_at=new Date().toISOString();
   if (!own) {
    for(const row of $('notificationsList').querySelectorAll('[data-hub="hub-notice"]'))if(row.dataset.item===String(id))row.classList.remove('unread');
    renderNotices();
   }
   noticeRead();
  } else if (!item) void refreshNotifications({force:true});
  if (jump!==taskJumpRevision || navigation!==portalNavigationRevision || !authenticated()) return;
  if (own) return goToAssignment(target.id,target,jump);
  if (target.kind==='resource') return openResource(target.id);
  if (target.kind==='integration') return open('diagnostics');
  if (target.kind==='automation') return target.reason==='weekly'?navigatePortal('home'):undefined;
  if (validId(target.id)) return open(target.kind==='event'?'events':'opportunities',target.id);
 }

 async function openHash() {
  if (!authenticated()) return;
  const hash=location.hash;
  if (lastHash===hash) return;
  lastHash=hash;
  const match=entryLink();
  if (!match) return;
  const [,kind,id]=match;
  if (kind==='announcement') return;
  try {
   if (kind==='resource') await openResource(id);
   else if (kind==='task') await goToAssignment(id);
   else if (kind==='notice'||kind==='hub-notice') await openNotice(kind,id);
   else await open(kind==='event'||kind==='event-registration'?'events':'opportunities',id,false,false,kind==='event-registration');
  } catch(error) { if (authenticated()) notice(error.message); }
 }

 function clear() {
  closeLocationSearch();
  revision++;taskRevision++;taskJumpRevision++;resourceJumpRevision++;highlightedAssignment=null;
  dashboard=null;dashboardPending=null;dashboardPerson=null;lastHash=null;dashboardCheckedAt=0;
  renderApplicationCount();
  nextAssignment=null;requiredAnnouncement=null;$('hubPriority').hidden=true;
  pendingEventResponses.clear();
  registrationDrafts.clear();
  view='';focused='';data=null;month=null;past=false;renderedLists.clear();
  unreadHub=null;latestHubId=null;unreadAnnouncements=null;hubNotices=[];hubCursor=null;noticeRequest=null;
  hubNeedsRefresh=true;announcementNotices=[];
  cardRevision++;cardDialog.close();cardContent.replaceChildren();
  recapDialog.close();recapDialog.replaceChildren();dialog.close();taskDialog.close();content.replaceChildren();$('hubAssignmentContent').replaceChildren();
  $('hubAssignmentTitle').textContent='Assignment';$('hubWelcome').textContent='My dashboard';
  for (const id of ['hubAssignments','hubEvents','hubVolunteer','hubUpdates','hubPriorityAction','hubOrgAlertsList']) $(id)?.replaceChildren();
  if($('hubOrgAlerts'))$('hubOrgAlerts').hidden=true;
  extraNotices.replaceChildren();$('hubGettingStarted').classList.add('hidden');
  $('hubDashboardSetupCount').textContent='';
 }

 function findRosterRecord(id,includeOther=true){
  return data?.items?.find(item=>same(item.id,id))||(includeOther&&data?.otherAccounts?.find(item=>same(item.id,id)));
 }
 async function reopenWithStatus(token,version,args,message,timeout=0,guard=()=>true){
  if(!fresh(token,version))return;
  const opened=await open(...args);
  if(fresh(opened,version)&&guard()&&!$('hubStatus').textContent)status(message,timeout);
  return opened;
 }
 const quickActions={
  announcements:()=>$('shortcutUpdates').click(),
  library:()=>$('shortcutResources').click(),
  preferences:()=>$('openSettings').click(),
  task:({item})=>openTask(item),
  'task-workspace':({item,value})=>goToAssignment(item,{status:value}),
  resource:({item})=>openResource(item,resources.scope),
  notice:({hub,item})=>openNotice(hub,item),
  'hub-notice':({hub,item})=>openNotice(hub,item),
  'older-hub':()=>loadNotices(true),
  print:()=>window.print(),
  participants:({item},target)=>participants(item,target),
  'download-qr':()=>downloadReferralQR(data.qr)
 };
 async function action(details,target) {
  const {hub:code,item:id,value}=details;
  if(view==='roster'&&canAccessRoster()&&['roster-add','roster-edit','roster-dashboard'].includes(code)){
   if(code==='roster-add'){if(canDo('members'))openPerson();return;}
   const item=findRosterRecord(id,canDo('members'));
   if(!item)return;
   const version=sessionVersion,token=revision,editRevision=++rosterEditRevision,editorRevision=personEditorRevision;
   const current=()=>fresh(token,version)&&view==='roster'&&canAccessRoster()&&editRevision===rosterEditRevision&&editorRevision===personEditorRevision;
   let person=item;
   if(canDo('members')){
    person=state.people.find(p=>same(p.id,id));
    if(!person){await reload();if(!current()||!canDo('members'))return;person=state.people.find(p=>same(p.id,id));}
    if(!person)throw Error('This account is unavailable. Refresh the roster.');
   }
   if(code==='roster-dashboard'){if(canDo('members'))openAdminMemberDashboard(person.id);return;}
   if(person.is_active===false){if(canDo('members'))openPerson(person,null,item);return;}
   try{
    const membership=await request('members/'+id);
    if(current())openPerson(person,membership,item);
   }catch(error){if(current())throw error;}
   return;
  }
  if (code==='participation-preferences') return open('onboarding','',false,true);
  if(code==='event-recap'&&validId(id)&&view==='events'&&data?.canManage){
   const item=data.item?.id===id?data.item:data.items?.find(event=>event.id===id);
   if(item)showRecap(item);
   return;
  }
  if (code==='edit-event'&&validId(id)&&view==='events'&&data?.canManage) return open('events',id,false,true);
  if(code==='retry-page')return open(view,focused,true,value==='expand',value==='registration');
  if(code==='rsvp')return saveEventResponse(id,value,target);
  if(code==='memory-reservation'&&state.admin&&view==='diagnostics'&&data?.memoryReservation){
   const token=revision,version=sessionVersion;
   if(!['on','off'].includes(value))return;
   if(value==='on'&&!window.confirm('Enable artificial RAM reservation? This consumes resources without improving portal performance and may not prevent Oracle reclamation.'))return;
   await request('diagnostics/memory-reservation','PATCH',{enabled:value==='on'});
   if(fresh(token,version)&&state.admin)await open('diagnostics');
   return;
  }
  if(code==='card'||code==='retry-card')return openMembershipCard();
  if (Object.hasOwn(renderers,code)) return open(code,validId(id)?id:'');
  if(canDo('content')&&view==='rules'&&['rule-add','rule-remove','rule-move'].includes(code)){
   const rows=target.closest('form')?.querySelector('[data-rule-rows]');
   if(!rows)return;
   const row=target.closest('[data-rule-row]');
   if(code==='rule-add'){
    if(rows.children.length>=20)throw Error('A maximum of 20 rules is allowed.');
    rows.insertAdjacentHTML('beforeend',ruleEditorRow());
    rows.lastElementChild.querySelector('input').focus();
   }else if(row&&code==='rule-remove'){
    if(rows.children.length<=1)throw Error('At least one rule is required.');
    const neighbor=row.nextElementSibling||row.previousElementSibling;
    row.remove();neighbor?.querySelector('input').focus();
   }else if(row&&code==='rule-move'){
    const sibling=value==='up'?row.previousElementSibling:row.nextElementSibling;
    if(sibling)rows.insertBefore(value==='up'?row:sibling,value==='up'?sibling:row);
   }
   syncRuleControls(rows);
   if(row?.isConnected&&target.classList.contains('hidden'))row.querySelector('input').focus();
   return;
  }
  if(canDo('content')&&view==='offers'&&code==='offer-action'&&data?.items.some(x=>x.id===id)){
   if(value==='remove'&&!window.confirm('Remove this member offer?'))return;
   const token=revision,version=sessionVersion;
   await request('offers','PATCH',{revision:data.revision,action:value,id});
   if(fresh(token,version)&&canDo('content'))await open('offers');
   return;
  }
  if(code==='rules-acknowledge'&&view==='rules'&&!data?.acknowledged){
   const token=revision,version=sessionVersion;
   await apiJson('/api/rules/acknowledge','POST',{version:data.version});
   if(version===sessionVersion){void window.TMCContent?.refreshRules(true);void refreshDashboard(true);}
   if(fresh(token,version))await open('rules');
   return;
  }
  if(code==='applications-next'&&canDo('members')&&view==='applications'){
   const token=revision,version=sessionVersion;
   const page=await request('portal-applications?before='+encodeURIComponent(value));
   if(fresh(token,version)&&canDo('members')){data={...page,items:[...new Map([...data.items,...page.items].map(item=>[item.id,item])).values()]};renderView();}
   return;
  }
  if(code==='roster-email'&&canDo('members')&&view==='roster'){
   const applicant=(data?.applicants||[]).find(item=>same(item.applicationId,id));
   const select=target.closest('[data-roster-applicant]')?.querySelector('[data-roster-email-kind]');
   const kind=select?.value,option=(applicant?.options||[]).find(item=>item.kind===kind);
   if(!applicant?.applicationId||!option||option.disabled)return;
   if(!window.confirm('Send the '+option.label.toLowerCase()+' email to '+applicant.email+'?'))return;
   const token=revision,version=sessionVersion;
   const resend=await request('portal-applications/'+applicant.applicationId+'/resend','POST',{kind});
   if(fresh(token,version)&&canDo('members'))await reopenWithStatus(token,version,['roster'],resend?.simulated?'Email queued (simulated in preview).':'Email queued for delivery.',5000,()=>canDo('members'));
   return;
  }
  if(code==='application-dismiss'&&canDo('members')&&['applications','roster'].includes(view)){
   const rosterView=view==='roster';
   const item=rosterView?data?.applicants?.find(x=>same(x.applicationId,id)&&x.status==='unverified'):data?.unverified?.find(x=>x.id===id);
   if(!item||!window.confirm('Dismiss this application from the list? The applicant can still verify their email.'))return;
   const token=revision,version=sessionVersion;
   await request('portal-applications/'+id,'POST',{decision:'dismiss'});
   if(fresh(token,version)&&canDo('members')){
    if(rosterView)data={...data,applicants:data.applicants.filter(x=>!same(x.applicationId,id))};
    else data={...data,unverified:data.unverified.filter(x=>x.id!==id)};
    renderView();
    const list=content.querySelector(rosterView?'.hub-roster-applicants':'.hub-application-waiting');
    if(list)list.open=true;
   }
   return;
  }
  if(code==='application-resend'&&canDo('members')&&view==='applications'){
   const item=data?.unverified?.find(x=>x.id===id);
   if(!item||!window.confirm('Resend the verification email to '+item.email+'?'))return;
   const token=revision,version=sessionVersion;
   const resend=await request('portal-applications/'+id+'/resend','POST',{kind:'verify'});
   if(fresh(token,version)&&canDo('members')){
    const opened=await reopenWithStatus(token,version,['applications'],resend?.simulated?'Verification email queued (simulated in preview).':'Verification email queued for delivery.',5000,()=>canDo('members'));
    if(fresh(opened,version)&&view==='applications'&&canDo('members')){
     const card=[...content.querySelectorAll('button[data-hub="application-resend"]')].find(b=>b.dataset.item===id)?.closest('details');
     if(card){card.closest('.hub-application-waiting').open=true;card.open=true;}
    }
   }
   return;
  }
  if(code==='application-decision'&&canDo('members')&&view==='applications'){
   const item=data?.items.find(x=>x.id===id);
   const decisions={
    approve:['Approve this membership application?','Application approved.'],
    reject:['Reject this membership application? The applicant will be able to apply again with the same email.','Application rejected.'],
    block:['Reject and block this applicant from applying again with the same email?','Applicant blocked.']
   };
   const choice=decisions[value];
   if(!item||!data.canDecide||!choice||!window.confirm(choice[0]))return;
   const token=revision,version=sessionVersion;
   try{await request('portal-applications/'+id,'POST',{decision:value});}
   catch(error){
    if(error.status===409&&version===sessionVersion&&canDo('members'))void refreshDashboard(true);
    throw error;
   }
   if(fresh(token,version)&&canDo('members')){
    await reopenWithStatus(token,version,['applications'],choice[1],value==='approve'?5000:0,()=>canDo('members'));
   }else if(version===sessionVersion&&canDo('members'))void refreshDashboard(true);
   return;
  }
  if (code==='back') return open(value,'',false,view==='opportunities'&&['pending','denied'].includes(data?.item?.review_status));
  if (code==='tasks') return openMyTasks();
  if (code==='team-tasks') {
   navigatePortal('tasks');
   state.view='current';state.overdueOnly=false;state.upcomingOnly=false;
   state.mineOnly=!(canDo('assignments')||state.admin||state.gateType!=='other');
   memberAssignmentFilter=null;
   if($('peopleSearch'))$('peopleSearch').value='';
   render();
   $('taskPageTitle')?.focus({preventScroll:true});
   return;
  }
  if (code==='announcement' && validId(id)) {
   toggleNotifications(false);
   return window.TMCContent?.focusAnnouncement(id,true);
  }
  if(Object.hasOwn(quickActions,code))return quickActions[code](details,target);
  if (code==='more-favorites') {
   const token=revision,version=sessionVersion;
   const page=await request('resources?scope='+resources.scope+'&offset='+encodeURIComponent(value));
   if (!fresh(token,version)) return;
   data={...data,favorites:[...data.favorites,...page.favorites],nextOffset:page.nextOffset};
   renderView();
   content.querySelector('[data-hub="more-favorites"]')?.focus();
   return;
  }
  if (code==='favorite') {
   const scope=resources.scope,version=sessionVersion;
   const favorite=target.getAttribute('aria-pressed')!=='true';
   await request('resources/'+id+'?scope='+scope,'PATCH',{favorite});
   if (version!==sessionVersion||scope!==resources.scope||!authenticated())return;
   if (favorite) resources.favoriteIds?.add(id);else resources.favoriteIds?.delete(id);
   if (scope==='member') inFlight.resources=null;
   const current=$('resource-'+id)?.querySelector('[data-hub="favorite"]');
   if(current){current.setAttribute('aria-pressed',String(favorite));current.title=favorite?'Remove favorite':'Add favorite';}
   return;
  }
  if (code==='activity-calendar') {
   const now=displayDateParts(new Date());
   past=false;month=new Date(Date.UTC(now.year,now.month-1,1));
   return open(view,'',true);
  }
  if (code==='month') {
   month=adjacentMonth(month,Number(value));
   return open(view,'',true);
  }
  if (['activity-list','event-archive','opportunity-past'].includes(code)) {
   month=null;past=code!=='activity-list';
   return open(view,'',true);
  }
  if (code==='copy-link'||code==='copy-referral'||code==='copy-calendar') {
   const feed=code==='copy-calendar'?$('hubCalendarUrl'):null;
   const text=feed?feed.value:code==='copy-link'?data.link:data.code;
   const token=revision,version=sessionVersion;
   if (await copyText(text)) { if(fresh(token,version))status('Copied.'); return; }
   if(!fresh(token,version)||!target.isConnected)return;
   if (feed) { feed.focus();feed.select();status('Calendar URL selected.'); }
   else window.prompt('Copy this text',text);
   return;
  }
  if (code==='poll-responses') {
   const token=revision,version=sessionVersion;
   const {items}=await request('polls/'+id+'/responses');
   if (!fresh(token,version)) return;
   const poll=data.polls.find(p=>p.id===id);
   $('hub-poll-'+id).innerHTML=items.map(item=>'<p>'+esc(item.name+': '+poll.options[item.option_index])+'</p>').join('')||empty('No votes yet.');
   return;
  }
  if (code==='review-opportunity'&&value==='denied'&&!confirm('Decline this opportunity?'))return;
  if (code==='archive' && !confirm(view==='events'?'Cancel this event?':'Archive this opportunity?')) return;
  if (code==='poll-close' && !confirm('End voting for this poll?')) return;
  if (code==='referral-review' && !confirm('Disqualify this referral?')) return;
  const token=revision,version=sessionVersion,section=view,focus=focused;
  if (code==='signup') await request(section+'/'+id+'/response','POST',{response:value});
  else if (code==='archive') await request(section+'/'+id,'DELETE');
  else if (code==='review-opportunity'&&section==='opportunities'&&data.canManage&&data.item?.id===id)
   await request(section+'/'+id+'/review','PATCH',{decision:value,revision:data.item.revision});
  else if (code==='decision') {
   const [activity,person]=id.split('/');
   await request(section+'/'+activity+'/participants/'+person,'PATCH',{response:value});
   if (fresh(token,version)) await participants(activity);
   void refreshDashboard(true);
   return;
  } else if (code==='dismiss') {
   const dismissed=value==='yes';
   status('');
   await request('profile','PATCH',{onboarding_dismissed:dismissed});
   if (!fresh(token,version)) return;
   data.profile.onboarding_dismissed=dismissed;
   target.dataset.value=dismissed?'no':'yes';
   target.textContent=dismissed?'Show setup reminder':'Hide setup reminder';
   void refreshDashboard(true);
   return;
  } else if (code==='poll-close') await request('polls/'+id+'/close','POST');
  else if (code==='referral-review') await request('recruitment/referrals/'+id,'PATCH',{status:value});
  else if (code==='reward-referral') await request('recruitment/referrals/'+id+'/reward','POST');
  else return;
  if(version===sessionVersion&&code==='review-opportunity'){
   void refreshDashboard(true);
   invalidateNoticeList();
   void refreshNotifications({force:true});
  }
  if (!fresh(token,version)) return;
  if(code==='review-opportunity'){
   await reopenWithStatus(token,version,['opportunities','',false,true],value==='approved'?'Opportunity published.':'Submission declined.');
   return;
  }
  void refreshDashboard(true);
  if (code==='signup') void reload({background:true}).catch(()=>{});
  await open(section,code==='archive'?'':focus,true);
 }

 function closeSearch(search) {
  if(!search)return;
  clearTimeout(search.timer);
  search.popup.classList.add('hidden');
  search.field.setAttribute('aria-expanded','false');
  search.field.removeAttribute('aria-activedescendant');
 }
 function highlightSearch(search,index) {
  search.list.children[search.active]?.setAttribute('aria-selected','false');
  search.active=index;
  const option=search.list.children[index];
  if(option){
   option.setAttribute('aria-selected','true');
   search.field.setAttribute('aria-activedescendant',option.id);
   option.scrollIntoView?.({block:'nearest'});
  }else search.field.removeAttribute('aria-activedescendant');
 }

 function cachedRosterText(row){
  let cached=rosterSearchCache.get(row);
  if(!cached){
   const name=row.querySelector('.hub-roster-name');
   cached={
    searchableName:personSearchText(name.firstElementChild?.textContent||name.textContent),
    fullText:personSearchText(name.textContent)
   };
   rosterSearchCache.set(row,cached);
  }
  return cached;
 }
 function updateRoster(){
  if(view!=='roster')return;
  const query=personSearchText(content.querySelector('[name=rosterSearch]')?.value||''),tokens=query.split(' ');
  const sort=content.querySelector('[name=rosterSort]')?.value||'name';
  const participation=content.querySelector('[name=rosterParticipation]')?.value||'all';
  for(const [name,defaultValue,label] of [['rosterSort','name','Sort'],['rosterParticipation','all','Filter']]){
   const select=content.querySelector('[name='+name+']'),caption=select?.closest('label')?.querySelector('span');
   if(caption)caption.textContent=select.value===defaultValue?label:select.selectedOptions[0]?.textContent||label;
  }
  let count=0,total=0;
  const compareRosterOrder=(a,b)=>{
   if(sort==='name'||sort==='name_desc')return (sort==='name_desc'?-1:1)*rosterNameOrder.compare(a.dataset.memberName,b.dataset.memberName);
   const left=a.dataset.memberDate,right=b.dataset.memberDate;
   if(!left&&!right)return rosterNameOrder.compare(a.dataset.memberName,b.dataset.memberName);
   if(!left)return 1;if(!right)return -1;
   return (sort==='newest'?-1:1)*left.localeCompare(right);
  };
  const matchRank=row=>{
   const {searchableName,fullText}=cachedRosterText(row);
   if(searchableName===query)return 0;
   const words=searchableName.split(' ');
   if(words[0]===query)return 1;
   if(words.includes(query))return 2;
   const score=nameMatchScore(query,searchableName,tokens);
   return Number.isFinite(score)?score+2:fullText.includes(query)?100:Infinity;
  };
  const groups=[];
  for(const group of content.querySelectorAll('[data-roster-group]')){
   const rows=Array.from(group.querySelectorAll('[data-roster-member]'));
   const ranks=new Map();
   let best=Infinity;
   for(const row of rows){
    const rank=query?matchRank(row):0;
    if(query)ranks.set(row,rank);
    const hidden=rank===Infinity||(participation!=='all'&&row.dataset.participation!==participation);
    if(row.hidden!==hidden)row.hidden=hidden;
    total++;
    if(!hidden){count++;best=Math.min(best,rank);}
   }
   rows.sort((a,b)=>{
    if(query){
     const left=ranks.get(a),right=ranks.get(b);
     if(left!==right)return left-right;
    }
    return compareRosterOrder(a,b);
   });
   syncChildOrder(group.querySelector('ul'),rows);
   group.hidden=best===Infinity;
   groups.push({group,best});
  }
  if(query)groups.sort((a,b)=>a.best===b.best?0:a.best-b.best);
  const applicantRows=content.querySelectorAll('[data-roster-applicant]');
  let anyVisibleApplicant=false;
  for(const row of applicantRows){
   let hidden=false;
   if(query){
    const name=personSearchText(row.dataset.rosterApplicantName||'');
    const email=personSearchText(row.dataset.rosterApplicantEmail||'');
    hidden=!name.includes(query)&&!email.includes(query)&&nameMatchScore(query,name,tokens)===Infinity;
   }
   if(row.hidden!==hidden)row.hidden=hidden;
   if(!hidden)anyVisibleApplicant=true;
  }
  const applicantSection=content.querySelector('.hub-roster-applicants');
  if(applicantSection)applicantSection.hidden=Boolean(query)&&!anyVisibleApplicant;
  const noMatches=content.querySelector('[data-roster-empty]');
  const rosterList=content.querySelector('.hub-roster-list');
  if(rosterList&&noMatches)syncChildOrder(rosterList,groups.map(entry=>entry.group),noMatches);
  if(noMatches)noMatches.hidden=count!==0;
  const label=canDo('members')?'account':'active member';
  const countNode=content.querySelector('[data-roster-count]');
  if(countNode)countNode.textContent=(query||participation!=='all'?count+' of '+total:total)+' '+label+(total===1?'':'s');
 }
 content.addEventListener('input',event=>{
  if(view==='roster'&&event.target.name==='rosterSearch')updateRoster();
  const element=event.target.form;
  if(view==='events'&&element?.dataset.hubForm==='activity'&&event.target.name==='location')lookupLocations(element);
  updateSchedulingFields(event);
 });
 content.addEventListener('change',event=>{
  if(view==='roster'){
   if(event.target.name==='rosterSort'||event.target.name==='rosterParticipation')updateRoster();
   if(event.target.matches('[data-roster-email-kind]')){
    const button=event.target.closest('[data-roster-applicant]')?.querySelector('button[data-hub="roster-email"]');
    if(button)button.disabled=!event.target.value;
   }
  }
  updateSchedulingFields(event);
 });
 content.addEventListener('focusout',event=>{
  const locations=locationSearch;
  if(locations&&locations.element.contains(event.target)&&event.relatedTarget&&!locations.element.contains(event.relatedTarget))closeLocationSearch();
 });
 content.addEventListener('keydown',event=>{
  const search=locationSearch;
  if(!search||event.target!==search.field)return;
  if(event.key==='Escape'){
   event.preventDefault();event.stopPropagation();
   closeLocationSearch();
   return;
  }
  if(!search.items.length)return;
  if(event.key==='ArrowDown'||event.key==='ArrowUp'){
   event.preventDefault();
   const last=search.items.length-1;
   highlightSearch(search,event.key==='ArrowDown'?(search.active+1)%(last+1):search.active<=0?last:search.active-1);
  }else if(event.key==='Enter'&&search.active>=0){
   event.preventDefault();
   chooseLocation(search,search.active);
  }
 });
 function closeLocationSearch() {
  closeSearch(locationSearch);
  locationSearch=null;
 }
 function chooseLocation(search,index) {
  const value=search.items[index];
  if(typeof value!=='string'||locationSearch!==search||!search.element.isConnected)return;
  search.field.value=value;
  closeLocationSearch();
 }
 function lookupLocations(element) {
  closeLocationSearch();
  const field=element.elements.namedItem('location'),query=field.value.trim();
  if(query.length<2)return;
  const popup=element.querySelector('.hub-location-suggestions');
  const list=popup.querySelector('[role=listbox]'),message=popup.querySelector('[role=status]');
  const search={element,field,popup,list,items:[],active:-1,timer:null};
  locationSearch=search;list.replaceChildren();message.textContent='Searching saved locations…';
  popup.classList.remove('hidden');field.setAttribute('aria-expanded','true');
  const token=revision,version=sessionVersion;
  const current=()=>locationSearch===search&&fresh(token,version)&&element.isConnected&&field.value.trim()===query;
  const load=async()=>{
   if(!current())return;
   try{
    const {items}=await request('events/locations?q='+encodeURIComponent(query));
    if(!current())return;
    search.items=items;
    list.innerHTML=items.map((item,i)=>'<button type="button" tabindex="-1" role="option" aria-selected="false" id="hubLocationOption-'+i+'" data-location-option="'+i+'">'+esc(item)+'</button>').join('');
    message.textContent=items.length?'':'No saved locations match.';
   }catch(error){if(current())message.textContent=error.message;}
  };
  search.timer=setTimeout(load,180);
 }
 function syncActivityRequirements(element) {
  const fields=element.elements;
  if(view!=='events') return;
  fields.location.required=fields.mode.value!=='remote';
  const published=fields.namedItem('published');
  if(published){
   const publicAudience=fields.audience.value==='all';
   published.closest('label').hidden=!publicAudience;
   element.querySelector('[data-public-event-warning]').hidden=!publicAudience||!published.checked;
  }
 }

 content.addEventListener('click',event=>{
  const add=event.target.closest('[data-poll-add]');
  if(!add||add.disabled||!authenticated())return;
  const fields=add.form.querySelector('[data-poll-options]');
  const count=fields.children.length;
  if(count>=MAX_POLL_OPTIONS)return;
  fields.insertAdjacentHTML('beforeend',pollOptionField(count+1));
  add.disabled=count+1>=MAX_POLL_OPTIONS;
  fields.lastElementChild.querySelector('input').focus();
 });

 function updateSchedulingFields(event){
  const element=event.target.form,mode=element?.dataset.hubForm,name=event.target.name?.replace(/_time$/,'');
  const committed=event.type==='change';
  if(mode==='activity'&&name==='ends')syncEndRequirements(element);
  if((mode==='activity'&&['starts','ends','deadline'].includes(name))||(mode==='poll'&&name==='closes')){
   syncOccurrenceControls(element);
   // The shared time-zone label represents the start (or deadline), not the end.
   if(committed&&name!=='ends')refreshZoneLabels(element,element.elements.namedItem(name));
  }
  if(!committed)return;
  if(mode==='activity'&&['mode','audience','published'].includes(name))syncActivityRequirements(element);
  if((mode==='activity'||mode==='poll')&&['time_zone','occurrence'].includes(name)){
   const field=element.elements.namedItem(mode==='poll'?'closes':view==='events'?'starts':'deadline');
   if(name==='time_zone')syncOccurrenceControls(element);
   if(field)refreshZoneLabels(element,field);
  }
 }
 content.addEventListener('invalid',event=>{
  const element=event.target.form;
  if(element?.dataset.hubForm!=='activity')return;
  for(let panel=event.target.closest('details');panel;panel=panel.parentElement.closest('details'))panel.open=true;
  if(element.querySelector(':invalid')!==event.target)return;
  const label=event.target.closest('label')?.firstChild?.textContent?.trim();
  element.querySelector('.hub-form-error').textContent=(label?label+': ':'')+event.target.validationMessage;
 },true);

 const applicationActions='button[data-hub="application-dismiss"],button[data-hub="application-resend"],button[data-hub="application-decision"],button[data-hub="applications-next"],button[data-hub="applications"],button[data-hub="roster-email"]';
 const reviewActions='button[data-hub="review-opportunity"]';
 document.addEventListener('click',async event=>{
  const registration=event.target.closest('[data-event-registration]');
  if(registration&&authenticated()&&event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){
   event.preventDefault();
   if(focused)await openRegistration(focused);
   return;
  }
  const locations=locationSearch;
  if(locations){
   const option=event.target.closest('[data-location-option]');
   if(option&&locations.list.contains(option))chooseLocation(locations,Number(option.dataset.locationOption));
   else if(!locations.element.contains(event.target))closeLocationSearch();
  }
  const target=event.target.closest('button[data-hub],a[data-hub][data-page-link]');
  if (!target || target.disabled || !authenticated()) return;
  if(target.closest('#resourceViewLinks')&&target.getAttribute('aria-current')==='page')return;
  const version=sessionVersion,viewRevision=content.contains(target)?revision:null;
  const code=target.dataset.hub;
  const buttons=content.contains(target)&&['application-dismiss','application-resend','application-decision','applications-next','roster-email'].includes(code)?content.querySelectorAll(applicationActions):
   content.contains(target)&&code==='review-opportunity'?content.querySelectorAll(reviewActions+',form[data-hub-form="activity"] button[type="submit"]'):
   target.tagName==='BUTTON'&&!['participants','rsvp','card'].includes(code)?[target]:[];
  const restore=temporarilyDisable(buttons);
  try { await action(target.dataset,target); }
  catch(error) {
   if (version!==sessionVersion || (viewRevision!==null&&viewRevision!==revision)) return;
   if (dialog.open) status(error.message);else notice(error.message);
  } finally { restore(); }
 });

 const formRequests={
  campaign:({id,body,checked})=>request('recruitment/campaigns'+(id?'/'+id:''),id?'PATCH':'POST',{
   ...body,minimum_days:Number(body.minimum_days),minimum_visits:Number(body.minimum_visits),archived:checked('archived')
  }),
  'referral-campaign':({id,body})=>request('recruitment/referrals/'+id,'PATCH',{status:'approved',campaign_id:body.campaign_id||null}),
  poll:({body,checked,fields})=>request('polls','POST',{
   ...body,anonymous:checked('anonymous'),options:fields.getAll('options').map(s=>s.trim()).filter(Boolean)
  }),
  vote:({id,body})=>request('polls/'+id+'/vote','POST',{option:Number(body.option)}),
  suggestion:({body})=>request('suggestions','POST',body),
  moderate:({id,body})=>request('suggestions/'+id,'PATCH',body)
 };
 content.addEventListener('submit',async event=>{
  const element=event.target;
  if (!element.dataset.hubForm) return;
  event.preventDefault();
  const target=event.submitter || element.querySelector('[type=submit]');
  if (target?.disabled) return;
  const token=revision,version=sessionVersion,section=view,focus=focused;
  const id=element.dataset.item;
  const fields=new FormData(element),body=Object.fromEntries(fields);
  const checked=name=>fields.has(name);
  const mode=element.dataset.hubForm;
  const restore=temporarilyDisable([...(target?[target]:[]),...(mode==='activity'&&section==='opportunities'&&id?content.querySelectorAll(reviewActions):[])]);
  const errorField=element.querySelector('.hub-form-error');
  const originalLabel=target?.textContent;
  if(errorField)errorField.textContent='';
  status('');
  try {
   if(mode==='rules-edit'){
    if(!canDo('content')||section!=='rules')return;
    const rules={intro:body.intro,heading:body.heading,closing:body.closing,note:body.note,items:[...element.querySelectorAll('[data-rule-row]')].map(row=>({label:row.querySelector('[name="label"]').value,text:row.querySelector('[name="text"]').value}))};
    await request('rules','PATCH',{revision:data.revision,rules,requireAcknowledgment:checked('requireAcknowledgment')});
    if(version===sessionVersion)void window.TMCContent?.refreshRules(true);
   }else if(mode==='offer-edit'){
    if(!canDo('content')||section!=='offers')return;
    const image=await offerImage(fields.get('image'));
    if(!fresh(token,version)||!canDo('content')||!element.isConnected)return;
    await request('offers','PATCH',{revision:data.revision,action:id?'update':'add',id,title:body.title,image});
   }else if (mode==='activity') {
    if(target)target.textContent=id?'Saving…':section==='events'?'Creating event…':data.canManage?'Posting…':'Submitting…';
    const unchanged=name=>{
     const field=element.elements.namedItem(name);
     return field&&(field.tagName==='SELECT'?field.selectedOptions[0]?.defaultSelected:activityTime(element,name)===activityTime(element,name,'defaultValue'));
    };
    const selectedOccurrence=name=>{
     const control=element.querySelector('[data-occurrence-for="'+name+'"]');
     return control&&!control.classList.contains('hidden')?element.elements.namedItem(name).value:'earlier';
    };
    if(!unchanged('time_zone')||!unchanged(section==='events'?'starts':'deadline'))body.occurrence=selectedOccurrence('occurrence');
    if(section==='events'&&(!unchanged('time_zone')||!unchanged('ends')))body.end_occurrence=selectedOccurrence('end_occurrence');
    if(section==='events'){
     if(body.ends&&!body.ends_time)throw Error('Enter an end time when specifying an end date.');
     for(const name of ['starts','ends']){
      body[name]=activityTime(element,name);
      delete body[name+'_time'];
     }
    }
    body.capacity=body.capacity?Number(body.capacity):null;
    if('staff_required' in body)body.staff_required=body.staff_required?Number(body.staff_required):null;
    if(id)body.revision=Number(body.revision);
    for (const name of ['approval_required','make_assignment']) body[name]=checked(name);
    if(section==='events'){
     body.published=body.audience==='all'&&checked('published');
     applyPhoto(element,body);
    }
    const result=await request(section+(id?'/'+id:''),id?'PATCH':'POST',body);
    if (!fresh(token,version)) return;
    void refreshDashboard(true);
    const nextId=id||result.item.id;
    await reopenWithStatus(token,version,[section,nextId,true],
     id?'Changes saved.':section==='events'?'Event created.':result.item.review_status==='pending'?'Submitted for approval.':'Opportunity posted.',
     0,()=>view===section&&focused===nextId);
    return;
   }else if(mode==='minutes'){
    const [activity,person]=id.split('/');
    await request(section+'/'+activity+'/participants/'+person,'PATCH',{minutes:Number(body.minutes)});
    if (fresh(token,version)) await participants(activity);
    return;
   }else if(mode==='onboarding'){
    const preferences={interests:body.interests.trim(),skills:body.skills.trim(),participation:body.participation||null,
     recognition_enabled:checked('recognition_enabled')};
    await request('profile','PATCH',preferences);
    if (!fresh(token,version)) return;
    Object.assign(data.profile,preferences);
    status('Preferences saved.');
    return;
   }else if(Object.hasOwn(formRequests,mode)){
    await formRequests[mode]({id,body,fields,checked});
   }else return;
   await reopenWithStatus(token,version,[section,focus,true],'Saved.',0,()=>view===section);
  } catch(error) {
   if(fresh(token,version)&&element.isConnected){
    if(errorField)errorField.textContent=error.message;else status(error.message);
   }
  }
  finally { restore();if(target?.isConnected&&mode==='activity')target.textContent=originalLabel; }
 });

 $('notificationsButton').addEventListener('click',()=>{
  if (!$('notificationsPanel').classList.contains('hidden')) {
   renderNotices();
   if (hubNeedsRefresh) void loadNotices();
  }
 });
 document.addEventListener('visibilitychange',()=>{
  if (authenticated() && document.visibilityState==='visible') void refreshDashboard();
 });
 window.addEventListener('hashchange',openHash);
 cardDialog.addEventListener('close',()=>{if(!cardDialog.open){cardRevision++;cardContent.replaceChildren();}});
 dialog.addEventListener('close',()=>{if(!dialog.open){status('');closeLocationSearch();revision++;data=null;content.replaceChildren();}});
 taskDialog.addEventListener('close',()=>{if(!taskDialog.open){taskRevision++;$('hubAssignmentContent').replaceChildren();}});
 async function refreshRoster(){
  if(!dialog.open||view!=='roster'||!canAccessRoster())return;
  const filters=['rosterSearch','rosterSort','rosterParticipation'];
  const control=name=>content.querySelector('[name='+name+']');
  const values=filters.map(name=>control(name)?.value);
  const [query,sort,participation]=values;
  const version=sessionVersion,token=await open('roster');
  if(!fresh(token,version)||view!=='roster')return;
  filters.forEach((name,i)=>{
   const input=control(name),value=values[i];
   if(input&&value!=null)input.value=value;
  });
  if(query||sort!=='name'||participation!=='all')updateRoster();
 }
 window.TMCHub={onRender,clear,refreshNoticeTimes:renderNotices,announcements:updateAnnouncements,noticeRead,onNotificationCounts,allNoticesRead,
  refreshChecklist:()=>refreshDashboard(true),refreshRoster,openHash,rememberHash:()=>{lastHash=location.hash;},hasEntryLink:()=>Boolean(entryLink())};
 onRender();
})();
