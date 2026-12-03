/* Спершу мережа, потім кеш: так після оновлення коду браузер одразу бере НОВІ файли,
   а кеш використовується лише без інтернету. (Раніше було навпаки — і старий код
   міг працювати тижнями навіть після виправлень.) */
const CACHE_NAME = "ukraine-history-local-v8";
const CORE_ASSETS = ["./", "./index.html", "./topic.html", "./admin.html", "./css/style.css", "./js/main.js", "./js/topic.js", "./js/admin.js", "./js/local-images.js", "./js/theme.js", "./js/folder-sync.js", "./js/cloud-sync.js", "./icons/icon-192.png", "./icons/icon-512.png", "./icons/apple-touch-icon.png", "./data/topics.json", "./manifest.webmanifest", "./icons/icon.svg"];
self.addEventListener("install", event => { event.waitUntil(caches.open(CACHE_NAME).then(cache => cache.addAll(CORE_ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener("activate", event => { event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(key => key !== CACHE_NAME).map(key => caches.delete(key)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", event => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(req, { cache: "no-cache" }).then(res => { // завжди перепитуємо сервер, чи файл не змінився
      if (res && res.status === 200) { const copy = res.clone(); caches.open(CACHE_NAME).then(cache => cache.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then(cached => cached || caches.match("./index.html")))
  );
});
