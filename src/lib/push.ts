// Web Push (VAPID) for the Splitly PWA: per-device subscriptions, delivery, payload formatting,
// the instant "SMS parsed" alert and the scheduled Daily Brief push reminder.
// Everything degrades to a no-op when the VAPID env vars aren't set, and delivery never throws to callers.
import crypto from "node:crypto";
import webpush from "web-push";
import { all, get, run } from "./db";
import { GENERAL_CATEGORY_ID } from "./categories";
import { formatMoney } from "./money";
import { getDailyBrief, currentTimeIST, type DailyBrief } from "./daily-brief";
import { todayIST } from "./time";
import type { IngestSmsResult } from "./sms-service";
import type { SmsTxnType } from "./sms-shared";

export interface PushPayload {
  title: string;
  body: string;
  /** Same-origin path the notification opens when tapped. */
  url: string;
  tag?: string;
}

export interface PushSubscriptionInput {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushSendResult {
  configured: boolean;
  sent: number;
  failed: number;
  pruned: number;
}

export interface PushSettings {
  pushDailyBriefEnabled: boolean;
  pushSmsAlertEnabled: boolean;
  dailyBriefTime: string;
  subscriptionCount: number;
}

// ───────── VAPID config ─────────

export function getVapidPublicKey(): string | null {
  const k = (process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || process.env.VAPID_PUBLIC_KEY || "").trim();
  return k || null;
}

function vapidPrivateKey(): string | null {
  return (process.env.VAPID_PRIVATE_KEY || "").trim() || null;
}

/** Contact for the push services (a mailto: or https: URL). */
export function vapidSubject(): string {
  const s = (process.env.VAPID_SUBJECT || "").trim();
  if (/^(mailto:|https:\/\/)/i.test(s)) return s;
  if (s.includes("@")) return "mailto:" + s;
  const smtp = (process.env.SMTP_USER || "").trim();
  if (/^[^\s@]+@[^\s@]+$/.test(smtp)) return "mailto:" + smtp;
  return "mailto:noreply@splitly.app";
}

export function isPushConfigured(): boolean {
  return Boolean(getVapidPublicKey() && vapidPrivateKey());
}

// ───────── subscriptions ─────────

const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;

/** Validate a browser PushSubscription JSON. Returns null when anything looks off. */
export function parseSubscription(body: unknown): PushSubscriptionInput | null {
  if (!body || typeof body !== "object") return null;
  const b = body as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } | null };
  if (typeof b.endpoint !== "string" || b.endpoint.length > 2048) return null;
  let u: URL;
  try {
    u = new URL(b.endpoint);
  } catch {
    return null;
  }
  if (u.protocol !== "https:") return null;
  const p256dh = b.keys?.p256dh;
  const auth = b.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string") return null;
  if (!B64URL.test(p256dh) || !B64URL.test(auth) || p256dh.length > 200 || auth.length > 100) return null;
  return { endpoint: b.endpoint, keys: { p256dh, auth } };
}

/** Make sure the user has an sms_webhook_configs row (push toggles live there), without enabling the webhook. */
export async function ensurePushConfigRow(userId: number): Promise<void> {
  await run(
    "INSERT INTO sms_webhook_configs (user_id, token_hash, token_prefix, enabled) VALUES (?, ?, '', FALSE) ON CONFLICT (user_id) DO NOTHING",
    userId,
    crypto.createHash("sha256").update(crypto.randomBytes(32)).digest("hex"),
  );
}

