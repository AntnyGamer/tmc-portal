'use strict';
// Network-only service worker. Never cache private tasks, member data or credentials.
// It enables home-screen installation, but an internet connection is still required.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('push',event=>{
 // Never display task or member names on the device lock screen.
 event.waitUntil(self.registration.showNotification('TMC Portal',{
  body:'You have a new task update or announcement. Open your portal to view it.',
  icon:'/assets/tmc-logo-222.e0b7ce65176a.webp',tag:'tmc-portal-update',
  data:{url:'/'}
 }));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async clients=>{
  const existing=clients.find(client=>new URL(client.url).origin===self.location.origin);
  if(existing){await existing.focus();return;}
  if(self.clients.openWindow)await self.clients.openWindow(self.location.origin+'/');
 }));
});
self.addEventListener('fetch',event=>{
 if(event.request.mode==='navigate'&&event.request.method==='GET'&&new URL(event.request.url).origin===self.location.origin){
  event.respondWith(fetch(event.request));
 }
});
