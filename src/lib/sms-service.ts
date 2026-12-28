// SMS spend tracking: bank accounts, per-user webhook credentials and the ingestion pipeline.
import crypto from "node:crypto";
import { all, get, insert, run, tx } from "./db";
import { listCategories, SplitError } from "./services";
import { parseBankSms, resolveCategoryId, type ParsedSmsResult, type ParsedTransaction, type SmsPayload } from "./sms-parser";
import { ACCOUNT_TYPES, type BankAccountRecord, type BankAccountType, type SmsTxnType } from "./sms-shared";
import { parseInstant } from "./time";
import { findMatchingSplitExpense } from "./spend-move";

export interface SmsWebhookConfigRow {
  user_id: number;
  token_hash: string;
  token_prefix: string;
  enabled: boolean;
  daily_brief_enabled: boolean;
  daily_brief_time: string;
  last_received_at: string | null;
  last_sender: string | null;
  last_status: string | null;
  last_error: string | null;
  last_brief_sent_date: string | null;
  created_at: string;
  updated_at: string;
}

export type PublicWebhookConfig = Omit<SmsWebhookConfigRow, "token_hash">;

export interface SmsIngestLogRow {
  id: number;
  user_id: number;
  sender: string;
  raw_text: string;
  received_at: string;
  status: "ingested" | "ignored" | "duplicate" | "error";
  ignore_reason: string | null;
  parsed_type: string | null;
  parsed_amount_cents: number | null;
  parsed_merchant: string | null;
  bank_account_id: number | null;
  bank_account_name: string | null;
  personal_expense_id: number | null;
  split_expense_id: number | null;
  created_at: string;
}

const sqlTime = (iso: string | Date) => new Date(iso).toISOString().slice(0, 19).replace("T", " ");
const sha256Hex = (v: string) => crypto.createHash("sha256").update(v).digest("hex");

/** Constant-time comparison of two secrets of any length. */
export function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

// ───────── bank accounts ─────────

export async function listBankAccounts(userId: number): Promise<BankAccountRecord[]> {
  return await all<BankAccountRecord>(
    "SELECT id, name, bank_name, account_type, last4, match_keywords, is_active FROM user_bank_accounts WHERE user_id = ? ORDER BY id ASC",
    userId,
  );
}

export interface BankAccountInput {
  name: string;
  bank_name: string;
  account_type: BankAccountType;
  last4?: string | null;
  match_keywords?: string;
  is_active?: boolean;
}

function validateBankAccount(input: BankAccountInput) {
  const name = input.name.trim();
  const bankName = input.bank_name.trim();
  if (!name) throw new SplitError("Enter an account name");
  if (name.length > 80) throw new SplitError("Account name is too long");
  if (!bankName) throw new SplitError("Enter a bank name");
  if (bankName.length > 80) throw new SplitError("Bank name is too long");
  if (!ACCOUNT_TYPES.some((t) => t.value === input.account_type)) throw new SplitError("Pick an account type");
  const rawLast4 = (input.last4 ?? "").trim();
  if (rawLast4 && !/^\d{4}$/.test(rawLast4)) throw new SplitError("Last 4 digits must be exactly 4 numbers");
  const keywords = (input.match_keywords ?? "")
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter(Boolean)
    .join(",")
    .slice(0, 300);
  return { name, bankName, accountType: input.account_type, last4: rawLast4 || null, keywords, active: input.is_active ?? true };
}

export async function createBankAccount(userId: number, input: BankAccountInput): Promise<number> {
  const v = validateBankAccount(input);
  const n = await get<{ n: number }>("SELECT COUNT(*) AS n FROM user_bank_accounts WHERE user_id = ?", userId);
  if (Number(n?.n ?? 0) >= 30) throw new SplitError("You can add up to 30 accounts");
  return await insert(
    "INSERT INTO user_bank_accounts (user_id, name, bank_name, account_type, last4, match_keywords, is_active) VALUES (?, ?, ?, ?, ?, ?, ?)",
    userId, v.name, v.bankName, v.accountType, v.last4, v.keywords, v.active,
  );
}

