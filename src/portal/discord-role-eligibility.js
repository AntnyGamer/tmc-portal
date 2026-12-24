'use strict';
const {snowflake}=require('./discord-api');

// Non-administrative participation, personal content creation and limited
// channel privileges (Discord's newer Pin Messages and Bypass Slowmode flags).
// Management, moderation, audit/analytics and unknown permissions stay blocked.
const participationPermissions=[0,6,8,9,10,11,12,14,15,16,17,18,20,21,25,26,31,32,35,36,37,38,39,42,43,44,45,46,48,49,50,51,52]
 .reduce((mask,bit)=>mask|(1n<<BigInt(bit)),0n);
const restrictedNames={
 1:'Kick Members',2:'Ban Members',3:'Administrator',4:'Manage Channels',5:'Manage Server',
 7:'View Audit Log',13:'Manage Messages',19:'View Server Insights',22:'Mute Members',
 23:'Deafen Members',24:'Move Members',27:'Manage Nicknames',28:'Manage Roles',
 29:'Manage Webhooks',30:'Manage Expressions',33:'Manage Events',34:'Manage Threads',
 40:'Timeout Members',41:'View Monetization Analytics'
};
function restrictedPermissions(value){
 if(typeof value!=='string'||!/^\d+$/.test(value))return ['Permissions could not be verified'];
 let remaining=BigInt(value)&~participationPermissions;
 const names=[];
 for(const [bit,name] of Object.entries(restrictedNames)){
  const flag=1n<<BigInt(bit);
  if(remaining&flag){names.push(name);remaining&=~flag;}
 }
 if(remaining)names.push('Unknown permission flags');
 return names;
}
// Discord orders equal-position roles by their snowflake, with older IDs higher.
const validHierarchy=role=>snowflake(role?.id)&&Number.isInteger(role.position);
function compareRoles(a,b){
 return a.position-b.position||(BigInt(a.id)<BigInt(b.id)?1:BigInt(a.id)>BigInt(b.id)?-1:0);
}
function roleEligibility(role,channels,guild,botRole){
 const reasons=[];
 if(!snowflake(role?.id)||role.id===guild)return {eligible:false,reason:'Default server role cannot be assigned.'};
 if(role.managed)reasons.push('Managed by Discord or another integration');
 if(!validHierarchy(botRole)||!validHierarchy(role))reasons.push('Role hierarchy could not be verified');
 else if(compareRoles(role,botRole)>=0)reasons.push('At or above the bot’s highest role');
 const restricted=restrictedPermissions(role.permissions);
 if(restricted.length)reasons.push('Restricted server permissions: '+restricted.join(', '));
 const channelRestricted=new Set();
 for(const channel of channels){
  for(const overwrite of channel.permission_overwrites||[]){
   if(overwrite.type===0&&overwrite.id===role.id){
    for(const name of restrictedPermissions(overwrite.allow))channelRestricted.add(name);
   }
  }
 }
 if(channelRestricted.size)reasons.push('Restricted channel permissions: '+[...channelRestricted].join(', '));
 return {eligible:!reasons.length,reason:reasons.join('; ')};
}
async function guildMetadata(request,config){
 const guild='/guilds/'+config.guild;
 const [channels,roles,bot]=await Promise.all([request(guild+'/channels'),request(guild+'/roles'),request(guild+'/members/'+config.application)]);
 if(!Array.isArray(channels)||!Array.isArray(roles)||!Array.isArray(bot?.roles)||
  !roles.every(validHierarchy)||!bot.roles.every(id=>roles.some(role=>role.id===id)))throw Error('Discord guild metadata is unavailable.');
 const sorted=roles.filter(role=>role.id!==config.guild).sort((a,b)=>compareRoles(b,a));
 const botRole=sorted.find(role=>bot.roles.includes(role.id));
 return {channels,roles:sorted.map(role=>({...role,...roleEligibility(role,channels,config.guild,botRole)}))};
}
module.exports={guildMetadata};
