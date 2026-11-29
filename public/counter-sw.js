/*
 * Service worker for the attendance counter (scope /counter).
 *
 * It only makes the counter app OPEN without internet:
 *   - the /counter page: network first, the last good copy when offline
 *   - /_next/static files (content-hashed, never change): cache first
 * Student data and the offline scan queue live in IndexedDB (see
 * src/lib/counter-store.ts), never in this cache. API calls pass through.
 */
const VERSION = "counter-v1";
const PAGE = "/counter";
const MAX_STATIC = 400;

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key.startsWith("counter-") && key !== VERSION) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

const cacheable = (res) => res && res.ok && res.type === "basic" && !res.redirected;

async function putStatic(cache, req, res) {
  await cache.put(req, res);
  const keys = await cache.keys();
  const statics = keys.filter((k) => new URL(k.url).pathname.startsWith("/_next/static/"));
  for (const k of statics.slice(0, Math.max(0, statics.length - MAX_STATIC))) await cache.delete(k);
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === "navigate" && url.pathname === PAGE) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(VERSION);
        try {
          const res = await fetch(req);
          if (cacheable(res)) await cache.put(PAGE, res.clone());
          return res;
        } catch {
          return (
            (await cache.match(PAGE)) ||
            new Response("<!doctype html><meta charset=utf-8><title>Offline</title><p style=\"font:16px system-ui;padding:2rem\">No connection, and the counter has not been opened on this computer before. Connect to the internet once and open the counter again.</p>", {
              headers: { "Content-Type": "text/html; charset=utf-8" },
            })
          );
        }
      })(),
    );
    return;
  }

  if (url.pathname.startsWith("/_next/static/") || url.pathname === "/icon.svg" || url.pathname === "/counter.webmanifest") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(VERSION);
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (cacheable(res)) await putStatic(cache, req, res.clone());
        return res;
      })(),
    );
  }
});

/* The page sends the files it already loaded (before this worker took over). */
self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type !== "precache" || !Array.isArray(data.urls)) return;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(VERSION);
      for (const u of data.urls.slice(0, 200)) {
        try {
          const url = new URL(u, self.location.origin);
          if (url.origin !== self.location.origin) continue;
          if (url.pathname === PAGE) {
            const res = await fetch(PAGE, { credentials: "same-origin" });
            if (cacheable(res)) await cache.put(PAGE, res);
          } else if (url.pathname.startsWith("/_next/static/") && !(await cache.match(url.href))) {
            const res = await fetch(url.href);
            if (cacheable(res)) await putStatic(cache, url.href, res);
          }
        } catch {
          /* try again next time */
        }
      }
    })(),
  );
});
