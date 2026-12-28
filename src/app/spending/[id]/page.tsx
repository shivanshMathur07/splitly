import { notFound } from "next/navigation";
import { requireUser } from "@/lib/auth";
import * as svc from "@/lib/services";
import * as personal from "@/lib/personal";
import { deletePersonalExpenseAction } from "@/app/actions";
import { PersonalExpenseForm } from "@/components/personal-form";
import { TapLink } from "@/components/shell/tap-link";
import { centsToInput } from "@/lib/money";
import { monthOrCurrent } from "@/lib/time";
import { listBankAccounts } from "@/lib/sms-service";
import { SmsTxnMeta } from "@/components/sms-txn-meta";

export default async function EditPersonalExpensePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const { id } = await params;
  const e = Number.isInteger(Number(id)) ? await personal.getPersonalExpense(user.id, Number(id)) : undefined;
  if (!e) notFound();
  const [categories, accounts] = await Promise.all([svc.listCategories(), e.source === "sms" ? listBankAccounts(user.id) : Promise.resolve([])]);
  const back = `/spending?month=${monthOrCurrent(e.date.slice(0, 7))}&currency=${e.currency}`;
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <TapLink href={back} data-testid="spending-back" className="-ml-2 inline-flex min-h-11 items-center rounded-lg px-2 text-sm text-slate-500 active:bg-slate-100 data-[pending]:bg-slate-100">
        ← My spending
      </TapLink>
      <div className="card">
        {e.deleted_at ? (
          <div data-testid="personal-deleted">
            <h1 className="h1">{e.description}</h1>
            <p className="muted mb-4">{e.moved_to_expense_id ? "This personal expense was moved to a split expense." : "This personal expense was deleted."}</p>
            {e.moved_to_expense_id && (
              <TapLink href={`/expenses/${e.moved_to_expense_id}`} className="btn-secondary mb-3" data-testid="moved-to-split-link">Open the split expense</TapLink>
            )}
            <form action={deletePersonalExpenseAction}>
              <input type="hidden" name="id" value={e.id} />
              <input type="hidden" name="restore" value="1" />
              <button className="btn-secondary">Restore it</button>
            </form>
          </div>
        ) : (
          <>
            <h1 className="h1 mb-5">Edit personal expense</h1>
            <PersonalExpenseForm
              categories={categories}
              defaultCurrency={e.currency}
              initial={{
                id: e.id,
                description: e.description,
                amount: centsToInput(e.amount_cents),
                currency: e.currency,
                date: e.date,
                categoryId: e.category_id,
                notes: e.notes ?? "",
                method: e.payment_method,
              }}
            />
            {e.txn_type !== "refund" && e.txn_type !== "self_transfer" && (
              <TapLink href={`/expenses/new?fromPersonal=${e.id}`} className="btn-secondary mt-3 w-full" data-testid="move-to-split">
                Move to Split / group
              </TapLink>
            )}
            <form action={deletePersonalExpenseAction} className="mt-3">
              <input type="hidden" name="id" value={e.id} />
              <button className="btn-danger w-full" data-testid="delete-personal">Delete this expense</button>
            </form>
          </>
        )}
      </div>
      {e.source === "sms" && !e.deleted_at && (
        <SmsTxnMeta id={e.id} txnType={e.txn_type ?? "spend"} bankAccountId={e.bank_account_id ?? null} rawMerchant={e.raw_merchant ?? null} accounts={accounts} />
      )}
    </div>
  );
}
