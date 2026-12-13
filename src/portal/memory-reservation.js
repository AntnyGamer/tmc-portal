'use strict';
const {fork}=require('node:child_process');
const {join}=require('node:path');
const {readFileSync}=require('node:fs');
const {performance}=require('node:perf_hooks');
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
// Cumulative kernel counters distinguish active swapping from old swap usage.
function swapCounters(data){
 const input=/^pswpin[ \t]+(\d+)\r?$/m.exec(data)?.[1];
 const output=/^pswpout[ \t]+(\d+)\r?$/m.exec(data)?.[1];
 return input===undefined||output===undefined?null:{input:BigInt(input),output:BigInt(output)};
}
function hostSwapCounters(){
 try{return swapCounters(readFileSync('/proc/vmstat','utf8'));}
 catch{return null;}
}
function swapActivity(before,after){
 return !before||!after||before.input!==after.input||before.output!==after.output;
}
function residentAnonymousBytes(){
 try{
  const match=/^RssAnon:\s+(\d+)\s+kB$/m.exec(readFileSync('/proc/self/status','utf8'));
  return match?Number(match[1])*1024:null;
 }catch{return null;}
}
function reservationDecision(memory,reserved,pressure=false){
 if(!memory||memory.total<10*GiB||memory.total>16*GiB)return ['release','Unsupported or unavailable host memory'];
 if(pressure)return ['release','Memory pressure or unavailable pressure readings'];
 if(memory.available<Math.max(4*GiB,memory.total*0.5))return ['release','Insufficient available RAM'];
 const used=memory.total-memory.available;
 // Return excess reservation when genuine workloads grow.
 if(reserved>0&&used>memory.total*0.35)return ['release','System RAM usage exceeded the release threshold'];
 if(reserved+CHUNK>MAX)return ['hold','Allocation limit reached'];
 if(used>=memory.total*TARGET)return ['hold','Target system RAM usage reached'];
 if(memory.available-CHUNK<memory.total*0.6)return ['hold','Preserving available RAM'];
 return ['allocate','Allocating memory'];
}
function nextStep(memory,reserved,pressure=false){return reservationDecision(memory,reserved,pressure)[0];}
// Separate child: physical pages are touched once, not spun on. Terminating it
// releases all reserved memory independently of the portal's V8 garbage collector.
function worker(){
 if(!process.send||!supportedHost())return process.exit(1);
 const buffers=[];
 let reserved=0,previousSwap=hostSwapCounters();
 process.on('disconnect',()=>process.exit(0));
 process.on('SIGTERM',()=>process.exit(0));
 const tick=()=>{
  const memory=hostMemory();
  const currentSwap=hostSwapCounters();
  let [action,reason]=reservationDecision(memory,reserved,underPressure());
  if(!supportedHost(memory)){action='release';reason='Unsupported host or memory limits';}
  else if(!previousSwap||!currentSwap){action='release';reason='Swap activity readings unavailable';}
  else if(swapActivity(previousSwap,currentSwap)){action='release';reason='Active swap activity detected';}
  previousSwap=currentSwap;
  if(action==='allocate'){
   try{buffers.push(Buffer.alloc(CHUNK,1));reserved+=CHUNK;}
   catch{action='release';reason='Memory allocation failed';}
  }
  const residentBytes=residentAnonymousBytes();
  if(action==='release'){
   clearInterval(timer);
   // Never retain reserved pages indefinitely while waiting for IPC to flush.
   setTimeout(()=>process.exit(0),1000);
  }
  process.send({reserved,residentBytes,action,reason},error=>{if(error||action==='release')process.exit(error?1:0);});
 };
 // Observe a full interval of swap counters before allocating any pages.
 const timer=setInterval(tick,1000);
}
function createMemoryReservation({supported=supportedHost,spawnWorker=()=>fork(__filename,['--worker'],{
 execArgv:['--max-old-space-size=64'],env:{PATH:process.env.PATH||'/usr/bin:/bin'},stdio:['ignore','ignore','ignore','ipc']
 }),now=()=>performance.now()}={}){
 let enabled=false,child=null,reserved=0,residentBytes=null,retryAt=0,stopped=false,releaseTimer=null,watchdog=null,lastReport=0,action=null,reason=null;
 function tick(){
  if(child){
   if(!enabled||stopped)release();
   else if(!releaseTimer&&now()-lastReport>15_000){reason='Worker stopped reporting';release();}
   return;
  }
  if(!enabled||stopped||now()<retryAt||!supported())return;
  try{
   const worker=spawnWorker();
   child=worker;reserved=0;residentBytes=null;lastReport=now();action=null;reason=null;
   worker.on('message',message=>{
    if(child!==worker||releaseTimer||!Number.isSafeInteger(message?.reserved)||message.reserved<0||message.reserved>MAX)return;
    reserved=message.reserved;
    residentBytes=Number.isSafeInteger(message.residentBytes)&&message.residentBytes>=0?message.residentBytes:null;
    if(['allocate','hold','release'].includes(message.action)){
     action=message.action;reason=typeof message.reason==='string'?message.reason:null;
    }
    lastReport=now();
    if(action==='release')release();
   });
   const reset=()=>{
    if(child!==worker)return;
    if(enabled&&action!=='release'&&!releaseTimer)reason='Worker exited unexpectedly';
    clearTimeout(releaseTimer);releaseTimer=null;
    clearInterval(watchdog);watchdog=null;
    child=null;reserved=0;residentBytes=null;retryAt=now()+5*60_000;action=null;
   };
   worker.once('exit',reset);
   worker.once('close',reset);
   worker.once('error',()=>{if(child===worker&&!releaseTimer){reason='Worker process error';release();}});
   // Do not depend on the once-per-minute database preference refresh to
   // enforce the worker's 15-second report deadline.
   watchdog=setInterval(()=>{if(child===worker)tick();},5000);
   watchdog.unref();
  }catch{reason='Worker could not start';retryAt=now()+5*60_000;}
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
  if(value){retryAt=0;reason=null;tick();}else {reason=null;release();}
 }
 function snapshot(){
  const available=supported();
  const fresh=child&&now()-lastReport<=15_000;
  return {supported:available,enabled,reservedBytes:reserved,residentBytes:fresh?residentBytes:null,targetPercent:TARGET*100,maxBytes:MAX,
   reason:enabled?(available?reason:'Unsupported host or memory limits'):null,
   retryInSeconds:enabled&&available&&!child?Math.max(0,Math.ceil((retryAt-now())/1000)):null,
   state:releaseTimer||action==='release'?'Releasing memory':!enabled?(child?'Releasing memory':'Off'):!available?'Unsupported host':child?(action==='hold'?(reserved>=MAX?'At allocation limit':'Holding'):(reserved?'Reserving memory':'Starting')):'Paused / waiting for safe memory'};
 }
 return {setEnabled,tick,snapshot,stop(){stopped=true;enabled=false;release();}};
}
if(require.main===module&&process.argv[2]==='--worker')worker();
module.exports={createMemoryReservation,nextStep,memoryPressure,swapCounters,swapActivity,CHUNK,MAX};
