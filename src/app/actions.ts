"use server";

import { tx } from "@/lib/db";
import { getMovablePersonal, reconcileAfterSplitCreated } from "@/lib/spend-move";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { appUrl, checkLoginRateLimit, createMagicLink, destroySession, getCurrentUser, INVITE_LINK_MINUTES, requireUser, safeNext, type User } from "@/lib/auth";
import { notifyPayments } from "@/lib/payment-mail";
import { hitRateLimit } from "@/lib/rate-limit";
import { devMailboxEnabled, linkEmail, MailNotConfiguredError, sendMail } from "@/lib/mail";
import { formatMoney, parseAmount } from "@/lib/money";
import * as personal from "@/lib/personal";
import * as smsSvc from "@/lib/sms-service";
import { scheduleSmsParsedPush } from "@/lib/push-schedule";
import * as dailyBrief from "@/lib/daily-brief";
import type { BankAccountType } from "@/lib/sms-shared";
import { todayIST } from "@/lib/time";
import * as svc from "@/lib/services";
import type { SplitType } from "@/lib/split";

export interface FormState {
  error?: string;
  message?: string;
  devMailbox?: boolean;
}

const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const num = (fd: FormData, k: string) => Number(fd.get(k));
const fail = (e: unknown): FormState => {
  if (e instanceof svc.SplitError) return { error: e.message };
  if (e instanceof MailNotConfiguredError) {
    console.error(e.message);
    return { error: "Email isn't set up on this server yet, so invites can't be sent. (Admin: set the SMTP_* environment variables.)" };
  }
  console.error(e);
  return { error: "Something went wrong. Check the server log." };
};

// ───────── auth ─────────
export async function requestLogin(_prev: FormState, fd: FormData): Promise<FormState> {
  const email = str(fd, "email").toLowerCase();
  if (!svc.isEmail(email)) return { error: "Enter a valid email address" };
  const limited = await checkLoginRateLimit(email);
  if (limited) return { error: limited };
  const url = await createMagicLink(email, safeNext(str(fd, "next")));
  const mail = linkEmail({
    heading: "Your Splitly sign-in link",
    body: "Click the button below to sign in. No password needed.",
    cta: "Sign in to Splitly",
    url,
  });
  try {
    await sendMail({ to: email, subject: "Sign in to Splitly", ...mail });
  } catch (e) {
    if (e instanceof MailNotConfiguredError) {
      console.error(e.message);
      return { error: "Email isn't set up on this server yet, so sign-in links can't be sent. (Admin: set the SMTP_* environment variables.)" };
    }
    console.error("Failed to send mail", e);
    return { error: "Couldn't send the email. Check your SMTP settings." };
  }
  return { message: `We sent a sign-in link to ${email}.`, devMailbox: devMailboxEnabled() };
}

export async function signOut() {
  await destroySession();
  redirect("/login");
}

export async function saveProfile(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  try {
    await svc.updateProfile(
      user.id,
      str(fd, "name"),
      str(fd, "currency"),
      fd.has("upi_id") ? { id: str(fd, "upi_id"), name: str(fd, "upi_name") } : undefined,
    );
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/", "layout");
  const next = str(fd, "next");
  if (next) redirect(safeNext(next));
  return { message: "Saved" };
}

// ───────── invites ─────────
async function sendInvite(inviter: User, invitee: svc.UserRow, group: svc.GroupRow | null) {
  if (await hitRateLimit("invite:user", String(inviter.id), { max: 30, windowSeconds: 60 * 60 }))
    throw new svc.SplitError("You've sent a lot of invites in the last hour. Please try again later.");
  const next = group ? `/groups/${group.id}` : `/friends/${inviter.id}`;
  const url = await createMagicLink(invitee.email, next, INVITE_LINK_MINUTES);
  const who = svc.displayName(inviter);
  const mail = linkEmail({
    heading: group ? `${who} added you to "${group.name}"` : `${who} wants to split expenses with you`,
    body: group
      ? `${who} is using Splitly to track shared expenses in "${group.name}". Click below to sign in and see the group — no password needed.`
      : `${who} added you as a friend on Splitly, a simple way to share bills. Click below to sign in — no password needed.`,
    cta: group ? "Open the group" : "Join Splitly",
    url,
    footer: "This magic link signs you in, works once, and expires in 7 days. You can always request a new one from the sign-in page.",
  });
  await sendMail({ to: invitee.email, subject: group ? `You've been added to ${group.name} on Splitly` : `${who} invited you to Splitly`, ...mail });
}

/** Parse "Name <a@b.com>, c@d.com" style lists. */
function parseInvitees(raw: string): { email: string; name: string | null }[] {
  return raw
    .split(/[\n,;]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => {
      const m = s.match(/^(.*)<([^>]+)>$/);
      return m ? { email: m[2].trim(), name: m[1].trim() || null } : { email: s, name: null };
    });
}

export async function createGroupAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  let id: number;
  try {
    const invitees = parseInvitees(str(fd, "members"));
    for (const i of invitees) if (!svc.isEmail(i.email)) return { error: `"${i.email}" isn't a valid email` };
    id = await svc.createGroup(user.id, {
      name: str(fd, "name"),
      type: str(fd, "type") || "other",
      currency: str(fd, "currency") || user.default_currency,
      simplify: fd.get("simplify") === "on",
    });
    const group = await svc.getGroupForUser(id, user.id)!;
    for (const i of invitees) {
      const invitee = await svc.findOrCreateUser(i.email, i.name);
      if (await svc.addMember(id, invitee.id, user.id) && invitee.id !== user.id) await sendInvite(user, invitee, group);
    }
  } catch (e) {
    return fail(e);
  }
  redirect(`/groups/${id}`);
}