export async function savePushSubscription(userId: number, sub: PushSubscriptionInput, userAgent?: string | null): Promise<void> {
  await ensurePushConfigRow(userId);
  // The endpoint identifies the browser/device; if someone else signs in on the same device it moves to them.
  await run(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent, last_used_at)
     VALUES (?, ?, ?, ?, ?, utc_now())
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
       user_agent = EXCLUDED.user_agent, last_used_at = utc_now()`,
    userId,
    sub.endpoint,
    sub.keys.p256dh,
    sub.keys.auth,
    userAgent ? userAgent.slice(0, 300) : null,
  );
}

export async function deletePushSubscription(userId: number, endpoint: string): Promise<boolean> {
  const row = await get<{ id: number }>("DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ? RETURNING id", userId, endpoint);
  return Boolean(row);
}

export async function countPushSubscriptions(userId: number): Promise<number> {
  const r = await get<{ n: number }>("SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?", userId);
  return Number(r?.n ?? 0);
}

export async function getPushSettings(userId: number): Promise<PushSettings> {
  const [cfg, count] = await Promise.all([
    get<{ push_daily_brief_enabled: boolean; push_sms_alert_enabled: boolean; daily_brief_time: string }>(
      "SELECT push_daily_brief_enabled, push_sms_alert_enabled, daily_brief_time FROM sms_webhook_configs WHERE user_id = ?",
      userId,
    ),
    countPushSubscriptions(userId),
  ]);
  return {
    pushDailyBriefEnabled: cfg ? Boolean(cfg.push_daily_brief_enabled) : true,
    pushSmsAlertEnabled: cfg ? Boolean(cfg.push_sms_alert_enabled) : true,
    dailyBriefTime: cfg?.daily_brief_time ?? "22:30",
    subscriptionCount: count,
  };
}

export async function updatePushSettings(userId: number, input: { pushDailyBriefEnabled?: boolean; pushSmsAlertEnabled?: boolean }): Promise<PushSettings> {
  await ensurePushConfigRow(userId);
  const cur = await getPushSettings(userId);
  await run(
    "UPDATE sms_webhook_configs SET push_daily_brief_enabled = ?, push_sms_alert_enabled = ?, updated_at = utc_now() WHERE user_id = ?",
    input.pushDailyBriefEnabled ?? cur.pushDailyBriefEnabled,
    input.pushSmsAlertEnabled ?? cur.pushSmsAlertEnabled,
    userId,
  );
  return await getPushSettings(userId);
}

// ───────── delivery ─────────

type Sender = (sub: PushSubscriptionInput, payload: string) => Promise<unknown>;
let senderOverride: Sender | null = null;
/** Tests swap in a fake push service. */
export function setPushSenderForTests(s: Sender | null) {
  senderOverride = s;
}

async function deliver(sub: PushSubscriptionInput, payload: string) {
  if (senderOverride) return await senderOverride(sub, payload);
  return await webpush.sendNotification(
    { endpoint: sub.endpoint, keys: sub.keys },
    payload,
    {
      vapidDetails: { subject: vapidSubject(), publicKey: getVapidPublicKey()!, privateKey: vapidPrivateKey()! },
      TTL: 6 * 60 * 60,
      timeout: 8000,
      urgency: "normal",
    },
  );
}

function statusOf(e: unknown): number | null {
  const s = (e as { statusCode?: unknown } | null)?.statusCode;
  return typeof s === "number" ? s : null;
}

/** Send a payload to every device the user enabled notifications on. Never throws. */
export async function sendPushToUser(userId: number, payload: PushPayload): Promise<PushSendResult> {
  const result: PushSendResult = { configured: isPushConfigured() || senderOverride !== null, sent: 0, failed: 0, pruned: 0 };
  if (!result.configured) return result;
  try {
    const subs = await all<{ id: number; endpoint: string; p256dh: string; auth: string }>(
      "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ? ORDER BY id",
      userId,
    );
    const body = JSON.stringify(payload);
    await Promise.all(
      subs.map(async (s) => {
        try {
          await deliver({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, body);
          result.sent++;
          await run("UPDATE push_subscriptions SET last_used_at = utc_now() WHERE id = ?", s.id).catch(() => {});
        } catch (e) {
          const status = statusOf(e);
          if (status === 404 || status === 410) {
            // The browser unsubscribed or the subscription expired: forget it.
            await run("DELETE FROM push_subscriptions WHERE id = ?", s.id).catch(() => {});
            result.pruned++;
          } else {
            result.failed++;
            console.warn("[splitly] push delivery failed" + (status ? " (HTTP " + status + ")" : ""));
          }
        }
      }),
    );
  } catch (e) {
    console.error("[splitly] push send failed", e instanceof Error ? e.message : e);
  }
  return result;
}

// ───────── payload formatting ─────────

/** "₹1,450" for whole rupees, "₹1,450.50" otherwise (compact for the lock screen). */
export function compactMoney(cents: number, currency = "INR"): string {
  const s = formatMoney(cents, currency);
  return cents % 100 === 0 ? s.replace(/\.00(?=\D*$)/, "") : s;
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

export interface SmsParsedPushInput {
  expenseId: number;
  amountCents: number;
  currency: string;
  merchant: string;
  txnType: SmsTxnType;
  accountName: string | null;
  categoryId: number | null;
  categoryName: string | null;
}

export function formatSmsParsedPush(i: SmsParsedPushInput): PushPayload {
  const amount = compactMoney(i.amountCents, i.currency);
  const merchant = clip((i.merchant || "").trim() || "unknown merchant", 60);
  let title: string;
  if (i.txnType === "refund") title = amount + " refund from " + merchant;
  else if (i.txnType === "self_transfer") title = amount + " self-transfer" + (merchant && merchant !== "Self transfer" ? " · " + merchant : "");
  else title = amount + " spent at " + merchant;

  const account = (i.accountName || "").trim() || "Bank SMS";
  let body: string;
  if (i.txnType === "refund") body = account + " · Refund, not counted as spend — tap to review";
  else if (i.txnType === "self_transfer") body = account + " · Self-transfer, not counted as spend — tap to review";
  else {
    const general = !i.categoryId || i.categoryId === GENERAL_CATEGORY_ID || i.categoryName === "General";
    body = general
      ? account + " · Categorized as General — tap to recategorize or move to Split"
      : account + " · " + (i.categoryName ?? "Categorized") + " — tap to review or split";
  }
  return { title, body, url: "/spending/" + i.expenseId, tag: "splitly-sms-" + i.expenseId };
}

export function formatDailyBriefPush(brief: Pick<DailyBrief, "date" | "currency" | "todayNetSpend" | "mtdNetSpend" | "spendCount" | "transactions">): PushPayload {
  const review = brief.transactions.filter((t) => t.needsReview).length;
  const parts = [
    brief.spendCount + (brief.spendCount === 1 ? " spend today" : " spends today"),
    ...(review > 0 ? [review + (review === 1 ? " needs review" : " need review")] : []),
    "MTD " + compactMoney(brief.mtdNetSpend, brief.currency),
  ];
  return {
    title: "Splitly · Today's spend: " + compactMoney(brief.todayNetSpend, brief.currency),
    body: parts.join(" · ") + ". Tap to check your Daily Brief.",
    url: "/spending",
    tag: "splitly-daily-brief-" + brief.date,
  };
}

export const TEST_PUSH: PushPayload = {
  title: "Splitly notifications are on",
  body: "You'll get your Daily Brief reminder and instant alerts when a bank SMS is tracked.",
  url: "/spending/sms",
  tag: "splitly-test",
};

// ───────── instant SMS alert ─────────

/** True when this ingestion created a brand-new personal expense (not a duplicate, ignore, or paired leg). */
export function createdNewSmsExpense(r: IngestSmsResult): boolean {
  return r.status === "ingested" && r.expenseId != null && r.pairedSelfTransferExpenseId == null;
}

/** Notify the user about a newly saved SMS transaction. Never throws. */
export async function notifySmsParsed(userId: number, r: IngestSmsResult): Promise<PushSendResult | null> {
  try {
    if (!createdNewSmsExpense(r)) return null;
    if (!isPushConfigured() && senderOverride === null) return null;
    const settings = await getPushSettings(userId);
    if (!settings.pushSmsAlertEnabled || settings.subscriptionCount === 0) return null;
    const row = await get<{
      id: number; description: string; amount_cents: number; currency: string; txn_type: SmsTxnType;
      category_id: number | null; category_name: string | null; account_name: string | null;
    }>(
      `SELECT pe.id, pe.description, pe.amount_cents, pe.currency, pe.txn_type, pe.category_id,
              c.name AS category_name, ba.name AS account_name
         FROM personal_expenses pe
         LEFT JOIN categories c ON c.id = pe.category_id
         LEFT JOIN user_bank_accounts ba ON ba.id = pe.bank_account_id
        WHERE pe.id = ? AND pe.user_id = ? AND pe.deleted_at IS NULL`,
      r.expenseId!,
      userId,
    );
    if (!row) return null;
    return await sendPushToUser(
      userId,
      formatSmsParsedPush({
        expenseId: row.id,
        amountCents: Number(row.amount_cents),
        currency: row.currency,
        merchant: row.description,
        txnType: row.txn_type || "spend",
        accountName: row.account_name,
        categoryId: row.category_id,
        categoryName: row.category_name,
      }),
    );
  } catch (e) {
    console.error("[splitly] sms push failed", e instanceof Error ? e.message : e);
    return null;
  }
}

// ───────── scheduled Daily Brief push ─────────

export interface ScheduledPushSummary {
  pushChecked: number;
  pushSent: number;
  pushSkippedNoSpends: number;
  pushErrors: string[];
}

/**
 * Daily Brief push reminder: users with push_daily_brief_enabled, at least one device, their IST brief time
 * reached, not yet pushed today, and at least one real spend today. Independent of the email brief toggle.
 */
export async function runScheduledDailyBriefPushes(now: Date = new Date()): Promise<ScheduledPushSummary> {
  const out: ScheduledPushSummary = { pushChecked: 0, pushSent: 0, pushSkippedNoSpends: 0, pushErrors: [] };
  if (!isPushConfigured() && senderOverride === null) return out;
  const dateIST = todayIST(now);
  const timeIST = currentTimeIST(now);
  const due = await all<{ user_id: number; last_push_brief_sent_date: string | null }>(
    `SELECT c.user_id, c.last_push_brief_sent_date FROM sms_webhook_configs c
      WHERE c.push_daily_brief_enabled = TRUE AND c.daily_brief_time <= ?
        AND (c.last_push_brief_sent_date IS NULL OR c.last_push_brief_sent_date <> ?)
        AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.user_id = c.user_id)`,
    timeIST,
    dateIST,
  );
  out.pushChecked = due.length;
  for (const c of due) {
    const claimed = await get(
      `UPDATE sms_webhook_configs SET last_push_brief_sent_date = ?
        WHERE user_id = ? AND (last_push_brief_sent_date IS NULL OR last_push_brief_sent_date <> ?) RETURNING user_id`,
      dateIST,
      c.user_id,
      dateIST,
    );
    if (!claimed) continue;
    try {
      const brief = await getDailyBrief(c.user_id, dateIST, "INR");
      if (!brief.hasRealSpends) {
        out.pushSkippedNoSpends++;
        continue;
      }
      const res = await sendPushToUser(c.user_id, formatDailyBriefPush(brief));
      if (res.sent > 0) out.pushSent++;
      else if (res.failed > 0) {
        // Every device failed for a transient reason: release the claim so the next run retries.
        await run("UPDATE sms_webhook_configs SET last_push_brief_sent_date = ? WHERE user_id = ?", c.last_push_brief_sent_date, c.user_id);
        out.pushErrors.push("user " + c.user_id + ": push failed");
      }
    } catch (e) {
      await run("UPDATE sms_webhook_configs SET last_push_brief_sent_date = ? WHERE user_id = ?", c.last_push_brief_sent_date, c.user_id).catch(() => {});
      console.error("[splitly] daily brief push failed", e instanceof Error ? e.message : e);
      out.pushErrors.push("user " + c.user_id + ": push failed");
    }
  }
  return out;
}
