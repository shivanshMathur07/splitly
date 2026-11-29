"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";

// ─── tiny global "navigation pending" store (drives the top progress bar) ───
let pendingCount = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const useNavPending = () => useSyncExternalStore(subscribe, () => pendingCount > 0, () => false);

const STUCK_MS = 10_000; // never leave a link "busy" forever if a navigation fails

/**
 * A Link that reacts the instant it's tapped: it gets `data-pending` (style it with
 * `data-[pending]:…`), turns on the top progress bar, and ignores repeat taps while its
 * navigation is in flight. (A repeat tap used to start a brand-new server request, so
 * impatient double/triple taps made the page arrive *later*.)
 */
export function TapLink({
  href,
  className,
  children,
  ...rest
}: Omit<React.ComponentProps<typeof Link>, "href"> & { href: string }) {
  const pathname = usePathname();
  const [tappedOn, setTappedOn] = useState<string | null>(null); // pathname when tapped
  // Any route change ends the pending state (reset during render, React's "adjust state on prop change").
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    setTappedOn(null);
  }
  const pending = tappedOn !== null && tappedOn === pathname;
  const target = href.split(/[?#]/)[0];

  useEffect(() => {
    if (!pending) return;
    pendingCount++;
    emit();
    const t = setTimeout(() => setTappedOn(null), STUCK_MS);
    return () => {
      clearTimeout(t);
      pendingCount--;
      emit();
    };
  }, [pending]);

  return (
    <Link
      href={href}
      className={className}
      data-pending={pending ? "" : undefined}
      aria-busy={pending || undefined}
      {...rest}
      onClick={(e) => {
        rest.onClick?.(e);
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (pending) {
          e.preventDefault(); // already on its way
          return;
        }
        if (target !== pathname) setTappedOn(pathname);
      }}
    >
      {children}
    </Link>
  );
}

/** Thin bar at the very top while a tapped link is loading. */
export function NavProgress() {
  const pending = useNavPending();
  return (
    <div
      aria-hidden
      data-testid="nav-progress"
      data-active={pending ? "" : undefined}
      className={`pointer-events-none fixed inset-x-0 top-0 z-[60] h-0.5 overflow-hidden transition-opacity duration-200 ${pending ? "opacity-100" : "opacity-0"}`}
    >
      <div className="animate-nav-progress h-full w-1/3 rounded-full bg-brand-500" />
    </div>
  );
}
