'use strict';

const receiptTag=document.querySelector('meta[name="website-analytics-receipt"]');
if(receiptTag){
 const frame=document.createElement('iframe');
 frame.name='website-analytics-confirmation';
 frame.title='Membership analytics confirmation';
 frame.hidden=true;
 frame.referrerPolicy='no-referrer';
 const form=document.createElement('form');
 form.method='POST';
 form.action='https://www.themoralcoalition.org/analytics/verification';
 form.target=frame.name;
 form.hidden=true;
 const receipt=document.createElement('input');
 receipt.type='hidden';
 receipt.name='receipt';
 receipt.value=receiptTag.content;
 receiptTag.remove();
 form.append(receipt);
 document.body.append(frame,form);
 form.submit();
 form.remove();
}