export async function updateBankAccount(userId: number, id: number, input: BankAccountInput): Promise<void> {
  const v = validateBankAccount(input);
  const row = await get(
    "UPDATE user_bank_accounts SET name = ?, bank_name = ?, account_type = ?, last4 = ?, match_keywords = ?, is_active = ? WHERE id = ? AND user_id = ? RETURNING id",
    v.name, v.bankName, v.accountType, v.last4, v.keywords, v.active, id, userId,
  );
  if (!row) throw new SplitError("Bank account not found");
}

export async function deleteBankAccount(userId: number, id: number): Promise<void> {
  await run("DELETE FROM user_bank_accounts WHERE id = ? AND user_id = ?", id, userId);
}

// ───────── webhook config & auth ─────────

export async function getWebhookConfig(userId: number): Promise<SmsWebhookConfigRow | null> {
  return (await get<SmsWebhookConfigRow>("SELECT * FROM sms_webhook_configs WHERE user_id = ?", userId)) ?? null;
}

export function publicConfig(c: SmsWebhookConfigRow | null): PublicWebhookConfig | null {
  if (!c) return null;
  const rest: Partial<SmsWebhookConfigRow> = { ...c };
  delete rest.token_hash;
  return rest as PublicWebhookConfig;
}

export async function generateOrRotateWebhookToken(userId: number): Promise<{ config: SmsWebhookConfigRow; plainToken: string }> {
  const plainToken = "sp_sms_" + crypto.randomBytes(24).toString("hex");
  const prefix = plainToken.slice(0, 12) + "…" + plainToken.slice(-4);
  await run(
    `INSERT INTO sms_webhook_configs (user_id, token_hash, token_prefix) VALUES (?, ?, ?)
     ON CONFLICT (user_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, token_prefix = EXCLUDED.token_prefix, enabled = TRUE, updated_at = utc_now()`,
    userId, sha256Hex(plainToken), prefix,
  );
  return { config: (await getWebhookConfig(userId))!, plainToken };
}

export async function updateWebhookSettings(
  userId: number,
  input: { enabled?: boolean; dailyBriefEnabled?: boolean; dailyBriefTime?: string },
): Promise<SmsWebhookConfigRow> {
  if (input.dailyBriefTime !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.dailyBriefTime.trim()))
    throw new SplitError("Enter the time as HH:MM (24-hour IST)");
  let existing = await getWebhookConfig(userId);
  if (!existing) {
    // Brief-only setup: store an unusable placeholder until the user generates a real token.
    await run(
      "INSERT INTO sms_webhook_configs (user_id, token_hash, token_prefix, enabled) VALUES (?, ?, '', FALSE) ON CONFLICT (user_id) DO NOTHING",
      userId, sha256Hex(crypto.randomBytes(32).toString("hex")),
    );
    existing = (await getWebhookConfig(userId))!;
  }
  const hasToken = existing.token_prefix !== "";
  await run(
    "UPDATE sms_webhook_configs SET enabled = ?, daily_brief_enabled = ?, daily_brief_time = ?, updated_at = utc_now() WHERE user_id = ?",
    hasToken ? (input.enabled ?? existing.enabled) : false,
    input.dailyBriefEnabled ?? existing.daily_brief_enabled,
    input.dailyBriefTime?.trim() ?? existing.daily_brief_time,
    userId,
  );
  return (await getWebhookConfig(userId))!;
}

