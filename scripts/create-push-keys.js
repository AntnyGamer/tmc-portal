'use strict';
// Run once, then save the two generated values as host environment variables.
// Do not commit real private keys.
const {generateKeys}=require('../src/notifications/push-alerts');
const keys=generateKeys();
console.log('VAPID_PUBLIC_KEY='+keys.publicKey);
console.log('VAPID_PRIVATE_KEY='+keys.privateKey);
