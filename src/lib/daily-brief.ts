import { all, get, run } from "./db";
import { GENERAL_CATEGORY_ID } from "./categories";
import { sendMail } from "./mail";
import { formatMoney } from "./money";
import { listCategories } from "./services";
import { formatDayIST, todayIST } from "./time";

export interface DailyBriefAccountRow {
  accountId: number | null;
  accountName: string;
  bankName: string | null;
  total: number;
  count: number;
}

export interface DailyBriefCategoryRow {
  id: number;
  name: string;
  icon: string;
  color: string;
  total: number;
  count: number;
}

export interface DailyBriefTransaction {
  id: number;
  description: string;
  amount: number;
  categoryId: number;
  categoryName: string;
  categoryIcon: string;
  accountName: string | null;
  source: string;
  needsReview: boolean;
  paymentMethod: string | null;
}

export interface DailyBriefNoteItem {
  id: number;
  description: string;
  amount: number;
  accountName: string | null;
}

export interface DailyBrief {
  date: string; // YYYY-MM-DD (IST)
  currency: string;
  todayNetSpend: number;
  mtdNetSpend: number;
  spendCount: number;
  hasRealSpends: boolean;
  byAccount: DailyBriefAccountRow[];
  byCategory: DailyBriefCategoryRow[];
  transactions: DailyBriefTransaction[];
  refunds: { count: number; total: number; items: DailyBriefNoteItem[] };
  selfTransfers: { count: number; total: number; items: DailyBriefNoteItem[] };
}

interface RawPersonalRow {
  id: number;
  description: string;
  amount_cents: number;
  category_id: number | null;
  payment_method: string | null;
  source: string;
  txn_type: string;
  bank_account_id: number | null;
  bank_account_name: string | null;
  bank_name: string | null;
  needs_review: boolean;
}

