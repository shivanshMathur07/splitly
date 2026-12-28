import Link from "next/link";
import { AlertTriangle, ChevronLeft, ChevronRight, Plus, Smartphone, Users } from "lucide-react";
import { requireUser } from "@/lib/auth";
import * as personal from "@/lib/personal";
import { formatMoney, isCurrency } from "@/lib/money";
import { addMonths, currentMonthIST, formatDayIST, formatMonth, monthOrCurrent, todayIST } from "@/lib/time";
import { getDailyBrief } from "@/lib/daily-brief";
import { DailyBriefCard } from "@/components/daily-brief-card";
import { CategoryChart } from "@/components/charts";
import { SpendByCategoryChart, SpendTrendChart, GROUP_COLOR, PERSONAL_COLOR } from "@/components/spending-charts";
import { Empty } from "@/components/ui";
import { TapLink } from "@/components/shell/tap-link";
import { LinkPending } from "@/components/shell/link-pending";
import { PAYMENT_METHODS } from "@/lib/personal-methods";
import type { SpendItem } from "@/lib/personal";
import * as svc from "@/lib/services";

type Show = "all" | "personal" | "group";
const SHOW: [Show, string][] = [["all", "All"], ["personal", "Personal"], ["group", "Group shares"]];

function Badge({ item }: { item: SpendItem }) {
  if (item.kind === "personal")
    return <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[11px] font-semibold text-teal-700 ring-1 ring-teal-200" data-testid="badge-personal">Personal</span>;
  return (
    <span className="shrink-0 rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700 ring-1 ring-indigo-200" data-testid="badge-group">
      {item.kind === "group" ? "Group" : "Friends"}
    </span>
  );
}

