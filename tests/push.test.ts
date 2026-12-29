import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { all, closeDb, db, get, insert, migrate, pgliteDriver, run, RLS_LOCKED_TABLES } from "../src/lib/db";
import { MIGRATIONS } from "../src/lib/schema";
import { createBankAccount, generateOrRotateWebhookToken, ingestSmsForUser, updateWebhookSettings } from "../src/lib/sms-service";
import { runScheduledDailyBriefs } from "../src/lib/daily-brief";
import {
  compactMoney,
  countPushSubscriptions,
  createdNewSmsExpense,
  deletePushSubscription,
  formatDailyBriefPush,
  formatSmsParsedPush,
  getPushSettings,
  getVapidPublicKey,
  isPushConfigured,
  notifySmsParsed,
  parseSubscription,
  runScheduledDailyBriefPushes,
  savePushSubscription,
  sendPushToUser,
  setPushSenderForTests,
  updatePushSettings,
  vapidSubject,
  type PushPayload,
} from "../src/lib/push";
import { POST as smsWebhookPost } from "../src/app/api/webhooks/sms/route";
import { GET as cronGet } from "../src/app/api/cron/daily-brief/route";
vi.mock("server-only", () => ({}));

delete process.env.SMTP_HOST;
process.env.DEV_MAILBOX = "true";

let n = 0;
async function newUser(): Promise<number> {
  return await insert("INSERT INTO users (email, name, default_currency, joined_at) VALUES (?, 'Push', 'INR', utc_now())", "push" + ++n + "@example.com");
}

type Sent = { endpoint: string; payload: PushPayload };
let sent: Sent[] = [];
let failWith: Map<string, number> = new Map();

function fakeSender() {
  sent = [];
  failWith = new Map();
  setPushSenderForTests(async (sub, payload) => {
    const status = failWith.get(sub.endpoint);
    if (status) throw Object.assign(new Error("push failed"), { statusCode: status });
    sent.push({ endpoint: sub.endpoint, payload: JSON.parse(payload) as PushPayload });
  });
}

const sub = (id: string) => ({ endpoint: "https://push.example.com/" + id, keys: { p256dh: "BPk_" + id, auth: "auth_" + id } });

const ENV_KEYS = ["NEXT_PUBLIC_VAPID_PUBLIC_KEY", "VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT", "SMTP_USER"] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

beforeEach(async () => {
  await db();
  await run("DELETE FROM push_subscriptions");
  await run("UPDATE sms_webhook_configs SET daily_brief_enabled = FALSE, push_daily_brief_enabled = TRUE, last_push_brief_sent_date = NULL, last_brief_sent_date = NULL");
  fakeSender();
});
afterEach(() => {
  setPushSenderForTests(null);
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});
afterAll(() => closeDb());

describe("migration v9", () => {
  it("adds push_subscriptions and push columns on top of an existing v8 database", async () => {
    const d = await pgliteDriver("memory://");
    try {
      expect(await migrate(d, MIGRATIONS.filter((m) => m.version <= 8))).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      await d.query("INSERT INTO users (email, name) VALUES ('v8@example.com', 'V8')", []);
      await d.query("INSERT INTO sms_webhook_configs (user_id, token_hash, token_prefix, daily_brief_enabled) VALUES (1, 'h', 'p', TRUE)", []);
      expect(await migrate(d)).toEqual([9]);
      expect(await migrate(d)).toEqual([]);
      const [cfg] = await d.query("SELECT daily_brief_enabled, push_daily_brief_enabled, push_sms_alert_enabled, last_push_brief_sent_date FROM sms_webhook_configs WHERE user_id = 1", []);
      expect(cfg).toMatchObject({ daily_brief_enabled: true, push_daily_brief_enabled: true, push_sms_alert_enabled: true, last_push_brief_sent_date: null });
      await d.query("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (1, 'https://p/1', 'k', 'a')", []);
      await expect(d.query("INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth) VALUES (1, 'https://p/1', 'k', 'a')", [])).rejects.toThrow();
      await d.query("DELETE FROM users WHERE id = 1", []);
      expect(await d.query("SELECT 1 FROM push_subscriptions", [])).toEqual([]);
    } finally {
      await d.close();
    }
  });

  it("lists push_subscriptions in the RLS lockdown list", async () => {
    expect(RLS_LOCKED_TABLES).toContain("push_subscriptions");
    expect(await get("SELECT to_regclass(?) AS t", "public.push_subscriptions")).toMatchObject({ t: "push_subscriptions" });
  });
});

