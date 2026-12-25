'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {releaseCommit}=require('../src/portal/deployment-env');
const publicDir=path.join(__dirname,'..','public');
fs.mkdirSync(path.join(publicDir,'assets'),{recursive:true});
const pages=['index.html','roles.html'].filter(name=>fs.existsSync(path.join(publicDir,name)));
const markup=new Map(pages.map(name=>[name,fs.readFileSync(path.join(publicDir,name),'utf8')]));
for(const [name,extension] of [['app','js'],['style','css']]){
 const bytes=fs.readFileSync(path.join(publicDir,`${name}.${extension}`));
 const hash=crypto.createHash('sha256').update(bytes).digest('hex').slice(0,12);
 const target=`/assets/${name}.${hash}.${extension}`;
 fs.writeFileSync(path.join(publicDir,target),bytes);
 const pattern=name==='app'?/src="\/(?:assets\/)?app(?:\.[a-f0-9]{12})?\.js(?:\?v=\d+)?"/:/href="\/(?:assets\/)?style(?:\.[a-f0-9]{12})?\.css(?:\?v=\d+)?"/;
 for(const [page,html] of markup)markup.set(page,html.replace(pattern,`${name==='app'?'src':'href'}="${target}"`));
}
// A changed content module needs a new URL because non-fingerprinted assets
// are otherwise cached by browsers for one hour.
for(const module of ['content-features','member-hub','website-management','pos']){
 const bytes=fs.readFileSync(path.join(publicDir,module+'.js'));
 const version=crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex').slice(0,12);
 const pattern=new RegExp(`src="/${module}\\.js(?:\\?v=[a-f0-9]+)?"`);
 for(const [page,html] of markup)markup.set(page,html.replace(pattern,`src="/${module}.js?v=${version}"`));
}
for(const [page,html] of markup)fs.writeFileSync(path.join(publicDir,page),html);

// Keep the release timestamp stable across process restarts and free-tier wakeups.
const commit=releaseCommit();
if(/^[a-f0-9]{40}$/i.test(commit)){
 fs.writeFileSync(path.join(publicDir,'..','.portal-release.json'),JSON.stringify({commit,builtAt:new Date().toISOString()}));
}
