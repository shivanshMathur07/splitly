import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import manifest from "../src/app/manifest";
import nextConfig from "../next.config";
import {
  INSTALL_DISMISS_DAYS,
  detectPlatform,
  isDismissalActive,
  isIosDevice,
  isStandaloneDisplay,
  parseDismissedAt,
  safeReturnPath,
  shouldRegisterServiceWorker,
  shouldShowInstallBanner,
  type BannerInput,
} from "../src/lib/pwa";

const root = path.join(__dirname, "..");
const DAY = 24 * 60 * 60 * 1000;

const UA = {
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/124.0.0.0 Mobile/15E148 Safari/604.1",
  iphoneFirefox: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/124.0 Mobile/15E148 Safari/605.1.15",
  ipadOs: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  androidChrome: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
  macSafari: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Safari/605.1.15",
  winChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
};

describe("platform detection", () => {
  it("recognises iOS Safari, other iOS browsers, iPadOS, Android and desktop", () => {
    expect(detectPlatform(UA.iphoneSafari, "iPhone", 5)).toBe("ios-safari");
    expect(detectPlatform(UA.iphoneChrome, "iPhone", 5)).toBe("ios-other");
    expect(detectPlatform(UA.iphoneFirefox, "iPhone", 5)).toBe("ios-other");
    expect(detectPlatform(UA.ipadOs, "MacIntel", 5)).toBe("ios-safari");
    expect(detectPlatform(UA.androidChrome, "Linux armv81", 5)).toBe("android");
    expect(detectPlatform(UA.winChrome, "Win32", 0)).toBe("desktop");
  });
  it("does not mistake a real Mac (no touch screen) for an iPad", () => {
    expect(isIosDevice(UA.macSafari, "MacIntel", 0)).toBe(false);
    expect(detectPlatform(UA.macSafari, "MacIntel", 0)).toBe("desktop");
  });
});

describe("standalone detection", () => {
  it("is installed when any display-mode or navigator.standalone says so", () => {
    expect(isStandaloneDisplay({})).toBe(false);
    expect(isStandaloneDisplay({ displayModeStandalone: false, navigatorStandalone: false })).toBe(false);
    expect(isStandaloneDisplay({ displayModeStandalone: true })).toBe(true);
    expect(isStandaloneDisplay({ navigatorStandalone: true })).toBe(true);
    expect(isStandaloneDisplay({ displayModeOther: true })).toBe(true);
  });
});

describe("install banner dismissal", () => {
  const now = Date.UTC(2026, 11, 12);
  it("parses stored timestamps defensively", () => {
    expect(parseDismissedAt(null, now)).toBeNull();
    expect(parseDismissedAt("", now)).toBeNull();
    expect(parseDismissedAt("abc", now)).toBeNull();
    expect(parseDismissedAt("-5", now)).toBeNull();
    expect(parseDismissedAt(String(now + DAY), now)).toBeNull(); // clock skew / tampering
    expect(parseDismissedAt(String(now - DAY), now)).toBe(now - DAY);
  });
  it("hides for 7 days, then shows again", () => {
    expect(INSTALL_DISMISS_DAYS).toBe(7);
    expect(isDismissalActive(null, now)).toBe(false);
    expect(isDismissalActive(now - 6 * DAY, now)).toBe(true);
    expect(isDismissalActive(now - 7 * DAY, now)).toBe(false);
    expect(isDismissalActive(now - 30 * DAY, now)).toBe(false);
  });
  const base: BannerInput = { platform: "android", standalone: false, canPrompt: true, dismissedAt: null, now, pathname: "/" };
  it("shows on Android only once the install prompt is available", () => {
    expect(shouldShowInstallBanner(base)).toBe(true);
    expect(shouldShowInstallBanner({ ...base, canPrompt: false })).toBe(false);
  });
  it("shows the iOS guide without any prompt event", () => {
    expect(shouldShowInstallBanner({ ...base, platform: "ios-safari", canPrompt: false })).toBe(true);
    expect(shouldShowInstallBanner({ ...base, platform: "ios-other", canPrompt: false })).toBe(true);
  });
  it("stays hidden when installed, dismissed, or on auth/offline screens", () => {
    expect(shouldShowInstallBanner({ ...base, standalone: true })).toBe(false);
    expect(shouldShowInstallBanner({ ...base, dismissedAt: now - DAY })).toBe(false);
    expect(shouldShowInstallBanner({ ...base, dismissedAt: now - 8 * DAY })).toBe(true);
    for (const p of ["/offline", "/login", "/welcome", "/auth/verify"]) expect(shouldShowInstallBanner({ ...base, pathname: p })).toBe(false);
  });
});

describe("service worker registration rules", () => {
  it("needs production and HTTPS or localhost", () => {
    expect(shouldRegisterServiceWorker({ isProduction: true, protocol: "https:", hostname: "splitly.example" })).toBe(true);
    expect(shouldRegisterServiceWorker({ isProduction: true, protocol: "http:", hostname: "localhost" })).toBe(true);
    expect(shouldRegisterServiceWorker({ isProduction: true, protocol: "http:", hostname: "192.168.1.5" })).toBe(false);
    expect(shouldRegisterServiceWorker({ isProduction: false, protocol: "https:", hostname: "splitly.example" })).toBe(false);
  });
});

