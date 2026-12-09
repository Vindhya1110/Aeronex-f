/* Aeronex service worker: lets the portals open offline (app shell only), and shows alert notifications on this device.
   It never caches /v1/* API responses (air-quality data must be live) and has no push server: alerts are fetched by the open page. */
const CACHE = "aeronex-shell-v3";
const SHELL = ["index.html", "style.css", "portal.css", "twin.css", "app.js", "views.js", "common.js", "config.js", "myalerts.js", "control.js", "favicon.svg", "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/v1/") || url.pathname.startsWith("/app/") || url.pathname === "/healthz") return;   // data and dashboard: always the network
  e.respondWith(fetch(req).then((r) => { if (r.ok && SHELL.some((s) => url.pathname.endsWith(s))) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return r; })
    .catch(() => caches.match(req).then((hit) => hit || (req.mode === "navigate" ? caches.match("index.html") : Response.error()))));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const target = (e.notification.data && e.notification.data.url) || "/#myalerts";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((cs) => {
    for (const c of cs) { if ("focus" in c) { c.focus(); if ("navigate" in c) c.navigate(target).catch(() => {}); return; } }
    return self.clients.openWindow(target);
  }));
});
