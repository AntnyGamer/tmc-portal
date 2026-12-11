'use strict';

const base='/api/website-management/';
const $=id=>document.getElementById(id);
const make=(tag,text)=>Object.assign(document.createElement(tag),text===undefined?{}:{textContent:text});
const date=value=>value?new Date(value).toLocaleString():'—';
function button(text,handler){
 const element=make('button',text);
 element.type='button';
 element.addEventListener('click',handler);
 return element;
}
function row(target,values){
 const element=target.insertRow();
 for(const value of values){
  const cell=element.insertCell();
  if(value instanceof Node)cell.append(value);else cell.textContent=value;
 }
 return element;
}
async function jsonRequest(url,body){
 const response=await fetch(url,{cache:'no-store',...(body===undefined?{}:{
  method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)
 })});
 const result=await response.json().catch(()=>({}));
 if(!response.ok)throw Error(result.error||'The request could not be completed.');
 return result;
}
const request=(path,body)=>jsonRequest(base+path,body);
const editor=(path,body)=>jsonRequest('/api/website/'+path,body);
function action(status,work){
 return async event=>{
  event?.preventDefault();
  const trigger=event?.currentTarget;
  if(trigger instanceof HTMLButtonElement)trigger.disabled=true;
  $(status).textContent='';
  try{await work(event);}
  catch(error){$(status).textContent=error.message;}
  finally{if(trigger instanceof HTMLButtonElement)trigger.disabled=false;}
 };
}

