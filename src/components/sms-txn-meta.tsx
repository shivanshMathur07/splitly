"use client";

import { useActionState } from "react";
import { updatePersonalTxnMetaAction, type FormState } from "@/app/actions";
import { TXN_TYPES, type BankAccountRecord } from "@/lib/sms-shared";

export function SmsTxnMeta({ id, txnType, bankAccountId, rawMerchant, accounts }: { id: number; txnType: string; bankAccountId: number | null; rawMerchant: string | null; accounts: BankAccountRecord[] }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updatePersonalTxnMetaAction, {});
  return (
    <form action={action} className="card space-y-3" data-testid="sms-txn-meta">
      <div>
        <h2 className="h2">Auto-tracked from SMS</h2>
        {rawMerchant && <p className="text-xs text-slate-500">Merchant in SMS: {rawMerchant}</p>}
      </div>
      <input type="hidden" name="id" value={id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">
          <span className="label">Count as</span>
          <select name="txn_type" defaultValue={txnType} className="input">
            {TXN_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        <label className="block">
          <span className="label">Account</span>
          <select name="bank_account_id" defaultValue={bankAccountId ?? ""} className="input">
            <option value="">None</option>
            {accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
        </label>
      </div>
      <div className="flex items-center gap-3">
        <button disabled={pending} className="btn-secondary btn-sm">{pending ? "Saving…" : "Save"}</button>
        {state.error && <p role="alert" className="text-sm text-rose-600">{state.error}</p>}
        {state.message && <p role="status" className="text-sm text-emerald-700">{state.message}</p>}
      </div>
    </form>
  );
}