describe("VAPID config", () => {
  it("is unconfigured without keys and reads either public key name", () => {
    for (const k of ENV_KEYS) delete process.env[k];
    expect(isPushConfigured()).toBe(false);
    expect(getVapidPublicKey()).toBeNull();
    process.env.VAPID_PUBLIC_KEY = "pub";
    expect(isPushConfigured()).toBe(false);
    process.env.VAPID_PRIVATE_KEY = "priv";
    expect(isPushConfigured()).toBe(true);
    process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY = "pub2";
    expect(getVapidPublicKey()).toBe("pub2");
  });

  it("picks a valid VAPID subject", () => {
    for (const k of ENV_KEYS) delete process.env[k];
    expect(vapidSubject()).toBe("mailto:noreply@splitly.app");
    process.env.SMTP_USER = "alerts@example.com";
    expect(vapidSubject()).toBe("mailto:alerts@example.com");
    process.env.VAPID_SUBJECT = "https://splitly.example";
    expect(vapidSubject()).toBe("https://splitly.example");
    process.env.VAPID_SUBJECT = "me@example.com";
    expect(vapidSubject()).toBe("mailto:me@example.com");
  });

  it("no-ops when VAPID isn't configured and no test sender is set", async () => {
    setPushSenderForTests(null);
    for (const k of ENV_KEYS) delete process.env[k];
    const u = await newUser();
    await savePushSubscription(u, sub("noop"));
    expect(await sendPushToUser(u, { title: "t", body: "b", url: "/spending" })).toEqual({ configured: false, sent: 0, failed: 0, pruned: 0 });
    expect(await runScheduledDailyBriefPushes(new Date())).toMatchObject({ pushChecked: 0, pushSent: 0 });
  });
});

describe("subscription validation + CRUD", () => {
  it("accepts a valid subscription and rejects bad ones", () => {
    expect(parseSubscription(sub("ok"))).toEqual(sub("ok"));
    expect(parseSubscription({ ...sub("x"), endpoint: "http://insecure.example/x" })).toBeNull();
    expect(parseSubscription({ endpoint: "not a url", keys: { p256dh: "a", auth: "b" } })).toBeNull();
    expect(parseSubscription({ endpoint: "https://p/x", keys: { p256dh: "bad key!", auth: "b" } })).toBeNull();
    expect(parseSubscription({ endpoint: "https://p/x" })).toBeNull();
    expect(parseSubscription(null)).toBeNull();
  });

  it("upserts, moves a device between users, counts and deletes per user", async () => {
    const a = await newUser();
    const b = await newUser();
    await savePushSubscription(a, sub("d1"), "UA");
    await savePushSubscription(a, sub("d1"), "UA2");
    await savePushSubscription(a, sub("d2"));
    expect(await countPushSubscriptions(a)).toBe(2);
    expect((await getPushSettings(a)).subscriptionCount).toBe(2);
    // Same device signs in as someone else.
    await savePushSubscription(b, sub("d1"));
    expect(await countPushSubscriptions(a)).toBe(1);
    expect(await countPushSubscriptions(b)).toBe(1);
    // Can't delete another user's subscription.
    expect(await deletePushSubscription(a, sub("d1").endpoint)).toBe(false);
    expect(await deletePushSubscription(b, sub("d1").endpoint)).toBe(true);
    expect(await countPushSubscriptions(b)).toBe(0);
  });

  it("stores push toggles independently, creating a config row without enabling the webhook", async () => {
    const u = await newUser();
    expect(await getPushSettings(u)).toMatchObject({ pushDailyBriefEnabled: true, pushSmsAlertEnabled: true, dailyBriefTime: "22:30" });
    await updatePushSettings(u, { pushSmsAlertEnabled: false });
    expect(await getPushSettings(u)).toMatchObject({ pushDailyBriefEnabled: true, pushSmsAlertEnabled: false });
    const cfg = await get<{ enabled: boolean; token_prefix: string }>("SELECT enabled, token_prefix FROM sms_webhook_configs WHERE user_id = ?", u);
    expect(cfg).toMatchObject({ enabled: false, token_prefix: "" });
  });
});

