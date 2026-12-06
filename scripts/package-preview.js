'use strict';

const fs=require('node:fs');
const path=require('node:path');

const destination=process.argv[2];
if(!destination||!path.isAbsolute(destination))throw Error('Provide an absolute destination directory.');

const roots=['server.js','package.json','content','public','src','scripts/seed-preview.js','video-worker','node_modules'];
const destinationRoot=path.resolve(destination);
let entries=0,totalBytes=0;

function copyTree(source,target,relative){
 const info=fs.lstatSync(source);
 if(info.isSymbolicLink())throw Error(`Preview package contains a symbolic link: ${relative}`);
 if(info.isDirectory()){
  if(path.basename(source)==='.bin'&&relative.split(path.sep).includes('node_modules'))return;
  fs.mkdirSync(target,{recursive:true,mode:0o755});
  for(const name of fs.readdirSync(source).sort())copyTree(path.join(source,name),path.join(target,name),path.join(relative,name));
  return;
 }
 if(!info.isFile())throw Error(`Preview package contains a non-file entry: ${relative}`);
 entries++;
 totalBytes+=info.size;
 if(entries>100_000||totalBytes>400*1024*1024)throw Error('Preview package exceeds its file or size limit.');
 fs.mkdirSync(path.dirname(target),{recursive:true,mode:0o755});
 fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);
 fs.chmodSync(target,0o644);
}

fs.mkdirSync(destinationRoot,{recursive:true});
for(const name of roots){
 const source=path.resolve(name);
 if(!source.startsWith(process.cwd()+path.sep)&&source!==path.resolve('server.js'))
  throw Error(`Invalid preview package source: ${name}`);
 copyTree(source,path.join(destinationRoot,name),name);
}
console.log(`Packaged ${entries} files (${totalBytes} bytes).`);
