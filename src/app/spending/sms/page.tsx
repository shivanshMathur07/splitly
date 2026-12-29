import { appUrl, requireUser } from "@/lib/auth";
import { getDailyBrief } from "@/lib/daily-brief";
import { listBankAccounts, listSmsIngestLogs, getWebhookConfig, publicConfig } from "@/lib/sms-service";
import { todayIST } from "@/lib/time";
import { TapLink } from "@/components/shell/tap-link";
import { SmsSettingsClient } from "@/components/sms-settings-client";
import { PushSettingsCard } from "@/components/push-settings-card";

export default async function SmsSpendSettingsPage() {
  const user = await requireUser();
  const today = todayIST();
  const [accounts, config, logs, todayBrief, origin] = await Promise.all([
    listBankAccounts(user.id),
    getWebhookConfig(user.id),
    listSmsIngestLogs(user.id, 25),
    getDailyBrief(user.id, today, "INR"),
    appUrl(),
  ]);

  const webhookUrl = `${origin.replace(/\/$/, "")}/api/webhooks/sms`;

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <TapLink
        href="/spending"
        className="-ml-2 inline-flex min-h-11 items-center rounded-lg px-2 text-sm text-slate-500 active:bg-slate-100 data-[pending]:bg-slate-100"
      >
        ← My spending
      </TapLink>

      <div>
        <h1 className="h1">Auto-track spends via SMS</h1>
        <p className="muted mt-1">
          Forward your bank SMS alerts and Splitly logs your spends automatically, with a daily brief at night.
        </p>
      </div>

      <SmsSettingsClient
        accounts={accounts}
        config={publicConfig(config)}
        logs={logs}
        todayBrief={todayBrief}
        webhookUrl={webhookUrl}
        userEmail={user.email}
      />

      <PushSettingsCard />
    </div>
  );
}
