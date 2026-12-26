'use strict';

// A provider failure (null) can be retried separately from a rejected challenge.
async function verifyTurnstile(request,token,secret,origin,action,timeout){
 try{
  const response=await request('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
   method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({secret,response:token}),
   signal:AbortSignal.timeout(timeout),redirect:'error'
  });
  if(!response.ok){
   await response.body?.cancel();
   return null;
  }
  const result=await response.json();
  return result?.success===true&&result.action===action&&result.hostname===new URL(origin).hostname;
 }catch{return null;}
}
module.exports={verifyTurnstile};
