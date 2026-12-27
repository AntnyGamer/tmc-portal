'use strict';
const apiOrigin='https://discord.com/api/v10';
const snowflake=value=>typeof value==='string'&&/^[1-9]\d{16,19}$/.test(value);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const retryDelay=(response,body)=>{
 const values=[response.headers.get('retry-after'),body?.retry_after].filter(value=>value!==null&&value!==undefined&&value!=='').map(Number).filter(value=>Number.isFinite(value)&&value>=0);
 return values.length?Math.ceil(Math.max(...values)*1000):null;
};
// A conservative cooldown shared across routes avoids retry storms after global or bucket limits.
function discordRequest(config,fetcher=fetch,{clock=Date.now,wait=sleep,cooldowns={}}={}){
 return async(path,{method='GET',body,authorization='Bot '+config.token,missingCode,maxWait=1000,timeout=5000}={})=>{
  const deadline=clock()+maxWait,scope=authorization?.startsWith('Bot ')?'bot':authorization?'oauth':'webhook';
  for(let attempt=0;;attempt++){
   let remaining;
   while((remaining=(cooldowns[scope]||0)-clock())>0){
    if(clock()+remaining>deadline)throw Object.assign(Error('Discord rate limited.'),{status:429,retryAfter:remaining});
    await wait(remaining);
   }
   const response=await fetcher(apiOrigin+path,{method,headers:{...(authorization?{Authorization:authorization}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},body:body!==undefined?JSON.stringify(body):undefined,redirect:'error',signal:AbortSignal.timeout(timeout)});
   if(response.ok)return response.status===204?null:response.json();
   const error=await response.json().catch(()=>null),discordCode=Number.isInteger(error?.code)?error.code:undefined;
   if(response.status===404&&missingCode!==undefined&&discordCode===missingCode)return null;
   const retryAfter=response.status===429?retryDelay(response,error):null;
   if(response.status===429){
    // No automatic retry without Discord's timing; bound both attempts and total waiting time.
    cooldowns[scope]=Math.max(cooldowns[scope]||0,clock()+(retryAfter??60_000));
    if(retryAfter!==null&&attempt<2&&cooldowns[scope]<=deadline)continue;
   }
   throw Object.assign(Error('Discord request failed.'),{status:response.status,discordCode,retryAfter});
  }
 };
}
async function syncCommands(config,commands,request=discordRequest(config)){
 if(!snowflake(config.application)||!snowflake(config.guild)||!config.token)throw Error('Discord configuration is missing.');
 const path='/applications/'+config.application+'/guilds/'+config.guild+'/commands';
 const existing=await request(path+'?with_localizations=true',{maxWait:30000,timeout:15000});
 if(!Array.isArray(existing))throw Error('Discord returned invalid command data.');
 const names=new Set(commands.map(command=>command.name));
 // Bulk registration is destructive for unrelated commands. Never overwrite an unknown command.
 if(existing.some(command=>command.type!==1||!names.has(command.name)))throw Object.assign(Error('Unmanaged guild commands exist; review them before bulk registration.'),{code:'unmanaged_commands'});
 const current=new Map(existing.map(command=>[command.name,command]));
 if(existing.length===commands.length&&commands.every(command=>{
  const old=current.get(command.name);
  return old?.description===command.description&&(!old.options||old.options.length===0);
 }))return {changed:false,count:commands.length};
 const next=commands.map(command=>{
  const old=current.get(command.name);
  if(!old)return command;
  const preserved={};
  for(const key of ['id','default_member_permissions','nsfw','name_localizations','description_localizations'])if(old[key]!==undefined)preserved[key]=old[key];
  return {...command,...preserved};
 });
 const registered=await request(path,{method:'PUT',body:next,maxWait:30000,timeout:15000});
 if(!Array.isArray(registered)||registered.length!==commands.length||commands.some(command=>!registered.some(item=>item.type===1&&item.name===command.name&&item.description===command.description)))throw Error('Discord did not confirm all commands.');
 return {changed:true,count:commands.length};
}
module.exports={discordRequest,syncCommands,snowflake};
