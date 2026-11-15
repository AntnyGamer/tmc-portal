'use strict';
const $=id=>document.getElementById(id);
const state={stage:'locked',admin:false,personId:null,personName:null,view:'current',ranks:[],people:[],tasks:[]};
const authenticated=()=>['member','admin'].includes(state.stage);
let sessionVersion=0,lockPending=false,lockRequest=null,sessionCheck=null;
const pendingRequests=new Map();
const sessionChannel=typeof BroadcastChannel==='function'?new BroadcastChannel('tmc-session'):null;
const tasksByPerson=new Map();
const archive={tasks:[],nextCursor:null,loaded:false,loading:false,revision:0};
const escapeHtml=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const same=(a,b)=>String(a)===String(b);
const firstRank=p=>(p.roles?.length?p.roles[0]:p.rank);
const byRank=(a,b)=>state.ranks.indexOf(firstRank(a))-state.ranks.indexOf(firstRank(b))||a.name.localeCompare(b.name);
const tasksFor=(p,status)=>tasksByPerson.get(String(p.id))?.get(status)||[];
const dateString=s=>s?new Date(String(s).slice(0,10)+'T12:00:00').toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'}):'';
function notice(msg){const el=$('notice');el.textContent=msg;el.classList.remove('hidden');clearTimeout(notice.timer);notice.timer=setTimeout(()=>el.classList.add('hidden'),3500);}
function clearPrivateData(){
 sessionVersion++;
 for(const [controller,path] of pendingRequests)if(path!=='/api/lock')controller.abort();
 Object.assign(state,{admin:false,personId:null,personName:null,view:'current',ranks:[],people:[],tasks:[]});
 tasksByPerson.clear();
 Object.assign(archive,{tasks:[],nextCursor:null,loaded:false,loading:false,revision:archive.revision+1});
 for(const id of ['leaders','archivedTasks','memberSelect','taskPerson','personRoles'])$(id).replaceChildren();
 for(const id of ['loginForm','memberForm','personForm','taskForm'])$(id).reset();
 document.querySelectorAll('input[type="password"]').forEach(input=>{input.value='';});
 for(const id of ['signedInName','loginError','memberError','personError','taskError','notice'])$(id).textContent='';
 $('personDialog').close();$('taskDialog').close();$('archiveToggle').open=false;
 $('loadArchiveMore').classList.add('hidden');
 $('adminTools').classList.add('hidden');$('notice').classList.add('hidden');
 clearTimeout(notice.timer);
}
function screen(stage){
 if(stage==='locked'||(authenticated()&&!['member','admin'].includes(stage)))clearPrivateData();
 state.stage=stage;
 for(const name of ['loading','login','identity','app'])$(name).classList.add('hidden');
 $(stage==='locked'?'login':stage==='gate'?'identity':['member','admin'].includes(stage)?'app':'loading').classList.remove('hidden');
 if(authenticated())render();
}
function lockStatus(message,retry=false){
 $('loginError').textContent=message;
 $('viewerPassword').disabled=lockPending;
 $('loginForm').querySelector('button[type="submit"]').disabled=lockPending;
 $('retryLock').classList.toggle('hidden',!retry);
}
function broadcastSession(type){sessionChannel?.postMessage({type});}
async function lockPortal(){
 if(lockRequest)return lockRequest;
 lockPending=true;screen('locked');lockStatus('Signing out…');broadcastSession('locking');
 lockRequest=(async()=>{
  try{
   await api('/api/lock',{method:'POST'});
   lockPending=false;lockStatus('');broadcastSession('locked');
  }catch{
   lockStatus('Private content is hidden. Sign-out could not be confirmed. Retry sign out before signing in.',true);
   broadcastSession('lock-failed');
  }finally{lockRequest=null;}
 })();
 return lockRequest;
}
async function api(path,options={}){
 if(lockPending&&path!=='/api/lock')throw Error('Please retry sign out before signing in.');
 const version=sessionVersion,controller=new AbortController();
 let timedOut=false;
 const timeout=setTimeout(()=>{timedOut=true;controller.abort();},15000);
 pendingRequests.set(controller,path);
 try{
  const headers={Accept:'application/json',...(options.body?{'Content-Type':'application/json'}:{}),...options.headers};
  const r=await fetch(path,{...options,credentials:'same-origin',cache:'no-store',headers,signal:controller.signal});
  if(version!==sessionVersion&&path!=='/api/lock')throw Error('Session changed. Please sign in again.');
  let data={};
  if(r.status!==204){
   if(!/application\/(?:[\w.+-]+\+)?json\b/i.test(r.headers.get('content-type')||''))throw Error('Unexpected server response. Refresh the page and try again.');
   try{data=await r.json();}catch{throw Error('Invalid server response. Refresh the page and try again.');}
   if(!data||typeof data!=='object'||Array.isArray(data))throw Error('Invalid server response. Refresh the page and try again.');
  }
  if(version!==sessionVersion&&path!=='/api/lock')throw Error('Session changed. Please sign in again.');
  if(r.status===401){
   if(!['/api/login','/api/member','/api/session','/api/lock'].includes(path)){
    screen('locked');
    try{await refreshSession();}catch{}
   }
   throw Error(data.error||'Your session has ended. Please sign in again.');
  }
  if(!r.ok)throw Error(data.error||'Unable to save.');
  return data;
 }catch(error){
  if(timedOut)throw Error('Request timed out. Check your connection before trying again.');
  if(controller.signal.aborted)throw Error('Session changed. Please sign in again.');
  if(error instanceof TypeError)throw Error('Connection unavailable. Try again.');
  throw error;
 }finally{clearTimeout(timeout);pendingRequests.delete(controller);}
}
async function refreshSession(){const r=await api('/api/session');if(!['locked','gate','member','admin'].includes(r.stage))throw Error('Invalid session response.');if(authenticated()&&(!same(r.personId,state.personId)||r.stage!==state.stage))clearPrivateData();state.admin=r.admin||false;state.personId=r.personId||null;state.personName=r.personName||null;screen(r.stage);if(r.stage==='gate')await loadNames();return r;}
async function loadNames(){const d=await api('/api/people-options');$('memberSelect').innerHTML='<option value="">Select your name</option>'+d.people.map(p=>`<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');}
async function reload(){const version=sessionVersion,d=await api('/api/overview?active=1');if(version!==sessionVersion||!authenticated())return;if(!Array.isArray(d.people)||!Array.isArray(d.tasks)||!Array.isArray(d.ranks))throw Error('Invalid portal response.');state.people=d.people;state.tasks=d.tasks;state.ranks=d.ranks;Object.assign(archive,{tasks:[],nextCursor:null,loaded:false,loading:false,revision:archive.revision+1});render();}
function render(){
 if(!['member','admin'].includes(state.stage))return;
 tasksByPerson.clear();
 for(const task of state.tasks){const key=String(task.person_id);if(!tasksByPerson.has(key))tasksByPerson.set(key,new Map());const statuses=tasksByPerson.get(key);if(!statuses.has(task.status))statuses.set(task.status,[]);statuses.get(task.status).push(task);}
 state.admin=state.stage==='admin';$('adminTools').classList.toggle('hidden',!state.admin);
 $('signedInName').textContent=state.personName||'';
 document.querySelectorAll('.tab').forEach(b=>{const selected=b.dataset.view===state.view;b.classList.toggle('selected',selected);b.setAttribute('aria-selected',String(selected));});
 const people=state.people.slice().sort(byRank);
 $('leaders').innerHTML=people.length?people.map(p=>{
  const roles=(p.roles||[p.rank]).map(role=>`<span class="role">#${state.ranks.indexOf(role)+1} ${escapeHtml(role)}</span>`).join('');
  const tasks=tasksFor(p,state.view);
  return `<section class="person" data-person-id="${p.id}"><div class="person-head"><div class="person-title"><h2>${escapeHtml(p.name)} ${same(p.id,state.personId)?'<span class="you">You</span>':''}</h2><div class="rank">${roles}</div>${state.admin&&p.has_password===false?'<span class="needs-password">Set personal password</span>':''}</div>${state.admin?`<div class="person-actions"><button type="button" class="inline-button" data-action="newtask" data-id="${p.id}">+ Task</button><button type="button" class="inline-button" data-action="editperson" data-id="${p.id}">Edit</button></div>`:''}</div>
 ${tasks.length?`<ul class="task-list">${tasks.map(t=>`<li class="task"><div class="task-copy"><strong>${escapeHtml(t.title)}</strong>${t.notes?`<p>${escapeHtml(t.notes)}</p>`:''}${t.due_date?`<span class="due">Due ${dateString(t.due_date)}</span>`:''}</div>${state.admin?`<div class="task-actions"><button class="inline-button" type="button" data-action="edit" data-id="${t.id}">Edit</button>${same(p.id,state.personId)?`<button class="inline-button" type="button" data-action="complete" data-id="${t.id}">Done</button>`:''}</div>`:same(p.id,state.personId)?`<button class="inline-button" type="button" data-action="complete" data-id="${t.id}">Done</button>`:''}</li>`).join('')}</ul>`:`<p class="empty">No ${state.view} tasks</p>`}</section>`;
 }).join(''):'<p class="no-people">No people added yet.</p>';
 if($('archiveToggle').open){if(archive.loaded)renderArchive();else loadArchive();}
}
async function loadArchive(){
 if(!authenticated()||archive.loading||(archive.loaded&&!archive.nextCursor))return;
 const version=sessionVersion,revision=archive.revision;
 archive.loading=true;$('loadArchiveMore').disabled=true;
 if(!archive.loaded)$('archivedTasks').textContent='Loading completed tasks…';
 try{
  const data=await api('/api/archive'+(archive.nextCursor?'?before='+encodeURIComponent(archive.nextCursor):''));
  if(version!==sessionVersion||revision!==archive.revision||!authenticated())return;
  if(!Array.isArray(data.tasks)||(data.nextCursor!==null&&typeof data.nextCursor!=='string'))throw Error('Invalid archive response.');
  archive.tasks.push(...data.tasks);archive.nextCursor=data.nextCursor;archive.loaded=true;renderArchive();
 }catch(error){
  if(version===sessionVersion&&revision===archive.revision&&authenticated()){
   if(!archive.loaded)$('archivedTasks').textContent='Unable to load completed tasks.';
   $('loadArchiveMore').textContent='Retry';$('loadArchiveMore').classList.remove('hidden');notice(error.message);
  }
 }finally{if(version===sessionVersion&&revision===archive.revision){archive.loading=false;$('loadArchiveMore').disabled=false;}}
}
function renderArchive(){
 if(!authenticated())return;
 const peopleById=new Map(state.people.map(person=>[String(person.id),person]));
 const completed=archive.tasks;
 $('archivedTasks').innerHTML=completed.length?completed.map(t=>{const p=peopleById.get(String(t.person_id));return `<div class="archived"><strong>${escapeHtml(t.title)}</strong>${t.notes?`<p>${escapeHtml(t.notes)}</p>`:''}<div class="archive-meta"><span>${escapeHtml(p?.name||'Unknown')}${t.completed_at?' · '+dateString(t.completed_at):''}</span>${state.admin?`<button class="inline-button" type="button" data-action="restore" data-id="${escapeHtml(t.id)}">Restore</button>`:''}</div></div>`;}).join(''):'<p class="archive-empty">No completed tasks.</p>';
 $('loadArchiveMore').textContent='Show more';$('loadArchiveMore').classList.toggle('hidden',!archive.nextCursor);
}
function fillTaskPeople(){const s=$('taskPerson'),old=s.value;s.innerHTML=state.people.slice().sort(byRank).map(p=>`<option value="${p.id}">${escapeHtml(p.name)}</option>`).join('');if(old&&state.people.some(p=>same(p.id,old)))s.value=old;}
function openPerson(p=null){
 $('personForm').reset();$('personId').value=p?.id||'';$('personName').value=p?.name||'';$('personError').textContent='';$('personHeading').textContent=p?'Edit person':'Add person';
 $('passwordOptional').textContent='(leave blank to keep existing)';$('personPassword').required=false;$('passwordGroup').classList.toggle('hidden',!p);$('newPersonHint').classList.toggle('hidden',Boolean(p));$('personAdmin').checked=Boolean(p?.is_admin);
 $('personRoles').innerHTML=state.ranks.map((role,i)=>`<label class="role-check"><input type="checkbox" name="roles" value="${escapeHtml(role)}" ${(p?.roles||[p?.rank]).includes(role)?'checked':''}><span><small>#${i+1}</small> ${escapeHtml(role)}</span></label>`).join('');
 $('deletePerson').classList.toggle('hidden',!p);$('personDialog').showModal();$('personName').focus();
}
function openTask(t=null,personId=null){if(!state.people.length){notice('Add a person first.');return;}$('taskForm').reset();$('taskExtras').open=!!(t?.due_date||t?.notes);$('taskError').textContent='';$('taskId').value=t?.id||'';$('taskHeading').textContent=t?'Edit task':'Add task';fillTaskPeople();$('taskPerson').value=t?.person_id||personId||state.people[0].id;$('taskTitle').value=t?.title||'';$('taskNotes').value=t?.notes||'';$('taskStatus').value=t?.status==='completed'?'current':t?.status||state.view;$('taskDate').value=t?.due_date||'';$('deleteTask').classList.toggle('hidden',!t);$('taskDialog').showModal();$('taskTitle').focus();}
function showError(id,e){$(id).textContent=e.message||String(e);}
document.querySelectorAll('[data-close]').forEach(b=>b.addEventListener('click',()=>b.closest('dialog').close()));
document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d)d.close();}));
 $('personDialog').addEventListener('close',()=>{$('personPassword').value='';});
