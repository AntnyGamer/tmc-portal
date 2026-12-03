'use strict';
const {readFile}=require('node:fs/promises');
async function backupStatus({file='/var/lib/tmc-backup-status/last-success',now=Date.now()}={}){
 try{
  const timestamp=(await readFile(file,'utf8')).trim();
  const time=Date.parse(timestamp);
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(timestamp)||!Number.isFinite(time)||time>now+60_000)return {status:'Unknown',lastSuccess:null};
  return {status:now-time>4*60*60_000?'Overdue':'Current',lastSuccess:timestamp};
 }catch{return {status:'Unknown',lastSuccess:null};}
}
module.exports={backupStatus};
