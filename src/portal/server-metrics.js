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
function createServerMetrics(){
 let previous=cpuTimes(),lastSample=null,samples=[],timer,delay;
 const started=Date.now();
 function sample(){
  const now=Date.now(),current=cpuTimes();
  const value=cpuPercent(previous,current);
  previous=current;
  if(value!==null){
   lastSample=value;
   samples.push({at:now,value});
  }
  samples=samples.filter(item=>item.at>now-WEEK*MINUTE);
  if(samples.length>WEEK)samples.splice(0,samples.length-WEEK);
 }
 function start(){
  if(timer)return;
  delay=monitorEventLoopDelay({resolution:20});
  delay.enable();
  previous=cpuTimes();
  timer=setInterval(sample,MINUTE);timer.unref();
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
  const now=Date.now();
  return {
   cores:os.availableParallelism(),memoryTotalBytes:total,memoryAvailableBytes:available,
   processRssBytes:process.memoryUsage.rss(),disk,
   cpuPercent:lastSample,cpuP95:percentile(samples.filter(item=>item.at>now-WEEK*MINUTE).map(item=>item.value),0.95),
   cpuSampleCount:samples.length,observedMinutes:Math.floor((now-started)/MINUTE),
   eventLoopP95Ms:delay&&delay.count?Math.round(delay.percentile(95)/1e5)/10:null,
   uptimeSeconds:Math.floor(process.uptime())
  };
 }
 return {start,stop,snapshot};
}
module.exports={createServerMetrics,cpuPercent,percentile};