export async function inviteToGroupAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  try {
    const group = await svc.getGroupForUser(num(fd, "groupId"), user.id);
    if (!group) return { error: "Group not found" };
    const email = str(fd, "email");
    if (!svc.isEmail(email)) return { error: "Enter a valid email address" };
    const invitee = await svc.findOrCreateUser(email, str(fd, "name") || null);
    const added = await svc.addMember(group.id, invitee.id, user.id);
    if (invitee.id !== user.id) await sendInvite(user, invitee, group);
    revalidatePath(`/groups/${group.id}`);
    return {
      message: added ? `Added ${svc.displayName(invitee)} and emailed them a magic link.` : `${svc.displayName(invitee)} is already in the group — we re-sent their link.`,
      devMailbox: devMailboxEnabled(),
    };
  } catch (e) {
    return fail(e);
  }
}

export async function joinGroupAction(fd: FormData) {
  const user = await requireUser();
  const token = str(fd, "token");
  const invite = await svc.getInvite(token);
  if (!invite) redirect("/");
  // An expired link can't add new members; existing members can still open their group.
  if (invite.expired && !await svc.isMember(invite.group.id, user.id)) redirect(`/invite/${encodeURIComponent(token)}`);
  const group = invite.group;
  await svc.addMember(group.id, user.id, user.id);
  redirect(`/groups/${group.id}`);
}

export async function addFriendAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  try {
    const email = str(fd, "email");
    if (!svc.isEmail(email)) return { error: "Enter a valid email address" };
    const friend = await svc.findOrCreateUser(email, str(fd, "name") || null);
    if (friend.id === user.id) return { error: "That's you!" };
    const already = await svc.areFriends(user.id, friend.id);
    await svc.makeFriends(user.id, friend.id);
    if (!already) await svc.logActivity("friend_added", user.id, `added ${svc.displayName(friend)} as a friend`, [friend.id]);
    await sendInvite(user, friend, null);
    revalidatePath("/friends");
    return { message: `Invited ${svc.displayName(friend)} by email.`, devMailbox: devMailboxEnabled() };
  } catch (e) {
    return fail(e);
  }
}

// ───────── groups ─────────
export async function updateGroupAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  try {
    await svc.updateGroup(num(fd, "groupId"), user.id, {
      name: str(fd, "name"),
      type: str(fd, "type"),
      currency: str(fd, "currency"),
      simplify: fd.get("simplify") === "on",
    });
  } catch (e) {
    return fail(e);
  }
  revalidatePath(`/groups/${num(fd, "groupId")}`);
  return { message: "Group saved" };
}

export async function toggleSimplifyAction(fd: FormData) {
  const user = await requireUser();
  const groupId = num(fd, "groupId");
  await svc.updateGroup(groupId, user.id, { simplify: str(fd, "simplify") === "1" });
  revalidatePath(`/groups/${groupId}`);
}

export async function regenerateInviteAction(fd: FormData) {
  const user = await requireUser();
  const groupId = num(fd, "groupId");
  await svc.regenerateInvite(groupId, user.id);
  revalidatePath(`/groups/${groupId}`);
}

