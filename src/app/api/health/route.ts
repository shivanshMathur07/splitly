// Lightweight health / wake-up endpoint: no React rendering, no auth, one "SELECT 1".
// Useful for measuring cold vs warm latency and as a cheap target for an optional keep-warm ping.
// Reports only non-secret facts (timings, region, which DB host family and whether it is a pooler).
import { NextResponse } from "next/server";
import { databaseUrlSource, dbProvider, usesPooler, warmDb } from "@/lib/db";

export const dynamic = "force-dynamic";

const bootedAt = Date.now();
let served = 0;

export async function GET() {
  const firstRequest = served++ === 0;
  const t0 = performance.now();
  const r = await warmDb();
  const totalMs = Math.round(performance.now() - t0);
  return NextResponse.json(
    {
      ok: r.ok,
      db: { openMs: r.openMs, queryMs: r.queryMs, totalMs, pooler: usesPooler(), provider: dbProvider(), urlVar: databaseUrlSource(), ...(r.error ? { error: "db_error" } : {}) },
      instance: { firstRequest, uptimeMs: Date.now() - bootedAt, region: process.env.VERCEL_REGION ?? null },
    },
    {
      status: r.ok ? 200 : 503,
      headers: { "Cache-Control": "no-store", "Server-Timing": `db;dur=${totalMs}` },
    },
  );
}
