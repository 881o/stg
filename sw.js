'use strict';
const PREFIX = 'shinzai-stg-';
const VERSION = PREFIX + 'v1';
const TIMEOUT_MS = 4000; // 回線が極端に遅いときはキャッシュに切り替える

const CORE = ['./', './index.html', './style.css', './app.js', './manifest.webmanifest'];
const OPTIONAL = ['./image/icon.png']; // 取得に失敗してもインストールは続行

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(VERSION);
    const fresh = (url) => new Request(url, { cache: 'reload' });
    await cache.addAll(CORE.map(fresh));
    await Promise.allSettled(OPTIONAL.map((url) => cache.add(fresh(url))));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // 同じオリジンの他アプリのキャッシュは消さない
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith(PREFIX) && n !== VERSION).map((n) => caches.delete(n)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET' || new URL(request.url).origin !== self.location.origin) return;

  const network = (async () => {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.status === 200) {
      const cache = await caches.open(VERSION);
      await cache.put(request, response.clone()).catch(() => {});
    }
    return response;
  })();

  // タイムアウトで先にキャッシュを返しても、裏でキャッシュ更新は完了させる
  event.waitUntil(network.catch(() => {}));
  event.respondWith(networkFirst(request, network));
});

async function fromCache(request) {
  const cache = await caches.open(VERSION);
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  return request.mode === 'navigate' ? cache.match('./index.html') : undefined;
}

async function networkFirst(request, network) {
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(resolve, TIMEOUT_MS); });
  try {
    const response = await Promise.race([network, timeout]);
    if (response && response.status < 500) return response;
    return (await fromCache(request)) || response || (await network);
  } catch {
    return (await fromCache(request)) || Response.error();
  } finally {
    clearTimeout(timer);
  }
}
