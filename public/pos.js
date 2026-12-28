'use strict';
(()=>{
 const panel=$('posPanel'),e=escapeHtml;
 const generalId='00000000-0000-4000-8000-000000000001';
 const paymentMethods={cash:'Cash',zelle:'Zelle',cashapp:'Cash App',card:'Card'};
 const names={...paymentMethods,gofundme:'GoFundMe',square:'Square',bank:'Bank'};
 const verificationLabels={
  provider_verified:'Square-verified',
  email_detected:'Email-detected',
  manual:'Confirmed manually'
 };
 const states={paid:'Completed',pending:'Waiting for payment',awaiting_transfer:'Waiting for transfer',partial:'Partially refunded',refund_pending:'Refund pending',refunded:'Refunded',void:'Voided'};
 const bankStates={matched:'Matched',needs_review:'Needs review',reviewed:'Reviewed',ignored:'Ignored'};
 const kindLabels={income:'Income',expense:'Expense',transfer:'Internal transfer'};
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
 const dollars=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
 const money=n=>dollars.format((Number(n)||0)/100);
 const signedMoney=n=>(Number(n)>0?'+':'')+money(n);
 function parseMoney(value){
  const match=/^(\d{1,6})(?:\.(\d{1,2}))?$/.exec(String(value??'').trim());
  if(!match)throw Error('Enter a dollar amount with up to two decimal places.');
  return Number(match[1])*100+Number((match[2]||'').padEnd(2,'0'));
 }
 const amt=n=>(n/100).toFixed(2);
 const selected=ok=>ok?' selected':'',checked=ok=>ok?' checked':'';
 const button=(action,text,style='small-btn',attributes='')=>`<button type="button" data-pos="${action}" class="${style}" ${attributes}>${text}</button>`;
 const get=(path,opts)=>api('/api/pos/'+path,{timeoutMs:30000,...opts});
 const post=(path,data)=>apiJson('/api/pos/'+path,'POST',data,{timeoutMs:30000});
 const canManage=()=>canDo('fundraisers');
 const matchingMode=row=>info?.status?.cardMode===(row.sandbox?'sandbox':'live')||info?.cardMode===(row.sandbox?'sandbox':'live');
 const isSquareCard=row=>row.method==='card'&&row.provider==='square';
 const isLegacyCard=row=>row.method==='card'&&row.provider!=='square';
 const verifyLabel=row=>{
  if(isLegacyCard(row))return 'Archived card record';
  if(row.verification&&verificationLabels[row.verification]){
   const label=row.verification==='provider_verified'&&row.method!=='card'?'Bank-verified':verificationLabels[row.verification];
   return label+(row.reconciled_at?' · Reconciled':'');
  }
  if(row.status==='paid'&&row.method==='cash')return 'Confirmed manually';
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
  history.replaceState?.(null,'',location.pathname);
  return {saleId,callback:payload};
 }
 let epoch=0,page='',tab='overview',busy=false,timer=null,info,fin,fund,cart,sale,bankTx,lastBankRows=[],filters,editKey,attempt,practiceMode=false,summarySelections=new Map();
 let bankSyncing=false;
 function updateBankSyncButtons(){
  for(const button of panel.querySelectorAll('[data-pos="sync-plaid"]')){button.disabled=bankSyncing;button.textContent=bankSyncing?'Syncing bank…':'Sync bank';}
 }
 async function syncBank(){
  if(bankSyncing)return;
  const current=epoch,body=panel.querySelector('.pos-body');
  bankSyncing=true;updateBankSyncButtons();
  try{
   await post('plaid/sync',{});
   if(current===epoch&&body===panel.querySelector('.pos-body')&&!busy){
    const data=await get('financials');
    if(current===epoch&&body===panel.querySelector('.pos-body')&&!busy){applyFinancials(data);await renderWorkspace();}
   }
  }catch(error){if(current===epoch&&$('posError'))$('posError').textContent=error.message||'Bank sync failed.';}
  finally{bankSyncing=false;updateBankSyncButtons();}
 }
 const storageKey=()=>'tmc-register-id-'+state.personId;
 function remember(key){
  try{if(key)sessionStorage.setItem(storageKey(),key);else sessionStorage.removeItem(storageKey());}catch{}
 }
 function remembered(){try{return sessionStorage.getItem(storageKey());}catch{return null;}}
 function close(){
  epoch++;clearTimeout(timer);page='';tab='overview';busy=false;
  info=fin=fund=cart=sale=bankTx=filters=editKey=attempt=null;lastBankRows=[];practiceMode=false;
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
 function layout(title,html,tools='',preservePosition=false){
  const register=page==='pos';
  panel.innerHTML=`<header class="pos-heading">
   ${register?button('exit',icon('back'),'text-btn','aria-label="Return to portal" title="Return to portal"'):''}<h2 id="posTitle" tabindex="-1">${e(title)}</h2>${tools}
  </header><p id="posError" role="alert" class="error" tabindex="-1"></p>
  <div class="pos-body">${html}</div>`;
  updateBankSyncButtons();
  if(!preservePosition){
   $('posTitle').focus({preventScroll:true});
   window.scrollTo?.({top:0,behavior:'instant'});
  }
 }
 const registerTools=()=>canManage()?button('manage',icon('manage'),'small-btn','aria-label="Open Financials" title="Open Financials"'):'';
 function open(target){
  if(!authenticated()||(!canManage()&&(target!=='pos'||!canDo('register'))))return;
  if(page===target&&busy)return;
  const incoming=target==='pos'?readSquareCallback():null;
  close();
  page=target==='pos'?'pos':'financials';
  tab=target==='fundraisers'?'fundraisers':'overview';
  showPortalPage(panel,target==='pos'?'pos':target);
  layout(target==='pos'?'Register':target==='fundraisers'?'Fundraisers':'Financials','<p role="status" data-pos-loading>Loading…</p>',target==='pos'?registerTools():'');
  run(async()=>{
   const current=epoch;
   if(page!=='pos'){
    const data=await get('financials');
    if(current!==epoch)return;
    applyFinancials(data);
    filters={source:data.bank.includedCount?'bank':'register',fundraiser:'',from:data.period.from,to:data.period.to,kind:'',sandbox:data.status.preview,page:0};
    return renderWorkspace();
   }
   const data=await get('register');
   if(current!==epoch)return;
   info=data;practiceMode=Boolean(info.preview);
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
 function applyFinancials(data){
  fin=data;
  info={funds:data.funds,operators:data.operators,cardMode:data.status.cardMode,gmailMode:data.status.gmailMode,
   plaidMode:data.status.plaidMode,gofundmeEnabled:data.status.gofundmeEnabled,preview:data.status.preview,
   donationSync:data.register.donationSync,reviews:data.reviews};
 }
 async function reloadFinancials(current,params='',preservePosition=false){
  const data=await get('financials'+params);
  if(current!==epoch)return;
  applyFinancials(data);
  return renderWorkspace(preservePosition);
 }
 function fresh(recoverId){
  clearTimeout(timer);remember(recoverId);attempt=sale=null;
  cart={id:recoverId||crypto.randomUUID(),kind:'donation',custom:0,counts:{},method:null,tendered:0,donor:{}};
  register();
 }
 const items=()=>Object.entries(cart.counts).filter(([,qty])=>qty).map(([i,quantity])=>({index:Number(i),quantity}));
 const total=()=>items().reduce((sum,p)=>sum+fund.products[p.index].price*p.quantity,cart.custom);
 const sandboxLabel='<p class="pos-test">Practice mode: No real payment</p>';
 function register(preservePayment=false){
  const manage=registerTools()+(fund&&!info.preview?button('toggle-practice','Practice: '+(practiceMode?'On':'Off'),'small-btn','aria-pressed="'+practiceMode+'"'):'');
  if(!fund){
   layout('Register','<div class="pos-stack"><p class="portal-empty-state">Register unavailable</p><div class="pos-line">'+button('reload','Refresh')+button('recent','Recent payments')+'</div></div>',manage);
   return;
  }
  const paymentOptions=preservePayment?panel.querySelector('.pos-pay'):null;
  paymentOptions?.remove();
  const donation=cart.kind==='donation',contactLabel=donation?'Donor':'Customer';
  const products=fund.products.map((p,i)=>p.soldOut?`<div class="pos-line"><span>${e(p.name)}: ${money(p.price)}</span><small>Sold out</small></div>`:`<div class="pos-line"><span>${e(p.name)}: ${money(p.price)}</span>
   ${button('remove','−','small-btn',`data-index="${i}" aria-label="Remove ${e(p.name)}"`)}
   <output id="qty${i}">${cart.counts[i]||0}</output>
   ${button('add','+','small-btn',`data-index="${i}" aria-label="Add ${e(p.name)}"`)}</div>`).join('');
  layout('Register',`${practiceMode?sandboxLabel:''}
   <div class="pos-register">
    <div class="pos-stack">
     ${info.funds.length>1?'<label>Fundraiser<select id="posFund">'+info.funds.map(f=>`<option value="${f.id}"${selected(f===fund)}>${e(f.id===generalId?'General (no fundraiser)':f.name)}</option>`).join('')+'</select></label>':''}
     <div class="pos-segments" role="group" aria-label="Payment type">${['donation','purchase'].map(k=>button(k,k==='donation'?'Donation':'Purchase','small-btn','aria-pressed="'+(k===cart.kind)+'"')).join('')}</div>
     ${products&&cart.kind==='purchase'?'<details class="pos-products" open><summary>Products</summary>'+products+'</details>':''}
     <div class="pos-total"><output id="posTotal" aria-live="polite"></output><span id="posBreakdown"></span></div>
     <div class="pos-presets">${fund.presets.map(n=>button('preset',money(n),'small-btn','data-amount="'+n+'"')).join('')}</div>
     <details class="pos-products"><summary>${contactLabel} details (optional)</summary><div class="pos-stack">${[['first','First name','text',100],['last','Last name','text',100],['email','Email','email',254],['phone','Phone number','tel',50],...(donation?[['date','Donation date','date',10],['restriction','Accepted restriction (if any)','text',120]]:[])].map(([key,label,type,max])=>'<label>'+label+'<input data-donor="'+key+'" type="'+type+'" maxlength="'+max+'" value="'+e(cart.donor[key]||'')+'"></label>').join('')}<div class="pos-contact-options"><label class="pos-check"><input type="checkbox" data-donor="contact"${cart.donor.contact?' checked':''}> May contact ${contactLabel.toLowerCase()}</label>${donation&&info.acknowledgments?'<label class="pos-check"><input type="checkbox" data-donor="acknowledge"'+(cart.donor.acknowledge!==false?' checked':'')+'> Email tax acknowledgment (no goods/services received)</label>':''}</div></div></details>
    </div>
    <div class="pos-stack">
     <div class="pos-keys" role="group" aria-label="Enter amount in cents">${['1','2','3','4','5','6','7','8','9','Clear','0','⌫'].map(k=>button('key',k,'small-btn',k==='⌫'?'aria-label="Backspace"':'')).join('')}</div>
     <div class="pos-pay">${fund.methods.map(k=>button('method',icon(k)+names[k]+(k==='card'&&info.cardMode==='sandbox'?' · Test':''),'primary','data-method="'+k+'"')).join('')}</div>
     ${fund.methods.length?'':'<p>No payment methods enabled. Ask a manager to update settings.</p>'}
     ${button('recent','Recent payments')}
    </div>
   </div>`,manage,preservePayment);
  if(paymentOptions)panel.querySelector('.pos-pay')?.replaceWith(paymentOptions);
  updateTotal();
 }
 function updateTotal(){
  const amount=total(),count=items().reduce((n,p)=>n+p.quantity,0);
  $('posTotal').textContent=money(amount);
  $('posBreakdown').textContent=count?count+' item'+(count===1?'':'s')+' + '+money(cart.custom)+' custom':'Tap a preset or enter cents';
  for(const control of panel.querySelectorAll('[data-method]'))control.disabled=!amount||amount>99999999||(control.dataset.method==='card'&&(amount<100||practiceMode&&info.cardMode==='live'));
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
  if(method==='card'){
   if(practiceMode&&info.cardMode==='live')throw Error('Practice card payments require Square Sandbox.');
   layout('Card',`<div class="pos-stack pos-narrow">${practiceMode||info.cardMode==='sandbox'?sandboxLabel:''}
    <div class="pos-total"><span>${e(fund.name)} · ${cart.kind}</span><strong>${money(amount)}</strong></div>
    ${button('card-flow','Tap to Pay','primary','data-flow="tap"')}
    ${button('card-flow','QR code','primary','data-flow="qr"')}
    ${button('back',icon('back')+'Back')}</div>`);
   return;
  }
  if(!practiceMode&&(method==='zelle'||method==='cashapp'))return submitPayment({awaitTransfer:true});
  const sample=practiceMode&&instructions?await post('practice-qr',{method,amount,practice:true}):null;
  if(current!==epoch)return;
  const qr=sample?.qr||instructions?.qr;
  const suggestions=[...new Set([amount,...[500,1000,2000,5000,10000].map(n=>Math.ceil(amount/n)*n)])].filter(n=>n<=99999999).slice(0,4);
  layout(names[method],`<form id="posPay" class="pos-stack pos-narrow">
    ${practiceMode?sandboxLabel:''}
    <div class="pos-total"><span>${e(fund.name)} · ${cart.kind}</span><strong>${money(amount)}</strong></div>
    ${method==='cash'?`<label>Cash received ($)<input id="posTendered" inputmode="decimal" value="${amt(amount)}" required></label>
      <div class="pos-presets">${suggestions.map(n=>button('cash',n===amount?'Exact':money(n),'small-btn','data-amount="'+n+'"')).join('')}</div>
      <output id="posChange" aria-live="polite"></output>`:
    instructions?`${qr?`<img class="pos-qr" alt="${names[method]} practice QR code" src="${e(qr)}">`:''}
     ${sample?`<p class="pos-instructions">Practice ID: <strong>${e(sample.reference)}</strong></p>`:''}
     <label>Practice confirmation ID<input id="posReference" autocomplete="off" required maxlength="80" minlength="3"></label>`:
    ''}
    <button class="primary" id="posConfirm" type="submit">${practiceMode?'Record practice payment':'Confirm cash received'}</button>
    ${button('back',icon('back')+'Back')}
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
   if(!navigator.onLine)throw Error('Reconnect to record this payment. Keep this tab open.');
   attempt={
    id:cart.id,cardMode:info.cardMode,cardFlow:cart.method==='card'?cart.cardFlow:undefined,fundraiser:fund.id,version:fund.version,kind:cart.kind,items:items(),custom:cart.custom,
    amount:total(),method:cart.method,confirmed:!extra.awaitTransfer,awaitTransfer:extra.awaitTransfer===true,
    tendered:cart.method==='cash'?parseMoney($('posTendered').value):undefined,
    reference:$('posReference')?.value.trim(),practice:practiceMode,donor:{...cart.donor,acknowledge:cart.kind==='donation'&&info.acknowledgments&&!practiceMode&&(cart.method!=='card'||info.cardMode==='live')&&cart.donor.acknowledge!==false&&Boolean(cart.donor.email?.trim())&&cart.donor.contact===true}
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
   }else layout('Payment unconfirmed','<p>Keep this checkout open and check again before collecting payment twice.</p>'+button('retry','Check status','primary'));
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
 const manualVerifyForm=({title,id,label,name,min,max,submit})=>`<details><summary>${title}</summary>
  <form id="${id}" class="pos-stack">
   <label>${label}<input name="${name}" autocomplete="off" required minlength="${min}" maxlength="${max}"></label>
   <button type="submit" class="small-btn">${submit}</button>
  </form>
 </details>`;
 function schedulePoll(row){
  clearTimeout(timer);
  const autoTransfer=row.status==='awaiting_transfer'&&(row.gmailMode==='configured'||(row.method==='zelle'&&row.plaidMode==='configured'));
  if(autoTransfer)timer=setTimeout(()=>run(pollSale),4500);
  else if(row.status==='pending'&&isSquareCard(row)&&row.cardFlow==='qr'&&(row.transfer||row.processing)&&!row.cancelRequested)
   timer=setTimeout(()=>run(pollQr),4500);
  else if(row.status==='pending'&&isSquareCard(row)&&row.cardFlow!=='qr'&&!row.sandbox&&row.processing)
   timer=setTimeout(()=>run(()=>checkSale('check')),3500);
 }
 function showSale(row){
  schedulePoll(row);sale=row;remember(row.id);
  fund=info.funds.find(f=>f.id===row.fundraiser)||info.funds[0];
  const pending=row.status==='pending',awaiting=row.status==='awaiting_transfer';
  let actions='';
  if(pending&&isSquareCard(row)){
   const platform=detectMobile();
   const appHref=platform==='ios'?safeAppUrl(row.handoff?.iosUrl,'ios'):platform==='android'?safeAppUrl(row.handoff?.androidUrl,'android'):null;
   if(row.cardFlow==='qr'){
    const t=row.transfer||{},payUrl=safeAppUrl(t.url,'https');
    actions=`${t.qr&&!row.processing?`<img class="pos-qr" alt="Square card payment QR code" src="${e(t.qr)}">`:''}
     ${payUrl&&!row.processing?`<a class="small-btn" href="${e(payUrl)}" target="_blank" rel="noopener noreferrer">Open card checkout (${money(row.amount)})</a>`:''}
     <p role="status">${row.cancelRequested?'Cancellation requested. Check status before collecting again.':row.processing?'Processing in Square. Do not collect again.':t.qr?'Waiting to detect payment.':'Preparing QR code.'}</p>
     ${button('check','Check now','primary')}
     ${button('cancel',row.cancelRequested?'Retry cancellation':'Cancel checkout')}`;
   }else if(row.sandbox){
    actions=`<p role="status">Square Sandbox test payment.</p>
     ${button('simulate','Complete test payment','primary')}
     ${button('check','Check status')}
     ${button('cancel','Cancel payment')}`;
   }else{
    actions=`<p role="status">${row.processing?'Processing in Square. Do not collect again.':row.declined?'Payment did not go through. Try again or cancel.':row.errorCode&&/cancel/i.test(row.errorCode)?'Square checkout canceled. Try again or cancel.':appHref?'Tap below to open Square Tap to Pay.':'Open this checkout on a phone with Square Tap to Pay.'}</p>
     ${appHref?`<a class="primary" href="${e(appHref)}">Open Square Tap to Pay</a>`:''}
     ${button('check','Check Square status')}
     ${manualVerifyForm({title:'Verify by Square ID',id:'posSquareHint',label:'Square payment or order ID',name:'hintId',min:8,max:192,submit:'Verify with Square'})}
     ${button('cancel','Cancel payment')}`;
   }
  }else if(awaiting){
   const t=row.transfer||{},payUrl=safeAppUrl(t.url,'https');
   const watching=row.gmailMode==='configured'||(row.method==='zelle'&&row.plaidMode==='configured');
   actions=`${t.qr?`<img class="pos-qr" alt="${names[row.method]} QR code" src="${e(t.qr)}">`:''}
    ${payUrl&&row.method==='cashapp'?`<a class="small-btn" href="${e(payUrl)}" target="_blank" rel="noopener noreferrer">Open Cash App (${money(row.amount)})</a>`:''}
    <p role="status">${watching?'Waiting to detect payment…':'Confirm below once payment is received.'}</p>
    ${button('check',watching?'Check now':'Refresh status','primary')}
    <details><summary>Confirm manually</summary>
     <form id="posConfirmTransfer" class="pos-stack">
      <label>${names[row.method]} confirmation ID (optional)<input name="reference" autocomplete="off" maxlength="80"></label>
      <button type="submit" class="small-btn">Confirm ${names[row.method]} received</button>
     </form>
    </details>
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
 async function pollQr(){
  const current=epoch,id=sale.id;
  try{
   const latest=await post('sales/'+id+'/check',{poll:true});
   if(current!==epoch||sale.id!==id)return;
   if(latest.status!==sale.status||latest.revision!==sale.revision||latest.processing!==sale.processing)return showSale(latest);
   sale=latest;schedulePoll(latest);
  }catch(error){if(current===epoch&&sale.id===id)schedulePoll(sale);throw error;}
 }
 async function pollSale(){
  const current=epoch;
  if(!sale||sale.status!=='awaiting_transfer')return;
  const latest=await get('sales/'+sale.id);
  if(current!==epoch)return;
  if(latest.status!=='awaiting_transfer')return showSale(latest);
  sale=latest;schedulePoll(latest);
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
   if(current===epoch&&sale.status==='pending'){
    const latest=await get('sales/'+sale.id).catch(()=>null);
    if(current===epoch){
     const fallback=latest||{...sale,processing:false};
     showSale(action==='cancel'&&fallback.status==='pending'&&fallback.cardFlow==='qr'?{...fallback,cancelRequested:true,transfer:null}:fallback);
    }
   }
   throw error;
  }
  if(current!==epoch)return;
  if(action==='check'&&result.status==='awaiting_transfer'){sale=result;schedulePoll(result);return;}
  showSale(result);
 }

 // --- Unified Financials & Fundraisers Workspace ---

 function workspaceTabs(){
  const count=fin.review.totalCount;
  const tabs=[
   ['overview','Overview'],
   ['transactions','Transactions'],
   ['review','Review'+(count?` <span class="fin-badge">${count}</span>`:'')],
   ['fundraisers','Fundraisers']
  ];
  return `<div class="pos-segments fin-tabs" role="tablist" aria-label="Financial views">${tabs.map(([id,label])=>
   `<button type="button" role="tab" data-pos="tab" data-tab="${id}" class="small-btn" aria-selected="${tab===id}" aria-pressed="${tab===id}">${label}</button>`).join('')}</div>`;
 }
 function accountChooser(accounts,pinned){
  if(!accounts.length)return '<small>No checking accounts loaded yet. Click Sync bank to refresh.</small>';
  return `<div class="pos-stack">${accounts.map(a=>`<div class="pos-line fin-account-row">
    <div>
     <strong>${e(a.label)}${a.mask?' · ••••'+e(a.mask):''}</strong>
     <small>${e(a.subtype||'checking')}${a.is_business_hint?' · <span class="fin-hint">Suggested: Business</span>':''}${a.included&&a.available_cents!==null?' · Available '+money(a.available_cents):''}</small>
    </div>
    ${pinned?'<small>Managed by server</small>':button('toggle-account',a.included?'Included':'Include',a.included?'small-btn fin-included':'primary',`data-account="${e(a.account_id)}" data-included="${!a.included}"`)}
   </div>`).join('')}</div>`;
 }
 const monthLabel=key=>{
  const [y,m]=key.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US',{month:'short',year:'numeric',timeZone:'UTC'}).format(new Date(Date.UTC(y,m-1,1)));
 };
 function periodOptions(periods,selectedYear){
  const keys=Object.keys(periods).sort().reverse();
  const annual=keys.filter(k=>!/^\d{4}-\d{2}$/.test(k));
  const monthly=keys.filter(k=>/^\d{4}-\d{2}$/.test(k));
  const years=[...new Set([
   ...monthly.map(k=>k.slice(0,4)),
   ...annual.map(k=>k.match(/(\d{4})/)?.[1]).filter(Boolean)
  ])].sort().reverse();
  const year=years.includes(selectedYear)?selectedYear:(years[0]||'');
  const matching=keys.filter(k=>!year||k.startsWith(year)||k.endsWith(year)||k.includes(year));
  return {years,year,periods:matching.length?matching:keys};
 }
 function summaryTotalsHtml(periodData){
  if(!periodData)return '<small>No activity for this period.</small>';
  return `<div class="fin-summary-totals">${Object.entries(periodData).map(([label,value])=>`<div class="pos-line"><span>${e(label)}</span><strong>${money(value)}</strong></div>`).join('')}</div>`;
 }
 function financialReviews(reviews=[]){
  if(!reviews.length)return '';
  const count=reviews.reduce((total,r)=>total+(r.unavailable?1:r.report?.count||0),0);
  const entries=reviews.map(({source,checked_at,unavailable,report})=>{
   const stamp=checked_at?': '+dateTimeString(checked_at):'';
   if(unavailable)return '<section class="fin-summary-source"><h4>'+e(source)+'</h4><p>Unavailable. '+(report?.configError?e(report.configError):'Check connection and headers.')+'</p></section>';
   const saved=summarySelections.get(source)||{};
   const {years,year,periods}=periodOptions(report.periods||{},saved.year);
   const activePeriod=periods.includes(saved.period)?saved.period:(periods[0]||'');
   if(year||activePeriod)summarySelections.set(source,{year,period:activePeriod});
   const thresholds=(report.registration||[]).map(item=>'<p>Register gifts through FY ending '+e(item.end)+': '+money(item.gross)+
    (item.excess?'. Check NJ registration now (est. '+e(item.excess)+').':'. Approaching $10,000 threshold.')+'</p>').join('');
   const issues=report.issues.map(note=>'<li>'+e(note)+'</li>').join('');
   const deposits=(report.unlinkedDeposits||[]).map(t=>`<button type="button" class="pos-line fin-tx-row" data-pos="bank-detail" data-id="${e(t.id)}"><span><strong>${e(t.label||'Unlinked bank deposit')}</strong><small>${e(t.day)} · ${e(t.account||'Bank account')}${t.mask?' ••••'+e(t.mask):''} · ${e(t.category||t.method||'Deposit')}</small>${t.note?`<small>${e(t.note)}</small>`:''}</span><strong class="fin-in">${money(t.amount)}</strong></button>`).join('');
   const xpress=report.xpressClosing?`<div class="pos-sync-alert"><small>Historical ledger is read-only. Check the corresponding transfer in the current Transactions tab: ${e(report.xpressClosing.row)} · ${e(report.xpressClosing.day)} · ${money(report.xpressClosing.amount)}.</small></div>`:'';
   const picker=periods.length
    ?`<div class="fin-period-picker">
      ${years.length>1?`<label>Year<select data-summary-year="${e(source)}">${years.map(y=>`<option value="${e(y)}"${selected(y===year)}>${e(y)}</option>`).join('')}</select></label>`:''}
      <label>Period<select data-summary-period="${e(source)}">${periods.map(p=>`<option value="${e(p)}"${selected(p===activePeriod)}>${e(/^\d{4}-\d{2}$/.test(p)?monthLabel(p):p)}</option>`).join('')}</select></label>
     </div>
     <div data-summary-body="${e(source)}">${summaryTotalsHtml(report.periods[activePeriod])}</div>`
    :'<small>No periods recorded yet.</small>';
   return '<section class="fin-summary-source"><div class="fin-summary-head"><h4>'+e(source)+'</h4><small>Checked'+e(stamp)+'</small></div>'+
    (report.fundraising?'<p>Current '+money(report.fundraising.money_added)+' · Xpress '+money(report.fundraising.money_from_og_account)+'</p>':'')+
    (source!=='Register'?'<small>'+report.linked+' register links'+(report.manual?' · '+report.manual+' manual gifts excluded':'')+'</small>':'')+
    thresholds+
    (issues?'<details><summary>'+report.count+' to check</summary><ul>'+issues+'</ul>'+deposits+xpress+
     (report.count>report.issues.length?'<small>First 50 shown</small>':'')+'</details>':'')+
    picker+'</section>';
  });
  return '<details class="fin-summaries" open><summary>Monthly & annual summaries'+(count?': '+count+' to check':'')+'</summary>'+
   '<div class="pos-stack">'+entries.join('')+'</div></details>';
 }
 function bankRowHtml(t){
  const cls=t.amount>0?'fin-in':'fin-out';
  return `<button type="button" class="pos-line fin-tx-row" data-pos="bank-detail" data-id="${e(t.id)}">
   <span><strong>${e(t.label)}</strong><small>${e(t.tx_date)} · ${e(t.category)}${t.fundraiser_name?' · '+e(t.fundraiser_name):''}${t.pending?' · Pending':''}</small></span>
   <span class="fin-tx-meta"><span class="fin-source">Bank</span><small class="sale-state fin-state-${t.review_state}">${bankStates[t.review_state]||e(t.review_state)}</small></span>
   <strong class="${cls}">${signedMoney(t.amount)}</strong>
  </button>`;
 }
 function regRowHtml(row){
  return `<button type="button" class="pos-line fin-tx-row" data-pos="detail" data-id="${row.id}">
   <span><strong>${e(row.title)}</strong><small>${e(dateTimeString(row.paid_at||row.created_at))} · ${names[row.method]||e(row.method)} · ${row.kind}${verifyLabel(row)?' · '+e(verifyLabel(row)):''}</small></span>
   <span class="fin-tx-meta"><span class="fin-source fin-source-reg">Register</span><small class="sale-state sale-${row.status}">${states[row.status]||e(row.status)}</small></span>
   <strong>${money(row.amount)}</strong>
  </button>`;
 }
 function renderOverview(){
  const b=fin.bank,r=fin.register,st=fin.status;
  const reviewCount=fin.review.totalCount;
  const ledger=fin.reviews?.find(row=>row.source==='Current ledger');
  const raised=ledger?.report?.fundraising;
  const ledgerStatus=!st.ledgerConfigured?'Ledger not connected':!ledger?'Awaiting ledger sync':
   ledger.unavailable?'Ledger unavailable':Date.now()-Date.parse(ledger.checked_at)>45*60_000?'Ledger out of date':
   raised?'Verified proceeds · '+money(raised.total_raised):'Fundraising total unavailable';
  const syncFailed=r.donationSync?.failed||0,syncPending=r.donationSync?.pending||0;
  const acctPrompt=b.needsAccountSelection
   ?`<section class="fin-callout"><h3>Choose TMC’s bank account</h3><p>Fulton Bank returned ${b.accounts.length} checking accounts. Select which account(s) belong to The Moral Coalition before showing balances or transactions.</p>${accountChooser(b.accounts,b.pinnedAccount)}</section>`:'';
  const bankCard=b.includedCount
   ?`<div class="fin-cards">
     <div class="fin-card fin-card-primary"><small>Bank balance (available)</small><strong>${b.totalAvailable===null?'—':money(b.totalAvailable)}</strong><small>${b.totalCurrent!==null?'Current '+money(b.totalCurrent):''}${b.lastSyncedAt?' · Updated: '+e(dateTimeString(b.lastSyncedAt)):''}</small></div>
     <div class="fin-card"><small>Bank money in (30 days)</small><strong class="fin-in">${money(b.summary.income)}</strong><small>Posted deposits${b.summary.transfers?' excludes '+b.summary.transfers+' transfer'+(b.summary.transfers===1?'':'s'):''}</small></div>
     <div class="fin-card"><small>Bank money out (30 days)</small><strong class="fin-out">${money(b.summary.expenses)}</strong><small>Posted expenses & fees</small></div>
    </div>`
   :b.configured?'':`<div class="fin-card"><small>Bank balance</small><strong>Not connected</strong><small>Connect Fulton Bank (Plaid) to view live balances and expenses.</small></div>`;
  const reviewBanner=reviewCount
   ?`<div class="pos-sync-alert"><span><strong>${reviewCount}</strong> item${reviewCount===1?'':'s'} need review</span>${button('goto-review','Review now','primary')}</div>`:'';
  const recent=[
   ...b.recentTransactions.map(t=>({sort:t.tx_date+'T12:00:00Z',html:bankRowHtml(t)})),
   ...r.recentSales.map(s=>({sort:s.paid_at||s.created_at,html:regRowHtml(s)}))
  ].sort((a,b)=>String(b.sort).localeCompare(String(a.sort))).slice(0,6);
  return `<div class="pos-stack">
   ${st.preview?sandboxLabel:''}
   ${acctPrompt}
   ${bankCard}
   ${reviewBanner}
   ${st.preview?'':'<small>'+e(ledgerStatus)+'</small>'}
   <section class="pos-report-block">
    <div class="pos-line"><h3>Register & donations</h3>${button('goto-reg-tx','View all')}</div>
    <div class="pos-stats">
     <div><small>Collected (30d)</small><strong>${money(r.summary.gross)}</strong></div>
     <div><small>Fees</small><strong>${r.summary.unsettled?'Pending':money(r.summary.fees)}</strong></div>
     <div><small>Refunds</small><strong>${money(r.summary.refunds)}</strong></div>
     <div><small>Net</small><strong>${r.summary.unsettled?'Pending':money(r.summary.net)}</strong></div>
    </div>
    ${syncPending||syncFailed?`<div class="pos-sync-alert"><small>Donation sheet sync: ${syncPending} pending${syncFailed?' · '+syncFailed+' failed':''}</small>${syncFailed?button('retry-sync','Retry sync'):''}</div>`:''}
   </section>
   <section class="pos-report-block">
    <div class="pos-line"><h3>Recent activity</h3>${button('goto-tx','All transactions')}</div>
    <div class="pos-history">${recent.map(x=>x.html).join('')||'<p class="portal-empty-state">No activity recorded yet.</p>'}</div>
   </section>
   <details class="fin-more"><summary>More tools & reports</summary>
    <div class="pos-stack">
     <div class="fin-actions">
      ${st.plaidMode==='configured'?button('sync-plaid','Sync bank'):''}
      ${st.gmailMode==='configured'?button('scan-emails','Check emails'):''}
      ${st.cardMode!=='disabled'?button('reconcile-square','Reconcile Square'):''}
      ${button('export','Export register CSV')}
      <a class="small-btn" href="/donations" data-portal-action="donations">Open donation spreadsheet</a>
     </div>
     ${b.configured&&b.accounts.length?`<div><h4>Fulton Bank accounts</h4>${accountChooser(b.accounts,b.pinnedAccount)}</div>`:''}
     ${financialReviews(fin.reviews)}
    </div>
   </details>
  </div>`;
 }
 function renderTransactions(){
  const filtering=!!(filters.fundraiser||filters.from||filters.to||filters.kind||filters.sandbox&&!fin.status.preview);
  return `<div class="pos-stack">
   ${fin.status.preview?sandboxLabel:''}
   <section class="pos-report-block">
    <div class="pos-line fin-tx-toolbar">
     <div class="pos-segments fin-source-switch" role="group" aria-label="Transaction source">
      ${button('tx-source','Bank','small-btn',`data-source="bank" aria-pressed="${filters.source==='bank'}"`)}
      ${button('tx-source','Register','small-btn',`data-source="register" aria-pressed="${filters.source==='register'}"`)}
     </div>
     <div class="fin-toolbar-btns">
      ${button('filters',icon('filter'),'small-btn','aria-expanded="'+filtering+'" aria-controls="posFilters" aria-label="Filter transactions" title="Filter transactions"')}
      ${filters.source==='register'?button('export',icon('export'),'small-btn','aria-label="Download ledger CSV" title="Download ledger CSV"'):''}
     </div>
    </div>
    <form class="pos-filters" id="posFilters"${filtering?'':' hidden'}>
     <label>Fundraiser<select name="fundraiser"><option value="">All fundraisers</option>
     ${info.funds.map(f=>'<option value="'+f.id+'"'+selected(f.id===filters.fundraiser)+'>'+e(f.id===generalId?'General (no fundraiser)':f.name)+'</option>').join('')}</select></label>
     <label>From<input type="date" name="from" value="${filters.from}"></label>
     <label>Through<input type="date" name="to" value="${filters.to}"></label>
     ${filters.source==='bank'
      ?`<label>Type<select name="kind"><option value="">All</option>${Object.entries(kindLabels).map(([k,v])=>`<option value="${k}"${selected(filters.kind===k)}>${v}</option>`).join('')}</select></label>`
      :(fin.status.preview?'':`<label>Records<select name="mode"><option value="live">Real</option><option value="test"${selected(filters.sandbox)}>Practice</option></select></label>`)}
     <button class="primary" type="submit">Apply</button>
    </form>
    <div id="posReport" aria-live="polite"></div>
   </section>
  </div>`;
 }
 function renderFundraiserOptions(selectedId){
  return `<option value="">Unassigned</option>`+info.funds.map(f=>`<option value="${f.id}"${selected(f.id===selectedId)}>${e(f.id===generalId?'General (no fundraiser)':f.name)}</option>`).join('');
 }
 function renderReview(){
  const {bankItems,emailItems,pendingActions,openSales}=fin.review;
  const syncFailed=fin.register.donationSync?.failed||0;
  const unresolved=(fin.reviews||[]).filter(r=>r.unavailable||r.report?.count);
  if(!bankItems.length&&!emailItems.length&&!pendingActions.length&&!syncFailed&&!unresolved.length){
   return '<div class="pos-report-block"><p class="portal-empty-state">All caught up — nothing needs review.</p></div>';
  }
  const bankHtml=bankItems.map(t=>{
   const matches=t.kind==='income'&&!t.matched_sale&&t.amount>0&&['zelle','bank','cashapp'].includes(t.method)
    ?openSales.filter(s=>s.amount===t.amount&&(!t.payment_ref||t.payment_ref===s.payment_ref)&&(t.method==='bank'||s.method===t.method)):[];
   return `<div class="pos-event-card">
    <div class="pos-line"><strong>${e(t.label)}</strong><strong class="fin-in">${signedMoney(t.amount)}</strong></div>
    <small>${e(t.tx_date)} · ${e(t.account_label)}${t.account_mask?' ••••'+e(t.account_mask):''}${t.payment_ref?' · Ref: '+e(t.payment_ref):''}</small>
    ${t.review_note?`<small>${e(t.review_note)}</small>`:''}
    ${matches.length?`<form class="pos-stack" data-bank-link="${e(t.id)}">
     <label>Match register payment<select name="saleId" required>${matches.map(s=>`<option value="${e(s.id)}">${e(s.title)} · ${money(s.amount)} · ${states[s.status]||s.status}${s.payment_ref?' · '+e(s.payment_ref):''}</option>`).join('')}</select></label>
     <button type="submit" class="primary small-btn">Link deposit</button>
    </form>`:''}
    <form class="fin-review-row" data-bank-review="${e(t.id)}">
     <select name="fundraiser" aria-label="Fundraiser">${renderFundraiserOptions(t.fundraiser)}</select>
     <input name="note" maxlength="300" placeholder="Optional note">
     <button type="submit" class="small-btn">Mark reviewed</button>
    </form>
   </div>`;
  }).join('');
  const emailHtml=emailItems.map(ev=>{
   const matches=ev.amount&&['zelle','cashapp'].includes(ev.method)?openSales.filter(s=>s.status==='awaiting_transfer'&&s.method===ev.method&&s.amount===ev.amount&&(!ev.payment_ref||s.payment_ref===ev.payment_ref)):[];
   return `<div class="pos-event-card">
    <div class="pos-line"><strong>${names[ev.method]||e(ev.method)} email${ev.amount?': '+money(ev.amount):''}</strong><small>${ev.match_state==='conflict'?'Needs check':'Unmatched'}</small></div>
    <small>${e(dateTimeString(ev.received_at))}${ev.payment_ref?' · Ref: '+e(ev.payment_ref):''}${ev.provider_tx_id?' · ID: '+e(ev.provider_tx_id):''}</small>
    <small>${e(ev.match_reason)}</small>
    ${matches.length?`<form class="pos-stack" data-match-event="${e(ev.id)}">
     <label>Match open checkout<select name="saleId" required>${matches.map(s=>`<option value="${e(s.id)}">${e(s.title)} · ${money(s.amount)} · ${e(s.payment_ref||'')}</option>`).join('')}</select></label>
     <input name="reason" maxlength="300" value="Matched from payment notification" required aria-label="Match note">
     <button type="submit" class="primary small-btn">Match payment</button>
    </form>`:''}
    <form class="fin-review-row" data-dismiss-event="${e(ev.id)}">
     <input name="reason" maxlength="300" placeholder="Optional note" aria-label="Optional review note">
     <button type="submit" class="small-btn">Mark reviewed</button>
    </form>
   </div>`;
  }).join('');
  const pendingHtml=pendingActions.map(s=>`<button type="button" class="pos-line fin-tx-row" data-pos="detail" data-id="${s.id}">
   <span><strong>${e(s.title)}</strong><small>${names[s.method]||e(s.method)} · ${e(dateTimeString(s.created_at))}</small></span>
   <small class="sale-state sale-${s.status}">${states[s.status]||e(s.status)}</small>
   <strong>${money(s.amount)}</strong>
  </button>`).join('');
  return `<div class="pos-stack">
   <div class="fin-actions">
    ${fin.status.plaidMode==='configured'?button('sync-plaid','Sync bank'):''}
    ${fin.status.gmailMode==='configured'?button('scan-emails','Check emails'):''}
    ${fin.status.cardMode!=='disabled'?button('reconcile-square','Reconcile Square'):''}
   </div>
   ${syncFailed?`<div class="pos-sync-alert"><span><strong>${syncFailed}</strong> donation sheet update${syncFailed===1?'':'s'} failed</span>${button('retry-sync','Retry sync','primary')}</div>`:''}
   ${financialReviews(unresolved)}
   ${bankItems.length?`<section class="pos-report-block"><h3>Bank transactions (${bankItems.length})</h3><div class="pos-stack">${bankHtml}</div></section>`:''}
   ${emailItems.length?`<section class="pos-report-block"><h3>Payment emails (${emailItems.length})</h3><div class="pos-stack">${emailHtml}</div></section>`:''}
   ${pendingActions.length?`<section class="pos-report-block"><h3>Open checkouts & refunds (${pendingActions.length})</h3><div class="pos-history">${pendingHtml}</div></section>`:''}
  </div>`;
 }
 function renderFundraisers(){
  const stats=new Map((fin.fundraiserStats||[]).map(s=>[s.id,s]));
  const customFunds=info.funds.filter(f=>f.id!==generalId);
  const general=info.funds.find(f=>f.id===generalId);
  const card=f=>{
   const st=stats.get(f.id)||{raised:0,expenses:0,fees:0,net:0,count:0};
   return `<article class="fin-fund-card">
    <div class="pos-line">
     <div><h3>${e(f.name)}</h3><small>${f.active?'Open':'Closed'} · ${f.config.methods.map(k=>names[k]).join(', ')}</small></div>
     ${button('edit',icon('edit'),'small-btn','aria-label="Edit '+e(f.name)+'" title="Edit" data-id="'+f.id+'"')}
    </div>
    <div class="pos-stats fin-fund-stats">
     <div><small>Raised</small><strong>${money(st.raised)}</strong></div>
     <div><small>Expenses</small><strong>${money(st.expenses)}</strong></div>
     <div><small>Net</small><strong>${money(st.net)}</strong></div>
     <div><small>Payments</small><strong>${st.count}</strong></div>
    </div>
    <div class="fin-actions">${button('fund-tx','Transactions','small-btn',`data-id="${f.id}"`)}${f.active?button('register','Take payment','small-btn'):''}</div>
   </article>`;
  };
  return `<div class="pos-stack">
   ${fin.status.preview?sandboxLabel:''}
   <div class="pos-line"><h3>Active & past fundraisers</h3>${button('edit',icon('plus')+'New fundraiser','primary')}</div>
   ${customFunds.length?`<div class="fin-fund-grid">${customFunds.map(card).join('')}</div>`:'<div class="pos-report-block"><p class="portal-empty-state">No fundraisers yet.</p></div>'}
   ${general?`<section class="pos-report-block"><div class="pos-line"><div><strong>Default register settings</strong><small>${general.config.methods.map(k=>names[k]).join(', ')}</small></div>${button('edit',icon('edit'),'small-btn','aria-label="Edit register settings" title="Edit register settings" data-id="'+general.id+'"')}</div></section>`:''}
  </div>`;
 }
 function renderWorkspace(preservePosition=false){
  const scrollY=window.scrollY;
  const moreOpen=preservePosition&&panel.querySelector('.fin-more')?.open;
  const summariesOpen=preservePosition&&panel.querySelector('.fin-summaries')?.open;
  const reviewForms=()=>panel.querySelectorAll('form[data-bank-review],form[data-bank-link],form[data-match-event],form[data-dismiss-event]');
  const draftKey=form=>JSON.stringify(Object.entries(form.dataset));
  const drafts=new Map([...reviewForms()].map(form=>[draftKey(form),[...new FormData(form)]]));
  const title=tab==='fundraisers'?'Fundraisers':'Financials';
  const body=tab==='transactions'?renderTransactions():tab==='review'?renderReview():tab==='fundraisers'?renderFundraisers():renderOverview();
  layout(title,`${workspaceTabs()}${body}`,button('register',icon('register')+'Open register','primary'),preservePosition);
  if(moreOpen&&panel.querySelector('.fin-more'))panel.querySelector('.fin-more').open=true;
  if(summariesOpen&&panel.querySelector('.fin-summaries'))panel.querySelector('.fin-summaries').open=true;
  if(preservePosition)window.scrollTo?.({top:scrollY,behavior:'instant'});
  for(const form of reviewForms())for(const [name,value] of drafts.get(draftKey(form))||[]){
   const field=form.elements.namedItem(name);
   if(field&&(field.tagName!=='SELECT'||[...field.options].some(option=>option.value===value)))field.value=value;
  }
  if(tab==='transactions')return loadTransactions();
 }
 async function loadTransactions(){
  const target=$('posReport');
  if(!target)return;
  const current=epoch;
  if(filters.source==='bank'){
   if(!fin.bank.includedCount){
    target.innerHTML='<p class="portal-empty-state">'+(fin.bank.configured?'Choose TMC’s bank account on Overview to view bank transactions.':'Connect Fulton Bank (Plaid) to view bank transactions.')+'</p>';
    return;
   }
   target.textContent='Loading bank transactions…';
   const q=new URLSearchParams({from:filters.from||'',to:filters.to||'',fundraiser:filters.fundraiser||'',kind:filters.kind||'',page:filters.page||0});
   const data=await get('bank-transactions?'+q);
   if(current!==epoch||!$('posReport'))return;
   lastBankRows=data.rows||[];
   $('posReport').innerHTML=`<div class="pos-stats">
     <div><small>Money in</small><strong class="fin-in">${money(data.summary.income)}</strong></div>
     <div><small>Money out</small><strong class="fin-out">${money(data.summary.expenses)}</strong></div>
     <div><small>Net change</small><strong>${signedMoney(data.summary.net)}</strong></div>
     <div><small>Transfers</small><strong>${data.summary.transfers}</strong></div>
    </div>
    <div class="pos-history">${data.rows.map(bankRowHtml).join('')||'<p class="portal-empty-state">No bank transactions match these filters.</p>'}</div>
    <div class="pos-line">${filters.page?button('previous','Previous'):''}${data.more?button('next','Next'):''}</div>`;
   return;
  }
  return report();
 }
 async function showBankDetail(txId){
  const current=epoch;
  const all=[...(fin.bank.recentTransactions||[]),...(fin.review.bankItems||[]),...lastBankRows];
  let row=all.find(x=>x.id===txId);
  if(!row){
   const data=await get('bank-transactions?page=0');
   if(current!==epoch)return;
   row=data.rows.find(x=>x.id===txId);
  }
  if(!row)throw Error('Transaction not found. Refresh and try again.');
  bankTx=row;
  const matches=row.kind==='income'&&!row.pending&&row.amount>0&&!row.matched_sale&&['zelle','bank','cashapp'].includes(row.method)
   ?(fin.review.openSales||[]).filter(s=>s.amount===row.amount&&(!row.payment_ref||row.payment_ref===s.payment_ref)&&(row.method==='bank'||s.method===row.method)):[];
  layout('Bank transaction',`<div class="pos-stack pos-narrow">
   <div class="pos-total"><span>${e(row.label)} · ${e(row.tx_date)}</span><strong class="${row.amount>0?'fin-in':'fin-out'}">${signedMoney(row.amount)}</strong></div>
   <small>${e(row.account_label)}${row.account_mask?' ••••'+e(row.account_mask):''} · ${e(row.category)} · ${bankStates[row.review_state]||e(row.review_state)}${row.pending?' · Pending':''}${row.payment_ref?' · Ref: '+e(row.payment_ref):''}</small>
   ${row.matched_sale?`<div class="pos-sync-alert"><small>Linked to a register payment</small>${button('detail','View payment','small-btn',`data-id="${e(row.matched_sale)}"`)}</div>`:''}
   ${matches.length?`<form class="pos-stack" data-bank-link="${e(row.id)}">
    <label>Link to register payment<select name="saleId" required>${matches.map(s=>`<option value="${e(s.id)}">${e(s.title)} · ${money(s.amount)} · ${states[s.status]||s.status}</option>`).join('')}</select></label>
    <button type="submit" class="primary">Link deposit</button>
   </form>`:''}
   <form id="posBankEdit" class="pos-stack">
    <label>Type<select name="kind">${Object.entries(kindLabels).map(([k,v])=>`<option value="${k}"${selected(row.kind===k)}>${v}</option>`).join('')}</select></label>
    <label>Fundraiser<select name="fundraiser">${renderFundraiserOptions(row.fundraiser)}</select></label>
    <label>Note<input name="note" maxlength="300" value="${e(row.review_note||'')}"></label>
    <div class="pos-line">${button('bank-ignore','Ignore')}<button type="submit" class="primary">Save & mark reviewed</button></div>
   </form>
  </div>`,button('overview','Back'));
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
   <label>${general?'Name':'Fundraiser name'}<input name="name" ${general?'readonly':''} required maxlength="90" value="${e(record?.name)}"></label>
   ${general?'<input type="hidden" name="active" value="true">':'<label class="pos-check"><input type="checkbox" name="active"'+checked(record?.active??true)+'> Open for payments</label>'}
   <label>Quick-amount buttons ($)<input name="presets" value="${data.presets.map(n=>n/100).join(', ')}" placeholder="5, 10, 20, 50"></label>
   <fieldset class="pos-stack"><legend>Payment methods</legend>
    ${Object.entries(paymentMethods).map(([k,name])=>`<label class="pos-check"><input type="checkbox" name="method" value="${k}"${checked(data.methods.includes(k))}${general&&k==='cash'?' disabled':''}> ${name}${k==='card'&&info.cardMode==='disabled'?' <small>(Square not connected)</small>':''}</label>`).join('')}
   </fieldset>
   <details${data.products.length?' open':''}><summary>Products (${data.products.length})</summary>
    <div id="posProducts">${data.products.map(productRow).join('')}</div>${button('add-product','Add product')}</details>
   <details><summary>Payment links & QR codes</summary>
    <div class="pos-stack">
     <small>Built-in Cash App and Zelle QR codes are displayed automatically.</small>
     ${['zelle','cashapp'].map(k=>`<div class="pos-stack" id="instructions-${k}"${data.methods.includes(k)?'':' hidden'}>
      <label>${names[k]} note (optional)<textarea maxlength="300" name="${k}Text">${e(data.instructions[k]?.text)}</textarea></label>
      <label>${names[k]} link (optional)<input name="${k}Url" type="url" maxlength="350" placeholder="https://" value="${e(data.instructions[k]?.url)}"></label></div>`).join('')}
    </div>
   </details>
   <details ${general?'hidden':''}><summary>Limit register access</summary>
    <label class="pos-check"><input type="checkbox" name="restrict"${checked(data.operators.length)}> Only selected operators</label>
    <div id="posOperators"${data.operators.length?'':' hidden'}>${operators||'<p>No register operators assigned.</p>'}</div>
   </details>
   <div class="pos-line">${button('overview','Cancel')}<button type="submit" class="primary">${general?'Save settings':'Save fundraiser'}</button></div>
  </form>`);
 }
 async function save(data){
  const current=epoch;
  const prices=data.getAll('price');
  const presets=data.get('presets').trim();
  const operators=data.has('restrict')?data.getAll('operator'):[];
  if(data.has('restrict')&&!operators.length)throw Error('Choose at least one operator or turn off the limit.');
  const payload={id:editKey,version:info.funds.find(f=>f.id===editKey)?.version||0,name:data.get('name'),active:data.has('active'),operators,
   presets:presets?presets.split(',').map(parseMoney):[],methods:editKey===generalId?['cash',...data.getAll('method')]:data.getAll('method'),
   products:data.getAll('product').map((name,index)=>({name,price:parseMoney(prices[index]),soldOut:$('posProducts').children[index].querySelector('[name="soldOut"]').checked})),instructions:{}};
  for(const k of ['zelle','cashapp'])payload.instructions[k]={text:data.get(k+'Text'),url:data.get(k+'Url')};
  await post('fundraisers',payload);
  if(current!==epoch)return;
  tab='fundraisers';
  return reloadFinancials(current);
 }
 function breakdown(t){
  return `<div class="pos-stats">${[['Collected',money(t.gross)],['Fees',t.unsettled?'Pending':money(t.fees)],['Refunds',money(t.refunds)],['Net',t.unsettled?'Pending':money(t.net)]]
   .map(([label,value])=>'<div><small>'+label+'</small><strong>'+value+'</strong></div>').join('')}</div>`;
 }
 async function report(){
  const current=epoch;
  $('posReport').textContent='Loading payments…';
  const q=new URLSearchParams({fundraiser:filters.fundraiser||'',from:filters.from||'',to:filters.to||'',sandbox:String(Boolean(filters.sandbox)),page:filters.page||0});
  const data=await get('report?'+q);
  if(current!==epoch||!$('posReport'))return;
  const sum={gross:0,fees:0,refunds:0,net:0,unsettled:0,pending:0,count:0};
  for(const t of data.totals)for(const key in sum)sum[key]+=Number(t[key]);
  $('posReport').innerHTML=`${filters.sandbox?sandboxLabel:''}
   ${breakdown(sum)}
   ${filters.fundraiser&&filters.from&&filters.to?`<details><summary>Cash drawer count</summary><div class="pos-stack"><label>Starting cash ($)<input id="posStartingCash" inputmode="decimal" value="0.00"></label><label>Counted cash ($)<input id="posCountedCash" inputmode="decimal"></label><output id="posCashResult" aria-live="polite" data-cash="${Number(data.cash)}"></output></div></details>`:''}
   <details><summary>By payment method (${sum.count})</summary>
    ${data.totals.map(t=>'<h4>'+names[t.method]+': '+t.count+'</h4>'+breakdown(t)).join('')}
   </details>
   <div class="pos-history">${data.rows.map(regRowHtml).join('')||'<p class="portal-empty-state">No payments match these filters.</p>'}</div>
   <div class="pos-line">${filters.page?button('previous','Previous'):''}${data.more?button('next','Next'):''}</div>`;
 }
 async function exportLedger(){
  const current=epoch;
  const q=new URLSearchParams({fundraiser:filters.fundraiser||'',from:filters.from||'',to:filters.to||'',sandbox:String(Boolean(filters.sandbox))});
  const file=await get('ledger.csv?'+q,{csv:true});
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
   ${row.contactDetails?`<details><summary>${row.kind==='donation'?'Donor':'Customer'} details</summary>${[['Name',[row.contactDetails.first,row.contactDetails.last].filter(Boolean).join(' ')],['Email',row.contactDetails.email],['Phone',row.contactDetails.phone],['Contact permission',row.contactDetails.contact?'Yes':'No']].filter(([,value])=>value).map(([label,value])=>`<div>${label}: ${e(value)}</div>`).join('')}</details>`:''}
   ${row.restriction?'<p>Donor restriction: '+e(row.restriction)+'</p>':''}
   <p>Operator: ${e(row.operator)}<br>Fee: ${row.fee==null?'Pending':money(row.fee)}<br>
    ${row.payment_ref?'Reference: '+e(row.payment_ref)+'<br>':''}
    Processor ID: ${e(row.reference||'None')}${row.refundId?'<br>Refund: '+e(row.refundId):''}</p>
   ${['void','pending','awaiting_transfer'].includes(row.status)?'':button('receipt','Share or save receipt')}
   ${legacyCard?'<p><small>Archived card record from a retired provider (read-only).</small></p>':''}
   ${squareCard&&row.status!=='void'?(available?button('sync','Reconcile with Square'):'<p>Connect matching Square mode to reconcile or refund.</p>'):''}
   ${available&&row.retryRefund?button('retry-refund','Retry same refund'):''}
   ${!row.sandbox&&!row.reconciled_at&&['zelle','cashapp'].includes(row.method)&&!['void','pending','awaiting_transfer'].includes(row.status)?button('statement-verify','Mark reconciled with bank'):''}
   ${adjustments.map(([key,title])=>`<details><summary>${title}</summary>
    <form class="pos-stack" data-adjust="${key}">
    ${key==='correct'?`<label>Category<select name="kind"><option value="purchase">Purchase</option>
     ${row.items.length?'':'<option value="donation"'+selected(row.kind==='donation')+'>Donation</option>'}</select></label>
     ${row.method==='card'?'':`<label>Actual fee ($)<input inputmode="decimal" name="fee" value="${amt(row.fee)}" required></label>`}`:
    key==='refund'&&manual?`<label class="pos-check"><input type="checkbox" required name="confirmed"> Money has been returned.</label>
     ${row.method==='cash'?'':'<label>Refund reference<input name="reference" maxlength="80" required></label>'}`:
    key==='void'&&(manual||row.status==='awaiting_transfer')?'<p>Reverses this entry without returning money.</p>':'<p>Sends this request to Square.</p>'}
    <label>Reason<input required name="reason" maxlength="300"></label>
    <button type="submit" class="danger">Confirm ${key==='correct'?'correction':key}</button>
    </form></details>`).join('')}
   <details><summary>Activity history (${row.history.length})</summary>
    ${row.history.map(entry=>`<div><strong>${e(entry.action)}</strong> · ${e(entry.actor)}<small>${e(dateTimeString(entry.recorded_at))}</small>${e(entry.detail)}</div>`).join('')}
   </details>
  </div>`,button('overview','Back'));
 }
 async function adjust(action,data){
  const current=epoch;
  await post('adjust',{id:sale.id,revision:sale.revision,action,reason:data.get('reason'),kind:data.get('kind'),
   fee:data.has('fee')?parseMoney(data.get('fee')):undefined,confirmed:data.has('confirmed'),reference:data.get('reference')});
  if(current!==epoch)return;
  return detail(sale.id);
 }
 async function recent(){
  const current=epoch;
  const {rows}=await get('recent?practice='+practiceMode);
  if(current!==epoch)return;
  layout('Recent payments',`<div class="pos-stack pos-narrow"><div class="pos-history">${rows.map(row=>`<button type="button" class="pos-line" data-pos="recent-receipt" data-id="${row.id}"><span><strong>${e(row.title)}</strong><small>${e(dateTimeString(row.paid_at||row.created_at))} · ${names[row.method]} · ${states[row.status]}${row.sandbox?' · Practice':''}</small></span><strong>${money(row.amount)}</strong></button>`).join('')||'<p class="portal-empty-state">No recent payments.</p>'}</div>${button('back','Back to register')}</div>`);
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
   if(form.dataset.bankLink){
    await post('bank-transactions/'+encodeURIComponent(form.dataset.bankLink),{action:'link',saleId:data.get('saleId')});
    return reloadFinancials(current);
   }
   if(form.dataset.bankReview){
    await post('bank-transactions/'+encodeURIComponent(form.dataset.bankReview),{action:'update',fundraiser:data.get('fundraiser')||null,note:data.get('note')||''});
    return reloadFinancials(current);
   }
   if(form.id==='posBankEdit'){
    await post('bank-transactions/'+encodeURIComponent(bankTx.id),{action:'update',kind:data.get('kind'),fundraiser:data.get('fundraiser')||null,note:data.get('note')||''});
    return reloadFinancials(current);
   }
   const {matchEvent,dismissEvent}=form.dataset;
   if(matchEvent||dismissEvent){
    const body={reason:data.get('reason')};
    if(matchEvent)body.saleId=data.get('saleId');
    await post('transfer-events/'+(matchEvent||dismissEvent)+(matchEvent?'/match':'/dismiss'),body);
    return reloadFinancials(current);
   }
   if(form.id==='posFilters'){
    filters={...filters,fundraiser:data.get('fundraiser'),from:data.get('from'),to:data.get('to'),
     kind:data.get('kind')||'',sandbox:fin.status.preview||data.get('mode')==='test',page:0};
    return loadTransactions();
   }
  });
 });
 panel.addEventListener('change',({target})=>{
  if(target.id==='posFund'){fund=info.funds.find(f=>f.id===target.value);fresh(attempt||sale?undefined:remembered());}
  if(target.name==='method'&&$('instructions-'+target.value))$('instructions-'+target.value).hidden=!target.checked;
  if(target.name==='restrict')$('posOperators').hidden=!target.checked;
  if(target.dataset.summaryYear||target.dataset.summaryPeriod){
   const source=target.dataset.summaryYear||target.dataset.summaryPeriod;
   const review=(fin?.reviews||[]).find(r=>r.source===source);
   if(!review?.report?.periods)return;
   const saved=summarySelections.get(source)||{};
   if(target.dataset.summaryYear){
    const {year,periods}=periodOptions(review.report.periods,target.value);
    const activePeriod=periods[0]||'';
    summarySelections.set(source,{year,period:activePeriod});
    const periodSelect=[...panel.querySelectorAll('[data-summary-period]')].find(el=>el.dataset.summaryPeriod===source);
    if(periodSelect)periodSelect.innerHTML=periods.map(p=>`<option value="${e(p)}"${selected(p===activePeriod)}>${e(/^\d{4}-\d{2}$/.test(p)?monthLabel(p):p)}</option>`).join('');
    const body=[...panel.querySelectorAll('[data-summary-body]')].find(el=>el.dataset.summaryBody===source);
    if(body)body.innerHTML=summaryTotalsHtml(review.report.periods[activePeriod]);
   }else{
    summarySelections.set(source,{...saved,period:target.value});
    const body=[...panel.querySelectorAll('[data-summary-body]')].find(el=>el.dataset.summaryBody===source);
    if(body)body.innerHTML=summaryTotalsHtml(review.report.periods[target.value]);
   }
  }
 });
 panel.addEventListener('input',({target})=>{
  if(target.dataset.donor)cart.donor[target.dataset.donor]=target.type==='checkbox'?target.checked:target.value;
  if(target.id==='posTendered')change();
  if(['posStartingCash','posCountedCash'].includes(target.id)){
   const out=$('posCashResult');
   try{
    const expected=parseMoney($('posStartingCash').value)+Number(out.dataset.cash);
    const counted=parseMoney($('posCountedCash').value);
    out.textContent='Expected: '+money(expected)+', Difference: '+money(counted-expected);
   }catch{out.textContent='Enter both cash amounts.';}
  }
 });
 panel.addEventListener('keydown',event=>{
  if(!busy&&$('posTotal')&&!event.target.matches('input,select,textarea')&&/^(\d|Backspace|Delete)$/.test(event.key)){
   event.preventDefault();enter(event.key==='Backspace'?'⌫':event.key==='Delete'?'Clear':event.key);
  }
 });
 panel.addEventListener('click',event=>{
  const control=event.target.closest('[data-pos]');
  if(!control||control.disabled)return;
  const {pos:action,index,amount,id,method}=control.dataset;
  if(action==='sync-plaid'){void syncBank();return;}
  if(action==='exit'){if(history.length>1&&document.referrer&&new URL(document.referrer).origin===location.origin)history.back();else navigatePortal('home');return;}
  if(action==='manage'||action==='register'){if(!busy)open(action==='manage'?'financials':'pos');return;}
  if(action==='reload'){open(page==='pos'?'pos':tab==='fundraisers'?'fundraisers':'financials');return;}
  run(async()=>{
   const current=epoch;
   switch(action){
    case 'tab':tab=control.dataset.tab;return renderWorkspace();
    case 'goto-review':tab='review';return renderWorkspace();
    case 'goto-tx':tab='transactions';filters.fundraiser='';filters.page=0;return renderWorkspace();
    case 'goto-reg-tx':tab='transactions';filters.source='register';filters.fundraiser='';filters.page=0;return renderWorkspace();
    case 'fund-tx':tab='transactions';filters.source=fin.bank.includedCount&&!fin.status.preview?'bank':'register';filters.fundraiser=id;filters.from=filters.to=filters.kind='';filters.page=0;return renderWorkspace();
    case 'tx-source':filters.source=control.dataset.source;filters.kind='';filters.page=0;return renderWorkspace(true);
    case 'recent':return recent();
    case 'recent-receipt':{const row=await get('sales/'+id);if(current!==epoch)return;sale=row;layout('Receipt',`<div class="pos-stack pos-narrow"><pre>${e(receiptText(row))}</pre>${button('receipt','Share or save receipt')}${button('recent','Back to recent payments')}</div>`);return;}
    case 'new':return fresh();
    case 'back':sale=null;return register();
    case 'key':return enter(control.textContent);
    case 'preset':cart.custom=Number(amount);return updateTotal();
    case 'purchase':case 'donation':
     if(cart.kind===action)return;
     if(action==='donation'&&items().length&&!window.confirm('Remove the products to record a donation?'))return;
     cart.kind=action;cart.counts={};if(action==='purchase'){delete cart.donor.date;delete cart.donor.restriction;delete cart.donor.acknowledge;}return register(true);
    case 'add':case 'remove':cart.counts[index]=(cart.counts[index]||0)+(action==='add'?1:-1);return updateTotal();
    case 'method':return payment(method);
    case 'toggle-practice':{
     practiceMode=!practiceMode;
     control.textContent='Practice: '+(practiceMode?'On':'Off');
     control.setAttribute('aria-pressed',String(practiceMode));
     const body=panel.querySelector('.pos-body'),label=body?.querySelector('.pos-test');
     if(practiceMode&&!label)body?.insertAdjacentHTML('afterbegin',sandboxLabel);
     else if(!practiceMode)label?.remove();
     return updateTotal();
    }
    case 'card-flow':cart.cardFlow=control.dataset.flow;return submitPayment();
    case 'cash':$('posTendered').value=amt(Number(amount));return change();
    case 'receipt':return shareReceipt();
    case 'retry':return submitPayment();
    case 'check':case 'simulate':case 'cancel':return checkSale(action);
    case 'edit':return edit(id);
    case 'delete-product':return control.closest('.pos-product').remove();
    case 'add-product':
     $('posProducts').insertAdjacentHTML('beforeend',productRow());
     $('posProducts').lastElementChild.querySelector('input').focus();return;
    case 'overview':return renderWorkspace();
    case 'previous':case 'next':filters.page+=action==='next'?1:-1;return loadTransactions();
    case 'filters':
     $('posFilters').hidden=!$('posFilters').hidden;
     control.setAttribute('aria-expanded',String(!$('posFilters').hidden));return;
    case 'export':return exportLedger();
    case 'detail':return detail(id);
    case 'bank-detail':return showBankDetail(id);
    case 'bank-ignore':
     await post('bank-transactions/'+encodeURIComponent(bankTx.id),{action:'ignore',note:'Ignored'});
     return reloadFinancials(current);
    case 'toggle-account':{
     const acct=control.dataset.account,include=control.dataset.included==='true';
     if(!window.confirm(include?'Include this bank account in Financials?':'Exclude this bank account from Financials?'))return;
     await post('plaid/accounts/'+encodeURIComponent(acct),{included:include});
     if(current!==epoch)return;
     await reloadFinancials(current,'',true);
     if(include&&current===epoch){
      await post('plaid/sync',{});
      if(current===epoch)await reloadFinancials(current,'',true);
     }
     return;
    }
    case 'sync':case 'statement-verify':{
     const verify=action==='statement-verify',saleId=sale.id;
     await post('sales/'+saleId+(verify?'/statement-verify':'/check'),verify?{reason:'Verified against bank statement'}:{});
     if(current===epoch)return detail(saleId);
     return;
    }
    case 'retry-refund':return adjust('refund',new Map([['reason','Resume refund']]));
    case 'reconcile-square':{
     const control=panel.querySelector('[data-pos="reconcile-square"]');
     if(control){control.disabled=true;control.textContent='Reconciling…';}
     try{
      const result=await post('reconcile-square',{});
      if(current!==epoch)return;
      await reloadFinancials(current);
      if(current!==epoch)return;
      const status=document.createElement('p');status.setAttribute('role','status');
      status.textContent=`Square: ${result.checked} checked, ${result.updated} updated, ${result.errors} failed.`;
      panel.querySelector('[data-pos="reconcile-square"]')?.parentElement.after(status);
     }finally{if(control?.isConnected){control.disabled=false;control.textContent='Reconcile Square';}}
     return;
    }
    case 'scan-emails':case 'retry-sync':
     await post(action==='scan-emails'?'transfer-events/scan':'donation-sync/retry',{});
     return reloadFinancials(current);
   }
  });
 });
 window.TMCPos={open,close};
 const initial=location.pathname.replace(/\/$/,'').slice(1);
 if(overviewLoaded&&$('app').dataset.page==='home'&&['pos','financials','fundraisers'].includes(initial))open(initial);
})();
