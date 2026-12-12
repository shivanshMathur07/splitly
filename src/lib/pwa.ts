// Pure helpers for the installable-app (PWA) experience. No DOM access here so they're unit-testable;
// the browser wiring lives in src/components/pwa-provider.tsx.

export type InstallPlatform =
  /** iPhone/iPad Safari: no install API, user adds it from the Share sheet. */
  | "ios-safari"
  /** Chrome/Firefox/Edge on iOS (16.4+ can add to Home Screen from their Share menus too). */
  | "ios-other"
  | "android"
  | "desktop";

export const INSTALL_DISMISS_KEY = "splitly:pwa-install-dismissed-at";
export const INSTALL_DISMISS_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** True for iPhone, iPod and iPad (including iPadOS, which reports itself as a Mac with a touch screen). */
export function isIosDevice(ua: string, platform = "", maxTouchPoints = 0): boolean {
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  return (platform === "MacIntel" || /Macintosh/i.test(ua)) && maxTouchPoints > 1;
}

export function detectPlatform(ua: string, platform = "", maxTouchPoints = 0): InstallPlatform {
  if (isIosDevice(ua, platform, maxTouchPoints)) {
    // Third-party iOS browsers all run WebKit but identify themselves.
    return /CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|GSA\//i.test(ua) ? "ios-other" : "ios-safari";
  }
  if (/Android/i.test(ua)) return "android";
  return "desktop";
}

export type DisplayEnv = {
  /** window.matchMedia("(display-mode: standalone)").matches */
  displayModeStandalone?: boolean;
  /** window.matchMedia("(display-mode: fullscreen)").matches etc. also count as installed. */
  displayModeOther?: boolean;
  /** iOS-only navigator.standalone */
  navigatorStandalone?: boolean;
};

/** Already running as an installed app (Home Screen / launcher), so install UI should stay hidden. */
export function isStandaloneDisplay(env: DisplayEnv): boolean {
  return Boolean(env.displayModeStandalone || env.displayModeOther || env.navigatorStandalone);
}

/** Reads the stored dismissal timestamp; anything malformed or in the future counts as "never dismissed". */
export function parseDismissedAt(raw: string | null | undefined, now: number): number | null {
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0 || n > now) return null;
  return n;
}

/** The banner is hidden for INSTALL_DISMISS_DAYS after the user dismisses it. */
export function isDismissalActive(dismissedAt: number | null, now: number, days = INSTALL_DISMISS_DAYS): boolean {
  return dismissedAt != null && now - dismissedAt < days * DAY_MS;
}

export type BannerInput = {
  platform: InstallPlatform;
  standalone: boolean;
  /** A captured beforeinstallprompt event is available (Chromium browsers). */
  canPrompt: boolean;
  dismissedAt: number | null;
  now: number;
  pathname: string;
};

const NO_BANNER_PATHS = [/^\/offline/, /^\/login/, /^\/welcome/, /^\/auth/, /^\/dev/];

/** Whether the floating install banner should show: only where install is actually possible. */
export function shouldShowInstallBanner(i: BannerInput): boolean {
  if (i.standalone) return false;
  if (isDismissalActive(i.dismissedAt, i.now)) return false;
  if (NO_BANNER_PATHS.some((re) => re.test(i.pathname))) return false;
  if (i.platform === "ios-safari" || i.platform === "ios-other") return true;
  return i.canPrompt;
}

/** Service workers need HTTPS (or localhost), and are only registered for production builds so dev HMR is never cached. */
export function shouldRegisterServiceWorker(o: { isProduction: boolean; protocol: string; hostname: string }): boolean {
  if (!o.isProduction) return false;
  const local = o.hostname === "localhost" || o.hostname === "127.0.0.1" || o.hostname === "[::1]";
  return o.protocol === "https:" || local;
}

/** Only same-site relative paths may be used as the "go back to" target on /offline (no open redirects). */
export function safeReturnPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\")) return "/";
  if (/^\/offline(\/|\?|$)/.test(raw)) return "/";
  return raw;
}
