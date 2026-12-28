import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { all, closeDb, get, insert, run, RLS_LOCKED_TABLES } from "../src/lib/db";
import { GENERAL_CATEGORY_ID } from "../src/lib/categories";
import { autoCategorizeMerchant, CATEGORY_RULES, computeDedupeHash, extractAmountCents, parseBankSms, parseSmsReceivedAt, resolveCategoryId, type BankAccountRecord } from "../src/lib/sms-parser";
import { SAMPLE_TEST_SMS } from "../src/lib/sms-shared";
import {
  authenticateWebhookBearer,
  createBankAccount,
  generateOrRotateWebhookToken,
  ingestSmsForUser,
  listBankAccounts,
  listSmsIngestLogs,
  updateWebhookSettings,
} from "../src/lib/sms-service";
import * as personal from "../src/lib/personal";
import * as svc from "../src/lib/services";
import { getMovablePersonal, reconcileAfterSplitCreated } from "../src/lib/spend-move";
import { getDailyBrief, renderDailyBriefEmail, runScheduledDailyBriefs, sendDailyBriefEmail } from "../src/lib/daily-brief";
import { getSpending, quickUpdatePersonalCategory } from "../src/lib/personal";
import { POST as smsWebhookPost } from "../src/app/api/webhooks/sms/route";
import { GET as cronBriefGet, POST as cronBriefPost } from "../src/app/api/cron/daily-brief/route";

delete process.env.SMTP_HOST;
process.env.DEV_MAILBOX = "true";

const SAMPLE_ACCOUNTS: BankAccountRecord[] = [
  { id: 1, name: "Prathama Bank Savings", bank_name: "Prathama Bank", account_type: "savings", last4: "8812", match_keywords: "prathama,pupgb,pgb", is_active: true },
  { id: 2, name: "ICICI Bank Savings", bank_name: "ICICI Bank", account_type: "savings", last4: "1122", match_keywords: "icicib,icici acct", is_active: true },
  { id: 3, name: "ICICI Credit Card", bank_name: "ICICI Bank", account_type: "credit_card", last4: "4321", match_keywords: "icici bank card,icici credit card", is_active: true },
  { id: 4, name: "Slice Bank Savings", bank_name: "Slice Bank", account_type: "savings", last4: "7744", match_keywords: "slice,nesfb,slice upi", is_active: true },
  { id: 5, name: "Slice Credit Card", bank_name: "Slice Bank", account_type: "credit_card", last4: "9900", match_keywords: "slice card,slice credit card", is_active: true },
];

const FIXED_NOW = new Date("2026-12-28T10:00:00.000Z"); // 2026-12-28 15:30 IST

