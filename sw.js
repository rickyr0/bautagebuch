/* Service Worker: legt die App-Dateien im Handy ab, damit sie ohne Netz startet.
   Bei einer neuen App-Version die Zahl bei CACHE erhöhen. */
const CACHE = "bautagebuch-v12";
const FILES = ["./", "./index.html", "./app.js", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png", "./apple-touch-icon.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Erst das Netz fragen (damit Updates ankommen), nach 3 Sekunden oder ohne Netz aus dem Speicher laden.
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const net = fetch(r).then(res => { if (res.ok) c.put(r, res.clone()); return res; });
    net.catch(() => {});
    try {
      return await Promise.race([net, new Promise((_, rej) => setTimeout(rej, 3000))]);
    } catch (_) {
      const hit = (await c.match(r, { ignoreSearch: true })) || (r.mode === "navigate" ? await c.match("./index.html") : null);
      return hit || new Response("Offline", { status: 503 });
    }
  })());
});
