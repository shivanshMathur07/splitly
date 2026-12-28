"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Check, Copy, KeyRound, Mail, Plus, RefreshCw, Send, Smartphone, Trash2 } from "lucide-react";
import type { DailyBrief } from "@/lib/daily-brief";
import type { PublicWebhookConfig, SmsIngestLogRow } from "@/lib/sms-service";
import { ACCOUNT_TYPES, BANK_ACCOUNT_PRESETS, MACRODROID_BODY, MACRODROID_REGEX, SAMPLE_TEST_SMS, type BankAccountPreset, type BankAccountRecord } from "@/lib/sms-shared";
import { formatMoney } from "@/lib/money";
import { formatDateTimeIST, formatDayIST } from "@/lib/time";
import {
  createBankAccountAction,
  deleteBankAccountAction,
  generateWebhookTokenAction,
  sendTodayBriefEmailAction,
  setWebhookEnabledAction,
  testSmsAction,
  updateBankAccountAction,
  updateDailyBriefSettingsAction,
  type FormState,
  type TestSmsState,
  type WebhookTokenState,
} from "@/app/actions";

function CopyButton({ value, label = "Copy" }: { value: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  async function onCopy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      /* clipboard unavailable */
    }
  }
  return (
    <button type="button" onClick={onCopy} className="btn-secondary btn-sm shrink-0" aria-label={label}>
      {copied ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
      {copied ? "Copied" : label}
    </button>
  );
}

function CopyRow({ label, value, copy = value }: { label?: string; value: string; copy?: string }) {
  return (
    <div className="min-w-0">
      {label && <p className="label">{label}</p>}
      <div className="flex items-center gap-2">
        <code className="selectable min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-800">{value}</code>
        <CopyButton value={copy} />
      </div>
    </div>
  );
}

function Note({ state }: { state: FormState }) {
  if (state.error) return <p role="alert" className="text-sm text-rose-600">{state.error}</p>;
  if (state.message) return <p role="status" className="text-sm text-emerald-700">{state.message}</p>;
  return null;
}

function AccountFields({ v }: { v: Partial<BankAccountPreset> & { last4?: string | null } }) {
  return (
    <>
      <label className="block">
        <span className="label">Account name</span>
        <input name="name" required maxLength={80} defaultValue={v.name ?? ""} placeholder="e.g. ICICI Credit Card" className="input" />
      </label>
      <label className="block">
        <span className="label">Bank</span>
        <input name="bank_name" required maxLength={80} defaultValue={v.bank_name ?? ""} placeholder="e.g. ICICI Bank" className="input" />
      </label>
      <label className="block">
        <span className="label">Type</span>
        <select name="account_type" defaultValue={v.account_type ?? "savings"} className="input">
          {ACCOUNT_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </label>
      <label className="block">
        <span className="label">Last 4 digits</span>
        <input name="last4" inputMode="numeric" maxLength={4} pattern="[0-9]{4}" defaultValue={v.last4 ?? ""} placeholder="e.g. 4321" className="input" />
      </label>
      <label className="block sm:col-span-2">
        <span className="label">SMS keywords (comma separated)</span>
        <input name="match_keywords" maxLength={300} defaultValue={v.match_keywords ?? ""} placeholder="e.g. icici, icicib" className="input" />
      </label>
    </>
  );
}

function EditAccount({ a, onDone }: { a: BankAccountRecord; onDone: () => void }) {
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, fd) => {
    const r = await updateBankAccountAction(prev, fd);
    if (!r.error) onDone();
    return r;
  }, {});
  return (
    <form action={action} className="grid gap-3 sm:grid-cols-2">
      <input type="hidden" name="id" value={a.id} />
      <AccountFields v={a} />
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="is_active" defaultChecked={a.is_active} className="h-4 w-4 accent-teal-600" /> Match new SMS to this account
      </label>
      <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
        <button disabled={pending} className="btn btn-sm">{pending ? "Saving…" : "Save"}</button>
        <button type="button" onClick={onDone} className="btn-secondary btn-sm">Cancel</button>
        <Note state={state} />
      </div>
    </form>
  );
}

