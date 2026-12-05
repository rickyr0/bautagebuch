/* Service Worker: liefert die App-Dateien aus dem Handy-Speicher, damit die App ohne Netz startet.
   WICHTIG: Eine neue App-Version wird NICHT von selbst übernommen. Die App liefert immer den Stand, auf den
   sie "festgepinnt" ist (Cache "pin"). Erst wenn man in der App auf "Jetzt aktualisieren" tippt, lädt die App
   die neuen Dateien und stellt den Pin um (siehe applyUpdate() in app.js).
   Diese Datei soll sich künftig möglichst nicht mehr ändern. */
const DEV = false; // Live-Version. (Dev-Version: true)
const PREFIX = DEV ? "bautagebuch-dev-" : "bautagebuch-v"; // nur eigene Caches anfassen, nie die der anderen App
const META = PREFIX + "meta"; // darin steht, welcher Datei-Stand gerade gilt

self.addEventListener("install", e => e.waitUntil(self.skipWaiting()));
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

async function pinned() { // Name des gerade gültigen Datei-Stands oder null
  try { const m = await caches.open(META); const r = await m.match("pin"); const n = r ? await r.text() : null; return n && (await caches.has(n)) ? n : null; } catch (_) { return null; }
}
self.addEventListener("fetch", e => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== location.origin) return;
  if (r.cache === "reload" || r.cache === "no-store") return; // Absichtlich frisch aus dem Netz (Update, version.json)
  e.respondWith((async () => {
    const name = await pinned();
    if (name) {
      const c = await caches.open(name);
      const hit = (await c.match(r, { ignoreSearch: true })) || (r.mode === "navigate" ? await c.match("./index.html") : null);
      if (hit) return hit;
    }
    try { return await fetch(r); } catch (_) { return new Response("Offline", { status: 503 }); }
  })());
});
