import type { ReactNode } from "react";

/** iOS Share icon (square with an up arrow), drawn inline so it matches what users see in Safari. */
export function ShareIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 15V3" />
      <path d="m8 7 4-4 4 4" />
      <path d="M7 10H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7a2 2 0 0 0-2-2h-1" />
    </svg>
  );
}

/** "Add to Home Screen" icon (rounded square with a plus). */
export function AddToHomeIcon({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="3.5" width="17" height="17" rx="4" />
      <path d="M12 8v8M8 12h8" />
    </svg>
  );
}

function Step({ n, icon, children }: { n: number; icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3">
      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-brand-100 text-xs font-bold text-brand-700">{n}</span>
      <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-slate-100 text-brand-700">{icon}</span>
      <span className="text-sm text-slate-700">{children}</span>
    </li>
  );
}

/** The two-step iOS install guide. */
export function IosInstallSteps({ otherBrowser = false }: { otherBrowser?: boolean }) {
  return (
    <div>
      {otherBrowser && <p className="mb-2 text-xs text-slate-500">Tip: this works best in Safari. If you don&apos;t see the option, open Splitly in Safari first.</p>}
      <ol className="space-y-3" data-testid="ios-install-steps">
        <Step n={1} icon={<ShareIcon />}>
          Tap the <strong>Share</strong> button in the browser bar
        </Step>
        <Step n={2} icon={<AddToHomeIcon />}>
          Tap <strong>&ldquo;Add to Home Screen&rdquo;</strong>, then <strong>Add</strong>
        </Step>
      </ol>
    </div>
  );
}
