'use strict';
(()=>{
const panel=$('websiteManagementPanel');
if(!panel)return;

const base='/api/website-management/';
// These templates contain only static labels and markup. Server data is rendered as text.
function buildWebsitePanel(){
 const tabs=[['overview','Overview'],['campaigns','Email campaigns'],['analytics','Analytics'],
  ['automations','Automations'],['seo','SEO and links'],['redirects','URL redirects']];
 const tools=[['','Website editor','workspace'],['?tool=articles','Blog articles','announcements'],['?tool=forms','Form submissions','feedback']];
 const recordTable=(id,title,columns)=>`<div class="website-table-wrap">
  <table class="website-record-table" role="table" aria-label="${title}">
   <thead><tr>${columns.map(column=>'<th>'+column+'</th>').join('')}</tr></thead><tbody id="${id}"></tbody>
  </table></div>`;
 panel.innerHTML=`
  <div class="dialog-heading"><h2 id="websiteManagementTitle">Website management</h2></div>
  <label class="website-section-picker">Website section<select id="websiteSection"></select></label>
  <nav class="hub-tools website-tabs" aria-label="Website management sections">
   ${tabs.map(([key,title])=>`<a class="small-btn hub-view-button" href="/website-management${key==='overview'?'':'#'+key}" data-website-tab="${key}">${title}</a>`).join('')}
  </nav>
 <section id="overview" data-website-section aria-labelledby="website-overview-title">
  <h3 id="website-overview-title" tabindex="-1">Overview</h3>
  <div class="hub-tool-grid">
   ${tools.map(([query,title,icon])=>`<a class="hub-tool-card" href="/api/website/${query}"><span class="hub-tool-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><use href="#i-${icon}"/></svg></span><span class="hub-tool-copy"><strong>${title}</strong></span></a>`).join('')}
  </div>
  <p id="website-overview-status" class="muted" role="status"></p>
 </section>
 <section id="campaigns" data-website-section aria-labelledby="website-campaigns-title" hidden>
  <h3 id="website-campaigns-title" tabindex="-1">Email campaigns</h3>
  <p id="campaign-status" class="muted" role="status"></p>
  <div id="campaign-directory"><div class="hub-tools website-actions"><button class="primary" type="button" id="new">New campaign</button></div>${recordTable('campaign-list','Email campaigns',['Subject', 'Status', 'Schedule', 'Delivery', 'Actions'])}<p id="campaign-empty" class="portal-empty-state" hidden>No campaigns yet.</p></div>
  <form id="compose" class="hub-form" hidden>
   <header class="campaign-composer-heading">
    <button type="button" id="campaign-back" class="text-btn"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 19-7-7 7-7M5 12h14"/></svg> Back to campaigns</button>
    <h4 id="compose-title" tabindex="-1">New campaign</h4>
   </header>
   <p id="campaign-article" class="campaign-article-note" hidden></p>
   <div class="campaign-workspace">
    <section class="campaign-message" aria-labelledby="campaign-message-heading">
     <h4 id="campaign-message-heading">Message</h4>
     <label>Subject <input id="subject" maxlength="150" required></label>
     <div id="blocks"></div>
     <button class="small-btn campaign-add-block" type="button" id="block-add"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg> Add block</button>
    </section>
    <div class="campaign-settings">
     <fieldset class="campaign-settings-card">
      <legend>Recipients</legend>
      <label>Send to <select id="selection"><option value="all">All matching recipients</option><option value="selected">Individually selected recipients</option></select></label>
      <label class="hub-check"><input type="checkbox" id="include-non-subscribers"> Include contacts who are not newsletter subscribers</label>
      <details id="campaign-filters" class="hub-details campaign-filters">
       <summary>Recipient filters</summary>
       <div class="campaign-filter-fields">
        <label>Membership status <select id="member"><option value="">Any</option><option value="active">Active</option><option value="inactive">Inactive</option><option value="no_account">No activated portal account</option></select></label>
        <label>Role <input id="role" maxlength="100" placeholder="Exact portal role"></label>
        <label>Participation <select id="participation"><option value="">Any</option><option value="in_person">In person</option><option value="remote">Remote</option></select></label>
       </div>
      </details>
      <div class="campaign-recipient-search"><label for="audience-query">Search recipients</label><span class="search-input-wrap"><input type="search" id="audience-query" maxlength="254" placeholder=" "><button class="search-clear" data-clear-search type="button" aria-label="Clear search" title="Clear search"><svg class="close-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><use href="#i-close"/></svg></button></span></div>
      <div class="campaign-recipient-actions"><button class="small-btn" type="button" id="audience-load">Check recipients</button><p id="audience-count" class="muted" role="status"></p></div>
      <div id="audience-list"></div>
      <button class="small-btn" type="button" id="audience-more" hidden>More recipients</button>
     </fieldset>
     <fieldset class="campaign-settings-card">
      <legend>Delivery</legend>
      <label>Scheduled time (optional) <input type="datetime-local" id="schedule" aria-describedby="time-zone"></label>
      <p id="time-zone" class="muted"></p>
     </fieldset>
    </div>
   </div>
   <footer class="campaign-composer-footer">
    <p id="compose-status" class="muted" role="status"></p>
    <div class="campaign-submit-actions">
     <button class="small-btn" type="submit">Save draft</button>
     <button class="small-btn" type="button" id="preview">Preview</button>
     <button class="small-btn" type="button" id="test-email">Send myself a test</button>
     <button class="primary" type="button" id="confirm-open">Review &amp; send</button>
    </div>
   </footer>
  </form>
 <details id="subscribers" class="hub-details website-subscribers">
  <summary>Newsletter subscriptions</summary>
  <form id="subscriber-filters" class="hub-form hub-fields website-fields">
   <div class="website-field"><label for="subscriber-query">Search email</label><span class="search-input-wrap"><input type="search" id="subscriber-query" name="q" maxlength="254" placeholder=" "><button class="search-clear" data-clear-search type="button" aria-label="Clear search" title="Clear search"><svg class="close-icon" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true" focusable="false"><use href="#i-close"/></svg></button></span></div>
   <label>Status <select name="status"><option value="">All</option><option value="subscribed">Subscribed</option><option value="unsubscribed">Unsubscribed</option><option value="suppressed">Suppressed</option></select></label>
   <label>Sort <select name="sort"><option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="email">Email address</option></select></label>
   <button class="primary" type="submit">Filter</button><a class="small-btn" id="subscriber-export" href="/api/website-management/subscribers/export">Export CSV</a>
  </form>
  <p id="subscriber-status" class="muted" role="status"></p>
  ${recordTable('subscriber-list','Newsletter subscribers',['Email', 'Status', 'Source', 'Recorded'])}<p id="subscriber-empty" class="portal-empty-state" hidden>No matching subscribers.</p>
  <div class="hub-tools website-actions"><button class="small-btn" id="subscriber-prev" type="button" disabled>Previous</button><button class="small-btn" id="subscriber-next" type="button" disabled>Next</button></div>
 </details>
 </section>
 <section id="analytics" data-website-section aria-labelledby="website-analytics-title" hidden>
  <div class="website-section-heading">
   <h3 id="website-analytics-title" tabindex="-1">Website analytics</h3>
   <div id="analytics-realtime" class="analytics-realtime" aria-live="polite" hidden>
    <span id="analytics-realtime-text" class="website-status-badge analytics-realtime-badge">Active now: —</span>
    <button class="small-btn icon-control" id="analytics-realtime-refresh" type="button" aria-label="Refresh real-time visitors" title="Refresh real-time visitors"><svg class="ui-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><use href="#i-refresh"/></svg></button>
   </div>
  </div>
  <form id="analytics-range" class="hub-form website-fields analytics-toolbar">
   <label>Period <select id="analytics-period"><option value="yesterday">Yesterday</option><option value="7">Last 7 days</option><option value="14">Last 14 days</option><option value="28" selected>Last 28 days</option><option value="30">Last 30 days</option><option value="this-month">This month</option><option value="last-month">Last month</option><option value="90">Last 90 days</option><option value="ytd">Year to date</option><option value="custom">Custom dates</option></select></label>
   <label>From <input type="date" name="from" required></label>
   <label>Through <input type="date" name="through" required></label>
   <div class="analytics-toolbar-actions">
    <button class="primary" type="submit">Update report</button>
    <button class="small-btn" id="analytics-export" type="button" disabled>Export CSV</button>
   </div>
  </form>
  <p id="analytics-status" class="muted" role="status"></p>
  <div id="analytics-report"></div>
 </section>
 <section id="seo" data-website-section aria-labelledby="website-seo-title" hidden>
  <h3 id="website-seo-title" tabindex="-1">SEO and links</h3>
  <div class="hub-tools website-actions"><button class="small-btn icon-control" type="button" id="seo-load" aria-label="Refresh metadata" title="Refresh metadata"><svg class="ui-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><use href="#i-refresh"/></svg></button><a class="small-btn" href="https://www.themoralcoalition.org/sitemap.xml">Public sitemap</a>
   <button class="small-btn" type="button" id="scan-start">Start link scan</button></div>
  <p id="seo-status" class="muted" role="status"></p><div id="seo-report"></div>
  <div id="scan-output"></div>
 </section>
 <section id="redirects" data-website-section aria-labelledby="website-redirects-title" hidden>
  <h3 id="website-redirects-title" tabindex="-1">URL redirects</h3>
  <p id="redirect-status" class="muted" role="status"></p>
  <div class="hub-fields website-fields website-redirect-toolbar"><button class="small-btn icon-control" id="redirect-load" type="button" aria-label="Refresh redirects" title="Refresh redirects"><svg class="ui-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><use href="#i-refresh"/></svg></button>
   <label>Type <select id="redirect-filter"><option value="">All</option><option value="automatic">Automatic</option><option value="manual">Manual</option></select></label>
   <button class="small-btn" type="button" id="redirect-export" disabled>Export JSON</button>
  </div>
  ${recordTable('redirect-list','URL redirects',['From', 'To', 'Type', 'Actions'])}<p id="redirect-empty" class="portal-empty-state" hidden>No matching redirects.</p>
  <details id="redirect-editor" class="resources-admin"><summary>Add or edit redirect</summary>
  <form id="redirect-form" class="hub-form hub-fields website-fields">
   <label>Old path <input required maxlength="180" name="source" placeholder="/old-page"></label>
   <label>Published destination <select name="target" required></select></label>
   <label>Response <select name="status"><option value="301">301 Permanent</option><option value="302">302 Temporary</option><option value="307">307 Temporary</option><option value="308">308 Permanent</option></select></label>
   <button class="primary" type="submit" id="redirect-save" disabled>Save redirect</button><button class="small-btn" id="redirect-clear" type="button">Cancel</button>
  </form></details>
 </section>
 <section id="automations" data-website-section aria-labelledby="website-automations-title" hidden>
  <div class="website-section-heading">
   <h3 id="website-automations-title" tabindex="-1">Automations</h3>
   <button class="small-btn icon-control" type="button" id="automation-load" aria-label="Refresh automations" title="Refresh automations"><svg class="ui-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><use href="#i-refresh"/></svg></button>
  </div>
  <p id="automation-status" class="muted" role="status"></p>
  <h4>Built-in automations</h4>
  ${recordTable('builtin-list','Built-in automations',['Name', 'Trigger', 'Action', 'Status', 'Settings'])}
  <form id="builtin-form" class="hub-form" hidden>
   <h4 id="builtin-title" tabindex="-1"></h4>
   <div id="builtin-controls" class="hub-form"></div>
   <p id="builtin-status" role="status" class="muted"></p>
   <div class="hub-tools website-actions">
    <button class="primary" type="submit">Save changes</button>
    <button class="small-btn" id="builtin-preview" type="button">Preview email</button>
    <button class="small-btn" id="builtin-restore" type="button">Restore defaults</button>
    <button class="small-btn" id="builtin-cancel" type="button">Cancel</button>
   </div>
  </form>
  <div id="custom-automations" hidden>
  <h4>Custom automations</h4>
  ${recordTable('automation-rules','Custom automation rules',['Name', 'Trigger', 'Action', 'Status', 'Actions'])}
  <p id="automation-empty" class="portal-empty-state" hidden>No custom automations yet.</p>
  <details id="automation-editor" class="resources-admin"><summary id="automation-title">New automation</summary>
  <form id="automation-form" class="hub-form">
   <div class="hub-fields website-fields">
    <label>Name <input maxlength="100" required name="name"></label><label>Trigger <select name="event" required></select></label>
    <label>Action <select name="action"><option value="portal">Portal notification</option><option value="email">Email</option><option value="portal_email">Portal and email</option><option value="task">Assign task due in 7 days</option></select></label>
    <label>Condition at delivery <select name="predicate"><option value="always">Always</option><option value="overdue">Recipient has overdue work</option><option value="onboarding">Onboarding incomplete</option></select></label>
    <label>Send to <select name="audience"><option value="admins">Administrators</option><option value="member">Affected member</option></select></label>
    <label>Delay (minutes) <input name="delayMinutes" type="number" value="0" min="0" max="43200" required></label>
   </div>
   <label>Message <textarea name="content" maxlength="1000" required></textarea></label>
   <label class="hub-check"><input type="checkbox" name="enabled"><span>Enable this rule when saved</span></label>
   <div class="hub-tools website-actions"><button class="primary" type="submit" id="automation-save" disabled>Save automation</button><button class="small-btn" type="button" id="automation-new">Cancel</button></div>
  </form></details>
  <details class="resources-admin"><summary>Recent executions</summary><div id="automation-history"></div></details>
  </div>
 </section>
  <dialog id="campaign-dialog" class="modal website-campaign-dialog" aria-labelledby="dialog-title">
   <div class="dialog-heading"><h2 id="dialog-title"></h2></div><div id="dialog-content"></div>
   <form method="dialog" class="hub-tools"><button type="submit" class="small-btn">Close</button></form>
  </dialog>
 `;
}
buildWebsitePanel();

const date=value=>value?dateTimeString(value):'—';
const scheduleFormatter=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const schedulingZone=Intl.DateTimeFormat(undefined,{timeZoneName:'longGeneric'}).formatToParts().find(part=>part.type==='timeZoneName')?.value;
const pill=value=>{
 const text=value.replaceAll('_',' ');
 return el('span',{className:'hub-event-badge website-status-badge'},text[0].toUpperCase()+text.slice(1));
};
function button(text,handler){
 const element=el('button',{type:'button',className:'small-btn'},text);
 element.addEventListener('click',handler);
 return element;
}
function renderTable(listId,emptyId,items,cells){
 const list=$(listId);
 list.replaceChildren();
 if(emptyId){
  list.closest('.website-table-wrap').hidden=!items.length;
  $(emptyId).hidden=Boolean(items.length);
 }
 for(const item of items)row(list,cells(item));
}
function row(target,values){
 const element=target.insertRow();
 const table=target.closest('table');
 const stacked=table.classList.contains('website-record-table');
 for(const [index,value] of values.entries()){
  const cell=element.insertCell();
  if(stacked&&index){
   const label=el('span',{className:'website-cell-label'},table.tHead.rows[0].cells[index].textContent);
   label.setAttribute('aria-hidden','true');
   cell.append(label);
  }
  cell.append(value);
 }
 return element;
}
const emptyState=text=>el('p',{className:'portal-empty-state'},text);
const jsonRequest=(url,body)=>body===undefined?api(url):apiJson(url,'POST',body);
const request=(path,body)=>jsonRequest(base+path,body);
const editor=(path,body)=>jsonRequest('/api/website/'+path,body);
function action(status,work,{campaign=false}={}){
 return async event=>{
  event?.preventDefault();
  const trigger=event?.currentTarget,version=sessionVersion,generation=composerGeneration;
  const active=()=>version===sessionVersion&&(!campaign||generation===composerGeneration);
  if(campaign?composerBusy:trigger?.getAttribute('aria-busy')==='true')return;
  if(campaign){composerBusy=true;updateComposerActions();}
  else trigger?.setAttribute('aria-busy','true');
  const feedback=$(status);
  feedback.textContent='Loading…';
  try{await work(campaign?active:event);}
  catch(error){if(active())feedback.textContent=error.message;}
  finally{
   if(!campaign)trigger?.removeAttribute('aria-busy');
   if(active()){
    if(campaign){composerBusy=false;updateComposerActions();}
    if(feedback.textContent==='Loading…')feedback.textContent='';
   }
  }
 };
}
const campaignAction=work=>action('compose-status',work,{campaign:true});


const chosen=new Set();
let audienceGeneration=0, composerGeneration=0, composerBusy=false, queuePending=false;
let current=null, deliveryEnabled=false, audienceAfter=null, audienceResult=null, subscriberOffset=0, testRequest=null;
let article=null;
let draftBaseline='';
const blockTypes={text:'Paragraph',heading:'Heading',bold:'Bold paragraph',italic:'Italic paragraph',link:'Link',button:'Button',image:'Image'};
function updateBlockControls(){
 const blocks=[...$('blocks').children];
 $('block-add').disabled=blocks.length>=20;
 for(const [i,block] of blocks.entries()){
  block.querySelector('[data-block-action="up"]').disabled=i===0;
  block.querySelector('[data-block-action="down"]').disabled=i===blocks.length-1;
  block.querySelector('[data-block-action="remove"]').disabled=blocks.length===1;
 }
}
function blockAction(name,label,path,handler){
 const control=button('',handler);
 control.className='small-btn icon-control campaign-block-control';
 control.dataset.blockAction=name;
 control.setAttribute('aria-label',label);
 control.title=label;
 control.innerHTML='<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+path+'"/></svg>';
 return control;
}
function addBlock(initial={type:'text',text:'',url:''},focus=false){
 if($('blocks').children.length>=20)return;
 const wrapper=el('div',{className:'website-campaign-block'});
 const kind=el('select');
 kind.setAttribute('aria-label','Block format');
 for(const [type,label] of Object.entries(blockTypes))kind.add(new Option(label,type));
 kind.value=initial.type;
 const content=el('textarea');
 content.value=initial.text;
 content.required=true;
 const url=el('input');
 url.type='url';
 url.maxLength=1000;
 url.value=initial.url||'';
 const urlLabel=el('label',{},'HTTPS address ');
 urlLabel.append(url);
 const contentLabel=el('label');
 contentLabel.append(content);
 const adjust=()=>{
  wrapper.dataset.type=kind.value;
  url.required=['image','link','button'].includes(kind.value);
  urlLabel.hidden=url.disabled=!url.required;
  const paragraph=['text','bold','italic'].includes(kind.value);
  content.rows=paragraph?6:2;
  content.maxLength=kind.value==='text'?2400:200;
  const label=({image:'Image description',link:'Link text',button:'Button text',heading:'Heading'})[kind.value]||'Paragraph';
  content.setAttribute('aria-label',label);
  content.placeholder=paragraph?'Write your message…':label;
  urlLabel.firstChild.textContent=(kind.value==='image'?'Image URL':'HTTPS address')+' ';
 };
 kind.addEventListener('change',adjust);
 adjust();
 const toolbar=el('div',{className:'campaign-block-toolbar'});
 const actions=el('div',{className:'campaign-block-actions'});
 const move=(direction)=>{
  const sibling=direction==='up'?wrapper.previousElementSibling:wrapper.nextElementSibling;
  if(!sibling)return;
  if(direction==='up')sibling.before(wrapper);else sibling.after(wrapper);
  updateBlockControls();
  const control=wrapper.querySelector('[data-block-action="'+direction+'"]');
  (control.disabled?kind:control).focus();
 };
 actions.append(
  blockAction('up','Move block up','m18 15-6-6-6 6',()=>move('up')),
  blockAction('down','Move block down','m6 9 6 6 6-6',()=>move('down')),
  blockAction('remove','Remove block','M4 7h16M10 11v6m4-6v6M6 7l1 14h10l1-14M9 7V4h6v3',()=>{
   if($('blocks').children.length===1)return;
   const next=wrapper.nextElementSibling||wrapper.previousElementSibling;
   wrapper.remove();
   updateBlockControls();
   (next?.querySelector('select')||$('block-add')).focus();
  })
 );
 toolbar.append(kind,actions);
 wrapper.append(toolbar,contentLabel,urlLabel);
 $('blocks').append(wrapper);
 updateBlockControls();
 if(focus)content.focus();
}
function audience(display=false){
 const selected=!display&&$('selection').value==='selected';
 if(selected&&!chosen.size)throw Error('Select at least one individual recipient.');
 return {includeNonSubscribers:$('include-non-subscribers').checked,member:$('member').value,role:$('role').value.trim(),participation:$('participation').value,
  query:selected?'':$('audience-query').value,selected:selected?[...chosen]:[]};
}
function draftContent(){
 const blocks=[...$('blocks').children].map(el=>{
  const type=el.querySelector('select').value;
  const text=el.querySelector('textarea').value;
  return {type,text,url:el.querySelector('input').value};
 });
 return {subject:$('subject').value,blocks};
}
function composition(){
 if(!$('compose').reportValidity())throw Error('Complete the required campaign fields.');
 return draftContent();
}
const draftState=()=>JSON.stringify([draftContent(),$('include-non-subscribers').checked,['member','role','participation','audience-query','selection','schedule'].map(id=>$(id).value),[...chosen]]);
function showComposer(show){
 $('compose').hidden=!show;
 $('campaign-directory').hidden=show;
 $('subscribers').hidden=show;
 (show?$('compose-title'):$('new')).focus({preventScroll:true});
}
function updateComposerActions(){
 for(const control of [$('campaign-back'),$('compose').querySelector('button[type="submit"]'),$('preview')])control.disabled=composerBusy;
 for(const id of ['test-email','confirm-open'])$(id).disabled=composerBusy||!deliveryEnabled;
}
function edit(item=null){
 composerGeneration++;
 composerBusy=false;
 queuePending=false;
 $('campaign-dialog').querySelector('form[method="dialog"] button').disabled=false;
 updateComposerActions();
 current=item?.id?item:null;
 article=item?.article??null;
 $('campaign-article').hidden=!article;
 $('campaign-article').textContent=article?'This campaign waits for the selected article to be published at '+article.canonical+'.':'';
 $('compose-title').textContent=current?'Edit campaign':'New campaign';
 $('subject').value=item?.subject||'';
 $('blocks').replaceChildren();
 for(const block of item?.blocks?.length?item.blocks:[{type:'text',text:''}])addBlock(block);
 for(const name of ['member','role','participation'])$(name).value=item?.audience?.[name]||'';
 $('include-non-subscribers').checked=item?.audience?.includeNonSubscribers===true;
 $('audience-query').value=item?.audience?.query||'';
 $('selection').value=item?.audience?.selected?.length?'selected':'all';
 chosen.clear();
 for(const email of item?.audience?.selected||[])chosen.add(email);
 $('campaign-filters').open=['member','role','participation'].some(name=>$(name).value);
 clearRecipientResults();
 $('schedule').value='';
 updateDeliveryLabel();
 $('compose-status').textContent='';
 draftBaseline=draftState();
}
async function save(active){
 const item={...composition(),audience:audience(),revision:current?.revision,article};
 const snapshot=draftState();
 const result=await request('campaigns'+(current?'/'+current.id:''),item);
 const saved={...item,...result,status:'draft'};
 if(!active())return saved;
 current=saved;
 $('compose-title').textContent='Edit campaign';
 $('compose-status').textContent='Campaign saved.';
 draftBaseline=snapshot;
 await campaigns();
 return saved;
}
async function campaigns(){
 const version=sessionVersion;
 const data=await request('campaigns');
 if(version!==sessionVersion)return;
 deliveryEnabled=data.enabled;
 $('campaign-status').textContent=data.enabled?'':'Delivery is unavailable. You can still prepare and preview campaigns.';
 updateComposerActions();
 renderTable('campaign-list','campaign-empty',data.rows,item=>{
  const actions=el('div',{className:'hub-tools'});
  actions.append(button(item.status==='draft'?'Edit':'Preview',action('campaign-status',async()=>{
   const generation=composerGeneration,version=sessionVersion;
   const saved=await request('campaigns/'+item.id);
   if(generation!==composerGeneration||version!==sessionVersion)return;
   if(saved.status==='draft'){edit(saved);showComposer(true);}
   else await preview(saved);
  })));
  if(item.can_cancel)actions.append(button('Cancel',action('campaign-status',async()=>{
   if(window.confirm('Cancel this scheduled campaign?')){await request('campaigns/'+item.id+'/cancel',{});await campaigns();}
  })));
  const {stats}=item;
  const details=stats.recipients?[`${stats.recipients} recipients`,`${stats.accepted} accepted`,`${stats.delivered} delivered`,
   `${stats.bounced} bounced`,`${stats.failed} failed`,`${stats.skipped} skipped`,`${stats.attention} need review`,
   ...(data.tracking?[`${stats.opened} opened`,`${stats.clicked} clicked`]:[])].join(' · '):'—';
  return [item.subject,pill(item.status),date(item.scheduled_at),details,actions];
 });
}
function updateRecipientCount(){
 const parts=[];
 if(audienceResult)parts.push(audienceResult.overLimit?'Over 1,000 matching recipients':audienceResult.count+' matching recipients');
 if($('selection').value==='selected')parts.push(chosen.size+' selected');
 $('audience-count').textContent=parts.join(' · ');
}
function clearRecipientResults(){
 audienceGeneration++;
 audienceAfter=null;
 audienceResult=null;
 $('audience-list').replaceChildren();
 $('audience-more').hidden=true;
 $('audience-load').disabled=false;
 $('audience-more').disabled=false;
 updateRecipientCount();
}
async function recipients(append){
 if($('audience-load').disabled||(append&&!audienceAfter))return;
 const generation=++audienceGeneration;
 const options=audience(true),filters=JSON.stringify(options);
 const active=()=>generation===audienceGeneration&&filters===JSON.stringify(audience(true));
 $('audience-load').disabled=$('audience-more').disabled=true;
 $('audience-count').textContent='Checking…';
 try{
  const result=await request('campaigns/audience',{audience:options,after:append?audienceAfter:null});
  if(!active())return;
  const list=$('audience-list');
  if(!append)list.replaceChildren();
  audienceResult=result;
  for(const email of result.emails){
   const label=el('label',{className:'hub-check'});
   const input=el('input');
   input.type='checkbox';
   input.checked=chosen.has(email);
   input.addEventListener('change',()=>{
    $('selection').value='selected';
    if(input.checked)chosen.add(email);else chosen.delete(email);
    updateRecipientCount();
   });
   label.append(input,el('span',{},email));
   list.append(label);
  }
  audienceAfter=result.next;
  $('audience-more').hidden=!audienceAfter;
  updateRecipientCount();
 }catch(error){if(active())$('audience-count').textContent=error.message;}
 finally{if(active())$('audience-load').disabled=$('audience-more').disabled=false;}
}
function dialog(title,content){
 $('dialog-title').textContent=title;
 $('dialog-content').replaceChildren(content);
 $('campaign-dialog').showModal();
}
async function preview(item){
 showPreview(await request('campaigns/preview',item));
}
function showPreview(result){
 const frame=el('iframe');
 frame.title='Email preview';
 frame.className='website-email-preview';
 frame.src='/website-management/campaign-preview';
 frame.addEventListener('load',()=>frame.contentWindow.postMessage({kind:'campaign-preview',html:result.html},location.origin),{once:true});
 dialog(result.subject,frame);
}
function scheduledAt(){
 const value=$('schedule').value;
 if(!value)return null;
 const when=new Date(value);
 if(!Number.isFinite(+when))throw Error('Choose a valid scheduled time.');
 const local=new Date(+when-when.getTimezoneOffset()*60_000).toISOString().slice(0,16);
 if(local!==value)throw Error('This local time does not exist after the daylight saving transition.');
 return when.toISOString();
}
function updateDeliveryLabel(){
 $('confirm-open').textContent=$('schedule').value?'Review & schedule':'Review & send';
}
async function confirmation(active){
 const scheduled=scheduledAt(),snapshot=draftState();
 const {id,revision,subject,article}=await save(active);
 if(!active())return;
 if(draftState()!==snapshot)throw Error('The campaign changed. Review it again before sending.');
 const info=await request('campaigns/'+id+'/confirmation?revision='+encodeURIComponent(revision));
 if(!active())return;
 if(draftState()!==snapshot)throw Error('The campaign changed. Review it again before sending.');
 if(!info.count||info.count>info.limit)throw Error('Choose between one and '+info.limit+' recipients.');
 const details=el('div',{className:'hub-form'});
 const when=scheduled?'on '+scheduleFormatter.format(new Date(scheduled))+(schedulingZone?' ('+schedulingZone+')':''):'now';
 details.append(el('p',{},`Send “${subject}” to ${info.count} eligible recipients ${when}?`));
 if(article)details.append(el('p',{},'Delivery waits until the selected article is public.'));
 const label=el('label',{},'Enter the recipient count to confirm ');
 const count=el('input');
 count.inputMode='numeric';
 label.append(count);
 const status=el('p');
 status.id='confirm-status';
 status.setAttribute('role','status');
 const submit=button('Confirm campaign',action('confirm-status',async()=>{
  if(count.value!==String(info.count))throw Error('Enter the displayed recipient count.');
  if(!active()||draftState()!==snapshot)throw Error('The campaign changed. Close this review and try again.');
  const close=$('campaign-dialog').querySelector('form[method="dialog"] button');
  queuePending=true;
  close.disabled=submit.disabled=true;
  try{
   await request('campaigns/'+id+'/queue',{...info,confirm:info.count,scheduledAt:scheduled});
   if(!active())return;
   $('campaign-dialog').close();
   edit();
   showComposer(false);
   await campaigns();
   $('campaign-status').textContent='Campaign queued.';
  }finally{if(active()){
   queuePending=false;
   close.disabled=submit.disabled=false;
  }}
 }));
 submit.className='primary';
 details.append(label,submit,status);
 dialog('Confirm email campaign',details);
}

async function subscribers(){
 const parameters=new URLSearchParams(new FormData($('subscriber-filters')));
 $('subscriber-export').href=base+'subscribers/export?'+parameters;
 const data=await request('subscribers?'+parameters+'&offset='+subscriberOffset);
 $('subscriber-prev').hidden=$('subscriber-prev').disabled=subscriberOffset===0;
 $('subscriber-next').hidden=$('subscriber-next').disabled=!data.more;
 const count=data.rows.length;
 $('subscriber-status').textContent=count===0?'':subscriberOffset===0&&!data.more?
  count+(count===1?' matching subscription record':' matching subscription records'):
  'Showing '+(subscriberOffset+1)+'–'+(subscriberOffset+count);
 renderTable('subscriber-list','subscriber-empty',data.rows,item=>[
  item.email,pill(item.status),item.source.replaceAll('_',' '),date(item.recorded_at)
 ]);
}

const conversionLabels={membership_application_completed:'Membership verification events (GA4)',newsletter_subscription_confirmed:'Newsletter confirmations (GA4)'};
const WEEKDAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const SVG_NS='http://www.w3.org/2000/svg';
const svgEl=(tag,attrs={})=>{
 const el=document.createElementNS(SVG_NS,tag);
 for(const [key,value] of Object.entries(attrs))el.setAttribute(key,String(value));
 return el;
};
const isNum=value=>typeof value==='number'&&Number.isFinite(value);
const fmtInt=value=>isNum(value)?Math.round(value).toLocaleString():'—';
const fmtPct=(value,digits=1)=>isNum(value)?new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:digits,minimumFractionDigits:0}).format(value):'—';
function fmtDuration(seconds){
 if(!isNum(seconds)||seconds<0)return '—';
 const total=Math.round(seconds);
 if(total<60)return total+' s';
 const hrs=Math.floor(total/3600),mins=Math.floor((total%3600)/60),secs=total%60;
 if(hrs)return hrs+'h '+mins+'m';
 return mins+'m '+secs+'s';
}
const fmtDurationAvg=(duration,users)=>isNum(duration)&&isNum(users)&&users>0?duration/users:null;
function deltaBadge(cur,prev,mode='pct'){
 if(!isNum(cur)||!isNum(prev))return null;
 if(mode==='pp'){
  const diff=(cur-prev)*100;
  const rounded=Math.round(diff*10)/10;
  const sign=rounded>0?'+':'';
  return {text:sign+rounded.toFixed(1)+' pp',cls:rounded>0?'is-up':rounded<0?'is-down':'is-flat'};
 }
 if(prev===0){
  if(cur===0)return {text:'0%',cls:'is-flat'};
  return {text:'New',cls:'is-up',title:'Previous period was 0'};
 }
 const pct=((cur-prev)/prev)*100;
 const rounded=Math.round(pct*10)/10;
 const sign=rounded>0?'+':'';
 return {text:sign+rounded.toFixed(1)+'%',cls:rounded>0?'is-up':rounded<0?'is-down':'is-flat'};
}
const reportDate=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'});
const shortDate=new Intl.DateTimeFormat(undefined,{month:'short',day:'numeric',timeZone:'UTC'});
const parseGaDate=raw=>/^\d{8}$/.test(raw)?raw.slice(0,4)+'-'+raw.slice(4,6)+'-'+raw.slice(6,8):raw;
const localIso=value=>value.getFullYear()+'-'+String(value.getMonth()+1).padStart(2,'0')+'-'+String(value.getDate()).padStart(2,'0');
function presetDates(preset){
 const today=new Date();today.setHours(0,0,0,0);
 const yesterday=new Date(today);yesterday.setDate(yesterday.getDate()-1);
 const daysAgo=n=>{const d=new Date(today);d.setDate(d.getDate()-n);return d;};
 if(preset==='yesterday')return [localIso(yesterday),localIso(yesterday)];
 if(preset==='this-month'){
  const start=new Date(today.getFullYear(),today.getMonth(),1);
  return [localIso(start),localIso(today.getDate()===1?today:yesterday)];
 }
 if(preset==='last-month'){
  const start=new Date(today.getFullYear(),today.getMonth()-1,1);
  const end=new Date(today.getFullYear(),today.getMonth(),0);
  return [localIso(start),localIso(end)];
 }
 if(preset==='ytd'){
  const start=new Date(today.getFullYear(),0,1);
  return [localIso(start),localIso(today.getMonth()===0&&today.getDate()===1?today:yesterday)];
 }
 const count=Number(preset);
 if(Number.isInteger(count)&&count>=1&&count<=366)return [localIso(daysAgo(count)),localIso(yesterday)];
 return null;
}
function csvField(value){
 const text=String(value??'').replace(/^([\s\uFEFF]*[=+@\uFF1D\uFF0B\uFF20\uFF0D-]|[\r\n\t])/u,"'$1");
 return '"'+text.replaceAll('"','""')+'"';
}
function summarizeConversions(report,dimensionIndex=0){
 const totals=new Map();
 if(!report||report.thresholded)return totals;
 for(const row of report.rows){
  const key=row.dimensions[dimensionIndex];
  const event=row.dimensions[dimensionIndex+1];
  const count=row.metrics[0];
  if(!key||!isNum(count))continue;
  const entry=totals.get(key)||{total:0,events:[]};
  entry.total+=count;
  if(event&&count>0)entry.events.push(`${fmtInt(count)} ${conversionLabels[event]||event}`);
  totals.set(key,entry);
 }
 return totals;
}
function reportTable(title,columns,values,thresholded){
 const section=el('article');
 section.append(el('h4',{},title));
 if(thresholded)section.append(el('p',{},'Google applied data thresholds to this report.'));
 if(!values.length){section.append(emptyState('No rows returned for this period.'));return section;}
 const {scroll,body}=createDataTable(columns.map(name=>[name,false]),title);
 for(const valuesRow of values)row(body,valuesRow);
 section.append(scroll);
 return section;
}
function appendDelta(container,delta){
 if(!delta){container.append(el('span',{},'—'));return;}
 const badge=el('span',{className:'analytics-delta '+delta.cls},delta.text);
 if(delta.title)badge.title=delta.title;
 container.append(badge);
}
function analyticsPanel(title,note=''){
 const section=el('section',{className:'analytics-panel'});
 const header=el('div',{className:'analytics-panel-header'});
 header.append(el('h4',{},title));
 section.append(header);
 if(note){const p=el('p',{className:'analytics-note'},note);section.append(p);}
 return {section,header};
}
function miniBar(value,max){
 const svg=svgEl('svg',{class:'analytics-bar-svg',viewBox:'0 0 100 5',preserveAspectRatio:'none','aria-hidden':'true'});
 svg.append(svgEl('rect',{class:'analytics-bar-track',x:0,y:0,width:100,height:5,rx:2.5}));
 if(isNum(value)&&value>0&&isNum(max)&&max>0){
  const pct=Math.max(1,Math.min(100,(value/max)*100));
  svg.append(svgEl('rect',{class:'analytics-bar-fill',x:0,y:0,width:pct.toFixed(2),height:5,rx:2.5}));
 }
 return svg;
}
function createDataTable(columns,title){
 const scroll=el('div',{className:title?'website-table-wrap':'analytics-table-scroll'});
 const table=el('table',{className:title?'website-record-table':'analytics-table'});
 if(title){
  table.setAttribute('role','table');
  table.setAttribute('aria-label',title);
 }
 const head=table.createTHead().insertRow();
 for(const [name,num] of columns){const th=el('th',{},name);if(num)th.className='is-num';head.append(th);}
 const body=table.createTBody();
 scroll.append(table);
 return {scroll,body};
}
function summaryMetricRows(summary){
 const period=name=>summary.rows.find(item=>item.dimensions.includes(name))?.metrics||[];
 const cur=period('current'),prev=period('previous');
 return [
  ['Active visitors',cur[0],prev[0],fmtInt,'pct',v=>isNum(v)?v:''],
  ['New visitors',cur[6],prev[6],fmtInt,'pct',v=>isNum(v)?v:''],
  ['Sessions',cur[1],prev[1],fmtInt,'pct',v=>isNum(v)?v:''],
  ['Page views',cur[2],prev[2],fmtInt,'pct',v=>isNum(v)?v:''],
  ['Engagement rate',cur[3],prev[3],v=>fmtPct(v,1),'pp',v=>isNum(v)?(v*100).toFixed(2)+'%':''],
  ['Avg. engagement',fmtDurationAvg(cur[5],cur[0]),fmtDurationAvg(prev[5],prev[0]),fmtDuration,'pct',v=>isNum(v)?Math.round(v):''],
  ['Avg. session',cur[4],prev[4],fmtDuration,'pct',v=>isNum(v)?Math.round(v):''],
  ['Pages / session',isNum(cur[2])&&isNum(cur[1])&&cur[1]>0?cur[2]/cur[1]:null,isNum(prev[2])&&isNum(prev[1])&&prev[1]>0?prev[2]/prev[1]:null,v=>isNum(v)?v.toFixed(2):'—','pct',v=>isNum(v)?v.toFixed(2):'']
 ];
}
function analyticsKpis(summary){
 const grid=el('dl',{className:'analytics-kpi-grid'});
 for(const [label,nowVal,prevVal,format,mode] of summaryMetricRows(summary)){
  const card=el('div',{className:'analytics-kpi-card'});
  const foot=el('div',{className:'analytics-kpi-foot'});
  appendDelta(foot,deltaBadge(nowVal,prevVal,mode));
  foot.append(el('span',{},'Prev '+format(prevVal)));
  card.append(el('dt',{},label),el('dd',{},format(nowVal)),foot);
  grid.append(card);
 }
 return grid;
}
function niceMax(value){
 if(!isNum(value)||value<=0)return 4;
 const exp=Math.pow(10,Math.floor(Math.log10(value)));
 const scaled=value/exp;
 const step=scaled<=1?1:scaled<=2?2:scaled<=5?5:10;
 return step*exp;
}
function analyticsTrendChart(daily,selectedRange){
 const {section,header}=analyticsPanel('Traffic trend');
 if(daily.thresholded){
  const note=el('p',{className:'analytics-note'},'Google withheld some daily data for privacy.');
  section.append(note);
 }
 const points=daily.rows
  .map(row=>{
   const iso=parseGaDate(row.dimensions[0]);
   const ts=Date.parse(iso);
   return Number.isFinite(ts)?{iso,ts,activeUsers:row.metrics[0],sessions:row.metrics[1],screenPageViews:row.metrics[2],newUsers:row.metrics[3]}:null;
  })
  .filter(Boolean)
  .sort((a,b)=>a.ts-b.ts);
 if(!points.length){
  section.append(emptyState('No daily data returned for this period.'));
  return section;
 }
 const seriesList=[['activeUsers','Active visitors'],['sessions','Sessions'],['screenPageViews','Page views'],['newUsers','New visitors']];
 let activeKey='activeUsers',activeIndex=points.length-1;
 const switcher=makeSwitcher('Trend metric','metric',seriesList,key=>{activeKey=key;draw();});
 const readout=el('div',{className:'analytics-chart-readout'});
 readout.setAttribute('aria-live','polite');
 const wrap=el('div',{className:'analytics-chart-wrap'});
 const rangeStart=Date.parse(selectedRange.startDate);
 const rangeEnd=Date.parse(selectedRange.endDate);
 const dayMs=86400_000;
 const totalDays=Math.max(1,Math.round((rangeEnd-rangeStart)/dayMs)+1);
 const span=Math.max(dayMs,rangeEnd-rangeStart);
 const updateReadout=()=>{
  const pt=points[activeIndex];
  readout.replaceChildren();
  readout.append(el('strong',{},reportDate.format(new Date(pt.iso))));
  for(const [key,label] of seriesList)readout.append(el('span',{},label+': '+fmtInt(pt[key])));
 };
 const draw=()=>{
  wrap.replaceChildren();
  for(const btn of switcher.children)btn.setAttribute('aria-pressed',String(btn.dataset.metric===activeKey));
  const width=720,height=210,padL=46,padR=16,padT=14,padB=28;
  const plotW=width-padL-padR,plotH=height-padT-padB;
  const maxVal=niceMax(Math.max(0,...points.map(p=>isNum(p[activeKey])?p[activeKey]:0)));
  const xFor=ts=>totalDays===1?padL+plotW/2:padL+((ts-rangeStart)/span)*plotW;
  const yFor=v=>padT+plotH-(Math.max(0,v)/maxVal)*plotH;
  const svg=svgEl('svg',{class:'analytics-chart-svg',viewBox:`0 0 ${width} ${height}`,role:'img',tabindex:0,
   'aria-label':'Daily '+seriesList.find(([k])=>k===activeKey)[1].toLowerCase()+' chart. Use left and right arrow keys to inspect days.'});
  for(const tick of [0,0.5,1]){
   const val=maxVal*tick,y=yFor(val);
   svg.append(svgEl('line',{class:'analytics-chart-grid',x1:padL,y1:y.toFixed(1),x2:width-padR,y2:y.toFixed(1)}));
   const label=svgEl('text',{class:'analytics-chart-axis-text',x:padL-8,y:(y+4).toFixed(1),'text-anchor':'end'});
   label.textContent=Number.isInteger(val)?val.toLocaleString():val.toFixed(1);
   svg.append(label);
  }
  const tickDates=totalDays===1?[rangeStart]:[rangeStart,rangeStart+Math.round((rangeEnd-rangeStart)/2),rangeEnd];
  tickDates.forEach((ts,idx)=>{
   const anchor=totalDays===1?'middle':idx===0?'start':idx===2?'end':'middle';
   const label=svgEl('text',{class:'analytics-chart-axis-text',x:xFor(ts).toFixed(1),y:height-8,'text-anchor':anchor});
   label.textContent=shortDate.format(new Date(ts));
   svg.append(label);
  });
  // Break line segments across missing calendar dates instead of interpolating fabricated days.
  const segments=[];
  let current=[];
  for(let i=0;i<points.length;i++){
   const p=points[i],val=p[activeKey];
   if(!isNum(val)){if(current.length){segments.push(current);current=[];}continue;}
   if(current.length&&p.ts-current.at(-1).ts>dayMs*1.5){segments.push(current);current=[];}
   current.push(p);
  }
  if(current.length)segments.push(current);
  for(const seg of segments){
   if(seg.length>=2){
    const d=seg.map((p,i)=>(i?'L':'M')+xFor(p.ts).toFixed(1)+' '+yFor(p[activeKey]).toFixed(1)).join(' ');
    const area=d+` L${xFor(seg.at(-1).ts).toFixed(1)} ${(padT+plotH).toFixed(1)} L${xFor(seg[0].ts).toFixed(1)} ${(padT+plotH).toFixed(1)} Z`;
    svg.append(svgEl('path',{class:'analytics-chart-area',d:area}));
    svg.append(svgEl('path',{class:'analytics-chart-line',d}));
   }
  }
  const crosshair=svgEl('line',{class:'analytics-chart-crosshair',x1:0,y1:padT,x2:0,y2:padT+plotH});
  const activeDot=svgEl('circle',{class:'analytics-chart-dot is-active',cx:0,cy:0,r:4.5});
  svg.append(crosshair,activeDot);
  for(const p of points){
   if(!isNum(p[activeKey]))continue;
   if(points.length<=45||segments.some(seg=>seg.length===1&&seg[0]===p)){
    svg.append(svgEl('circle',{class:'analytics-chart-dot',cx:xFor(p.ts).toFixed(1),cy:yFor(p[activeKey]).toFixed(1),r:points.length>20?2.5:3.2}));
   }
  }
  const syncMarker=()=>{
   const p=points[activeIndex],val=p[activeKey],x=xFor(p.ts).toFixed(1);
   crosshair.setAttribute('x1',x);crosshair.setAttribute('x2',x);
   if(isNum(val)){activeDot.setAttribute('cx',x);activeDot.setAttribute('cy',yFor(val).toFixed(1));activeDot.removeAttribute('visibility');}
   else activeDot.setAttribute('visibility','hidden');
   updateReadout();
  };
  const nearestIndex=clientX=>{
   const matrix=svg.getScreenCTM();
   if(!matrix)return activeIndex;
   const xSvg=(clientX-matrix.e)/matrix.a;
   let best=0,bestDist=Infinity;
   for(let i=0;i<points.length;i++){
    const dist=Math.abs(xFor(points[i].ts)-xSvg);
    if(dist<bestDist){bestDist=dist;best=i;}
   }
   return best;
  };
  const hit=svgEl('rect',{class:'analytics-chart-hit',x:padL,y:padT,width:plotW,height:plotH});
  hit.addEventListener('pointermove',event=>{activeIndex=nearestIndex(event.clientX);syncMarker();});
  hit.addEventListener('click',event=>{activeIndex=nearestIndex(event.clientX);syncMarker();});
  svg.addEventListener('keydown',event=>{
   if(event.key==='ArrowLeft'){event.preventDefault();activeIndex=Math.max(0,activeIndex-1);syncMarker();}
   else if(event.key==='ArrowRight'){event.preventDefault();activeIndex=Math.min(points.length-1,activeIndex+1);syncMarker();}
   else if(event.key==='Home'){event.preventDefault();activeIndex=0;syncMarker();}
   else if(event.key==='End'){event.preventDefault();activeIndex=points.length-1;syncMarker();}
  });
  svg.append(hit);
  syncMarker();
  wrap.append(svg);
 };
 header.append(switcher);
 section.append(readout,wrap);
 if(points.length<totalDays){
  const gapNote=el('p',{className:'analytics-note'},`GA4 returned ${points.length} of ${totalDays} calendar days in this range. Missing dates are left blank.`);
  section.append(gapNote);
 }
 const details=el('details',{className:'analytics-daily-details'});
 details.append(el('summary',{},'Daily data table'));
 const {scroll,body}=createDataTable([['Date',false],['Active visitors',true],['New visitors',true],['Sessions',true],['Page views',true]]);
 for(const p of [...points].reverse()){
  const tr=body.insertRow();
  tr.append(el('td',{},reportDate.format(new Date(p.iso))));
  for(const key of ['activeUsers','newUsers','sessions','screenPageViews'])tr.append(numCell(fmtInt(p[key])));
 }
 details.append(scroll);
 section.append(details);
 draw();
 return section;
}
function outcomeCount(report,event,period){
 if(report.unavailable)return null;
 const row=report.rows.find(item=>item.dimensions.includes(event)&&item.dimensions.includes(period));
 return row?row.metrics[0]??null:report.thresholded?null:0;
}
function outcomeRows(conversion,summary,applicationCounts){
 const sessions=summary?.rows.find(item=>item.dimensions.includes('current'))?.metrics[1]??null;
 return [
  ...(applicationCounts?[{label:'Membership applications (portal records)',cur:applicationCounts.current,prev:applicationCounts.previous,rate:null,delta:deltaBadge(applicationCounts.current,applicationCounts.previous,'pct')}]:[]),
  ...Object.entries(conversionLabels).map(([event,label])=>{
  const cur=outcomeCount(conversion,event,'current'),prev=outcomeCount(conversion,event,'previous');
  const rate=!conversion.unavailable&&!conversion.thresholded&&isNum(cur)&&isNum(sessions)&&sessions>0?cur/sessions:null;
  return {label,cur,prev,rate,delta:deltaBadge(cur,prev,'pct')};
  })
 ];
}
function analyticsOutcomesPanel(conversion,summary,applicationCounts){
 const {section}=analyticsPanel('Website outcomes',applicationCounts?'Membership application totals come directly from portal records. GA4 event counts include only visitors who allow analytics measurement.':conversion.thresholded?'Google applied data thresholds to this report.':'Conversion rate divides confirmed completions by total GA4 sessions.');
 const {scroll,body}=createDataTable([['Outcome',false],['Selected',true],['Previous',true],['Change',true],['Per session',true]]);
 for(const {label,cur,prev,rate,delta} of outcomeRows(conversion,summary,applicationCounts)){
  const tr=body.insertRow();
  const dCell=numCell('');appendDelta(dCell,delta);
  tr.append(el('td',{},label),numCell(fmtInt(cur)),numCell(fmtInt(prev)),dCell,numCell(isNum(rate)?fmtPct(rate,rate<0.01?2:1):'—'));
 }
 section.append(scroll);
 return section;
}
function analyticsNewReturningPanel(report){
 const {section}=analyticsPanel('New vs returning visitors',report.thresholded?'Google applied data thresholds to this report.':'');
 const entries=report.rows.filter(item=>isNum(item.metrics[0]));
 if(!entries.length){section.append(emptyState('No visitor breakdown returned for this period.'));return section;}
 const totalUsers=entries.reduce((sum,item)=>sum+item.metrics[0],0);
 const find=name=>entries.find(item=>item.dimensions[0].toLowerCase()===name);
 const newRow=find('new'),retRow=find('returning');
 if(totalUsers>0&&(newRow||retRow)){
  const newPct=((newRow?.metrics[0]||0)/totalUsers)*100;
  const svg=svgEl('svg',{class:'analytics-split-svg',viewBox:'0 0 100 12',preserveAspectRatio:'none',role:'img',
   'aria-label':`New visitors ${newPct.toFixed(1)}%, returning visitors ${(100-newPct).toFixed(1)}%`});
  svg.append(svgEl('rect',{class:'analytics-split-secondary',x:0,y:0,width:100,height:12}));
  if(newPct>0)svg.append(svgEl('rect',{class:'analytics-split-primary',x:0,y:0,width:newPct.toFixed(2),height:12}));
  const legend=el('div',{className:'analytics-legend'});
  for(const [cls,label,row] of [['is-primary','New',newRow],['is-secondary','Returning',retRow]]){
   const item=el('span',{className:'analytics-legend-item'});
   const swatch=el('span',{className:'analytics-legend-swatch '+cls});
   const val=row?.metrics[0];
   item.append(swatch,el('span',{},label+': '+fmtInt(val)+(isNum(val)&&totalUsers>0?' ('+fmtPct(val/totalUsers,1)+')':'')));
   legend.append(item);
  }
  section.append(svg,legend);
 }
 const {scroll,body}=createDataTable([['Segment',false],['Visitors',true],['Sessions',true],['Avg. engagement',true],['Eng. rate',true]]);
 for(const item of entries){
  const label=item.dimensions[0];
  const tr=body.insertRow();
  tr.append(el('td',{},label.charAt(0).toUpperCase()+label.slice(1)),numCell(fmtInt(item.metrics[0])),numCell(fmtInt(item.metrics[1])),
   numCell(fmtDuration(fmtDurationAvg(item.metrics[4],item.metrics[0]))),numCell(fmtPct(item.metrics[3],1)));
 }
 section.append(scroll);
 return section;
}
function analyticsRankedTable(report,columns,renderRow,{limit=8,primaryIndex=0,minCityUsers}={}){
 const fragment=document.createDocumentFragment();
 const notes=[];
 if(report.thresholded)notes.push('Google withheld some data for privacy.');
 if(report.privacyFiltered&&minCityUsers)notes.push(`Cities with fewer than ${minCityUsers} active visitors are omitted for privacy.`);
 if(notes.length){const p=el('p',{className:'analytics-note'},notes.join(' '));fragment.append(p);}
 const entries=report.rows.filter(item=>isNum(item.metrics[primaryIndex]));
 if(!entries.length){fragment.append(emptyState('No data for this period.'));return fragment;}
 const max=Math.max(1,...entries.map(item=>item.metrics[primaryIndex]));
 const total=entries.reduce((sum,item)=>sum+item.metrics[primaryIndex],0);
 let expanded=false;
 const {scroll,body}=createDataTable(columns);
 const toggle=entries.length>limit?el('button',{},`Show all (${entries.length})`):null;
 if(toggle){toggle.type='button';toggle.className='small-btn analytics-toggle-more';}
 const draw=()=>{
  body.replaceChildren();
  const visible=expanded?entries:entries.slice(0,limit);
  for(const item of visible)body.append(renderRow(item,max,total));
  if(toggle)toggle.textContent=expanded?'Show fewer':`Show all (${entries.length})`;
 };
 draw();
 fragment.append(scroll);
 if(toggle){toggle.addEventListener('click',()=>{expanded=!expanded;draw();});fragment.append(toggle);}
 return fragment;
}
function rankedCell(label,value,max,badge=null){
 const td=el('td',{className:'analytics-label-cell'});
 const box=el('div',{className:'analytics-bar-row'});
 const top=el('span',{},label);
 if(badge?.total){
  const pill=el('span',{className:'analytics-conv-badge'},badge.total+' conv.');
  if(badge.events.length)pill.title=badge.events.join(' · ');
  top.append(pill);
 }
 box.append(top,miniBar(value,max));
 td.append(box);
 return td;
}
function numCell(text){
 const td=el('td',{className:'is-num'},text);
 return td;
}
function analyticsBreakdownCard(title,report,columns,renderRow,options={}){
 const {section}=analyticsPanel(title);
 section.append(analyticsRankedTable(report,columns,renderRow,options));
 return section;
}
function makeSwitcher(title,field,choices,select){
 const group=el('div',{className:'analytics-switch'});
 group.setAttribute('role','group');
 group.setAttribute('aria-label',title);
 for(const [id,label] of choices){
  const control=el('button',{type:'button'},label);
  control.dataset[field]=id;
  control.addEventListener('click',()=>select(id));
  group.append(control);
 }
 return group;
}
function analyticsTabbedCard(title,tabs){
 const available=tabs.filter(tab=>tab.report);
 if(!available.length)return null;
 const {section,header}=analyticsPanel(title);
 const switcher=makeSwitcher(title,'tab',available.map(tab=>[tab.id,tab.label]),id=>{activeId=id;draw();});
 const body=el('div');
 let activeId=available[0].id;
 const draw=()=>{
  for(const btn of switcher.children)btn.setAttribute('aria-pressed',String(btn.dataset.tab===activeId));
  const current=available.find(tab=>tab.id===activeId)||available[0];
  body.replaceChildren(current.render());
 };
 header.append(switcher);
 section.append(body);
 draw();
 return section;
}
function analyticsWeekdaysPanel(report){
 const {section}=analyticsPanel('Activity by weekday',report.thresholded?'Google applied data thresholds to this report.':'Helps time announcements, blog posts, and email campaigns.');
 const byDay=new Map(report.rows.map(row=>[row.dimensions[0],{sessions:row.metrics[0],users:row.metrics[1]}]));
 const rows=WEEKDAYS.map(name=>({name,...(byDay.get(name)||{sessions:null,users:null})}));
 if(!rows.some(item=>isNum(item.sessions))){section.append(emptyState('No weekday activity returned for this period.'));return section;}
 const max=Math.max(1,...rows.map(item=>isNum(item.sessions)?item.sessions:0));
 const width=640,height=160,padL=14,padR=14,padT=20,padB=28;
 const slot=(width-padL-padR)/7,barW=Math.min(54,slot-14),plotH=height-padT-padB;
 const svg=svgEl('svg',{class:'analytics-weekday-svg',viewBox:`0 0 ${width} ${height}`,role:'img','aria-label':'Sessions by day of week'});
 rows.forEach((item,index)=>{
  const x=padL+index*slot+(slot-barW)/2;
  const val=item.sessions;
  const barH=isNum(val)&&val>0?Math.max(3,(val/max)*plotH):0;
  const y=padT+plotH-barH;
  const rect=svgEl('rect',{class:'analytics-weekday-bar'+(isNum(val)?'':' is-empty'),x:x.toFixed(1),y:(isNum(val)?y:padT+plotH-2).toFixed(1),width:barW.toFixed(1),height:(isNum(val)?barH:2).toFixed(1),rx:4});
  const tip=svgEl('title');
  tip.textContent=isNum(val)?`${item.name}: ${fmtInt(val)} sessions, ${fmtInt(item.users)} active visitors`:`${item.name}: No data returned`;
  rect.append(tip);
  svg.append(rect);
  const valLabel=svgEl('text',{class:'analytics-chart-axis-text',x:(x+barW/2).toFixed(1),y:(isNum(val)?y-6:padT+plotH-7).toFixed(1),'text-anchor':'middle'});
  valLabel.textContent=fmtInt(val);
  svg.append(valLabel);
  const dayLabel=svgEl('text',{class:'analytics-chart-axis-text',x:(x+barW/2).toFixed(1),y:height-9,'text-anchor':'middle'});
  dayLabel.textContent=item.name.slice(0,3);
  svg.append(dayLabel);
 });
 section.append(svg);
 return section;
}
const visits=['Sessions','Active visitors'];
const engagement=[...visits,'Engagement rate'];
const engagementSeconds='Total engagement (s)';
const ANALYTICS_SPECS=[
 {key:'newVsReturning',title:'New vs returning',dims:['Segment'],metrics:['Active visitors', 'Sessions', 'Page views', 'Engagement rate', engagementSeconds]},
 {key:'channels',title:'Channels',dims:['Channel'],metrics:engagement,group:'Acquisition',
  headers:[['Channel',false],['Sessions',true],['Share',true],['Eng. rate',true]],label:item=>item.dimensions[0]==='(not set)'?'Unattributed':item.dimensions[0],convs:'channel',cols:[['int',0],'share',['pct',2]]},
 {key:'channelConversions',title:'Channel conversions',dims:['Channel', 'Event'],metrics:['Completions']},
 {key:'sources',title:'Sources & medium',dims:['Source / medium'],metrics:engagement,group:'Acquisition',
  headers:[['Source / medium',false],['Sessions',true],['Visitors',true],['Eng. rate',true]],cols:[['int',0],['int',1],['pct',2]]},
 {key:'referrals',title:'Referrals',dims:['Referrer'],metrics:visits,group:'Acquisition',
  headers:[['Referrer',false],['Sessions',true],['Visitors',true]],cols:[['int',0],['int',1]]},
 {key:'campaigns',title:'Traffic campaigns',dims:['Campaign'],metrics:engagement,group:'Acquisition',
  headers:[['Campaign',false],['Sessions',true],['Eng. rate',true]],convs:'campaign',cols:[['int',0],['pct',2]]},
 {key:'campaignConversions',title:'Campaign conversions',dims:['Campaign', 'Event'],metrics:['Completions']},
 {key:'pages',title:'Top pages',dims:['Page path'],metrics:['Page views', 'Active visitors', engagementSeconds],group:'Content',
  headers:[['Page',false],['Views',true],['Visitors',true],['Avg. eng.',true]],cols:[['int',0],['int',1],['dur',2,1]]},
 {key:'landingPages',title:'Landing pages',dims:['Landing page'],metrics:[...engagement, engagementSeconds],group:'Content',
  headers:[['Landing page',false],['Sessions',true],['Eng. rate',true],['Avg. eng.',true]],cols:[['int',0],['pct',2],['dur',3,1]]},
 {key:'countries',title:'Countries',dims:['Country'],metrics:visits,group:'Geography',
  tab:'Country',headers:[['Country',false],['Sessions',true],['Visitors',true],['Share',true]],cols:[['int',0],['int',1],'share']},
 {key:'regions',title:'Regions',dims:['Region', 'Country'],metrics:visits,group:'Geography',
  tab:'Region',headers:[['Region',false],['Sessions',true],['Visitors',true],['Share',true]],label:item=>[item.dimensions[0],item.dimensions[1]].filter(Boolean).join(', '),cols:[['int',0],['int',1],'share']},
 {key:'cities',title:'Cities',dims:['City', 'Region', 'Country'],metrics:visits,group:'Geography',
  tab:'City',headers:[['City',false],['Sessions',true],['Visitors',true]],label:item=>[item.dimensions[0],item.dimensions[1],item.dimensions[2]].filter(Boolean).join(', '),cols:[['int',0],['int',1]],cityPrivacy:true},
 {key:'devices',title:'Devices',dims:['Device'],metrics:engagement,group:'Technology',
  tab:'Devices',headers:[['Device',false],['Sessions',true],['Share',true],['Eng. rate',true]],label:item=>item.dimensions[0].charAt(0).toUpperCase()+item.dimensions[0].slice(1),cols:[['int',0],'share',['pct',2]]},
 {key:'browsers',title:'Browsers',dims:['Browser'],metrics:visits,group:'Technology',
  tab:'Browsers',headers:[['Browser',false],['Sessions',true],['Visitors',true],['Share',true]],cols:[['int',0],['int',1],'share']},
 {key:'systems',title:'Operating systems',dims:['Operating system'],metrics:visits,group:'Technology',
  tab:'OS',headers:[['Operating system',false],['Sessions',true],['Visitors',true],['Share',true]],cols:[['int',0],['int',1],'share']},
 {key:'weekdays',title:'Activity by weekday',dims:['Weekday'],metrics:visits},
];
const reportLabels={daily:'Daily trend',conversions:'Website outcomes',
 ...Object.fromEntries(ANALYTICS_SPECS.map(({key,title})=>[key,title]))};
function analyticsRow(item,max,total,{label=item.dimensions[0],badge,cols}){
 const tr=el('tr');
 tr.append(rankedCell(label,item.metrics[0],max,badge));
 for(const col of cols){
  const v=col==='share'?(total>0?fmtPct(item.metrics[0]/total,1):'—')
   :col[0]==='int'?fmtInt(item.metrics[col[1]])
   :col[0]==='pct'?fmtPct(item.metrics[col[1]],1)
   :fmtDuration(fmtDurationAvg(item.metrics[col[1]],item.metrics[col[2]]));
  tr.append(numCell(v));
 }
 return tr;
}
function analyticsBreakdownSpec(spec,data,convs){
 const report=data.reports[spec.key];
 if(!report)return null;
 return {
  id:spec.key,label:spec.tab||spec.title,report,
  render:(asTable)=> (asTable?analyticsRankedTable:analyticsBreakdownCard.bind(null,spec.title))(
   report,spec.headers,
   (item,max,total)=>analyticsRow(item,max,total,{
    label:spec.label?spec.label(item):item.dimensions[0],
    badge:spec.convs?convs[spec.convs]?.get(item.dimensions[0]):undefined,
    cols:spec.cols
   }),
   spec.cityPrivacy?{minCityUsers:data.minCityUsers||5}:undefined
  )
 };
}
function analyticsBreakdownGrid(output,title,specs,data,convs){
 const cards=specs.map(s=>analyticsBreakdownSpec(s,data,convs)?.render(false)).filter(Boolean);
 if(!cards.length)return;
 output.append(Object.assign(el('h4',{},title),{className:'analytics-section-title'}));
 const grid=el('div',{className:'analytics-grid-2'});grid.append(...cards);output.append(grid);
}
function exportAnalyticsCsv(data){
 if(!data?.available)return;
 const [selected,previous]=data.dateRanges;
 const lines=[];
 const push=(...cells)=>lines.push(cells.map(csvField).join(','));
 push('TMC Website Analytics Export');
 push('Selected period',selected.startDate+' to '+selected.endDate);
 push('Comparison period',previous.startDate+' to '+previous.endDate);
 lines.push('');
 const summary=data.reports.summary;
 if(summary){
  push('Summary');
  if(summary.thresholded)push('Note','Google applied data thresholds to this report.');
  push('Metric','Selected','Previous','Change');
  for(const [label,c,p,,mode,csvFmt] of summaryMetricRows(summary)){
   const csvLabel=label==='Avg. engagement'?'Avg. engagement time (s)':label==='Avg. session'?'Avg. session duration (s)':label;
   push(csvLabel,csvFmt(c),csvFmt(p),deltaBadge(c,p,mode)?.text||'');
  }
  lines.push('');
 }
 if(data.reports.daily){
  push('Daily trend');
  if(data.reports.daily.thresholded)push('Note','Google applied data thresholds to this report.');
  push('Date','Active visitors','New visitors','Sessions','Page views');
  for(const r of data.reports.daily.rows)push(parseGaDate(r.dimensions[0]),r.metrics[0]??'',r.metrics[3]??'',r.metrics[1]??'',r.metrics[2]??'');
  lines.push('');
 }
 if(data.reports.conversions||data.membershipApplications){
  const conv=data.reports.conversions||{rows:[],unavailable:true};
  push('Website outcomes');
  if(conv.thresholded)push('Note','Google applied data thresholds to this report.');
  push('Outcome','Selected','Previous','Change','Rate per session');
  for(const {label,cur,prev,delta,rate} of outcomeRows(conv,summary,data.membershipApplications)){
   push(label,cur??'',prev??'',delta?.text||'',isNum(rate)?(rate*100).toFixed(2)+'%':'');
  }
  lines.push('');
 }
 for(const {key,title,dims,metrics:mets} of ANALYTICS_SPECS){
  const report=data.reports[key];
  if(!report)continue;
  push(title);
  if(report.thresholded)push('Note','Google applied data thresholds to this report.');
  if(report.privacyFiltered)push('Note',`Cities with fewer than ${data.minCityUsers||5} active visitors are omitted for privacy.`);
  push(...dims,...mets);
  for(const r of report.rows)push(...r.dimensions,...r.metrics.map(v=>v??''));
  lines.push('');
 }
 if(data.newsletterCampaigns?.available){
  const {current,previous,tracking}=data.newsletterCampaigns;
  push('Newsletter performance');
  push('Metric','Selected','Previous','Change');
  const metrics=[['Campaigns',current.campaign_count,previous.campaign_count],['Recipients',current.recipients,previous.recipients],['Accepted by provider',current.accepted,previous.accepted],['Delivered',current.delivered,previous.delivered],['Bounced',current.bounced,previous.bounced],['Failed',current.failed,previous.failed],['Skipped',current.skipped,previous.skipped],['Needs review',current.attention,previous.attention],...(tracking?[['Opened',current.opened,previous.opened],['Clicked',current.clicked,previous.clicked]]:[])];
  for(const [label,c,p] of metrics)push(label,c??'',p??'',deltaBadge(c,p,'pct')?.text||'');
  push('Delivery rate',isNum(current.delivered)&&current.accepted>0?(current.delivered/current.accepted*100).toFixed(2)+'%':'');
  push('Bounce rate',isNum(current.bounced)&&current.accepted>0?(current.bounced/current.accepted*100).toFixed(2)+'%':'');
  if(tracking){push('Open rate',isNum(current.opened)&&current.delivered>0?(current.opened/current.delivered*100).toFixed(2)+'%':'');push('Click rate',isNum(current.clicked)&&current.delivered>0?(current.clicked/current.delivered*100).toFixed(2)+'%':'');}
  lines.push('');
  push('Newsletter campaigns','Status','Scheduled','Recipients','Accepted','Delivered','Bounced','Failed','Skipped','Needs review',...(tracking?['Opened','Clicked']:[]));
  for(const item of current.campaigns)push(item.subject,item.status?item.status.charAt(0).toUpperCase()+item.status.slice(1):'—',item.scheduled_at,item.recipients??'',item.accepted??'',item.delivered??'',item.bounced??'',item.failed??'',item.skipped??'',item.attention??'',...(tracking?[item.opened??'',item.clicked??'']:[]));
  lines.push('');
 }
 if(data.newsletterCampaigns&&!data.newsletterCampaigns.available)push('Newsletter analytics unavailable',data.newsletterCampaigns.reason||'');
 if(data.unavailableReports?.length){
  push('Unavailable sections',data.unavailableReports.map(key=>reportLabels[key]||key).join(', '));
  lines.push('');
 }
 const safeDate=v=>/^\d{4}-\d\d-\d\d$/.test(String(v||''))?v:'report';
 downloadBlob(new Blob([lines.join('\r\n')],{type:'text/csv;charset=utf-8'}),`tmc-analytics-${safeDate(selected.startDate)}-to-${safeDate(selected.endDate)}.csv`,1000);
}
let analyticsGeneration=0,realtimeGeneration=0,lastAnalyticsReport=null;
function resetRealtime(){
 realtimeGeneration++;
 const pill=$('analytics-realtime');
 pill.hidden=true;
 pill.classList.remove('is-live','is-unavailable');
 pill.removeAttribute('title');
 $('analytics-realtime-text').textContent='Active now: —';
}
async function refreshRealtime(){
 const generation=++realtimeGeneration,version=sessionVersion;
 const pill=$('analytics-realtime'),text=$('analytics-realtime-text'),btn=$('analytics-realtime-refresh');
 pill.hidden=false;
 btn.setAttribute('aria-busy','true');
 btn.disabled=true;
 try{
  const data=await request('analytics/realtime');
  if(generation!==realtimeGeneration||version!==sessionVersion)return;
  pill.classList.toggle('is-live',Boolean(data.available&&isNum(data.activeUsers)&&data.activeUsers>0));
  pill.classList.toggle('is-unavailable',!data.available||!isNum(data.activeUsers));
  if(!data.available){
   text.textContent='Active now: —';
   pill.title=data.reason||'Real-time visitor data is unavailable.';
   return;
  }
  text.textContent='Active now: '+fmtInt(data.activeUsers);
  const parts=['Active visitors in the last 30 minutes'];
  if(isNum(data.screenPageViews))parts.push(fmtInt(data.screenPageViews)+' page views');
  if(data.thresholded)parts.push('Google applied data thresholds');
  parts.push('Location excluded for privacy');
  pill.title=parts.join(' · ');
 }catch{
  if(generation!==realtimeGeneration||version!==sessionVersion)return;
  pill.classList.remove('is-live');
  pill.classList.add('is-unavailable');
  text.textContent='Active now: —';
  pill.title='Real-time visitor data is unavailable.';
 }finally{
  if(generation===realtimeGeneration&&version===sessionVersion){
   btn.removeAttribute('aria-busy');
   btn.disabled=false;
  }
 }
}
function newsletterAnalyticsPanel(report){
 const note=report.tracking?'Rates use accepted emails for delivery/bounces and delivered emails for opens/clicks. Open and click events count unique recipients; privacy proxies and scanners may inflate them.':'Open and click tracking is disabled; delivery, bounce and failure totals are still reported.';
 const {section}=analyticsPanel('Newsletter performance',note);
 if(!report.available){section.append(emptyState(report.reason||'Newsletter campaign analytics are unavailable.'));return section;}
 const {current,previous}=report;
 const metrics=[['Campaigns',current.campaign_count,previous.campaign_count],['Recipients',current.recipients,previous.recipients],['Accepted by provider',current.accepted,previous.accepted],['Delivered',current.delivered,previous.delivered],['Bounced',current.bounced,previous.bounced],['Failed',current.failed,previous.failed],['Skipped',current.skipped,previous.skipped],['Needs review',current.attention,previous.attention],...(report.tracking?[['Opened',current.opened,previous.opened],['Clicked',current.clicked,previous.clicked]]:[])];
 const grid=el('dl',{className:'analytics-kpi-grid'});
 for(const [label,nowVal,prevVal] of metrics){
  const card=el('div',{className:'analytics-kpi-card'}),foot=el('div',{className:'analytics-kpi-foot'});
  appendDelta(foot,deltaBadge(nowVal,prevVal,'pct'));
  foot.append(el('span',{},'Prev '+fmtInt(prevVal)));
  card.append(el('dt',{},label),el('dd',{},fmtInt(nowVal)),foot);grid.append(card);
 }
 section.append(grid);
 const rate=(value,total)=>isNum(value)&&isNum(total)&&total>0?fmtPct(value/total,1):'—';
 const rates=['Delivery rate: '+rate(current.delivered,current.accepted),'Bounce rate: '+rate(current.bounced,current.accepted)];
 if(report.tracking)rates.push('Open rate: '+rate(current.opened,current.delivered),'Click rate: '+rate(current.clicked,current.delivered));
 section.append(el('p',{className:'analytics-note'},rates.join(' · ')));
 if(current.campaigns.length){
  const {scroll,body}=createDataTable([['Campaign',false],['Status',false],['Scheduled',false],['Recipients',true],['Accepted',true],['Delivered',true],['Bounced',true],['Failed',true],['Skipped',true],['Needs review',true],...(report.tracking?[['Opened',true],['Clicked',true]]:[])],'Newsletter campaigns');
  for(const item of current.campaigns)row(body,[item.subject,item.status?item.status.charAt(0).toUpperCase()+item.status.slice(1):'—',date(item.scheduled_at),fmtInt(item.recipients),fmtInt(item.accepted),fmtInt(item.delivered),fmtInt(item.bounced),fmtInt(item.failed),fmtInt(item.skipped),fmtInt(item.attention),...(report.tracking?[fmtInt(item.opened),fmtInt(item.clicked)]:[])]);
  section.append(scroll);
 }else section.append(emptyState('No campaigns were sent during this period.'));
 return section;
}
async function analytics(){
 const generation=++analyticsGeneration,version=sessionVersion;
 const form=$('analytics-range');
 const range=new URLSearchParams(new FormData(form));
 const output=$('analytics-report'),status=$('analytics-status'),exportBtn=$('analytics-export');
 lastAnalyticsReport=null;
 exportBtn.disabled=true;
 output.setAttribute('aria-busy','true');
 status.textContent='Loading analytics…';
 const loading=el('div',{className:'analytics-loading'},'Loading report…');
 output.replaceChildren(loading);
 let data;
 try{
  data=await request('analytics?'+range);
 }catch(error){
  if(generation!==analyticsGeneration||version!==sessionVersion)return;
  output.setAttribute('aria-busy','false');
  output.replaceChildren();
  resetRealtime();
  status.textContent=error.message;
  return;
 }
 if(generation!==analyticsGeneration||version!==sessionVersion)return;
 output.setAttribute('aria-busy','false');
 if(!data.available){
  output.replaceChildren();
  resetRealtime();
  status.textContent=data.reason;
  return;
 }
 void refreshRealtime();
 status.textContent='';
 lastAnalyticsReport=data;
 exportBtn.disabled=false;
 const [selected,previous]=data.dateRanges;
 const fmtRange=item=>reportDate.formatRange(new Date(item.startDate),new Date(item.endDate));
 const meta=el('div',{className:'analytics-meta-strip'});
 meta.append(el('p',{},fmtRange(selected)+' vs '+fmtRange(previous)));
 const thresholdCount=Object.values(data.reports).filter(r=>r?.thresholded).length;
 if(thresholdCount)meta.append(el('p',{},'Privacy thresholds applied by Google to some sections'));
 if(data.analyticsUnavailableReason)meta.append(el('p',{},data.analyticsUnavailableReason));
 output.replaceChildren(meta);
 if(data.reports.summary)output.append(analyticsKpis(data.reports.summary));
 if(data.reports.daily)output.append(analyticsTrendChart(data.reports.daily,selected));
 const outcomesRow=[];
 if(data.reports.conversions||data.membershipApplications)outcomesRow.push(analyticsOutcomesPanel(data.reports.conversions||{rows:[],unavailable:true},data.reports.summary,data.membershipApplications));
 if(data.reports.newVsReturning)outcomesRow.push(analyticsNewReturningPanel(data.reports.newVsReturning));
 if(data.newsletterCampaigns)output.append(newsletterAnalyticsPanel(data.newsletterCampaigns));
 if(outcomesRow.length){
  const grid=el('div',{className:'analytics-grid-2'});grid.append(...outcomesRow);output.append(grid);
 }
 const convs={
  channel:summarizeConversions(data.reports.channelConversions,0),
  campaign:summarizeConversions(data.reports.campaignConversions,0)
 };
 const group=name=>ANALYTICS_SPECS.filter(spec=>spec.group===name);
 for(const title of ['Acquisition','Content'])analyticsBreakdownGrid(output,title,group(title),data,convs);
 const audienceCards=['Geography','Technology'].map(title=>{
  const tabs=group(title).map(spec=>analyticsBreakdownSpec(spec,data,convs)).filter(Boolean);
  return analyticsTabbedCard(title,tabs.map(tab=>({...tab,render:()=>tab.render(true)})));
 }).filter(Boolean);
 if(audienceCards.length||data.reports.weekdays){
  output.append(Object.assign(el('h4',{},'Audience & timing'),{className:'analytics-section-title'}));
  if(audienceCards.length){
   const grid=el('div',{className:'analytics-grid-2'});grid.append(...audienceCards);output.append(grid);
  }
  if(data.reports.weekdays)output.append(analyticsWeekdaysPanel(data.reports.weekdays));
 }
 if(data.unavailableReports?.length){
  const missing=el('p',{className:'analytics-note'},'Unavailable sections: '+data.unavailableReports.map(key=>reportLabels[key]||key).join(', ')+'.');
  output.append(missing);
 }
}

async function seo(){
 const {rows}=await editor('seo');
 const output=$('seo-report');
 output.replaceChildren();
 const summary=el('div',{className:'website-analytics-metrics'});
 for(const [label,value] of [['Published pages',rows.length],['Sitemap included',rows.filter(p=>p.indexable).length],['Pages to review',rows.filter(p=>p.issues.length).length]]){
  const card=el('div');const dl=el('dl');dl.append(el('dt',{},label),el('dd',{},String(value)));card.append(dl);summary.append(card);
 }
 const toolbar=el('div',{className:'hub-fields website-fields'});
 const searchLabel=el('label',{},'Search pages');const search=el('input');search.type='search';search.placeholder='Page, title or description';searchLabel.append(search);
 const filterLabel=el('label',{},'Show');const filter=el('select');
 for(const [value,label] of [['all','All pages'],['issues','Needs review'],['excluded','Excluded from sitemap']])filter.add(new Option(label,value));
 filterLabel.append(filter);toolbar.append(searchLabel,filterLabel);
 const list=el('div',{className:'website-seo-list'});
 const render=()=>{
  list.replaceChildren();
  const query=search.value.trim().toLowerCase();
  const matching=rows.filter(p=>[p.path,p.title,p.description].some(v=>String(v||'').toLowerCase().includes(query))&&(filter.value==='all'||(filter.value==='issues'?p.issues.length:!p.indexable)));
  for(const item of matching){
   const card=el('article',{className:'website-seo-card'});
   const header=el('div',{className:'website-seo-card-heading'});
   const heading=el('div');heading.append(el('h4',{},item.title||item.path),el('p',{},item.path));
   const edit=el('a',{},'Edit page');edit.href='/api/website/?page='+encodeURIComponent(item.id);edit.className='small-btn';
   header.append(heading,edit);
   const badges=el('div',{className:'website-actions'});badges.append(pill(item.indexable?'Sitemap included':'Sitemap excluded'),pill(item.issues.length?'Needs review':'No metadata issues'));
   const fields=el('dl',{className:'website-seo-fields'});
   for(const [label,value] of [['Description',item.description||'No description'],['Canonical URL',item.canonical||'Not set']]){const field=el('div');field.append(el('dt',{},label),el('dd',{},value));fields.append(field);}
   card.append(header,badges,fields);
   if(item.issues.length){const issues=el('ul');for(const issue of item.issues)issues.append(el('li',{},issue));card.append(issues);}
   list.append(card);
  }
  if(!matching.length)list.append(emptyState('No matching pages.'));
 };
 search.addEventListener('input',render);filter.addEventListener('change',render);
 output.append(summary,toolbar,list);render();
}
let scanTimer=null,scanGeneration=0;
async function scanStatus(){
 clearTimeout(scanTimer);
 const generation=++scanGeneration;
 const scan=await editor('link-scan');
 if(generation!==scanGeneration||!authenticated()||!canDo('website'))return;
 if(scan.running)scanTimer=setTimeout(()=>{if(authenticated()&&canDo('website')&&!$('seo').hidden)void action('seo-status',scanStatus)();},3000);
 const output=$('scan-output');
 output.replaceChildren(el('h3',{},'Broken link scan'));
 if(scan.running)output.append(el('p',{},'Scan running since '+date(scan.started)+'.'));
 if(scan.failure)output.append(el('p',{},scan.failure));
 if(!scan.result){
  if(!scan.running&&!scan.failure)output.append(emptyState('No scan results yet.'));
  return;
 }
 const data=scan.result;
 output.append(el('p',{},`Last completed ${date(scan.completed)}. ${data.checked} links checked, including ${data.externalChecked} of ${data.externalTotal} external destinations.`));
 if(!data.results.length){output.append(el('p',{},'The checked links returned no issues.'));return;}
 output.append(reportTable('Links to review',['Result','Destination','Pages','Detail'],data.results.map(item=>[
  item.state==='broken'?'Broken':item.state==='temporary'?'Temporary error':'Unverified',
  item.url,item.pages.join(', '),item.detail
 ])));
}

let redirects=null,redirectLimit=200;
const redirectForm=$('redirect-form');
function renderRedirects(start=0){
 const filter=$('redirect-filter').value;
 const list=$('redirect-list');
 if(!start)list.replaceChildren();
 if(!redirects)return;
 const manual=filter==='automatic'?[]:redirects.manual;
 const automatic=filter==='manual'?[]:redirects.automatic;
 const total=manual.length+automatic.length;
 for(let i=start;i<Math.min(total,redirectLimit);i++){
  const type=i<manual.length?'manual':'automatic';
  const item=i<manual.length?manual[i]:automatic[i-manual.length];
  const actions=el('div',{className:'website-actions'});
  if(type==='manual')actions.append(button('Edit',()=>{
   $('redirect-editor').open=true;
   redirectForm.elements.source.value=item.source;
   redirectForm.elements.source.readOnly=true;
   redirectForm.elements.target.value=item.target;
   redirectForm.elements.status.value=String(item.status);
   redirectForm.scrollIntoView({block:'nearest'});
  }),button('Remove',action('redirect-status',async()=>{
   if(!window.confirm('Remove the redirect from '+item.source+'?'))return;
   await editor('redirects',{source:item.source,remove:true});
   await loadRedirects();
  })));
  if(type==='automatic')actions.append(pill('Managed automatically'));
  row(list,[item.source,item.destination||'Unavailable',item.status+' · '+type+(item.active===false?' · inactive':''),actions]);
 }
 list.closest('.website-table-wrap').hidden=!total;
 $('redirect-empty').hidden=Boolean(total);
 if(total>redirectLimit){
  const cell=list.insertRow().insertCell();
  cell.colSpan=4;
  cell.append(button('Show more redirects',()=>{
   const index=redirectLimit;
   redirectLimit+=200;
   cell.parentElement.remove();
   renderRedirects(index);
   const next=list.rows[index];
   if(next){next.tabIndex=-1;next.focus();}
  }));
 }
}
function resetRedirect(){
 $('redirect-editor').open=false;
 redirectForm.reset();
 redirectForm.elements.source.readOnly=false;
}

async function prepareArticle(id){
 const generation=composerGeneration,version=sessionVersion;
 const data=await editor('article-campaign?path='+encodeURIComponent(id));
 if(generation!==composerGeneration||version!==sessionVersion)return;
 const blocks=[];
 if(data.summary)blocks.push({type:'text',text:data.summary});
 if(data.cover)blocks.push({type:'image',text:data.title.slice(0,200),url:'https://www.themoralcoalition.org'+data.cover});
 blocks.push({type:'button',text:'Read the article',url:data.canonical});
 edit({subject:data.title.slice(0,150),blocks,article:{id:data.id,canonical:data.canonical,digest:data.digest}});
 if(data.scheduled){
  const valid=new Date(data.scheduled);
  if(+valid>Date.now()+60_000)$('schedule').value=new Date(+valid-valid.getTimezoneOffset()*60_000).toISOString().slice(0,16);
 }
 updateDeliveryLabel();
 draftBaseline=draftState();
 showComposer(true);
}
async function loadRedirects(){
 const data=await editor('redirects');
 redirects=data;
 redirectForm.elements.target.replaceChildren(new Option('Choose a published page',''));
 for(const page of data.destinations)redirectForm.elements.target.add(new Option(page.path+' · '+page.title,page.id));
 resetRedirect();
 $('redirect-save').disabled=false;
 $('redirect-export').disabled=false;
 renderRedirects();
}

const builtinForm=$('builtin-form');
let selectedBuiltin=null;
function closeBuiltin(){
 builtinForm.hidden=true;
 selectedBuiltin=null;
 $('builtin-controls').replaceChildren();
 $('builtin-status').textContent='';
}
function editBuiltin(item){
 closeBuiltin();
 selectedBuiltin=item;
 const controls=$('builtin-controls');
 $('builtin-title').textContent=item.name;
 function field(name,title,type,value){
  const label=el('label',{},title);
  const input=el(type==='textarea'?'textarea':'input');
  input.name=name;
  if(type==='checkbox'){
   input.type=type;input.checked=value;label.className='hub-check';label.replaceChildren(input,el('span',{},title));
  }else{
   if(type==='textarea')input.rows=name==='steps'?6:3;
   else input.type=type;
   input.value=value;
   label.append(input);
  }
  controls.append(label);
  return input;
 }
 if(canDo('automations')){
  field('enabled','Enabled','checkbox',item.enabled);
  if(item.max){
   const timing=field('timing','Delivery time in '+item.trigger,'number',item.timing);
   timing.min=1;timing.max=item.max;timing.required=true;
  }
 }
 if(item.email&&canDo('automationEmail')){
  const labels={subject:'Email subject',heading:'Heading',message:'Message',highlight:'Bold text',status:'Status',next:'Next steps',help:'Help',steps:'Steps (one per line)'};
  for(const [key,value] of Object.entries(item.email)){
   const input=field(key,labels[key],['subject','heading'].includes(key)?'text':'textarea',value);
   input.maxLength=key==='subject'?180:2000;
   input.required=key!=='message'||['acknowledge','onboarding','inactivity'].includes(item.kind);
  }
 }
 $('builtin-preview').hidden=!item.email;
 $('builtin-restore').textContent=!item.email||canDo('automations')&&canDo('automationEmail')?'Restore defaults':canDo('automations')?'Restore delivery defaults':'Restore email defaults';
 builtinForm.hidden=false;
 $('builtin-title').focus({preventScroll:true});
 builtinForm.scrollIntoView({block:'start'});
}
function builtinValues(item){
 const fields=builtinForm.elements,values={};
 if(canDo('automations')){
  values.enabled=fields.enabled.checked;
  if(item.max)values.timing=fields.timing.valueAsNumber;
 }
 if(item.email&&canDo('automationEmail'))values.email=Object.fromEntries(Object.keys(item.email).map(key=>[key,fields.namedItem(key).value]));
 return values;
}
function builtinAction(mode){
 return action('builtin-status',async()=>{
  const item=selectedBuiltin;
  if(!item||builtinForm.dataset.saving)return;
  if(mode==='restore'&&!confirm($('builtin-restore').textContent+' for '+item.name+'?'))return;
  const values=mode==='restore'?{restore:true}:builtinValues(item);
  builtinForm.dataset.saving='true';
  try{
   const result=await request('automations/builtin/'+item.kind,mode==='preview'?{preview:true,email:values.email??item.email}:values);
   if(selectedBuiltin!==item)return;
   if(mode==='preview'){showPreview(result);return;}
   await loadAutomations();
   $('automation-status').textContent=item.name+(mode==='restore'?' defaults restored.':' saved.');
   $('builtin-list').querySelector('[data-kind="'+item.kind+'"]')?.focus();
  }finally{delete builtinForm.dataset.saving;}
 });
}
builtinForm.onsubmit=builtinAction('save');
$('builtin-preview').onclick=builtinAction('preview');
$('builtin-restore').onclick=builtinAction('restore');
$('builtin-cancel').onclick=()=>{
 const kind=selectedBuiltin?.kind;
 closeBuiltin();
 $('builtin-list').querySelector('[data-kind="'+kind+'"]')?.focus();
};
function renderBuiltins(items){
 closeBuiltin();
 renderTable('builtin-list',null,items,item=>{
  const trigger=item.timing?item.timing+' '+(item.timing===1?item.trigger.replace(/^(day|hour)s/,'$1'):item.trigger):item.trigger;
  const edit=button('Edit',()=>editBuiltin(item));
  edit.dataset.kind=item.kind;
  edit.setAttribute('aria-label','Edit '+item.name);
  return [item.name,trigger,item.action||'Email',pill(item.enabled?'enabled':'disabled'),canDo('automations')||item.email?edit:'—'];
 });
}
const automationForm=$('automation-form');
let automationId=null,automationEmail=false;
function automationInputs(){
 const inputs=automationForm.elements;
 inputs.action.querySelector('[value="task"]').textContent=inputs.event.value==='upcoming_event'?'Assign task due at event start':'Assign task due in 7 days';
 const member=['application_approved','account_activated','member_inactive'].includes(inputs.event.value)&&['portal','task'].includes(inputs.action.value);
 inputs.audience.options[1].disabled=!member;
 if(!member&&inputs.audience.value==='member')inputs.audience.value='admins';
 const onboarding=inputs.predicate.querySelector('[value="onboarding"]');
 onboarding.disabled=inputs.audience.value!=='member';
 if(onboarding.disabled&&inputs.predicate.value==='onboarding')inputs.predicate.value='always';
 const email=inputs.action.value.includes('email'),canEdit=canDo('automationEmail');
 for(const option of inputs.action.options)option.disabled=(!canEdit&&(email?option.value!==inputs.action.value:option.value.includes('email')))||(option.value==='task'&&!canDo('assignments')&&!option.selected);
 for(const option of inputs.audience.options)if(option.value!=='member')option.disabled=email&&!canEdit&&!option.selected;
 inputs.name.readOnly=inputs.content.readOnly=email&&!canEdit;
 inputs.enabled.disabled=!automationId||email&&!automationEmail;
 if(inputs.enabled.disabled)inputs.enabled.checked=false;
}
function editAutomation(item=null){
 $('automation-editor').open=Boolean(item);
 automationForm.reset();
 automationId=item?.id??null;
 $('automation-title').textContent=item?'Edit automation':'New automation';
 if(item){
  for(const field of ['name','event','action','audience','content'])automationForm.elements[field].value=item[field];
  automationForm.elements.predicate.value=item.predicate||'always';
  automationForm.elements.delayMinutes.value=item.delay_minutes;
  automationForm.elements.enabled.checked=Boolean(item.enabled_at);
 }
 automationInputs();
}
async function loadAutomations(){
 const data=await request('automations');
 renderBuiltins(data.builtin);
 $('custom-automations').hidden=!canDo('automations');
 if(!canDo('automations'))return;
 automationEmail=data.emailAvailable;
 automationForm.elements.audience.replaceChildren(new Option('Administrators','admins'),new Option('Affected member','member'),...(data.roles||[]).map(role=>new Option(role,role)));
 $('automation-status').textContent=data.runner?
  (data.emailAvailable?'':'Email delivery for custom rules is unavailable in this configuration.'):
  'Rules can be prepared in preview. Executions are disabled here.';
 automationForm.elements.event.replaceChildren(...Object.entries(data.events).map(([id,label])=>new Option(label,id)));
 $('automation-save').disabled=false;
 editAutomation();
 renderTable('automation-rules','automation-empty',data.rules,item=>{
  const actions=el('div',{className:'hub-tools'});
  actions.append(button('Edit',()=>{editAutomation(item);automationForm.scrollIntoView({block:'nearest'});}));
  if(item.enabled_at)actions.append(button('Disable',action('automation-status',async()=>{
   await request('automations',{id:item.id,enabled:false});
   await loadAutomations();
  })));
  return [item.name,data.events[item.event]||item.event,({portal:'Portal notification',portal_email:'Portal and email',email:'Email',task:'Assignment'})[item.action],
   pill(item.enabled_at?'enabled':'disabled'),actions];
 });
 const history=reportTable('Recent executions',['Rule','Trigger','Scheduled','Status','Attempts'],
  data.jobs.map(item=>[item.name,data.events[item.event]||item.event,date(item.run_at),item.state,String(item.attempts)]));
 if(!data.jobs.length){
  const empty=history.querySelector('p');
  empty.className='portal-empty-state';
  empty.textContent='No automation executions yet.';
 }
 history.querySelector('h4').remove();
 $('automation-history').replaceChildren(history);
}

$('block-add').onclick=()=>addBlock(undefined,true);
$('new').onclick=()=>{edit();showComposer(true);};
$('campaign-back').onclick=()=>{
 if(draftState()!==draftBaseline&&!window.confirm('Discard your unsaved campaign changes?'))return;
 edit();
 showComposer(false);
};
$('compose').onsubmit=campaignAction(save);
$('preview').onclick=campaignAction(async active=>{
 const result=await request('campaigns/preview',{...composition(),audience:audience(true)});
 if(active())showPreview(result);
});
$('test-email').onclick=campaignAction(async active=>{
 const item={...composition(),audience:audience(true)};
 const fingerprint=JSON.stringify(item);
 if(testRequest?.fingerprint!==fingerprint)testRequest={fingerprint,key:crypto.randomUUID()};
 await request('campaigns/test',{...item,key:testRequest.key});
 if(!active())return;
 testRequest=null;
 $('compose-status').textContent='Test email accepted.';
});
function changeEligibility(){
 chosen.clear();
 clearRecipientResults();
}
$('include-non-subscribers').onchange=changeEligibility;
for(const name of ['member','participation'])$(name).addEventListener('change',changeEligibility);
$('role').addEventListener('input',changeEligibility);
$('audience-query').addEventListener('input',clearRecipientResults);
$('selection').onchange=updateRecipientCount;
$('schedule').addEventListener('input',updateDeliveryLabel);
$('audience-load').onclick=()=>recipients(false);
$('audience-more').onclick=()=>recipients(true);
$('confirm-open').onclick=campaignAction(confirmation);
$('subscriber-filters').onsubmit=action('subscriber-status',()=>{subscriberOffset=0;return subscribers();});
function moveSubscriberPage(increment){
 return action('subscriber-status',async()=>{
  const previous=subscriberOffset;
  subscriberOffset=Math.max(0,previous+increment);
  try{await subscribers();}catch(error){subscriberOffset=previous;throw error;}
 });
}
$('subscriber-prev').onclick=moveSubscriberPage(-50);
$('subscriber-next').onclick=moveSubscriberPage(50);
$('time-zone').textContent='Leave blank to send now. Time zone: '+(schedulingZone||'your device time zone')+'.';
const [defaultFrom,defaultThrough]=presetDates('28');
$('analytics-range').elements.from.value=defaultFrom;
$('analytics-range').elements.through.value=defaultThrough;
$('analytics-period').onchange=event=>{
 const range=presetDates(event.target.value);
 if(!range)return;
 $('analytics-range').elements.from.value=range[0];
 $('analytics-range').elements.through.value=range[1];
 void analytics();
};
for(const field of [$('analytics-range').elements.from,$('analytics-range').elements.through]){
 field.oninput=()=>$('analytics-period').value='custom';
}
$('analytics-range').onsubmit=event=>{event.preventDefault();void analytics();};
$('analytics-export').onclick=()=>exportAnalyticsCsv(lastAnalyticsReport);
$('analytics-realtime-refresh').onclick=()=>{void refreshRealtime();};
$('seo-load').onclick=action('seo-status',seo);
$('scan-start').onclick=action('seo-status',async()=>{await editor('link-scan',{});await scanStatus();});
$('redirect-load').onclick=action('redirect-status',loadRedirects);
$('redirect-filter').onchange=()=>{redirectLimit=200;renderRedirects();};
$('redirect-clear').onclick=()=>{resetRedirect();$('redirect-editor').querySelector('summary').focus();};
redirectForm.onsubmit=action('redirect-status',async()=>{
 const {source,target,status}=Object.fromEntries(new FormData(redirectForm));
 await editor('redirects',{source,target,status:Number(status)});
 await loadRedirects();
 $('redirect-status').textContent='Redirect saved.';
});
$('redirect-export').onclick=()=>{
 downloadBlob(new Blob([JSON.stringify(redirects,null,2)],{type:'application/json'}),'tmc-website-redirects.json',1000);
};
$('automation-load').onclick=action('automation-status',loadAutomations);
$('automation-new').onclick=()=>{editAutomation();$('automation-title').focus();};
automationForm.elements.event.onchange=automationInputs;
automationForm.elements.action.onchange=automationInputs;
automationForm.elements.audience.onchange=automationInputs;
automationForm.onsubmit=action('automation-status',async()=>{
 const fields=Object.fromEntries(new FormData(automationForm));
 await request('automations',{...fields,id:automationId??undefined,delayMinutes:Number(fields.delayMinutes),enabled:fields.enabled==='on'});
 await loadAutomations();
});
const initializers={
 overview:action('website-overview-status',async()=>{
  if(authenticated()&&canDo('website')&&!overview.hidden&&!loaded.has('analytics')){loaded.add('analytics');void analytics();}
  if(authenticated()&&canDo('website')&&!overview.hidden&&!loaded.has('analytics')){loaded.add('analytics');void analytics();}
  try{await api('/api/website/status');}catch{if(authenticated())$('website-overview-status').textContent='The website editor is currently unavailable.';}
 }),
 campaigns:action('campaign-status',campaigns),
 analytics:()=>{void analytics();},
 automations:action('automation-status',loadAutomations),
 seo:action('seo-status',()=>Promise.all([seo(),scanStatus()])),
 redirects:action('redirect-status',loadRedirects)
};
const loaded=new Set();
$('subscribers').addEventListener('toggle',()=>{
 if(!$('subscribers').open||!authenticated()||!canDo('campaigns')||loaded.has('subscribers'))return;
 loaded.add('subscribers');
 void action('subscriber-status',subscribers)();
});
let preparedArticle=null;
const tabs=[...panel.querySelectorAll('[data-website-tab]')];
const sectionPicker=$('websiteSection');
sectionPicker.addEventListener('change',()=>open('#'+sectionPicker.value,true));
function open(hash='',focus=false){
 if(!authenticated()||!canOpenWebsite())return;
 const visible=tab=>tab==='automations'?canDo('automations')||canDo('automationEmail'):canDo(tab==='campaigns'?'campaigns':'website');
 const requested=hash.slice(1);
 const subscriptionLink=requested==='subscribers'&&canDo('campaigns');
 const section=subscriptionLink?'campaigns':Object.hasOwn(initializers,requested)&&visible(requested)?requested:Object.keys(initializers).find(visible);
 showPortalPage(panel,'website',section==='overview'?'':'#'+(subscriptionLink?requested:section));
 for(const tab of tabs){
  tab.hidden=!visible(tab.dataset.websiteTab);
  if(tab.dataset.websiteTab===section)tab.setAttribute('aria-current','page');
  else tab.removeAttribute('aria-current');
 }
 sectionPicker.replaceChildren(...tabs.filter(tab=>!tab.hidden).map(tab=>new Option(tab.textContent,tab.dataset.websiteTab)));
 sectionPicker.value=section;
 for(const child of panel.querySelectorAll('[data-website-section]'))child.hidden=child.id!==section;
 if(subscriptionLink){
  $('subscribers').hidden=false;
  $('subscribers').open=true;
  $('subscribers').querySelector('summary').focus();
 }else if(focus)$('website-'+section+'-title').focus();
 if(section==='seo'&&loaded.has(section))void action('seo-status',scanStatus)();
 if(!loaded.has(section)){
  loaded.add(section);
  void initializers[section]();
 }
 const articleId=new URLSearchParams(location.search).get('article');
 if(section==='campaigns'&&articleId&&articleId!==preparedArticle){
  preparedArticle=articleId;
  void action('campaign-status',()=>prepareArticle(articleId))();
 }
}
for(const tab of tabs)tab.addEventListener('click',event=>{
 if(event.button!==0||event.metaKey||event.ctrlKey||event.shiftKey||event.altKey)return;
 event.preventDefault();
 open(tab.hash,true);
});
window.addEventListener('beforeunload',event=>{
 if(!$('compose').hidden&&draftState()!==draftBaseline){event.preventDefault();event.returnValue=true;}
});
$('campaign-dialog').addEventListener('cancel',event=>{if(queuePending)event.preventDefault();});
$('campaign-dialog').addEventListener('close',()=>$('dialog-content').replaceChildren());
window.TMCWebsite={open,clear(){
 clearTimeout(scanTimer);scanGeneration++;audienceGeneration++;analyticsGeneration++;lastAnalyticsReport=null;$('analytics-export').disabled=true;resetRealtime();
 closeBuiltin();$('builtin-list').replaceChildren();$('custom-automations').hidden=true;
 loaded.clear();preparedArticle=null;subscriberOffset=0;audienceAfter=null;testRequest=null;redirects=null;redirectLimit=200;deliveryEnabled=false;
 $('subscribers').open=false;
 $('campaign-dialog').close();
 edit();
 $('compose').hidden=true;$('campaign-directory').hidden=false;$('subscribers').hidden=false;
 for(const id of ['campaign-list','subscriber-list','analytics-report','seo-report','scan-output','redirect-list','automation-rules','automation-history','dialog-content'])$(id).replaceChildren();
 for(const id of ['campaign','subscriber','redirect']){
  $(id+'-empty').hidden=true;
  $(id+'-list').closest('.website-table-wrap').hidden=false;
 }
 $('automation-empty').hidden=true;
 $('automation-rules').closest('.website-table-wrap').hidden=false;
 for(const element of panel.querySelectorAll('[role=status]'))element.textContent='';
 $('subscriber-filters').reset();
 resetRedirect();
 $('automation-history').closest('details').open=false;
 editAutomation();
}};
})();
