'use strict';
const qrcode=require('qrcode-generator');

function makeQR(value){
 const qr=qrcode(0,'M');
 qr.addData(value,'Byte');
 qr.make();
 return qr;
}

module.exports={makeQR};
