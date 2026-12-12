"use client";

import { useState } from "react";
import { Check, Download, Smartphone } from "lucide-react";
import { usePwa } from "./pwa-provider";
import { IosInstallSteps } from "./install-steps";

/** "Install App" section for /profile. Hidden once Splitly is running as an installed app. */
export function InstallCard() {
  const { ready, standalone, platform, canPrompt, promptInstall } = usePwa();
  const [result, setResult] = useState<"accepted" | "dismissed" | null>(null);
  if (!ready || standalone) return null;
  const ios = platform === "ios-safari" || platform === "ios-other";
  return (
    <section className="mx-auto mt-4 max-w-md card" aria-labelledby="install-h" data-testid="install-card">
      <div className="flex items-center gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
          <Smartphone size={20} />
        </span>
        <div>
          <h2 id="install-h" className="h2">Install the app</h2>
          <p className="muted">Open Splitly full screen from your home screen, like any other app.</p>
        </div>
      </div>
      <div className="mt-4">
        {ios ? (
          <IosInstallSteps otherBrowser={platform === "ios-other"} />
        ) : result === "accepted" ? (
          <p className="flex items-center gap-2 text-sm font-medium text-emerald-700">
            <Check size={16} /> Installing… look for Splitly on your home screen.
          </p>
        ) : canPrompt ? (
          <button
            type="button"
            className="btn w-full"
            onClick={async () => setResult((await promptInstall()) ? "accepted" : "dismissed")}
          >
            <Download size={16} /> Install Splitly
          </button>
        ) : (
          <p className="text-sm text-slate-600">
            Open your browser menu (⋮) and choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.
          </p>
        )}
      </div>
    </section>
  );
}
