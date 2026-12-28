importScripts('assets.js');
self.addEventListener('install', e => e.waitUntil(
  caches.open(CT_CACHE).then(c => c.addAll(CT_ASSETS.map(a => new Request(a, { cache: 'reload' }))))));
// 自分のキャッシュだけを整理する（同じ配信元にある別アプリには触れない）
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('charttrace-claude-') && k !== CT_CACHE) await caches.delete(k);
  await clients.claim();
})()));
self.addEventListener('message', e => { if (e.data === 'apply') self.skipWaiting(); });
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CT_CACHE);
    const hit = await c.match(e.request.mode === 'navigate' ? 'index.html' : e.request, { ignoreSearch: true });
    return hit ?? fetch(e.request);
  })());
});
