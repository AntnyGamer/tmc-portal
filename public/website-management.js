'use strict';
(()=>{
const panel=$('websiteManagementPanel');
if(!panel)return;

const base='/api/website-management/';
const make=(tag,text)=>Object.assign(document.createElement(tag),text===undefined?{}:{textContent:text});
const date=value=>value?dateTimeString(value):'—';
const scheduleFormatter=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short'});
const schedulingZone=Intl.DateTimeFormat(undefined,{timeZoneName:'longGeneric'}).formatToParts().find(part=>part.type==='timeZoneName')?.value;
const pill=value=>{
 const text=value.replaceAll('_',' ');
 const element=make('span',text[0].toUpperCase()+text.slice(1));
 element.className='hub-event-badge website-status-badge';
 return element;
};
function button(text,handler){
 const element=make('button',text);
 element.type='button';
 element.className='small-btn';
 element.addEventListener('click',handler);
 return element;
}
function row(target,values){
 const element=target.insertRow();
 const table=target.closest('table');
 const stacked=table.classList.contains('website-record-table');
 for(const [index,value] of values.entries()){
  const cell=element.insertCell();
  if(stacked&&index){
   const label=make('span',table.tHead.rows[0].cells[index].textContent);
   label.className='website-cell-label';
   label.setAttribute('aria-hidden','true');
   cell.append(label);
  }
  cell.append(value);
 }
 return element;
}
function emptyState(text){
 const message=make('p',text);
 message.className='portal-empty-state';
 return message;
}
const jsonRequest=(url,body)=>api(url,body===undefined?{}:{method:'POST',body:JSON.stringify(body)});
const request=(path,body)=>jsonRequest(base+path,body);
const editor=(path,body)=>jsonRequest('/api/website/'+path,body);
function action(status,work){
 return async event=>{
  event?.preventDefault();
  const trigger=event?.currentTarget;
  if(trigger?.getAttribute('aria-busy')==='true')return;
  trigger?.setAttribute('aria-busy','true');
  const version=sessionVersion;
  const feedback=$(status);
  feedback.textContent='Loading…';
  try{await work(event);}
  catch(error){if(version===sessionVersion)feedback.textContent=error.message;}
  finally{
   trigger?.removeAttribute('aria-busy');
   if(version===sessionVersion&&feedback.textContent==='Loading…')feedback.textContent='';
  }
 };
}

const chosen=new Set();
let audienceGeneration=0;
let current=null, deliveryEnabled=false, audienceAfter=null, subscriberOffset=0, testRequest=null;
let article=null;
let draftBaseline='';
const blockTypes={text:'Paragraph',heading:'Heading',bold:'Bold paragraph',italic:'Italic paragraph',link:'Link',button:'Button',image:'Image'};
function addBlock(initial={type:'text',text:'',url:''}){
 if($('blocks').children.length>=20)return;
 const wrapper=make('div');
 wrapper.className='website-campaign-block';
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
 const actions=make('div');
 actions.className='hub-tools';
 actions.append(button('Move up',()=>{
  if(!wrapper.previousElementSibling)return;
  wrapper.before(wrapper.previousElementSibling);
  actions.firstElementChild.focus();
 }),button('Remove',()=>{
  const next=wrapper.nextElementSibling||wrapper.previousElementSibling;
  wrapper.remove();
  (next?.querySelector('select')||$('block-add')).focus();
 }));
 wrapper.append(labeled('Format',kind),contentLabel,urlLabel,actions);
 $('blocks').append(wrapper);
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
 (show?$('compose-title'):$('new')).focus({preventScroll:true});
}
function edit(item=null,asCopy=false){
 audienceGeneration++;
 current=asCopy?null:item;
 article=item?.article??null;
 $('campaign-article').hidden=!article;
 $('campaign-article').textContent=article?'This campaign waits for the selected article to be published at '+article.canonical+'.':'';
 $('compose-title').textContent=current?(current.status==='template'?'Edit template':'Edit campaign'):'New campaign';
 $('subject').value=item?.subject||'';
 $('blocks').replaceChildren();
 for(const block of item?.blocks||[{type:'text',text:''}])addBlock(block);
 for(const name of ['member','role','participation'])$(name).value=item?.audience?.[name]||'';
 $('include-non-subscribers').checked=item?.audience?.includeNonSubscribers===true;
 $('audience-query').value=item?.audience?.query||'';
 $('selection').value=item?.audience?.selected?.length?'selected':'all';
 chosen.clear();
 for(const email of item?.audience?.selected||[])chosen.add(email);
 $('audience-list').replaceChildren();
 $('audience-count').textContent='';
 $('audience-more').hidden=true;
 $('schedule').value='';
 $('compose-status').textContent='';
 draftBaseline=draftState();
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
 draftBaseline=draftState();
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
 list.closest('.website-table-wrap').hidden=!data.rows.length;
 $('campaign-empty').hidden=Boolean(data.rows.length);
 for(const item of data.rows){
  const actions=make('div');
  actions.className='hub-tools';
  actions.append(button(item.status==='draft'||item.status==='template'?'Edit':'Preview',action('campaign-status',async()=>{
   const saved=await request('campaigns/'+item.id);
   if(['draft','template'].includes(saved.status)){edit(saved);showComposer(true);}
   else await preview(saved);
  })));
  if(item.status==='template')actions.append(button('Use template',action('campaign-status',async()=>{
   edit(await request('campaigns/'+item.id),true);
   showComposer(true);
  })));
  if(item.can_cancel)actions.append(button('Cancel',action('campaign-status',async()=>{
   if(window.confirm('Cancel this scheduled campaign?')){await request('campaigns/'+item.id+'/cancel',{});await campaigns();}
  })));
  const {stats}=item;
  const details=stats.recipients?[`${stats.recipients} recipients`,`${stats.accepted} accepted`,`${stats.delivered} delivered`,
   `${stats.bounced} bounced`,`${stats.failed} failed`,`${stats.skipped} skipped`,`${stats.attention} need review`,
   ...(data.tracking?[`${stats.opened} opened`,`${stats.clicked} clicked`]:[])].join(' · '):'—';
  row(list,[item.subject,pill(item.status),date(item.scheduled_at),details,actions]);
 }
}
async function recipients(append){
 const generation=++audienceGeneration;
 const options=audience(true),filters=JSON.stringify(options);
 const result=await request('campaigns/audience',{audience:options,after:append?audienceAfter:null});
 if(generation!==audienceGeneration||filters!==JSON.stringify(audience(true)))return;
 const list=$('audience-list');
 if(!append)list.replaceChildren();
 const update=()=>$('audience-count').textContent=(result.overLimit?'Over 1,000 matching recipients':result.count+' matching recipients')+
  ($('selection').value==='selected'?' · '+chosen.size+' selected':'');
 for(const email of result.emails){
  const label=make('label');
  label.className='hub-check';
  const input=make('input');
  input.type='checkbox';
  input.checked=chosen.has(email);
  input.addEventListener('change',()=>{
   $('selection').value='selected';
   if(input.checked)chosen.add(email);else chosen.delete(email);
   update();
  });
  label.append(input,make('span',email));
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
 showPreview(await request('campaigns/preview',item));
}
function showPreview(result){
 const frame=make('iframe');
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
async function confirmation(){
 if(current?.status==='template')throw Error('Use the template to create a new campaign before sending.');
 const scheduled=scheduledAt();
 const {id,revision,subject,article}=await save();
 const info=await request('campaigns/'+id+'/confirmation?revision='+encodeURIComponent(revision));
 if(!info.count||info.count>info.limit)throw Error('Choose between one and '+info.limit+' recipients.');
 const details=make('div');
 details.className='hub-form';
 const when=scheduled?'on '+scheduleFormatter.format(new Date(scheduled))+(schedulingZone?' ('+schedulingZone+')':''):'now';
 details.append(make('p',`Send “${subject}” to ${info.count} eligible recipients ${when}?`));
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
  showComposer(false);
  await campaigns();
  $('campaign-status').textContent='Campaign queued.';
 }));
 submit.className='primary';
 details.append(label,submit,status);
 dialog('Confirm newsletter campaign',details);
}

async function subscribers(){
 const parameters=new URLSearchParams(new FormData($('subscriber-filters')));
 $('subscriber-export').href=base+'subscribers/export?'+parameters;
 const data=await request('subscribers?'+parameters+'&offset='+subscriberOffset);
 const list=$('subscriber-list');
 list.replaceChildren();
 $('subscriber-prev').hidden=$('subscriber-prev').disabled=subscriberOffset===0;
 $('subscriber-next').hidden=$('subscriber-next').disabled=!data.more;
 const count=data.rows.length;
 $('subscriber-status').textContent=count===0?'':subscriberOffset===0&&!data.more?
  count+(count===1?' matching subscription record':' matching subscription records'):
  'Showing '+(subscriberOffset+1)+'–'+(subscriberOffset+count);
 list.closest('.website-table-wrap').hidden=!data.rows.length;
 $('subscriber-empty').hidden=Boolean(data.rows.length);
 for(const item of data.rows){
  row(list,[item.email,pill(item.status),item.source.replaceAll('_',' '),date(item.recorded_at)]);
 }
}

const totals=['Active visitors','Sessions','Page views','Engagement rate','Average session'];
const reports={pages:'Popular pages',sources:'Traffic sources',referrals:'Referrals',countries:'Countries',
 devices:'Devices',browsers:'Browsers',systems:'Operating systems',campaigns:'Traffic campaigns'};
const conversions={membership_application_completed:'Membership application completions',newsletter_subscription_confirmed:'Newsletter confirmations'};
function reportTable(title,columns,values,thresholded){
 const section=make('article');
 section.append(make('h4',title));
 if(thresholded)section.append(make('p','Google applied data thresholds to this report.'));
 if(!values.length){section.append(emptyState('No rows returned for this period.'));return section;}
 const scroll=make('div');
 scroll.className='website-table-wrap';
 const table=make('table');
 table.className='website-record-table';
 table.setAttribute('role','table');
 table.setAttribute('aria-label',title);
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
const reportDate=new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeZone:'UTC'});
function analyticsCards(summary){
 const period=name=>summary.rows.find(item=>item.dimensions.includes(name))?.metrics;
 const current=period('current'),previous=period('previous');
 const cards=make('dl');
 cards.className='website-analytics-metrics';
 totals.forEach((label,i)=>{
  const tile=make('div');
  const comparison=make('span','Previous '+metric(previous?.[i],i));
  comparison.className='muted';
  tile.append(make('dt',label),make('dd',metric(current?.[i],i)),comparison);
  cards.append(tile);
 });
 return cards;
}
function analyticsBreakdown(title,report){
 const section=make('section');
 section.className='website-analytics-breakdown';
 section.append(make('h5',title));
 if(report.thresholded)section.append(make('p','Google withheld some data for privacy.'));
 const entries=report.rows.filter(item=>Number.isFinite(item.metrics[0]));
 if(!entries.length){section.append(emptyState('No data for this period.'));return section;}
 const list=make('ol');
 const max=Math.max(1,...entries.map(item=>item.metrics[0]));
 for(const item of entries){
  const element=make('li');
  const label=make('span',item.dimensions[0]);
  const value=make('strong',metric(item.metrics[0]));
  const bar=make('meter');
  bar.max=max;
  bar.value=item.metrics[0];
  bar.setAttribute('aria-hidden','true');
  element.append(label,value,bar);
  list.append(element);
 }
 section.append(list);
 return section;
}
let analyticsPending=false;
async function analytics(){
 if(analyticsPending)return;
 const form=$('analytics-range');
 const range=new URLSearchParams(new FormData(form));
 const output=$('analytics-report');
 analyticsPending=true;
 output.setAttribute('aria-busy','true');
 $('analytics-status').textContent='Loading Google Analytics…';
 let data;
 try{data=await request('analytics?'+range);}
 finally{analyticsPending=false;output.setAttribute('aria-busy','false');}
 $('analytics-status').textContent=data.available?'':data.reason;
 if(!data.available)return;
 const [selected,previous]=data.dateRanges;
 const dates=item=>reportDate.formatRange(new Date(item.startDate),new Date(item.endDate));
 const comparison=make('p',dates(selected)+' compared with '+dates(previous));
 comparison.className='muted website-analytics-period';
 output.replaceChildren(comparison);
 const summary=data.reports.summary;
 if(summary){
  output.append(analyticsCards(summary));
  if(summary.thresholded)output.append(make('p','Google withheld some overview data for privacy.'));
 }
 const conversion=data.reports.conversions;
 if(conversion){
  const value=(event,period)=>conversion.rows.find(item=>item.dimensions.includes(event)&&item.dimensions.includes(period))?.metrics[0];
  const outcomes=reportTable('Website outcomes',['Event','Selected period','Previous period'],
   Object.entries(conversions).map(([name,label])=>[label,metric(value(name,'current')),metric(value(name,'previous'))]),conversion.thresholded);
  outcomes.className='website-analytics-outcomes';
  output.append(outcomes);
 }
 for(const [heading,keys] of [['Content and traffic',['pages','sources','referrals','campaigns']],['Audience',['devices','countries','browsers','systems']]]){
  const cards=keys.filter(key=>data.reports[key]).map(key=>analyticsBreakdown(reports[key],data.reports[key]));
  if(!cards.length)continue;
  const grid=make('div');
  grid.className='website-analytics-breakdowns';
  grid.append(...cards);
  output.append(make('h4',heading),grid);
 }
 if(data.unavailableReports.length)output.append(make('p','Reports unavailable: '+data.unavailableReports.map(key=>reports[key]||key).join(', ')+'.'));
}

