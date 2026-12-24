'use strict';
const os=require('node:os');
const {statfs,readFile}=require('node:fs/promises');
const {monitorEventLoopDelay,performance}=require('node:perf_hooks');
const {swapCounters}=require('./memory-reservation');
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
async function hostMemory(){
 let available=os.freemem(),swap=null;
 if(process.platform==='linux'){
  try{
   const data=await readFile('/proc/meminfo','utf8');
   const field=name=>{
    const value=new RegExp('^'+name+':\\s+(\\d+)\\s+kB$','m').exec(data)?.[1];
    return value===undefined?null:Number(value)*1024;
   };
   const measured=field('MemAvailable'),total=field('SwapTotal'),free=field('SwapFree');
   if(Number.isSafeInteger(measured)&&measured>=0&&measured<=os.totalmem())available=measured;
   if(Number.isSafeInteger(total)&&Number.isSafeInteger(free)&&free>=0&&free<=total)swap={totalBytes:total,usedBytes:total-free};
  }catch{}
 }
 return {available,swap};
}
async function readSwapCounters(){
 if(process.platform!=='linux')return null;
 try{const counters=swapCounters(await readFile('/proc/vmstat','utf8'));return counters?{...counters,at:Date.now()}:null;}
 catch{return null;}
}
function swapInterval(before,after){
 if(!before||!after||after.at<=before.at||after.input<before.input||after.output<before.output)return null;
 return {input:after.input>before.input,output:after.output>before.output,seconds:Math.round((after.at-before.at)/1000),at:after.at};
}
function poolCounts(pool){
 if(!pool)return null;
 const {totalCount:total,idleCount:idle,waitingCount:waiting}=pool,max=pool.options?.max;
 return [total,idle,waiting,max].every(Number.isSafeInteger)&&idle>=0&&total>=idle&&waiting>=0&&max>0?{inUse:total-idle,idle,waiting,max}:null;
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
function createServerMetrics(pool){
 let previous,lastSample=null,samples=[],timer,delay,networkPrevious,network=null,swapPrevious,swapRecent=null,sampling=false;
 let database=null,databasePending=false;
 async function sampleDatabase(){
  if(!pool||databasePending)return;
  const counts=poolCounts(pool);
  if(counts&&(counts.waiting>0||counts.idle===0&&counts.inUse>=counts.max)){
   database={status:'Pool busy; check skipped',roundTripMs:null,checkedAt:new Date().toISOString()};return;
  }
  databasePending=true;
  const started=performance.now();
  try{
   await pool.query({text:'SELECT 1',query_timeout:2000});
   database={status:'Measured',roundTripMs:Math.round((performance.now()-started)*10)/10,checkedAt:new Date().toISOString()};
  }catch{database={status:'Unavailable',roundTripMs:null,checkedAt:new Date().toISOString()};}
  finally{databasePending=false;}
 }
 const started=Date.now();
 async function sample(){
  if(sampling)return;
  sampling=true;
  try{
   const now=Date.now(),current=cpuTimes();
   const value=cpuPercent(previous,current);
   previous=current;
   if(value!==null)lastSample=value;
   void sampleDatabase();
   const [{available},currentNetwork,currentSwap]=await Promise.all([hostMemory(),networkBytes(),readSwapCounters()]);
   swapRecent=swapInterval(swapPrevious,currentSwap);
   swapPrevious=currentSwap;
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
  void readSwapCounters().then(value=>{if(!swapPrevious)swapPrevious=value;});
  void sampleDatabase();
  timer=setInterval(()=>{void sample();},MINUTE);timer.unref();
 }
 function stop(){
  clearInterval(timer);timer=null;
  delay?.disable();
 }
 async function snapshot(){
  const total=os.totalmem(),{available,swap}=await hostMemory();
  let disk=null;
  try{
   const info=await statfs(os.tmpdir());
   disk={totalBytes:info.blocks*info.bsize,availableBytes:info.bavail*info.bsize};
  }catch{}
  const now=Date.now(),cutoff=now-WEEK*MINUTE,recent=[];
  let memoryCount=0,memoryTotal=0,memoryMin=Infinity,memoryMax=-Infinity;
  for(const item of samples)if(item.at>cutoff){
   if(item.value!==null)recent.push(item.value);
   if(item.memory!==null){memoryCount++;memoryTotal+=item.memory;memoryMin=Math.min(memoryMin,item.memory);memoryMax=Math.max(memoryMax,item.memory);}
  }
  return {
   cores:os.availableParallelism(),memoryTotalBytes:total,memoryAvailableBytes:available,
   processRssBytes:process.memoryUsage.rss(),disk,network,
   swap:swap?{...swap,recent:swapRecent&&now>=swapRecent.at&&now-swapRecent.at<=2*MINUTE?swapRecent:null}:null,
   database:{probe:database,pool:poolCounts(pool)},
   hostUptimeSeconds:Math.floor(os.uptime()),
   cpuPercent:lastSample,cpuP95:percentile(recent,0.95),
   cpuSampleCount:recent.length,observedMinutes:Math.min(WEEK,Math.floor((now-started)/MINUTE)),
   memorySampleCount:memoryCount,memoryMin:memoryCount?memoryMin:null,
   memoryAverage:memoryCount?memoryTotal/memoryCount:null,
   memoryMax:memoryCount?memoryMax:null,
   eventLoopP95Ms:delay&&delay.count?Math.round(delay.percentile(95)/1e5)/10:null,
   uptimeSeconds:Math.floor(process.uptime())
  };
 }
 return {start,stop,snapshot};
}
module.exports={createServerMetrics,cpuPercent,percentile,networkRate};
