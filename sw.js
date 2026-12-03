const scope = self.registration.scope;
const CACHE_PREFIX = 'phenaki-o-matic-pages:' + scope + ':';
const CACHE = CACHE_PREFIX + 'lite-2';
const ASSETS = [
  './','./index.html','./styles.css?lite=1','./app.mjs?lite=2','./manifest.webmanifest?lite=1',
  './vision.mjs?lite=2','./vision-worker.mjs?lite=2','./tracking.mjs?lite=2','./projection.mjs?lite=2','./color-evidence.mjs','./recording.mjs',
  './icon-192.png','./icon-512.png','./icon-maskable.png','./phenaki-template.pdf'
];
const assetURLs = new Set(ASSETS.map(path => new URL(path,self.registration.scope).href));
self.addEventListener('install',event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(ASSETS)).then(() => self.skipWaiting()));
});
self.addEventListener('activate',event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(CACHE_PREFIX) && key !== CACHE).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});
self.addEventListener('fetch',event => {
  if (event.request.method !== 'GET') return;
  if (event.request.mode === 'navigate' && event.request.url.startsWith(self.registration.scope)) {
    event.respondWith(fetch(event.request).catch(() => caches.open(CACHE).then(cache => cache.match(new URL('./index.html',scope)))));
  } else if (assetURLs.has(event.request.url)) {
    event.respondWith(caches.open(CACHE).then(cache => cache.match(event.request)).then(saved => saved || fetch(event.request)));
  }
});
