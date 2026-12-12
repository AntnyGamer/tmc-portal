'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtemp,mkdir,writeFile,readdir,symlink,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {reapAbandonedUploads}=require('../src/data/resource-upload');

test('upload staging cleanup removes only dead-process portal directories',{
 skip:process.platform==='win32'&&'Requires POSIX directory permissions'
},async t=>{
 const root=await mkdtemp(join(tmpdir(),'upload-reap-test-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const names=['tmc-upload-111-abcdef','tmc-poster-555-abcdef','tmc-upload-222-AbCd12','tmc-upload-333-abcdef','tmc-upload-999999999999-abcdef','unrelated','tmc-upload-legacy'];
 for(const name of names){
  await mkdir(join(root,name),{mode:0o700});
  await writeFile(join(root,name,'resource'),'fixture');
 }
 await mkdir(join(root,'tmc-upload-666-abcdef'),{mode:0o755});
 await symlink(join(root,'unrelated'),join(root,'tmc-upload-444-abcdef'),'dir');
 await reapAbandonedUploads({base:root,isAlive:pid=>pid===222||pid===333});
 assert.deepEqual((await readdir(root)).sort(),[...names.slice(2),'tmc-upload-444-abcdef','tmc-upload-666-abcdef'].sort());
});
