'use strict';
function discardResponseBody(response){
 if(response.body)void response.body.cancel().catch(()=>{});
}
function retryAfterSeconds(response,maxSeconds){
 const value=response.headers?.get('retry-after');
 const seconds=value&&/^\d+$/.test(value)?Number(value):Math.ceil((Date.parse(value)-Date.now())/1000);
 return Number.isFinite(seconds)?Math.min(maxSeconds,Math.max(0,seconds)):0;
}
module.exports={discardResponseBody,retryAfterSeconds};
