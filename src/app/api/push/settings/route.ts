import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../lib/auth";
import { updatePushSettings } from "../../../../lib/push";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: Request) {
  const user = await getCurrentUser();
  if (!user) return json({ ok: false, error: "Unauthorized" }, 401);
  let body: { pushDailyBriefEnabled?: unknown; pushSmsAlertEnabled?: unknown } | null = null;
  try {
    body = await req.json();
  } catch {
    body = null;
  }
  if (!body || typeof body !== "object") return json({ ok: false, error: "Invalid body" }, 400);
  const input: { pushDailyBriefEnabled?: boolean; pushSmsAlertEnabled?: boolean } = {};
  if (typeof body.pushDailyBriefEnabled === "boolean") input.pushDailyBriefEnabled = body.pushDailyBriefEnabled;
  if (typeof body.pushSmsAlertEnabled === "boolean") input.pushSmsAlertEnabled = body.pushSmsAlertEnabled;
  const settings = await updatePushSettings(user.id, input);
  return json({ ok: true, ...settings });
}
