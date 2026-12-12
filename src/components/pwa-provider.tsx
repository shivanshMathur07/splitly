"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import {
  INSTALL_DISMISS_KEY,
  detectPlatform,
  isStandaloneDisplay,
  parseDismissedAt,
  shouldRegisterServiceWorker,
  shouldShowInstallBanner,
  type InstallPlatform,
} from "@/lib/pwa";
import { InstallBanner } from "./install-banner";

/** Chromium's install-prompt event (not in lib.dom). */
type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};

type PwaState = {
  /** false until the browser has been inspected (and always on the server), so SSR markup never flickers. */
  ready: boolean;
  platform: InstallPlatform;
  standalone: boolean;
  canPrompt: boolean;
  dismissedAt: number | null;
  /** Clock reading from the last state change (kept here so render stays pure). */
  now: number;
};

const SERVER_STATE: PwaState = { ready: false, platform: "desktop", standalone: false, canPrompt: false, dismissedAt: null, now: 0 };

// A tiny external store keeps browser-only facts out of React effects/state.
let state: PwaState = SERVER_STATE;
let deferred: BeforeInstallPromptEvent | null = null;
const listeners = new Set<() => void>();
const set = (patch: Partial<PwaState>) => {
  state = { ...state, ...patch, now: Date.now() };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const getSnapshot = () => state;
const getServerSnapshot = () => SERVER_STATE;

function readStandalone() {
  const mm = (q: string) => window.matchMedia?.(q).matches;
  return isStandaloneDisplay({
    displayModeStandalone: mm("(display-mode: standalone)"),
    displayModeOther: mm("(display-mode: fullscreen)") || mm("(display-mode: minimal-ui)"),
    navigatorStandalone: (navigator as Navigator & { standalone?: boolean }).standalone === true,
  });
}

function readDismissedAt() {
  try {
    return parseDismissedAt(window.localStorage.getItem(INSTALL_DISMISS_KEY), Date.now());
  } catch {
    return null; // storage blocked (private mode)
  }
}

type PwaContextValue = PwaState & {
  /** Android/desktop Chromium: shows the native install dialog. Resolves true if accepted. */
  promptInstall: () => Promise<boolean>;
  dismissBanner: () => void;
  bannerVisible: boolean;
};

const PwaContext = createContext<PwaContextValue | null>(null);

export function usePwa(): PwaContextValue {
  const ctx = useContext(PwaContext);
  if (!ctx) throw new Error("usePwa must be used inside <PwaProvider>");
  return ctx;
}

export function PwaProvider({ children }: { children: React.ReactNode }) {
  const s = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  const pathname = usePathname();

  useEffect(() => {
    // Platform, install state and dismissal.
    set({
      ready: true,
      platform: detectPlatform(navigator.userAgent, navigator.platform, navigator.maxTouchPoints),
      standalone: readStandalone(),
      dismissedAt: readDismissedAt(),
    });
    const onPrompt = (e: Event) => {
      e.preventDefault(); // keep the event so our own button can trigger it
      deferred = e as BeforeInstallPromptEvent;
      set({ canPrompt: true });
    };
    const onInstalled = () => {
      deferred = null;
      set({ canPrompt: false, standalone: true });
    };
    const mq = window.matchMedia?.("(display-mode: standalone)");
    const onMode = () => set({ standalone: readStandalone() });
    window.addEventListener("beforeinstallprompt", onPrompt);
    window.addEventListener("appinstalled", onInstalled);
    mq?.addEventListener?.("change", onMode);
    return () => {
      window.removeEventListener("beforeinstallprompt", onPrompt);
      window.removeEventListener("appinstalled", onInstalled);
      mq?.removeEventListener?.("change", onMode);
    };
  }, []);

  useEffect(() => {
    // Service worker: production + HTTPS (or localhost) only.
    if (!("serviceWorker" in navigator)) return;
    if (!shouldRegisterServiceWorker({ isProduction: process.env.NODE_ENV === "production", protocol: location.protocol, hostname: location.hostname })) return;
    let cancelled = false;
    let timer: number | undefined;
    let onVisible: (() => void) | undefined;
    const activate = (w: ServiceWorker | null) => w?.postMessage({ type: "SKIP_WAITING" });
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then((reg) => {
        if (cancelled) return;
        activate(reg.waiting);
        reg.addEventListener("updatefound", () => {
          const w = reg.installing;
          w?.addEventListener("statechange", () => {
            if (w.state === "installed" && navigator.serviceWorker.controller) activate(w);
          });
        });
        // New deploys: look for a new worker whenever the app returns to the foreground, and hourly.
        onVisible = () => {
          if (document.visibilityState === "visible") reg.update().catch(() => {});
        };
        document.addEventListener("visibilitychange", onVisible);
        timer = window.setInterval(() => reg.update().catch(() => {}), 60 * 60 * 1000);
      })
      .catch(() => {
        /* registration is a progressive enhancement; the app works without it */
      });
    return () => {
      cancelled = true;
      if (timer) window.clearInterval(timer);
      if (onVisible) document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const promptInstall = useCallback(async () => {
    const e = deferred;
    if (!e) return false;
    deferred = null; // a prompt event can only be used once
    set({ canPrompt: false });
    try {
      await e.prompt();
      const { outcome } = await e.userChoice;
      return outcome === "accepted";
    } catch {
      return false;
    }
  }, []);

  const dismissBanner = useCallback(() => {
    const now = Date.now();
    try {
      window.localStorage.setItem(INSTALL_DISMISS_KEY, String(now));
    } catch {
      /* ignore */
    }
    set({ dismissedAt: now });
  }, []);

  const bannerVisible = s.ready && shouldShowInstallBanner({ ...s, pathname });

  const value = useMemo<PwaContextValue>(() => ({ ...s, promptInstall, dismissBanner, bannerVisible }), [s, promptInstall, dismissBanner, bannerVisible]);

  return (
    <PwaContext.Provider value={value}>
      {children}
      <InstallBanner />
    </PwaContext.Provider>
  );
}
