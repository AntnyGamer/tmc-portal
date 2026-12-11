'use strict';
window.addEventListener('message',event=>{
 if(event.source===parent&&event.origin===location.origin&&event.data?.kind==='campaign-preview'&&typeof event.data.html==='string'){
  document.querySelector('iframe').srcdoc=event.data.html;
 }
});
