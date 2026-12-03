'use strict';
const {fork}=require('node:child_process');
const {join}=require('node:path');
const {readFileSync}=require('node:fs');
const GiB=1024**3, CHUNK=64*1024**2, MAX=3*GiB, TARGET=0.30;
function hostMemory(){
 if(process.platform!=='linux')return null;
 try{
  const data=readFileSync('/proc/meminfo','utf8');
  const value=key=>Number(new RegExp('^'+key+':\\s+(\\d+)\\s+kB$','m').exec(data)?.[1])*1024;
  const total=value('MemTotal'),available=value('MemAvailable');
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(available)||available<0||available>total)return null;
  return {total,available};
 }catch{return null;}
}
// Refuse constrained cgroups and unrecognized systems rather than risk OOM.
function supportedHost(){
 const memory=hostMemory();
 if(!memory||memory.total<10*GiB||memory.total>16*GiB)return false;
 try{
  const group=/^0::(\/[^\r\n]*)$/m.exec(readFileSync('/proc/self/cgroup','utf8'))?.[1];
  if(!group)return false;
  let dir=join('/sys/fs/cgroup',group);
  for(;;){
   for(const name of ['memory.max','memory.high']){
    try{if(readFileSync(join(dir,name),'utf8').trim()!=='max')return false;}
    catch(e){if(e.code!=='ENOENT'||dir!=='/sys/fs/cgroup')return false;}
   }
   if(dir==='/sys/fs/cgroup')break;
   dir=join(dir,'..');
  }
  return true;
 }catch{return false;}
}
function nextStep(memory,reserved){
 if(!memory||memory.total<10*GiB||memory.total>16*GiB||memory.available<Math.max(4*GiB,memory.total*0.5))return 'release';
 const used=memory.total-memory.available;
 // Return excess reservation when genuine workloads grow.
 if(reserved>0&&used>memory.total*0.35)return 'release';
 if(used>=memory.total*TARGET||reserved+CHUNK>MAX||memory.available-CHUNK<memory.total*0.6)return 'hold';
 return 'allocate';
}
// Separate child: physical pages are touched once, not spun on. Terminating it
// releases all reserved memory independently of the portal's V8 garbage collector.
function worker(){
 if(!process.send||!supportedHost())return process.exit(1);
 const buffers=[];
 let reserved=0;
 process.on('disconnect',()=>process.exit(0));
 process.on('SIGTERM',()=>process.exit(0));
 const tick=()=>{
  const action=nextStep(hostMemory(),reserved);
  if(action==='release'||!supportedHost())return process.exit(0);
  if(action==='allocate'){
   try{buffers.push(Buffer.alloc(CHUNK,1));reserved+=CHUNK;}
   catch{return process.exit(1);}
  }
  process.send({reserved});
 };
 tick();
 setInterval(tick,1000);
}
function createMemoryReservation({supported=supportedHost,spawnWorker=()=>fork(__filename,['--worker'],{
 execArgv:['--max-old-space-size=64'],env:{PATH:process.env.PATH||'/usr/bin:/bin'},stdio:['ignore','ignore','ignore','ipc']
 }),now=Date.now}={}){
 let enabled=false,child=null,reserved=0,retryAt=0,stopped=false;
 function tick(){
  if(!enabled||stopped||child||now()<retryAt||!supported())return;
  try{
   const worker=spawnWorker();
   child=worker;reserved=0;
   worker.on('message',message=>{
    if(child===worker&&Number.isSafeInteger(message?.reserved)&&message.reserved>=0&&message.reserved<=MAX)reserved=message.reserved;
   });
   const reset=()=>{
    if(child!==worker)return;
    child=null;reserved=0;retryAt=now()+5*60_000;
   };
   worker.once('exit',reset);
   worker.once('error',()=>{try{worker.kill('SIGKILL');}catch{}reset();});
  }catch{retryAt=now()+5*60_000;}
 }
 function release(){
  if(child){try{child.kill('SIGTERM');}catch{}}
 }
 function setEnabled(value){
  if(stopped)return;
  if(value===enabled){if(value)tick();return;}
  enabled=value;
  if(value){retryAt=0;tick();}else release();
 }
 function snapshot(){
  const available=supported();
  return {supported:available,enabled,reservedBytes:reserved,targetPercent:30,maxBytes:MAX,
   state:!enabled?(child?'Releasing memory':'Off'):!available?'Unsupported host':child?(reserved?'Reserving memory':'Starting'):'Paused / waiting for safe memory'};
 }
 return {setEnabled,tick,snapshot,stop(){stopped=true;enabled=false;release();}};
}
if(require.main===module&&process.argv[2]==='--worker')worker();
module.exports={createMemoryReservation,nextStep,supportedHost,hostMemory,CHUNK,MAX};
