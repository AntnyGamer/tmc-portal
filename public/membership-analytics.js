'use strict';

const receiptTag=document.querySelector('meta[name="website-analytics-receipt"]');
if(receiptTag){
 const receipt=receiptTag.content;
 receiptTag.remove();
 fetch('https://www.themoralcoalition.org/analytics/verification',{
  method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},
  body:JSON.stringify({receipt}),keepalive:true,referrerPolicy:'no-referrer'
 }).catch(()=>{});
}
