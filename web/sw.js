// Offline cache. The deploy workflow replaces __VERSION__, so each release installs a fresh copy.
const CACHE = "kiem-ke-__VERSION__";
const FILES = [
  "./", "style.css", "manifest.webmanifest", "icon-180.png",
  "js/app.js", "js/catalog.js", "js/count-form.js", "js/counting.js", "js/dom.js", "js/scanner.js", "js/store.js", "js/template.js", "js/unlisted.js", "js/xlsx.js",
  "vendor/fflate.js", "vendor/zxing-reader.js", "vendor/zxing_reader.wasm",
];

self.addEventListener("install", (event) => {
  // "reload" skips the HTTP cache, which could still hold files from the previous release.
  const requests = FILES.map((f) => new Request(f, { cache: "reload" }));
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(requests)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  const removeOld = async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((n) => n.startsWith("kiem-ke-") && n !== CACHE).map((n) => caches.delete(n)));
    await self.clients.claim();
  };
  event.waitUntil(removeOld());
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;
  const answer = async () => {
    const cache = await caches.open(CACHE);
    return (await cache.match(event.request, { ignoreSearch: true })) ?? fetch(event.request);
  };
  event.respondWith(answer());
});