describe("delivery + pruning", () => {
  it("sends to every device and prunes 404/410 subscriptions but keeps others on transient errors", async () => {
    const u = await newUser();
    await savePushSubscription(u, sub("good"));
    await savePushSubscription(u, sub("gone"));
    await savePushSubscription(u, sub("missing"));
    await savePushSubscription(u, sub("flaky"));
    failWith.set(sub("gone").endpoint, 410);
    failWith.set(sub("missing").endpoint, 404);
    failWith.set(sub("flaky").endpoint, 500);
    const r = await sendPushToUser(u, { title: "Hello", body: "World", url: "/spending" });
    expect(r).toEqual({ configured: true, sent: 1, failed: 1, pruned: 2 });
    expect(sent.map((s) => s.endpoint)).toEqual([sub("good").endpoint]);
    const left = await all<{ endpoint: string }>("SELECT endpoint FROM push_subscriptions WHERE user_id = ? ORDER BY endpoint", u);
    expect(left.map((l) => l.endpoint)).toEqual([sub("flaky").endpoint, sub("good").endpoint].sort());
  });
});

describe("payload formatters", () => {
  it("formats compact rupee amounts", () => {
    expect(compactMoney(145000)).toBe("₹1,450");
    expect(compactMoney(60050)).toBe("₹600.50");
  });

  it("formats a General SMS spend with the recategorize hint", () => {
    const p = formatSmsParsedPush({ expenseId: 42, amountCents: 60000, currency: "INR", merchant: "RIHANA", txnType: "spend", accountName: "Slice Savings", categoryId: 1, categoryName: "General" });
    expect(p).toEqual({
      title: "₹600 spent at RIHANA",
      body: "Slice Savings · Categorized as General — tap to recategorize or move to Split",
      url: "/spending/42",
      tag: "splitly-sms-42",
    });
  });

  it("formats a specifically categorized spend, refunds and self-transfers", () => {
    expect(formatSmsParsedPush({ expenseId: 7, amountCents: 25000, currency: "INR", merchant: "Indian Oil", txnType: "spend", accountName: "ICICI Savings", categoryId: 23, categoryName: "Fuel" }).body)
      .toBe("ICICI Savings · Fuel — tap to review or split");
    const refund = formatSmsParsedPush({ expenseId: 8, amountCents: 9900, currency: "INR", merchant: "Amazon", txnType: "refund", accountName: null, categoryId: 1, categoryName: "General" });
    expect(refund.title).toBe("₹99 refund from Amazon");
    expect(refund.body).toContain("Refund");
    const st = formatSmsParsedPush({ expenseId: 9, amountCents: 500000, currency: "INR", merchant: "Self transfer", txnType: "self_transfer", accountName: "ICICI Savings", categoryId: 1, categoryName: "General" });
    expect(st.title).toBe("₹5,000 self-transfer");
    expect(st.url).toBe("/spending/9");
  });

  it("formats the Daily Brief reminder", () => {
    const p = formatDailyBriefPush({
      date: "2026-12-28",
      currency: "INR",
      todayNetSpend: 145000,
      mtdNetSpend: 1820000,
      spendCount: 3,
      transactions: [{ needsReview: true }, { needsReview: false }, { needsReview: false }] as never,
    });
    expect(p).toEqual({
      title: "Splitly · Today's spend: ₹1,450",
      body: "3 spends today · 1 needs review · MTD ₹18,200. Tap to check your Daily Brief.",
      url: "/spending",
      tag: "splitly-daily-brief-2026-12-28",
    });
  });
});

