"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { AlertTriangle, ChevronLeft, ChevronRight, Smartphone } from "lucide-react";
import type { DailyBrief } from "@/lib/daily-brief";
import type { CategoryRow } from "@/lib/services";
import { formatMoney } from "@/lib/money";
import { addDays, formatDayIST } from "@/lib/time";
import { quickUpdatePersonalCategoryAction } from "@/app/actions";

interface Props {
  brief: DailyBrief;
  today: string;
  categories: CategoryRow[];
  /** Current /spending query string without briefDate. */
  baseQuery: string;
}

function QuickCategory({ id, value, label, categories }: { id: number; value: number; label: string; categories: CategoryRow[] }) {
  const [pending, start] = useTransition();
  const parents = categories.filter((c) => c.parent_id === null);
  return (
    <select
      aria-label={"Category for " + label}
      defaultValue={value}
      disabled={pending}
      data-testid="quick-category"
      onChange={(e) => {
        const fd = new FormData();
        fd.set("id", String(id));
        fd.set("categoryId", e.currentTarget.value);
        start(() => quickUpdatePersonalCategoryAction(fd));
      }}
      className="w-full max-w-[11rem] rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 disabled:opacity-50"
    >
      {parents.map((p) => {
        const kids = categories.filter((c) => c.parent_id === p.id);
        if (!kids.length)
          return (
            <option key={p.id} value={p.id}>
              {p.icon} {p.name}
            </option>
          );
        return (
          <optgroup key={p.id} label={p.icon + " " + p.name}>
            {value === p.id && <option value={p.id}>{p.name}</option>}
            {kids.map((k) => (
              <option key={k.id} value={k.id}>
                {k.icon} {k.name}
              </option>
            ))}
          </optgroup>
        );
      })}
    </select>
  );
}

