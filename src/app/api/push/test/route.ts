import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../lib/auth";
import { hitRateLimit } from "../../../../lib/rate-limit";
import { countPushSubscriptions, isPushConfigured, sendPushToUser, TEST_PUSH } from "../../../../lib/push";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST() {
  const user = await getCurrentUser();
  if (!user) return json({ ok: false, error: "Unauthorized" }, 401);
  if (!isPushConfigured()) return json({ ok: false, error: "Push notifications aren't configured on the server yet." }, 503);
  if (await hitRateLimit("push-test", String(user.id), { max: 10, windowSeconds: 600 }))
    return json({ ok: false, error: "Too many test notifications. Try again in a few minutes." }, 429);
  if ((await countPushSubscriptions(user.id)) === 0)
    return json({ ok: false, error: "No devices have notifications enabled yet. Enable notifications on this device first." }, 409);
  const r = await sendPushToUser(user.id, TEST_PUSH);
  return json({ ok: r.sent > 0, sent: r.sent, failed: r.failed, pruned: r.pruned });
}