describe("instant SMS alert", () => {
  async function smsUser() {
    const u = await newUser();
    await createBankAccount(u, { name: "Slice Savings", bank_name: "Slice Bank", account_type: "savings", last4: "8033", match_keywords: "slice" });
    await savePushSubscription(u, sub("sms" + u));
    return u;
  }
  const SLICE = "Rs. 600 sent from a/c xx8033 on 28-Dec-26 to RIHANA (UPI Ref: 477566851744). Not you? Call 08048329999 - slice";

  it("notifies after a new SMS transaction is saved", async () => {
    const u = await smsUser();
    const r = await ingestSmsForUser(u, { sender: "SLICE", text: SLICE });
    expect(r.status).toBe("ingested");
    expect(createdNewSmsExpense(r)).toBe(true);
    const res = await notifySmsParsed(u, r);
    expect(res?.sent).toBe(1);
    expect(sent[0]!.payload.title).toBe("₹600 spent at RIHANA");
    expect(sent[0]!.payload.url).toBe("/spending/" + r.expenseId);
    expect(sent[0]!.payload.body).toContain("Slice Savings");
  });

  it("does not notify for duplicates, ignored messages or when the toggle is off", async () => {
    const u = await smsUser();
    await ingestSmsForUser(u, { sender: "SLICE", text: SLICE });
    const dup = await ingestSmsForUser(u, { sender: "SLICE", text: SLICE });
    expect(dup.status).toBe("duplicate");
    expect(await notifySmsParsed(u, dup)).toBeNull();
    const otp = await ingestSmsForUser(u, { sender: "SLICE", text: "123456 is your OTP for login. Do not share." });
    expect(await notifySmsParsed(u, otp)).toBeNull();
    await updatePushSettings(u, { pushSmsAlertEnabled: false });
    const again = await ingestSmsForUser(u, { sender: "SLICE", text: SLICE.replace("477566851744", "477566851799").replace("600", "601") });
    expect(again.status).toBe("ingested");
    expect(await notifySmsParsed(u, again)).toBeNull();
    expect(sent).toEqual([]);
  });

  it("webhook still succeeds when push delivery throws", async () => {
    const u = await smsUser();
    const { plainToken } = await generateOrRotateWebhookToken(u);
    setPushSenderForTests(async () => {
      throw new Error("push exploded");
    });
    const res = await smsWebhookPost(
      new Request("http://localhost/api/webhooks/sms", {
        method: "POST",
        headers: { authorization: "Bearer " + plainToken, "content-type": "application/json" },
        body: JSON.stringify({ sender: "SLICE", text: SLICE }),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ingested");
    // Direct call is also safe.
    const r2 = await ingestSmsForUser(u, { sender: "SLICE", text: SLICE.replace("600", "700").replace("477566851744", "477566851700") });
    await expect(notifySmsParsed(u, r2)).resolves.toMatchObject({ failed: 1 });
  });
});

describe("Daily Brief push reminder", () => {
  // 2026-12-28 17:05 UTC = 22:35 IST
  const AT_2235 = new Date("2026-12-28T17:05:00Z");
  const AT_2100 = new Date("2026-12-28T15:30:00Z");

  async function briefUser(opts: { spend?: boolean; email?: boolean; push?: boolean; device?: boolean } = {}) {
    const u = await newUser();
    await updateWebhookSettings(u, { dailyBriefEnabled: opts.email ?? false, dailyBriefTime: "22:30" });
    if (opts.device ?? true) await savePushSubscription(u, sub("brief" + u));
    if (opts.push === false) await updatePushSettings(u, { pushDailyBriefEnabled: false });
    if (opts.spend ?? true)
      await insert(
        "INSERT INTO personal_expenses (user_id, description, amount_cents, currency, date, category_id, source, txn_type) VALUES (?, 'Swiggy', 145000, 'INR', '2026-12-28', 1, 'sms', 'spend')",
        u,
      );
    return u;
  }

  it("pushes at the brief time even when the email brief is disabled, once per day", async () => {
    const u = await briefUser({ email: false });
    expect((await runScheduledDailyBriefPushes(AT_2100)).pushChecked).toBe(0);
    const r = await runScheduledDailyBriefPushes(AT_2235);
    expect(r.pushSent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.payload.title).toBe("Splitly · Today's spend: ₹1,450");
    expect(sent[0]!.payload.url).toBe("/spending");
    expect((await get<{ d: string }>("SELECT last_push_brief_sent_date AS d FROM sms_webhook_configs WHERE user_id = ?", u))!.d).toBe("2026-12-28");
    expect((await get<{ d: string | null }>("SELECT last_brief_sent_date AS d FROM sms_webhook_configs WHERE user_id = ?", u))!.d).toBeNull();
    await runScheduledDailyBriefPushes(new Date("2026-12-28T17:35:00Z"));
    expect(sent).toHaveLength(1);
  });

  it("skips days with no real spends, disabled toggles and users without devices", async () => {
    await briefUser({ spend: false });
    await briefUser({ push: false });
    await briefUser({ device: false });
    const r = await runScheduledDailyBriefPushes(AT_2235);
    expect(r.pushSent).toBe(0);
    expect(r.pushSkippedNoSpends).toBe(1);
    expect(sent).toEqual([]);
  });

  it("email brief still sends when push is disabled, and the cron route reports both", async () => {
    const u = await briefUser({ email: true, push: false });
    const email = await runScheduledDailyBriefs(AT_2235);
    expect(email.sent).toBe(1);
    expect((await runScheduledDailyBriefPushes(AT_2235)).pushSent).toBe(0);
    process.env.CRON_SECRET = "cron-test";
    const res = await cronGet(new Request("http://localhost/api/cron/daily-brief", { headers: { "x-cron-secret": "cron-test" } }));
    delete process.env.CRON_SECRET;
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, pushChecked: 0 });
    expect(u).toBeGreaterThan(0);
  });

  it("releases the claim when every device fails transiently", async () => {
    const u = await briefUser();
    failWith.set(sub("brief" + u).endpoint, 503);
    const r = await runScheduledDailyBriefPushes(AT_2235);
    expect(r.pushErrors).toHaveLength(1);
    expect((await get<{ d: string | null }>("SELECT last_push_brief_sent_date AS d FROM sms_webhook_configs WHERE user_id = ?", u))!.d).toBeNull();
  });
});

// ---- public/sw.js push + notificationclick ----
type Handler = (e: unknown) => void;
function loadWorker() {
  const listeners: Record<string, Handler> = {};
  const origin = "https://splitly.test";
  const shown: { title: string; options: Record<string, unknown> }[] = [];
  const opened: string[] = [];
  const focused: string[] = [];
  const navigated: string[] = [];
  const windows: { url: string; focus: () => Promise<unknown>; navigate: (u: string) => Promise<unknown> }[] = [];
  const self = {
    location: { origin },
    addEventListener: (t: string, h: Handler) => {
      listeners[t] = h;
    },
    skipWaiting: async () => {},
    clients: {
      claim: async () => {},
      matchAll: async () => windows,
      openWindow: async (u: string) => void opened.push(u),
    },
    registration: {
      showNotification: async (title: string, options: Record<string, unknown>) => void shown.push({ title, options }),
    },
  };
  const ctx = vm.createContext({ self, caches: {}, fetch: async () => new Response(""), Response, Request, URL, Headers, Promise, console });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", "sw.js"), "utf8"), ctx);
  const fire = async (type: string, extra: Record<string, unknown>) => {
    let waited: Promise<unknown> | undefined;
    listeners[type]({ ...extra, waitUntil: (p: Promise<unknown>) => (waited = p) });
    await waited;
  };
  const addWindow = (url: string) => {
    const w = {
      url,
      focus: async () => {
        focused.push(url);
        return w;
      },
      navigate: async (u: string) => {
        navigated.push(u);
        return w;
      },
    };
    windows.push(w);
  };
  return { fire, shown, opened, focused, navigated, addWindow, listeners };
}

describe("public/sw.js push notifications", () => {
  it("registers push and notificationclick handlers", () => {
    const w = loadWorker();
    expect(typeof w.listeners.push).toBe("function");
    expect(typeof w.listeners.notificationclick).toBe("function");
  });

  it("shows the JSON payload with default icon and badge", async () => {
    const w = loadWorker();
    const payload = { title: "₹600 spent at RIHANA", body: "Slice Savings", url: "/spending/12", tag: "splitly-sms-12" };
    await w.fire("push", { data: { json: () => payload, text: () => JSON.stringify(payload) } });
    expect(w.shown).toHaveLength(1);
    expect(w.shown[0]!.title).toBe(payload.title);
    expect(w.shown[0]!.options).toMatchObject({ body: "Slice Savings", icon: "/icons/icon-192.png", badge: "/icons/icon-maskable-192.png", tag: "splitly-sms-12", data: { url: "/spending/12" } });
  });

  it("falls back safely for missing, text or malformed payloads and blocks off-origin URLs", async () => {
    const w = loadWorker();
    await w.fire("push", { data: null });
    expect(w.shown[0]).toMatchObject({ title: "Splitly", options: { data: { url: "/spending" } } });
    await w.fire("push", { data: { json: () => { throw new Error("not json"); }, text: () => "plain text" } });
    expect(w.shown[1]).toMatchObject({ title: "Splitly", options: { body: "plain text" } });
    await w.fire("push", { data: { json: () => ({ title: "x", url: "https://evil.example/phish" }), text: () => "" } });
    expect(w.shown[2]!.options.data).toEqual({ url: "/spending" });
    await w.fire("push", { data: { json: () => ({ title: "x", url: "//evil.example/x" }), text: () => "" } });
    expect(w.shown[3]!.options.data).toEqual({ url: "/spending" });
  });

  it("focuses an open Splitly window and navigates it, otherwise opens a new window", async () => {
    const w = loadWorker();
    let closed = 0;
    await w.fire("notificationclick", { notification: { close: () => void closed++, data: { url: "/spending/5" } } });
    expect(closed).toBe(1);
    expect(w.opened).toEqual(["/spending/5"]);

    w.addWindow("https://other.example/");
    w.addWindow("https://splitly.test/friends");
    await w.fire("notificationclick", { notification: { close: () => void closed++, data: { url: "/spending" } } });
    expect(w.navigated).toEqual(["/spending"]);
    expect(w.focused).toEqual(["https://splitly.test/friends"]);
    expect(w.opened).toEqual(["/spending/5"]);

    await w.fire("notificationclick", { notification: { close: () => {}, data: { url: "https://evil.example/" } } });
    expect(w.navigated).toEqual(["/spending", "/spending"]);
  });
});
