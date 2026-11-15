'use strict';
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const publicDir=path.join(__dirname,'..','public');
fs.mkdirSync(path.join(publicDir,'assets'),{recursive:true});
let html=fs.readFileSync(path.join(publicDir,'index.html'),'utf8');
for(const [name,extension] of [['app','js'],['style','css']]){
 const bytes=fs.readFileSync(path.join(publicDir,`${name}.${extension}`));
 const hash=crypto.createHash('sha256').update(bytes).digest('hex').slice(0,12);
 const target=`/assets/${name}.${hash}.${extension}`;
 fs.writeFileSync(path.join(publicDir,target),bytes);
 const pattern=name==='app'?/src="\/(?:assets\/)?app(?:\.[a-f0-9]{12})?\.js(?:\?v=\d+)?"/:/href="\/(?:assets\/)?style(?:\.[a-f0-9]{12})?\.css(?:\?v=\d+)?"/;
 html=html.replace(pattern,`${name==='app'?'src':'href'}="${target}"`);
}
fs.writeFileSync(path.join(publicDir,'index.html'),html);
