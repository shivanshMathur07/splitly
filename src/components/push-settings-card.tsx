"use client";

import { useCallback, useEffect, useState } from "react";
import { Bell, BellOff, BellRing, Send } from "lucide-react";
import { detectPlatform, isIosDevice, isStandaloneDisplay } from "@/lib/pwa";

type DeviceState =
  | "loading"
  | "unsupported"
  | "ios-needs-install"
  | "server-unconfigured"
  | "blocked"
  | "enabled"
  | "disabled";

interface ServerConfig {
  configured: boolean;
  publicKey: string | null;
  pushDailyBriefEnabled: boolean;
  pushSmsAlertEnabled: boolean;
  dailyBriefTime: string;
  subscriptionCount: number;
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(b64);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function pushSupported(): boolean {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

function isIosNotInstalled(): boolean {
  const ios = isIosDevice(navigator.userAgent, navigator.platform, navigator.maxTouchPoints);
  if (!ios) return false;
  const mm = (q: string) => window.matchMedia?.(q).matches ?? false;
  return !isStandaloneDisplay({
    displayModeStandalone: mm("(display-mode: standalone)"),
    displayModeOther: mm("(display-mode: fullscreen)") || mm("(display-mode: minimal-ui)"),
    navigatorStandalone: (navigator as Navigator & { standalone?: boolean }).standalone === true,
  });
}

async function currentRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration("/");
  if (existing) return existing;
  try {
    return await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
  } catch {
    return null;
  }
}

async function fetchConfig(): Promise<ServerConfig | null> {
  const res = await fetch("/api/push/config", { credentials: "same-origin", cache: "no-store" });
  if (!res.ok) return null;
  return (await res.json()) as ServerConfig;
}

const STATUS_TEXT: Record<DeviceState, string> = {
  loading: "Checking this device…",
  unsupported: "This browser doesn't support push notifications.",
  "ios-needs-install": "On iPhone/iPad, add Splitly to your Home Screen first, then open it from there to enable notifications.",
  "server-unconfigured": "Push notifications aren't set up on the server yet.",
  blocked: "Notifications are blocked for Splitly. Allow them in your browser or phone settings, then try again.",
  enabled: "Notifications are enabled on this device.",
  disabled: "Notifications are off on this device.",
};

export function PushSettingsCard({ compact = false }: { compact?: boolean }) {
  const [state, setState] = useState<DeviceState>("loading");
  const [config, setConfig] = useState<ServerConfig | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isIos, setIsIos] = useState(false);

