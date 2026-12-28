// Moving personal spends into split / group expenses, and keeping SMS-tracked spends from being
// counted twice when the same payment is also recorded as a split expense.
//
// A split expense is "paid by" a user when that user's paid_cents on it equals the full amount
// (the SMS alert is for the whole payment). Dates match within one day either way.
import { all, get, run, tx } from "./db";
import { addDays } from "./time";

export const MATCH_WINDOW_DAYS = 1;

const window = (date: string) => [addDays(date, -MATCH_WINDOW_DAYS), addDays(date, MATCH_WINDOW_DAYS)] as const;

/** Split expenses already tied to an SMS (linked on arrival, or created by moving / auto-removing a personal spend). */
const CLAIMED = `SELECT split_expense_id FROM sms_ingest_logs WHERE split_expense_id IS NOT NULL
                 UNION SELECT moved_to_expense_id FROM personal_expenses WHERE moved_to_expense_id IS NOT NULL`;

/** A split / group expense paid in full by the user that matches amount, currency and date, and isn't tied to an SMS yet. */
export async function findMatchingSplitExpense(userId: number, amountCents: number, currency: string, date: string): Promise<{ id: number; description: string } | null> {
  const [from, to] = window(date);
  const rows = await all<{ id: number; description: string }>(
    `SELECT e.id, e.description FROM expenses e
       JOIN expense_shares s ON s.expense_id = e.id AND s.user_id = ?
      WHERE e.deleted_at IS NULL AND e.is_payment = 0 AND e.currency = ?
        AND e.amount_cents = ? AND s.paid_cents = e.amount_cents
        AND e.date >= ? AND e.date <= ?
        AND e.id NOT IN (` + CLAIMED + `)
      ORDER BY ABS(e.date::date - ?::date), e.id DESC
      LIMIT 1`,
    userId, currency, amountCents, from, to, date,
  );
  return rows[0] ?? null;
}

/** The closest SMS-tracked personal spend matching a split expense the user paid in full. */
export async function findMatchingSmsPersonal(userId: number, amountCents: number, currency: string, date: string): Promise<{ id: number } | null> {
  const [from, to] = window(date);
  const rows = await all<{ id: number }>(
    `SELECT id FROM personal_expenses
      WHERE user_id = ? AND deleted_at IS NULL AND source = 'sms' AND txn_type = 'spend'
        AND currency = ? AND amount_cents = ? AND date >= ? AND date <= ?
      ORDER BY ABS(date::date - ?::date), id DESC
      LIMIT 1`,
    userId, currency, amountCents, from, to, date,
  );
  return rows[0] ?? null;
}

/** How much of a split expense the user paid. */
export async function paidByUser(expenseId: number, userId: number): Promise<{ amount: number; paid: number; currency: string; date: string } | null> {
  const r = await get<{ amount_cents: number; paid_cents: number | null; currency: string; date: string }>(
    `SELECT e.amount_cents, e.currency, e.date, s.paid_cents FROM expenses e
       LEFT JOIN expense_shares s ON s.expense_id = e.id AND s.user_id = ?
      WHERE e.id = ? AND e.is_payment = 0`,
    userId, expenseId,
  );
  return r ? { amount: r.amount_cents, paid: r.paid_cents ?? 0, currency: r.currency, date: r.date } : null;
}

/**
 * Remove a personal expense the user owns because it now lives in split expense splitId.
 * Soft delete, so it can be restored from its page; the SMS log keeps its dedupe hash.
 */
export async function retirePersonalExpense(userId: number, personalId: number, splitId: number, note: string): Promise<boolean> {
  const row = await get<{ id: number }>(
    "UPDATE personal_expenses SET deleted_at = utc_now(), moved_to_expense_id = ?, updated_at = utc_now() WHERE id = ? AND user_id = ? AND deleted_at IS NULL RETURNING id",
    splitId, personalId, userId,
  );
  if (!row) return false;
  await run("UPDATE sms_ingest_logs SET split_expense_id = ?, ignore_reason = ? WHERE personal_expense_id = ?", splitId, note, personalId);
  return true;
}

/** After a split expense is created: retire the personal expense it was moved from, or an SMS duplicate of it. */
export async function reconcileAfterSplitCreated(userId: number, splitId: number, fromPersonalId?: number | null): Promise<"moved" | "auto_removed" | null> {
  return await tx(async () => {
    if (fromPersonalId) {
      const ok = await retirePersonalExpense(userId, fromPersonalId, splitId, "moved_to_split:" + splitId);
      return ok ? "moved" : null;
    }
    const e = await paidByUser(splitId, userId);
    if (!e || e.paid !== e.amount) return null;
    const dup = await findMatchingSmsPersonal(userId, e.amount, e.currency, e.date);
    if (!dup) return null;
    return (await retirePersonalExpense(userId, dup.id, splitId, "auto_removed_duplicate_of_split:" + splitId)) ? "auto_removed" : null;
  });
}

/** A personal expense the user can move (owned, not deleted). */
export async function getMovablePersonal(userId: number, id: number) {
  return await get<{ id: number; description: string; amount_cents: number; currency: string; date: string; category_id: number | null; notes: string | null }>(
    "SELECT id, description, amount_cents, currency, date, category_id, notes FROM personal_expenses WHERE id = ? AND user_id = ? AND deleted_at IS NULL",
    id, userId,
  );
}
