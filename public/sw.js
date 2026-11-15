'use strict';
// Network-only service worker. Never cache private tasks, member data or credentials.
// It enables home-screen installation, but an internet connection is still required.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
 if(event.request.mode==='navigate'&&event.request.method==='GET'&&new URL(event.request.url).origin===self.location.origin){
  event.respondWith(fetch(event.request));
 }
});
