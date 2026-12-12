/* Splitly service worker.
 *
 * Deliberately conservative so a new deploy is never hidden behind stale UI:
 *  - Page navigations are ALWAYS network-first and never cached. Only if the network itself fails do we show /offline.
 *  - /api/* and every non-GET request (Server Actions, form posts) go straight to the network untouched.
 *  - Only immutable, content-hashed /_next/static/* files and the app icons are cached.
 *  - The worker activates immediately (skipWaiting + clients.claim) and prunes old cache versions.
 */
const VERSION = "v1";
const PRECACHE = "splitly-precache-" + VERSION;
const STATIC = "splitly-static-" + VERSION;
const OFFLINE_URL = "/offline";
const PRECACHE_URLS = [
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-192.png",
  "/icons/icon-maskable-512.png",
  "/icons/apple-touch-icon.png",
];
const MAX_STATIC_ENTRIES = 200;

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(PRECACHE);
      // The offline page is required (a failed install is retried later); icons are best-effort.
      const offline = await fetch(new Request(OFFLINE_URL, { cache: "reload", credentials: "omit" }));
      if (!offline.ok || offline.redirected) throw new Error("offline page unavailable");
      await cache.put(OFFLINE_URL, offline);
      await Promise.all(
        PRECACHE_URLS.map(async (url) => {
          try {
            const res = await fetch(url, { cache: "reload" });
            if (res.ok) await cache.put(url, res);
          } catch {
            /* ignore: icons get cached on first use */
          }
        }),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keep = [PRECACHE, STATIC];
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith("splitly-") && !keep.includes(n)).map((n) => caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // Server Actions / form posts: never touched
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return; // never cached
  if (req.headers.has("range")) return;

  if (req.mode === "navigate") {
    event.respondWith(handleNavigation(req, url));
    return;
  }
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(cacheFirst(req));
    return;
  }
  if (url.pathname.startsWith("/icons/") || url.pathname === "/favicon.ico") {
    event.respondWith(staleWhileRevalidate(req));
    return;
  }
  // Everything else (RSC payload fetches, /_next/image, data) goes to the network as normal.
});

async function handleNavigation(req, url) {
  try {
    return await fetch(req);
  } catch {
    const cache = await caches.open(PRECACHE);
    const offline = await cache.match(OFFLINE_URL);
    if (url.pathname === OFFLINE_URL) {
      return offline || offlineFallbackResponse();
    }
    if (offline) {
      // Redirect to the offline page (keeping where the user was heading) so the URL, and
      // the Next.js hydration state, agree with the page being shown. Retry returns to `from`.
      const from = url.pathname + url.search;
      return Response.redirect(new URL(OFFLINE_URL + "?from=" + encodeURIComponent(from), self.location.origin).href, 302);
    }
    return offlineFallbackResponse();
  }
}

function offlineFallbackResponse() {
  return new Response(
    '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Offline</title>' +
      '<body style="font-family:system-ui;text-align:center;padding:4rem 1rem"><h1>You are offline</h1>' +
      '<p>Check your connection and try again.</p><button onclick="location.reload()">Retry</button></body>',
    { status: 503, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } },
  );
}

async function cacheFirst(req) {
  const cache = await caches.open(STATIC);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === "basic") {
    await cache.put(req, res.clone());
    trim(cache, MAX_STATIC_ENTRIES);
  }
  return res;
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(PRECACHE);
  const hit = await cache.match(req);
  const network = fetch(req)
    .then(async (res) => {
      if (res.ok && res.type === "basic") await cache.put(req, res.clone());
      return res;
    })
    .catch(() => undefined);
  if (hit) {
    network.catch(() => undefined);
    return hit;
  }
  return (await network) || Response.error();
}

async function trim(cache, max) {
  const keys = await cache.keys();
  for (let i = 0; i < keys.length - max; i++) await cache.delete(keys[i]);
}