function Accounts({ accounts }: { accounts: BankAccountRecord[] }) {
  const [preset, setPreset] = useState<BankAccountPreset | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [editing, setEditing] = useState<number | null>(null);
  const [state, action, pending] = useActionState<FormState, FormData>(async (prev, fd) => {
    const r = await createBankAccountAction(prev, fd);
    if (!r.error) {
      setPreset(null);
      setFormKey((k) => k + 1);
    }
    return r;
  }, {});
  const have = new Set(accounts.map((a) => a.name.toLowerCase()));

  return (
    <section className="card space-y-4" data-testid="sms-accounts">
      <div>
        <h2 className="h2">Bank accounts &amp; cards</h2>
        <p className="muted mt-0.5">Add each account so Splitly can match SMS alerts and spot transfers between your own accounts.</p>
      </div>

      {accounts.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {accounts.map((a) => (
            <li key={a.id} className="p-3">
              {editing === a.id ? (
                <EditAccount a={a} onDone={() => setEditing(null)} />
              ) : (
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-semibold text-slate-900">
                      {a.name} {a.last4 && <span className="font-mono text-xs font-normal text-slate-500">••{a.last4}</span>}
                      {!a.is_active && <span className="ml-1.5 rounded-full bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-500">Paused</span>}
                    </p>
                    <p className="truncate text-xs text-slate-500">
                      {a.bank_name} · {ACCOUNT_TYPES.find((t) => t.value === a.account_type)?.label}
                      {a.match_keywords ? " · " + a.match_keywords : ""}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    <button type="button" onClick={() => setEditing(a.id)} className="btn-secondary btn-sm">Edit</button>
                    <form action={deleteBankAccountAction} onSubmit={(e) => { if (!confirm("Remove " + a.name + "? Past expenses stay.")) e.preventDefault(); }}>
                      <input type="hidden" name="id" value={a.id} />
                      <button className="btn-danger btn-sm" aria-label={"Remove " + a.name}><Trash2 size={14} /></button>
                    </form>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <div>
        <p className="label">Quick add</p>
        <div className="flex flex-wrap gap-1.5">
          {BANK_ACCOUNT_PRESETS.filter((p) => !have.has(p.name.toLowerCase())).map((p) => (
            <button
              key={p.name}
              type="button"
              onClick={() => { setPreset(p); setFormKey((k) => k + 1); }}
              className="inline-flex min-h-8 items-center gap-1 rounded-full bg-teal-50 px-3 text-xs font-semibold text-teal-800 ring-1 ring-teal-200 hover:bg-teal-100"
            >
              <Plus size={12} /> {p.name}
            </button>
          ))}
        </div>
      </div>

      <form key={formKey} action={action} className="grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2">
        <AccountFields v={preset ?? {}} />
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <button disabled={pending} className="btn"><Plus size={15} /> {pending ? "Adding…" : "Add account"}</button>
          <Note state={state} />
        </div>
      </form>
    </section>
  );
}

function statusLabel(s: string | null) {
  if (!s) return "ok";
  return s.replace("ignored:", "ignored · ").replace(/_/g, " ");
}

function Tester() {
  const [state, action, pending] = useActionState<TestSmsState, FormData>(testSmsAction, {});
  const [sender, setSender] = useState<string>(SAMPLE_TEST_SMS[0].sender);
  const [text, setText] = useState<string>(SAMPLE_TEST_SMS[0].text);
  return (
    <section className="card space-y-3" data-testid="sms-tester">
      <div>
        <h2 className="h2">Test SMS parser</h2>
        <p className="muted mt-0.5">Check how an SMS is read without touching your phone. &ldquo;Send test webhook&rdquo; saves it to My spending.</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {SAMPLE_TEST_SMS.map((s) => (
          <button key={s.label} type="button" onClick={() => { setSender(s.sender); setText(s.text); }} className="min-h-8 rounded-full bg-slate-100 px-3 text-xs font-medium text-slate-700 hover:bg-slate-200">
            {s.label}
          </button>
        ))}
      </div>
      <form action={action} className="space-y-2.5">
        <label className="block">
          <span className="label">Sender</span>
          <input name="sender" value={sender} onChange={(e) => setSender(e.target.value)} className="input" />
        </label>
        <label className="block">
          <span className="label">SMS text</span>
          <textarea name="text" rows={4} value={text} onChange={(e) => setText(e.target.value)} className="input" />
        </label>
        <div className="flex flex-wrap gap-2">
          <button name="mode" value="preview" disabled={pending} className="btn" data-testid="run-test-sms">{pending ? "Working…" : "Test parser"}</button>
          <button name="mode" value="ingest" disabled={pending} className="btn-secondary"><Send size={14} /> Send test webhook</button>
        </div>
      </form>
      <Note state={state} />
      {state.fields && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 rounded-xl bg-slate-50 p-3 text-sm">
          {state.fields.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-slate-500">{k}</dt>
              <dd className="font-medium text-slate-800">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}

function BriefSettings({ config, brief, email }: { config: PublicWebhookConfig | null; brief: DailyBrief; email: string }) {
  const [state, action, pending] = useActionState<FormState, FormData>(updateDailyBriefSettingsAction, {});
  const [mail, mailAction, mailPending] = useActionState<FormState, FormData>(sendTodayBriefEmailAction, {});
  const [preview, setPreview] = useState(false);
  const money = (n: number) => formatMoney(n, brief.currency);
  return (
    <section className="card space-y-4" data-testid="brief-settings">
      <div className="flex items-start gap-2">
        <Mail size={18} className="mt-0.5 shrink-0 text-teal-700" />
        <div className="min-w-0">
          <h2 className="h2">Daily brief</h2>
          <p className="muted">An end-of-day summary emailed to <b className="break-all">{email}</b>. Days with no spends are skipped.</p>
        </div>
      </div>
      <form action={action} className="space-y-3 rounded-xl bg-slate-50 p-3">
        <label className="flex items-center gap-2.5 text-sm font-medium">
          <input type="checkbox" name="daily_brief_enabled" defaultChecked={config?.daily_brief_enabled ?? false} className="h-4 w-4 accent-teal-600" />
          Email me a daily brief
        </label>
        <label className="block max-w-[12rem]">
          <span className="label">Time (IST)</span>
          <input type="time" name="daily_brief_time" required defaultValue={config?.daily_brief_time ?? "22:30"} className="input" />
        </label>
        <button disabled={pending} className="btn btn-sm">{pending ? "Saving…" : "Save"}</button>
        <Note state={state} />
      </form>

      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={() => setPreview((p) => !p)} className="btn-secondary btn-sm" aria-expanded={preview}>
          {preview ? "Hide preview" : "Preview today's brief"}
        </button>
        <form action={mailAction}>
          <input type="hidden" name="date" value={brief.date} />
          <button disabled={mailPending} className="btn-secondary btn-sm"><Mail size={14} /> {mailPending ? "Sending…" : "Email me today's brief"}</button>
        </form>
      </div>
      <Note state={mail} />
      {mail.devMailbox && <Link href="/dev/mailbox" className="link text-sm">Open dev mailbox</Link>}
      {preview && (
        <div className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm" data-testid="brief-preview">
          <p className="font-semibold text-slate-900">{formatDayIST(brief.date)}</p>
          <p>Today <b className="money">{money(brief.todayNetSpend)}</b> · Month to date <b className="money">{money(brief.mtdNetSpend)}</b></p>
          {!brief.hasRealSpends && <p className="muted">No spends yet today, so no email would go out.</p>}
          {brief.byAccount.map((a) => <p key={a.accountId ?? 0} className="flex justify-between gap-2"><span>{a.accountName}</span><span className="money">{money(a.total)}</span></p>)}
          {brief.byCategory.map((c) => <p key={c.id} className="flex justify-between gap-2"><span>{c.icon} {c.name}</span><span className="money">{money(c.total)}</span></p>)}
          {brief.refunds.count > 0 && <p className="text-xs text-emerald-700">Refunds: {money(brief.refunds.total)}</p>}
          {brief.selfTransfers.count > 0 && <p className="text-xs text-slate-600">Self-transfers: {money(brief.selfTransfers.total)}</p>}
          <Link href="/spending" className="link text-xs">Open the full brief</Link>
        </div>
      )}
    </section>
  );
}

function logBadge(l: SmsIngestLogRow): [string, string] {
  if (l.status === "duplicate") return ["Duplicate", "bg-slate-100 text-slate-600"];
  if (l.status === "error") return ["Error", "bg-rose-50 text-rose-700"];
  if (l.status === "ignored") return ["Ignored", "bg-amber-50 text-amber-800"];
  if (l.parsed_type === "self_transfer") return ["Self-transfer", "bg-slate-100 text-slate-700"];
  if (l.parsed_type === "refund") return ["Refund", "bg-emerald-50 text-emerald-700"];
  return ["Ingested", "bg-teal-50 text-teal-700"];
}

interface Props {
  accounts: BankAccountRecord[];
  config: PublicWebhookConfig | null;
  logs: SmsIngestLogRow[];
  todayBrief: DailyBrief;
  webhookUrl: string;
  userEmail: string;
}

export function SmsSettingsClient({ accounts, config, logs, todayBrief, webhookUrl, userEmail }: Props) {
  const [tokenState, tokenAction, tokenPending] = useActionState<WebhookTokenState, FormData>(() => generateWebhookTokenAction(), {});
  const hasToken = Boolean(config?.token_prefix);
  const bearer = "Bearer " + (tokenState.plainToken ?? "<your-token>");

  return (
    <div className="space-y-4 md:space-y-6" data-testid="sms-settings-page">
      <Accounts accounts={accounts} />

      <section className="card space-y-4" data-testid="sms-webhook">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="h2">Webhook</h2>
            <p className="muted mt-0.5">Your phone posts bank SMS alerts here with a private token.</p>
          </div>
          <form action={tokenAction} onSubmit={(e) => { if (hasToken && !confirm("Rotate the token? Your phone setup will stop working until you paste the new one.")) e.preventDefault(); }}>
            <button disabled={tokenPending} className="btn btn-sm" data-testid="generate-webhook-token">
              {hasToken ? <RefreshCw size={14} /> : <KeyRound size={14} />}
              {tokenPending ? "Generating…" : hasToken ? "Rotate token" : "Generate token"}
            </button>
          </form>
        </div>

        <CopyRow label="Webhook URL" value={webhookUrl} />

        {tokenState.plainToken ? (
          <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3" data-testid="new-webhook-token">
            <p className="text-xs font-semibold text-amber-900">Copy this now. It won&apos;t be shown again.</p>
            <CopyRow label="Authorization header" value={"Authorization: " + bearer} />
            <div className="flex flex-wrap gap-2">
              <CopyButton value={bearer} label="Copy Bearer value" />
              <CopyButton value={tokenState.plainToken} label="Copy token only" />
            </div>
          </div>
        ) : hasToken ? (
          <p className="text-sm text-slate-600">Token <code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{config!.token_prefix}</code>. Rotate it if you need a new copy.</p>
        ) : (
          <p className="muted">Generate a token to start receiving SMS.</p>
        )}
        {tokenState.error && <Note state={tokenState} />}

        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 p-3 text-sm" data-testid="webhook-status">
          <div className="min-w-0">
            <p className="font-semibold text-slate-800">
              <span className={"mr-1.5 inline-block h-2 w-2 rounded-full " + (config?.enabled ? "bg-emerald-500" : "bg-slate-300")} />
              {config?.enabled ? "Webhook on" : "Webhook off"}
            </p>
            <p className="text-xs text-slate-500">
              {config?.last_received_at
                ? "Last received " + formatDateTimeIST(config.last_received_at) + (config.last_sender ? " from " + config.last_sender : "") + " · " + statusLabel(config.last_status)
                : "Nothing received yet."}
            </p>
            {config?.last_error && <p className="text-xs text-rose-600">{config.last_error}</p>}
          </div>
          {hasToken && (
            <form action={setWebhookEnabledAction}>
              <input type="hidden" name="enabled" value={config?.enabled ? "0" : "1"} />
              <button className="btn-secondary btn-sm">{config?.enabled ? "Disable" : "Enable"}</button>
            </form>
          )}
        </div>
      </section>

      <section className="card space-y-3" data-testid="macrodroid-guide">
        <div className="flex items-start gap-2">
          <Smartphone size={18} className="mt-0.5 shrink-0 text-teal-700" />
          <div>
            <h2 className="h2">Android setup with MacroDroid</h2>
            <p className="muted">One-time setup, about two minutes.</p>
          </div>
        </div>
        <ol className="list-decimal space-y-3 pl-5 text-sm text-slate-700">
          <li>Install <b>MacroDroid</b> from the Play Store and tap <b>Add Macro</b>.</li>
          <li className="space-y-1.5">
            <span><b>Trigger:</b> SMS Received → Any Contact. Set the SMS content to match this regex:</span>
            <CopyRow value={MACRODROID_REGEX} />
          </li>
          <li><b>Constraint:</b> exclude messages containing <code className="rounded bg-slate-100 px-1">OTP</code>, so one-time codes never leave your phone.</li>
          <li className="space-y-2">
            <span><b>Action:</b> HTTP Request, method <b>POST</b>.</span>
            <CopyRow label="URL" value={webhookUrl} />
            <CopyRow label="Header: Authorization" value={bearer} />
            <CopyRow label="Header: Content-Type" value="application/json" />
            <CopyRow label="Body" value={MACRODROID_BODY} />
            {!tokenState.plainToken && <p className="text-xs text-slate-500">Generate or rotate a token above to fill in the real value here.</p>}
          </li>
          <li>Turn off <b>battery optimisation</b> for MacroDroid in Android settings, then open the macro menu and tap <b>Test Actions</b>. The status above should update.</li>
        </ol>
      </section>

      <Tester />
      <BriefSettings config={config} brief={todayBrief} email={userEmail} />

      <section className="card space-y-2" data-testid="sms-log">
        <h2 className="h2">Recent SMS log</h2>
        {logs.length === 0 ? (
          <p className="muted">No SMS received yet.</p>
        ) : (
          <ul className="divide-y divide-slate-100 text-sm">
            {logs.map((l) => {
              const [label, cls] = logBadge(l);
              return (
                <li key={l.id} className="flex items-start justify-between gap-3 py-2.5">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                      <span className={"rounded-full px-2 py-0.5 text-[10px] font-semibold " + cls}>{label}</span>
                      {l.sender && <span className="font-mono">{l.sender}</span>}
                      {l.bank_account_name && <span>· {l.bank_account_name}</span>}
                      <span>· {formatDateTimeIST(l.created_at)}</span>
                    </p>
                    <p className="mt-1 line-clamp-2 break-words text-xs text-slate-600">{l.raw_text}</p>
                    {l.status === "ignored" && l.ignore_reason && <p className="text-[11px] text-amber-700">{l.ignore_reason.replace(/_/g, " ")}</p>}
                  </div>
                  <div className="shrink-0 text-right">
                    {l.parsed_amount_cents != null && <p className="money font-semibold text-slate-900">{formatMoney(l.parsed_amount_cents, "INR")}</p>}
                    {l.personal_expense_id && <Link href={"/spending/" + l.personal_expense_id} className="link text-xs">View</Link>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
