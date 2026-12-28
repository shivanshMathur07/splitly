import { requireUser } from "@/lib/auth";
import { expenseFormData } from "@/lib/expense-form-data";
import { ExpenseForm } from "@/components/expense-form";
import { MoveNote } from "@/components/move-note";

import { movePrefill } from "@/lib/move-prefill";

export default async function NewExpensePage({ searchParams }: { searchParams: Promise<{ group?: string; fromPersonal?: string }> }) {
  const user = await requireUser();
  const { group, fromPersonal } = await searchParams;
  const move = await movePrefill(user.id, fromPersonal);
  const data = await expenseFormData(user);
  const gid = group && data.groups.some((g) => g.id === Number(group)) ? Number(group) : (data.groups[0]?.id ?? null);
  return (
    <div className="mx-auto max-w-2xl card">
      <h1 className="h1 mb-5">{move ? "Move to split" : "Add an expense"}</h1>
      {move && <MoveNote description={move.description} />}
      <ExpenseForm {...data} defaultGroupId={gid} defaultCurrency={user.default_currency} prefill={move?.prefill} fromPersonalId={move?.id} />
    </div>
  );
}
