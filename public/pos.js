'use strict';
(()=>{
 const panel=$('posPanel'),e=escapeHtml;
 const generalId='00000000-0000-4000-8000-000000000001';
 const paymentMethods={cash:'Cash',zelle:'Zelle',cashapp:'Cash App',card:'Card'};
 const names={...paymentMethods,gofundme:'GoFundMe'};
 const verificationLabels={
  provider_verified:'Square-verified',
  email_detected:'Email-detected',
  manual:'Manual confirmation'
 };
 const eventStates={matched:'Matched',reconciled:'Reconciled',unmatched:'Unmatched',conflict:'Needs review',ignored:'Ignored'};
 const symbol={
  cash:'M2 5h20v14H2zM12 9a3 3 0 100 6 3 3 0 000-6M5 12h.1M19 12h.1',
  card:'M2 5h20v14H2zM2 10h20M6 15h3',
  zelle:'M6 7h12L6 17h12m-6-10V3m0 14v4',
  cashapp:'M17 7c-2-3-10-2-10 2 0 5 10 1 10 6 0 4-8 5-11 2M12 5V2m0 20v-3',
  back:'M20 12H4m7-7-7 7 7 7',
  manage:'M4 6h10m4 0h2M4 12h2m4 0h10M4 18h8m4 0h4M14 4h4v4h-4zM6 10h4v4H6zM12 16h4v4h-4z',
  edit:'m4 16 12-12 4 4L8 20l-5 1zM14 6l4 4',
  plus:'M12 5v14M5 12h14',
  filter:'M3 4h18l-7 8v6l-4 2v-8z',
  export:'M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4',
  register:'M5 4h14v11H5z M2 20l3-5h14l3 5z M9 8h6 M9 11h2'
 };
 const icon=key=>'<svg class="tmc-icon" aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linejoin="round" stroke-linecap="round"><path d="'+symbol[key]+'"/></svg>';
 const states={paid:'Paid',pending:'Awaiting payment',awaiting_transfer:'Awaiting transfer',partial:'Partially refunded',refund_pending:'Refund pending',refunded:'Refunded',void:'Voided'};
 const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
 const money=n=>dollars.format(n/100);
 function parseMoney(value){
  const match=/^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(value.trim());
  if(!match)throw Error('Enter a dollar amount with up to two decimal places.');
  return Number(match[1])*100+Number((match[2]||'').padEnd(2,'0'));
 }
 const amt=n=>(n/100).toFixed(2);
 const selected=ok=>ok?' selected':'',checked=ok=>ok?' checked':'';
 const button=(action,text,style='small-btn',attributes='')=>`<button type="button" data-pos="${action}" class="${style}" ${attributes}>${text}</button>`;
 const get=(path,opts)=>api('/api/pos/'+path,{timeoutMs:30000,...opts});
 const post=(path,data)=>apiJson('/api/pos/'+path,'POST',data,{timeoutMs:30000});
 const canManage=()=>canDo('fundraisers');
 const matchingMode=row=>info.cardMode===(row.sandbox?'sandbox':'live');
 const isSquareCard=row=>row.method==='card'&&row.provider==='square';
 const isLegacyCard=row=>row.method==='card'&&row.provider!=='square';
 const verifyLabel=row=>{
  if(isLegacyCard(row))return 'Archived card record';
  if(row.verification&&verificationLabels[row.verification]){
   const label=row.verification==='provider_verified'&&row.method!=='card'?'Bank-verified (Plaid)':verificationLabels[row.verification];
   return label+(row.reconciled_at?' · Statement reconciled':'');
  }
  if(row.status==='paid'&&row.method==='cash')return 'Manual confirmation';
  return '';
 };
 const detectMobile=()=>{
  const ua=navigator.userAgent||'';
  if(/iPhone|iPad|iPod/i.test(ua)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1))return 'ios';
  if(/Android/i.test(ua))return 'android';
  return 'desktop';
 };
 const safeAppUrl=(url,scheme)=>{
  if(typeof url!=='string')return null;
  if(scheme==='ios'&&url.startsWith('square-commerce-v1://'))return url;
  if(scheme==='android'&&url.startsWith('intent:#Intent;'))return url;
  if(scheme==='https'){const p=URL.parse(url);return p?.protocol==='https:'?p.href:null;}
  return null;
 };
 function readSquareCallback(){
  const params=new URLSearchParams(location.search);
  const data=params.get('data');
  const err=params.get('com.squareup.pos.ERROR_CODE');
  const tx=params.get('com.squareup.pos.SERVER_TRANSACTION_ID');
  const meta=params.get('com.squareup.pos.REQUEST_METADATA');
  if(!data&&!err&&!tx&&!meta)return null;
  const payload=data?{data}:{
   ...(err?{'com.squareup.pos.ERROR_CODE':err}:{}),
   ...(tx?{'com.squareup.pos.SERVER_TRANSACTION_ID':tx}:{}),
   ...(meta?{'com.squareup.pos.REQUEST_METADATA':meta}:{})
  };
  let stateToken=meta||'';
  if(data){try{stateToken=String(JSON.parse(data)?.state||'');}catch{}}
  const saleId=/^([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\./.exec(stateToken)?.[1]||null;
  // Strip callback parameters immediately so reloads never replay a return URL.
  history.replaceState?.(null,'',location.pathname);
  return {saleId,callback:payload};
 }
 let epoch=0,page='',busy=false,timer=null,info,fund,cart,sale,filters,editKey,attempt;
 const storageKey=()=>'tmc-register-id-'+state.personId;
 function remember(key){
  // Store only an opaque lookup key in this tab, never a receipt or card details.
  try{if(key)sessionStorage.setItem(storageKey(),key);else sessionStorage.removeItem(storageKey());}catch{}
 }
 function remembered(){try{return sessionStorage.getItem(storageKey());}catch{return null;}}
 function close(){
  epoch++;clearTimeout(timer);page='';busy=false;
  info=fund=cart=sale=filters=editKey=attempt=null;
  panel.replaceChildren();
 }
 async function run(job){
  if(busy)return;
  const current=epoch;
  await runAction(
   active=>{busy=active;if(active)panel.setAttribute('aria-busy','true');else panel.removeAttribute('aria-busy');if(active&&$('posError'))$('posError').textContent='';},
   message=>{
    const error=$('posError');
    if(!error)return;
    error.textContent=message;error.focus();
    const body=panel.querySelector('.pos-body');
    if(body?.querySelector('[data-pos-loading]'))body.innerHTML=button('reload','Retry');
   },
   job,
   ()=>current===epoch
  );
 }
 function layout(title,html,tools=''){
  const register=page==='pos';
  panel.innerHTML=`<header class="pos-heading">
   ${register?button('exit',icon('back'),'text-btn','aria-label="Return to portal" title="Return to portal"'):''}<h2 id="posTitle" tabindex="-1">${e(title)}</h2>${tools}
  </header><p id="posError" role="alert" class="error" tabindex="-1"></p>
  <div class="pos-body">${html}</div>`;
  $('posTitle').focus({preventScroll:true});
  window.scrollTo?.({top:0,behavior:'instant'});
 }
 const registerTools=()=>canManage()?button('manage',icon('manage'),'small-btn','aria-label="Manage fundraisers" title="Manage fundraisers"'):'';
 function open(target){
  if(!authenticated()||(!canManage()&&(target!=='pos'||!canDo('register'))))return;
  if(page===target&&busy)return;
  const incoming=target==='pos'?readSquareCallback():null;
  close();page=target;
  showPortalPage(panel,target);
  layout(target==='pos'?'Register':'Fundraisers','<p role="status" data-pos-loading>Loading…</p>',target==='pos'?registerTools():'');
  run(async()=>{
   const current=epoch;
   const data=await get(target==='pos'?'register':'fundraisers');
   if(current!==epoch)return;
   info=data;
   if(page==='fundraisers'){
    filters={fundraiser:'',from:'',to:'',sandbox:info.preview,page:0};
    return overview();
   }
   fund=info.funds[0];
   if(incoming?.saleId){
    const verified=await post('sales/'+incoming.saleId+'/square-callback',{callback:incoming.callback});
    if(current===epoch)return showSale(verified);
   }
   const key=remembered();
   if(key){
    try{
     const previous=await get('sales/'+key);
     if(current!==epoch)return;
     if(previous.status!=='pending'&&previous.status!=='awaiting_transfer')return showSale(previous);
     if(previous.status==='awaiting_transfer'||matchingMode(previous))return showSale(previous);
    }catch(err){
     if(current!==epoch)return;
     if(err.status!==404)throw err;
     if(!info.pending){
      fresh(key);
      $('posError').textContent='Previous checkout unconfirmed. Ask a manager to check history before re-entering it. Do not collect money twice.';
      return;
     }
    }
   }
   if(info.pending)showSale(info.pending);else fresh();
  });
 }
 function fresh(recoverId){
  clearTimeout(timer);remember(recoverId);attempt=sale=null;
  cart={id:recoverId||crypto.randomUUID(),kind:'donation',custom:0,counts:{},method:null,tendered:0,donor:{}};
  register();
 }
 const items=()=>Object.entries(cart.counts).filter(([,qty])=>qty).map(([i,quantity])=>({index:Number(i),quantity}));
 const total=()=>items().reduce((sum,p)=>sum+fund.products[p.index].price*p.quantity,cart.custom);
 const sandboxLabel='<p class="pos-test">Practice mode: No real payment</p>';
 function register(){
  const manage=registerTools();
  if(!fund){
   layout('Register','<div class="pos-stack"><p class="portal-empty-state">Register unavailable</p><div class="pos-line">'+button('reload','Refresh')+button('recent','Recent transactions')+'</div></div>',manage);
   return;
  }
  const products=fund.products.map((p,i)=>p.soldOut?`<div class="pos-line"><span>${e(p.name)}: ${money(p.price)}</span><small>Sold out</small></div>`:`<div class="pos-line"><span>${e(p.name)}: ${money(p.price)}</span>
   ${button('remove','−','small-btn',`data-index="${i}" aria-label="Remove ${e(p.name)}"`)}
   <output id="qty${i}">${cart.counts[i]||0}</output>
   ${button('add','+','small-btn',`data-index="${i}" aria-label="Add ${e(p.name)}"`)}</div>`).join('');
  layout('Register',`${info.preview?sandboxLabel:''}
   <div class="pos-register">
    <div class="pos-stack">
     ${info.funds.length>1?'<label>Fundraiser (optional)<select id="posFund">'+info.funds.map(f=>`<option value="${f.id}"${selected(f===fund)}>${e(f.id===generalId?'None (general payment)':f.name)}</option>`).join('')+'</select></label>':''}
     <div class="pos-segments" role="group" aria-label="Payment type">${['donation','purchase'].map(k=>button(k,k==='donation'?'Donation':'Purchase','small-btn','aria-pressed="'+(k===cart.kind)+'"')).join('')}</div>
     ${products&&cart.kind==='purchase'?'<details class="pos-products" open><summary>Products</summary>'+products+'</details>':''}
     ${cart.kind==='donation'?'<details class="pos-products"><summary>Donor details (optional)</summary><div class="pos-stack">'+[['first','First name','text',100],['last','Last name','text',100],['email','Email','email',254],['phone','Phone number','tel',50],['date','Donation date','date',10],['restriction','Accepted donor restriction, if any','text',120]].map(([key,label,type,max])=>'<label>'+label+'<input data-donor="'+key+'" type="'+type+'" maxlength="'+max+'" value="'+e(cart.donor[key]||'')+'"></label>').join('')+'<label><input type="checkbox" data-donor="contact"'+(cart.donor.contact?' checked':'')+'> May contact donor</label>'+(info.acknowledgments?'<label><input type="checkbox" data-donor="acknowledge"'+(cart.donor.acknowledge?' checked':'')+'> Donor requested an email acknowledgment and received no goods or services</label>':'')+'</div></details>':''}
     <div class="pos-total"><output id="posTotal" aria-live="polite"></output><span id="posBreakdown"></span></div>
     <div class="pos-presets">${fund.presets.map(n=>button('preset',money(n),'small-btn','data-amount="'+n+'"')).join('')}</div>
    </div>
    <div class="pos-stack">
     <div class="pos-keys" role="group" aria-label="Enter amount in cents">${['1','2','3','4','5','6','7','8','9','Clear','0','⌫'].map(k=>button('key',k,'small-btn',k==='⌫'?'aria-label="Backspace"':'')).join('')}</div>
     <div class="pos-pay">${fund.methods.map(k=>button('method',icon(k)+names[k]+(k==='card'&&info.cardMode==='sandbox'?' · Test':''),'primary','data-method="'+k+'"')).join('')}</div>
     ${fund.methods.length?'':'<p>No available payment methods. Ask a manager to check configuration.</p>'}
     ${button('recent','Recent transactions')}
    </div>
   </div>`,manage);
  updateTotal();
 }
 function updateTotal(){
  const amount=total(),count=items().reduce((n,p)=>n+p.quantity,0);
  $('posTotal').textContent=money(amount);
  $('posBreakdown').textContent=count?count+' item'+(count===1?'':'s')+' + '+money(cart.custom)+' custom':'Enter cents or choose a preset';
  for(const control of panel.querySelectorAll('[data-method]'))control.disabled=!amount||amount>99999999||(control.dataset.method==='card'&&amount<100);
  for(const control of panel.querySelectorAll('[data-index]')){
   const i=control.dataset.index,qty=cart.counts[i]||0;
   $('qty'+i).textContent=qty;
   control.disabled=control.dataset.pos==='remove'?!qty:qty>=99;
  }
  if(amount>99999999)$('posError').textContent='Maximum total is $999,999.99.';
 }
 function enter(key){
  if(key==='Clear')cart.custom=0;
  else if(key==='⌫')cart.custom=Math.floor(cart.custom/10);
  else if(cart.custom<10000000)cart.custom=cart.custom*10+Number(key);
  updateTotal();
 }
 async function payment(method){
  if(!navigator.onLine)throw Error('Reconnect before accepting a payment.');
  for(const input of panel.querySelectorAll('[data-donor]'))if(!input.checkValidity()){input.closest('details').open=true;input.reportValidity();return;}
  cart.method=method;
  const current=epoch,amount=total(),instructions=fund.instructions[method];
  // Live Zelle and Cash App create an awaiting_transfer checkout immediately with a unique reference.
  if(!info.preview&&(method==='zelle'||method==='cashapp'))return submitPayment({awaitTransfer:true});
  const sample=info.preview&&instructions?await post('practice-qr',{method,amount}):null;
  if(current!==epoch)return;
  const qr=sample?.qr||instructions?.qr;
  const suggestions=[...new Set([amount,...[500,1000,2000,5000,10000].map(n=>Math.ceil(amount/n)*n)])].filter(n=>n<=99999999).slice(0,4);
  layout(names[method],`<form id="posPay" class="pos-stack pos-narrow">
    ${info.preview||method==='card'&&info.cardMode==='sandbox'?sandboxLabel:''}
    <div class="pos-total"><span>${e(fund.name)} · ${cart.kind}</span><strong>${money(amount)}</strong></div>
    ${method==='cash'?`<label>Cash received ($)<input id="posTendered" inputmode="decimal" value="${amt(amount)}" required></label>
      <div class="pos-presets">${suggestions.map(n=>button('cash',n===amount?'Exact':money(n),'small-btn','data-amount="'+n+'"')).join('')}</div>
      <output id="posChange" aria-live="polite"></output>`:
    instructions?`${qr?`<img class="pos-qr" alt="${names[method]} practice QR code" src="${e(qr)}">`:''}
     ${sample?`<p class="pos-instructions">Scan for a practice ID or use <strong>${e(sample.reference)}</strong>.</p>`:''}
     <label>Practice confirmation ID<input id="posReference" autocomplete="off" required maxlength="80" minlength="3"></label>`:
    info.cardMode==='sandbox'?'<p>Create a Square Sandbox payment to test verification, fees, and refunds.</p>':'<p>Continue to open Square Tap to Pay on your phone.</p>'}
    <button class="primary" id="posConfirm" type="submit">${method==='card'?(info.cardMode==='sandbox'?'Start test payment':'Continue to Square'):sample?'Record practice payment':'Confirm cash received'}</button>
    ${button('back',icon('back')+'Edit amount')}
   </form>`);
  if(method==='cash')change();
 }
 function change(){
  let tendered=0;
  try{tendered=parseMoney($('posTendered').value);}catch{}
  $('posConfirm').disabled=tendered<total();
  $('posChange').textContent=tendered>=total()?'Change due '+money(tendered-total()):'Still due '+money(total()-tendered);
 }
 async function submitPayment(extra={}){
  if(!attempt){
   if(!navigator.onLine)throw Error('Reconnect to record this sale. Keep this tab open.');
   attempt={
    id:cart.id,cardMode:info.cardMode,fundraiser:fund.id,version:fund.version,kind:cart.kind,items:items(),custom:cart.custom,
    amount:total(),method:cart.method,confirmed:!extra.awaitTransfer,awaitTransfer:extra.awaitTransfer===true,
    tendered:cart.method==='cash'?parseMoney($('posTendered').value):undefined,
    reference:$('posReference')?.value.trim(),donor:cart.kind==='donation'?cart.donor:undefined
   };
  }
  const current=epoch;
  remember(attempt.id);
  layout('Checking payment','<p role="status">Waiting for confirmation…</p>');
  try{
   const result=await post('checkout',attempt);
   if(current===epoch)showSale(result);
  }catch(error){
   if(current!==epoch)return;
   if(attempt.method==='card'||attempt.awaitTransfer){
    const saved=await get('sales/'+attempt.id).catch(()=>null);
    if(current!==epoch)return;
    if(saved){showSale(saved);if(saved.status==='pending'||saved.status==='awaiting_transfer')throw error;return;}
   }
   if([400,403,409].includes(error.status)){
    remember(null);attempt=null;
    if(extra.awaitTransfer){register();}else{await payment(cart.method);}
    if(current!==epoch)return;
    if(error.status!==400&&$('posPay'))$('posPay').insertAdjacentHTML('beforeend',button('reload','Reload register'));
   }else layout('Payment unconfirmed','<p>Keep this checkout open. Retry the same sale to check its status. Do not collect payment twice.</p>'+button('retry','Check this sale','primary'));
   throw error;
  }
 }
 function receiptText(row){
  const v=verifyLabel(row);
  const lines=['The Moral Coalition',row.sandbox?'TEST: NO REAL PAYMENT':'Payment receipt',row.title,'Receipt '+row.id,
   dateTimeString(row.paid_at||row.created_at),states[row.status]+' · '+names[row.method]+' · '+row.kind];
  if(row.payment_ref)lines.push('Reference: '+row.payment_ref);
  if(v)lines.push('Verification: '+v);
  for(const item of row.items)lines.push(item.quantity+' × '+item.name+': '+money(item.price*item.quantity));
  const extra=row.amount-row.items.reduce((s,p)=>s+p.price*p.quantity,0);
  if(extra&&row.items.length)lines.push('Custom amount '+money(extra));
  lines.push('Total '+money(row.amount));
  if(row.tendered!=null)lines.push('Cash received '+money(row.tendered),'Change '+money(row.tendered-row.amount));
  if(row.refunded)lines.push('Refunded '+money(row.refunded),'Remaining '+money(row.amount-row.refunded));
  if(row.kind==='donation'&&row.status==='paid'&&!row.sandbox)lines.push('The Moral Coalition gratefully acknowledges your donation of '+money(row.amount)+'. No products were recorded.');
  lines.push('This receipt does not determine tax deductibility.');
  return lines.join('\n');
 }
 async function shareReceipt(){
  const text=receiptText(sale);
  if(navigator.share){
   try{await navigator.share({title:'TMC receipt',text});return;}catch(error){if(error.name==='AbortError')return;}
  }
  downloadBlob(new Blob([text],{type:'text/plain'}),'tmc-'+sale.id+'.txt');
 }
 const copyTimers=new WeakMap();
 async function copyRef(btn){
  if(!sale?.payment_ref)return;
  const ok=await copyText(sale.payment_ref);
  if(btn&&ok){
   const prev=btn.dataset.prevLabel||btn.textContent;
   btn.dataset.prevLabel=prev;
   btn.textContent='Copied';
   clearTimeout(copyTimers.get(btn));
   copyTimers.set(btn,setTimeout(()=>{if(btn.isConnected)btn.textContent=prev;delete btn.dataset.prevLabel;},1500));
  }
 }
 function refBox(row){
  return row.payment_ref?`<div class="pos-ref"><span>Ref: <code>${e(row.payment_ref)}</code></span>${button('copy-ref','Copy')}</div>`:'';
 }
 function manualVerifyForm({title,id,label,name,min,max,submit}){
  return `<details><summary>${title}</summary>
   <form id="${id}" class="pos-stack">
    <label>${label}<input name="${name}" autocomplete="off" required minlength="${min}" maxlength="${max}"></label>
    <button type="submit" class="small-btn">${submit}</button>
   </form>
  </details>`;
 }
 function schedulePoll(row){
  clearTimeout(timer);
  if(row.status==='awaiting_transfer'&&row.gmailMode==='configured')timer=setTimeout(()=>run(pollSale),4500);
  else if(row.status==='pending'&&isSquareCard(row)&&!row.sandbox&&row.processing)
   timer=setTimeout(()=>run(()=>checkSale('check')),3500);
 }
 function showSale(row){
  schedulePoll(row);sale=row;remember(row.id);
  fund=info.funds.find(f=>f.id===row.fundraiser)||info.funds[0];
  const pending=row.status==='pending',awaiting=row.status==='awaiting_transfer';
  let actions='';
  if(pending&&isSquareCard(row)){
   const platform=detectMobile();
   const iosHref=safeAppUrl(row.handoff?.iosUrl,'ios');
   const androidHref=safeAppUrl(row.handoff?.androidUrl,'android');
   const appHref=platform==='ios'?iosHref:platform==='android'?androidHref:null;
   if(row.sandbox){
    actions=`<p role="status">Square Sandbox mode: run a test card payment through Square’s API.</p>
     ${button('simulate','Complete test payment','primary')}
     ${button('check','Check payment')}
     ${button('cancel','Cancel payment')}`;
   }else{
    actions=`<p role="status">${row.processing?'Payment is processing in Square. Do not collect again.':row.declined?'Payment was not completed. Open Square to try again or cancel.':row.errorCode&&/cancel/i.test(row.errorCode)?'Square checkout was canceled. Open Square to try again or cancel this sale.':appHref?'Tap below to open Square Tap to Pay with this exact amount.':'Open this checkout on an iPhone or Android phone with Square POS for Tap to Pay.'}</p>
     ${appHref?`<a class="primary" href="${e(appHref)}">Open Square Tap to Pay</a>`:''}
     ${refBox(row)}
     ${button('check','Check Square status')}
     ${manualVerifyForm({title:'Verify by Square ID',id:'posSquareHint',label:'Square payment or order ID',
      name:'hintId',min:8,max:192,submit:'Verify with Square'})}
     ${button('cancel','Cancel payment')}`;
   }
  }else if(awaiting){
   const t=row.transfer||{},payUrl=safeAppUrl(t.url,'https');
   const note=row.gmailMode==='configured'
    ?'Checking for incoming payment notification automatically. Include the reference in the memo/note.'
    :'Have the payer include the reference in the memo/note, then confirm manually once received.';
   actions=`${t.qr?`<img class="pos-qr" alt="${names[row.method]} payment QR code" src="${e(t.qr)}">`:''}
    ${payUrl&&row.method==='cashapp'?`<a class="small-btn" href="${e(payUrl)}" target="_blank" rel="noopener noreferrer">Open Cash App (${money(row.amount)})</a>`:''}
    ${refBox(row)}
    ${t.text?`<p class="pos-instructions">${e(t.text)}</p>`:''}
    <p role="status">${note}</p>
    ${button('check',row.gmailMode==='configured'?'Check now':'Refresh status','primary')}
    ${manualVerifyForm({title:'Confirm manually',id:'posConfirmTransfer',label:names[row.method]+' confirmation ID',
     name:'reference',min:3,max:80,submit:'Confirm '+names[row.method]+' received'})}
    ${button('cancel','Cancel checkout')}`;
  }else{
   if(row.status==='paid'&&row.method==='cash'&&row.tendered!=null)actions+='<strong class="pos-change">Change due '+money(row.tendered-row.amount)+'</strong>';
   const v=verifyLabel(row);
   if(v)actions+=`<small>${e(v)}</small>`;
   actions+=button('new','Next sale','primary')+(row.status==='void'?'':button('receipt','Share or save receipt'));
  }
  layout(states[row.status],`<div class="pos-stack pos-narrow">
   ${row.sandbox?sandboxLabel:''}<div class="pos-total"><strong>${money(row.amount)}</strong><span>${e(row.title)} · ${names[row.method]}</span></div>
   ${actions}${pending||awaiting||row.status==='void'?'':`<details><summary>View receipt</summary><pre>${e(receiptText(row))}</pre></details>`}</div>`);
 }
 async function pollSale(){
  const current=epoch;
  if(!sale||sale.status!=='awaiting_transfer')return;
  const latest=await get('sales/'+sale.id);
  if(current!==epoch)return;
  if(latest.status!=='awaiting_transfer')return showSale(latest);
  sale=latest;
  schedulePoll(latest);
 }
 async function checkSale(action,hintId){
  const current=epoch;
  clearTimeout(timer);
  if(action==='cancel'&&!window.confirm(sale.status==='awaiting_transfer'?'Cancel this transfer checkout?':'Cancel this Square payment?'))return showSale(sale);
  let result;
  try{
   result=action==='cancel'?await post('adjust',{id:sale.id,revision:sale.revision,action:'void',reason:'Canceled at register'}):
    await post('sales/'+sale.id+'/check',{simulate:action==='simulate',...(hintId?{hintId}:{})});
  }catch(error){
   if(current===epoch&&sale.status==='pending')showSale({...sale,processing:false});
   throw error;
  }
  if(current!==epoch)return;
  if(action==='check'&&result.status==='awaiting_transfer'){
   sale=result;
   schedulePoll(result);
   return;
  }
  showSale(result);
 }

 function financialReviews(reviews=[]){
  if(!reviews.length)return '';
  const count=reviews.reduce((total,r)=>total+(r.unavailable?1:r.report?.count||0),0);
  const entries=reviews.map(({source,checked_at,unavailable,report})=>{
   const stamp=checked_at?' · '+dateTimeString(checked_at):'';
   if(unavailable)return '<p>'+e(source)+' unavailable. '+(report?.configError?e(report.configError):'Check the connection and column headers.')+'</p>';
   const periods=Object.keys(report.periods).sort().reverse();
   const totals=periods.map(period=>'<details><summary>'+e(period)+'</summary>'+
    Object.entries(report.periods[period]).map(([label,value])=>'<div class="pos-line"><span>'+e(label)+'</span><strong>'+money(value)+'</strong></div>').join('')+'</details>').join('');
   const thresholds=(report.registration||[]).map(item=>'<p>Register gifts through fiscal year ending '+e(item.end)+' · '+money(item.gross)+
    (item.excess?'. Check NJ registration now. Register-only 30-day estimate · '+e(item.excess):'. Review NJ registration eligibility before exceeding $10,000.')+
    ' Include other qualifying gifts, including noncash contributions.</p>').join('');
   const issues=report.issues.map(note=>'<li>'+e(note)+'</li>').join('');
   return '<section><h4>'+e(source)+'</h4><small>Checked'+e(stamp)+'</small>'+
    thresholds+(source!=='Register'?'<p>'+report.linked+' matching register records</p>':'')+
    (issues?'<details><summary>Review '+report.count+' items</summary><ul>'+issues+'</ul>'+
     (report.count>report.issues.length?'<small>First 50 shown</small>':'')+'</details>':'')+totals+'</section>';
  });
  return '<details><summary>Monthly and annual summaries'+(count?' · '+count+' to review':'')+'</summary>'+
   '<p>Eastern payment dates with current refunds and fees. Ledger rows use their posted date. Sources may overlap. Review each separately.</p>'+entries.join('')+'</details>';
 }
 function overview(){
  const funds=info.funds.map(f=>`<div class="pos-line"><div><strong>${e(f.id===generalId?'Register settings':f.name)}</strong>
   <small>${f.id===generalId?'Default payment settings: ':f.active?'Open · ':'Closed · '}${f.config.methods.map(k=>names[k]).join(', ')}</small></div>
   ${button('edit',icon('edit'),'small-btn','aria-label="Edit '+e(f.name)+'" title="'+(f.id===generalId?'Register settings':'Edit fundraiser')+'" data-id="'+f.id+'"')}</div>`).join('');
  const filtering=!!(filters.fundraiser||filters.from||filters.to||filters.sandbox&&!info.preview);
  const syncFailed=info.donationSync?.failed||0,syncPending=info.donationSync?.pending||0;
  const statusNotes=[
   `Square POS: ${info.cardMode==='disabled'?'Not configured':info.cardMode}`,
   `Transfer emails: ${info.gmailMode==='disabled'?'Not configured':info.gofundmeEnabled?'Active (Cash App, Fulton Bank Zelle & GoFundMe)':'Active (Cash App & Fulton Bank Zelle)'}`,
   ...(info.plaidMode==='configured'?['Fulton Bank (Plaid): Active']:[])
  ].join(' · ');
  layout('Fundraisers',`<div class="pos-stack">
   ${info.preview?sandboxLabel:''}
   <small>${e(statusNotes)}</small>
   ${syncPending||syncFailed?`<div class="pos-sync-alert"><small>Donation log sync: ${syncPending} pending${syncFailed?' · '+syncFailed+' failed':''}</small>${syncFailed?button('retry-sync','Retry sync'):''}</div>`:''}
   <section class="pos-fund-list">
    <div class="pos-line"><h3>Register and fundraisers</h3>${button('edit',icon('plus')+'New fundraiser','primary')}</div>
    <div>${funds||'<p>No register settings or fundraisers available.</p>'}</div>
   </section>
   ${info.preview?'':`<details id="posEventsBlock"${info.unmatchedEvents?' open':''}>
    <summary>Reconciliation${info.unmatchedEvents?' ('+info.unmatchedEvents+' transfer email'+(info.unmatchedEvents===1?'':'s')+')':''}</summary>
    <div class="pos-stack">
     <div class="pos-line">
      ${info.gmailMode==='configured'?button('scan-emails','Check emails now'):''}
      ${info.plaidMode==='configured'?button('sync-plaid','Sync Fulton (Plaid)'):''}
      ${info.cardMode!=='disabled'?button('reconcile-square','Reconcile Square'):''}
      ${button('load-events','Refresh list')}
     </div>
     <div id="posEvents"></div>
    </div>
   </details>`}
   ${financialReviews(info.reviews)}
   <section class="pos-report-block">
   <div class="pos-line"><h3>Transactions</h3>
    ${button('filters',icon('filter'),'small-btn','aria-expanded="'+filtering+'" aria-controls="posFilters" aria-label="Filter transactions" title="Filter transactions"')}
    ${button('export',icon('export'),'small-btn','aria-label="Download ledger CSV" title="Download ledger CSV"')}</div>
   <form class="pos-filters" id="posFilters"${filtering?'':' hidden'}>
    <label>Fundraiser<select name="fundraiser"><option value="">All transactions</option>
    ${info.funds.map(f=>'<option value="'+f.id+'"'+selected(f.id===filters.fundraiser)+'>'+e(f.id===generalId?'General payments':f.name)+'</option>').join('')}</select></label>
    <label>From (Eastern)<input type="date" name="from" value="${filters.from}"></label>
    <label>Through (Eastern)<input type="date" name="to" value="${filters.to}"></label>
    ${info.preview?'':`<label>Payments<select name="mode"><option value="live">Real</option><option value="test"${selected(filters.sandbox)}>Practice</option></select></label>`}
    <button class="primary" type="submit">Apply</button>
   </form>
   <div id="posReport" aria-live="polite"></div>
   </section>
  </div>`,button('register',icon('register')+'Open register','primary'));
  const jobs=[report()];
  if(!info.preview&&info.unmatchedEvents)jobs.push(loadEvents());
  return Promise.all(jobs);
 }
 async function refreshOverview(current){
  if(current!==epoch)return;
  const latest=await get('fundraisers');
  if(current!==epoch)return;
  info=latest;
  return overview();
 }
 function eventActions(ev,openSales){
  if(!['unmatched','conflict'].includes(ev.match_state))return '';
  const choices=ev.amount&&['zelle','cashapp'].includes(ev.method)?openSales.filter(s=>s.method===ev.method&&s.amount===ev.amount):[];
  return `${choices.length?`<form class="pos-stack" data-match-event="${e(ev.id)}">
      <label>Match open checkout<select name="saleId" required>${choices.map(s=>`<option value="${e(s.id)}">${e(s.title)} · ${money(s.amount)} · ${e(s.payment_ref||'')}</option>`).join('')}</select></label>
      <label>Note<input name="reason" maxlength="300" value="Matched from transfer notification" required></label>
      <button type="submit" class="small-btn">Match payment</button>
     </form>`:''}
     <form class="pos-stack" data-dismiss-event="${e(ev.id)}">
      <label>Reconciliation note<input name="reason" maxlength="300" placeholder="e.g. Logged outside register" required></label>
      <button type="submit" class="small-btn">Mark reconciled</button>
     </form>`;
 }
 async function loadEvents(){
  const target=$('posEvents');
  if(!target)return;
  target.textContent='Loading transfer notifications…';
  const current=epoch;
  const data=await get('transfer-events');
  if(current!==epoch||!$('posEvents'))return;
  if(!data.events.length){$('posEvents').innerHTML='<small>No transfer notifications recorded yet.</small>';return;}
  $('posEvents').innerHTML=data.events.map(ev=>{
   return `<div class="pos-event-card">
    <div class="pos-line"><strong>${names[ev.method]||e(ev.method)}${ev.amount?': '+money(ev.amount):''}</strong><small>${eventStates[ev.match_state]||e(ev.match_state)}</small></div>
    <small>${e(dateTimeString(ev.received_at))}${ev.payment_ref?' · Ref: '+e(ev.payment_ref):''}${ev.provider_tx_id?' · ID: '+e(ev.provider_tx_id):''}</small>
    <small>${e(ev.match_reason)}${ev.resolution_note?' · '+e(ev.resolution_note):''}</small>
    ${eventActions(ev,data.openSales)}
   </div>`;
  }).join('');
 }
 function productRow(product){
  return `<div class="pos-product">
   <label>Product<input name="product" value="${e(product?.name)}" required maxlength="60"></label>
   <label>Price ($)<input name="price" inputmode="decimal" value="${product?amt(product.price):''}" required></label>
   <label class="pos-check"><input type="checkbox" name="soldOut"${checked(product?.soldOut)}> Sold out</label>
   ${button('delete-product','×','small-btn','aria-label="Remove product"')}</div>`;
 }
 function edit(key){
  const record=info.funds.find(f=>f.id===key),general=key===generalId;
  editKey=record?.id||crypto.randomUUID();
  const data=record?.config||{presets:[500,1000,2000,5000],products:[],methods:['cash'],operators:[],instructions:{
   zelle:{text:'Scan with Zelle in your banking app. Confirm The Moral Coalition as the recipient.',url:'https://enroll.zellepay.com/qr-codes?data=eyJuYW1lIjoiVGhlIE1vcmFsIENvYWxpdGlvbiBJbmMuIiwidG9rZW4iOiJ0aGVtb3JhbGNvYWxpdGlvbiJ9'},
   cashapp:{text:'Scan with Cash App. Confirm The Moral Coalition as the recipient.',url:'https://cash.app/$TheMoralCoalition?qr=1'}
  }};
  const operators=info.operators.map(person=>`<label class="pos-check"><input type="checkbox" name="operator" value="${person.id}"${checked(data.operators.includes(person.id))}> ${e(person.name)} (#${person.id})</label>`).join('');
  layout(general?'Register settings':record?'Edit fundraiser':'New fundraiser',`<form id="posEdit" class="pos-stack">
   <label>${general?'Register name':'Fundraiser name'}<input name="name" ${general?'readonly':''} required maxlength="90" value="${e(record?.name)}"></label>
   ${general?'<input type="hidden" name="active" value="true">':'<label class="pos-check"><input type="checkbox" name="active"'+checked(record?.active??true)+'> Open for payments</label>'}
   <label>Preset dollars, separated by commas<input name="presets" value="${data.presets.map(n=>n/100).join(', ')}" placeholder="5, 10, 20, 50"></label>
   <details${data.products.length?' open':''}><summary>Products (${data.products.length})</summary>
    <div id="posProducts">${data.products.map(productRow).join('')}</div>${button('add-product','Add product')}</details>
   <fieldset class="pos-stack"><legend>Payment methods</legend>
    ${info.preview?'<small>Practice checkouts use sample QR codes. Saved payment links stay inactive here.</small>':''}
    ${Object.entries(paymentMethods).map(([k,name])=>`<div><label class="pos-check">
     <input type="checkbox" name="method" value="${k}"${checked(data.methods.includes(k))}${general&&k==='cash'?' disabled':''}> ${name}</label>
     ${k==='card'?'<small>Square POS (Tap to Pay): '+(info.cardMode==='disabled'?'Not configured. Hidden at checkout.':info.cardMode)+'</small>':''}
     ${['cashapp','zelle'].includes(k)?`<div class="pos-stack" id="instructions-${k}"${data.methods.includes(k)?'':' hidden'}>
       <label>${name} payment instructions (optional)<textarea maxlength="300" name="${k}Text">${e(data.instructions[k]?.text)}</textarea></label>
       <label>Payment link for QR code (optional)<input name="${k}Url" type="url" maxlength="350" placeholder="https://" value="${e(data.instructions[k]?.url)}"></label></div>`:''}</div>`).join('')}
   </fieldset>
   <details ${general?'hidden':''}><summary>Register access</summary>
    <p>Managers always have access.</p>
    <label class="pos-check"><input type="checkbox" name="restrict"${checked(data.operators.length)}> Limit this fundraiser to selected operators</label>
    <div id="posOperators"${data.operators.length?'':' hidden'}>${operators||'<p>No register operators have been assigned.</p>'}</div>
   </details>
   <div class="pos-line">${button('overview','Cancel')}<button type="submit" class="primary">${general?'Save settings':'Save fundraiser'}</button></div>
  </form>`);
 }
 async function save(data){
  const current=epoch;
  const prices=data.getAll('price');
  const presets=data.get('presets').trim();
  const operators=data.has('restrict')?data.getAll('operator'):[];
  if(data.has('restrict')&&!operators.length)throw Error('Choose at least one operator or turn off the access limit.');
  const payload={id:editKey,version:info.funds.find(f=>f.id===editKey)?.version||0,name:data.get('name'),active:data.has('active'),operators,
   presets:presets?presets.split(',').map(parseMoney):[],methods:editKey===generalId?['cash',...data.getAll('method')]:data.getAll('method'),
   products:data.getAll('product').map((name,index)=>({name,price:parseMoney(prices[index]),soldOut:$('posProducts').children[index].querySelector('[name="soldOut"]').checked})),instructions:{}};
  for(const k of ['zelle','cashapp'])payload.instructions[k]={text:data.get(k+'Text'),url:data.get(k+'Url')};
  const result=await post('fundraisers',payload);
  if(current!==epoch)return;
  info.funds=[result.fund,...info.funds.filter(f=>f.id!==editKey)];
  return overview();
 }
 function breakdown(t){
  return `<div class="pos-stats">${[['Gross',money(t.gross)],['Fees',t.unsettled?'Pending':money(t.fees)],['Refunds',money(t.refunds)],['Net',t.unsettled?'Pending':money(t.net)]]
   .map(([label,value])=>'<div><small>'+label+'</small><strong>'+value+'</strong></div>').join('')}</div>`;
 }
 async function report(){
  const current=epoch;
  $('posReport').textContent='Loading payments…';
  const data=await get('report?'+new URLSearchParams(filters));
  if(current!==epoch)return;
  const sum={gross:0,fees:0,refunds:0,net:0,unsettled:0,pending:0,count:0};
  for(const t of data.totals)for(const key in sum)sum[key]+=Number(t[key]);
  const scope=[info.funds.find(f=>f.id===filters.fundraiser)?.name,filters.from&&'From '+filters.from,filters.to&&'Through '+filters.to].filter(Boolean);
  $('posReport').innerHTML=`${filters.sandbox?sandboxLabel:''}
   ${scope.length?'<small class="report-scope">'+e(scope.join(' · '))+'</small>':''}
   ${breakdown(sum)}
   ${filters.fundraiser&&filters.from&&filters.to?`<details><summary>Cash reconciliation</summary><div class="pos-stack"><small>Includes recorded cash sales and refunds on the selected dates. Adjust for other cash movements.</small><label>Starting cash ($)<input id="posStartingCash" inputmode="decimal" value="0.00"></label><label>Counted cash ($)<input id="posCountedCash" inputmode="decimal"></label><output id="posCashResult" aria-live="polite" data-cash="${Number(data.cash)}"></output></div></details>`:'<small>Select general payments or a fundraiser and both dates to reconcile cash.</small>'}
   ${sum.unsettled?'<p>Fees pending on '+sum.unsettled+' payments. Net proceeds will appear after reconciliation.</p>':''}
   ${sum.pending?'<p>'+sum.pending+' payment or refund actions pending.</p>':''}
   <details><summary>Breakdown by payment method: ${sum.count} collected</summary>
    ${data.totals.map(t=>'<h4>'+names[t.method]+': '+t.count+'</h4>'+breakdown(t)).join('')}
   </details>
   <div class="pos-history">${data.rows.map(row=>`<button type="button" class="pos-line" data-pos="detail" data-id="${row.id}">
     <span><strong>${e(row.title)}</strong><small>${e(dateTimeString(row.created_at))} · ${e(row.operator_name)}${verifyLabel(row)?' · '+e(verifyLabel(row)):''}</small></span>
     <span>${names[row.method]} · ${row.kind}<small class="sale-state sale-${row.status}">${states[row.status]}</small></span><strong>${money(row.amount)}</strong></button>`).join('')||'<p class="portal-empty-state">No payments match these filters.</p>'}</div>
   <div class="pos-line">${filters.page?button('previous','Previous'):''}${data.more?button('next','Next'):''}</div>`;
 }
 async function exportLedger(){
  const current=epoch;
  const file=await get('ledger.csv?'+new URLSearchParams(filters),{csv:true});
  if(current!==epoch)return;
  downloadBlob(file,filters.sandbox?'tmc-practice.csv':'tmc-ledger.csv');
 }
 async function detail(key){
  const current=epoch;
  const row=await get('sales/'+key);
  if(current!==epoch)return;
  sale=row;
  const squareCard=isSquareCard(row),legacyCard=isLegacyCard(row);
  const manual=!squareCard&&!legacyCard&&row.status==='paid';
  const adjustments=[],available=!squareCard||matchingMode(row);
  if(!legacyCard&&available&&(row.status==='paid'||row.status==='partial'))adjustments.push(['refund','Refund '+money(row.amount-row.refunded)]);
  if(!legacyCard&&(row.status==='pending'&&available||row.status==='awaiting_transfer'||manual))adjustments.push(['void',squareCard?'Cancel Square payment':row.status==='awaiting_transfer'?'Cancel transfer checkout':'Void mistaken entry']);
  if(row.status==='paid'&&(row.method!=='card'||!row.items.length))adjustments.push(['correct',row.method==='card'?'Correct category':'Correct category or fee']);
  layout('Payment details',`<div class="pos-stack pos-narrow">
   <pre>${e(receiptText(row))}</pre>
   ${row.restriction?'<p>Donor restriction · '+e(row.restriction)+'</p>':''}
   <p>Operator: ${e(row.operator)}<br>Fee: ${row.fee==null?'Pending':money(row.fee)}<br>
    ${row.payment_ref?'Checkout ref: '+e(row.payment_ref)+'<br>':''}
    Reference: ${e(row.reference||'None')}${row.refundId?'<br>Refund: '+e(row.refundId):''}</p>
   ${['void','pending','awaiting_transfer'].includes(row.status)?'':button('receipt','Share or save receipt')}
   ${legacyCard?'<p><small>Archived card record from a retired provider. Preserved read-only for historical accuracy.</small></p>':''}
   ${squareCard&&row.status!=='void'?(available?button('sync','Reconcile with Square'):'<p>Connect the matching Square environment to reconcile or refund this payment.</p>'):''}
   ${available&&row.retryRefund?button('retry-refund','Retry same refund'):''}
   ${!row.sandbox&&!row.reconciled_at&&['zelle','cashapp'].includes(row.method)&&!['void','pending','awaiting_transfer'].includes(row.status)?button('statement-verify','Mark statement reconciled'):''}
   ${adjustments.map(([key,title])=>`<details><summary>${title}</summary>
    <form class="pos-stack" data-adjust="${key}">
    ${key==='correct'?`<label>Category<select name="kind"><option value="purchase">Purchase</option>
     ${row.items.length?'':'<option value="donation"'+selected(row.kind==='donation')+'>Donation</option>'}</select></label>
     ${row.method==='card'?'':`<label>Actual fee ($)<input inputmode="decimal" name="fee" value="${amt(row.fee)}" required></label>`}`:
    key==='refund'&&manual?`<label class="pos-check"><input type="checkbox" required name="confirmed"> I have returned the money.</label>
     ${row.method==='cash'?'':'<label>Refund reference<input name="reference" maxlength="80" required></label>'}`:
    key==='void'&&(manual||row.status==='awaiting_transfer')?'<p>Use only to cancel an unpaid checkout or reverse an incorrect entry. This does not return money.</p>':'<p>This requests the action from Square.</p>'}
    <label>Reason<input required name="reason" maxlength="300"></label>
    <button type="submit" class="danger">Confirm ${key==='correct'?'correction':key}</button>
    </form></details>`).join('')}
    <h3>Activity</h3>
    ${row.history.map(entry=>`<div><strong>${e(entry.action)}</strong> · ${e(entry.actor)}<small>${e(dateTimeString(entry.recorded_at))}</small>${e(entry.detail)}</div>`).join('')}
  </div>`,button('overview','Back to list'));
 }
 async function adjust(action,data){
  const current=epoch;
  await post('adjust',{id:sale.id,revision:sale.revision,action,reason:data.get('reason'),kind:data.get('kind'),
   fee:data.has('fee')?parseMoney(data.get('fee')):undefined,confirmed:data.has('confirmed'),reference:data.get('reference')});
  if(current===epoch)return detail(sale.id);
 }
 async function recent(){
  const current=epoch;
  const {rows}=await get('recent');
  if(current!==epoch)return;
  layout('Recent transactions',`<div class="pos-stack pos-narrow"><div class="pos-history">${rows.map(row=>`<button type="button" class="pos-line" data-pos="recent-receipt" data-id="${row.id}"><span><strong>${e(row.title)}</strong><small>${e(dateTimeString(row.created_at))} · ${names[row.method]} · ${states[row.status]}${row.sandbox?' · Practice':''}</small></span><strong>${money(row.amount)}</strong></button>`).join('')||'<p class="portal-empty-state">No recent transactions.</p>'}</div>${button('back','Back to register')}</div>`);
 }
 panel.addEventListener('submit',event=>{
  event.preventDefault();
  const form=event.target,data=new FormData(form);
  const current=epoch;
  run(async()=>{
   if(form.id==='posPay')return submitPayment();
   if(form.id==='posEdit')return save(data);
   if(form.id==='posSquareHint')return checkSale('check',data.get('hintId'));
   if(form.id==='posConfirmTransfer'){
    const updated=await post('sales/'+sale.id+'/confirm-transfer',{reference:data.get('reference')});
    if(current===epoch)return showSale(updated);
    return;
   }
   if(form.dataset.adjust)return adjust(form.dataset.adjust,data);
   const {matchEvent,dismissEvent}=form.dataset;
   if(matchEvent||dismissEvent){
    const body={reason:data.get('reason')};
    if(matchEvent)body.saleId=data.get('saleId');
    await post('transfer-events/'+(matchEvent||dismissEvent)+(matchEvent?'/match':'/dismiss'),body);
    return refreshOverview(current);
   }
   if(form.id==='posFilters'){
    filters={fundraiser:data.get('fundraiser'),from:data.get('from'),to:data.get('to'),sandbox:info.preview||data.get('mode')==='test',page:0};
    return report();
   }
  });
 });
 panel.addEventListener('change',({target})=>{
  if(target.id==='posFund'){fund=info.funds.find(f=>f.id===target.value);fresh(attempt||sale?undefined:remembered());}
  if(target.name==='method'&&$('instructions-'+target.value))$('instructions-'+target.value).hidden=!target.checked;
  if(target.name==='restrict')$('posOperators').hidden=!target.checked;
 });
 panel.addEventListener('toggle',({target})=>{
  if(target.id==='posEventsBlock'&&target.open&&$('posEvents')&&!$('posEvents').children.length&&!busy)run(()=>loadEvents());
 },true);
 panel.addEventListener('input',({target})=>{if(target.dataset.donor)cart.donor[target.dataset.donor]=target.type==='checkbox'?target.checked:target.value;if(target.id==='posTendered')change();if(['posStartingCash','posCountedCash'].includes(target.id)){const out=$('posCashResult');try{const expected=parseMoney($('posStartingCash').value)+Number(out.dataset.cash);const counted=parseMoney($('posCountedCash').value);out.textContent='Expected: '+money(expected)+', Difference: '+money(counted-expected);}catch{out.textContent='Enter both cash amounts.';}}});
 panel.addEventListener('keydown',event=>{
  if(!busy&&$('posTotal')&&!event.target.matches('input,select,textarea')&&/^(\d|Backspace|Delete)$/.test(event.key)){
   event.preventDefault();enter(event.key==='Backspace'?'⌫':event.key==='Delete'?'Clear':event.key);
  }
 });
 panel.addEventListener('click',event=>{
  const control=event.target.closest('[data-pos]');
  if(!control||control.disabled)return;
  const {pos:action,index,amount,id,method}=control.dataset;
  if(action==='exit'){navigatePortal('home');return;}
  if(action==='manage'||action==='register'){if(!busy)open(action==='manage'?'fundraisers':'pos');return;}
  if(action==='reload'){open(page);return;}
  run(async()=>{
   const current=epoch;
   switch(action){
    case 'recent':return recent();
    case 'recent-receipt':{const row=await get('sales/'+id);if(current!==epoch)return;sale=row;layout('Receipt',`<div class="pos-stack pos-narrow"><pre>${e(receiptText(row))}</pre>${button('receipt','Share or save receipt')}${button('recent','Back to recent transactions')}</div>`);return;}
    case 'new':return fresh();
    case 'back':sale=null;return register();
    case 'key':return enter(control.textContent);
    case 'preset':cart.custom=Number(amount);return updateTotal();
    case 'purchase':case 'donation':
     if(cart.kind===action)return;
     if(action==='donation'&&items().length&&!window.confirm('Remove the products to record a donation?'))return;
     cart.kind=action;cart.counts={};if(action==='purchase')cart.donor={};return register();
    case 'add':case 'remove':cart.counts[index]=(cart.counts[index]||0)+(action==='add'?1:-1);return updateTotal();
    case 'method':return payment(method);
    case 'cash':$('posTendered').value=amt(Number(amount));return change();
    case 'receipt':return shareReceipt();
    case 'copy-ref':return copyRef(control);
    case 'retry':return submitPayment();
    case 'check':case 'simulate':case 'cancel':return checkSale(action);
    case 'edit':return edit(id);
    case 'delete-product':return control.closest('.pos-product').remove();
    case 'add-product':
     $('posProducts').insertAdjacentHTML('beforeend',productRow());
     $('posProducts').lastElementChild.querySelector('input').focus();return;
    case 'overview':return overview();
    case 'previous':case 'next':filters.page+=action==='next'?1:-1;return report();
    case 'filters':
     $('posFilters').hidden=!$('posFilters').hidden;
     control.setAttribute('aria-expanded',String(!$('posFilters').hidden));return;
    case 'export':return exportLedger();
    case 'detail':return detail(id);
    case 'sync':case 'statement-verify':{
     const verify=action==='statement-verify',saleId=sale.id;
     await post('sales/'+saleId+(verify?'/statement-verify':'/check'),verify?{reason:'Verified against statement'}:{});
     if(current===epoch)return detail(saleId);
     return;
    }
    case 'retry-refund':return adjust('refund',new Map([['reason','Resume refund']]));
    case 'load-events':return loadEvents();
    case 'scan-emails':case 'sync-plaid':
     await post(action==='sync-plaid'?'plaid/sync':'transfer-events/scan',{});
     if(current===epoch)return loadEvents();return;
    case 'reconcile-square':case 'retry-sync':
     await post(action==='retry-sync'?'donation-sync/retry':'reconcile-square',{});
     return refreshOverview(current);
   }
  });
 });
 window.TMCPos={open,close};
 // A cached session can finish route restoration before this deferred script loads.
 const initial=location.pathname.replace(/\/$/,'').slice(1);
 if(overviewLoaded&&$('app').dataset.page==='home'&&['pos','fundraisers'].includes(initial))open(initial);
})();
