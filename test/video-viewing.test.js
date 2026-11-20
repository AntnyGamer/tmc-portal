'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createVideoViewRegistry}=require('../video-viewing');
const {createVideoPreparationQueue}=require('../video-preparation');

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const source={id:'test-video-123456',md5Checksum:'a'.repeat(32)};
test('temporary prepared video assets disappear only after the last active viewer closes',async()=>{
 const removed=[];
 const drive={deletePreparedVideoAssets:async file=>{removed.push(file.id);}};
 const registry=createVideoViewRegistry();
 const first=await registry.remember('member',drive,source,'session-a','first-view-1234');
 await registry.remember('member',drive,source,'session-b','second-view-123');
 assert.equal(first,'member:'+source.id+':'+source.md5Checksum);
 assert.equal(registry.isActive('member',source.id,source.md5Checksum),true);
 assert.equal(registry.close('member',source.id,'session-a','first-view-1234'),true);
 await tick();
 assert.equal(removed.length,0,'another viewer holds the MP4 and poster');
 assert.equal(registry.keepAlive('member',source.id,'session-b','second-view-123'),true);
 assert.equal(registry.close('member',source.id,'session-b','second-view-123'),true);
 await tick();
 assert.deepEqual(removed,[source.id]);
 assert.equal(registry.isActive('member',source.id,source.md5Checksum),false);
});

test('background conversions finish before temporary copies are deleted',async()=>{
 const removed=[],drive={deletePreparedVideoAssets:async file=>removed.push(file.id)};
 const registry=createVideoViewRegistry();
 const key=await registry.remember('admin',drive,source,'admin-session','active-view-123');
 registry.startWork(key);
 registry.close('admin',source.id,'admin-session','active-view-123');
 await tick();assert.deepEqual(removed,[]);
 registry.finishWork(key);
 await tick();assert.deepEqual(removed,[source.id]);
});

test('failed permanent deletion is retried on a later sweep',async()=>{
 let attempts=0;
 const drive={deletePreparedVideoAssets:async()=>{if(++attempts===1)throw Error('Drive unavailable');}};
 const registry=createVideoViewRegistry();
 await registry.remember('member',drive,source,'session-a','first-view-1234');
 registry.close('member',source.id,'session-a','first-view-1234');
 await tick();
 assert.equal(attempts,1);
 registry.sweep();
 await tick();
 assert.equal(attempts,2);
 assert.equal(registry.isActive('member',source.id,source.md5Checksum),false);
});

test('video conversion queue limits per-user concurrency and total pending jobs',async()=>{
 const queue=createVideoPreparationQueue(),finish=[];
 const promises=[];
 const work=()=>new Promise(resolve=>{finish.push(resolve);});
 assert.equal(queue('first','member-a',work), 'queued');
 assert.equal(queue('first','member-a',work), 'pending');
 assert.equal(queue('another','member-a',work), 'busy');
 assert.equal(queue('second','member-b',work), 'queued');
 assert.equal(queue('third','member-c',work), 'queued');
 assert.equal(queue('fourth','member-d',work), 'busy');
 await tick();
 for(let i=0;i<3;i++){
  assert.ok(finish[i],'queued work '+i+' starts');
  finish[i]();
  await tick();
 }
 // Resolve chain microtasks so the third completion releases the queue.
 await tick();
 assert.equal(queue('fifth','member-d',async()=>{}),'queued');
 await tick();
});
