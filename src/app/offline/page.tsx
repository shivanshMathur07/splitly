import { Suspense } from "react";
import type { Metadata } from "next";
import { WifiOff } from "lucide-react";
import { OfflineActions } from "@/components/offline-actions";

export const metadata: Metadata = {
  title: "Offline — Splitly",
  robots: { index: false, follow: false },
};

/**
 * Shown by the service worker when a page can't be loaded because the device is offline.
 * It's a full-screen layer so it covers the app chrome and is identical for everyone (no user data).
 */
export default function OfflinePage() {
  return (
    <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-slate-50 px-6 pb-safe pt-safe" data-testid="offline-page">
      <div className="mx-auto max-w-sm text-center">
        <span className="mx-auto grid h-16 w-16 place-items-center rounded-2xl bg-brand-600 text-3xl font-bold text-white shadow-lg shadow-brand-900/20">÷</span>
        <div className="mx-auto mt-6 grid h-12 w-12 place-items-center rounded-full bg-slate-200 text-slate-600">
          <WifiOff size={22} />
        </div>
        <h1 className="h1 mt-4">You&apos;re offline</h1>
        <p className="muted mt-2">Splitly needs a connection to show your latest balances. Check your internet and try again.</p>
        <Suspense fallback={null}>
          <OfflineActions />
        </Suspense>
      </div>
    </div>
  );
}