describe("offline return path", () => {
  it("only allows same-site relative paths", () => {
    expect(safeReturnPath("/groups/3?tab=x")).toBe("/groups/3?tab=x");
    expect(safeReturnPath(null)).toBe("/");
    expect(safeReturnPath("https://evil.example")).toBe("/");
    expect(safeReturnPath("//evil.example")).toBe("/");
    expect(safeReturnPath("/\\evil.example")).toBe("/");
    expect(safeReturnPath("/offline?from=/x")).toBe("/");
  });
});

describe("web app manifest", () => {
  const m = manifest();
  it("has installability metadata", () => {
    expect(m.name).toBeTruthy();
    expect(m.short_name).toBe("Splitly");
    expect(m.description).toBeTruthy();
    expect(m.start_url).toBe("/");
    expect(m.scope).toBe("/");
    expect(m.display).toBe("standalone");
    expect(m.orientation).toBe("portrait");
    expect(m.theme_color).toMatch(/^#[0-9a-f]{6}$/i);
    expect(m.background_color).toMatch(/^#[0-9a-f]{6}$/i);
  });
  it("lists any + maskable icons at 192/512 and the 180 apple icon, and the files exist with the right size", () => {
    const icons = m.icons ?? [];
    const has = (sizes: string, purpose: string) => icons.some((i) => i.sizes === sizes && (i.purpose ?? "any") === purpose);
    expect(has("192x192", "any")).toBe(true);
    expect(has("512x512", "any")).toBe(true);
    expect(has("192x192", "maskable")).toBe(true);
    expect(has("512x512", "maskable")).toBe(true);
    expect(has("180x180", "any")).toBe(true);
    for (const i of icons) {
      const buf = fs.readFileSync(path.join(root, "public", i.src));
      expect(buf.subarray(1, 4).toString()).toBe("PNG");
      const [w, h] = i.sizes!.split("x").map(Number);
      expect([buf.readUInt32BE(16), buf.readUInt32BE(20)]).toEqual([w, h]);
    }
  });
  it("keeps shortcuts inside the scope", () => {
    for (const s of m.shortcuts ?? []) expect(s.url.startsWith("/")).toBe(true);
  });
});

describe("next.config headers", () => {
  it("serves /sw.js uncached, as JavaScript, with root scope", async () => {
    const rules = await nextConfig.headers!();
    const sw = rules.find((r) => r.source === "/sw.js");
    expect(sw).toBeTruthy();
    const h = Object.fromEntries(sw!.headers.map((x) => [x.key.toLowerCase(), x.value]));
    expect(h["cache-control"]).toBe("no-cache, no-store, must-revalidate");
    expect(h["content-type"]).toBe("application/javascript; charset=utf-8");
    expect(h["service-worker-allowed"]).toBe("/");
  });
});

// ---- Run the real public/sw.js against a fake worker environment ----
type Handler = (e: unknown) => void;
function loadWorker(opts: { online: boolean; offlineCached?: boolean }) {
  const listeners: Record<string, Handler> = {};
  const store = new Map<string, Map<string, Response>>();
  const origin = "https://splitly.test";
  const norm = (r: Request | string) => new URL(typeof r === "string" ? r : r.url, origin).pathname + new URL(typeof r === "string" ? r : r.url, origin).search;
  const cacheApi = {
    async open(name: string) {
      if (!store.has(name)) store.set(name, new Map());
      const m = store.get(name)!;
      return {
        put: async (r: Request | string, res: Response) => void m.set(norm(r), res),
        match: async (r: Request | string) => m.get(norm(r))?.clone(),
        keys: async () => [...m.keys()].map((k) => new Request(origin + k)),
        delete: async (r: Request | string) => m.delete(norm(r)),
      };
    },
    keys: async () => [...store.keys()],
    delete: async (n: string) => store.delete(n),
  };
  const state = { online: opts.online, skipWaiting: 0, claimed: 0, fetched: [] as string[] };
  const fakeFetch = async (r: Request | string) => {
    const p = norm(r);
    state.fetched.push(p);
    if (!state.online) throw new TypeError("Failed to fetch");
    const res = new Response("net:" + p, { status: 200 });
    Object.defineProperty(res, "type", { value: "basic" });
    return res;
  };
  // Browsers resolve relative URLs against the worker's origin; Node's Request wants them absolute.
  class BrowserRequest extends Request {
    constructor(input: string | Request, init?: RequestInit) {
      super(typeof input === "string" ? new URL(input, origin).href : input, init);
    }
  }
  const self = {
    location: { origin },
    addEventListener: (t: string, h: Handler) => {
      listeners[t] = h;
    },
    skipWaiting: async () => void state.skipWaiting++,
    clients: { claim: async () => void state.claimed++ },
  };
  const ctx = vm.createContext({ self, caches: cacheApi, fetch: fakeFetch, Response, Request: BrowserRequest, URL, Headers, Promise, console });
  vm.runInContext(fs.readFileSync(path.join(root, "public", "sw.js"), "utf8"), ctx);
  if (opts.offlineCached) store.set("splitly-precache-v1", new Map([["/offline", new Response("<h1>offline</h1>")]]));
  const fire = async (type: string, extra: Record<string, unknown> = {}) => {
    let waited: Promise<unknown> | undefined;
    let responded: Promise<Response> | undefined;
    listeners[type]({ ...extra, waitUntil: (p: Promise<unknown>) => (waited = p), respondWith: (p: Promise<Response>) => (responded = Promise.resolve(p)) });
    await waited;
    return responded ? await responded : undefined;
  };
  const request = (url: string, init: RequestInit & { mode?: RequestMode } = {}) => {
    // Request can't be constructed in navigate mode outside a browser, so use the fields sw.js reads.
    return { url: origin + url, method: init.method ?? "GET", mode: init.mode ?? "no-cors", headers: new Headers(init.headers) } as unknown as Request;
  };
  return { fire, state, store, request, listeners };
}

describe("public/sw.js", () => {
  it("precaches /offline and icons on install, then activates immediately", async () => {
    const w = loadWorker({ online: true });
    await w.fire("install");
    const pre = w.store.get("splitly-precache-v1")!;
    expect(pre.has("/offline")).toBe(true);
    expect(pre.has("/icons/icon-192.png")).toBe(true);
    expect(pre.has("/icons/apple-touch-icon.png")).toBe(true);
    expect(w.state.skipWaiting).toBe(1);
    await w.fire("activate");
    expect(w.state.claimed).toBe(1);
  });
  it("prunes old splitly caches on activate but leaves unrelated ones", async () => {
    const w = loadWorker({ online: true });
    for (const n of ["splitly-static-v0", "splitly-precache-v0", "other-app"]) w.store.set(n, new Map());
    await w.fire("install");
    await w.fire("activate");
    expect([...w.store.keys()].sort()).toEqual(["other-app", "splitly-precache-v1"]);
  });
  it("never intercepts non-GET, /api/*, cross-origin or range requests", async () => {
    const w = loadWorker({ online: true });
    for (const req of [
      w.request("/groups", { method: "POST", body: "x" }),
      w.request("/api/health"),
      w.request("/api/anything/else"),
      { url: "https://cdn.example/x.js", method: "GET", mode: "no-cors", headers: new Headers() } as unknown as Request,
      w.request("/_next/static/a.js", { headers: { range: "bytes=0-5" } }),
    ]) {
      expect(await w.fire("fetch", { request: req })).toBeUndefined();
    }
  });
  it("navigations are network-first and never cached", async () => {
    const w = loadWorker({ online: true });
    const res = await w.fire("fetch", { request: w.request("/groups", { mode: "navigate" }) });
    expect(await res!.text()).toBe("net:/groups");
    expect(w.store.size).toBe(0);
  });
  it("falls back to /offline (keeping the target) only when the network fails", async () => {
    const w = loadWorker({ online: false, offlineCached: true });
    const res = await w.fire("fetch", { request: w.request("/groups/3?x=1", { mode: "navigate" }) });
    expect(res!.status).toBe(302);
    expect(res!.headers.get("location")).toBe("https://splitly.test/offline?from=" + encodeURIComponent("/groups/3?x=1"));
    const off = await w.fire("fetch", { request: w.request("/offline?from=%2Fgroups", { mode: "navigate" }) });
    expect(await off!.text()).toBe("<h1>offline</h1>");
  });
  it("has a built-in offline response if the precache is missing", async () => {
    const w = loadWorker({ online: false });
    const res = await w.fire("fetch", { request: w.request("/", { mode: "navigate" }) });
    expect(res!.status).toBe(503);
  });
  it("caches immutable /_next/static assets cache-first", async () => {
    const w = loadWorker({ online: true });
    const a = await w.fire("fetch", { request: w.request("/_next/static/chunks/abc.js") });
    expect(await a!.text()).toBe("net:/_next/static/chunks/abc.js");
    const before = w.state.fetched.length;
    const b = await w.fire("fetch", { request: w.request("/_next/static/chunks/abc.js") });
    expect(await b!.text()).toBe("net:/_next/static/chunks/abc.js");
    expect(w.state.fetched.length).toBe(before); // served from cache
  });
  it("does not touch other GETs such as RSC payloads", async () => {
    const w = loadWorker({ online: true });
    expect(await w.fire("fetch", { request: w.request("/groups?_rsc=abc", { headers: { RSC: "1" } }) })).toBeUndefined();
  });
  it("supports message-triggered skipWaiting", async () => {
    const w = loadWorker({ online: true });
    w.listeners["message"]({ data: { type: "SKIP_WAITING" } });
    expect(w.state.skipWaiting).toBe(1);
  });
});
