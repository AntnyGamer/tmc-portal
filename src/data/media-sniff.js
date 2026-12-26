'use strict';
const PNG_MAGIC=Buffer.from('89504e470d0a1a0a','hex');

// Streaming Drive previews only have the header. Uploads also require framing.
function imageSignature(bytes){
 if(bytes.subarray(0,8).equals(PNG_MAGIC))return 'image/png';
 if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
 if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'image/webp';
 return null;
}
function uploadedImageType(bytes){
 const mime=imageSignature(bytes);
 if(mime==='image/png'&&bytes.length>=24&&bytes.toString('ascii',12,16)==='IHDR')return mime;
 if(mime==='image/jpeg'&&bytes.length>=4&&bytes.at(-2)===255&&bytes.at(-1)===217)return mime;
 if(mime==='image/webp'&&bytes.length>=16)return mime;
 return null;
}
module.exports={imageSignature,uploadedImageType};
