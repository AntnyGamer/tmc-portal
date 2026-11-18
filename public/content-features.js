'use strict';
(() => {
 const f={personId:null,items:[],rules:null,unread:null,newFiles:null,pending:0,serial:0,
  announcementRequest:null,rulesRequest:null,announcementRevision:0,rulesRevision:0,renderedAnnouncements:null,reportRevision:0,lastDeepLink:null,targetAnnouncementId:null,focusedAnnouncementId:null,newFilesPartial:false,
  newFilesSource:null,newFilesCount:0,newFilesLast:null,newFilesNextExpiry:Infinity};
 const alertDialog=$('announcementsDialog');
 const scopeLabel=a=>a.audience==='leadership'?'Leadership':a.audience==='other'?'Members & volunteers':'Everyone';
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
  $('dashboardCurrent').textContent=String(current);
  $('dashboardUpcoming').textContent=String(upcoming);
  $('dashboardUnread').textContent=f.unread==null?'—':String(f.unread);
  $('dashboardNewFiles').textContent=f.newFiles==null?'—':String(f.newFiles)+(f.newFilesPartial?'+':'');
  $('dashboardNewFiles').title=f.newFilesPartial?'Recent files among loaded resources. Show more files for the complete count.':'';
  const bits=[];
  if(overdue)bits.push(overdue+' overdue task'+(overdue===1?'':'s'));
  if(f.pending)bits.push(f.pending+' acknowledgment'+(f.pending===1?'':'s')+' awaiting your confirmation');
  $('dashboardNotice').textContent=bits.join(' · ')||'Your assigned tasks and important updates at a glance.';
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
  $('announcementsMessage').textContent='Loading announcements…';
  const pending=(async()=>{
   try{
    const result=await api('/api/announcements'+(f.focusedAnnouncementId?'?focus='+f.focusedAnnouncementId:''));
    if(version!==sessionVersion||serial!==f.serial||revision!==f.announcementRevision)return;
    f.items=Array.isArray(result.items)?result.items:[];
    recalc();
    renderAnnouncements();
    $('announcementsMessage').textContent=f.items.length?'':'There are no announcements yet.';
    if(f.targetAnnouncementId){
     const id=f.targetAnnouncementId;f.targetAnnouncementId=null;
     const row=document.getElementById('announcement-'+id);
     if(row){row.focus();row.scrollIntoView?.({block:'center'});}
     else $('announcementsMessage').textContent='This announcement is not available to your account.';
    }
   }catch(error){
    if(version===sessionVersion&&serial===f.serial&&revision===f.announcementRevision)
     $('announcementsMessage').textContent=error.message;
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
  if(!authenticated())return;
  const version=sessionVersion,serial=f.serial;
  try{
   const resources=await getMemberResources();
   if(version!==sessionVersion||serial!==f.serial)return;
   if(!resources.configured){f.newFiles=null;f.newFilesSource=null;renderDashboard();return;}
   onResources(resources.files||[],true,Boolean(resources.nextPageToken));
  }catch{if(version===sessionVersion&&serial===f.serial){f.newFiles=null;f.newFilesSource=null;renderDashboard();}}
 }
 function onResources(files,configured,hasMore=false){
  if(!configured)return;
  const now=Date.now(),week=7*86400000,cutoff=now-week;
  // Resource pages only append to the existing array. Revisit old files if
  // the collection changes or a previously recent file ages past seven days.
  const appended=f.newFilesSource===files&&files.length>f.newFilesCount&&
   f.newFilesCount>0&&files[f.newFilesCount-1]===f.newFilesLast&&
   Number.isSafeInteger(f.newFiles)&&now<=f.newFilesNextExpiry;
  let recent=appended?f.newFiles:0;
  let nextExpiry=appended?f.newFilesNextExpiry:Infinity;
  for(let i=appended?f.newFilesCount:0;i<files.length;i++){
   const file=files[i];
   if(file.mimeType==='application/vnd.google-apps.folder'||!file.createdTime)continue;
   const created=Date.parse(file.createdTime);
   if(created>=cutoff){
    recent++;
    nextExpiry=Math.min(nextExpiry,created+week);
   }
  }
  f.newFiles=recent;f.newFilesPartial=hasMore;
  f.newFilesSource=files;f.newFilesCount=files.length;f.newFilesLast=files.at(-1)||null;
  f.newFilesNextExpiry=nextExpiry;
  renderDashboard();
 }
 function renderAnnouncements(force=false){
  const signature=JSON.stringify([state.admin,f.items]);
  if(!force&&signature===f.renderedAnnouncements)return;
  $('announcementsList').innerHTML=f.items.map(a=>{
   const id=encodeURIComponent(a.id);
   const mark=a.is_read?'':`<button class="small-btn" type="button" data-ann-action="read" data-id="${id}">Mark read</button>`;
   const ack=a.requires_ack?(a.is_acknowledged?'<span class="announcement-pill">Acknowledged</span>':
    `<button class="small-btn" type="button" data-ann-action="ack" data-id="${id}">I have read this</button>`):'';
   const admin=state.admin?`<button class="inline-button" type="button" data-ann-action="edit" data-id="${id}">Edit</button>
    <button class="inline-button" type="button" data-ann-action="archive" data-id="${id}">Archive</button>
    ${a.requires_ack?`<button class="inline-button" type="button" data-ann-action="report" data-id="${id}">Responses</button>`:''}`:'';
   const badges=[a.pinned?'<span class="announcement-pill">Pinned</span>':'',
    !a.is_read?'<span class="announcement-pill pending">Unread</span>':''].join(' ');
   return `<article id="announcement-${id}" class="announcement-row" tabindex="-1">
    <h3 class="announcement-title">${escapeHtml(a.title)} ${badges}</h3>
    <p class="announcement-meta">${escapeHtml(scopeLabel(a))} · ${escapeHtml(dateTimeString(a.created_at))}</p>
    <p class="announcement-body">${escapeHtml(a.body)}</p>
    <div class="announcement-actions">${mark}${ack}${admin}</div>
   </article>`;
  }).join('');
  f.renderedAnnouncements=signature;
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
  if(!alertDialog.open)alertDialog.showModal();
  $('announcementsNew').classList.toggle('hidden',!state.admin);
  $('rulesReview').classList.toggle('hidden',!state.admin);
  refreshAnnouncementList(force);refreshRules();
 }
 async function openReport(kind,id){
  if(!authenticated()||!state.admin)return;
  if(!alertDialog.open)alertDialog.showModal();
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
   const done=persons.filter(p=>p.acknowledged_at).length;
   $('acknowledgmentsReportContent').innerHTML=`<p class="muted">${done} of ${persons.length} acknowledged</p>`+
    persons.map(p=>`<div class="acknowledgment-row"><span>${escapeHtml(p.name)} <small>${escapeHtml(p.portal_type)}</small></span>
     <span class="muted">${p.acknowledged_at?'Confirmed '+escapeHtml(dateTimeString(p.acknowledged_at)):'Awaiting confirmation'}</span></div>`).join('');
  }catch(error){if(version===sessionVersion&&serial===f.serial&&revision===f.reportRevision&&alertDialog.open&&!$('acknowledgmentsReport').classList.contains('hidden'))$('acknowledgmentsReportContent').textContent=error.message;}
 }
 function onLock(){
  f.serial++;f.personId=null;f.items=[];f.rules=null;f.unread=null;f.newFiles=null;f.newFilesPartial=false;
  f.newFilesSource=null;f.newFilesCount=0;f.newFilesLast=null;f.newFilesNextExpiry=Infinity;f.pending=0;
  f.announcementRequest=null;f.rulesRequest=null;f.announcementRevision++;f.rulesRevision++;f.renderedAnnouncements=null;f.reportRevision++;
  f.lastDeepLink=null;f.targetAnnouncementId=null;f.focusedAnnouncementId=null;
  $('announcementsList').replaceChildren();$('announcementsMessage').textContent='';
  $('rulesStatus').textContent='';$('acknowledgmentsReportContent').replaceChildren();
  $('acknowledgmentsReport').classList.add('hidden');resetEditor();
  alertDialog.close();
 }
 function openLinkedAnnouncement(){
  if(!authenticated()||!state.personId)return;
  const match=/^#announcement-([1-9][0-9]{0,17})$/.exec(window.location.hash);
  if(!match){f.lastDeepLink=null;return;}
  const key=String(state.personId)+':'+match[1];
  if(f.lastDeepLink===key)return;
  f.lastDeepLink=key;f.targetAnnouncementId=match[1];f.focusedAnnouncementId=match[1];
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
 alertDialog.addEventListener('close',()=>{f.focusedAnnouncementId=null;f.reportRevision++;$('acknowledgmentsReport').classList.add('hidden');$('acknowledgmentsReportContent').replaceChildren();});
 $('rulesReview').addEventListener('click',()=>openReport('rules'));
 $('rulesAcknowledge').addEventListener('click',async()=>{
  if(!authenticated())return;
  const button=$('rulesAcknowledge');button.disabled=true;
  try{await api('/api/rules/acknowledge',{method:'POST'});await refreshRules(true);}
  catch(error){$('rulesStatus').textContent=error.message;button.disabled=false;}
 });
 $('announcementsList').addEventListener('click',async event=>{
  const button=event.target.closest('button[data-ann-action]');if(!button||!authenticated())return;
  const id=button.dataset.id,action=button.dataset.annAction,item=f.items.find(x=>x.id===decodeURIComponent(id));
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
   if(version===sessionVersion)await refreshAnnouncementList(true);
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
 window.TMCContent={onRender,onLock,onResources,openReport,onDisplaySettingsChange};
 // Home-screen mode is deliberately network-only: no offline copies of private data.
 if('serviceWorker' in navigator&&window.location.protocol==='https:'){
  navigator.serviceWorker.register('/sw.js').catch(()=>{});
 }
 onRender();
})();