describe("Indian bank SMS parser (pure)", () => {
  it("parses Prathama Bank UPI debit and matches account + Fuel category", () => {
    const res = parseBankSms(
      {
        sender: "AD-PUPGBS",
        text: "Your A/c XX8812 debited by Rs. 250.00 on 28-12-26 by UPI/INDIAN OIL PETROL PUMP Ref no 63524123. Avl Bal: Rs 18,400.00.",
        received_at: "14:20",
      },
      SAMPLE_ACCOUNTS,
      1,
      FIXED_NOW,
    );
    expect(res.kind).toBe("transaction");
    if (res.kind !== "transaction") return;
    expect(res.txnType).toBe("spend");
    expect(res.amountCents).toBe(25000);
    expect(res.bankAccountId).toBe(1);
    expect(res.bankAccountName).toBe("Prathama Bank Savings");
    expect(res.categoryId).toBe(24); // Fuel
    expect(res.paymentMethod).toBe("upi");
    expect(res.istDate).toBe("2026-12-28");
    expect(res.needsReview).toBe(false);
  });

  it("parses ICICI Credit Card spend and maps Swiggy Instamart to Quick commerce", () => {
    const res = parseBankSms(
      {
        sender: "VM-ICICIB",
        text: "Rs. 485.50 spent on ICICI Bank Credit Card XX4321 on 28-Dec-26 at SWIGGY INSTAMART. Avl Limit: Rs 95,000.00.",
        received_at: "18:05",
      },
      SAMPLE_ACCOUNTS,
      1,
      FIXED_NOW,
    );
    expect(res.kind).toBe("transaction");
    if (res.kind !== "transaction") return;
    expect(res.txnType).toBe("spend");
    expect(res.amountCents).toBe(48550);
    expect(res.bankAccountId).toBe(3);
    expect(res.categoryId).toBe(1002); // Quick commerce
    expect(res.paymentMethod).toBe("card");
  });

  it("parses ICICI Savings UPI debit and flags raw UPI handle for review", () => {
    const res = parseBankSms(
      {
        sender: "VM-ICICIB",
        text: "ICICI Bank Acct XX1122 debited for Rs 1,250.00 on 28-Dec-26; Info: UPI/9876543210@ybl. Avl Bal Rs 42,000.00.",
        received_at: "11:15",
      },
      SAMPLE_ACCOUNTS,
      1,
      FIXED_NOW,
    );
    expect(res.kind).toBe("transaction");
    if (res.kind !== "transaction") return;
    expect(res.txnType).toBe("spend");
    expect(res.amountCents).toBe(125000);
    expect(res.bankAccountId).toBe(2);
    expect(res.needsReview).toBe(true);
    expect(res.reviewReasons).toContain("unclear_merchant");
  });

  it("parses Slice Savings & Slice Credit Card spends and flags large spends (>= ₹10,000)", () => {
    const sliceUpi = parseBankSms(
      {
        sender: "JD-SLICEI",
        text: "You paid ₹320 to Zomato via slice UPI from A/c XX7744. Avl Bal ₹9,200.",
        received_at: "13:00",
      },
      SAMPLE_ACCOUNTS,
      1,
      FIXED_NOW,
    );
    expect(sliceUpi.kind).toBe("transaction");
    if (sliceUpi.kind === "transaction") {
      expect(sliceUpi.bankAccountId).toBe(4);
      expect(sliceUpi.categoryId).toBe(1001); // Food delivery
      expect(sliceUpi.amountCents).toBe(32000);
    }

    const sliceCc = parseBankSms(
      {
        sender: "JD-SLICEI",
        text: "INR 14,999.00 spent at CROMA ELECTRONICS using your slice card XX9900.",
        received_at: "19:30",
      },
      SAMPLE_ACCOUNTS,
      1,
      FIXED_NOW,
    );
    expect(sliceCc.kind).toBe("transaction");
    if (sliceCc.kind === "transaction") {
      expect(sliceCc.bankAccountId).toBe(5);
      expect(sliceCc.categoryId).toBe(7003); // Electronics & gadgets
      expect(sliceCc.needsReview).toBe(true);
      expect(sliceCc.reviewReasons).toContain("large_amount");
    }
  });

  it("parses refunds and cashbacks as txnType='refund'", () => {
    const res = parseBankSms(
      {
        sender: "VM-ICICIB",
        text: "Refund of Rs. 399.00 from AMAZON PAY INDIA has been credited to your ICICI Bank Card XX4321.",
      },
      SAMPLE_ACCOUNTS,
      1,
      FIXED_NOW,
    );
    expect(res.kind).toBe("transaction");
    if (res.kind !== "transaction") return;
    expect(res.txnType).toBe("refund");
    expect(res.amountCents).toBe(39900);
    expect(res.bankAccountId).toBe(3);
  });

  it("filters out OTPs, promos, balance alerts, payment due reminders, and declined txns", () => {
    const cases: [string, string][] = [
      ["482910 is your OTP for transaction of Rs. 1,200.00 at Amazon. Do not share this OTP.", "otp"],
      ["Congratulations! You are eligible for a pre-approved personal loan of Rs 5,00,000. Apply now!", "promotional"],
      ["Your ICICI Bank Credit Card XX4321 statement is generated. Total Amt Due Rs. 12,400. Pay by 05-Jan.", "payment_reminder"],
      ["Available balance in your A/c XX1122 is Rs. 45,120.50 as on 28-Dec-26.", "balance_alert"],
      ["Your verification code is 123456", "otp"],
      ["Please enter your MPIN to continue", "otp"],
      ["Min Amt Due Rs 500 on your card", "payment_reminder"],
      ["Upcoming EMI of Rs 2,000 will be debited", "payment_reminder"],
      ["Transaction of Rs. 2,500 at Flipkart on Card XX4321 was declined due to insufficient funds.", "failed_or_declined"],
    ];
    for (const [text, expectedReason] of cases) {
      const res = parseBankSms({ sender: "VM-ICICIB", text }, SAMPLE_ACCOUNTS, 1, FIXED_NOW);
      expect(res.kind).toBe("ignored");
      if (res.kind === "ignored") expect(res.reason).toBe(expectedReason);
    }
  });

  it("detects credit card bill payments and own-account transfers as self_transfer", () => {
    const ccBill = parseBankSms(
      {
        sender: "VM-ICICIB",
        text: "ICICI Bank Acct XX1122 debited for Rs 12,500.00 on 28-Dec-26; CRED Club towards Slice Credit Card bill payment.",
      },
      SAMPLE_ACCOUNTS,
      1,
      FIXED_NOW,
    );
    expect(ccBill.kind).toBe("transaction");
    if (ccBill.kind === "transaction") {
      expect(ccBill.txnType).toBe("self_transfer");
      expect(ccBill.categoryId).toBe(10005); // Credit card bill
    }

    const ownAcct = parseBankSms(
      {
        sender: "VM-ICICIB",
        text: "ICICI Bank Acct XX1122 debited by Rs. 5,000.00 transferred to A/c XX7744 on 28-Dec-26.",
      },
      SAMPLE_ACCOUNTS,
      1,
      FIXED_NOW,
    );
    expect(ownAcct.kind).toBe("transaction");
    if (ownAcct.kind === "transaction") {
      expect(ownAcct.txnType).toBe("self_transfer");
    }
  });
});


