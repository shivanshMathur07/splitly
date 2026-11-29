import { ArrowRight, Check } from "lucide-react";
import { explainSimplification, type Transfer } from "@/lib/debts";
import { formatMoney } from "@/lib/money";
import type { CurrencyBalances } from "@/lib/services";
import { Avatar } from "./ui";

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "How was this simplified?" — net balances, the raw debts, the matching steps and a reconciliation check. */
export function SimplifyExplainer({ balance, simplifyOn, name }: { balance: CurrencyBalances; simplifyOn: boolean; name: (id: number) => string }) {
  const x = explainSimplification(balance.net, balance.original);
  const money = (c: number) => formatMoney(c, balance.currency);
  const owes = (id: number) => (name(id) === "You" ? "owe" : "owes");
  const is = (id: number) => (name(id) === "You" ? "are" : "is");
  const reduced = x.simplified.length < x.original.length;
  const creditors = x.people.filter((p) => p.net > 0);
  const debtors = x.people.filter((p) => p.net < 0);
  const totalOwed = debtors.reduce((a, p) => a - p.net, 0);

  return (
    <div className="space-y-5 text-sm" data-testid={`simplify-explainer-${balance.currency}`}>
      {/* Summary */}
      <div className={`rounded-2xl p-4 ${reduced ? "bg-brand-50" : "bg-slate-50"}`}>
        {reduced ? (
          <p className="text-base font-bold text-slate-900" data-testid="simplify-summary">
            {plural(x.original.length, "payment")} reduced to {x.simplified.length}
          </p>
        ) : (
          <p className="text-base font-bold text-slate-900" data-testid="simplify-summary">Already the fewest payments</p>
        )}
        <p className="mt-1 text-slate-600">
          {simplifyOn
            ? reduced
              ? `Instead of settling every debt from every expense separately, Splitly works out what each person owes or is owed overall and settles that directly. Money changing hands drops from ${money(x.originalTotal)} to ${money(x.simplifiedTotal)}.`
              : "The debts from your expenses can't be settled with fewer payments, so nothing changed."
            : reduced
              ? `Simplify is off, so you're seeing every debt exactly as it comes from the expenses. Turning it on would settle the same balances with ${plural(x.simplified.length, "payment")} instead of ${x.original.length}.`
              : "Simplify is off — and these are already the fewest payments, so turning it on wouldn't change anything."}
        </p>
        <p className="mt-2 flex items-center gap-1.5 font-medium text-emerald-700">
          <Check size={16} /> Nobody pays or gets back a different total — only the route changes.
        </p>
      </div>

      {/* Step 1: balances */}
      <section>
        <h3 className="font-semibold text-slate-900">1. Everyone&apos;s overall balance</h3>
        <p className="mt-0.5 text-xs text-slate-500">What each person paid minus their share, across all expenses and payments.</p>
        <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200" data-testid="simplify-nets">
          {[...creditors, ...debtors].map((p) => (
            <li key={p.id} className="flex items-center gap-3 px-3 py-2">
              <Avatar id={p.id} name={name(p.id)} size={28} />
              <span className="min-w-0 flex-1 truncate font-medium">{name(p.id)}</span>
              <span className={`money font-bold ${p.net > 0 ? "text-emerald-600" : "text-orange-600"}`}>
                {p.net > 0 ? `gets back ${money(p.net)}` : `${owes(p.id)} ${money(-p.net)}`}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs text-slate-500">
          Total owed {money(totalOwed)} = total to get back {money(creditors.reduce((a, p) => a + p.net, 0))}.
        </p>
      </section>

      {/* Step 2: raw debts */}
      <section>
        <h3 className="font-semibold text-slate-900">2. Without simplifying: {plural(x.original.length, "payment")}</h3>
        <p className="mt-0.5 text-xs text-slate-500">Who owes whom from each expense, netted between each pair of people.</p>
        <TransferList transfers={x.original} name={name} money={money} owes={owes} testId="simplify-original" />
      </section>

      {/* Step 3: matching */}
      <section>
        <h3 className="font-semibold text-slate-900">3. Simplifying, step by step</h3>
        <p className="mt-0.5 text-xs text-slate-500">Repeat: the person who owes the most pays the person who is owed the most, as much as one of them needs.</p>
        <ol className="mt-2 space-y-2" data-testid="simplify-steps">
          {x.steps.map((s, i) => (
            <li key={i} className="rounded-xl border border-slate-200 p-3">
              <p className="text-xs text-slate-500">
                Step {i + 1}: {name(s.from)} {owes(s.from)} {money(s.debtorOwedBefore)} · {name(s.to)} {is(s.to)} owed {money(s.creditorDueBefore)}
              </p>
              <p className="mt-1 flex flex-wrap items-center gap-1.5">
                <b>{name(s.from)}</b> <ArrowRight size={14} className="text-slate-400" /> <b>{name(s.to)}</b>
                <span className="money ml-auto font-bold text-slate-900">{money(s.amount)}</span>
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {s.debtorOwedAfter === 0 ? `${name(s.from)} ${is(s.from)} settled` : `${name(s.from)} still ${owes(s.from)} ${money(s.debtorOwedAfter)}`}
                {" · "}
                {s.creditorDueAfter === 0 ? `${name(s.to)} ${is(s.to)} fully paid back` : `${name(s.to)} still ${is(s.to)} owed ${money(s.creditorDueAfter)}`}
              </p>
            </li>
          ))}
        </ol>
      </section>

      {/* Step 4: check */}
      <section>
        <h3 className="font-semibold text-slate-900">4. Check: everyone ends up the same</h3>
        <div className="mt-2 overflow-hidden rounded-xl border border-slate-200">
          <table className="w-full text-xs" data-testid="simplify-check">
            <thead className="bg-slate-50 text-slate-500">
              <tr>
                <th className="px-3 py-2 text-left font-medium">Person</th>
                <th className="px-2 py-2 text-right font-medium">Before</th>
                <th className="px-2 py-2 text-right font-medium">After</th>
                <th className="w-6" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {x.people.map((p) => {
                const before = p.receivesBefore - p.paysBefore;
                const after = p.receivesAfter - p.paysAfter;
                const fmt = (v: number) => (v === 0 ? "even" : v > 0 ? `+${money(v)}` : `−${money(-v)}`);
                return (
                  <tr key={p.id}>
                    <td className="max-w-28 truncate px-3 py-2 font-medium">{name(p.id)}</td>
                    <td className="money px-2 py-2 text-right">{fmt(before)}</td>
                    <td className="money px-2 py-2 text-right">{fmt(after)}</td>
                    <td className="pr-2 text-emerald-600">{before === after && after === p.net ? <Check size={14} aria-label="matches" /> : "!"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="mt-1 text-xs text-slate-500">+ gets back, − pays. Same amount before and after for everyone.</p>
      </section>
    </div>
  );
}

function TransferList({ transfers, name, money, owes, testId }: { transfers: Transfer[]; name: (id: number) => string; money: (c: number) => string; owes: (id: number) => string; testId: string }) {
  return (
    <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-200" data-testid={testId}>
      {transfers.map((t) => (
        <li key={`${t.from}-${t.to}`} className="flex items-center gap-2 px-3 py-2">
          <span className="min-w-0 flex-1 truncate">
            <b>{name(t.from)}</b> {owes(t.from)} <b>{name(t.to) === "You" ? "you" : name(t.to)}</b>
          </span>
          <span className="money font-semibold">{money(t.amount)}</span>
        </li>
      ))}
    </ul>
  );
}