// ───────── expenses ─────────
export interface ExpensePayload {
  id?: number;
  groupId: number | null;
  description: string;
  amount: string;
  currency: string;
  date: string;
  categoryId: number | null;
  notes: string;
  splitType: SplitType;
  participants: { userId: number; value: number }[];
  payers: { userId: number; paid: number }[];
  seed: number;
  /** Set when this split expense is created by moving a personal expense ("Move to Split"). */
  fromPersonalId?: number;
}

export async function saveExpenseAction(p: ExpensePayload): Promise<FormState> {
  const user = await requireUser();
  const amount = parseAmount(p.amount);
  if (amount === null || amount <= 0) return { error: "Enter a valid amount (up to 2 decimals)" };
  let id: number;
  const input: svc.ExpenseInput = { ...p, amount };
  try {
    if (p.id) {
      await svc.updateExpense(user.id, p.id, input);
      id = p.id;
    } else {
      const from = p.fromPersonalId && Number.isInteger(p.fromPersonalId) ? p.fromPersonalId : null;
      if (from && !(await getMovablePersonal(user.id, from))) return { error: "That personal expense is no longer available to move." };
      id = await tx(async () => {
        const newId = await svc.createExpense(user.id, input);
        await reconcileAfterSplitCreated(user.id, newId, from);
        return newId;
      });
    }
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/", "layout");
  redirect(`/expenses/${id}`);
}

export async function deleteExpenseAction(fd: FormData) {
  const user = await requireUser();
  const e = await svc.setExpenseDeleted(user.id, num(fd, "id"), str(fd, "restore") !== "1");
  revalidatePath("/", "layout");
  if (str(fd, "restore") === "1") redirect(`/expenses/${e.id}`);
  redirect(e.group_id ? `/groups/${e.group_id}` : "/");
}

// ───────── personal expenses ─────────
export interface PersonalPayload {
  id?: number;
  description: string;
  amount: string;
  currency: string;
  date: string;
  categoryId: number | null;
  notes: string;
  method: string;
}

export async function savePersonalExpenseAction(p: PersonalPayload): Promise<FormState> {
  const user = await requireUser();
  const amount = parseAmount(p.amount);
  if (amount === null || amount <= 0) return { error: "Enter a valid amount (up to 2 decimals)" };
  try {
    const input = { description: p.description, amount, currency: p.currency, date: p.date, categoryId: p.categoryId, notes: p.notes, method: p.method || null };
    if (p.id) await personal.updatePersonalExpense(user.id, p.id, input);
    else await personal.createPersonalExpense(user.id, input);
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/spending");
  redirect(`/spending?month=${p.date.slice(0, 7)}&currency=${p.currency}`);
}

export async function deletePersonalExpenseAction(fd: FormData) {
  const user = await requireUser();
  const e = await personal.setPersonalDeleted(user.id, num(fd, "id"), str(fd, "restore") !== "1");
  revalidatePath("/spending");
  if (str(fd, "restore") === "1") redirect(`/spending/${e.id}`);
  redirect(`/spending?month=${e.date.slice(0, 7)}&currency=${e.currency}`);
}

/** Email the recipients after the response is sent; failures are logged, never surfaced. */
async function emailPaymentsLater(actorId: number, ids: number[]) {
  if (!ids.length) return;
  const appBase = await appUrl();
  after(() => notifyPayments(ids, { actorId, appBase }));
}

const method = (fd: FormData): svc.PaymentMethod => (str(fd, "method") === "upi" ? "upi" : "manual");

export async function recordPaymentAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const amount = parseAmount(str(fd, "amount"));
  if (amount === null || amount <= 0) return { error: "Enter a valid amount" };
  let id: number;
  try {
    const gid = str(fd, "groupId");
    id = await svc.recordPayment(user.id, {
      groupId: gid ? Number(gid) : null,
      from: num(fd, "from"),
      to: num(fd, "to"),
      amount,
      currency: str(fd, "currency"),
      date: str(fd, "date") || undefined,
      note: str(fd, "note") || undefined,
      method: method(fd),
    });
  } catch (e) {
    return fail(e);
  }
  await emailPaymentsLater(user.id, [id]);
  revalidatePath("/", "layout");
  return { message: "Payment recorded ✓" };
}

export async function settleFriendAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  try {
    const ids = await svc.settleWithFriend(user.id, num(fd, "friendId"), str(fd, "currency"), method(fd));
    await emailPaymentsLater(user.id, ids);
    revalidatePath("/", "layout");
    const n = ids.length;
    return { message: n ? `Recorded ${n} payment${n === 1 ? "" : "s"} ✓` : "Nothing to settle" };
  } catch (e) {
    return fail(e);
  }
}