export function DailyBriefCard({ brief, today, categories, baseQuery }: Props) {
  const router = useRouter();
  const isToday = brief.date >= today;
  const href = (d: string) => {
    const q = new URLSearchParams(baseQuery);
    if (d < today) q.set("briefDate", d);
    return "/spending?" + q.toString();
  };
  const money = (n: number) => formatMoney(n, brief.currency);
  const shown = brief.transactions.slice(0, 8);

  return (
    <section className="card space-y-4" data-testid="daily-brief-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="h2">Daily brief</h2>
          <p className="text-xs text-slate-500">{isToday ? "Today, " : ""}{formatDayIST(brief.date)}</p>
        </div>
        <div className="flex items-center gap-1">
          <Link href={href(addDays(brief.date, -1))} scroll={false} aria-label="Previous day" className="grid h-9 w-9 place-items-center rounded-full bg-slate-50 ring-1 ring-slate-200 active:bg-slate-100">
            <ChevronLeft size={16} />
          </Link>
          <input
            type="date"
            aria-label="Brief date"
            value={brief.date}
            max={today}
            onChange={(e) => e.currentTarget.value && router.push(href(e.currentTarget.value), { scroll: false })}
            className="h-9 rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-700"
          />
          {isToday ? (
            <span className="grid h-9 w-9 place-items-center text-slate-300" aria-hidden>
              <ChevronRight size={16} />
            </span>
          ) : (
            <Link href={href(addDays(brief.date, 1))} scroll={false} aria-label="Next day" className="grid h-9 w-9 place-items-center rounded-full bg-slate-50 ring-1 ring-slate-200 active:bg-slate-100">
              <ChevronRight size={16} />
            </Link>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 text-sm">
        <div className="rounded-xl bg-teal-50 p-3">
          <p className="text-xs font-semibold text-teal-800">{isToday ? "Today's net spend" : "Net spend"}</p>
          <p className="money mt-0.5 text-lg font-bold text-slate-900" data-testid="brief-today-spend">{money(brief.todayNetSpend)}</p>
          <p className="text-xs text-slate-500">{brief.spendCount} transaction{brief.spendCount === 1 ? "" : "s"}</p>
        </div>
        <div className="rounded-xl bg-slate-50 p-3">
          <p className="text-xs font-semibold text-slate-600">Month to date</p>
          <p className="money mt-0.5 text-lg font-bold text-slate-900" data-testid="brief-mtd-spend">{money(brief.mtdNetSpend)}</p>
          <p className="text-xs text-slate-500">personal spends</p>
        </div>
      </div>

      {!brief.hasRealSpends ? (
        <p className="muted">No personal spends on this day.</p>
      ) : (
        <>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="label">By account</p>
              <ul className="mt-1 space-y-1 text-sm">
                {brief.byAccount.map((a) => (
                  <li key={a.accountId ?? "none"} className="flex items-baseline justify-between gap-2">
                    <span className="truncate">{a.accountName} <span className="text-xs text-slate-400">({a.count})</span></span>
                    <span className="money shrink-0 font-semibold">{money(a.total)}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-xl bg-slate-50 p-3">
              <p className="label">By category</p>
              <ul className="mt-1 space-y-1 text-sm">
                {brief.byCategory.map((c) => (
                  <li key={c.id} className="flex items-baseline justify-between gap-2">
                    <span className="truncate">{c.icon} {c.name}</span>
                    <span className="money shrink-0 font-semibold">{money(c.total)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div>
            <p className="label">Transactions</p>
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100">
              {shown.map((t) => (
                <li key={t.id} className="space-y-1.5 px-3 py-2.5 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <Link href={"/spending/" + t.id} className="block truncate font-semibold text-slate-800 hover:underline">{t.description}</Link>
                      <p className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                        {t.source === "sms" && <span className="rounded-full bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200">SMS</span>}
                        {t.needsReview && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 ring-1 ring-amber-200">
                            <AlertTriangle size={10} /> Review
                          </span>
                        )}
                        <span className="truncate">{t.accountName ?? "Manual"}</span>
                      </p>
                    </div>
                    <span className="money shrink-0 font-bold text-teal-700">{money(t.amount)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                  {t.source === "sms" ? (
                    <QuickCategory key={t.categoryId} id={t.id} value={t.categoryId} label={t.description} categories={categories} />
                  ) : (
                    <p className="text-xs text-slate-500">{t.categoryIcon} {t.categoryName}</p>
                  )}
                    <Link href={"/expenses/new?fromPersonal=" + t.id} data-testid="brief-move-to-split" className="ml-auto inline-flex min-h-8 shrink-0 items-center rounded-full bg-indigo-50 px-2.5 text-xs font-semibold text-indigo-700 ring-1 ring-indigo-200">
                      Move to Split
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
            {brief.transactions.length > shown.length && (
              <p className="mt-1 text-xs text-slate-500">+{brief.transactions.length - shown.length} more in the list below</p>
            )}
          </div>
        </>
      )}

      {(brief.refunds.count > 0 || brief.selfTransfers.count > 0) && (
        <div className="space-y-1 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-600" data-testid="brief-exclusions">
          {brief.refunds.count > 0 && (
            <p className="text-emerald-700">💚 {brief.refunds.count} refund/cashback{brief.refunds.count === 1 ? "" : "s"} of <b className="money">{money(brief.refunds.total)}</b>, not counted in spend</p>
          )}
          {brief.selfTransfers.count > 0 && (
            <p>🔄 {brief.selfTransfers.count} self-transfer{brief.selfTransfers.count === 1 ? "" : "s"} of <b className="money">{money(brief.selfTransfers.total)}</b>, not counted in spend</p>
          )}
        </div>
      )}

      <Link href="/spending/sms" className="inline-flex items-center gap-1.5 text-xs font-semibold text-brand-700 hover:underline" data-testid="sms-setup-link">
        <Smartphone size={14} /> Auto-track via SMS &amp; email brief settings
      </Link>
    </section>
  );
}