async function seo(){
 const {rows}=await editor('seo');
 const output=$('seo-report');
 output.replaceChildren();
 const summary=make('div');
 summary.className='website-analytics-metrics';
 for(const [label,value] of [['Published pages',rows.length],['Sitemap included',rows.filter(p=>p.indexable).length],['Pages to review',rows.filter(p=>p.issues.length).length]]){
  const card=make('div');const dl=make('dl');dl.append(make('dt',label),make('dd',String(value)));card.append(dl);summary.append(card);
 }
 const toolbar=make('div');toolbar.className='hub-fields website-fields';
 const searchLabel=make('label','Search pages');const search=make('input');search.type='search';search.placeholder='Page, title or description';searchLabel.append(search);
 const filterLabel=make('label','Show');const filter=make('select');
 for(const [value,label] of [['all','All pages'],['issues','Needs review'],['excluded','Excluded from sitemap']])filter.add(new Option(label,value));
 filterLabel.append(filter);toolbar.append(searchLabel,filterLabel);
 const list=make('div');list.className='website-seo-list';
 const render=()=>{
  list.replaceChildren();
  const query=search.value.trim().toLowerCase();
  const matching=rows.filter(p=>[p.path,p.title,p.description].some(v=>String(v||'').toLowerCase().includes(query))&&(filter.value==='all'||(filter.value==='issues'?p.issues.length:!p.indexable)));
  for(const item of matching){
   const card=make('article');card.className='website-seo-card';
   const header=make('div');header.className='website-seo-card-heading';
   const heading=make('div');heading.append(make('h4',item.title||item.path),make('p',item.path));
   const edit=make('a','Edit page');edit.href='/api/website/?page='+encodeURIComponent(item.id);edit.className='small-btn';
   header.append(heading,edit);
   const badges=make('div');badges.className='website-actions';badges.append(pill(item.indexable?'Sitemap included':'Sitemap excluded'),pill(item.issues.length?'Needs review':'No metadata issues'));
   const fields=make('dl');fields.className='website-seo-fields';
   for(const [label,value] of [['Description',item.description||'No description'],['Canonical URL',item.canonical||'Not set']]){const field=make('div');field.append(make('dt',label),make('dd',value));fields.append(field);}
   card.append(header,badges,fields);
   if(item.issues.length){const issues=make('ul');for(const issue of item.issues)issues.append(make('li',issue));card.append(issues);}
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
 output.replaceChildren(make('h3','Broken link scan'));
 if(scan.running)output.append(make('p','Scan running since '+date(scan.started)+'.'));
 if(scan.failure)output.append(make('p',scan.failure));
 if(!scan.result){
  if(!scan.running&&!scan.failure)output.append(emptyState('No scan results yet.'));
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
  const actions=make('div');
  actions.className='website-actions';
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
  const label=make('label',title);
  const input=make(type==='textarea'?'textarea':'input');
  input.name=name;
  if(type==='checkbox'){
   input.type=type;input.checked=value;label.className='hub-check';label.replaceChildren(input,make('span',title));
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
 const list=$('builtin-list');
 list.replaceChildren();
 for(const item of items){
  const trigger=item.timing?item.timing+' '+(item.timing===1?item.trigger.replace(/^(day|hour)s/,'$1'):item.trigger):item.trigger;
  const edit=button('Edit',()=>editBuiltin(item));
  edit.dataset.kind=item.kind;
  edit.setAttribute('aria-label','Edit '+item.name);
  row(list,[item.name,trigger,item.action||'Email',pill(item.enabled?'enabled':'disabled'),canDo('automations')||item.email?edit:'—']);
 }
}
const automationForm=$('automation-form');
let automationId=null,automationEmail=false;
function automationInputs(){
 const inputs=automationForm.elements;
 const member=['application_approved','account_activated','member_inactive'].includes(inputs.event.value)&&inputs.action.value==='portal';
 inputs.audience.options[1].disabled=!member;
 if(!member)inputs.audience.value='admins';
 const email=inputs.action.value==='email',canEdit=canDo('automationEmail');
 inputs.action.querySelector('[value="email"]').disabled=!canEdit&&!email;
 inputs.action.querySelector('[value="portal"]').disabled=!canEdit&&email;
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
 const list=$('automation-rules');
 list.replaceChildren();
 $('automation-status').textContent=data.runner?
  (data.emailAvailable?'':'Email delivery for custom rules is unavailable in this configuration.'):
  'Rules can be prepared in preview. Executions are disabled here.';
 automationForm.elements.event.replaceChildren(...Object.entries(data.events).map(([id,label])=>new Option(label,id)));
 $('automation-save').disabled=false;
 editAutomation();
 const tableWrap=list.closest('.website-table-wrap');
 tableWrap.hidden=!data.rules.length;
 $('automation-empty').hidden=Boolean(data.rules.length);
 for(const item of data.rules){
  const actions=make('div');
  actions.className='hub-tools';
  actions.append(button('Edit',()=>{editAutomation(item);automationForm.scrollIntoView({block:'nearest'});}));
  if(item.enabled_at)actions.append(button('Disable',action('automation-status',async()=>{
   await request('automations',{id:item.id,enabled:false});
   await loadAutomations();
  })));
  row(list,[item.name,data.events[item.event]||item.event,item.action==='portal'?'Portal notification':'Administrator email',
   pill(item.enabled_at?'enabled':'disabled'),actions]);
 }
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

$('block-add').onclick=()=>addBlock();
$('new').onclick=()=>{edit();showComposer(true);};
$('campaign-back').onclick=()=>{
 if(draftState()!==draftBaseline&&!window.confirm('Discard your unsaved campaign changes?'))return;
 edit();
 showComposer(false);
};
$('compose').onsubmit=action('compose-status',()=>save());
$('template').onclick=action('compose-status',()=>save(true));
$('preview').onclick=action('compose-status',()=>preview({...composition(),audience:audience(true)}));
$('test-email').onclick=action('compose-status',async()=>{
 const item={...composition(),audience:audience(true)};
 const fingerprint=JSON.stringify(item);
 if(testRequest?.fingerprint!==fingerprint)testRequest={fingerprint,key:crypto.randomUUID()};
 await request('campaigns/test',{...item,key:testRequest.key});
 testRequest=null;
 $('compose-status').textContent='Test email accepted.';
});
$('include-non-subscribers').onchange=()=>{
 audienceGeneration++;
 audienceAfter=null;
 chosen.clear();
 $('audience-list').replaceChildren();
 $('audience-count').textContent='';
 $('audience-more').hidden=true;
};
$('audience-load').onclick=action('compose-status',()=>recipients(false));
$('audience-more').onclick=action('compose-status',()=>recipients(true));
$('confirm-open').onclick=action('compose-status',confirmation);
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
$('time-zone').textContent='Schedule uses '+(schedulingZone||'your device time zone')+'. Review the exact time before sending.';
const analyticsDate=days=>{
 const value=new Date();
 value.setDate(value.getDate()-days);
 return new Date(+value-value.getTimezoneOffset()*60_000).toISOString().slice(0,10);
};
$('analytics-range').elements.from.value=analyticsDate(28);
$('analytics-range').elements.through.value=analyticsDate(1);
$('analytics-period').onchange=event=>{
 const days=Number(event.target.value);
 if(!days)return;
 $('analytics-range').elements.from.value=analyticsDate(days);
 $('analytics-range').elements.through.value=analyticsDate(1);
};
for(const field of [$('analytics-range').elements.from,$('analytics-range').elements.through]){
 field.oninput=()=>$('analytics-period').value='custom';
}
$('analytics-range').onsubmit=action('analytics-status',analytics);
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
 const url=URL.createObjectURL(new Blob([JSON.stringify(redirects,null,2)],{type:'application/json'}));
 const link=make('a');
 link.href=url;
 link.download='tmc-website-redirects.json';
 link.click();
 setTimeout(()=>URL.revokeObjectURL(url),1000);
};
$('automation-load').onclick=action('automation-status',loadAutomations);
$('automation-new').onclick=()=>{editAutomation();$('automation-title').focus();};
automationForm.elements.event.onchange=automationInputs;
automationForm.elements.action.onchange=automationInputs;
automationForm.onsubmit=action('automation-status',async()=>{
 const fields=Object.fromEntries(new FormData(automationForm));
 await request('automations',{...fields,id:automationId??undefined,delayMinutes:Number(fields.delayMinutes),enabled:fields.enabled==='on'});
 await loadAutomations();
});
const initializers={
 overview:action('website-overview-status',async()=>{
  try{await api('/api/website/status');}catch{if(authenticated())$('website-overview-status').textContent='The website editor is currently unavailable.';}
 }),
 campaigns:action('campaign-status',campaigns),
 analytics:action('analytics-status',analytics),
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
 for(const child of panel.querySelectorAll('[data-website-section]'))child.hidden=child.id!==section;
 if(subscriptionLink){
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
$('campaign-dialog').addEventListener('close',()=>$('dialog-content').replaceChildren());
window.TMCWebsite={open,clear(){
 clearTimeout(scanTimer);scanGeneration++;audienceGeneration++;
 closeBuiltin();$('builtin-list').replaceChildren();$('custom-automations').hidden=true;
 loaded.clear();preparedArticle=null;subscriberOffset=0;audienceAfter=null;testRequest=null;redirects=null;redirectLimit=200;deliveryEnabled=false;
 $('subscribers').open=false;
 $('campaign-dialog').close();
 edit();
 $('compose').hidden=true;$('campaign-directory').hidden=false;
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