describe("parser details", () => {
  const parse = (sender: string, text: string) => parseBankSms({ sender, text }, SAMPLE_ACCOUNTS, 1, FIXED_NOW);

  it("reads amounts with commas, decimals and no currency prefix, ignoring balances", () => {
    expect(extractAmountCents("Rs 14999 spent")).toBe(1499900);
    expect(extractAmountCents("INR 1,23,456.78 debited")).toBe(12345678);
    expect(extractAmountCents("₹99.5 paid")).toBe(9950);
    expect(extractAmountCents("A/C X1234 debited by 250.0 on date")).toBe(25000);
    expect(extractAmountCents("Rs. 100 debited. Avl Bal Rs 5,000")).toBe(10000);
  });

  it("handles real-world ICICI, Slice, Prathama and other bank formats", () => {
    const cases: [string, string, string, string, number | null][] = [
      ["AX-ICICIT", "ICICI Bank Acct XX122 debited for Rs 250.00 on 28-Dec-26; ZOMATO credited. UPI:536212345678. Call 18002662 for dispute.", "spend", "ZOMATO", 2],
      ["VM-ICICIT", "INR 485.00 spent using ICICI Bank Card XX4321 on 28-Dec-26 on SWIGGY. Avl Limit: INR 95,000.00.", "spend", "SWIGGY", 3],
      ["JD-SLICEI", "Rs. 199.00 sent from a/c xx7744 on 28-Dec-26 to BLINKIT (UPI Ref: 536233334444). If not you, call 08048329999 - slice", "spend", "BLINKIT", 4],
      ["JD-SLICEI", "Rs. 320.00 spent on your slice credit card xx9900 at UBER on 28-Dec-26 (UPI Ref: 536211112222).", "spend", "UBER", 5],
      ["AD-PUPGBS", "Your A/c XX8812 debited by Rs. 500.00 on 28-12-26 by UPI/536298765432/INDIAN OIL. Avl Bal: Rs 18,400.00.", "spend", "INDIAN OIL", 1],
      ["HDFCBK", "Sent Rs.250.00 From HDFC Bank A/C *1234 To ZOMATO On 28/12/26 Ref 123", "spend", "ZOMATO", null],
      ["AXISBK", "INR 250.00 debited A/c no. XX1234 28-12-26, 10:00:00 UPI/P2M/123456/ZOMATO Not you?", "spend", "ZOMATO", null],
      ["VM-ICICIB", "Cashback of Rs 50 credited to your ICICI Bank Credit Card XX4321", "refund", "Cashback", 3],
      ["VM-ICICIB", "Dear Customer, Payment of INR 5,000.00 has been received on your ICICI Bank Credit Card Account 4xxx4321 on 28-DEC-26.", "self_transfer", "Credit card bill payment", 3],
      ["JD-SLICEI", "Payment of Rs 5000 received for your slice credit card xx9900", "self_transfer", "Credit card bill payment", 5],
    ];
    for (const [s, t, type, merchant, acc] of cases) {
      const r = parse(s, t);
      expect(r.kind, t).toBe("transaction");
      if (r.kind !== "transaction") continue;
      expect([r.txnType, r.merchant, r.bankAccountId], t).toEqual([type, merchant, acc]);
    }
  });

  it("keeps spends whose footer warns about OTPs, and ignores plain incoming credits", () => {
    expect(parse("ICICIB", "Rs 500 spent on ICICI Bank Card XX4321 at AMAZON. Never share your OTP or CVV with anyone.").kind).toBe("transaction");
    const c = parse("ICICIB", "Dear Customer, Acct XX1122 is credited with Rs 500.00 on 28-Dec-26 from RAHUL. UPI:536212345678-ICICI Bank.");
    expect(c.kind === "ignored" && c.reason).toBe("incoming_credit");
  });

  it("parses every built-in sample", () => {
    for (const s of SAMPLE_TEST_SMS) {
      const r = parse(s.sender, s.text);
      expect(r.kind, s.label).toBe(s.label.startsWith("OTP") ? "ignored" : "transaction");
    }
  });

  it("interprets received_at in IST", () => {
    expect(parseSmsReceivedAt("9:5", FIXED_NOW)).toEqual({ istDate: "2026-12-28", receivedAtIso: "2026-12-28T03:35:00.000Z" });
    expect(parseSmsReceivedAt("2026-12-27T20:00:00Z", FIXED_NOW).istDate).toBe("2026-12-28");
    expect(parseSmsReceivedAt("23:58", new Date("2026-12-28T18:32:00Z")).istDate).toBe("2026-12-28");
    expect(parseSmsReceivedAt("{hour}:{minute}", FIXED_NOW).receivedAtIso).toBe(FIXED_NOW.toISOString());
  });

  it("dedupe hash ignores whitespace and case but not user", () => {
    expect(computeDedupeHash(1, "A", "Rs 5  spent", "2026-12-28")).toBe(computeDedupeHash(1, "a", "rs 5 spent ", "2026-12-28"));
    expect(computeDedupeHash(2, "A", "Rs 5 spent", "2026-12-28")).not.toBe(computeDedupeHash(1, "A", "Rs 5 spent", "2026-12-28"));
  });
});

