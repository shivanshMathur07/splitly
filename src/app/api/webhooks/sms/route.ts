import { NextResponse } from "next/server";
import { hitRateLimit } from "../../../../lib/rate-limit";
import { authenticateWebhookBearer, ingestSmsForUser, recordWebhookError } from "../../../../lib/sms-service";
import { scheduleSmsParsedPush } from "../../../../lib/push-schedule";

export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * MacroDroid pastes the SMS straight into a JSON template, so a newline or a quote inside the
 * message makes the body invalid JSON. Fall back to pulling the three known fields out by hand.
 */
function parseBody(raw: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(raw);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    const m = raw.match(/^\s*\{\s*"sender"\s*:\s*"([^"]*)"\s*,\s*"text"\s*:\s*"([\s\S]*)"\s*,\s*"received_at"\s*:\s*"([^"]*)"\s*\}\s*$/);
    return m ? { sender: m[1], text: m[2], received_at: m[3] } : null;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");

export async function POST(req: Request) {
  const auth = await authenticateWebhookBearer(req.headers.get("authorization"));
  if (!auth) return json({ ok: false, error: "Unauthorized" }, 401);

  if (await hitRateLimit("sms-webhook", String(auth.userId), { max: 120, windowSeconds: 600 }))
    return json({ ok: false, error: "Too many requests" }, 429);

  const raw = await req.text();
  if (raw.length > 16_000) return json({ ok: false, error: "Payload too large" }, 413);
  const body = parseBody(raw);
  if (!body) {
    await recordWebhookError(auth.userId, "", "Invalid JSON body");
    return json({ ok: false, error: "Invalid JSON body" }, 400);
  }

  const sender = str(body.sender);
  const text = str(body.text);
  const received_at = str(body.received_at) || undefined;
  if (!text.trim()) {
    await recordWebhookError(auth.userId, sender, "Missing 'text' field");
    return json({ ok: false, error: "Missing 'text' field" }, 400);
  }

  try {
    const r = await ingestSmsForUser(auth.userId, { sender, text, received_at });
    scheduleSmsParsedPush(auth.userId, r);
    const p = r.parsed;
    return json({
      ok: true,
      status: r.status,
      logId: r.logId,
      expenseId: r.expenseId,
      txnType: r.txnType ?? null,
      ...(r.ignoreReason ? { ignoreReason: r.ignoreReason } : {}),
      ...(p
        ? {
            parsed: {
              txnType: p.txnType,
              amountCents: p.amountCents,
              currency: p.currency,
              merchant: p.merchant,
              date: p.istDate,
              receivedAt: p.receivedAtIso,
              bankAccountId: p.bankAccountId,
              bankAccountName: p.bankAccountName,
              categoryId: p.categoryId,
              needsReview: p.needsReview,
            },
          }
        : {}),
    });
  } catch (e) {
    console.error("[splitly] sms webhook failed", e);
    await recordWebhookError(auth.userId, sender, "Ingestion failed").catch(() => {});
    return json({ ok: false, error: "Ingestion failed" }, 500);
  }
}
