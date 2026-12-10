"use client";

import { useLinkStatus } from "next/link";

/** Put inside a <Link>: pulses its content while that link's navigation is loading (for same-page links like month/filter switches). */
export function LinkPending({ children }: { children: React.ReactNode }) {
  const { pending } = useLinkStatus();
  return <span className={pending ? "animate-pulse opacity-60" : undefined} data-link-pending={pending ? "" : undefined}>{children}</span>;
}
