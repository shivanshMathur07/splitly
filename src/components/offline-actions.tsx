"use client";

import { useEffect } from "react";
import { useSearchParams } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { safeReturnPath } from "@/lib/pwa";

/** Retry button for /offline. Goes back to the page the user was heading to; also auto-retries when the connection returns. */
export function OfflineActions() {
  const to = safeReturnPath(useSearchParams().get("from"));
  useEffect(() => {
    const back = () => window.location.replace(to);
    window.addEventListener("online", back);
    return () => window.removeEventListener("online", back);
  }, [to]);
  return (
    <button type="button" className="btn mt-6" data-testid="offline-retry" onClick={() => window.location.replace(to)}>
      <RefreshCw size={16} /> Try again
    </button>
  );
}
