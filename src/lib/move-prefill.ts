import { centsToInput } from "./money";
import { getMovablePersonal } from "./spend-move";
import type { ExpensePrefill } from "@/components/expense-form";

/** Prefill for /expenses/new?fromPersonal=<id>, or null when the id isn't one of the user's live personal expenses. */
export async function movePrefill(userId: number, raw: string | undefined): Promise<{ id: number; prefill: ExpensePrefill; description: string } | null> {
  const id = Number(raw);
  if (!raw || !Number.isInteger(id) || id <= 0) return null;
  const p = await getMovablePersonal(userId, id);
  if (!p) return null;
  return {
    id,
    description: p.description,
    prefill: { description: p.description, amount: centsToInput(p.amount_cents), currency: p.currency, date: p.date, categoryId: p.category_id ?? 1, notes: p.notes ?? "" },
  };
}
