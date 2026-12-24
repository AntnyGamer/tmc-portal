'use strict';
const {snowflake}=require('./discord-api');

// Discord orders equal-position roles by their snowflake, with older IDs higher.
const validHierarchy=role=>snowflake(role?.id)&&Number.isInteger(role.position)&&role.position>=0;
function compareRoles(a,b){
 return a.position-b.position||(BigInt(a.id)<BigInt(b.id)?1:BigInt(a.id)>BigInt(b.id)?-1:0);
}
function roleEligibility(role,botRole){
 const reason=role.managed?'Managed by Discord or another integration':
  !botRole?'Role hierarchy could not be verified':
  compareRoles(role,botRole)>=0?'At or above the bot’s highest role':'';
 return {eligible:!reason,reason};
}
async function guildRoles(request,config){
 const guild='/guilds/'+config.guild;
 const [roles,bot]=await Promise.all([request(guild+'/roles'),request(guild+'/members/'+config.application)]);
 if(!Array.isArray(roles)||!Array.isArray(bot?.roles)||!roles.every(validHierarchy))throw Error('Discord guild metadata is unavailable.');
 const ids=new Set(roles.map(role=>role.id)),botIds=new Set(bot.roles);
 if(!bot.roles.every(id=>ids.has(id)))throw Error('Discord guild metadata is unavailable.');
 const sorted=roles.filter(role=>role.id!==config.guild).sort((a,b)=>compareRoles(b,a));
 const botRole=sorted.find(role=>botIds.has(role.id));
 // Portal administrators intentionally choose these roles, including their
 // existing Discord permissions. Discord itself enforces assignability.
 return sorted.map(role=>({...role,...roleEligibility(role,botRole)}));
}
async function guildMetadata(request,config){
 const [channels,roles]=await Promise.all([request('/guilds/'+config.guild+'/channels'),guildRoles(request,config)]);
 if(!Array.isArray(channels))throw Error('Discord guild metadata is unavailable.');
 return {channels,roles};
}
module.exports={guildMetadata,guildRoles};