export default async function SpendingPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const user = await requireUser();
  const sp = await searchParams;
  const month = monthOrCurrent(sp.month);
  const [currencies, categories] = await Promise.all([personal.spendingCurrencies(user.id, user.default_currency), svc.listCategories()]);
  const currency = sp.currency && isCurrency(sp.currency) ? sp.currency : user.default_currency;
  const show: Show = sp.show === "personal" || sp.show === "group" ? sp.show : "all";
  const today = todayIST();
  const briefDate = sp.briefDate && /^\d{4}-\d{2}-\d{2}$/.test(sp.briefDate) && !Number.isNaN(Date.parse(sp.briefDate)) && sp.briefDate <= today ? sp.briefDate : today;
  const [data, brief] = await Promise.all([
    personal.getSpending(user.id, month, currency),
    getDailyBrief(user.id, briefDate, currency),
  ]);
  const cats = new Map(categories.map((c) => [c.id, c]));

  const href = (extra: Record<string, string | null>) => {
    const p = new URLSearchParams({ month, currency, ...(show !== "all" ? { show } : {}) });
    for (const [k, v] of Object.entries(extra)) {
      if (v === null) p.delete(k);
      else p.set(k, v);
    }
    return `/spending?${p}`;
  };
  const isCurrent = month >= currentMonthIST();
  const items = data.items.filter((i) => (show === "all" ? true : show === "personal" ? i.kind === "personal" : i.kind !== "personal"));
  const days = new Map<string, SpendItem[]>();
  for (const i of items) days.set(i.date, [...(days.get(i.date) ?? []), i]);
  const pct = (n: number) => (data.total ? Math.round((n / data.total) * 100) : 0);
  const donut = data.byCategory
    .map((c) => ({ ...c, total: show === "personal" ? c.personal : show === "group" ? c.group : c.total, mine: 0 }))
    .filter((c) => c.total > 0)
    .sort((a, b) => b.total - a.total);

  return (
    <div className="space-y-4 md:space-y-6" data-testid="spending-page">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="h1">My spending</h1>
          <p className="muted">Your personal spends plus your share of group expenses.</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <TapLink
            href="/spending/sms"
            data-testid="auto-track-sms-btn"
            className="btn-secondary shrink-0 active:scale-95"
          >
            <Smartphone size={15} /> <span className="max-sm:hidden">Auto-track SMS</span><span className="sm:hidden">SMS</span>
          </TapLink>
          <TapLink
            href="/spending/new"
            data-testid="add-personal"
            className="btn shrink-0 active:scale-95 data-[pending]:bg-brand-700 max-md:hidden"
          >
            <Plus size={16} /> Personal expense
          </TapLink>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2" data-testid="month-switcher">
        <Link href={href({ month: addMonths(month, -1) })} aria-label="Previous month" className="grid h-11 w-11 place-items-center rounded-full bg-white ring-1 ring-slate-200 active:bg-slate-100">
          <LinkPending><ChevronLeft size={20} /></LinkPending>
        </Link>
        <p className="text-base font-bold text-slate-900" data-testid="month-label">{formatMonth(month)}</p>
        {isCurrent ? (
          <span className="grid h-11 w-11 place-items-center rounded-full text-slate-300" aria-hidden><ChevronRight size={20} /></span>
        ) : (
          <Link href={href({ month: addMonths(month, 1) })} aria-label="Next month" className="grid h-11 w-11 place-items-center rounded-full bg-white ring-1 ring-slate-200 active:bg-slate-100">
            <LinkPending><ChevronRight size={20} /></LinkPending>
          </Link>
        )}
      </div>

      {currencies.length > 1 && (
        <div className="no-scrollbar flex gap-1.5 overflow-x-auto text-sm" aria-label="Currency">
          {currencies.map((c) => (
            <Link key={c} href={href({ currency: c })} className={`inline-flex min-h-10 items-center rounded-full px-3.5 font-medium ${c === currency ? "bg-brand-600 text-white" : "bg-white text-slate-700 ring-1 ring-slate-200"}`}>
              <LinkPending>{c}</LinkPending>
            </Link>
          ))}
        </div>
      )}

      <section className="card space-y-3" data-testid="spending-summary">
        <div>
          <p className="label">Total spent in {formatMonth(month)}</p>
          <p className="money text-3xl font-extrabold tracking-tight text-slate-900" data-testid="spend-total">{formatMoney(data.total, currency)}</p>
        </div>
        <div className="flex h-2.5 overflow-hidden rounded-full bg-slate-100" role="img" aria-label={`${pct(data.personal)}% personal, ${pct(data.group)}% group shares`}>
          <div style={{ width: `${pct(data.personal)}%`, background: PERSONAL_COLOR }} />
          <div style={{ width: `${data.total ? 100 - pct(data.personal) : 0}%`, background: GROUP_COLOR }} />
        </div>
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-xl bg-teal-50 p-3">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-teal-800"><span className="h-2.5 w-2.5 rounded-full" style={{ background: PERSONAL_COLOR }} />Personal</p>
            <p className="money mt-0.5 text-lg font-bold text-slate-900" data-testid="spend-personal">{formatMoney(data.personal, currency)}</p>
            <p className="text-xs text-slate-500">{data.personalCount} expense{data.personalCount === 1 ? "" : "s"}</p>
          </div>
          <div className="rounded-xl bg-indigo-50 p-3">
            <p className="flex items-center gap-1.5 text-xs font-semibold text-indigo-800"><span className="h-2.5 w-2.5 rounded-full" style={{ background: GROUP_COLOR }} />Group shares</p>
            <p className="money mt-0.5 text-lg font-bold text-slate-900" data-testid="spend-group">{formatMoney(data.group, currency)}</p>
            <p className="text-xs text-slate-500">your share of {data.groupCount} bill{data.groupCount === 1 ? "" : "s"}</p>
          </div>
        </div>
        {(data.refundsCount > 0 || data.selfTransfersCount > 0) && (
          <div className="rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600 space-y-1">
            {data.refundsCount > 0 && (
              <p className="text-emerald-700">
                💚 <b>Refunds / cashbacks:</b> {data.refundsCount} totalling <span className="money font-semibold">{formatMoney(data.refundsTotal, currency)}</span> (excluded from net spend)
              </p>
            )}
            {data.selfTransfersCount > 0 && (
              <p>
                🔄 <b>Self-transfers:</b> {data.selfTransfersCount} totalling <span className="money font-semibold">{formatMoney(data.selfTransfersTotal, currency)}</span> (excluded from net spend)
              </p>
            )}
          </div>
        )}
        <p className="text-xs text-slate-500">
          A group or friend expense counts only for <b>your share</b> of it, not the full bill. Settle-up payments and self-transfers aren&apos;t spending, so they&apos;re left out.
        </p>
      </section>

      <DailyBriefCard brief={brief} today={today} categories={categories} baseQuery={href({}).split("?")[1]} />

      {data.count === 0 ? (
        <Empty
          icon="👛"
          title={`Nothing spent in ${formatMonth(month)}`}
          action={<TapLink href="/spending/new" className="btn active:scale-95 data-[pending]:bg-brand-700"><Plus size={16} /> Add a personal expense</TapLink>}
        >
          Log your own spends — fuel, food delivery, recharge, EMI — and they&apos;ll show up here next to your share of group expenses.
        </Empty>
      ) : (
        <>
          <section className="card" data-testid="spend-by-category">
            <h2 className="h2 mb-1">Where it went</h2>
            <p className="muted mb-3">{show === "personal" ? "Personal expenses only" : show === "group" ? "Your share of group expenses only" : "Personal + your group shares"}, by category</p>
            {donut.length > 0 ? <CategoryChart data={donut} currency={currency} /> : <p className="muted">Nothing in this view.</p>}
            {show === "all" && data.byCategory.length > 0 && (
              <details className="mt-4 text-sm" open>
                <summary className="cursor-pointer font-semibold text-slate-700">Personal vs group share, by category</summary>
                <div className="mt-2"><SpendByCategoryChart data={data.byCategory} currency={currency} /></div>
              </details>
            )}
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer font-semibold text-slate-700">Sub-categories</summary>
              <ul className="mt-2 space-y-1.5" data-testid="spend-subcategories">
                {data.bySubcategory
                  .map((s) => ({ ...s, shown: show === "personal" ? s.personal : show === "group" ? s.group : s.total }))
                  .filter((s) => s.shown > 0)
                  .map((s) => (
                    <li key={s.id} className="flex items-baseline justify-between gap-2">
                      <span className="min-w-0 truncate">{s.icon} {s.name} <span className="text-xs text-slate-400">({s.parent})</span></span>
                      <span className="shrink-0 tabular-nums">{formatMoney(s.shown, currency)}</span>
                    </li>
                  ))}
              </ul>
            </details>
          </section>

          <section className="card">
            <h2 className="h2 mb-1">Last 6 months</h2>
            <p className="muted mb-2">Personal and group share, month by month</p>
            <SpendTrendChart data={data.byMonth} currency={currency} />
          </section>

          <section className="space-y-3" data-testid="spend-list">
            <div className="flex items-center justify-between gap-2">
              <h2 className="h2">Expenses</h2>
              <div className="flex gap-1 rounded-full bg-slate-100 p-1 text-xs font-semibold" role="tablist" aria-label="Show">
                {SHOW.map(([k, l]) => (
                  <Link key={k} href={href({ show: k === "all" ? null : k })} role="tab" aria-selected={show === k} className={`inline-flex min-h-8 items-center rounded-full px-3 ${show === k ? "bg-white text-slate-900 shadow-sm" : "text-slate-500"}`}>
                    <LinkPending>{l}</LinkPending>
                  </Link>
                ))}
              </div>
            </div>
            {items.length === 0 && <p className="muted">Nothing in this view for {formatMonth(month)}.</p>}
            {[...days.entries()].map(([date, list]) => (
              <div key={date} className="card !p-0 overflow-hidden" data-testid="spend-day">
                <div className="flex items-center justify-between bg-slate-50 px-4 py-2 text-xs font-semibold text-slate-500">
                  <span>{formatDayIST(date)}</span>
                  <span className="tabular-nums">{formatMoney(list.reduce((a, i) => a + i.amount, 0), currency)}</span>
                </div>
                <ul className="divide-y divide-slate-100">
                  {list.map((i) => {
                    const c = cats.get(i.categoryId);
                    const method = PAYMENT_METHODS.find((m) => m.value === i.method);
                    return (
                      <li key={i.key} className="flex items-center">
                        <div className="min-w-0 flex-1">
                          <TapLink
                            href={i.kind === "personal" ? `/spending/${i.id}` : `/expenses/${i.id}`}
                            data-testid={`spend-row-${i.kind}`}
                            className="flex min-h-16 items-center gap-3 px-4 py-3 active:bg-slate-50 data-[pending]:bg-slate-50"
                          >
                            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl text-lg" style={{ background: `${c?.color ?? "#64748b"}1a` }}>{c?.icon ?? "🧮"}</span>
                            <div className="min-w-0 flex-1">
                              <p className="truncate font-semibold text-slate-800">{i.description}</p>
                              <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                                <Badge item={i} />
                                {i.source === "sms" && (
                                  <span className="rounded-full bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200">SMS</span>
                                )}
                                {i.needsReview && (
                                  <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200">
                                    <AlertTriangle size={10} /> Review
                                  </span>
                                )}
                                <span className="truncate">
                                  {c?.name ?? "General"}
                                  {i.bankAccountName ? ` · ${i.bankAccountName}` : ""}
                                  {i.groupName ? ` · ${i.groupName}` : ""}
                                  {method ? ` · ${method.label}` : ""}
                                </span>
                              </p>
                            </div>
                            <div className="shrink-0 text-right">
                              <p className="money text-sm font-bold" style={{ color: i.kind === "personal" ? PERSONAL_COLOR : GROUP_COLOR }}>{formatMoney(i.amount, currency)}</p>
                              {i.kind !== "personal" && <p className="text-[11px] text-slate-400">your share of {formatMoney(i.fullAmount, currency)}</p>}
                            </div>
                          </TapLink>
                        </div>
                        {i.kind === "personal" && (
                          <TapLink
                            href={`/expenses/new?fromPersonal=${i.id}`}
                            data-testid="move-to-split-row"
                            aria-label={`Move ${i.description} to split`}
                            className="mr-3 inline-flex min-h-9 shrink-0 items-center gap-1 rounded-full bg-indigo-50 px-2.5 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200 active:bg-indigo-100"
                          >
                            <Users size={13} /> Split
                          </TapLink>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </section>
        </>
      )}

      {data.nonSpendItems.length > 0 && (
        <details className="card text-sm" data-testid="non-spend-list">
          <summary className="cursor-pointer font-semibold text-slate-700">Refunds &amp; self-transfers in {formatMonth(month)} ({data.nonSpendItems.length})</summary>
          <ul className="mt-2 divide-y divide-slate-100">
            {data.nonSpendItems.map((i) => (
              <li key={i.key}>
                <TapLink href={`/spending/${i.id}`} className="flex items-center justify-between gap-3 py-2.5 active:bg-slate-50">
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-slate-800">{i.description}</span>
                    <span className="text-xs text-slate-500">
                      <span className={`mr-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${i.txnType === "refund" ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-600"}`}>
                        {i.txnType === "refund" ? "Refund" : "Self-transfer"}
                      </span>
                      {formatDayIST(i.date)}{i.bankAccountName ? ` · ${i.bankAccountName}` : ""}
                    </span>
                  </span>
                  <span className="money shrink-0 font-semibold text-slate-600">{formatMoney(i.amount, currency)}</span>
                </TapLink>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