/** Aggregate a user's Daily Spend Brief for one IST calendar date. */
export async function getDailyBrief(userId: number, dateIST: string, currency = "INR"): Promise<DailyBrief> {
  const monthStart = `${dateIST.slice(0, 7)}-01`;
  const [dayRows, mtdRow, categories] = await Promise.all([
    all<RawPersonalRow>(
      `SELECT pe.id, pe.description, pe.amount_cents, pe.category_id, pe.payment_method,
              pe.source, pe.txn_type, pe.bank_account_id,
              ba.name AS bank_account_name, ba.bank_name, pe.needs_review
         FROM personal_expenses pe
         LEFT JOIN user_bank_accounts ba ON ba.id = pe.bank_account_id
        WHERE pe.user_id = ? AND pe.deleted_at IS NULL AND pe.currency = ? AND pe.date = ?
        ORDER BY pe.id DESC`,
      userId,
      currency,
      dateIST,
    ),
    get<{ total: number }>(
      `SELECT COALESCE(SUM(amount_cents), 0) AS total
         FROM personal_expenses
        WHERE user_id = ? AND deleted_at IS NULL AND currency = ?
          AND txn_type = 'spend' AND date >= ? AND date <= ?`,
      userId,
      currency,
      monthStart,
      dateIST,
    ),
    listCategories(),
  ]);

  const cats = new Map(categories.map((c) => [c.id, c]));
  const general = cats.get(GENERAL_CATEGORY_ID) ?? { id: GENERAL_CATEGORY_ID, parent_id: null, name: "General", icon: "🧮", color: "#64748b" };
  const catOf = (id: number | null) => (id ? cats.get(id) : undefined) ?? general;
  const parentOf = (id: number | null) => {
    const c = catOf(id);
    return c.parent_id ? (cats.get(c.parent_id) ?? c) : c;
  };

  let todayNetSpend = 0;
  const byAccountMap = new Map<string, DailyBriefAccountRow>();
  const byCategoryMap = new Map<number, DailyBriefCategoryRow>();
  const transactions: DailyBriefTransaction[] = [];
  const refundItems: DailyBriefNoteItem[] = [];
  const selfTransferItems: DailyBriefNoteItem[] = [];

  for (const r of dayRows) {
    const txnType = r.txn_type || "spend";
    if (txnType === "refund") {
      refundItems.push({ id: r.id, description: r.description, amount: r.amount_cents, accountName: r.bank_account_name });
      continue;
    }
    if (txnType === "self_transfer") {
      selfTransferItems.push({ id: r.id, description: r.description, amount: r.amount_cents, accountName: r.bank_account_name });
      continue;
    }

    // Real spend
    todayNetSpend += r.amount_cents;
    const c = catOf(r.category_id);
    const p = parentOf(r.category_id);

    transactions.push({
      id: r.id,
      description: r.description,
      amount: r.amount_cents,
      categoryId: c.id,
      categoryName: c.name,
      categoryIcon: c.icon,
      accountName: r.bank_account_name,
      source: r.source || "manual",
      needsReview: Boolean(r.needs_review),
      paymentMethod: r.payment_method,
    });

    const accKey = r.bank_account_id ? `acc:${r.bank_account_id}` : "manual";
    const accRec = byAccountMap.get(accKey) ?? {
      accountId: r.bank_account_id,
      accountName: r.bank_account_name ?? "Manual / Unassigned",
      bankName: r.bank_name,
      total: 0,
      count: 0,
    };
    accRec.total += r.amount_cents;
    accRec.count += 1;
    byAccountMap.set(accKey, accRec);

    const catRec = byCategoryMap.get(p.id) ?? {
      id: p.id,
      name: p.name,
      icon: p.icon,
      color: p.color,
      total: 0,
      count: 0,
    };
    catRec.total += r.amount_cents;
    catRec.count += 1;
    byCategoryMap.set(p.id, catRec);
  }

  return {
    date: dateIST,
    currency,
    todayNetSpend,
    mtdNetSpend: Number(mtdRow?.total ?? 0),
    spendCount: transactions.length,
    hasRealSpends: transactions.length > 0,
    byAccount: [...byAccountMap.values()].sort((a, b) => b.total - a.total),
    byCategory: [...byCategoryMap.values()].sort((a, b) => b.total - a.total),
    transactions,
    refunds: { count: refundItems.length, total: refundItems.reduce((s, i) => s + i.amount, 0), items: refundItems },
    selfTransfers: { count: selfTransferItems.length, total: selfTransferItems.reduce((s, i) => s + i.amount, 0), items: selfTransferItems },
  };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

const EMAIL_LIST_LIMIT = 15;

/** Render a scannable HTML + plain-text Daily Spend Brief email. */
export function renderDailyBriefEmail(
  brief: DailyBrief,
  userName: string,
  appUrl: string,
): { subject: string; text: string; html: string } {
  const dayLabel = formatDayIST(brief.date);
  const todayStr = formatMoney(brief.todayNetSpend, brief.currency);
  const mtdStr = formatMoney(brief.mtdNetSpend, brief.currency);
  const subject = `Splitly Daily Brief (${dayLabel}): ${todayStr} spent`;
  const link = `${appUrl.replace(/\/$/, "")}/spending?briefDate=${brief.date}`;

  const lines: string[] = [
    `Hi ${userName || "there"},`,
    ``,
    `Your Splitly Daily Spend Brief for ${dayLabel}:`,
    `• Today's net spend: ${todayStr} (${brief.spendCount} transaction${brief.spendCount === 1 ? "" : "s"})`,
    `• Month-to-date spend: ${mtdStr}`,
    ``,
    `By account:`,
    ...brief.byAccount.map((a) => `  - ${a.accountName}: ${formatMoney(a.total, brief.currency)} (${a.count})`),
    ``,
    `By category:`,
    ...brief.byCategory.map((c) => `  - ${c.icon} ${c.name}: ${formatMoney(c.total, brief.currency)}`),
    ``,
    `Transactions:`,
    ...brief.transactions.slice(0, EMAIL_LIST_LIMIT).map(
      (t) =>
        `  - ${t.description}: ${formatMoney(t.amount, brief.currency)} (${t.accountName ?? "Manual"} · ${t.categoryName})${t.needsReview ? " [Review]" : ""}`,
    ),
  ];

  if (brief.transactions.length > EMAIL_LIST_LIMIT) lines.push(`  …and ${brief.transactions.length - EMAIL_LIST_LIMIT} more`);
  if (brief.refunds.count > 0) {
    lines.push(``, `Refunds / cashbacks (excluded from spend): ${brief.refunds.count} totalling ${formatMoney(brief.refunds.total, brief.currency)}`);
  }
  if (brief.selfTransfers.count > 0) {
    lines.push(``, `Self-transfers (excluded from spend): ${brief.selfTransfers.count} totalling ${formatMoney(brief.selfTransfers.total, brief.currency)}`);
  }
  lines.push(``, `View & edit in Splitly: ${link}`);

  const accRowsHtml = brief.byAccount
    .map(
      (a) =>
        `<tr><td style="padding:6px 0;color:#334155">${esc(a.accountName)} <span style="color:#94a3b8;font-size:12px">(${a.count})</span></td><td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a">${esc(formatMoney(a.total, brief.currency))}</td></tr>`,
    )
    .join("");

  const catRowsHtml = brief.byCategory
    .map(
      (c) =>
        `<tr><td style="padding:6px 0;color:#334155">${esc(c.icon)} ${esc(c.name)}</td><td style="padding:6px 0;text-align:right;font-weight:600;color:#0f172a">${esc(formatMoney(c.total, brief.currency))}</td></tr>`,
    )
    .join("");

  const txnRowsHtml = brief.transactions.slice(0, EMAIL_LIST_LIMIT)
    .map(
      (t) =>
        `<tr><td style="padding:8px 0;border-bottom:1px solid #f1f5f9"><div style="font-weight:600;color:#0f172a">${esc(t.description)}${t.needsReview ? ' <span style="background:#fef3c7;color:#92400e;font-size:11px;padding:2px 6px;border-radius:999px">Review</span>' : ""}</div><div style="font-size:12px;color:#64748b">${esc(t.categoryIcon)} ${esc(t.categoryName)} · ${esc(t.accountName ?? "Manual")}</div></td><td style="padding:8px 0;border-bottom:1px solid #f1f5f9;text-align:right;font-weight:700;color:#0f766e;white-space:nowrap">${esc(formatMoney(t.amount, brief.currency))}</td></tr>`,
    )
    .join("");

  const notesHtml: string[] = [];
  if (brief.refunds.count > 0) {
    notesHtml.push(
      `<p style="margin:6px 0;font-size:13px;color:#047857">💚 Refunds / cashbacks: ${brief.refunds.count} totalling <b>${esc(formatMoney(brief.refunds.total, brief.currency))}</b> (excluded from net spend)</p>`,
    );
  }
  if (brief.selfTransfers.count > 0) {
    notesHtml.push(
      `<p style="margin:6px 0;font-size:13px;color:#475569">🔄 Self-transfers: ${brief.selfTransfers.count} totalling <b>${esc(formatMoney(brief.selfTransfers.total, brief.currency))}</b> (excluded from net spend)</p>`,
    );
  }

  const html = `<div style="font-family:system-ui,-apple-system,sans-serif;max-width:520px;margin:auto;padding:24px;color:#1e293b">
  <h2 style="color:#0f766e;margin:0 0 4px">Daily Spend Brief</h2>
  <p style="margin:0 0 16px;color:#64748b;font-size:14px">${esc(dayLabel)}</p>
  <table style="width:100%;border-collapse:separate;border-spacing:8px 0;margin:0 -8px 16px">
    <tr>
      <td style="background:#f0fdfa;border:1px solid #ccfbf1;border-radius:12px;padding:12px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#0f766e">Today's net spend</div>
        <div style="font-size:22px;font-weight:800;color:#0f172a;margin-top:4px">${esc(todayStr)}</div>
        <div style="font-size:12px;color:#64748b">${brief.spendCount} transaction${brief.spendCount === 1 ? "" : "s"}</div>
      </td>
      <td style="background:#f8fafc;border:1px solid #e2e8f0;border-radius:12px;padding:12px">
        <div style="font-size:11px;font-weight:700;text-transform:uppercase;color:#475569">Month-to-date</div>
        <div style="font-size:22px;font-weight:800;color:#0f172a;margin-top:4px">${esc(mtdStr)}</div>
        <div style="font-size:12px;color:#64748b">net personal spend</div>
      </td>
    </tr>
  </table>
  <h3 style="font-size:13px;text-transform:uppercase;color:#64748b;margin:16px 0 6px">By account</h3>
  <table style="width:100%;border-collapse:collapse;font-size:14px">${accRowsHtml}</table>
  <h3 style="font-size:13px;text-transform:uppercase;color:#64748b;margin:16px 0 6px">By category</h3>
  <table style="width:100%;border-collapse:collapse;font-size:14px">${catRowsHtml}</table>
  <h3 style="font-size:13px;text-transform:uppercase;color:#64748b;margin:16px 0 6px">Transactions</h3>
  <table style="width:100%;border-collapse:collapse;font-size:14px">${txnRowsHtml}</table>
  ${brief.transactions.length > EMAIL_LIST_LIMIT ? `<p style="font-size:12px;color:#64748b">…and ${brief.transactions.length - EMAIL_LIST_LIMIT} more</p>` : ""}
  ${notesHtml.length ? `<div style="margin-top:14px;padding:10px 12px;background:#f8fafc;border-radius:10px">${notesHtml.join("")}</div>` : ""}
  <p style="margin:20px 0 0"><a href="${esc(link)}" style="display:inline-block;background:#0f766e;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">Open Splitly Spending</a></p>
</div>`;

  return { subject, text: lines.join("\n"), html };
}

function briefAppUrl(): string {
  const strip = (u: string) => u.replace(/\/+$/, "");
  if (process.env.APP_URL) return strip(process.env.APP_URL);
  if (process.env.VERCEL_ENV === "production" && process.env.VERCEL_PROJECT_PRODUCTION_URL) return "https://" + strip(process.env.VERCEL_PROJECT_PRODUCTION_URL);
  if (process.env.VERCEL_URL) return "https://" + strip(process.env.VERCEL_URL);
  return "https://splitly-one-blush.vercel.app";
}

/** Email a user's brief for one IST date. Nothing is sent on a day with no real spends. */
export async function sendDailyBriefEmail(
  userId: number,
  dateIST: string = todayIST(),
  appUrl: string = briefAppUrl(),
): Promise<{ sent: boolean; reason?: string; brief: DailyBrief }> {
  const user = await get<{ email: string; name: string | null }>("SELECT email, name FROM users WHERE id = ?", userId);
  if (!user) throw new Error("User not found");
  const brief = await getDailyBrief(userId, dateIST, "INR");
  if (!brief.hasRealSpends) return { sent: false, reason: "no_real_spends", brief };
  const mail = renderDailyBriefEmail(brief, user.name ?? "", appUrl);
  await sendMail({ to: user.email, ...mail });
  return { sent: true, brief };
}

/** "HH:MM" in IST. */
export function currentTimeIST(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(11, 16);
}

/** Cron runner: one brief per opted-in user per IST date, once their chosen time has passed. */
export async function runScheduledDailyBriefs(now: Date = new Date(), appUrl: string = briefAppUrl()) {
  const dateIST = todayIST(now);
  const timeIST = currentTimeIST(now);
  const due = await all<{ user_id: number; last_brief_sent_date: string | null }>(
    `SELECT user_id, last_brief_sent_date FROM sms_webhook_configs
      WHERE daily_brief_enabled = TRUE AND daily_brief_time <= ?
        AND (last_brief_sent_date IS NULL OR last_brief_sent_date <> ?)`,
    timeIST, dateIST,
  );

  let sent = 0;
  let skippedNoSpends = 0;
  const errors: string[] = [];
  for (const c of due) {
    // Claim the day first so two overlapping runs can't both email.
    const claimed = await get(
      `UPDATE sms_webhook_configs SET last_brief_sent_date = ?, updated_at = utc_now()
        WHERE user_id = ? AND (last_brief_sent_date IS NULL OR last_brief_sent_date <> ?) RETURNING user_id`,
      dateIST, c.user_id, dateIST,
    );
    if (!claimed) continue;
    try {
      const res = await sendDailyBriefEmail(c.user_id, dateIST, appUrl);
      if (res.sent) sent++;
      else skippedNoSpends++;
    } catch (e) {
      await run("UPDATE sms_webhook_configs SET last_brief_sent_date = ? WHERE user_id = ?", c.last_brief_sent_date, c.user_id);
      console.error("[splitly] daily brief email failed", e);
      errors.push("user " + c.user_id + ": email failed");
    }
  }
  return { dateIST, timeIST, checked: due.length, sent, skippedNoSpends, errors };
}
