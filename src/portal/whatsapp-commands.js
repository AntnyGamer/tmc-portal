'use strict';
const {PORTAL_ORIGIN,OWNER_EMAIL,personalCommands,sharedCommand,platformCommands,enabledCommands,dateTextForZone}=require('./bot-commands');

const linkUrl=PORTAL_ORIGIN+'/settings?whatsapp=connect';
const supported=platformCommands('whatsapp');

function parseWhatsAppCommand(body,group=false){
 if(typeof body!=='string'||body.length>300)return null;
 const match=/^!([a-z]+)(?:\s+([a-f0-9]{16}))?$/i.exec(body.trim());
 if(!match)return null;
 const name=match[1].toLowerCase(),arg=match[2]?.toLowerCase();
 if(arg&&(name!=='link'||group))return null;
 return {name,arg};
}

// Each transport verifies the sender, claims the message and controls delivery.
// Return the identity used for personal replies so it can be rechecked before sending.
async function runWhatsAppCommand(db,{name,arg,group=false},{links,scope,senderKey,senderHint,hashChallenge,replyAllowed,availableNames,now,fetcher}){
 const disconnect=name==='unlink'||name==='stop';
 // Private opt-outs take effect even when no reply may be sent.
 if(disconnect&&!group&&senderKey){
  const removed=await links.unlinkSender(db,scope,senderKey);
  if(!replyAllowed)return {};
  return {text:removed?'Your WhatsApp account is disconnected.':"Your WhatsApp account isn't currently connected."};
 }
 if(!replyAllowed)return {};
 if(group&&(disconnect||name==='link'))return {text:'For account linking or disconnection, open TMC Settings and message this bot privately.'};
 if(!senderKey&&(disconnect||name==='link'||personalCommands.has(name)))return {text:'Unable to verify your WhatsApp identity. Open the portal and try again privately.'};
 if(name==='link'&&arg){
  const received=await links.linkChallenge(db,scope,hashChallenge(arg),senderKey,senderHint);
  return {text:received?'Code received! Return to Settings in the TMC portal to confirm your connection.':'That linking code is invalid or has expired. Please request a new code in Settings.'};
 }
 if(!supported.includes(name))return {text:"I don't recognize that command. Send !help to see what's available."};
 availableNames??=await enabledCommands(db,'whatsapp');
 if(!availableNames.includes(name))return {text:'That command is currently disabled. Send !help for available commands.'};
 const personal=personalCommands.has(name);
 const person=personal||name==='link'?await links.linkedPerson(db,scope,senderKey):null;
 if(group&&personal&&!person)return {text:'Connect your linked-device WhatsApp account in TMC Settings, then try this command again here: '+linkUrl};
 const result=await sharedCommand(db,{name,person,now,fetcher,availableNames,linkUrl,commandPrefix:'!',
  dateText:group?undefined:dateTextForZone(person?.time_zone),keepBrackets:true,publicOnly:group});
 if(!result)return {};
 const lines=[result.message,...result.links.map(link=>link.label+': '+link.url)];
 if(name==='help'){
  if(group)lines.push('Everyone in this group can see replies, including your profile, assignments and poll participation. For privacy, message me directly.');
  lines.push(`Need help? Email ${OWNER_EMAIL}. To disconnect, privately send !unlink or !stop.`);
 }
 return {text:lines.join('\n\n').slice(0,4000),person:personal?person:null};
}

module.exports={parseWhatsAppCommand,runWhatsAppCommand};
