import { NextResponse } from "next/server";
import { runScheduledDailyBriefs } from "../../../../lib/daily-brief";
import { safeEqual } from "../../../../lib/sms-service";

export const dynamic = "force-dynamic";

function isAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const bearer = (req.headers.get("authorization") ?? "").match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? "";
  const candidate = bearer || (req.headers.get("x-cron-secret")?.trim() ?? "");
  return candidate !== "" && safeEqual(candidate, secret);
}

async function handle(req: Request) {
  if (!isAuthorized(req)) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  try {
    const summary = await runScheduledDailyBriefs(new Date());
    return NextResponse.json({ ok: true, ...summary }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("[splitly] daily brief cron failed", e);
    return NextResponse.json({ ok: false, error: "Daily brief run failed" }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
