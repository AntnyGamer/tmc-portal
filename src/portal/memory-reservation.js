'use strict';
const {fork}=require('node:child_process');
const {join}=require('node:path');
const {readFileSync}=require('node:fs');
const GiB=1024**3, CHUNK=64*1024**2, MAX=3*GiB, TARGET=0.30;
const MEM_TOTAL_RE=/^MemTotal:\s+(\d+)\s+kB$/m;
const MEM_AVAILABLE_RE=/^MemAvailable:\s+(\d+)\s+kB$/m;
function hostMemory(){
 if(process.platform!=='linux')return null;
 try{
  const data=readFileSync('/proc/meminfo','utf8');
  const total=Number(MEM_TOTAL_RE.exec(data)?.[1])*1024;
  const available=Number(MEM_AVAILABLE_RE.exec(data)?.[1])*1024;
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(available)||available<0||available>total)return null;
  return {total,available};
 }catch{return null;}
}
// Refuse constrained cgroups and unrecognized systems rather than risk OOM.
function supportedHost(memory=hostMemory()){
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
// Linux PSI reports real stalls caused by memory pressure. If it cannot be
// read reliably, fail closed rather than hold unnecessary memory.
function memoryPressure(data){
 try{
  const some=/^some avg10=([0-9.]+) /m.exec(data)?.[1];
  const full=/^full avg10=([0-9.]+) /m.exec(data)?.[1];
  if(some===undefined||full===undefined)return true;
  const a=Number(some),b=Number(full);
  return !Number.isFinite(a)||!Number.isFinite(b)||a<0||b<0||a>=0.1||b>=0.01;
 }catch{return true;}
}
function underPressure(){
 try{return memoryPressure(readFileSync('/proc/pressure/memory','utf8'));}
 catch{return true;}
}
function residentAnonymousBytes(){
 try{
  const match=/^RssAnon:\s+(\d+)\s+kB$/m.exec(readFileSync('/proc/self/status','utf8'));
  return match?Number(match[1])*1024:null;
 }catch{return null;}
}
function nextStep(memory,reserved,pressure=false){
 if(pressure||!memory||memory.total<10*GiB||memory.total>16*GiB||memory.available<Math.max(4*GiB,memory.total*0.5))return 'release';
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
  const memory=hostMemory();
  const action=nextStep(memory,reserved,underPressure());
  if(action==='release'||!supportedHost(memory))return process.exit(0);
  if(action==='allocate'){
   try{buffers.push(Buffer.alloc(CHUNK,1));reserved+=CHUNK;}
   catch{return process.exit(1);}
  }
  const residentBytes=residentAnonymousBytes();
  process.send({reserved,residentBytes},error=>{if(error)process.exit(1);});
 };
 tick();
 setInterval(tick,1000);
}
function createMemoryReservation({supported=supportedHost,spawnWorker=()=>fork(__filename,['--worker'],{
 execArgv:['--max-old-space-size=64'],env:{PATH:process.env.PATH||'/usr/bin:/bin'},stdio:['ignore','ignore','ignore','ipc']
 }),now=Date.now}={}){
 let enabled=false,child=null,reserved=0,residentBytes=null,retryAt=0,stopped=false,releaseTimer=null,watchdog=null,lastReport=0;
 function tick(){
  if(child){if(!enabled||stopped||now()-lastReport>15_000)release();return;}
  if(!enabled||stopped||now()<retryAt||!supported())return;
  try{
   const worker=spawnWorker();
   child=worker;reserved=0;residentBytes=null;lastReport=now();
   worker.on('message',message=>{
    if(child!==worker||!Number.isSafeInteger(message?.reserved)||message.reserved<0||message.reserved>MAX)return;
    reserved=message.reserved;
    residentBytes=Number.isSafeInteger(message.residentBytes)&&message.residentBytes>=0?message.residentBytes:null;
    lastReport=now();
   });
   const reset=()=>{
    if(child!==worker)return;
    clearTimeout(releaseTimer);releaseTimer=null;
    clearInterval(watchdog);watchdog=null;
    child=null;reserved=0;residentBytes=null;retryAt=now()+5*60_000;
   };
   worker.once('exit',reset);
   worker.once('close',reset);
   worker.once('error',()=>{if(child===worker)release();});
   // Do not depend on the once-per-minute database preference refresh to
   // enforce the worker's 15-second report deadline.
   watchdog=setInterval(()=>{if(child===worker)tick();},5000);
   watchdog.unref();
  }catch{retryAt=now()+5*60_000;}
 }
 function release(){
  if(!child||releaseTimer)return;
  const worker=child;
  try{worker.kill('SIGTERM');}catch{}
  if(child!==worker)return;
  releaseTimer=setTimeout(()=>{
   if(child===worker){try{worker.kill('SIGKILL');}catch{}}
  },5000);
  releaseTimer.unref();
 }
 function setEnabled(value){
  if(stopped)return;
  if(value===enabled){if(value)tick();return;}
  enabled=value;
  if(value){retryAt=0;tick();}else release();
 }
 function snapshot(){
  const available=supported();
  return {supported:available,enabled,reservedBytes:reserved,residentBytes,targetPercent:30,maxBytes:MAX,
   state:releaseTimer?'Releasing memory':!enabled?(child?'Releasing memory':'Off'):!available?'Unsupported host':child?(reserved?'Reserving memory':'Starting'):'Paused / waiting for safe memory'};
 }
 return {setEnabled,tick,snapshot,stop(){stopped=true;enabled=false;release();}};
}
if(require.main===module&&process.argv[2]==='--worker')worker();
module.exports={createMemoryReservation,nextStep,memoryPressure,CHUNK,MAX};