  const refresh = useCallback(async () => {
    const cfg = await fetchConfig().catch(() => null);
    if (cfg) setConfig(cfg);
    setIsIos(detectPlatform(navigator.userAgent, navigator.platform, navigator.maxTouchPoints).startsWith("ios"));
    if (!pushSupported()) {
      setState(isIosNotInstalled() ? "ios-needs-install" : "unsupported");
      return;
    }
    if (isIosNotInstalled()) {
      setState("ios-needs-install");
      return;
    }
    if (cfg && !cfg.configured) {
      setState("server-unconfigured");
      return;
    }
    if (Notification.permission === "denied") {
      setState("blocked");
      return;
    }
    const reg = await navigator.serviceWorker.getRegistration("/");
    const sub = reg ? await reg.pushManager.getSubscription().catch(() => null) : null;
    if (sub && Notification.permission === "granted") {
      setState("enabled");
      // Keep the server in sync (e.g. the browser rotated the subscription).
      await fetch("/api/push/subscribe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub.toJSON()),
      }).catch(() => null);
    } else {
      setState("disabled");
    }
  }, []);

  useEffect(() => {
    // Defer so the first state update happens after the effect (browser APIs are read asynchronously).
    const t = window.setTimeout(() => void refresh(), 0);
    return () => window.clearTimeout(t);
  }, [refresh]);

  async function enable() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const cfg = config ?? (await fetchConfig());
      if (!cfg?.configured || !cfg.publicKey) {
        setState("server-unconfigured");
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "disabled");
        return;
      }
      const reg = await currentRegistration();
      if (!reg) throw new Error("Couldn't start the app's background worker. Reload and try again.");
      await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(cfg.publicKey) }));
      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(sub.toJSON()),
      });
      if (!res.ok) throw new Error("Couldn't save this device. Please try again.");
      setMessage("Notifications enabled on this device.");
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't enable notifications.");
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const reg = await navigator.serviceWorker.getRegistration("/");
      const sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await fetch("/api/push/subscribe", {
          method: "DELETE",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ endpoint: sub.endpoint }),
        });
        await sub.unsubscribe().catch(() => false);
      }
      setMessage("Notifications disabled on this device.");
      await refresh();
    } catch {
      setError("Couldn't disable notifications. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/push/test", { method: "POST", credentials: "same-origin" });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; sent?: number; error?: string };
      if (!res.ok || !data.ok) setError(data.error ?? "The test notification couldn't be delivered.");
      else setMessage("Test notification sent to " + data.sent + (data.sent === 1 ? " device." : " devices."));
      await refresh();
    } catch {
      setError("The test notification couldn't be delivered.");
    } finally {
      setBusy(false);
    }
  }

  async function saveToggle(key: "pushDailyBriefEnabled" | "pushSmsAlertEnabled", value: boolean) {
    if (!config) return;
    const prev = config;
    setConfig({ ...config, [key]: value });
    setError(null);
    try {
      const res = await fetch("/api/push/settings", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: value }),
      });
      if (!res.ok) throw new Error();
      const data = (await res.json()) as Partial<ServerConfig>;
      setConfig((c) => (c ? { ...c, ...data } : c));
    } catch {
      setConfig(prev);
      setError("Couldn't save that setting. Please try again.");
    }
  }

  const count = config?.subscriptionCount ?? 0;
  const Icon = state === "enabled" ? BellRing : state === "blocked" ? BellOff : Bell;

  return (
    <section className={(compact ? "mx-auto mt-4 max-w-md " : "") + "card space-y-4"} data-testid="push-settings" id="notifications">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
          <Icon size={20} />
        </span>
        <div className="min-w-0">
          <h2 className="h2">Notifications</h2>
          <p className="text-xs text-slate-500" data-testid="push-device-status">{STATUS_TEXT[state]}</p>
        </div>
      </div>

      {state === "ios-needs-install" && (
        <ol className="list-decimal space-y-1 rounded-xl bg-slate-50 p-3 pl-7 text-sm text-slate-600" data-testid="push-ios-steps">
          <li>In Safari, tap <strong>Share</strong> → <strong>Add to Home Screen</strong>.</li>
          <li>Open Splitly from the new Home Screen icon and sign in.</li>
          <li>Come back here and tap <strong>Enable notifications on this device</strong>.</li>
        </ol>
      )}
      {isIos && state !== "ios-needs-install" && (
        <p className="text-xs text-slate-500">iPhone/iPad needs iOS 16.4 or later and Splitly opened from the Home Screen.</p>
      )}

      <div className="flex flex-wrap gap-2">
        {state === "enabled" ? (
          <button type="button" onClick={disable} disabled={busy} className="btn-secondary btn-sm" data-testid="push-disable">
            <BellOff size={14} /> Disable on this device
          </button>
        ) : (
          <button
            type="button"
            onClick={enable}
            disabled={busy || state === "loading" || state === "unsupported" || state === "ios-needs-install" || state === "server-unconfigured" || state === "blocked"}
            className="btn btn-sm"
            data-testid="push-enable"
          >
            <Bell size={14} /> {busy ? "Working…" : "Enable notifications on this device"}
          </button>
        )}
        <button type="button" onClick={sendTest} disabled={busy || count === 0 || state === "server-unconfigured"} className="btn-secondary btn-sm" data-testid="push-test">
          <Send size={14} /> Send test notification
        </button>
      </div>

      <p className="text-xs text-slate-500" data-testid="push-device-count">
        {count === 0 ? "No devices enabled yet." : count + (count === 1 ? " device" : " devices") + " with notifications enabled."}
      </p>

      <div className="space-y-2 border-t border-slate-100 pt-3">
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-teal-600"
            checked={config?.pushDailyBriefEnabled ?? true}
            disabled={!config}
            onChange={(e) => void saveToggle("pushDailyBriefEnabled", e.target.checked)}
            data-testid="push-toggle-brief"
          />
          <span>
            <span className="font-medium">Daily spend brief reminder</span>
            <span className="block text-xs text-slate-500">
              A notification at your Daily Brief time ({config?.dailyBriefTime ?? "22:30"} IST) on days you spent something. Works with or without the email brief.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 accent-teal-600"
            checked={config?.pushSmsAlertEnabled ?? true}
            disabled={!config}
            onChange={(e) => void saveToggle("pushSmsAlertEnabled", e.target.checked)}
            data-testid="push-toggle-sms"
          />
          <span>
            <span className="font-medium">Instant SMS alert</span>
            <span className="block text-xs text-slate-500">Notify every time a bank SMS is tracked, so you can recategorize it or move it to Split.</span>
          </span>
        </label>
      </div>

      {message && <p className="text-sm text-emerald-700" role="status">{message}</p>}
      {error && <p className="text-sm text-rose-700" role="alert">{error}</p>}
    </section>
  );
}
