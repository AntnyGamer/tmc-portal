'use strict';
(() => {
 const f={personId:null,items:[],rules:null,unread:null,newFiles:null,pending:0,serial:0,
  announcementRequest:null,rulesRequest:null,announcementRevision:0,rulesRevision:0,renderedAnnouncements:null,reportRevision:0,lastDeepLink:null,targetAnnouncementId:null,focusedAnnouncementId:null,newFilesRequest:null};
 const alertDialog=$('announcementsDialog');
 const scopeLabel=a=>a.audience==='leadership'?'Leadership':a.audience==='other'?'Members & volunteers':'Everyone';
 function setDashboardText(id,text){
  const element=$(id);
  if(element.textContent!==text)element.textContent=text;
 }
 function renderDashboard(){
  if(!authenticated())return;
  const now=Date.now(),week=now+7*86400000,personId=String(state.personId);
  let current=0,overdue=0,upcoming=0;
  // Reuse the task index already built by the main renderer. Fall back to
  // the source list if a dashboard refresh precedes a task render.
  const tasks=indexedTasks===state.tasks&&indexedTaskCount===state.tasks.length?
   tasksFor({id:personId},'current'):state.tasks;
  for(const task of tasks){
   if(String(task.person_id)!==personId||task.status!=='current')continue;
   current++;
   const date=task.due_at?task.due_at:task.due_date?task.due_date+'T23:59:59':null;
   if(!date)continue;
   const due=Date.parse(date);
   if(!Number.isFinite(due))continue;
   if(due<now)overdue++;
   else if(due<=week)upcoming++;
  }
  setDashboardText('dashboardCurrent',String(current));
  setDashboardText('dashboardUpcoming',String(upcoming));
  setDashboardText('dashboardUnread',f.unread==null?'—':String(f.unread));
  setDashboardText('dashboardNewFiles',f.newFiles==null?'—':String(f.newFiles));
  const bits=[];
  if(overdue)bits.push(overdue+' overdue task'+(overdue===1?'':'s'));
  if(f.pending)bits.push(f.pending+' acknowledgment'+(f.pending===1?'':'s')+' awaiting your confirmation');
  setDashboardText('dashboardNotice',bits.join(' · ')||'Your assigned tasks and important updates at a glance.');
  window.TMCHub?.announcements(f.items);
 }
 function recalc(){
  let unread=0,pending=f.rules&&!f.rules.acknowledged?1:0;
  for(const item of f.items){
   if(!item.is_read)unread++;
   if(item.requires_ack&&!item.is_acknowledged)pending++;
  }
  f.unread=unread;f.pending=pending;
  renderDashboard();
 }
 async function refreshAnnouncementList(force=false){
  if(!authenticated())return;
  if(f.announcementRequest&&!force)return f.announcementRequest;
  const version=sessionVersion,serial=f.serial,revision=++f.announcementRevision;
  const focus=f.focusedAnnouncementId;
  // Background refreshes must not introduce a transient loading banner or
  // shift the visible list. An initial focused load has its own loading state.
  if(f.renderedAnnouncements===null||$('announcementsList').hidden)
   $('announcementsMessage').textContent='Loading announcements…';
  const pending=(async()=>{
   try{
    const result=await api('/api/announcements'+(focus?'?focus='+focus:''));
    if(version!==sessionVersion||serial!==f.serial||revision!==f.announcementRevision)return;
    // Reads are permanent for this account, even when an announcement is
    // edited. An older GET may finish after a successful read POST.
    const alreadyRead=new Set();
    for(const item of f.items)if(item.is_read)alreadyRead.add(item.id);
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
      row.classList.add('hub-highlight');row.focus({preventScroll:true});
      // Keep the linked announcement visible below persistent navigation.
      $('announcementsList').scrollTop=0;
      row.scrollIntoView?.({block:'nearest'});
      const item=f.items.find(entry=>entry.id===id);
      if(item&&!item.is_read){
       try{
        await api('/api/announcements/'+id+'/read',{method:'POST'});
        if(version!==sessionVersion||serial!==f.serial)return;
        // A refresh or another notification may have replaced the list while
        // the read request was pending. Update the current row, not a stale one.
        const current=f.items.find(entry=>entry.id===id);
        if(current&&!current.is_read){
         const signature=announcementSignature();
         current.is_read=true;
         const currentRow=document.getElementById('announcement-'+id);
         currentRow?.querySelector('[data-ann-action="read"]')?.remove();
         currentRow?.querySelector('.announcement-pill.pending')?.remove();
         if(f.renderedAnnouncements===signature)f.renderedAnnouncements=announcementSignature();
         recalc();window.TMCHub?.noticeRead();
        }
       }catch(error){if(version===sessionVersion&&serial===f.serial&&revision===f.announcementRevision&&alertDialog.open)$('announcementsMessage').textContent=error.message;}
      }
     }
     else $('announcementsMessage').textContent='This announcement is not available to your account.';
    }
   }catch(error){
    if(version===sessionVersion&&serial===f.serial&&revision===f.announcementRevision){
     $('announcementsList').hidden=false;
     $('announcementsMessage').textContent=error.message;
    }
   }
  })();
  f.announcementRequest=pending;
  const clear=()=>{if(f.announcementRequest===pending)f.announcementRequest=null;};
  void pending.then(clear,clear);
  return pending;
 }
 async function refreshRules(force=false){
  if(!authenticated())return;
  if(f.rulesRequest&&!force)return f.rulesRequest;
  const version=sessionVersion,serial=f.serial,revision=++f.rulesRevision;
  const pending=(async()=>{
   try{
    const r=await api('/api/rules');
    if(version!==sessionVersion||serial!==f.serial||revision!==f.rulesRevision)return;
    f.rules=r;
    $('rulesStatus').textContent=r.acknowledged?'Acknowledged for current version':'Not yet acknowledged';
    $('rulesAcknowledge').disabled=!!r.acknowledged;
    $('rulesReview').classList.toggle('hidden',!state.admin);
    recalc();
   }catch(error){
    if(version===sessionVersion&&serial===f.serial&&revision===f.rulesRevision)
     $('rulesStatus').textContent=error.message;
   }
  })();
  f.rulesRequest=pending;
  const clear=()=>{if(f.rulesRequest===pending)f.rulesRequest=null;};
  void pending.then(clear,clear);
  return pending;
 }
 async function updateNewResourceCount(){
  if(!authenticated()||(state.gateType==='other'&&!state.admin))return;
  if(f.newFilesRequest)return f.newFilesRequest;
  const version=sessionVersion,serial=f.serial;
  const pending=(async()=>{
   try{
    // The root directory contains categories, not the resources inside them.
    // Get an authenticated total from the server's scoped folder traversal.
    const result=await api('/api/resources/recent-count?scope=member');
    if(version!==sessionVersion||serial!==f.serial)return;
    f.newFiles=result.configured&&Number.isSafeInteger(result.count)&&result.count>=0?result.count:null;
   }catch{if(version!==sessionVersion||serial!==f.serial)return;f.newFiles=null;}
   renderDashboard();
  })();
  f.newFilesRequest=pending;
  const clear=()=>{if(f.newFilesRequest===pending)f.newFilesRequest=null;};
  void pending.then(clear,clear);
  return pending;
 }
 function onResources(){
  // Reload the cached tree total when members refresh the resource directory;
  // a single page (or the first 100 alphabetical results) is not a total.
  renderDashboard();
  void updateNewResourceCount();
 }
 function announcementSignature(){return JSON.stringify([state.admin,f.items]);}
 function renderAnnouncements(force=false){
  const signature=announcementSignature();
  if(!force&&signature===f.renderedAnnouncements)return;
  const list=$('announcementsList'),scroll=list.scrollTop;
  const active=document.activeElement,focusedRow=active?.closest('.announcement-row');
  const restoreFocus=alertDialog.open&&focusedRow&&list.contains(focusedRow);
  const action=restoreFocus?active.dataset.annAction:null;
  list.innerHTML=f.items.map(a=>{
   const id=encodeURIComponent(a.id);
   const mark=a.is_read?'':`<button class="small-btn" type="button" data-ann-action="read" data-id="${id}">Mark read</button>`;
   const ack=a.requires_ack?(a.is_acknowledged?'<span class="announcement-pill">Acknowledged</span>':
    `<button class="small-btn" type="button" data-ann-action="ack" data-id="${id}">I have read this</button>`):'';
   const admin=state.admin?`<button class="inline-button" type="button" data-ann-action="edit" data-id="${id}">Edit</button>
    <button class="inline-button" type="button" data-ann-action="archive" data-id="${id}">Archive</button>
    ${a.requires_ack?`<button class="inline-button" type="button" data-ann-action="report" data-id="${id}">Responses</button>`:''}`:'';
   const badges=[a.pinned?'<span class="announcement-pill">Pinned</span>':'',
    !a.is_read?'<span class="announcement-pill pending">Unread</span>':''].join(' ');
   return `<article id="announcement-${id}" class="announcement-row${alertDialog.open&&a.id===f.focusedAnnouncementId?' hub-highlight':''}" tabindex="-1">
    <h3 class="announcement-title">${escapeHtml(a.title)} ${badges}</h3>
    <p class="announcement-meta">${escapeHtml(scopeLabel(a))} · ${escapeHtml(dateTimeString(a.created_at))}</p>
    <p class="announcement-body">${escapeHtml(a.body)}</p>
    <div class="announcement-actions">${mark}${ack}${admin}</div>
   </article>`;
  }).join('');
  f.renderedAnnouncements=signature;
  list.scrollTop=scroll;
  if(restoreFocus){
   const row=document.getElementById(focusedRow.id);
   const control=action&&row?[...row.querySelectorAll('[data-ann-action]')].find(button=>button.dataset.annAction===action):null;
   (control||row)?.focus({preventScroll:true});
  }
 }
 function resetEditor(){
  $('announcementsEditor').classList.add('hidden');
  $('announcementsForm').reset();$('announcementId').value='';
 }
 function editAnnouncement(a){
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
 function openAnnouncements(force=false){
  if(!authenticated())return;
  toggleAccountMenu(false);
  showPortalPage(alertDialog,'announcements');
  $('announcementsNew').classList.toggle('hidden',!state.admin);
  $('rulesReview').classList.toggle('hidden',!state.admin);
  refreshAnnouncementList(force);refreshRules();
 }
 async function openReport(kind,id){
  if(!authenticated()||!state.admin)return;
  showPortalPage(alertDialog,'announcements');
  $('acknowledgmentsReport').classList.remove('hidden');
  $('acknowledgmentsReportContent').textContent='Loading responses…';
  $('acknowledgmentsReportHeading').textContent='Acknowledgments';
  const url=kind==='rules'?'/api/rules/acknowledgments':
   '/api/announcements/'+encodeURIComponent(id)+'/acknowledgments';
  const version=sessionVersion,serial=f.serial,revision=++f.reportRevision;
  try{
   const data=await api(url);
   if(version!==sessionVersion||serial!==f.serial||revision!==f.reportRevision||!alertDialog.open||$('acknowledgmentsReport').classList.contains('hidden'))return;
   $('acknowledgmentsReportHeading').textContent=data.title||'Acknowledgments';
   const persons=Array.isArray(data.people)?data.people:[];
   let done=0;
   for(const person of persons)if(person.acknowledged_at)done++;
   $('acknowledgmentsReportContent').innerHTML=`<p class="muted">${done} of ${persons.length} acknowledged</p>`+
    persons.map(p=>`<div class="acknowledgment-row"><span>${escapeHtml(p.name)} <small>${escapeHtml(p.portal_type)}</small></span>
     <span class="muted">${p.acknowledged_at?'Confirmed '+escapeHtml(dateTimeString(p.acknowledged_at)):'Awaiting confirmation'}</span></div>`).join('');
  }catch(error){if(version===sessionVersion&&serial===f.serial&&revision===f.reportRevision&&alertDialog.open&&!$('acknowledgmentsReport').classList.contains('hidden'))$('acknowledgmentsReportContent').textContent=error.message;}
 }
 function onLock(){
  f.serial++;f.personId=null;f.items=[];f.rules=null;f.unread=null;f.newFiles=null;f.newFilesRequest=null;f.pending=0;
  f.announcementRequest=null;f.rulesRequest=null;f.announcementRevision++;f.rulesRevision++;f.renderedAnnouncements=null;f.reportRevision++;
  f.lastDeepLink=null;f.targetAnnouncementId=null;f.focusedAnnouncementId=null;
  $('announcementsList').replaceChildren();$('announcementsList').hidden=false;$('announcementsMessage').textContent='';
  $('rulesStatus').textContent='';$('acknowledgmentsReportContent').replaceChildren();
  $('acknowledgmentsReport').classList.add('hidden');resetEditor();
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
  // Do not flash an unrelated cached list before the focused response arrives.
  if(!alertDialog.open)$('announcementsList').hidden=true;
  $('announcementsList').querySelector('.hub-highlight')?.classList.remove('hub-highlight');
  openAnnouncements(true);
 }
 function onRender(){
  if(!authenticated()||!state.personId)return;
  renderDashboard();
  if(f.personId!==String(state.personId)){
   f.personId=String(state.personId);
   openLinkedAnnouncement();
   refreshAnnouncementList();
   refreshRules();
   updateNewResourceCount();
  }else openLinkedAnnouncement();
 }
 window.addEventListener('hashchange',openLinkedAnnouncement);
 $('shortcutUpdates').addEventListener('click',()=>openAnnouncements());
 $('announcementsRefresh').addEventListener('click',()=>{refreshAnnouncementList(true);refreshRules(true);});
 $('announcementsNew').addEventListener('click',()=>{if(state.admin)editAnnouncement(null);});
 $('announcementCancel').addEventListener('click',resetEditor);
 $('acknowledgmentsClose').addEventListener('click',()=>{f.reportRevision++;$('acknowledgmentsReport').classList.add('hidden');$('acknowledgmentsReportContent').replaceChildren();});
 alertDialog.addEventListener('close',()=>{
  if(alertDialog.open)return;
  if(f.focusedAnnouncementId){
   f.announcementRevision++;f.announcementRequest=null;
  }
  f.targetAnnouncementId=null;f.focusedAnnouncementId=null;
  $('announcementsList').hidden=false;
  $('announcementsList').querySelector('.hub-highlight')?.classList.remove('hub-highlight');
  f.reportRevision++;$('acknowledgmentsReport').classList.add('hidden');$('acknowledgmentsReportContent').replaceChildren();
 });
 $('rulesReview').addEventListener('click',()=>openReport('rules'));
 $('rulesAcknowledge').addEventListener('click',async()=>{
  if(!authenticated())return;
  const button=$('rulesAcknowledge');button.disabled=true;
  try{await api('/api/rules/acknowledge',{method:'POST'});await refreshRules(true);}
  catch(error){$('rulesStatus').textContent=error.message;button.disabled=false;}
 });
 $('announcementsList').addEventListener('click',async event=>{
  const button=event.target.closest('button[data-ann-action]');if(!button||!authenticated())return;
  const id=button.dataset.id,action=button.dataset.annAction,decodedId=decodeURIComponent(id);
  const item=f.items.find(x=>x.id===decodedId);
  if(!item)return;
  if(action==='edit'){if(state.admin)editAnnouncement(item);return;}
  if(action==='report'){if(state.admin)openReport('announcement',item.id);return;}
  if(action==='archive'&&(!state.admin||!window.confirm('Archive this announcement?')))return;
  const version=sessionVersion;button.disabled=true;
  try{
   if(action==='read')await api('/api/announcements/'+id+'/read',{method:'POST'});
   else if(action==='ack')await api('/api/announcements/'+id+'/acknowledge',{method:'POST'});
   else if(action==='archive')await api('/api/announcements/'+id,{method:'DELETE'});
   else return;
   if(version===sessionVersion){await refreshAnnouncementList(true);void refreshNotifications({force:true});}
  }catch(error){if(version===sessionVersion)$('announcementsMessage').textContent=error.message;}
  finally{button.disabled=false;}
 });
 $('announcementsForm').addEventListener('submit',async event=>{
  event.preventDefault();if(!state.admin||!authenticated())return;
  const id=$('announcementId').value,button=$('announcementSave');
  if(button.disabled)return;
  const body={title:$('announcementTitle').value,body:$('announcementBody').value,
   audience:$('announcementAudience').value,pinned:$('announcementPinned').checked,
   requires_ack:$('announcementRequiresAck').checked};
  const version=sessionVersion;button.disabled=true;
  try{
   await api(id?'/api/announcements/'+encodeURIComponent(id):'/api/announcements',
    {method:id?'PATCH':'POST',body:JSON.stringify(body)});
   if(version!==sessionVersion)return;
   resetEditor();await refreshAnnouncementList(true);
  }catch(error){if(version===sessionVersion)$('announcementsMessage').textContent=error.message;}
  finally{button.disabled=false;}
 });
 function onDisplaySettingsChange(){renderDashboard();renderAnnouncements(true);}
 window.TMCContent={onRender,onLock,onResources,openReport,onDisplaySettingsChange,openAnnouncements,focusAnnouncement,refreshAnnouncementList};
 // Home-screen mode is deliberately network-only: no offline copies of private data.
 if('serviceWorker' in navigator&&window.location.protocol==='https:'){
  navigator.serviceWorker.register('/sw.js').catch(()=>{});
 }
 onRender();
})();
