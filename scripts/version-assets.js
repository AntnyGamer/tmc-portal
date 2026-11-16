'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const publicDir=path.join(__dirname,'..','public');
fs.mkdirSync(path.join(publicDir,'assets'),{recursive:true});
const pages=['index.html','roles.html'].filter(name=>fs.existsSync(path.join(publicDir,name)));
const markup=new Map(pages.map(name=>[name,fs.readFileSync(path.join(publicDir,name),'utf8')]));
for(const [name,extension] of [['app','js'],['style','css']]){
 const bytes=fs.readFileSync(path.join(publicDir,`${name}.${extension}`));
 const hash=crypto.createHash('sha256').update(bytes).digest('hex').slice(0,12);
 const target=`/assets/${name}.${hash}.${extension}`;
 const assetsDir=path.join(publicDir,'assets');
 fs.writeFileSync(path.join(publicDir,target),bytes);
 // Only current fingerprints are referenced by the generated HTML pages.
 // Do not accumulate stale build output across local/deploy rebuilds.
 const fingerprint=new RegExp('^'+name+'\\.[0-9a-f]{12}\\.'+extension+'
 const pattern=name==='app'?/src="\/(?:assets\/)?app(?:\.[a-f0-9]{12})?\.js(?:\?v=\d+)?"/:/href="\/(?:assets\/)?style(?:\.[a-f0-9]{12})?\.css(?:\?v=\d+)?"/;
 for(const [page,html] of markup)markup.set(page,html.replace(pattern,`${name==='app'?'src':'href'}="${target}"`));
}
// A changed content module needs a new URL because non-fingerprinted assets
// are otherwise cached by browsers for one hour.
const contentBytes=fs.readFileSync(path.join(publicDir,'content-features.js'));
const contentVersion=crypto.createHash('sha1').update(`blob ${contentBytes.length}\0`).update(contentBytes).digest('hex').slice(0,12);
for(const [page,html] of markup)markup.set(page,html.replace(
 /src="\/content-features\.js(?:\?v=[a-f0-9]+)?"/,`src="/content-features.js?v=${contentVersion}"`));
for(const [page,html] of markup)fs.writeFileSync(path.join(publicDir,page),html);
);
 for(const file of fs.readdirSync(assetsDir)){
  if(file!==path.basename(target)&&fingerprint.test(file))fs.unlinkSync(path.join(assetsDir,file));
 }
 const pattern=name==='app'?/src="\/(?:assets\/)?app(?:\.[a-f0-9]{12})?\.js(?:\?v=\d+)?"/:/href="\/(?:assets\/)?style(?:\.[a-f0-9]{12})?\.css(?:\?v=\d+)?"/;
 for(const [page,html] of markup)markup.set(page,html.replace(pattern,`${name==='app'?'src':'href'}="${target}"`));
}
// A changed content module needs a new URL because non-fingerprinted assets
// are otherwise cached by browsers for one hour.
const contentBytes=fs.readFileSync(path.join(publicDir,'content-features.js'));
const contentVersion=crypto.createHash('sha1').update(`blob ${contentBytes.length}\0`).update(contentBytes).digest('hex').slice(0,12);
for(const [page,html] of markup)markup.set(page,html.replace(
 /src="\/content-features\.js(?:\?v=[a-f0-9]+)?"/,`src="/content-features.js?v=${contentVersion}"`));
for(const [page,html] of markup)fs.writeFileSync(path.join(publicDir,page),html);
