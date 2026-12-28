// Personal finance: spends that aren't shared with anyone (personal_expenses), and the combined
// "My spending" view = personal expenses + MY SHARE of every group / friend expense.
//
// A group expense counts at what you owe on it (expense_shares.owed_cents), never at its full
// amount and never at what you paid — that's what the expense really cost you. Settle-up
// payments are not spending, so they're left out.
import { all, get, insert, run } from "./db";
import { GENERAL_CATEGORY_ID } from "./categories";
import { isCurrency } from "./money";
import { PAYMENT_METHODS, type PersonalMethod } from "./personal-methods";
import { addMonths, monthRange } from "./time";

export { PAYMENT_METHODS, type PersonalMethod };
import { listCategories, SplitError, type CategoryRow } from "./services";

const isMethod = (v: unknown): v is PersonalMethod => PAYMENT_METHODS.some((m) => m.value === v);

export interface PersonalInput {
  description: string;
  amount: number; // minor units
  currency: string;
  date: string; // YYYY-MM-DD (IST)
  categoryId: number | null;
  notes?: string;
  method?: string | null;
}

export interface PersonalExpenseRow {
  id: number;
  user_id: number;
  description: string;
  amount_cents: number;
  currency: string;
  date: string;
  category_id: number | null;
  notes: string | null;
  payment_method: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  source?: string;
  txn_type?: string;
  bank_account_id?: number | null;
  raw_merchant?: string | null;
  needs_review?: boolean;
  moved_to_expense_id?: number | null;
}

async function validate(input: PersonalInput) {
  const description = input.description.trim();
  if (!description) throw new SplitError("Add a description");
  if (description.length > 120) throw new SplitError("Description is too long (120 characters max)");
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) throw new SplitError("Enter an amount greater than zero");
  if (!isCurrency(input.currency)) throw new SplitError("Unknown currency");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date) || Number.isNaN(Date.parse(`${input.date}T00:00:00Z`))) throw new SplitError("Pick a date");
  const notes = input.notes?.trim() || null;
  if (notes && notes.length > 1000) throw new SplitError("Notes are too long");
  const method = input.method ? (isMethod(input.method) ? input.method : null) : null;
  let categoryId = input.categoryId ?? GENERAL_CATEGORY_ID;
  if (categoryId !== GENERAL_CATEGORY_ID && !(await get("SELECT 1 AS ok FROM categories WHERE id = ?", categoryId))) categoryId = GENERAL_CATEGORY_ID;
  return { description, notes, method, categoryId };
}

