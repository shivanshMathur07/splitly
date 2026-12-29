import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../lib/auth";
import { countPushSubscriptions, deletePushSubscription, parseSubscription, savePushSubscription } from "../../../../lib/push";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

async function readJson(req: Request): Promise<unknown> {
  const raw = await req.text();
  if (raw.length > 8000) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/** Reject cross-site callers: these endpoints change the signed-in user's subscriptions. */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return true;
  try {
    return new URL(origin).host === (req.headers.get("x-forwarded-host") ?? req.headers.get("host"));
  } catch {
    return false;
  }
}

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return json({ ok: false, error: "Unauthorized" }, 401);
  if (!sameOrigin(req)) return json({ ok: false, error: "Forbidden" }, 403);
  const sub = parseSubscription(await readJson(req));
  if (!sub) return json({ ok: false, error: "Invalid push subscription" }, 400);
  await savePushSubscription(user.id, sub, req.headers.get("user-agent"));
  return json({ ok: true, subscriptionCount: await countPushSubscriptions(user.id) });
}

export async function DELETE(req: Request) {
  const user = await getCurrentUser();
  if (!user) return json({ ok: false, error: "Unauthorized" }, 401);
  if (!sameOrigin(req)) return json({ ok: false, error: "Forbidden" }, 403);
  const body = (await readJson(req)) as { endpoint?: unknown } | null;
  const endpoint = typeof body?.endpoint === "string" ? body.endpoint : "";
  if (!endpoint || endpoint.length > 2048) return json({ ok: false, error: "Missing endpoint" }, 400);
  const removed = await deletePushSubscription(user.id, endpoint);
  return json({ ok: true, removed, subscriptionCount: await countPushSubscriptions(user.id) });
}
