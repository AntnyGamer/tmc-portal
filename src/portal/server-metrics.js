'use strict';
const os=require('node:os');
const {statfs,readFile}=require('node:fs/promises');
const {monitorEventLoopDelay}=require('node:perf_hooks');
const MINUTE=60_000;
const WEEK=7*24*60;

function cpuTimes(){
 const totals={idle:0,total:0};
 for(const {times} of os.cpus()){
  totals.idle+=times.idle;
  totals.total+=Object.values(times).reduce((a,b)=>a+b,0);
 }
 return totals;
}
function cpuPercent(before,after){
 const total=after.total-before.total,idle=after.idle-before.idle;
 return total>0&&idle>=0&&idle<=total?Math.round(1000*(total-idle)/total)/10:null;
}
function percentile(samples,p){
 if(!samples.length)return null;
 const sorted=[...samples].sort((a,b)=>a-b);
 return sorted[Math.ceil(sorted.length*p)-1];
}
async function memoryAvailable(){
 if(process.platform==='linux'){
  try{
   const match=/^MemAvailable:\s+(\d+)\s+kB$/m.exec(await readFile('/proc/meminfo','utf8'));
   if(match)return Number(match[1])*1024;
  }catch{}
 }
 return os.freemem();
}
async function networkBytes(){
 if(process.platform!=='linux')return null;
 try{
  const content=await readFile('/proc/net/dev','utf8');
  let received=0,sent=0;
  for(const line of content.split('\n').slice(2)){
   const [name,values]=line.split(':');
   if(!values||name.trim()==='lo')continue;
   const fields=values.trim().split(/\s+/);
   const rx=Number(fields[0]),tx=Number(fields[8]);
   if(fields.length>=16&&Number.isSafeInteger(rx)&&Number.isSafeInteger(tx)){
    received+=rx;sent+=tx;
   }
  }
  return {received,sent,at:Date.now()};
 }catch{return null;}
}
function networkRate(before,after){
 if(!before||!after||after.at<=before.at||after.received<before.received||after.sent<before.sent)return null;
 const seconds=(after.at-before.at)/1000;
 return {receiveMbps:Math.round((after.received-before.received)*8/seconds/1000)/1000,
  sendMbps:Math.round((after.sent-before.sent)*8/seconds/1000)/1000};
}
function createServerMetrics(){
 let previous,lastSample=null,samples=[],timer,delay,networkPrevious,network=null,sampling=false;
 const started=Date.now();
 async function sample(){
  if(sampling)return;
  sampling=true;
  try{
   const now=Date.now(),current=cpuTimes();
   const value=cpuPercent(previous,current);
   previous=current;
   if(value!==null)lastSample=value;
   const [available,currentNetwork]=await Promise.all([memoryAvailable(),networkBytes()]);
   const total=os.totalmem();
   const memory=total>0&&available>=0&&available<=total?100*(1-available/total):null;
   samples.push({at:now,value,memory});
   samples=samples.filter(item=>item.at>now-WEEK*MINUTE);
   if(samples.length>WEEK)samples.splice(0,samples.length-WEEK);
   network=networkRate(networkPrevious,currentNetwork);
   networkPrevious=currentNetwork;
  }finally{sampling=false;}
 }
 function start(){
  if(timer)return;
  delay=monitorEventLoopDelay({resolution:20});
  delay.enable();
  previous=cpuTimes();
  void networkBytes().then(value=>{if(!networkPrevious)networkPrevious=value;});
  timer=setInterval(()=>{void sample();},MINUTE);timer.unref();
 }
 function stop(){
  clearInterval(timer);timer=null;
  delay?.disable();
 }
 async function snapshot(){
  const total=os.totalmem(),available=await memoryAvailable();
  let disk=null;
  try{
   const info=await statfs(os.tmpdir());
   disk={totalBytes:info.blocks*info.bsize,availableBytes:info.bavail*info.bsize};
  }catch{}
  const now=Date.now(),cutoff=now-WEEK*MINUTE,recent=[],memory=[];
  for(const item of samples)if(item.at>cutoff){
   if(item.value!==null)recent.push(item.value);
   if(item.memory!==null)memory.push(item.memory);
  }
  return {
   cores:os.availableParallelism(),memoryTotalBytes:total,memoryAvailableBytes:available,
   processRssBytes:process.memoryUsage.rss(),disk,network,
   cpuPercent:lastSample,cpuP95:percentile(recent,0.95),
   cpuSampleCount:recent.length,observedMinutes:Math.min(WEEK,Math.floor((now-started)/MINUTE)),
   memorySampleCount:memory.length,memoryMin:memory.length?Math.min(...memory):null,
   memoryAverage:memory.length?memory.reduce((sum,value)=>sum+value,0)/memory.length:null,
   memoryMax:memory.length?Math.max(...memory):null,
   eventLoopP95Ms:delay&&delay.count?Math.round(delay.percentile(95)/1e5)/10:null,
   uptimeSeconds:Math.floor(process.uptime())
  };
 }
 return {start,stop,snapshot};
}
module.exports={createServerMetrics,cpuPercent,percentile,networkRate};