export async function createPersonalExpense(userId: number, input: PersonalInput): Promise<number> {
  const v = await validate(input);
  return await insert(
    `INSERT INTO personal_expenses (user_id, description, amount_cents, currency, date, category_id, notes, payment_method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    userId, v.description, input.amount, input.currency, input.date, v.categoryId, v.notes, v.method,
  );
}

export async function getPersonalExpense(userId: number, id: number): Promise<PersonalExpenseRow | undefined> {
  return await get<PersonalExpenseRow>("SELECT * FROM personal_expenses WHERE id = ? AND user_id = ?", id, userId);
}

export async function updatePersonalExpense(userId: number, id: number, input: PersonalInput): Promise<void> {
  const cur = await getPersonalExpense(userId, id);
  if (!cur || cur.deleted_at) throw new SplitError("Expense not found");
  const v = await validate(input);
  await run(
    `UPDATE personal_expenses SET description = ?, amount_cents = ?, currency = ?, date = ?, category_id = ?, notes = ?, payment_method = ?, needs_review = FALSE, updated_at = utc_now()
     WHERE id = ? AND user_id = ?`,
    v.description, input.amount, input.currency, input.date, v.categoryId, v.notes, v.method, id, userId,
  );
}

/** Quick inline category update (used on SMS auto-tracked spends in /spending & Daily Brief). */
export async function quickUpdatePersonalCategory(userId: number, id: number, categoryId: number): Promise<void> {
  const cur = await getPersonalExpense(userId, id);
  if (!cur || cur.deleted_at) throw new SplitError("Expense not found");
  const validCat = categoryId !== GENERAL_CATEGORY_ID && (await get("SELECT 1 AS ok FROM categories WHERE id = ?", categoryId)) ? categoryId : GENERAL_CATEGORY_ID;
  await run(
    "UPDATE personal_expenses SET category_id = ?, needs_review = FALSE, updated_at = utc_now() WHERE id = ? AND user_id = ?",
    validCat,
    id,
    userId,
  );
}

/** Correct how an SMS transaction is counted (spend / refund / self-transfer) and which account it belongs to. */
export async function updatePersonalTxnMeta(userId: number, id: number, txnType: string, bankAccountId: number | null): Promise<void> {
  if (!["spend", "refund", "self_transfer"].includes(txnType)) throw new SplitError("Unknown transaction type");
  const cur = await getPersonalExpense(userId, id);
  if (!cur || cur.deleted_at) throw new SplitError("Expense not found");
  if (bankAccountId !== null && !(await get("SELECT 1 AS ok FROM user_bank_accounts WHERE id = ? AND user_id = ?", bankAccountId, userId)))
    throw new SplitError("Bank account not found");
  await run(
    "UPDATE personal_expenses SET txn_type = ?, bank_account_id = ?, needs_review = FALSE, updated_at = utc_now() WHERE id = ? AND user_id = ?",
    txnType, bankAccountId, id, userId,
  );
}

/** Soft delete (kept in the table, hidden everywhere); restore = true brings it back. */
export async function setPersonalDeleted(userId: number, id: number, deleted: boolean): Promise<PersonalExpenseRow> {
  const cur = await getPersonalExpense(userId, id);
  if (!cur) throw new SplitError("Expense not found");
  await run(`UPDATE personal_expenses SET deleted_at = ${deleted ? "utc_now()" : "NULL"}, updated_at = utc_now() WHERE id = ? AND user_id = ?`, id, userId);
  return cur;
}

/** Currencies the user has any spending in (personal or shared), their default first. */
export async function spendingCurrencies(userId: number, defaultCurrency: string): Promise<string[]> {
  const rows = await all<{ currency: string }>(
    `SELECT currency FROM personal_expenses WHERE user_id = ? AND deleted_at IS NULL
     UNION
     SELECT e.currency FROM expense_shares s JOIN expenses e ON e.id = s.expense_id
      WHERE s.user_id = ? AND s.owed_cents > 0 AND e.is_payment = 0 AND e.deleted_at IS NULL`,
    userId, userId,
  );
  const set = new Set(rows.map((r) => r.currency));
  set.add(defaultCurrency);
  return [defaultCurrency, ...[...set].filter((c) => c !== defaultCurrency).sort()];
}

// ───────── the combined view ─────────

export type SpendKind = "personal" | "group" | "friend";
export interface SpendItem {
  key: string; // unique per row: "p<id>" personal, "e<id>" shared
  kind: SpendKind;
  id: number; // personal_expenses.id or expenses.id
  description: string;
  date: string;
  amount: number; // what it cost ME (personal: the amount; shared: my share)
  fullAmount: number; // personal: same as amount; shared: the whole bill
  categoryId: number;
  groupId: number | null;
  groupName: string | null;
  method: string | null;
  source?: "manual" | "sms";
  txnType?: "spend" | "refund" | "self_transfer";
  bankAccountName?: string | null;
  needsReview?: boolean;
}

export interface SpendRaw {
  personal: { id: number; description: string; amount_cents: number; date: string; category_id: number | null; payment_method: string | null; source?: string | null; txn_type?: string | null; bank_account_id?: number | null; bank_account_name?: string | null; needs_review?: boolean | null }[];
  shared: { id: number; description: string; amount_cents: number; date: string; category_id: number | null; group_id: number | null; group_name: string | null; owed_cents: number }[];
}

export interface CategorySpend {
  id: number;
  name: string;
  icon: string;
  color: string;
  personal: number;
  group: number;
  total: number;
}
export interface SubcategorySpend { id: number; name: string; icon: string; parent: string; personal: number; group: number; total: number }
export interface MonthSpend { month: string; personal: number; group: number; total: number }

export interface SpendingSummary {
  month: string;
  currency: string;
  from: string;
  to: string;
  total: number;
  personal: number;
  group: number; // my share of group + friend expenses
  count: number;
  personalCount: number;
  groupCount: number;
  items: SpendItem[]; // newest first, only this month
  byCategory: CategorySpend[];
  bySubcategory: SubcategorySpend[];
  byMonth: MonthSpend[]; // last 6 months ending at `month`, oldest first (zero months included)
  byDay: { date: string; total: number }[];
  refundsTotal: number;
  refundsCount: number;
  selfTransfersTotal: number;
  selfTransfersCount: number;
  nonSpendItems: SpendItem[];
}

/** Pure: turn raw rows (a 6-month window) into the month's summary. Exported for tests. */
export function summarizeSpending(raw: SpendRaw, categories: CategoryRow[], month: string, currency: string): SpendingSummary {
  const { from, to } = monthRange(month);
  const cats = new Map(categories.map((c) => [c.id, c]));
  const general = cats.get(GENERAL_CATEGORY_ID) ?? { id: GENERAL_CATEGORY_ID, parent_id: null, name: "General", icon: "🧮", color: "#64748b" };
  const catOf = (id: number | null) => (id ? cats.get(id) : undefined) ?? general;
  const parentOf = (id: number | null) => {
    const c = catOf(id);
    return c.parent_id ? (cats.get(c.parent_id) ?? c) : c;
  };

  const mappedPersonal = raw.personal.map<SpendItem>((r) => ({
    key: `p${r.id}`,
    kind: "personal",
    id: r.id,
    description: r.description,
    date: r.date,
    amount: r.amount_cents,
    fullAmount: r.amount_cents,
    categoryId: catOf(r.category_id).id,
    groupId: null,
    groupName: null,
    method: r.payment_method,
    source: r.source === "sms" ? "sms" : "manual",
    txnType: r.txn_type === "refund" ? "refund" : r.txn_type === "self_transfer" ? "self_transfer" : "spend",
    bankAccountName: r.bank_account_name ?? null,
    needsReview: Boolean(r.needs_review),
  }));

  const nonSpendItems = mappedPersonal
    .filter((i) => i.txnType !== "spend" && i.date >= from && i.date <= to)
    .sort((a, b) => (a.date === b.date ? (a.key < b.key ? 1 : -1) : a.date < b.date ? 1 : -1));
  const refundsTotal = nonSpendItems.filter((i) => i.txnType === "refund").reduce((s, i) => s + i.amount, 0);
  const refundsCount = nonSpendItems.filter((i) => i.txnType === "refund").length;
  const selfTransfersTotal = nonSpendItems.filter((i) => i.txnType === "self_transfer").reduce((s, i) => s + i.amount, 0);
  const selfTransfersCount = nonSpendItems.filter((i) => i.txnType === "self_transfer").length;

  const all: SpendItem[] = [
    ...mappedPersonal.filter((i) => i.txnType === "spend"),
    ...raw.shared.map<SpendItem>((r) => ({
      key: `e${r.id}`, kind: r.group_id === null ? "friend" : "group", id: r.id, description: r.description, date: r.date, amount: r.owed_cents,
      fullAmount: r.amount_cents, categoryId: catOf(r.category_id).id, groupId: r.group_id, groupName: r.group_name, method: null,
    })),
  ];

  const items = all.filter((i) => i.date >= from && i.date <= to).sort((a, b) => (a.date === b.date ? (a.key < b.key ? 1 : -1) : a.date < b.date ? 1 : -1));
  const isPersonal = (i: SpendItem) => i.kind === "personal";

  const byCat = new Map<number, CategorySpend>();
  const bySub = new Map<number, SubcategorySpend>();
  const byDay = new Map<string, number>();
  let personal = 0;
  let group = 0;
  let personalCount = 0;
  for (const i of items) {
    if (isPersonal(i)) { personal += i.amount; personalCount++; } else group += i.amount;
    const p = parentOf(i.categoryId);
    const rec = byCat.get(p.id) ?? { id: p.id, name: p.name, icon: p.icon, color: p.color, personal: 0, group: 0, total: 0 };
    rec[isPersonal(i) ? "personal" : "group"] += i.amount;
    rec.total += i.amount;
    byCat.set(p.id, rec);
    const c = catOf(i.categoryId);
    const srec = bySub.get(c.id) ?? { id: c.id, name: c.name, icon: c.icon, parent: p.name, personal: 0, group: 0, total: 0 };
    srec[isPersonal(i) ? "personal" : "group"] += i.amount;
    srec.total += i.amount;
    bySub.set(c.id, srec);
    byDay.set(i.date, (byDay.get(i.date) ?? 0) + i.amount);
  }

  const months: MonthSpend[] = [];
  for (let k = 5; k >= 0; k--) months.push({ month: addMonths(month, -k), personal: 0, group: 0, total: 0 });
  const idx = new Map(months.map((m) => [m.month, m]));
  for (const i of all) {
    const m = idx.get(i.date.slice(0, 7));
    if (!m) continue;
    m[isPersonal(i) ? "personal" : "group"] += i.amount;
    m.total += i.amount;
  }

  return {
    month, currency, from, to,
    total: personal + group, personal, group,
    count: items.length, personalCount, groupCount: items.length - personalCount,
    items,
    byCategory: [...byCat.values()].sort((a, b) => b.total - a.total),
    bySubcategory: [...bySub.values()].sort((a, b) => b.total - a.total),
    byMonth: months,
    byDay: [...byDay.entries()].map(([date, total]) => ({ date, total })).sort((a, b) => (a.date < b.date ? -1 : 1)),
    refundsTotal,
    refundsCount,
    selfTransfersTotal,
    selfTransfersCount,
    nonSpendItems,
  };
}

/** My spending for one IST month in one currency: personal expenses + my share of group/friend expenses. */
export async function getSpending(userId: number, month: string, currency: string): Promise<SpendingSummary> {
  const winFrom = monthRange(addMonths(month, -5)).from;
  const winTo = monthRange(month).to;
  const [personal, shared, categories] = await Promise.all([
    all<SpendRaw["personal"][number]>(
      `SELECT pe.id, pe.description, pe.amount_cents, pe.date, pe.category_id, pe.payment_method,
              pe.source, pe.txn_type, pe.bank_account_id, ba.name AS bank_account_name, pe.needs_review
         FROM personal_expenses pe
         LEFT JOIN user_bank_accounts ba ON ba.id = pe.bank_account_id
        WHERE pe.user_id = ? AND pe.deleted_at IS NULL AND pe.currency = ? AND pe.date >= ? AND pe.date <= ?`,
      userId, currency, winFrom, winTo,
    ),
    all<SpendRaw["shared"][number]>(
      `SELECT e.id, e.description, e.amount_cents, e.date, e.category_id, e.group_id, g.name AS group_name, s.owed_cents
         FROM expense_shares s
         JOIN expenses e ON e.id = s.expense_id
         LEFT JOIN groups g ON g.id = e.group_id
        WHERE s.user_id = ? AND s.owed_cents > 0 AND e.deleted_at IS NULL AND e.is_payment = 0
          AND e.currency = ? AND e.date >= ? AND e.date <= ?`,
      userId, currency, winFrom, winTo,
    ),
    listCategories(),
  ]);
  return summarizeSpending({ personal, shared }, categories, month, currency);
}
