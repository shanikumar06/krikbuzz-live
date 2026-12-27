// Offline support: network first, fall back to the last good copy.
const CACHE = 'krikbuzz-v5';
const SHELL = ['/', '/app.js', '/studio.js', '/styles.css', '/manifest.webmanifest', '/icon.svg'];
const OFFLINE_API = ['/api/matches/demo', '/api/matches/demo/scorecard'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll([...SHELL, '/api/matches/demo/scorecard'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== location.origin) return;
  if (!SHELL.includes(url.pathname) && !OFFLINE_API.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const response = await fetch(event.request);
      if (response.ok) await cache.put(url.pathname, response.clone());
      return response;
    } catch {
      return (await cache.match(url.pathname)) ?? Response.error();
    }
  })());
});

self.addEventListener('push', (event) => {
  const data = event.data?.json() ?? { title: 'Krikbuzz Live', body: '' };
  event.waitUntil((async()=>{
    const tag=data.testId?'push-test':'wicket';
    await self.registration.showNotification(data.title,{body:data.body,icon:'/icon.svg',tag});
    if(data.testId && (await self.registration.getNotifications({tag})).length){
      for(const client of await self.clients.matchAll({type:'window',includeUncontrolled:true}))client.postMessage({testId:data.testId});
    }
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow('/'));
});