describe("SMS webhook, cross-account self-transfer, daily brief & cron (PGlite E2E)", () => {
  let userId: number;


  afterAll(async () => {
    await closeDb();
  });

  let n = 0;
  beforeEach(async () => {
    await run("UPDATE sms_webhook_configs SET daily_brief_enabled = FALSE");
    userId = await insert("INSERT INTO users (email, name, default_currency, joined_at) VALUES (?, ?, 'INR', utc_now())", `user${++n}@example.com`, "Shivansh");
    await createBankAccount(userId, { name: "Prathama Bank Savings", bank_name: "Prathama Bank", account_type: "savings", last4: "8812", match_keywords: "prathama,pupgb" });
    await createBankAccount(userId, { name: "ICICI Bank Savings", bank_name: "ICICI Bank", account_type: "savings", last4: "1122", match_keywords: "icicib" });
    await createBankAccount(userId, { name: "ICICI Credit Card", bank_name: "ICICI Bank", account_type: "credit_card", last4: "4321", match_keywords: "icici credit card" });
    await createBankAccount(userId, { name: "Slice Bank Savings", bank_name: "Slice Bank", account_type: "savings", last4: "7744", match_keywords: "slice,nesfb" });
  });


  it("creates the v7 tables named in the RLS lockdown list", async () => {
    for (const name of RLS_LOCKED_TABLES) expect(await get("SELECT to_regclass(?) AS t", "public." + name)).toMatchObject({ t: name });
  });

  it("records a self-transfer through the webhook and pairs both legs into one row", async () => {
    const { plainToken } = await generateOrRotateWebhookToken(userId);
    const post = (sender: string, text: string) =>
      smsWebhookPost(new Request("http://localhost/api/webhooks/sms", { method: "POST", headers: { authorization: "Bearer " + plainToken }, body: JSON.stringify({ sender, text }) })).then((r) => r.json());
    const a = await post("AX-ICICIT", "ICICI Bank Acct XX1122 debited for Rs 5,000.00 on 28-Dec-26; CRED Club credited. UPI:536255556666.");
    expect(a.txnType).toBe("self_transfer");
    const b = await post("VM-ICICIT", "Payment of INR 5,000.00 has been received on your ICICI Bank Credit Card XX4321.");
    expect(b.txnType).toBe("self_transfer");
    expect(b.expenseId).toBe(a.expenseId);
  });

  it("pairs a credit that arrives before its debit", async () => {
    await ingestSmsForUser(userId, { sender: "JD-SLICEI", text: "Rs. 3,000.00 received in a/c xx7744 on 28-Dec-26 from SHIVANSH (UPI Ref: 1).", received_at: "2026-12-28T10:00:00+05:30" }, { now: FIXED_NOW });
    const r = await ingestSmsForUser(userId, { sender: "AX-ICICIT", text: "ICICI Bank Acct XX1122 debited for Rs 3,000.00 on 28-Dec-26; SHIVANSH credited. UPI:1.", received_at: "2026-12-28T10:01:00+05:30" }, { now: FIXED_NOW });
    expect(r.txnType).toBe("self_transfer");
  });

  it("does not pair legs more than 15 minutes apart", async () => {
    await ingestSmsForUser(userId, { sender: "JD-SLICEI", text: "Rs. 700.00 received in a/c xx7744 from RAHUL.", received_at: "2026-12-28T10:00:00+05:30" }, { now: FIXED_NOW });
    const r = await ingestSmsForUser(userId, { sender: "AX-ICICIT", text: "ICICI Bank Acct XX1122 debited for Rs 700.00 on 28-Dec-26; ZOMATO credited.", received_at: "2026-12-28T10:30:00+05:30" }, { now: FIXED_NOW });
    expect(r.txnType).toBe("spend");
  });

  it("accepts a MacroDroid body broken by a newline and rotates tokens", async () => {
    const { plainToken } = await generateOrRotateWebhookToken(userId);
    const raw = '{"sender":"AX-ICICIT","text":"ICICI Bank Acct XX1122 debited for Rs 40.00\non 28-Dec-26; CHAI POINT credited.","received_at":"10:00"}';
    const res = await smsWebhookPost(new Request("http://localhost/api/webhooks/sms", { method: "POST", headers: { authorization: "Bearer " + plainToken }, body: raw }));
    expect((await res.json()).status).toBe("ingested");
    const next = await generateOrRotateWebhookToken(userId);
    expect(await authenticateWebhookBearer("Bearer " + plainToken)).toBeNull();
    expect((await authenticateWebhookBearer("Bearer " + next.plainToken))?.userId).toBe(userId);
  });

  it("cron skips users with no spends and accepts x-cron-secret", async () => {
    await updateWebhookSettings(userId, { dailyBriefEnabled: true, dailyBriefTime: "00:00" });
    const r = await runScheduledDailyBriefs(FIXED_NOW);
    expect(r).toMatchObject({ checked: 1, sent: 0, skippedNoSpends: 1 });
    expect((await cronBriefGet(new Request("http://localhost/api/cron/daily-brief", { headers: { "x-cron-secret": "" } }))).status).toBe(401);
    process.env.CRON_SECRET = "s3cret";
    expect((await cronBriefGet(new Request("http://localhost/api/cron/daily-brief", { headers: { "x-cron-secret": "s3cret" } }))).status).toBe(200);
    delete process.env.CRON_SECRET;
  });

  it("auto-categorized IDs all exist in Splitly's real categories table", async () => {
    const dbCatIds = new Set((await all<{ id: number }>("SELECT id FROM categories")).map((r) => Number(r.id)));
    const samples = [
      ["Zomato", "paid to Zomato"],
      ["Blinkit", "spent at Blinkit"],
      ["Indian Oil", "Indian Oil petrol pump"],
      ["Uber", "Uber trip"],
      ["Netflix", "Netflix subscription"],
      ["Zeelab", "Zeelab pharmacy"],
      ["Cult.fit", "Cult.fit gym"],
      ["Amazon", "Amazon Pay India"],
      ["Random Unknown Shop", "spent at Random Unknown Shop"],
    ];
    for (const [m, t] of samples) {
      const catId = autoCategorizeMerchant(m, t, "spend");
      expect(dbCatIds.has(catId)).toBe(true);
    }
    for (const [id] of CATEGORY_RULES) expect(dbCatIds.has(id)).toBe(true);
    expect(resolveCategoryId(999999, [{ id: 1, name: "General" }])).toBe(GENERAL_CATEGORY_ID);
    expect(autoCategorizeMerchant("Random Unknown Shop", "spent at Random Unknown Shop", "spend")).toBe(GENERAL_CATEGORY_ID);
  });

  it("authenticates Bearer token, ingests SMS via POST /api/webhooks/sms, deduplicates retries, and ignores OTPs", async () => {
    const { plainToken } = await generateOrRotateWebhookToken(userId);

    // 1. Missing token -> 401
    const unauth = await smsWebhookPost(new Request("http://localhost/api/webhooks/sms", { method: "POST", body: JSON.stringify({ text: "test" }) }));
    expect(unauth.status).toBe(401);

    // 2. Wrong token -> 401
    const badAuth = await smsWebhookPost(
      new Request("http://localhost/api/webhooks/sms", {
        method: "POST",
        headers: { authorization: "Bearer sp_sms_wrong_token_1234567890" },
        body: JSON.stringify({ text: "test" }),
      }),
    );
    expect(badAuth.status).toBe(401);

    // 3. Valid SMS -> 200 ingested
    const body = {
      sender: "VM-ICICIB",
      text: "Rs. 485.00 spent on ICICI Bank Credit Card XX4321 on 28-Dec-26 at SWIGGY INSTAMART. Avl Limit: Rs 95,000.00.",
      received_at: "14:35",
    };
    const res1 = await smsWebhookPost(
      new Request("http://localhost/api/webhooks/sms", {
        method: "POST",
        headers: { authorization: `Bearer ${plainToken}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    expect(res1.status).toBe(200);
    const j1 = await res1.json();
    expect(j1.ok).toBe(true);
    expect(j1.status).toBe("ingested");
    expect(j1.expenseId).toBeGreaterThan(0);
    expect(j1.parsed.amountCents).toBe(48500);
    expect(j1.parsed.categoryId).toBe(1002);

    // 4. Duplicate retry -> 200 duplicate, no second expense
    const res2 = await smsWebhookPost(
      new Request("http://localhost/api/webhooks/sms", {
        method: "POST",
        headers: { authorization: `Bearer ${plainToken}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
    const j2 = await res2.json();
    expect(j2.status).toBe("duplicate");
    expect(j2.expenseId).toBe(j1.expenseId);

    // 5. OTP -> 200 ignored
    const res3 = await smsWebhookPost(
      new Request("http://localhost/api/webhooks/sms", {
        method: "POST",
        headers: { authorization: `Bearer ${plainToken}`, "content-type": "application/json" },
        body: JSON.stringify({ sender: "VM-ICICIB", text: "123456 is your OTP for Rs 500 at Amazon. Do not share." }),
      }),
    );
    const j3 = await res3.json();
    expect(j3.status).toBe("ignored");
    expect(j3.ignoreReason).toBe("otp");

    // 6. Disabling webhook rejects valid token with 401
    await updateWebhookSettings(userId, { enabled: false });
    expect(await authenticateWebhookBearer(`Bearer ${plainToken}`)).toBeNull();

    // Logs recorded
    const logs = await listSmsIngestLogs(userId, 10);
    expect(logs.map((l) => l.status)).toEqual(["ignored", "duplicate", "ingested"]);
    expect(logs[0].raw_text).not.toContain("123456");
    expect(await listBankAccounts(userId)).toHaveLength(4);
  });

  it("pairs opposite-direction debit + credit across two own accounts within 15 mins as self_transfer", async () => {
    const accounts = await listBankAccounts(userId);
    expect(accounts.length).toBe(4);

    // Debit from ICICI Savings XX1122 (no mention of destination account)
    const r1 = await ingestSmsForUser(
      userId,
      {
        sender: "VM-ICICIB",
        text: "ICICI Bank Acct XX1122 debited for Rs 8,000.00 on 28-Dec-26; IMPS transfer Ref 991122.",
        received_at: "2026-12-28T10:00:00+05:30",
      },
      { now: FIXED_NOW },
    );
    expect(r1.status).toBe("ingested");
    expect(r1.parsed?.txnType).toBe("spend");

    // Matching credit on Slice Savings XX7744 4 minutes later
    const r2 = await ingestSmsForUser(
      userId,
      {
        sender: "JD-SLICEI",
        text: "Rs. 8,000.00 credited to your Slice Bank A/c XX7744 via IMPS Ref 991122.",
        received_at: "2026-12-28T10:04:00+05:30",
      },
      { now: FIXED_NOW },
    );
    expect(r2.status).toBe("ingested");
    expect(r2.pairedSelfTransferExpenseId).toBe(r1.expenseId);

    // Verify DB row was upgraded to self_transfer
    const row = await get<{ txn_type: string }>("SELECT txn_type FROM personal_expenses WHERE id = ?", r1.expenseId!);
    expect(row?.txn_type).toBe("self_transfer");
  });

  it("computes Daily Spend Brief accurately, excludes self-transfers & refunds from net spend, and skips email when 0 spends", async () => {
    const { plainToken } = await generateOrRotateWebhookToken(userId);
    expect(plainToken).toBeTruthy();

    // No spends yet -> email skipped
    const emptyRes = await sendDailyBriefEmail(userId, "2026-12-28", "https://splitly-one-blush.vercel.app");
    expect(emptyRes.sent).toBe(false);
    expect(emptyRes.reason).toBe("no_real_spends");

    // Earlier in the month (Dec 10): ₹1,000 spend (counts in MTD only)
    await ingestSmsForUser(
      userId,
      {
        sender: "VM-ICICIB",
        text: "Rs. 1,000.00 spent on ICICI Bank Credit Card XX4321 at AMAZON PAY INDIA.",
        received_at: "2026-12-10T12:00:00+05:30",
      },
      { now: new Date("2026-12-10T06:30:00Z") },
    );

    // Today (Dec 28): 2 real spends + 1 refund + 1 self-transfer
    const s1 = await ingestSmsForUser(
      userId,
      {
        sender: "VM-ICICIB",
        text: "Rs. 485.00 spent on ICICI Bank Credit Card XX4321 on 28-Dec-26 at SWIGGY INSTAMART.",
        received_at: "2026-12-28T13:00:00+05:30",
      },
      { now: FIXED_NOW },
    );
    await ingestSmsForUser(
      userId,
      {
        sender: "AD-PUPGBS",
        text: "Your A/c XX8812 debited by Rs. 250.00 on 28-12-26 by UPI/INDIAN OIL PETROL PUMP Ref 123.",
        received_at: "2026-12-28T15:00:00+05:30",
      },
      { now: FIXED_NOW },
    );
    await ingestSmsForUser(
      userId,
      {
        sender: "VM-ICICIB",
        text: "Refund of Rs. 200.00 from SWIGGY credited to ICICI Bank Credit Card XX4321.",
        received_at: "2026-12-28T16:00:00+05:30",
      },
      { now: FIXED_NOW },
    );
    await ingestSmsForUser(
      userId,
      {
        sender: "VM-ICICIB",
        text: "ICICI Bank Acct XX1122 debited for Rs 12,000.00 on 28-Dec-26; CRED Club towards ICICI Credit Card bill payment.",
        received_at: "2026-12-28T17:00:00+05:30",
      },
      { now: FIXED_NOW },
    );

    // Quick-update category on s1
    await quickUpdatePersonalCategory(userId, s1.expenseId!, 11);

    const brief = await getDailyBrief(userId, "2026-12-28", "INR");
    expect(brief.hasRealSpends).toBe(true);
    expect(brief.spendCount).toBe(2);
    expect(brief.todayNetSpend).toBe(73500); // 485 + 250
    expect(brief.mtdNetSpend).toBe(173500); // 1000 + 735
    // Only accounts with real spend activity today (ICICI CC + Prathama Bank; NOT ICICI Savings or Slice)
    expect(brief.byAccount.map((a) => a.accountName).sort()).toEqual(["ICICI Credit Card", "Prathama Bank Savings"]);
    expect(brief.refunds.count).toBe(1);
    expect(brief.refunds.total).toBe(20000);
    expect(brief.selfTransfers.count).toBe(1);
    expect(brief.selfTransfers.total).toBe(1200000);

    // Verify /spending monthly summary also excludes self-transfer & refund from net spend
    const spending = await getSpending(userId, "2026-12", "INR");
    expect(spending.personal).toBe(173500);
    expect(spending.selfTransfersCount).toBe(1);
    expect(spending.refundsCount).toBe(1);

    // Render email
    const email = renderDailyBriefEmail(brief, "Shivansh", "https://splitly-one-blush.vercel.app");
    expect(email.subject).toContain("735.00");
    expect(email.text).toContain("Prathama Bank Savings");
    expect(email.text).toContain("Self-transfers");
    expect(email.html).toContain("Daily Spend Brief");

    // Scheduled cron runner respects daily_brief_time and sends once per IST date
    await updateWebhookSettings(userId, { dailyBriefEnabled: true, dailyBriefTime: "22:30" });
    // At 21:00 IST (15:30 UTC) -> not due yet
    const early = await runScheduledDailyBriefs(new Date("2026-12-28T15:30:00Z"));
    expect(early.checked).toBe(0);
    expect(early.sent).toBe(0);

    // At 22:35 IST (17:05 UTC) -> due and sends to dev_mailbox
    const onTime = await runScheduledDailyBriefs(new Date("2026-12-28T17:05:00Z"));
    expect(onTime.checked).toBe(1);
    expect(onTime.sent).toBe(1);

    // Second run same day -> already sent
    const repeat = await runScheduledDailyBriefs(new Date("2026-12-28T17:35:00Z"));
    expect(repeat.checked).toBe(0);

    const mailbox = await all<{ subject: string }>("SELECT subject FROM dev_mailbox");
    expect(mailbox.length).toBe(1);
    expect(mailbox[0].subject).toContain("Splitly Daily Brief");

    // Cron HTTP route auth check
    process.env.CRON_SECRET = "test-cron-secret-xyz";
    const cronUnauth = await cronBriefGet(new Request("http://localhost/api/cron/daily-brief"));
    expect(cronUnauth.status).toBe(401);
    const cronAuth = await cronBriefPost(
      new Request("http://localhost/api/cron/daily-brief", {
        method: "POST",
        headers: { authorization: "Bearer test-cron-secret-xyz" },
      }),
    );
    expect(cronAuth.status).toBe(200);
    const cronJson = await cronAuth.json();
    expect(cronJson.ok).toBe(true);
    delete process.env.CRON_SECRET;

    // Clean up dev_mailbox just to be tidy
    await run("DELETE FROM dev_mailbox");
  });
});

describe("move personal spends to split and two-way duplicate prevention", () => {
  let me = 0;
  let friend = 0;
  let n = 0;

  const split = (over: Partial<svc.ExpenseInput> = {}, payer = me): Promise<number> =>
    svc.createExpense(me, {
      groupId: null,
      description: "Group lunch",
      amount: 100000,
      currency: "INR",
      date: "2026-12-28",
      categoryId: null,
      splitType: "equal",
      participants: [{ userId: me, value: 0 }, { userId: friend, value: 0 }],
      payers: [{ userId: payer, paid: 100000 }],
      ...over,
    });

  const sms = (text: string, at = "2026-12-28T13:00:00+05:30") =>
    ingestSmsForUser(me, { sender: "AX-ICICIT", text, received_at: at }, { now: FIXED_NOW });
  const lunchSms = (amt = "1,000.00") => "ICICI Bank Acct XX1122 debited for Rs " + amt + " on 28-Dec-26; GROUP LUNCH credited. UPI:536212345678.";
  const live = async (id: number) => (await get<{ deleted_at: string | null; moved_to_expense_id: number | null }>("SELECT deleted_at, moved_to_expense_id FROM personal_expenses WHERE id = ?", id))!;
  const personalCount = async () => Number((await get<{ n: number }>("SELECT COUNT(*) AS n FROM personal_expenses WHERE user_id = ? AND deleted_at IS NULL", me))!.n);

  beforeEach(async () => {
    await run("UPDATE sms_webhook_configs SET daily_brief_enabled = FALSE");
    me = await insert("INSERT INTO users (email, name, default_currency, joined_at) VALUES (?, 'Me', 'INR', utc_now())", "mover" + ++n + "@example.com");
    friend = await insert("INSERT INTO users (email, name, default_currency, joined_at) VALUES (?, 'Friend', 'INR', utc_now())", "friend" + n + "@example.com");
    await run("INSERT INTO friendships (user_id, friend_id) VALUES (?, ?), (?, ?)", me, friend, friend, me);
    await createBankAccount(me, { name: "ICICI Bank Savings", bank_name: "ICICI Bank", account_type: "savings", last4: "1122", match_keywords: "icici" });
  });

  afterAll(() => closeDb());

  it("moves an SMS personal spend to a split expense, and a retry of the SMS doesn't bring it back", async () => {
    const r = await sms(lunchSms());
    expect(r.status).toBe("ingested");
    const splitId = await split();
    expect(await reconcileAfterSplitCreated(me, splitId, r.expenseId)).toBe("moved");
    expect(await live(r.expenseId!)).toMatchObject({ moved_to_expense_id: splitId });
    expect((await live(r.expenseId!)).deleted_at).not.toBeNull();
    expect(await personalCount()).toBe(0);

    const again = await sms(lunchSms());
    expect(again.status).toBe("duplicate");
    expect(await personalCount()).toBe(0);
    const log = await get<{ split_expense_id: number; ignore_reason: string }>("SELECT split_expense_id, ignore_reason FROM sms_ingest_logs WHERE personal_expense_id = ?", r.expenseId!);
    expect(log).toMatchObject({ split_expense_id: splitId, ignore_reason: "moved_to_split:" + splitId });
  });

  it("moves a manual personal expense too, and won't move someone else's", async () => {
    const pid = await personal.createPersonalExpense(me, { description: "Lunch", amount: 100000, currency: "INR", date: "2026-12-28", categoryId: null });
    expect(await getMovablePersonal(friend, pid)).toBeUndefined();
    const splitId = await split();
    expect(await reconcileAfterSplitCreated(friend, splitId, pid)).toBeNull();
    expect((await live(pid)).deleted_at).toBeNull();
    expect(await reconcileAfterSplitCreated(me, splitId, pid)).toBe("moved");
    expect((await live(pid)).deleted_at).not.toBeNull();
  });

  it("split added first: a matching SMS later is logged, not added to Spending", async () => {
    const splitId = await split({ date: "2026-12-27" }); // one day earlier still matches
    const r = await sms(lunchSms());
    expect(r.status).toBe("ignored");
    expect(r.ignoreReason).toBe("already_in_split");
    expect(r.splitExpenseId).toBe(splitId);
    expect(await personalCount()).toBe(0);
    const log = await get<{ status: string; split_expense_id: number }>("SELECT status, split_expense_id FROM sms_ingest_logs WHERE id = ?", r.logId);
    expect(log).toMatchObject({ status: "ignored", split_expense_id: splitId });

    // A second SMS with the same amount isn't swallowed by the already-claimed split expense.
    const second = await sms(lunchSms().replace("GROUP LUNCH", "DINNER"));
    expect(second.status).toBe("ingested");
  });

  it("SMS first: a matching split expense added later removes the SMS duplicate", async () => {
    const r = await sms(lunchSms());
    const splitId = await split({ date: "2026-12-29" });
    expect(await reconcileAfterSplitCreated(me, splitId)).toBe("auto_removed");
    const row = await live(r.expenseId!);
    expect(row.deleted_at).not.toBeNull();
    expect(row.moved_to_expense_id).toBe(splitId);
    const log = await get<{ ignore_reason: string }>("SELECT ignore_reason FROM sms_ingest_logs WHERE personal_expense_id = ?", r.expenseId!);
    expect(log!.ignore_reason).toBe("auto_removed_duplicate_of_split:" + splitId);
  });

  it("doesn't match a different payer, a different amount, more than a day apart, or manual personal spends", async () => {
    // Different payer
    await split({}, friend);
    expect((await sms(lunchSms())).status).toBe("ingested");

    // Different amount
    const other = await sms(lunchSms("750.00"));
    expect(other.status).toBe("ingested");

    // Two days apart
    const old = await sms(lunchSms("640.00"), "2026-12-20T13:00:00+05:30");
    await split({ amount: 64000, date: "2026-12-22", payers: [{ userId: me, paid: 64000 }] });
    expect(await reconcileAfterSplitCreated(me, (await get<{ id: number }>("SELECT MAX(id) AS id FROM expenses"))!.id)).toBeNull();
    expect((await live(old.expenseId!)).deleted_at).toBeNull();

    // Manual personal spends are never auto-removed
    const manual = await personal.createPersonalExpense(me, { description: "Cash", amount: 55500, currency: "INR", date: "2026-12-28", categoryId: null });
    const s2 = await split({ amount: 55500, payers: [{ userId: me, paid: 55500 }] });
    expect(await reconcileAfterSplitCreated(me, s2)).toBeNull();
    expect((await live(manual)).deleted_at).toBeNull();
  });
});
