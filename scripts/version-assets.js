'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const publicDir=path.join(__dirname,'..','public');
fs.mkdirSync(path.join(publicDir,'assets'),{recursive:true});
const pages=['index.html','roles.html','member-rules.html'].filter(name=>fs.existsSync(path.join(publicDir,name)));
const markup=new Map(pages.map(name=>[name,fs.readFileSync(path.join(publicDir,name),'utf8')]));
for(const [name,extension] of [['app','js'],['style','css']]){
 const bytes=fs.readFileSync(path.join(publicDir,`${name}.${extension}`));
 const hash=crypto.createHash('sha256').update(bytes).digest('hex').slice(0,12);
 const target=`/assets/${name}.${hash}.${extension}`;
 fs.writeFileSync(path.join(publicDir,target),bytes);
 const pattern=name==='app'?/src="\/(?:assets\/)?app(?:\.[a-f0-9]{12})?\.js(?:\?v=\d+)?"/:/href="\/(?:assets\/)?style(?:\.[a-f0-9]{12})?\.css(?:\?v=\d+)?"/;
 for(const [page,html] of markup)markup.set(page,html.replace(pattern,`${name==='app'?'src':'href'}="${target}"`));
}
for(const [page,html] of markup)fs.writeFileSync(path.join(publicDir,page),html);
