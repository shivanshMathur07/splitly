"use client";

import { useState, useTransition } from "react";
import { savePersonalExpenseAction } from "@/app/actions";
import { CURRENCIES } from "@/lib/money";
import { PAYMENT_METHODS } from "@/lib/personal-methods";
import type { CategoryRow } from "@/lib/services";
import { todayIST } from "@/lib/time";
import { CategoryPicker } from "./category-picker";

export interface PersonalInitial {
  id: number;
  description: string;
  amount: string;
  currency: string;
  date: string;
  categoryId: number | null;
  notes: string;
  method: string | null;
}

/** Add / edit a personal (not shared) expense. Just you — no split, no payer. */
export function PersonalExpenseForm({
  categories,
  defaultCurrency,
  initial,
}: {
  categories: CategoryRow[];
  defaultCurrency: string;
  initial?: PersonalInitial;
}) {
  const [description, setDescription] = useState(initial?.description ?? "");
  const [amount, setAmount] = useState(initial?.amount ?? "");
  const [currency, setCurrency] = useState(initial?.currency ?? defaultCurrency);
  const [date, setDate] = useState(initial?.date ?? todayIST());
  const [categoryId, setCategoryId] = useState<number | null>(initial?.categoryId ?? 1);
  const [method, setMethod] = useState<string>(initial?.method ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    startTransition(async () => {
      const res = await savePersonalExpenseAction({ id: initial?.id, description, amount, currency, date, categoryId, notes, method });
      if (res?.error) setError(res.error);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="personal-form">
      <div>
        <label className="label" htmlFor="p-description">What was it for?</label>
        <input id="p-description" className="input" data-autofocus required maxLength={120} enterKeyHint="next" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="e.g. Petrol, Swiggy dinner, gym fees" />
      </div>
      <div>
        <label className="label" htmlFor="p-amount">Amount</label>
        <div className="flex gap-2">
          <select aria-label="Currency" className="input w-24 shrink-0" value={currency} onChange={(e) => setCurrency(e.target.value)}>
            {CURRENCIES.map((c) => <option key={c.code} value={c.code}>{c.code}</option>)}
          </select>
          <input id="p-amount" className="input money min-w-0 text-lg font-semibold" inputMode="decimal" autoComplete="off" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="p-date">Date</label>
        <input id="p-date" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} required />
      </div>
      <CategoryPicker categories={categories} value={categoryId} onChange={setCategoryId} />
      <fieldset>
        <legend className="label">Paid with</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Paid with">
          {PAYMENT_METHODS.map((m) => (
            <button
              key={m.value}
              type="button"
              role="radio"
              aria-checked={method === m.value}
              onClick={() => setMethod(method === m.value ? "" : m.value)}
              className={`inline-flex min-h-10 items-center gap-1.5 rounded-full px-3.5 text-sm font-medium transition active:scale-95 ${method === m.value ? "bg-brand-600 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200"}`}
            >
              <span aria-hidden>{m.icon}</span> {m.label}
            </button>
          ))}
        </div>
      </fieldset>
      <div>
        <label className="label" htmlFor="p-notes">Notes <span className="normal-case text-slate-400">(optional)</span></label>
        <textarea id="p-notes" className="input" rows={2} maxLength={1000} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {error && <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-700" data-testid="form-error">{error}</p>}
      <button className="btn w-full" disabled={pending} data-testid="save-personal">
        {pending ? "Saving…" : initial ? "Save changes" : "Add personal expense"}
      </button>
    </form>
  );
}