/**
 * "I've paid" after a UPI payment to a friend (friend page). The full balance settles every
 * shared group like "Settle up"; a partial amount is recorded as one non-group payment.
 */
export async function upiFriendPaidAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const friendId = num(fd, "friendId");
  const currency = str(fd, "currency");
  const amount = parseAmount(str(fd, "amount"));
  if (amount === null || amount <= 0) return { error: "Enter a valid amount" };
  try {
    const owed = -((await svc.friendBalances(user.id)).get(friendId)?.[currency] ?? 0);
    const ids =
      amount === owed
        ? await svc.settleWithFriend(user.id, friendId, currency, "upi")
        : [await svc.recordPayment(user.id, { groupId: null, from: user.id, to: friendId, amount, currency, method: "upi" })];
    await emailPaymentsLater(user.id, ids);
  } catch (e) {
    return fail(e);
  }
  revalidatePath("/", "layout");
  return { message: "Payment recorded ✓" };
}

/** Nudge someone to add their UPI ID. Limited to one per person per day, 10 per hour overall. */
export async function remindUpiAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const to = await svc.getUser(num(fd, "userId"));
  if (!to || to.id === user.id) return { error: "Unknown person" };
  if (!(await svc.areFriends(user.id, to.id))) return { error: "You can only remind friends" };
  if (await hitRateLimit("upi-remind:pair", `${user.id}:${to.id}`, { max: 1, windowSeconds: 24 * 60 * 60 }))
    return { error: `You already reminded ${svc.displayName(to)} today.` };
  if (await hitRateLimit("upi-remind:user", String(user.id), { max: 10, windowSeconds: 60 * 60 }))
    return { error: "You've sent a lot of reminders. Please try again later." };
  const who = svc.displayName(user);
  const url = `${await appUrl()}/profile`;
  try {
    await sendMail({
      to: to.email,
      subject: `${who} wants to pay you on Splitly`,
      ...linkEmail({
        heading: `${who} wants to pay you back`,
        body: `${who} is trying to settle up with you on Splitly. Add your UPI ID to your profile so they can pay you with one tap from GPay, PhonePe, Paytm or BHIM.`,
        cta: "Add my UPI ID",
        url,
        footer: "Sign in with your email if you're asked to. You can remove your UPI ID any time.",
      }),
    });
  } catch (e) {
    return fail(e);
  }
  return { message: `Reminder sent to ${svc.displayName(to)} ✓`, devMailbox: devMailboxEnabled() };
}

// ───────── dev ─────────
export async function clearMailboxAction() {
  if (!devMailboxEnabled()) return;
  await svc.clearMail();
  revalidatePath("/dev/mailbox");
}

// ───────── SMS spend tracking & daily brief ─────────

const refreshSms = () => {
  revalidatePath("/spending");
  revalidatePath("/spending/sms");
  revalidatePath("/profile");
};

export async function quickUpdatePersonalCategoryAction(fd: FormData): Promise<void> {
  const user = await requireUser();
  const id = num(fd, "id");
  const categoryId = num(fd, "categoryId");
  if (!Number.isInteger(id) || !Number.isInteger(categoryId)) return;
  await personal.quickUpdatePersonalCategory(user.id, id, categoryId);
  revalidatePath("/spending");
  revalidatePath("/spending/" + id);
}

export async function updatePersonalTxnMetaAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  try {
    const id = num(fd, "id");
    const acc = str(fd, "bank_account_id");
    await personal.updatePersonalTxnMeta(user.id, id, str(fd, "txn_type"), acc ? Number(acc) : null);
    revalidatePath("/spending");
    revalidatePath("/spending/" + id);
    return { message: "Saved." };
  } catch (e) {
    return fail(e);
  }
}

const bankInput = (fd: FormData): smsSvc.BankAccountInput => ({
  name: str(fd, "name"),
  bank_name: str(fd, "bank_name"),
  account_type: (str(fd, "account_type") || "savings") as BankAccountType,
  last4: str(fd, "last4") || null,
  match_keywords: str(fd, "match_keywords"),
});

export async function createBankAccountAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  try {
    await smsSvc.createBankAccount(user.id, bankInput(fd));
    refreshSms();
    return { message: "Account added." };
  } catch (e) {
    return fail(e);
  }
}

