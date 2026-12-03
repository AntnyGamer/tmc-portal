'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {isVideo,workerOrigin,ready,signTicket,verifyTicket,TICKET_LIFETIME}=require('../src/video/video-tickets');
const secret='a'.repeat(64);
const file={id:'1saPzq4v1GdKX6T23bYT',mimeType:'video/mp4',size:1024*1024*1024};
const user={sid:'f'.repeat(64),personId:'10',version:2,gateType:'leadership'};
test('video support accepts large videos but not regular resources',()=>{
 assert.equal(isVideo(file),true);
 assert.equal(isVideo({...file,mimeType:'image/png'}),false);
 assert.equal(isVideo({...file,size:undefined}),false);
 assert.equal(workerOrigin('https://tmc-private-video.example.workers.dev'),'https://tmc-private-video.example.workers.dev');
 assert.equal(workerOrigin('https://evil.example/path'),null);
 assert.equal(ready('https://video.example.org','short'),false);
 assert.equal(ready('https://video.example.org',secret),true);
 for(const mimeType of ['video/webm','video/quicktime'])assert.equal(isVideo({...file,mimeType}),true);
 for(const size of [0,-1,1.5,Infinity,'invalid'])assert.equal(isVideo({...file,size}),false);
 for(const value of ['http://video.example.org','https://user@video.example.org','https://video.example.org?x=1','https://video.example.org#x'])
  assert.equal(ready(value,secret),false);
});
test('scoped signed video URLs are tamper-resistant and expire',()=>{
 const now=1000000;
 const {ticket,expiresAt}=signTicket({file,scope:'admin',mode:'download',user,userAgent:'TEST AGENT',secret,now});
 const verified=verifyTicket(ticket,secret,'TEST AGENT',now+1);
 assert.equal(verified.id,file.id);
 assert.equal(verified.scope,'admin');
 assert.equal(verified.mode,'download');
 assert.equal(verified.personId,'10');
 assert.equal(expiresAt,now+TICKET_LIFETIME);
 assert.equal(verifyTicket(ticket,secret,'DIFFERENT AGENT',now+1),null);
 assert.equal(verifyTicket(ticket,secret,'TEST AGENT',expiresAt),null);
 const [payload,signature]=ticket.split('.');
 const tampered=payload+'.'+(signature[0]==='a'?'b':'a')+signature.slice(1);
 assert.equal(verifyTicket(tampered,secret,'TEST AGENT',now+1),null);
 assert.equal(verifyTicket(ticket,'wrong','TEST AGENT',now+1),null);
});
