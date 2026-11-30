'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createVideoViewRegistry}=require('../src/video/video-viewing');
const {createVideoPreparationQueue,preparePoster}=require('../src/video/video-preparation');
const {spawnSync,execFileSync}=require('node:child_process');
const {mkdtemp,readFile,rm}=require('node:fs/promises');
const {Readable}=require('node:stream');
const {tmpdir}=require('node:os');
const {join}=require('node:path');

const tick=()=>new Promise(resolve=>setImmediate(resolve));
const source={id:'test-video-123456',md5Checksum:'a'.repeat(32)};
test('temporary prepared video assets disappear only after the last active viewer closes',async()=>{
 const removed=[];
 const drive={deletePreparedVideoAssets:async file=>{removed.push(file.id);}};
 const registry=createVideoViewRegistry();
 const first=await registry.remember('member',drive,source,'session-a','aaaaaaaaaaaa');
 await registry.remember('member',drive,source,'session-b','bbbbbbbbbbbb');
 assert.equal(first,'member:'+source.id+':'+source.md5Checksum);
 assert.equal(registry.isActive('member',source.id,source.md5Checksum),true);
 assert.equal(registry.close('member',source.id,'session-a','aaaaaaaaaaaa'),true);
 await tick();
 assert.equal(removed.length,0,'another viewer holds the MP4 and poster');
 assert.equal(registry.keepAlive('member',source.id,'session-b','bbbbbbbbbbbb'),true);
 assert.equal(registry.close('member',source.id,'session-b','bbbbbbbbbbbb'),true);
 await tick();
 assert.deepEqual(removed,[source.id]);
 assert.equal(registry.isActive('member',source.id,source.md5Checksum),false);
});

test('background conversions finish before temporary copies are deleted',async()=>{
 const removed=[],drive={deletePreparedVideoAssets:async file=>removed.push(file.id)};
 const registry=createVideoViewRegistry();
 const key=await registry.remember('admin',drive,source,'admin-session','cccccccccccc');
 registry.startWork(key);
 registry.close('admin',source.id,'admin-session','cccccccccccc');
 await tick();assert.deepEqual(removed,[]);
 registry.finishWork(key);
 await tick();assert.deepEqual(removed,[source.id]);
});

test('failed permanent deletion is retried on a later sweep',async()=>{
 let attempts=0;
 const drive={deletePreparedVideoAssets:async()=>{if(++attempts===1)throw Error('Drive unavailable');}};
 const registry=createVideoViewRegistry();
 await registry.remember('member',drive,source,'session-a','aaaaaaaaaaaa');
 registry.close('member',source.id,'session-a','aaaaaaaaaaaa');
 await tick();
 assert.equal(attempts,1);
 registry.sweep();
 await tick();
 assert.equal(attempts,2);
 assert.equal(registry.isActive('member',source.id,source.md5Checksum),false);
});

test('video conversion queue limits per-user concurrency and total pending jobs',async()=>{
 const queue=createVideoPreparationQueue(),finish=[];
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

test('missing video posters can be regenerated from the existing playable copy', {
 skip:spawnSync('ffmpeg',['-version'],{stdio:'ignore'}).status!==0
},async()=>{
 const directory=await mkdtemp(join(tmpdir(),'tmc-poster-retry-test-'));
 try{
  const input=join(directory,'playback.mp4');
  execFileSync('ffmpeg',['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=s=64x48:r=10',
   '-t','1','-c:v','libx264','-threads','1',input]);
  const bytes=await readFile(input);
  let published=false;
  await preparePoster({size:bytes.length},{
   download:async()=>Readable.toWeb(Readable.from([bytes])),
   publish:async(path,extension)=>{
    assert.equal(extension,'jpg');
    const image=await readFile(path);
    assert.equal(image.subarray(0,2).toString('hex'),'ffd8');
    published=true;
   }
  });
  assert.equal(published,true);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('new video viewers wait for in-flight deletion before acquiring a lease',async()=>{
 let finishDeletion,attempts=0;
 const drive={deletePreparedVideoAssets:()=>{attempts++;return new Promise(resolve=>{finishDeletion=resolve;});}};
 const registry=createVideoViewRegistry();
 await registry.remember('member',drive,source,'session-a','aaaaaaaaaaaa');
 registry.close('member',source.id,'session-a','aaaaaaaaaaaa');
 const next=registry.remember('member',drive,source,'session-b','bbbbbbbbbbbb');
 const other=registry.remember('member',drive,source,'session-c','cccccccccccc');
 await tick();
 assert.equal(registry.keepAlive('member',source.id,'session-b','bbbbbbbbbbbb'),false);
 finishDeletion();await Promise.all([next,other]);
 assert.equal(registry.keepAlive('member',source.id,'session-b','bbbbbbbbbbbb'),true);
 assert.equal(registry.keepAlive('member',source.id,'session-c','cccccccccccc'),true);
 assert.equal(attempts,1);
});

test('synchronous video deletion failure does not leave a permanently pending lease',async()=>{
 let attempts=0;
 const registry=createVideoViewRegistry();
 const drive={deletePreparedVideoAssets:()=>{if(++attempts===1)throw Error('Drive unavailable');}};
 await registry.remember('member',drive,source,'session-a','aaaaaaaaaaaa');
 registry.close('member',source.id,'session-a','aaaaaaaaaaaa');
 await tick();assert.equal(attempts,1);
 registry.sweep();await tick();assert.equal(attempts,2);
 assert.equal(registry.isActive('member',source.id,source.md5Checksum),false);
});