export async function updateBankAccountAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  try {
    await smsSvc.updateBankAccount(user.id, num(fd, "id"), { ...bankInput(fd), is_active: fd.get("is_active") === "on" });
    refreshSms();
    return { message: "Account updated." };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteBankAccountAction(fd: FormData): Promise<void> {
  const user = await requireUser();
  const id = num(fd, "id");
  if (!Number.isInteger(id)) return;
  await smsSvc.deleteBankAccount(user.id, id);
  refreshSms();
}

export interface WebhookTokenState extends FormState {
  plainToken?: string;
}

export async function generateWebhookTokenAction(): Promise<WebhookTokenState> {
  const user = await requireUser();
  try {
    const { plainToken } = await smsSvc.generateOrRotateWebhookToken(user.id);
    refreshSms();
    return { message: "New token generated. Copy it now, it won't be shown again.", plainToken };
  } catch (e) {
    return fail(e);
  }
}

export async function setWebhookEnabledAction(fd: FormData): Promise<void> {
  const user = await requireUser();
  await smsSvc.updateWebhookSettings(user.id, { enabled: str(fd, "enabled") === "1" });
  refreshSms();
}

export async function updateDailyBriefSettingsAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  try {
    await smsSvc.updateWebhookSettings(user.id, {
      dailyBriefEnabled: fd.get("daily_brief_enabled") === "on",
      dailyBriefTime: str(fd, "daily_brief_time") || "22:30",
    });
    refreshSms();
    return { message: "Daily brief settings saved." };
  } catch (e) {
    return fail(e);
  }
}

export interface TestSmsState extends FormState {
  status?: string;
  fields?: [string, string][];
}

export async function testSmsAction(_prev: TestSmsState, fd: FormData): Promise<TestSmsState> {
  const user = await requireUser();
  const sender = str(fd, "sender");
  const text = str(fd, "text");
  if (!text) return { error: "Paste an SMS message to test." };
  const ingest = str(fd, "mode") === "ingest";
  try {
    const categories = await svc.listCategories();
    const catName = (id: number) => categories.find((c) => c.id === id)?.name ?? "General";
    const describe = (p: NonNullable<smsSvc.IngestSmsResult["parsed"]>): [string, string][] => [
      ["Type", p.txnType.replace("_", " ")],
      ["Amount", formatMoney(p.amountCents, "INR")],
      ["Merchant", p.merchant],
      ["Account", p.bankAccountName ?? "No matching account"],
      ["Category", catName(p.categoryId)],
      ["Date", p.istDate],
      ...(p.needsReview ? ([["Flag", "Needs review"]] as [string, string][]) : []),
    ];
    if (!ingest) {
      const p = await smsSvc.previewSms(user.id, { sender, text });
      if (p.kind === "ignored") return { status: "ignored", message: "Would be ignored: " + p.reason.replace(/_/g, " ") + "." };
      return { status: p.txnType, message: "Parsed (nothing saved).", fields: describe(p) };
    }
    const r = await smsSvc.ingestSmsForUser(user.id, { sender, text });
    scheduleSmsParsedPush(user.id, r);
    refreshSms();
    if (r.status === "duplicate") return { status: "duplicate", message: "Duplicate SMS, skipped so it isn't counted twice." };
    if (r.status === "ignored" && r.ignoreReason === "already_in_split")
      return { status: "ignored", message: "Already recorded in split expense: " + (r.splitDescription ?? "") + ". Not added to Spending." };
    if (r.status === "ignored") return { status: "ignored", message: "Ignored: " + (r.ignoreReason ?? "not a spend").replace(/_/g, " ") + "." };
    return { status: r.txnType ?? "ingested", message: "Saved to My spending.", fields: r.parsed ? describe(r.parsed) : undefined };
  } catch (e) {
    return fail(e);
  }
}

export async function sendTodayBriefEmailAction(_prev: FormState, fd: FormData): Promise<FormState> {
  const user = await requireUser();
  const raw = str(fd, "date");
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : todayIST();
  if (await hitRateLimit("daily-brief-manual", String(user.id), { max: 5, windowSeconds: 3600 }))
    return { error: "Too many brief emails. Try again in an hour." };
  try {
    const res = await dailyBrief.sendDailyBriefEmail(user.id, date, await appUrl());
    if (!res.sent) return { message: "No spends recorded for that day, so no email was sent." };
    return { message: "Daily brief emailed to " + user.email + ".", devMailbox: devMailboxEnabled() };
  } catch (e) {
    if (e instanceof MailNotConfiguredError) return { error: "Email isn't set up on this server yet." };
    return fail(e);
  }
}