$('loginForm').addEventListener('submit',async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;$('loginError').textContent='';try{await api('/api/login',{method:'POST',body:JSON.stringify({password:$('viewerPassword').value})});$('viewerPassword').value='';screen('gate');await loadNames();}catch(err){showError('loginError',err);}finally{b.disabled=false;}});
$('memberForm').addEventListener('submit',async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;$('memberError').textContent='';try{const d=await api('/api/member',{method:'POST',body:JSON.stringify({person_id:$('memberSelect').value,password:$('memberPassword').value})});$('memberPassword').value='';state.personId=d.personId;state.personName=d.personName;screen(d.admin?'admin':'member');await reload();}catch(err){showError('memberError',err);}finally{b.disabled=false;}});
$('identityLock').addEventListener('click',lockPortal);
$('exitButton').addEventListener('click',lockPortal);
$('retryLock').addEventListener('click',lockPortal);
$('addPerson').addEventListener('click',()=>openPerson());$('addTask').addEventListener('click',()=>openTask());
$('personForm').addEventListener('submit',async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;$('personError').textContent='';const id=$('personId').value,changesOwnPassword=!!id&&same(id,state.personId)&&!!$('personPassword').value;const roles=[...$('personRoles').querySelectorAll('input:checked')].map(x=>x.value);try{const body={name:$('personName').value,roles,is_admin:$('personAdmin').checked};if($('personPassword').value)body.password=$('personPassword').value;await api(id?`/api/people/${id}`:'/api/people',{method:id?'PATCH':'POST',body:JSON.stringify(body)});$('personPassword').value='';$('personDialog').close();if(changesOwnPassword){await refreshSession();notice('Password updated. Please sign in again.');}else{await refreshSession();if(['member','admin'].includes(state.stage))await reload();notice(id?'Person updated.':'Person added.');}}catch(err){showError('personError',err);}finally{b.disabled=false;}});
$('deletePerson').addEventListener('click',async()=>{const id=$('personId').value;if(!confirm('Remove this person and all their tasks, including completed tasks?'))return;try{await api(`/api/people/${id}`,{method:'DELETE'});$('personDialog').close();await reload();}catch(err){showError('personError',err);}});
$('taskForm').addEventListener('submit',async e=>{e.preventDefault();const b=e.submitter;b.disabled=true;$('taskError').textContent='';const id=$('taskId').value;try{await api(id?`/api/tasks/${id}`:'/api/tasks',{method:id?'PATCH':'POST',body:JSON.stringify({person_id:$('taskPerson').value,title:$('taskTitle').value,status:$('taskStatus').value,due_date:$('taskDate').value||null,notes:$('taskNotes').value})});$('taskDialog').close();await reload();}catch(err){showError('taskError',err);}finally{b.disabled=false;}});
$('deleteTask').addEventListener('click',async()=>{const id=$('taskId').value;if(!confirm('Permanently delete this task?'))return;try{await api(`/api/tasks/${id}`,{method:'DELETE'});$('taskDialog').close();await reload();}catch(err){showError('taskError',err);}});
$('leaders').addEventListener('click',async e=>{const b=e.target.closest('button[data-action]');if(!b)return;const {id,action}=b.dataset;if(action==='newtask'&&state.admin)return openTask(null,id);if(action==='editperson'&&state.admin)return openPerson(state.people.find(p=>same(p.id,id)));const t=state.tasks.find(t=>same(t.id,id));if(!t)return;if(action==='edit'&&state.admin)return openTask(t);if(action==='complete'){if(!same(t.person_id,state.personId))return;try{await api(`/api/tasks/${t.id}/complete`,{method:'POST'});await reload();notice('Task completed.');}catch(err){notice(err.message);}}});
$('archiveToggle').addEventListener('toggle',()=>{if($('archiveToggle').open){if(archive.loaded)renderArchive();else loadArchive();}});
$('loadArchiveMore').addEventListener('click',loadArchive);
$('archivedTasks').addEventListener('click',async e=>{const b=e.target.closest('button[data-action="restore"]');if(!b||!state.admin)return;const t=archive.tasks.find(t=>same(t.id,b.dataset.id));if(!t)return;try{await api(`/api/tasks/${t.id}`,{method:'PATCH',body:JSON.stringify({...t,status:'current'})});await reload();notice('Task restored.');}catch(err){notice(err.message);}});
document.querySelectorAll('.tab').forEach(b=>b.addEventListener('click',()=>{state.view=b.dataset.view;render();}));
if(sessionChannel)sessionChannel.onmessage=({data})=>{
 if(!['locking','locked','lock-failed'].includes(data?.type))return;
 lockPending=data.type!=='locked';screen('locked');
 lockStatus(data.type==='locking'?'Signing out in another tab…':data.type==='lock-failed'?'Sign-out could not be confirmed. Retry sign out before signing in.':'',data.type==='lock-failed');
};
async function checkVisibleSession(){
 if(!authenticated()||lockPending||sessionCheck||document.visibilityState==='hidden')return;
 sessionCheck=(async()=>{const previousId=state.personId,previousStage=state.stage;try{await refreshSession();if(authenticated()&&(!same(previousId,state.personId)||previousStage!==state.stage))await reload();}catch{screen('locked');notice('Unable to verify your session. Private content has been hidden.');}finally{sessionCheck=null;}})();
 return sessionCheck;
}
document.addEventListener('visibilitychange',checkVisibleSession);
window.addEventListener('pageshow',event=>{if(event.persisted)checkVisibleSession();});
setInterval(checkVisibleSession,60000);
(async()=>{try{const r=await refreshSession();if(r.stage==='member'||r.stage==='admin')await reload();}catch{screen('locked');notice('Unable to load portal. Try again.');}})();
