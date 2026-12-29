import { NextResponse } from "next/server";
import { getCurrentUser } from "../../../../lib/auth";
import { getPushSettings, getVapidPublicKey, isPushConfigured } from "../../../../lib/push";

export const dynamic = "force-dynamic";

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  const configured = isPushConfigured();
  const settings = await getPushSettings(user.id);
  return NextResponse.json(
    { ok: true, configured, publicKey: configured ? getVapidPublicKey() : null, ...settings },
    { headers: { "Cache-Control": "no-store" } },
  );
}
