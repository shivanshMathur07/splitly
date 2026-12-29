import { Smartphone } from "lucide-react";
import { requireUser } from "@/lib/auth";
import { ProfileForm } from "@/components/profile-form";
import { InstallCard } from "@/components/install-card";
import { PushSettingsCard } from "@/components/push-settings-card";
import { TapLink } from "@/components/shell/tap-link";
import { getWebhookConfig, listBankAccounts } from "@/lib/sms-service";
import * as svc from "@/lib/services";

export default async function ProfilePage() {
  const user = await requireUser();
  const [upiMap, webhook, accounts] = await Promise.all([svc.upiProfiles([user.id]), getWebhookConfig(user.id), listBankAccounts(user.id)]);
  const upi = upiMap.get(user.id);
  return (
    <>
      <div className="mx-auto max-w-md card">
        <h1 className="h1">Your profile</h1>
        <p className="muted mt-1">{user.email}</p>
        <ProfileForm name={user.name ?? ""} currency={user.default_currency} submitLabel="Save" upi={{ id: upi?.upi_id ?? "", name: upi?.upi_name ?? "" }} />
      </div>
      <section className="mx-auto mt-4 max-w-md card space-y-3" data-testid="profile-sms-card">
        <div className="flex items-center gap-3">
          <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700">
            <Smartphone size={20} />
          </span>
          <div className="min-w-0">
            <h2 className="h2">Auto-track via SMS</h2>
            <p className="text-xs text-slate-500">
              {webhook?.enabled ? "Webhook on" : "Not set up"}
              {accounts.length > 0 ? ` · ${accounts.length} account${accounts.length === 1 ? "" : "s"}` : ""}
              {webhook?.daily_brief_enabled ? ` · brief at ${webhook.daily_brief_time} IST` : ""}
            </p>
          </div>
        </div>
        <p className="muted">Log spends automatically from bank SMS alerts and get a daily spend brief.</p>
        <TapLink href="/spending/sms" className="btn-secondary w-full">Set up SMS tracking</TapLink>
      </section>
      <PushSettingsCard compact />
      <InstallCard />
    </>
  );
}
