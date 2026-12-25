'use strict';
(() => {
 const emptyContent=()=>({personId:null,items:[],rules:null,unread:null,newFiles:null,pending:0,
  announcementRequest:null,rulesRequest:null,renderedAnnouncements:null,lastDeepLink:null,targetAnnouncementId:null,focusedAnnouncementId:null,newFilesRequest:null});
 const f={...emptyContent(),announcementRevision:0,rulesRevision:0,reportRevision:0,editorRevision:0};
 function trackRequest(key,pending){
  f[key]=pending;
  const clear=()=>{if(f[key]===pending)f[key]=null;};
  void pending.then(clear,clear);
  return pending;
 }
 const alertDialog=$('announcementsDialog');
 const scopeLabel=a=>a.audience==='leadership'?'Leadership':a.audience==='other'?'Members & volunteers':'Everyone';
 // A delegated editor can manage another group's posts without becoming
 // a recipient or being asked to acknowledge them.
 const addressedToMe=item=>state.admin||!item.audience||item.audience==='all'||item.audience===state.gateType;
 function setDashboardText(id,text){
  const element=$(id);
  if(element.textContent!==text)element.textContent=text;
 }
 function renderDashboard(){
  if(!authenticated())return;
  const now=Date.now(),week=now+7*86400000,tasks=tasksFor(state.personId,'current');
  let overdue=0,upcoming=0;
  for(const task of tasks){
   const due=taskDueTimestamp(task);
   if(!Number.isFinite(due))continue;
   if(due<now)overdue++;
   else if(due<=week)upcoming++;
  }
  setDashboardText('dashboardCurrent',String(tasks.length));
  setDashboardText('dashboardUpcoming',String(upcoming));
  setDashboardText('dashboardUnread',f.unread==null?'—':String(f.unread));
  setDashboardText('dashboardNewFiles',f.newFiles==null?'—':String(f.newFiles));
  $('dashboardOverdue').hidden=!overdue;
  $('dashboardPending').hidden=!f.pending;
  setDashboardText('dashboardOverdue',overdue?overdue+' overdue task'+(overdue===1?'':'s'):'');
  setDashboardText('dashboardPending',f.pending?f.pending+' acknowledgment'+(f.pending===1?'':'s')+' to review':'');
  $('dashboardNotice').hidden=!overdue&&!f.pending;
  window.TMCHub?.announcements(state.admin?f.items:f.items.filter(addressedToMe));
 }
 function recalc(){
  let unread=0,pending=f.rules&&!f.rules.acknowledged?1:0;
  for(const item of f.items){
   if(!addressedToMe(item))continue;
   if(!item.is_read)unread++;
   if(item.requires_ack&&!item.is_acknowledged)pending++;
  }
  f.unread=unread;f.pending=pending;
  renderDashboard();
 }
 function markAnnouncementRead(id){
  const item=f.items.find(entry=>entry.id===id);
  if(!item||item.is_read)return false;
  const signature=announcementSignature();
  item.is_read=true;
  const row=$('announcement-'+id);
  const control=row?.querySelector('[data-ann-action="read"]');
  if(control===document.activeElement)row.focus({preventScroll:true});
  control?.remove();
  row?.querySelector('.announcement-pill.pending')?.remove();
  if(f.renderedAnnouncements===signature)f.renderedAnnouncements=announcementSignature();
  recalc();
  return true;
 }
 function confirmAnnouncement(item,action){
  return api('/api/announcements/'+encodeURIComponent(item.id)+'/'+action,
   action==='acknowledge'?{method:'POST',body:JSON.stringify({revision:item.revision})}:{method:'POST'});
 }
 async function refreshAnnouncementList(force=false){
  if(!authenticated())return;
  if(f.announcementRequest&&!force)return f.announcementRequest;
  const version=sessionVersion,revision=++f.announcementRevision;
  const focus=f.focusedAnnouncementId;
  // Background refreshes must not introduce a transient loading banner or
  // shift the visible list. An initial focused load has its own loading state.
  if(f.renderedAnnouncements===null||$('announcementsList').hidden)
   $('announcementsMessage').textContent='Loading announcements…';
  const pending=(async()=>{
   try{
    const result=await api('/api/announcements'+(focus?'?focus='+focus:''));
    if(version!==sessionVersion||revision!==f.announcementRevision)return;
    // Reads are permanent for this account, including across edits and stale GETs.
    const alreadyRead=new Set(f.items.filter(item=>item.is_read).map(item=>item.id));
    f.items=Array.isArray(result.items)?result.items.map(item=>
     !item.is_read&&alreadyRead.has(item.id)?{...item,is_read:true}:item):[];
    recalc();
    renderAnnouncements();
    $('announcementsList').hidden=false;
    if(f.items.length)$('announcementsMessage').textContent='';
    else $('announcementsMessage').innerHTML='<span class="portal-empty-state">There are no announcements yet.</span>';
    if(f.targetAnnouncementId&&alertDialog.open){
     const id=f.targetAnnouncementId;f.targetAnnouncementId=null;
     const row=document.getElementById('announcement-'+id);
     if(row){
      const older=row.closest('#olderAnnouncements');if(older)older.open=true;
      row.classList.add('hub-highlight');row.focus({preventScroll:true});
      $('announcementsList').scrollTop=0;
      row.scrollIntoView?.({block:'nearest'});
      const item=f.items.find(entry=>entry.id===id);
      if(item&&addressedToMe(item)&&!item.is_read){
       try{
        await confirmAnnouncement(item,'read');
        if(version!==sessionVersion)return;
        // A refresh or another notification may have replaced the list while
        // the read request was pending. Update the current row, not a stale one.
        if(markAnnouncementRead(id))window.TMCHub?.noticeRead();
       }catch(error){
        if(version!==sessionVersion||revision!==f.announcementRevision||!alertDialog.open)return;
        if(error.status===409)void refreshAnnouncementList(true);
        else $('announcementsMessage').textContent=error.message;
       }
      }
     }
     else $('announcementsMessage').textContent='This announcement is not available to your account.';
    }
   }catch(error){
    if(version===sessionVersion&&revision===f.announcementRevision){
     $('announcementsList').hidden=false;
     $('announcementsMessage').textContent=error.message;
    }
   }
  })();
  return trackRequest('announcementRequest',pending);
 }
 async function refreshRules(force=false){
  if(!authenticated())return;
  if(f.rulesRequest&&!force)return f.rulesRequest;
  const version=sessionVersion,revision=++f.rulesRevision;
  const pending=(async()=>{
   try{
    const r=await api('/api/rules');
    if(version!==sessionVersion||revision!==f.rulesRevision)return;
    f.rules=r;
    $('rulesStatus').textContent=r.acknowledged?'Acknowledged for current version':'Not yet acknowledged';
    $('rulesReview').classList.toggle('hidden',!canDo('content'));
    recalc();
   }catch(error){
    if(version===sessionVersion&&revision===f.rulesRevision)
     $('rulesStatus').textContent=error.message;
   }
  })();
  return trackRequest('rulesRequest',pending);
 }
 async function updateNewResourceCount(){
  if(!authenticated()||(state.gateType==='other'&&!state.admin))return;
  if(f.newFilesRequest)return f.newFilesRequest;
  const version=sessionVersion;
  const pending=(async()=>{
   try{
    const result=await api('/api/resources/recent-count?scope=member');
    if(version!==sessionVersion)return;
    f.newFiles=result.configured&&Number.isSafeInteger(result.count)&&result.count>=0?result.count:null;
   }catch{if(version!==sessionVersion)return;f.newFiles=null;}
   renderDashboard();
  })();
  return trackRequest('newFilesRequest',pending);
 }
 function announcementSignature(){return JSON.stringify([canDo('announcements'),f.items]);}
 function renderAnnouncements(force=false){
  const signature=announcementSignature();
  if(!force&&signature===f.renderedAnnouncements)return;
  const list=$('announcementsList'),scroll=list.scrollTop;
  const active=document.activeElement,focusedRow=active?.closest('.announcement-row');
  const older=list.querySelector('#olderAnnouncements');
  const restoreOlderFocus=active===older?.firstElementChild;
  const restoreFocus=alertDialog.open&&focusedRow&&list.contains(focusedRow);
  const action=restoreFocus?active.dataset.annAction:null;
  const rows=f.items.map(a=>{
   const id=encodeURIComponent(a.id);
   const recipient=addressedToMe(a),unread=recipient&&!a.is_read;
   const needsAck=recipient&&a.requires_ack&&!a.is_acknowledged;
   const mark=!unread?'':`<button class="${needsAck?'text-btn':'small-btn'}" type="button" data-ann-action="read" data-id="${id}">Mark read</button>`;
   const ack=recipient&&a.requires_ack?(a.is_acknowledged?'<span class="announcement-pill">Acknowledged</span>':
    `<button class="primary" type="button" data-ann-action="ack" data-id="${id}">Acknowledge</button>`):'';
   const admin=canDo('announcements')?`<button class="inline-button icon-control" type="button" data-ann-action="edit" data-id="${id}" aria-label="Edit announcement" title="Edit announcement">${controlIcon('edit')}</button>
    <button class="inline-button" type="button" data-ann-action="archive" data-id="${id}">Archive</button>
    ${a.requires_ack?`<button class="inline-button" type="button" data-ann-action="report" data-id="${id}">Responses</button>`:''}`:'';
   const badges=[a.pinned?'<span class="announcement-pill">Pinned</span>':'',
    unread?'<span class="announcement-pill pending">Unread</span>':''].join(' ');
   return `<article id="announcement-${id}" class="announcement-row${alertDialog.open&&a.id===f.focusedAnnouncementId?' hub-highlight':''}" tabindex="-1">
    <h3 class="announcement-title">${escapeHtml(a.title)} ${badges}</h3>
    <p class="announcement-meta">${escapeHtml(scopeLabel(a))} · ${escapeHtml(dateTimeString(a.created_at))}</p>
    <p class="announcement-body">${escapeHtml(a.body)}</p>
    <div class="announcement-actions">${ack}${mark}${admin}</div>
   </article>`;
  });
  const visibleCount=5,recent=rows.slice(0,visibleCount).join(''),olderRows=rows.slice(visibleCount);
  const expandOlder=older?.open||f.items.slice(visibleCount).some(a=>a.id===f.focusedAnnouncementId||(restoreFocus&&focusedRow.id==='announcement-'+encodeURIComponent(a.id)));
  list.innerHTML=recent+(olderRows.length?
   `<details id="olderAnnouncements" class="hub-details"${expandOlder?' open':''}><summary>Older announcements (${olderRows.length})</summary><div class="older-announcement-list">${olderRows.join('')}</div></details>`:'');
  f.renderedAnnouncements=signature;
  list.scrollTop=scroll;
  if(restoreFocus){
   const row=document.getElementById(focusedRow.id);
   const control=action&&row?[...row.querySelectorAll('[data-ann-action]')].find(button=>button.dataset.annAction===action):null;
   (control||row)?.focus({preventScroll:true});
  }else if(restoreOlderFocus){
   list.querySelector('#olderAnnouncements>summary')?.focus({preventScroll:true});
  }
 }
 function setEditorSaving(saving){
  for(const control of $('announcementsForm').querySelectorAll('input:not([type="hidden"]),textarea,select,button[type="submit"]'))
   control.disabled=saving;
 }
 function resetEditor(){
  f.editorRevision++;
  setEditorSaving(false);
  $('announcementsEditor').classList.add('hidden');
  $('announcementsForm').reset();$('announcementId').value='';
 }
 function editAnnouncement(a){
  f.editorRevision++;
  setEditorSaving(false);
  $('announcementsEditor').classList.remove('hidden');
  $('announcementsEditorHeading').textContent=a?'Edit announcement':'New announcement';
  $('announcementSave').textContent=a?'Update announcement':'Send announcement';
  $('announcementId').value=a?.id||'';
  $('announcementTitle').value=a?.title||'';
  $('announcementBody').value=a?.body||'';
  $('announcementAudience').value=a?.audience||'all';
  $('announcementPinned').checked=!!a?.pinned;
  $('announcementRequiresAck').checked=!!a?.requires_ack;
  $('announcementTitle').focus();
 }
 function openAnnouncements(force=false,hash=''){
  if(!authenticated())return;
  if(!hash&&f.focusedAnnouncementId){clearAnnouncementFocus();force=true;}
  toggleAccountMenu(false);
  showPortalPage(alertDialog,'announcements',hash);
  $('announcementsNew').classList.toggle('hidden',!canDo('announcements'));
  $('rulesReview').classList.toggle('hidden',!canDo('content'));
  if(force||!restoringInitialRoute||f.renderedAnnouncements===null)refreshAnnouncementList(force);
  if(!restoringInitialRoute||!f.rules)refreshRules();
 }
 async function openReport(kind,id){
  if(!authenticated()||!canDo(kind==='rules'?'content':'announcements'))return;
  showPortalPage(alertDialog,'announcements');
  $('acknowledgmentsReport').classList.remove('hidden');
  $('acknowledgmentsReportContent').textContent='Loading responses…';
  $('acknowledgmentsReportHeading').textContent='Acknowledgments';
  const url=kind==='rules'?'/api/rules/acknowledgments':
   '/api/announcements/'+encodeURIComponent(id)+'/acknowledgments';
  const version=sessionVersion,revision=++f.reportRevision;
  try{
   const data=await api(url);
   if(version!==sessionVersion||revision!==f.reportRevision||!alertDialog.open||$('acknowledgmentsReport').classList.contains('hidden'))return;
   $('acknowledgmentsReportHeading').textContent=data.title||'Acknowledgments';
   const persons=Array.isArray(data.people)?data.people:[];
   let done=0;
   for(const person of persons)if(person.acknowledged_at)done++;
   $('acknowledgmentsReportContent').innerHTML=`<p class="muted">${done} of ${persons.length} acknowledged</p>`+
    persons.map(p=>`<div class="acknowledgment-row"><span>${escapeHtml(p.name)} <small>${escapeHtml(p.portal_type)}</small></span>
     <span class="muted">${p.acknowledged_at?'Confirmed '+escapeHtml(dateTimeString(p.acknowledged_at)):'Awaiting confirmation'}</span></div>`).join('');
  }catch(error){if(version===sessionVersion&&revision===f.reportRevision&&alertDialog.open&&!$('acknowledgmentsReport').classList.contains('hidden'))$('acknowledgmentsReportContent').textContent=error.message;}
 }
 function closeReport(){
  f.reportRevision++;
  $('acknowledgmentsReport').classList.add('hidden');
  $('acknowledgmentsReportContent').replaceChildren();
 }
 function onLock(){
  Object.assign(f,emptyContent());
  f.announcementRevision++;f.rulesRevision++;
  $('announcementsList').replaceChildren();$('announcementsList').hidden=false;$('announcementsMessage').textContent='';
  $('rulesStatus').textContent='';closeReport();resetEditor();
  alertDialog.close();
 }
 function openLinkedAnnouncement(){
  if(!authenticated()||!state.personId)return;
  const match=/^#announcement-([1-9][0-9]{0,17})$/.exec(window.location.hash);
  if(!match){f.lastDeepLink=null;return;}
  focusAnnouncement(match[1]);
 }
 function focusAnnouncement(id,again=false){
  const key=String(state.personId)+':'+id;
  if(!again&&f.lastDeepLink===key)return;
  f.lastDeepLink=key;f.targetAnnouncementId=id;f.focusedAnnouncementId=id;
  if(!alertDialog.open)$('announcementsList').hidden=true;
  $('announcementsList').querySelector('.hub-highlight')?.classList.remove('hub-highlight');
  openAnnouncements(true,'#announcement-'+id);
 }
 function onRender(){
  if(!authenticated()||!state.personId)return;
  renderDashboard();
  const personId=String(state.personId),changed=personId!==f.personId;
  f.personId=personId;
  openLinkedAnnouncement();
  if(changed){
   refreshAnnouncementList();
   refreshRules();
   updateNewResourceCount();
  }
 }
 window.addEventListener('hashchange',openLinkedAnnouncement);
 $('dashboardOverdue').addEventListener('click',()=>{
  openMyTasks();state.overdueOnly=true;render();
 });
 $('dashboardPending').addEventListener('click',()=>{
  const item=f.items.find(item=>addressedToMe(item)&&item.requires_ack&&!item.is_acknowledged);
  if(item)focusAnnouncement(item.id);
  else portalLinks.get('rules').click();
 });
 $('shortcutUpdates').addEventListener('click',()=>openAnnouncements());
 $('announcementsRefresh').addEventListener('click',()=>{refreshAnnouncementList(true);refreshRules(true);});
 $('announcementsNew').addEventListener('click',()=>{if(canDo('announcements'))editAnnouncement(null);});
 $('announcementCancel').addEventListener('click',resetEditor);
 $('acknowledgmentsClose').addEventListener('click',closeReport);
 function clearAnnouncementFocus(){
  if(f.focusedAnnouncementId){
   f.announcementRevision++;f.announcementRequest=null;
  }
  f.targetAnnouncementId=null;f.focusedAnnouncementId=null;
  $('announcementsList').hidden=false;
  $('announcementsList').querySelector('.hub-highlight')?.classList.remove('hub-highlight');
 }
 alertDialog.addEventListener('close',()=>{
  if(alertDialog.open)return;
  resetEditor();
  clearAnnouncementFocus();
  const older=$('olderAnnouncements');if(older)older.open=false;
  closeReport();
 });
 $('rulesReview').addEventListener('click',()=>openReport('rules'));

 $('announcementsList').addEventListener('click',async event=>{
  const button=event.target.closest('button[data-ann-action]');if(!button||button.disabled||!authenticated())return;
  const id=button.dataset.id,action=button.dataset.annAction,decodedId=decodeURIComponent(id);
  const item=f.items.find(x=>x.id===decodedId);
  if(!item)return;
  if(action==='edit'){if(canDo('announcements'))editAnnouncement(item);return;}
  if(action==='report'){if(canDo('announcements'))openReport('announcement',item.id);return;}
  if(action==='archive'&&(!canDo('announcements')||!window.confirm('Archive this announcement?')))return;
  const version=sessionVersion,navigation=portalNavigationRevision;button.disabled=true;
  try{
   if(action==='read'||action==='ack')await confirmAnnouncement(item,action==='ack'?'acknowledge':'read');
   else if(action==='archive')await api('/api/announcements/'+id,{method:'DELETE'});
   else return;
   if(version===sessionVersion){
    if(action==='read'||action==='ack')markAnnouncementRead(decodedId);
    await refreshAnnouncementList(true);
    if(version===sessionVersion)void refreshNotifications({force:true});
   }
  }catch(error){
   const current=()=>version===sessionVersion&&navigation===portalNavigationRevision&&alertDialog.open;
   if(!current())return;
   if((action==='read'||action==='ack')&&[404,409].includes(error.status))await refreshAnnouncementList(true);
   if(current())$('announcementsMessage').textContent=error.message;
  }
  finally{button.disabled=false;}
 });
 $('announcementsForm').addEventListener('submit',async event=>{
  event.preventDefault();if(!canDo('announcements')||!authenticated())return;
  const id=$('announcementId').value,button=$('announcementSave');
  if(button.disabled)return;
  const body={title:$('announcementTitle').value,body:$('announcementBody').value,
   audience:$('announcementAudience').value,pinned:$('announcementPinned').checked,
   requires_ack:$('announcementRequiresAck').checked};
  const version=sessionVersion,revision=f.editorRevision;
  const current=()=>version===sessionVersion&&revision===f.editorRevision;
  setEditorSaving(true);
  try{
   await api(id?'/api/announcements/'+encodeURIComponent(id):'/api/announcements',
    {method:id?'PATCH':'POST',body:JSON.stringify(body)});
   if(version!==sessionVersion)return;
   if(current())resetEditor();
   await refreshAnnouncementList(true);
  }catch(error){if(current())$('announcementsMessage').textContent=error.message;}
  finally{if(current())setEditorSaving(false);}
 });
 function onDisplaySettingsChange(){renderDashboard();renderAnnouncements(true);}
 window.TMCContent={onRender,onLock,onResources:updateNewResourceCount,onDisplaySettingsChange,focusAnnouncement,refreshAnnouncementList,refreshRules,openLinkedAnnouncement,rememberHash:()=>{if(!location.hash.startsWith('#announcement-'))f.lastDeepLink=null;}};
 // Home-screen mode is deliberately network-only: no offline copies of private data.
 if('serviceWorker' in navigator&&window.location.protocol==='https:'){
  navigator.serviceWorker.register('/sw.js').catch(()=>{});
 }
 onRender();
})();
