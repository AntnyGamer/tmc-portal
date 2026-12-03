'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const {mkdtemp,writeFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {createMemoryReservation,nextStep,memoryPressure,CHUNK,MAX}=require('../src/portal/memory-reservation');
const {backupStatus}=require('../src/portal/backup-status');
const G=1024**3;
test('reservation targets 30%, stays bounded and yields to real workloads',()=>{
 assert.equal(nextStep({total:12*G,available:11*G},0),'allocate');
 assert.equal(nextStep({total:12*G,available:8.3*G},2*G),'hold');
 assert.equal(nextStep({total:12*G,available:7.5*G},2*G),'release');
 assert.equal(nextStep({total:12*G,available:5*G},0),'release');
 assert.equal(nextStep({total:12*G,available:10*G},MAX),'hold');
 assert.equal(nextStep({total:4*G,available:3*G},0),'release');
 assert.equal(nextStep(null,0),'release');
 assert.equal(nextStep({total:12*G,available:10*G},CHUNK,true),'release');
 assert.equal(memoryPressure('some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0'),false);
 assert.equal(memoryPressure('some avg10=0.10 avg60=0.00 avg300=0.00 total=1\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0'),true);
 assert.equal(memoryPressure('some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.01 avg60=0.00 avg300=0.00 total=1'),true);
 assert.equal(memoryPressure('missing'),true);
});
test('reservation defaults off, kills child on disable, and backs off after failure',()=>{
 let time=0,spawned=0,child,signal;
 const mode=createMemoryReservation({supported:()=>true,now:()=>time,spawnWorker:()=>{
  spawned++;child=new EventEmitter();child.kill=s=>{signal=s;};return child;
 }});
 mode.tick();assert.equal(spawned,0);
 mode.setEnabled(true);assert.equal(spawned,1);
 child.emit('message',{reserved:CHUNK,residentBytes:CHUNK+4096});assert.equal(mode.snapshot().reservedBytes,CHUNK);assert.equal(mode.snapshot().residentBytes,CHUNK+4096);
 child.emit('message',{reserved:MAX+1});assert.equal(mode.snapshot().reservedBytes,CHUNK);
 mode.tick();assert.equal(spawned,1);
 mode.setEnabled(false);assert.equal(signal,'SIGTERM');
 assert.equal(mode.snapshot().state,'Releasing memory');
 child.emit('exit');assert.equal(mode.snapshot().reservedBytes,0);assert.equal(mode.snapshot().state,'Off');assert.equal(mode.snapshot().residentBytes,null);
 mode.setEnabled(true);assert.equal(spawned,2);
 child.emit('exit');mode.tick();assert.equal(spawned,2);
 time=5*60_000;mode.tick();assert.equal(spawned,3);
 mode.stop();assert.equal(signal,'SIGTERM');child.emit('exit');mode.tick();assert.equal(spawned,3);
});
test('stale worker reports cause release even when the owner preference stays enabled',()=>{
 let time=0,signal;
 const child=new EventEmitter();child.kill=value=>{signal=value;};
 const mode=createMemoryReservation({supported:()=>true,now:()=>time,spawnWorker:()=>child});
 mode.setEnabled(true);
 child.emit('message',{reserved:CHUNK,residentBytes:CHUNK});
 time=15_000;mode.tick();assert.equal(signal,undefined);
 time=15_001;mode.tick();assert.equal(signal,'SIGTERM');
 assert.equal(mode.snapshot().state,'Releasing memory');
 child.emit('exit');assert.equal(mode.snapshot().reservedBytes,0);
 assert.equal(mode.snapshot().enabled,true);
 mode.stop();
});
test('backup freshness does not confuse missing, invalid, future, stale or current markers',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'tmc-backup-status-test-')),file=join(dir,'last-success');
 try{
  const now=Date.parse('2026-12-03T06:00:00Z');
  const check=()=>backupStatus({file,now});
  assert.deepEqual(await check(),{status:'Unknown',lastSuccess:null});
  await writeFile(file,'garbage');assert.equal((await check()).status,'Unknown');
  await writeFile(file,'2026-12-03T07:00:00Z\n');assert.equal((await check()).status,'Unknown');
  await writeFile(file,'2026-12-03T01:59:59Z\n');assert.equal((await check()).status,'Overdue');
  await writeFile(file,'2026-12-03T03:01:00Z\n');assert.deepEqual(await check(),{status:'Current',lastSuccess:'2026-12-03T03:01:00Z'});
 }finally{await rm(dir,{recursive:true,force:true});}
});
