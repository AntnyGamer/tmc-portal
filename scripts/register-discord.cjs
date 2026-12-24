'use strict';
const {commands}=require('../src/portal/discord');
async function main(){
 const {DISCORD_APPLICATION_ID,DISCORD_GUILD_ID,DISCORD_BOT_TOKEN}=process.env;
 if(!/^\d{17,20}$/.test(DISCORD_APPLICATION_ID||'')||!/^\d{17,20}$/.test(DISCORD_GUILD_ID||'')||!DISCORD_BOT_TOKEN)throw Error('Discord configuration is missing.');
 const url='https://discord.com/api/v10/applications/'+DISCORD_APPLICATION_ID+'/guilds/'+DISCORD_GUILD_ID+'/commands';
 const headers={Authorization:'Bot '+DISCORD_BOT_TOKEN,'Content-Type':'application/json'};
 for(const command of commands){
  const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(command),redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!response.ok)throw Error('Registration failed for '+command.name+': '+response.status);
  console.log('Registered /'+command.name);
 }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
