import { after } from "next/server";
import { createdNewSmsExpense, notifySmsParsed } from "./push";
import type { IngestSmsResult } from "./sms-service";

/**
 * Queue the instant "SMS parsed" push so it runs after the response is sent: the webhook / test action
 * is never slowed down or failed by push delivery. Falls back to fire-and-forget outside a request scope.
 */
export function scheduleSmsParsedPush(userId: number, result: IngestSmsResult): void {
  if (!createdNewSmsExpense(result)) return;
  const work = async () => {
    try {
      await notifySmsParsed(userId, result);
    } catch (e) {
      console.error("[splitly] sms push failed", e instanceof Error ? e.message : e);
    }
  };
  try {
    after(work);
  } catch {
    void work();
  }
}