const chosen=new Set();
let current=null, deliveryEnabled=false, audienceAfter=null, subscriberOffset=0, testRequest=null;
let article=null;
const blockTypes={text:'Paragraph',heading:'Heading',bold:'Bold paragraph',italic:'Italic paragraph',link:'Link',button:'Button',image:'Image'};
function addBlock(initial={type:'text',text:'',url:''}){
 if($('blocks').children.length>=20)return;
 const wrapper=make('div');
 wrapper.className='block';
 const kind=make('select');
 for(const [type,label] of Object.entries(blockTypes))kind.add(new Option(label,type));
 kind.value=initial.type;
 const content=make('textarea');
 content.value=initial.text;
 content.required=true;
 const url=make('input');
 url.type='url';
 url.maxLength=1000;
 url.value=initial.url||'';
 const labeled=(title,control)=>{
  const label=make('label',title+' ');
  label.append(control);
  return label;
 };
 const urlLabel=labeled('HTTPS address',url);
 const contentLabel=labeled('Content',content);
 const adjust=()=>{
  url.required=['image','link','button'].includes(kind.value);
  urlLabel.hidden=!url.required;
  content.maxLength=kind.value==='text'?2400:200;
  contentLabel.firstChild.textContent=kind.value==='image'?'Image description ':kind.value==='text'?'Paragraph ':'Text ';
 };
 kind.addEventListener('change',adjust);
 adjust();
 wrapper.append(labeled('Format',kind),contentLabel,urlLabel,
  button('Move up',()=>{if(wrapper.previousElementSibling)wrapper.before(wrapper.previousElementSibling);}),
  button('Remove',()=>wrapper.remove()));
 $('blocks').append(wrapper);
}
function audience(display=false){
 const selected=!display&&$('selection').value==='selected';
 if(selected&&!chosen.size)throw Error('Select at least one individual subscriber.');
 return {member:$('member').value,role:$('role').value.trim(),participation:$('participation').value,
  query:selected?'':$('audience-query').value,selected:selected?[...chosen]:[]};
}
function composition(){
 if(!$('compose').reportValidity())throw Error('Complete the required campaign fields.');
 const blocks=[...$('blocks').children].map(el=>{
  const type=el.querySelector('select').value;
  const text=el.querySelector('textarea').value;
  return {type,text,url:el.querySelector('input').value};
 });
 return {subject:$('subject').value,blocks};
}
function edit(item=null,asCopy=false){
 current=asCopy?null:item;
 article=item?.article??null;
 $('campaign-article').hidden=!article;
 $('campaign-article').textContent=article?'This campaign waits for the selected article to be published at '+article.canonical+'.':'';
 $('compose-title').textContent=current?(current.status==='template'?'Edit template':'Edit campaign'):'New campaign';
 $('subject').value=item?.subject||'';
 $('blocks').replaceChildren();
 for(const block of item?.blocks||[{type:'text',text:''}])addBlock(block);
 for(const name of ['member','role','participation'])$(name).value=item?.audience?.[name]||'';
 $('audience-query').value=item?.audience?.query||'';
 $('selection').value=item?.audience?.selected?.length?'selected':'all';
 chosen.clear();
 for(const email of item?.audience?.selected||[])chosen.add(email);
 $('audience-list').replaceChildren();
 $('audience-count').textContent='';
 $('audience-more').hidden=true;
 $('schedule').value='';
}
async function save(template=false){
 const existing=current;
 const item={...composition(),audience:audience(),template,revision:existing?.revision,article:template?null:article};
 const fresh=template||!existing;
 const result=await request('campaigns'+(fresh?'':'/'+existing.id),item);
 const saved={...item,...result,status:template?'template':existing?.status??'draft'};
 current=saved;
 if(template){article=null;$('campaign-article').hidden=true;}
 $('compose-title').textContent=current.status==='template'?'Edit template':'Edit campaign';
 $('compose-status').textContent=template?'Template saved.':'Campaign saved.';
 await campaigns();
 return saved;
}
async function campaigns(){
 const data=await request('campaigns');
 deliveryEnabled=data.enabled;
 $('campaign-status').textContent=data.enabled?'':'Delivery is unavailable. You can still prepare and preview campaigns.';
 $('test-email').disabled=!deliveryEnabled;
 $('confirm-open').disabled=!deliveryEnabled;
 const list=$('campaign-list');
 list.replaceChildren();
 if(!data.rows.length)row(list,['No campaigns yet.','','','','']);
 for(const item of data.rows){
  const actions=make('div');
  actions.append(button(item.status==='draft'||item.status==='template'?'Edit':'Preview',action('campaign-status',async()=>{
   const saved=await request('campaigns/'+item.id);
   if(['draft','template'].includes(saved.status)){edit(saved);$('compose-title').scrollIntoView();}
   else await preview(saved);
  })));
  if(item.status==='template')actions.append(button('Use template',action('campaign-status',async()=>{
   edit(await request('campaigns/'+item.id),true);
   $('compose-title').scrollIntoView();
  })));
  if(item.can_cancel)actions.append(button('Cancel',action('campaign-status',async()=>{
   if(window.confirm('Cancel this scheduled campaign?')){await request('campaigns/'+item.id+'/cancel',{});await campaigns();}
  })));
  const {stats}=item;
  const details=stats.recipients?[`${stats.recipients} recipients`,`${stats.accepted} accepted`,`${stats.delivered} delivered`,
   `${stats.bounced} bounced`,`${stats.failed} failed`,`${stats.skipped} skipped`,`${stats.attention} need review`,
   ...(data.tracking?[`${stats.opened} opened`,`${stats.clicked} clicked`]:[])].join(' · '):'—';
  row(list,[item.subject,item.status,date(item.scheduled_at),details,actions]);
 }
}
async function recipients(append){
 const result=await request('campaigns/audience',{audience:audience(true),after:append?audienceAfter:null});
 const list=$('audience-list');
 if(!append)list.replaceChildren();
 const update=()=>$('audience-count').textContent=(result.overLimit?'Over 1,000 matching subscribers':result.count+' matching subscribers')+
  ($('selection').value==='selected'?' · '+chosen.size+' selected':'');
 for(const email of result.emails){
  const label=make('label');
  const input=make('input');
  input.type='checkbox';
  input.checked=chosen.has(email);
  input.addEventListener('change',()=>{
   $('selection').value='selected';
   if(input.checked)chosen.add(email);else chosen.delete(email);
   update();
  });
  label.append(input,email);
  list.append(label);
 }
 audienceAfter=result.next;
 $('audience-more').hidden=!audienceAfter;
 update();
}
function dialog(title,content){
 $('dialog-title').textContent=title;
 $('dialog-content').replaceChildren(content);
 $('campaign-dialog').showModal();
}
async function preview(item){
 const result=await request('campaigns/preview',item);
 const frame=make('iframe');
 frame.title='Email preview';
 frame.setAttribute('sandbox','');
 frame.srcdoc=result.html;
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
async function confirmation(){
 if(current?.status==='template')throw Error('Use the template to create a new campaign before sending.');
 const scheduled=scheduledAt();
 const {id,revision,subject,article}=await save();
 const info=await request('campaigns/'+id+'/confirmation?revision='+encodeURIComponent(revision));
 if(!info.count||info.count>info.limit)throw Error('Choose between one and '+info.limit+' newsletter subscribers.');
 const details=make('div');
 details.append(make('p',`Send “${subject}” to ${info.count} eligible newsletter subscribers ${scheduled?'on '+date(scheduled):'now'}?`));
 if(article)details.append(make('p','Delivery waits until the selected article is public.'));
 const label=make('label','Enter the recipient count to confirm ');
 const count=make('input');
 count.inputMode='numeric';
 label.append(count);
 const status=make('p');
 status.id='confirm-status';
 status.setAttribute('role','status');
 const submit=button('Confirm campaign',action('confirm-status',async()=>{
  if(count.value!==String(info.count))throw Error('Enter the displayed recipient count.');
  await request('campaigns/'+id+'/queue',{...info,confirm:info.count,scheduledAt:scheduled});
  $('campaign-dialog').close();
  edit();
  $('compose-status').textContent='Campaign queued.';
  await campaigns();
 }));
 details.append(label,submit,status);
 dialog('Confirm newsletter campaign',details);
}

async function subscribers(){
 const parameters=new URLSearchParams(new FormData($('subscriber-filters')));
 $('subscriber-export').href=base+'subscribers/export?'+parameters;
 const data=await request('subscribers?'+parameters+'&offset='+subscriberOffset);
 const list=$('subscriber-list');
 list.replaceChildren();
 $('subscriber-prev').disabled=subscriberOffset===0;
 $('subscriber-next').disabled=!data.more;
 $('subscriber-status').textContent=data.syncAvailable?'':'Resend contact synchronization is unavailable.';
 if(!data.rows.length)row(list,['No matching subscribers.','','','','']);
 for(const item of data.rows){
  const sync=make('div',item.sync_status?[item.sync_status,date(item.synced_at),item.provider_status?'HTTP '+item.provider_status:''].filter(Boolean).join(' · '):'—');
  if(data.syncAvailable&&item.status==='subscribed')sync.append(button('Sync',action('subscriber-status',async()=>{
   await request('subscribers/sync',{email:item.email});
   await subscribers();
  })));
  row(list,[item.email,item.status,item.source.replaceAll('_',' '),date(item.recorded_at),sync]);
 }
}

const totals=['Visitors (active users)','Sessions','Page views','Engagement rate','Average session duration'];
const reports={pages:'Popular pages',sources:'Traffic sources',referrals:'Referrals',countries:'Countries',
 devices:'Devices',browsers:'Browsers',systems:'Operating systems',campaigns:'Traffic campaigns'};
const conversions={membership_application_completed:'Membership application completions',newsletter_subscription_confirmed:'Newsletter confirmations'};
function reportTable(title,columns,values,thresholded){
 const section=make('article');
 section.append(make('h3',title));
 if(thresholded)section.append(make('p','Google applied data thresholds to this report.'));
 if(!values.length){section.append(make('p','No rows returned for this period.'));return section;}
 const scroll=make('div');
 scroll.className='scroll';
 const table=make('table');
 const head=table.createTHead().insertRow();
 for(const name of columns)head.append(make('th',name));
 const body=table.createTBody();
 for(const valuesRow of values)row(body,valuesRow);
 scroll.append(table);
 section.append(scroll);
 return section;
}
const metric=(value,index)=>value===null||value===undefined?'—':index===3?
 new Intl.NumberFormat(undefined,{style:'percent',maximumFractionDigits:1}).format(value):
 index===4?Math.round(value).toLocaleString()+' s':value.toLocaleString();
async function analytics(){
 const range=new URLSearchParams(new FormData($('analytics-range')));
 const output=$('analytics-report');
 output.replaceChildren();
 $('analytics-status').textContent='Loading Google Analytics…';
 const data=await request('analytics?'+range);
 $('analytics-status').textContent=data.available?'':data.reason;
 if(!data.available)return;
 const [selected,previous]=data.dateRanges;
 const dates=item=>item.startDate+' through '+item.endDate;
 output.append(make('p','Comparing '+dates(selected)+' with '+dates(previous)+'.'));
 const summary=data.reports.summary;
 if(summary){
  const period=name=>summary.rows.find(item=>item.dimensions.includes(name));
  output.append(reportTable('Overview',['Metric','Selected period','Previous period'],
   totals.map((label,i)=>[label,metric(period('current')?.metrics[i],i),metric(period('previous')?.metrics[i],i)]),summary.thresholded));
 }
 const conversion=data.reports.conversions;
 if(conversion){
  const value=(event,period)=>conversion.rows.find(item=>item.dimensions.includes(event)&&item.dimensions.includes(period))?.metrics[0];
  output.append(reportTable('Website outcomes',['Event','Selected period','Previous period'],
   Object.entries(conversions).map(([name,label])=>[label,metric(value(name,'current')),metric(value(name,'previous'))]),conversion.thresholded));
 }
 for(const [key,title] of Object.entries(reports)){
  const report=data.reports[key];
  if(report)output.append(reportTable(title,['Value',key==='pages'?'Page views':'Sessions'],
   report.rows.map(item=>[item.dimensions[0],metric(item.metrics[0])]),report.thresholded));
 }
 if(data.unavailableReports.length)output.append(make('p','Reports unavailable: '+data.unavailableReports.map(key=>reports[key]||key).join(', ')+'.'));
}

async function seo(){
 const {rows}=await editor('seo');
 const output=$('seo-report');
 output.replaceChildren(make('p','Sitemap inclusion reflects published site settings. Search engine indexing status is unavailable.'));
 const list=reportTable('Published site metadata',['Page','Title','Description','Canonical','Sitemap','Review'],
  rows.map(item=>{
   const edit=make('a',item.path);
   edit.href='/api/website/?page='+encodeURIComponent(item.id);
   return [edit,item.title,item.description||'—',item.canonical,item.indexable?'Included':'Excluded',item.issues.join(', ')||'—'];
  }));
 output.append(list);
}
async function scanStatus(){
 const scan=await editor('link-scan');
 const output=$('scan-output');
 output.replaceChildren(make('h3','Broken link scan'));
 if(scan.running)output.append(make('p','Scan running since '+date(scan.started)+'.'));
 if(scan.failure)output.append(make('p',scan.failure));
 if(!scan.result){
  output.append(make('p','No scan results yet.'));
  return;
 }
 const data=scan.result;
 output.append(make('p',`Last completed ${date(scan.completed)}. ${data.checked} links checked, including ${data.externalChecked} of ${data.externalTotal} external destinations.`));
 if(!data.results.length){output.append(make('p','The checked links returned no issues.'));return;}
 output.append(reportTable('Links to review',['Result','Destination','Pages','Detail'],data.results.map(item=>[
  item.state==='broken'?'Broken':item.state==='temporary'?'Temporary error':'Unverified',
  item.url,item.pages.join(', '),item.detail
 ])));
}

let redirects=null;
const redirectForm=$('redirect-form');
function renderRedirects(){
 const query=$('redirect-query').value.trim().toLowerCase(), filter=$('redirect-filter').value;
 const list=$('redirect-list');
 list.replaceChildren();
 if(!redirects)return;
 const matching=Object.entries({manual:redirects.manual,automatic:redirects.automatic})
  .flatMap(([type,rows])=>filter&&filter!==type?[]:rows.filter(item=>[item.source,item.destination].some(value=>value.toLowerCase().includes(query)))
   .map(item=>({type,...item})));
 for(const item of matching.slice(0,200)){
  const actions=make('div');
  if(item.type==='manual')actions.append(button('Edit',()=>{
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
  row(list,[item.source,item.destination||'Unavailable',item.status+' · '+item.type+(item.active===false?' · inactive':''),actions]);
 }
 if(!matching.length)row(list,['No matching redirects.','','','']);
 if(matching.length>200)row(list,['Filter to narrow '+matching.length+' matching redirects.','','','']);
}
function resetRedirect(){
 redirectForm.reset();
 redirectForm.elements.source.readOnly=false;
}

async function prepareArticle(id){
 const data=await editor('article-campaign?path='+encodeURIComponent(id));
 const blocks=[];
 if(data.summary)blocks.push({type:'text',text:data.summary});
 if(data.cover)blocks.push({type:'image',text:data.title.slice(0,200),url:'https://www.themoralcoalition.org'+data.cover});
 blocks.push({type:'button',text:'Read the article',url:data.canonical});
 edit({subject:data.title.slice(0,150),blocks,article:{id:data.id,canonical:data.canonical,digest:data.digest}},true);
 if(data.scheduled){
  const valid=new Date(data.scheduled);
  if(+valid>Date.now()+60_000)$('schedule').value=new Date(+valid-valid.getTimezoneOffset()*60_000).toISOString().slice(0,16);
 }
 $('compose-title').scrollIntoView();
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

const automationForm=$('automation-form');
let automationId=null,automationEmail=false;
function automationInputs(){
 const inputs=automationForm.elements;
 const member=['application_approved','account_activated','member_inactive'].includes(inputs.event.value)&&inputs.action.value==='portal';
 inputs.audience.options[1].disabled=!member;
 if(!member)inputs.audience.value='admins';
 inputs.enabled.disabled=!automationId||inputs.action.value==='email'&&!automationEmail;
 if(inputs.enabled.disabled)inputs.enabled.checked=false;
}
function editAutomation(item=null){
 automationForm.reset();
 automationId=item?.id??null;
 $('automation-title').textContent=item?'Edit automation':'New automation';
 if(item){
  for(const field of ['name','event','action','audience','content'])automationForm.elements[field].value=item[field];
  automationForm.elements.delayMinutes.value=item.delay_minutes;
  automationForm.elements.enabled.checked=Boolean(item.enabled_at);
 }
 automationInputs();
}
async function loadAutomations(){
 const data=await request('automations');
 automationEmail=data.emailAvailable;
 const list=$('automation-rules');
 list.replaceChildren();
 $('automation-status').textContent=data.runner?
  (data.emailAvailable?'Administrator email uses the existing announcement preferences.':'Automated emails are unavailable in this configuration.'):
  'Rules can be prepared in preview. Executions are disabled here.';
 automationForm.elements.event.replaceChildren(...Object.entries(data.events).map(([id,label])=>new Option(label,id)));
 $('automation-save').disabled=false;
 editAutomation();
 if(!data.rules.length)row(list,['No automations yet.','','','','']);
 for(const item of data.rules){
  const actions=make('div');
  actions.append(button('Edit',()=>{editAutomation(item);automationForm.scrollIntoView({block:'nearest'});}));
  if(item.enabled_at)actions.append(button('Disable',action('automation-status',async()=>{
   await request('automations',{id:item.id,enabled:false});
   await loadAutomations();
  })));
  row(list,[item.name,data.events[item.event]||item.event,item.action==='portal'?'Portal notification':'Administrator email',
   item.enabled_at?'Enabled':'Disabled',actions]);
 }
 $('automation-history').replaceChildren(reportTable('Recent executions',['Rule','Trigger','Scheduled','Status','Attempts'],
  data.jobs.map(item=>[item.name,data.events[item.event]||item.event,date(item.run_at),item.state,String(item.attempts)])));
}

$('block-add').onclick=()=>addBlock();
$('new').onclick=()=>edit();
$('compose').onsubmit=action('compose-status',()=>save());
$('template').onclick=action('compose-status',()=>save(true));
$('preview').onclick=action('compose-status',()=>preview(composition()));
$('test-email').onclick=action('compose-status',async()=>{
 const item=composition();
 const fingerprint=JSON.stringify(item);
 if(testRequest?.fingerprint!==fingerprint)testRequest={fingerprint,key:crypto.randomUUID()};
 await request('campaigns/test',{...item,key:testRequest.key});
 testRequest=null;
 $('compose-status').textContent='Test email accepted.';
});
$('audience-load').onclick=action('compose-status',()=>recipients(false));
$('audience-more').onclick=action('compose-status',()=>recipients(true));
$('confirm-open').onclick=action('compose-status',confirmation);
$('subscriber-filters').onsubmit=action('subscriber-status',()=>{subscriberOffset=0;return subscribers();});
$('subscriber-prev').onclick=action('subscriber-status',()=>{subscriberOffset=Math.max(0,subscriberOffset-50);return subscribers();});
$('subscriber-next').onclick=action('subscriber-status',()=>{subscriberOffset+=50;return subscribers();});
$('time-zone').textContent='Timezone: '+Intl.DateTimeFormat().resolvedOptions().timeZone+'. The confirmation shows the exact local time.';
const analyticsDate=days=>{
 const value=new Date();
 value.setDate(value.getDate()-days);
 return new Date(+value-value.getTimezoneOffset()*60_000).toISOString().slice(0,10);
};
$('analytics-range').elements.from.value=analyticsDate(28);
$('analytics-range').elements.through.value=analyticsDate(1);
$('analytics-range').onsubmit=action('analytics-status',analytics);
$('seo-load').onclick=action('seo-status',seo);
$('scan-status-load').onclick=action('seo-status',scanStatus);
$('scan-start').onclick=action('seo-status',async()=>{await editor('link-scan',{});await scanStatus();});
$('redirect-load').onclick=action('redirect-status',loadRedirects);
$('redirect-query').oninput=renderRedirects;
$('redirect-filter').onchange=renderRedirects;
$('redirect-clear').onclick=resetRedirect;
redirectForm.onsubmit=action('redirect-status',async()=>{
 const {source,target,status}=Object.fromEntries(new FormData(redirectForm));
 await editor('redirects',{source,target,status:Number(status)});
 await loadRedirects();
 $('redirect-status').textContent='Redirect saved.';
});
$('redirect-export').onclick=()=>{
 const url=URL.createObjectURL(new Blob([JSON.stringify(redirects,null,2)],{type:'application/json'}));
 const link=make('a');
 link.href=url;
 link.download='tmc-website-redirects.json';
 link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
};
$('automation-load').onclick=action('automation-status',loadAutomations);
$('automation-new').onclick=()=>editAutomation();
automationForm.elements.event.onchange=automationInputs;
automationForm.elements.action.onchange=automationInputs;
automationForm.onsubmit=action('automation-status',async()=>{
 const fields=Object.fromEntries(new FormData(automationForm));
 await request('automations',{...fields,id:automationId??undefined,delayMinutes:Number(fields.delayMinutes),enabled:fields.enabled==='on'});
 await loadAutomations();
});
edit();
const articleId=new URLSearchParams(location.search).get('article');
if(articleId)void action('compose-status',()=>prepareArticle(articleId))();
void action('campaign-status',campaigns)();
void action('subscriber-status',subscribers)();
