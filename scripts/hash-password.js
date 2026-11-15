'use strict';
const crypto=require('node:crypto');
const readline=require('node:readline');
async function hiddenPassword(label){
 process.stdout.write(label);
 return new Promise((resolve,reject)=>{
  let password='';
  const finish=()=>process.stdin.off('keypress',keypress);
  function keypress(text,key={}){
   if(key.ctrl&&key.name==='c'){finish();reject(Error('Cancelled.'));}
   else if(key.name==='return'||key.name==='enter'){finish();process.stdout.write('\n');resolve(password);}
   else if(key.name==='backspace')password=password.slice(0,-1);
   else if(!key.ctrl&&!key.meta&&text&&/^[^\x00-\x1f\x7f]+$/.test(text)&&password.length+text.length<=128)password+=text;
  }
  process.stdin.on('keypress',keypress);
 });
}
async function main(){
 if(!process.stdin.isTTY||!process.stdout.isTTY)throw Error('Run this helper in an interactive terminal. It never accepts passwords as command arguments.');
 const wasRaw=process.stdin.isRaw;
 readline.emitKeypressEvents(process.stdin);process.stdin.setRawMode(true);process.stdin.resume();
 try{
  const password=await hiddenPassword('New shared entry password (8–128 characters, hidden): ');
  const confirmation=await hiddenPassword('Confirm password (hidden): ');
  if(password.length<8||password.length>128)throw Error('Use 8–128 characters.');
  if(password!==confirmation)throw Error('Passwords did not match.');
  const salt=crypto.randomBytes(16).toString('hex');
  const hash=await new Promise((resolve,reject)=>crypto.scrypt(password,salt,64,(error,result)=>error?reject(error):resolve(result.toString('hex'))));
  process.stdout.write('\nCopy this hash to the appropriate private setting: VIEW_PASSWORD_HASH (Leadership) or OTHER_PASSWORD_HASH (Other). Deploy only after verification:\n'+salt+':'+hash+'\n');
 }finally{process.stdin.setRawMode(Boolean(wasRaw));process.stdin.pause();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
