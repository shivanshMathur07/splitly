import { requireUser } from "@/lib/auth";
import * as svc from "@/lib/services";
import { PersonalExpenseForm } from "@/components/personal-form";

export default async function NewPersonalExpensePage() {
  const user = await requireUser();
  const categories = await svc.listCategories();
  return (
    <div className="mx-auto max-w-2xl card">
      <h1 className="h1">Add a personal expense</h1>
      <p className="muted mb-5">Just yours — not shared with a group or a friend.</p>
      <PersonalExpenseForm categories={categories} defaultCurrency={user.default_currency} />
    </div>
  );
}
