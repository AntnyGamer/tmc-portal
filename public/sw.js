'use strict';
// Network-only service worker. Never cache private tasks, member data or credentials.
// It enables home-screen installation, but an internet connection is still required.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
function pushDestination(raw){
 return typeof raw==='string'&&/^\/#(?:notice|announcement|hub-notice)-[1-9][0-9]{0,17}$/.test(raw)?raw:'/';
}
self.addEventListener('push',event=>{
 // Never display task or member names on the device lock screen.
 let destination='/';
 try{destination=pushDestination(event.data?.json()?.url);}catch{}
 event.waitUntil(self.registration.showNotification('TMC Portal',{
  body:'You have a new portal update.',
  icon:'/assets/tmc-logo-222.e0b7ce65176a.webp',
  ...(destination==='/'?{}:{tag:'tmc-portal-update:'+destination.slice(2,destination.lastIndexOf('-')),renotify:true}),
  data:{url:destination}
 }));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil(self.clients.matchAll({type:'window',includeUncontrolled:true}).then(async clients=>{
  const destination=pushDestination(event.notification.data?.url);
  const url=self.location.origin+destination;
  const sameOrigin=clients.filter(client=>new URL(client.url).origin===self.location.origin);
  if(destination!=='/')sameOrigin.sort((a,b)=>Number(b.url===url)-Number(a.url===url));
  for(const existing of sameOrigin){
   try{
    const client=destination==='/'||existing.url===url?existing:await existing.navigate(url);
    if(client){await client.focus();return;}
   }catch{ /* A closed or replaced client cannot be focused. */ }
  }
  if(self.clients.openWindow)await self.clients.openWindow(url);
 }));
});
self.addEventListener('fetch',event=>{
 if(event.request.mode==='navigate'&&event.request.method==='GET'&&new URL(event.request.url).origin===self.location.origin){
  event.respondWith(fetch(event.request));
 }
});