export async function authenticateWebhookBearer(authHeader: string | null): Promise<{ userId: number; config: SmsWebhookConfigRow } | null> {
  const token = authHeader?.trim().match(/^Bearer\s+(\S{16,200})$/i)?.[1];
  if (!token) return null;
  const hash = sha256Hex(token);
  const row = await get<SmsWebhookConfigRow>("SELECT * FROM sms_webhook_configs WHERE token_hash = ?", hash);
  if (!row) return null;
  const a = Buffer.from(row.token_hash, "hex");
  const b = Buffer.from(hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (!row.enabled || !row.token_prefix) return null;
  return { userId: row.user_id, config: row };
}

// ───────── ingestion ─────────

export interface IngestSmsResult {
  status: "ingested" | "ignored" | "duplicate";
  logId: number;
  expenseId: number | null;
  ignoreReason?: string;
  txnType?: SmsTxnType;
  parsed?: ParsedTransaction;
  pairedSelfTransferExpenseId?: number;
  splitExpenseId?: number;
  splitDescription?: string;
}

const CROSS_ACCOUNT_WINDOW_MS = 15 * 60 * 1000;

async function touch(userId: number, sender: string, status: string, error: string | null = null) {
  await run(
    "UPDATE sms_webhook_configs SET last_received_at = utc_now(), last_sender = ?, last_status = ?, last_error = ?, updated_at = utc_now() WHERE user_id = ?",
    sender || null, status, error, userId,
  );
}

export async function recordWebhookError(userId: number, sender: string, error: string) {
  await touch(userId, sender.slice(0, 80), "error", error.slice(0, 300));
}

interface LogInput {
  userId: number;
  hash: string;
  sender: string;
  text: string;
  at: string;
  status: SmsIngestLogRow["status"];
  reason?: string | null;
  type?: SmsTxnType | null;
  direction?: string | null;
  amount?: number | null;
  merchant?: string | null;
  accountId?: number | null;
  expenseId?: number | null;
}

function insertLog(l: LogInput) {
  return insert(
    `INSERT INTO sms_ingest_logs (user_id, dedupe_hash, sender, raw_text, received_at, status, ignore_reason, parsed_type, direction, parsed_amount_cents, parsed_merchant, bank_account_id, personal_expense_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    l.userId, l.hash, l.sender, l.text, sqlTime(l.at), l.status, l.reason ?? null, l.type ?? null, l.direction ?? null,
    l.amount ?? null, l.merchant ?? null, l.accountId ?? null, l.expenseId ?? null,
  );
}

interface PairRow {
  id: number;
  status: string;
  parsed_type: string | null;
  received_at: string;
  personal_expense_id: number | null;
}

/** The other leg of a transfer between two of the user's own accounts: same amount, opposite direction, within 15 minutes. */
async function findOppositeLeg(userId: number, amount: number, accountId: number | null, direction: "debit" | "credit", at: string): Promise<PairRow | null> {
  if (accountId === null) return null;
  const t = new Date(at).getTime();
  const rows = await all<PairRow>(
    `SELECT l.id, l.status, l.parsed_type, l.received_at, l.personal_expense_id FROM sms_ingest_logs l
      WHERE l.user_id = ? AND l.parsed_amount_cents = ? AND l.direction = ?
        AND l.bank_account_id IS NOT NULL AND l.bank_account_id <> ?
        AND l.received_at >= ? AND l.received_at <= ?
        AND ((l.status = 'ingested' AND l.parsed_type IN ('spend', 'self_transfer')) OR (l.status = 'ignored' AND l.ignore_reason = 'incoming_credit'))
        AND (l.personal_expense_id IS NULL OR (SELECT COUNT(*) FROM sms_ingest_logs o WHERE o.personal_expense_id = l.personal_expense_id AND o.status = 'ingested') < 2)
      ORDER BY l.id DESC LIMIT 5`,
    userId, amount, direction === "debit" ? "credit" : "debit", accountId,
    sqlTime(new Date(t - CROSS_ACCOUNT_WINDOW_MS)), sqlTime(new Date(t + CROSS_ACCOUNT_WINDOW_MS)),
  );
  return rows.find((r) => Math.abs(parseInstant(r.received_at).getTime() - t) <= CROSS_ACCOUNT_WINDOW_MS) ?? null;
}

/** Parse without saving anything (the in-app "Test SMS parser"). */
export async function previewSms(userId: number, payload: SmsPayload): Promise<ParsedSmsResult> {
  return parseBankSms(payload, await listBankAccounts(userId), userId);
}

/** Reuse the category the user last chose for this merchant, if any. */
async function learnedCategory(userId: number, merchant: string): Promise<number | null> {
  const row = await get<{ category_id: number | null }>(
    `SELECT category_id FROM personal_expenses
      WHERE user_id = ? AND source = 'sms' AND deleted_at IS NULL AND LOWER(COALESCE(raw_merchant, description)) = LOWER(?)
      ORDER BY updated_at DESC, id DESC LIMIT 1`,
    userId, merchant,
  );
  return row?.category_id ?? null;
}

/** filter → dedupe → parse → self-transfer pairing → categorise → personal_expenses + sms_ingest_logs. */
export async function ingestSmsForUser(userId: number, payload: SmsPayload, opts?: { now?: Date }): Promise<IngestSmsResult> {
  const now = opts?.now ?? new Date();
  const sender = (payload.sender ?? "").trim().slice(0, 80);
  const text = (payload.text ?? "").trim().slice(0, 2000);
  const accounts = await listBankAccounts(userId);
  const parsed = parseBankSms({ sender, text, received_at: payload.received_at }, accounts, userId, now);
  const stored = parsed.kind === "ignored" && parsed.reason === "otp" ? "[OTP message removed]" : text;
  const base = { userId, hash: parsed.dedupeHash, sender, text: stored, at: parsed.receivedAtIso };

  return await tx(async () => {
    // Serialise one user's deliveries so concurrent retries can't both pass the duplicate check.
    await run("SELECT pg_advisory_xact_lock(724502, ?)", userId);

    const existing = await get<{ id: number; personal_expense_id: number | null }>(
      "SELECT id, personal_expense_id FROM sms_ingest_logs WHERE user_id = ? AND dedupe_hash = ?",
      userId, parsed.dedupeHash,
    );
    if (existing) {
      const logId = await insertLog({
        ...base,
        hash: parsed.dedupeHash + ":dup:" + crypto.randomBytes(6).toString("hex"),
        status: "duplicate",
        reason: "duplicate_of_" + existing.id,
        expenseId: existing.personal_expense_id,
      });
      await touch(userId, sender, "duplicate");
      return { status: "duplicate" as const, logId, expenseId: existing.personal_expense_id };
    }

    if (parsed.kind === "ignored") {
      const hint = parsed.creditHint;
      if (hint) {
        const pair = await findOppositeLeg(userId, hint.amountCents, hint.bankAccountId, "credit", parsed.receivedAtIso);
        if (pair?.personal_expense_id) {
          await run(
            "UPDATE personal_expenses SET txn_type = 'self_transfer', needs_review = FALSE, updated_at = utc_now() WHERE id = ? AND user_id = ?",
            pair.personal_expense_id, userId,
          );
          await run("UPDATE sms_ingest_logs SET parsed_type = 'self_transfer' WHERE id = ?", pair.id);
          const logId = await insertLog({
            ...base, status: "ingested", type: "self_transfer", direction: "credit", amount: hint.amountCents,
            merchant: hint.merchant, accountId: hint.bankAccountId, expenseId: pair.personal_expense_id,
          });
          await touch(userId, sender, "self_transfer");
          return { status: "ingested" as const, logId, expenseId: pair.personal_expense_id, txnType: "self_transfer" as const, pairedSelfTransferExpenseId: pair.personal_expense_id };
        }
      }
      const logId = await insertLog({
        ...base, status: "ignored", reason: parsed.reason, direction: hint ? "credit" : null,
        amount: hint?.amountCents, merchant: hint?.merchant, accountId: hint?.bankAccountId,
      });
      await touch(userId, sender, "ignored:" + parsed.reason);
      return { status: "ignored" as const, logId, expenseId: null, ignoreReason: parsed.reason };
    }

    // Already recorded as a split / group expense the user paid? Don't add it to Spending again.
    if (parsed.txnType === "spend") {
      const split = await findMatchingSplitExpense(userId, parsed.amountCents, parsed.currency, parsed.istDate);
      if (split) {
        const logId = await insertLog({
          ...base, status: "ignored", reason: "already_in_split", type: "spend", direction: parsed.direction,
          amount: parsed.amountCents, merchant: parsed.merchant, accountId: parsed.bankAccountId,
        });
        await run("UPDATE sms_ingest_logs SET split_expense_id = ? WHERE id = ?", split.id, logId);
        await touch(userId, sender, "ignored:already_in_split");
        return { status: "ignored" as const, logId, expenseId: null, ignoreReason: "already_in_split", splitExpenseId: split.id, splitDescription: split.description };
      }
    }

    let txnType = parsed.txnType;
    const pair = txnType === "refund" ? null : await findOppositeLeg(userId, parsed.amountCents, parsed.bankAccountId, parsed.direction, parsed.receivedAtIso);
    if (pair) txnType = "self_transfer";

    const logFields = { ...base, status: "ingested" as const, type: txnType, direction: parsed.direction, amount: parsed.amountCents, merchant: parsed.merchant, accountId: parsed.bankAccountId };

    // Both legs of one transfer share a single personal_expenses row.
    if (pair?.personal_expense_id) {
      await run(
        "UPDATE personal_expenses SET txn_type = 'self_transfer', needs_review = FALSE, updated_at = utc_now() WHERE id = ? AND user_id = ?",
        pair.personal_expense_id, userId,
      );
      await run("UPDATE sms_ingest_logs SET parsed_type = 'self_transfer' WHERE id = ?", pair.id);
      const logId = await insertLog({ ...logFields, expenseId: pair.personal_expense_id });
      await touch(userId, sender, "self_transfer");
      return {
        status: "ingested" as const, logId, expenseId: pair.personal_expense_id, txnType,
        parsed: { ...parsed, txnType, needsReview: false }, pairedSelfTransferExpenseId: pair.personal_expense_id,
      };
    }

    const categories = await listCategories();
    const learned = txnType === "spend" && parsed.rawMerchant ? await learnedCategory(userId, parsed.rawMerchant) : null;
    const categoryId = resolveCategoryId(learned ?? parsed.categoryId, categories);
    const needsReview = txnType === "spend" && parsed.needsReview;
    const description = (txnType === "self_transfer" && parsed.merchant === "Unknown merchant" ? "Self transfer" : parsed.merchant).slice(0, 120);
    const notes = "Auto-tracked via SMS" + (sender ? " (" + sender + ")" : "");

    const expenseId = await insert(
      `INSERT INTO personal_expenses
         (user_id, description, amount_cents, currency, date, category_id, notes, payment_method, source, txn_type, bank_account_id, raw_merchant, needs_review)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sms', ?, ?, ?, ?)`,
      userId, description, parsed.amountCents, parsed.currency, parsed.istDate, categoryId, notes, parsed.paymentMethod,
      txnType, parsed.bankAccountId, parsed.rawMerchant, needsReview,
    );
    const logId = await insertLog({ ...logFields, expenseId });
    if (pair) {
      await run("UPDATE sms_ingest_logs SET status = 'ingested', ignore_reason = NULL, parsed_type = 'self_transfer', personal_expense_id = ? WHERE id = ?", expenseId, pair.id);
    }
    await touch(userId, sender, txnType);
    return { status: "ingested" as const, logId, expenseId, txnType, parsed: { ...parsed, txnType, categoryId, needsReview, merchant: description } };
  });
}

export async function listSmsIngestLogs(userId: number, limit = 25): Promise<SmsIngestLogRow[]> {
  return await all<SmsIngestLogRow>(
    `SELECT l.id, l.user_id, l.sender, l.raw_text, l.received_at, l.status, l.ignore_reason, l.parsed_type, l.parsed_amount_cents,
            l.parsed_merchant, l.bank_account_id, ba.name AS bank_account_name, l.personal_expense_id, l.split_expense_id, l.created_at
       FROM sms_ingest_logs l
       LEFT JOIN user_bank_accounts ba ON ba.id = l.bank_account_id
      WHERE l.user_id = ?
      ORDER BY l.id DESC
      LIMIT ?`,
    userId, limit,
  );
}
