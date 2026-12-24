'use strict';
const {commands}=require('../src/portal/discord');
const {syncCommands}=require('../src/portal/discord-api');
async function main(){
 const {DISCORD_APPLICATION_ID:application,DISCORD_GUILD_ID:guild,DISCORD_BOT_TOKEN:token}=process.env;
 const result=await syncCommands({application,guild,token},commands);
 console.log(result.changed?'Synchronized':'Already registered',result.count,'guild commands.');
}
main().catch(error=>{console.error(error.message,error.status||'',error.discordCode||'');process.exitCode=1;});
