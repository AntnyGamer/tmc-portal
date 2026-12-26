'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {releaseCommit}=require('../src/portal/deployment-env');
const checkMode=process.argv.includes('--check');
const publicDir=path.join(__dirname,'..','public');
const modules=['content-features','member-hub','website-management','pos'];
const pages=['index.html','roles.html'].filter(name=>fs.existsSync(path.join(publicDir,name)));
const markup=new Map(pages.map(name=>[name,fs.readFileSync(path.join(publicDir,name),'utf8')]));
if(!checkMode)fs.mkdirSync(path.join(publicDir,'assets'),{recursive:true});
for(const [name,extension] of [['app','js'],['style','css']]){
 const bytes=fs.readFileSync(path.join(publicDir,`${name}.${extension}`));
 const hash=crypto.createHash('sha256').update(bytes).digest('hex').slice(0,12);
 const target=`/assets/${name}.${hash}.${extension}`;
 const attr=name==='app'?'src':'href';
 if(checkMode){
  const expected=name==='app'?['index.html']:pages;
  for(const page of expected)if(!markup.get(page).includes(`${attr}="${target}"`))throw Error(`${page} missing ${target}`);
  if(!bytes.equals(fs.readFileSync(path.join(publicDir,target))))throw Error(`Asset differs from source: ${target}`);
 }else{
  fs.writeFileSync(path.join(publicDir,target),bytes);
  const pattern=name==='app'?/src="\/(?:assets\/)?app(?:\.[a-f0-9]{12})?\.js(?:\?v=\d+)?"/:/href="\/(?:assets\/)?style(?:\.[a-f0-9]{12})?\.css(?:\?v=\d+)?"/;
  for(const [page,html] of markup)markup.set(page,html.replace(pattern,`${attr}="${target}"`));
 }
}
// A changed content module needs a new URL because non-fingerprinted assets
// are otherwise cached by browsers for one hour.
for(const module of modules){
 const bytes=fs.readFileSync(path.join(publicDir,module+'.js'));
 const version=crypto.createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex').slice(0,12);
 if(checkMode){
  if(!markup.get('index.html').includes(`src="/${module}.js?v=${version}"`))throw Error(`Stale module reference: ${module}`);
 }else{
  const pattern=new RegExp(`src="/${module}\\.js(?:\\?v=[a-f0-9]+)?"`);
  for(const [page,html] of markup)markup.set(page,html.replace(pattern,`src="/${module}.js?v=${version}"`));
 }
}
if(checkMode){
 const normalize=html=>html
  .replace(/(href="\/assets\/style\.)[a-f0-9]{12}(\.css")/g,'$1HASH$2')
  .replace(/(src="\/assets\/app\.)[a-f0-9]{12}(\.js")/g,'$1HASH$2')
  .replace(/(src="\/(?:content-features|member-hub|website-management|pos)\.js\?v=)[a-f0-9]{12}(")/g,'$1HASH$2');
 for(const page of pages){
  const committed=execFileSync('git',['show','HEAD:public/'+page],{encoding:'utf8'});
  if(normalize(committed)!==normalize(markup.get(page)))throw Error(`Generated HTML differs beyond asset versions: ${page}`);
 }
}else{
 for(const [page,html] of markup)fs.writeFileSync(path.join(publicDir,page),html);
 // Keep the release timestamp stable across process restarts.
 const commit=releaseCommit();
 if(/^[a-f0-9]{40}$/i.test(commit)){
  fs.writeFileSync(path.join(publicDir,'..','.portal-release.json'),JSON.stringify({commit,builtAt:new Date().toISOString()}));
 }
}
