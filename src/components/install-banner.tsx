"use client";

import { useState } from "react";
import { Download, X } from "lucide-react";
import { usePwa } from "./pwa-provider";
import { IosInstallSteps } from "./install-steps";

/** Dismissible, unobtrusive "install the app" prompt. Sits under the top bar so it never covers the tab bar or the add button. */
export function InstallBanner() {
  const { bannerVisible, platform, promptInstall, dismissBanner } = usePwa();
  const [guide, setGuide] = useState(false);
  if (!bannerVisible) return null;
  const ios = platform === "ios-safari" || platform === "ios-other";
  return (
    <div
      role="dialog"
      aria-label="Install Splitly"
      data-testid="install-banner"
      className="animate-fade-in fixed inset-x-3 z-40 select-none rounded-2xl border border-slate-200 bg-white p-3 shadow-xl md:inset-x-auto md:right-4 md:w-96"
      style={{ top: "calc(3.5rem + env(safe-area-inset-top) + 0.5rem)" }}
    >
      <div className="flex items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/icons/icon-192.png" alt="" width={40} height={40} className="h-10 w-10 shrink-0 rounded-xl" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-slate-900">Install Splitly</p>
          <p className="text-xs text-slate-500">Full screen, faster to open, right on your home screen.</p>
        </div>
        {ios ? (
          <button type="button" className="btn btn-sm" onClick={() => setGuide((g) => !g)} aria-expanded={guide}>
            {guide ? "Hide" : "How"}
          </button>
        ) : (
          <button type="button" className="btn btn-sm" onClick={() => void promptInstall()}>
            <Download size={14} /> Install
          </button>
        )}
        <button type="button" aria-label="Dismiss install prompt" onClick={dismissBanner} className="-mr-1 grid h-9 w-9 shrink-0 place-items-center rounded-full text-slate-400 active:bg-slate-100">
          <X size={18} />
        </button>
      </div>
      {ios && guide && (
        <div className="mt-3 border-t border-slate-100 pt-3">
          <IosInstallSteps otherBrowser={platform === "ios-other"} />
        </div>
      )}
    </div>
  );
}
