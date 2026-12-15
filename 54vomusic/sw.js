// Offline support. The DJ library itself is kept in IndexedDB, so its big files are not cached here.
const C = '54vomusic-v11';
const FILES = ['./', 'index.html', 'styles.css', 'main.js', 'manifest.json', 'icon.svg', 'icon-192.png', 'icon-512.png', 'core/fingerprint.js', 'core/tracklist.js', 'core/game.js', 'core/store.js', 'core/libdb.js', 'core/pack.js', 'core/remote-lib.js', 'core/identify.js', 'core/setinfo.js', 'core/sc-button.js'];
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(C).then((c) => c.addAll(FILES))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== C).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET' || e.request.url.includes('/library/')) return;
  e.respondWith(fetch(e.request).then((r) => { const cp = r.clone(); caches.open(C).then((c) => c.put(e.request, cp)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true })));
});
