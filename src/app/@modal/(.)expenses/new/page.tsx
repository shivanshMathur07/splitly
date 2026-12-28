import { requireUser } from "@/lib/auth";
import { expenseFormData } from "@/lib/expense-form-data";
import { ExpenseForm } from "@/components/expense-form";
import { MoveNote } from "@/components/move-note";
import { RouteSheet } from "@/components/bottom-sheet";

/** Soft navigation to /expenses/new (e.g. the mobile FAB) opens the form as a sheet over the current page. */
import { movePrefill } from "@/lib/move-prefill";

export default async function AddExpenseSheet({ searchParams }: { searchParams: Promise<{ group?: string; fromPersonal?: string }> }) {
  const user = await requireUser();
  const { group, fromPersonal } = await searchParams;
  const move = await movePrefill(user.id, fromPersonal);
  const data = await expenseFormData(user);
  const gid = group && data.groups.some((g) => g.id === Number(group)) ? Number(group) : (data.groups[0]?.id ?? null);
  return (
    <RouteSheet title={move ? "Move to split" : "Add an expense"} testId="sheet-add-expense">
      {move && <MoveNote description={move.description} />}
      <ExpenseForm {...data} defaultGroupId={gid} defaultCurrency={user.default_currency} inSheet prefill={move?.prefill} fromPersonalId={move?.id} />
    </RouteSheet>
  );
}
