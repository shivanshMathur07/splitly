// Pure Indian bank SMS parser: noise filter, amount / merchant / account extraction,
// self-transfer detection, review flags and auto-categorisation into Splitly's category catalog.
import crypto from "node:crypto";
import { CATEGORY_CATALOG, GENERAL_CATEGORY_ID } from "./categories";
import type { PersonalMethod } from "./personal-methods";
import type { BankAccountRecord, BankAccountType, SmsTxnType } from "./sms-shared";
import { addDays, istDate } from "./time";

export type { BankAccountRecord, BankAccountType, SmsTxnType };

export interface SmsPayload {
  sender?: string;
  text: string;
  received_at?: string;
}

export type SmsDirection = "debit" | "credit";

export interface CreditHint {
  amountCents: number;
  bankAccountId: number | null;
  bankAccountName: string | null;
  merchant: string;
}

export type ParsedSmsResult =
  | {
      kind: "ignored";
      reason: string;
      dedupeHash: string;
      receivedAtIso: string;
      istDate: string;
      /** A plain incoming credit: not a spend, but it can pair with a debit on another own account. */
      creditHint?: CreditHint;
    }
  | ParsedTransaction;

export interface ParsedTransaction {
  kind: "transaction";
  txnType: SmsTxnType;
  direction: SmsDirection;
  amountCents: number;
  currency: "INR";
  merchant: string;
  rawMerchant: string | null;
  istDate: string;
  receivedAtIso: string;
  bankAccountId: number | null;
  bankAccountName: string | null;
  paymentMethod: PersonalMethod;
  categoryId: number;
  needsReview: boolean;
  reviewReasons: string[];
  dedupeHash: string;
  selfTransferReason?: string;
}

export const LARGE_SPEND_THRESHOLD_CENTS = 10_000 * 100; // ₹10,000
const MAX_AMOUNT_CENTS = 2_000_000_000; // fits in INTEGER

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Deterministic per-user hash so a retried delivery of the same SMS is recognised. */
export function computeDedupeHash(userId: number, sender: string, text: string, dateIST: string): string {
  return crypto
    .createHash("sha256")
    .update(userId + "|" + dateIST + "|" + squash(sender).toLowerCase() + "|" + squash(text).toLowerCase())
    .digest("hex");
}

/**
 * MacroDroid sends "{hour}:{minute}" (IST wall clock). ISO timestamps and epoch values also work.
 * A wall-clock time far ahead of now (23:58 delivered at 00:02) belongs to yesterday.
 */
export function parseSmsReceivedAt(receivedAt: string | undefined, now: Date = new Date()): { istDate: string; receivedAtIso: string } {
  const fallback = { istDate: istDate(now), receivedAtIso: now.toISOString() };
  const raw = (receivedAt ?? "").trim();
  if (!raw || raw.includes("{")) return fallback;

  const hm = raw.match(/^(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?\s*(am|pm)?$/i);
  if (hm) {
    let h = Number(hm[1]);
    const m = Number(hm[2]);
    const s = hm[3] ? Number(hm[3]) : 0;
    if (hm[4]) {
      if (h < 1 || h > 12) return fallback;
      h = (h % 12) + (hm[4].toLowerCase() === "pm" ? 12 : 0);
    }
    if (h > 23 || m > 59 || s > 59) return fallback;
    const clock = [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
    let day = istDate(now);
    let at = new Date(day + "T" + clock + "+05:30");
    if (at.getTime() - now.getTime() > 60 * 60 * 1000) {
      day = addDays(day, -1);
      at = new Date(day + "T" + clock + "+05:30");
    }
    return { istDate: day, receivedAtIso: at.toISOString() };
  }

  let at: Date | null = null;
  if (/^\d{10}$/.test(raw)) at = new Date(Number(raw) * 1000);
  else if (/^\d{13}$/.test(raw)) at = new Date(Number(raw));
  else if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(raw)) {
    const iso = raw.replace(" ", "T");
    at = new Date(/(?:z|[+-]\d{2}:?\d{2})$/i.test(iso) ? iso : iso + "+05:30");
  }
  if (!at || Number.isNaN(at.getTime())) return fallback;
  return { istDate: istDate(at), receivedAtIso: at.toISOString() };
}

// ───────── filters ─────────

// Bank footers often warn "Never share OTP/CVV with anyone"; that doesn't make the SMS an OTP.
const SAFETY_FOOTER_RE =
  /(?:never|do\s*not|don'?t|dont)\s+(?:share|disclose|reveal)[^.]*(?:otp|cvv|m?pin|password)[^.]*|(?:bank|we)\s+never\s+asks?[^.]*/gi;

const OTP_RE =
  /\b(?:otp|one[\s-]?time[\s-]?(?:password|passcode|pin|code)|verification\s*code|auth(?:entication)?\s*code|security\s*code|cvv|mpin|tpin|upi\s*pin|3d\s*secure|login\s*code)\b/i;

const REMINDER_RE =
  /\b(?:is\s+due|are\s+due|due\s+on|due\s+by|due\s+date|overdue|min(?:imum)?\.?\s*(?:amt|amount)\.?\s*(?:due|payable)|total\s*(?:amt|amount)\.?\s*(?:due|payable)|amount\s+due|amt\s+due|statement\s+(?:is\s+|has\s+been\s+)?(?:generated|ready|sent)|e-?statement|upcoming|will\s+be\s+(?:debited|deducted|charged|auto[\s-]?debited)|to\s+be\s+(?:debited|deducted)|scheduled\s+(?:for|on)|reminder|pay\s+by|pre[\s-]?debit|mandate\s+(?:is\s+)?(?:created|registered|set\s*up|approved)|autopay\s+(?:is\s+)?(?:set\s*up|activated|registered))\b/i;

const PROMO_RE =
  /\b(?:pre-?approved|pre-?qualified|apply\s+now|apply\s+for|avail\s+(?:now|instant|personal)|get\s+(?:up\s*to|flat|upto)|up\s*to\s+\d+%|upto\s+\d+%|flat\s+\d+%|cashback\s+offer|exclusive\s+offer|limited\s+(?:period|time)|click\s+(?:here|on|to)|upgrade\s+your|you\s+are\s+eligible|eligible\s+for|convert\s+(?:it\s+|this\s+)?(?:in)?to\s+emi|loan\s+offer|win\s+(?:exciting|rewards|cashback)|t&c\s+apply|terms\s+(?:and|&)\s+conditions\s+apply|unsubscribe|opt\s+out|reward\s+points\s+(?:are\s+)?expir)/i;

const FAILED_RE =
  /\b(?:declined|failed|failure|unsuccessful|not\s+successful|could\s*n[o']?t\s+be\s+(?:processed|completed)|insufficient\s+(?:funds|balance)|rejected|cancelled|canceled|timed?\s*out)\b/i;

const REQUEST_RE = /\b(?:has\s+requested|requested\s+(?:money|rs|inr|₹)|collect\s+request|payment\s+request|request\s+(?:of|for)\s+(?:rs|inr|₹))/i;

const REFUND_RE = /\b(?:refund(?:ed)?|cash\s*back|revers(?:ed|al)|charge\s*back|returned\s+to\s+your)\b/i;

/** Cashback mentioned only as an offer ("Get up to 10% cashback", "cashback offer"), not a credit that happened. */
const CASHBACK_OFFER_RE =
  /\b(?:get|earn|win|grab|enjoy|avail|unlock)\b[^.]{0,40}?\bcash\s*back|\b(?:up\s*to|upto|flat)\s+\d+%\s*(?:cash\s*back|off)|\bcash\s*back\s+(?:offer|on\s+(?:your\s+)?(?:next|every|all))|\b\d+%\s*cash\s*back\b/i;

/** Completed money movement, used to keep real transactions that merely carry a promo footer. */
const STRONG_TXN_RE =
  /\b(?:debited|debit|spent|paid|withdrawn|withdrawal|credited|refund(?:ed)?|reversed|reversal|sent|transferred|deducted|charged|purchased?|txn|transaction|trf)\b|\b[dc]r\.?\s+(?:rs|inr|₹|\d)|\bupi[\/\-][dc]r[\/\-]/i;

const PENDING_RE = /\b(?:is\s+pending|pending\s+(?:confirmation|approval)|awaiting\s+(?:confirmation|approval)|being\s+processed)\b/i;

const DEBIT_RE =
  /\b(?:debited|debit(?:ed)?\s+(?:of|for|by|with|to)|has\s+a\s+debit|debit\s+(?:by\s+)?transfer|spent|paid|withdrawn|withdrawal|purchased?|charged|sent(?!\s+to\s+your)|transferred|deducted|used\s+(?:at|for|on|in)|txn\s+(?:of|for|done)|transaction\s+(?:of|for)|trf\s+to|auto[\s-]?debited|payment\s+of\s+(?:rs|inr|₹)[^.]{0,40}?(?:to|towards|for)\b|you\s+(?:have\s+)?made\s+a\s+(?:payment|transaction))\b|\bdr\.?(?=\s*[:\-]?\s*(?:rs|inr|₹|\d))|\bupi[\/\-]dr[\/\-]|\bdr[\/\-](?=\d)/i;

const CREDIT_RE =
  /\b(?:credited|credit(?:ed)?\s+(?:of|by|with|for)|received|deposited|added\s+to\s+your|sent\s+to\s+your)\b|\bcr\.?(?=\s*[:\-]?\s*(?:rs|inr|₹|\d|to\b|by\b))|\bupi[\/\-]cr[\/\-]|\bcr[\/\-](?=\d)/i;

const CC_BILL_RE =
  /\b(?:credit\s*card\s*(?:bill|payment|repayment|dues?|pymt|pay)|(?:cc|card)\s*(?:bill|repayment|pymt)|bill\s*pay(?:ment)?\s+(?:for|towards|to)\s+(?:your\s+)?(?:\w+\s+){0,3}(?:credit\s*)?card|towards\s+(?:your\s+)?(?:\w+\s+){0,3}credit\s*card|cred(?:\s*club|\.club|club|pay|@|\b(?=\s*(?:credited|via|upi)))|dreamplug|cheq\b|card\s*payment\s+(?:to|towards)|payment\s+(?:of\s+(?:rs\.?|inr|₹)?\s*[\d,.]+\s+)?(?:has\s+been\s+|is\s+)?(?:received|credited)\s+(?:on|to|in|towards|for|against)\s+(?:your\s+)?(?:\w+\s+){0,3}(?:credit\s*)?card|received\s+(?:a\s+)?payment\s+of.{0,60}?card|(?:credit\s*)?card.{0,40}?(?:payment|repayment)\s+(?:of\s+(?:rs\.?|inr|₹)?\s*[\d,.]+\s+)?(?:received|credited))/i;

const SELF_TRANSFER_RE = /\b(?:self[\s-]*transfer|own\s*a(?:ccount|\/c|cct)|internal\s*transfer|transfer(?:red)?\s+to\s+self|to\s+self\b|self\s+a\/c)\b/i;

// ───────── amount ─────────

const NUM = String.raw`(\d[\d,]*(?:\.\d{1,2})?)`;
const PREFIX_AMT = new RegExp(String.raw`(?:₹|\brs\.?|\binr\.?)\s*[:\-]?\s*` + NUM, "i");
const SUFFIX_AMT = new RegExp(NUM + String.raw`\s*(?:inr|rs\.?|rupees)\b`, "i");
const BARE_AMT = new RegExp(
  String.raw`\b(?:debited|credited|spent|paid|sent|withdrawn|deducted|charged|transferred|dr|cr)\.?\s+(?:(?:by|for|with|of)\s+)?` + NUM,
  "i",
);
const BARE_AMT_BEFORE = new RegExp(
  NUM + String.raw`\s+(?:(?:has|have|was|is|had)\s+been\s+|been\s+|was\s+|is\s+)?(?:debited|credited|spent|paid|withdrawn|deducted|charged|sent)\b`,
  "i",
);
const BALANCE_RE = /\b(?:avl\.?|avail(?:able)?|current|closing|clear|total|new|updated|remaining)\s*(?:credit\s*)?(?:bal(?:ance)?|limit|lmt)\b|\bbal(?:ance)?\s*(?:is|:|rs|inr|₹)/i;

function toCents(s: string): number | null {
  const v = Number(s.replace(/,/g, ""));
  if (!Number.isFinite(v) || v <= 0) return null;
  const c = Math.round(v * 100);
  return c > 0 && c <= MAX_AMOUNT_CENTS ? c : null;
}

/** The transaction amount in paise, never the trailing balance / available limit. */
export function extractAmountCents(text: string): number | null {
  const head = text.split(BALANCE_RE)[0];
  for (const re of [PREFIX_AMT, SUFFIX_AMT, BARE_AMT, BARE_AMT_BEFORE]) {
    const m = head.match(re);
    if (m) return toCents(m[1]);
  }
  return null;
}

// ───────── accounts ─────────

/** Masked account / card numbers in order of appearance, e.g. XX1234, X123, *5678, ending 9012. */
export function extractLast4Digits(text: string): string[] {
  const out: string[] = [];
  const re = /(?:(?:x{1,}|\*{1,}|•{1,}|\.{2,}|…)[.\s]*|ending\s+(?:with\s+|in\s+)?|(?:a\/c|acct|account|card|ac)\s*(?:no\.?|number)?\s*[:.]?\s*(?:x+|\*+|\.{2,})?)(\d{3,4})\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) if (!out.includes(m[1])) out.push(m[1]);
  return out;
}

const sameDigits = (last4: string | null, seen: string) => {
  const a = (last4 ?? "").replace(/\D/g, "");
  if (!a) return false;
  const n = Math.min(a.length, seen.length);
  return n >= 3 && a.slice(-n) === seen.slice(-n);
};

const BANK_ALIASES: string[][] = [
  ["prathama", "prthma", "pupgb", "upgb", "upgbnk", "up gramin", "uttar pradesh gramin"],
  ["icici", "icicib", "icicit"],
  ["slice", "slicei", "slceit", "nesfb", "north east small finance"],
  ["hdfc", "hdfcbk", "hdfcba"],
  ["sbi", "sbiinb", "sbicrd", "sbiupi", "state bank"],
  ["axis", "axisbk", "axisb"],
  ["kotak", "kotakb"],
  ["idfc", "idfcfb"],
  ["yes bank", "yesbnk"],
  ["bob", "bobtxn", "baroda"],
  ["pnb", "pnbsms", "punjab national"],
  ["canara", "canbnk"],
  ["union bank", "unionb"],
  ["indusind", "indusb"],
  ["au bank", "aubank", "au small finance"],
  ["federal", "fedbnk"],
  ["rbl", "rblbnk"],
  ["amex", "american express"],
  ["onecard", "one card"],
  ["paytm", "paytmb", "paytm payments"],
  ["phonepe"],
  ["boi", "boiind", "bank of india"],
  ["indian bank", "indbnk", "idib"],
  ["central bank", "cbin", "centbk"],
  ["iob", "iobchn", "indian overseas"],
  ["uco", "ucobnk"],
  ["mahabk", "bank of maharashtra", "maharashtra bank"],
  ["psb", "psbank", "punjab & sind", "punjab and sind"],
  ["equitas", "equtas"],
  ["ujjivan", "ujjivn"],
  ["jana", "janabk", "jana small finance"],
  ["suryoday"],
  ["utkarsh"],
  ["esaf"],
  ["fincare"],
  ["capital small finance"],
  ["jupiter", "jupitr"],
  ["fi money", "fibank", "fi federal"],
  ["airtel payments", "airbnk", "airtel bank"],
  ["ippb", "ipbmsg", "india post payments"],
  ["fino", "finobk"],
  ["jio payments", "jiopay"],
  ["karnataka bank", "kblbnk", "ktkb"],
  ["south indian", "sibsms", "sib"],
  ["karur vysya", "kvb"],
  ["city union", "cubank", "cub"],
  ["dcb", "dcbank"],
  ["bandhan", "bandhn"],
  ["csb bank", "csb"],
  ["tamilnad mercantile", "tmb"],
  ["dhanlaxmi"],
  ["jk bank", "jammu"],
  ["karnataka gramin", "karnataka vikas grameena"],
  ["baroda up", "baroda rajasthan", "aryavart", "gramin bank", "gramin"],
];

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Alias groups mentioned in a piece of text. Short aliases need letter boundaries; longer ones may sit inside sender IDs like HDFCBK. */
function aliasGroups(text: string): Set<number> {
  const low = text.toLowerCase();
  const hits = new Set<number>();
  BANK_ALIASES.forEach((aliases, i) => {
    for (const a of aliases) {
      if (a.length < 3) continue;
      const hit =
        a.length <= 4 && !a.includes(" ")
          ? new RegExp("(?:^|[^a-z])" + escapeRe(a) + "(?:[^a-z]|$)").test(low)
          : low.includes(a);
      if (hit) {
        hits.add(i);
        break;
      }
    }
  });
  return hits;
}

function bankTokens(bankName: string): string[] {
  const low = bankName.toLowerCase().trim();
  const out = new Set<string>();
  for (const aliases of BANK_ALIASES) if (aliases.some((a) => low.includes(a))) aliases.forEach((a) => out.add(a));
  const core = low.replace(/\b(bank|ltd|limited|savings|credit|card|account|small|finance)\b/g, " ").replace(/\s+/g, " ").trim();
  if (core.length >= 3) out.add(core);
  if (low.length >= 3) out.add(low);
  return [...out];
}

const keywordsOf = (a: BankAccountRecord) =>
  a.match_keywords
    .split(",")
    .map((k) => k.trim().toLowerCase())
    .filter((k) => k.length >= 2);

const CC_WORD = /\b(?:credit\s*card|cc\b|card\s*(?:no\.?\s*)?(?:x+|\*+)?\d{3,4}|avl\.?\s*(?:credit\s*)?limit|available\s*(?:credit\s*)?limit|slice\s+card)/i;
const ACCT_WORD = /\b(?:a\/c|acct|account|savings|ac\s*no)\b/i;

function kindOf(segment: string): BankAccountType | null {
  if (/\bdebit\s*card\b/i.test(segment)) return "savings";
  const cc = segment.search(CC_WORD);
  const ac = segment.search(ACCT_WORD);
  if (cc >= 0 && (ac < 0 || cc < ac)) return "credit_card";
  if (ac >= 0) return "savings";
  return null;
}

/** The part of the SMS that describes the account the money moved on (before the payee). */
function sourceSegment(text: string): string {
  const cut = text.search(/;|\b(?:to|towards|at|from\s+(?!(?:your\s+)?(?:a\/c|acct|account|\w+\s+bank)))\s+(?!(?:your\s+)?(?:a\/c|acct|account|card|credit))/i);
  return cut > 10 ? text.slice(0, cut) : text;
}

/** Match an SMS to one of the user's configured bank accounts. */
export function matchBankAccount(
  sender: string,
  text: string,
  accounts: BankAccountRecord[],
): { primary: BankAccountRecord | null; otherMentioned: BankAccountRecord[] } {
  const active = accounts.filter((a) => a.is_active);
  if (!active.length) return { primary: null, otherMentioned: [] };

  const snd = sender.toLowerCase();
  const body = text.toLowerCase();
  const seg = sourceSegment(text);
  const segLow = seg.toLowerCase();
  const digits = extractLast4Digits(text);
  const firstDigits = digits[0];
  const kind = kindOf(seg) ?? kindOf(text);

  // Which bank sent this SMS? Sender ID first, then the part of the body that describes the source account.
  const senderGroups = aliasGroups(snd);
  const smsGroups = senderGroups.size ? senderGroups : aliasGroups(segLow);

  const scored = active.map((acc) => {
    const tokens = [...new Set([...bankTokens(acc.bank_name), ...keywordsOf(acc)])];
    const inSender = tokens.some((t) => snd.includes(t));
    const inSeg = tokens.some((t) => segLow.includes(t));
    const inBody = tokens.some((t) => body.includes(t));
    const digitHit = Boolean(firstDigits && sameDigits(acc.last4, firstDigits));
    const digitMiss = Boolean(firstDigits && acc.last4 && !digitHit);
    const named = inSender || inSeg || inBody;
    const accGroups = aliasGroups(acc.bank_name + " " + acc.match_keywords + " " + acc.name);
    const sameBank = [...accGroups].some((g) => smsGroups.has(g));
    // The SMS clearly comes from a known bank, and this account belongs to a different bank (or is a custom
    // bank that isn't named anywhere in the SMS): a coincidental last4 match must not claim it.
    const otherBank = smsGroups.size > 0 && !sameBank && (accGroups.size > 0 || !named);
    let score = 0;
    if (inSender) score += 40;
    if (inSeg) score += 30;
    else if (inBody) score += 15;
    if (digitHit && !otherBank) score += 100;
    if (sameBank && digitHit) score += 30;
    if (score > 0) {
      if (digitMiss) score -= 25;
      if (kind) {
        if (acc.account_type === kind) score += 20;
        else if (kind === "credit_card" || acc.account_type === "credit_card") score -= 20;
      }
      if (acc.account_type === "upi" && /\bupi\b/i.test(text)) score += 5;
    }
    return { acc, score, digitHit };
  });

  scored.sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (!top || top.score < 25) return { primary: null, otherMentioned: [] };

  const otherMentioned = active.filter((acc) => acc.id !== top.acc.id && digits.slice(1).some((d) => sameDigits(acc.last4, d)));
  return { primary: top.acc, otherMentioned };
}

// ───────── merchant ─────────

const STOP = String.raw`(?=\s+(?:on|via|using|from|ref|refno|ref\s*no|utr|avl|avail|bal|if|not\s+you|call|upi\s*ref|upi:|for\s+(?:rs|inr|₹)|with|dated|dt|is|has|was|thru|through|by|at\s+\d)\b|\s*[;,(]|\.\s|\.$|\.(?=[A-Za-z])|\s+-\s|$)`;

function cleanMerchant(raw: string): string {
  let s = squash(raw)
    .replace(/^(?:upi[\/\-:\s]*(?:p2[ma][\/\-])?(?:\d+[\/\-])?|vpa\s+|m\/s\.?\s+|mr\.?\s+|mrs\.?\s+|ms\.?\s+|to\s+|at\s+|towards\s+|from\s+|by\s+|for\s+)/i, "")
    .replace(/^(?:bil|neft|imps|rtgs|pos|ecom|vin|vsi|ips|mmt|inf)[\/\-*\s]+/i, "")
    .replace(/^(?:upi\s+)?(?:mandate|autopay|e-?mandate)\s+/i, "")
    .replace(/\s*-\s*(?:slice|ippb|(?:[a-z&.]+\s+){0,4}bank(?:\s+of\s+[a-z]+)?)\s*$/i, "");
  if (/^a\/c\b/i.test(s)) return s;
  if (s.includes("/")) {
    const parts = s.split("/").map((p) => p.trim()).filter(Boolean);
    s = parts.find((p) => /[a-z]{2}/i.test(p) && !/^(?:upi|p2[ma]|imps|neft|dr|cr|pay|payment)$/i.test(p) && !p.includes("@")) ?? parts.find((p) => p.includes("@")) ?? parts[0] ?? s;
  }
  s = s.replace(/[\s.,;:|\-\/]+$/g, "").replace(/^[\s.,;:|\-\/]+/g, "").trim();
  if (s.length > 80) s = s.slice(0, 80).trim();
  return s;
}

const NOT_MERCHANT = /^(?:your|the|you|a\/c|acct|account|ac|rs|inr|card|bank|credit|debit|date|time|upi|imps|neft|rtgs|transfer|trf|payment|txn|transaction|dispute|block|report|know|check|view|avoid|opt|mobile|call|sms|help|any|info|reversal|reversed|refund|cashback|salary|upi\s+reversal)\b/i;

function acceptable(s: string): boolean {
  if (s.length < 2 || !/[a-z]/i.test(s)) return false;
  if (NOT_MERCHANT.test(s)) return false;
  if (/^(?:x+|\*+)\d+/i.test(s)) return false;
  if (/^(?:mob(?:ile)?\s*(?:bk|banking)|ref(?:erence)?\s*(?:no|number)?\b|imps|neft)/i.test(s)) return false;
  if (/^(?:rs|inr|₹)\.?\s*\d/i.test(s)) return false;
  if (/\b(?:bank\s+)?(?:a\/c|acct|account|card)\s*(?:no\.?\s*)?(?:x+|\*+)?\d{3,4}/i.test(s)) return false;
  if (/^\d{1,2}[-/ ](?:\d{1,2}|[a-z]{3})[-/ ]\d{2,4}/i.test(s)) return false;
  return true;
}

const M = String.raw`([A-Za-z0-9&*._'\/@\- ]{2,80}?)`;
const P = (src: string) => new RegExp(src, "i");

const MERCHANT_PATTERNS: RegExp[] = [
  // ICICI savings: "...; ZOMATO credited. UPI:..."
  P(String.raw`;\s*` + M + String.raw`\s+credited\b`),
  // UPI/P2M/123456/ZOMATO, UPI/DR/123456/DMART or UPI-ZOMATO-...
  P(String.raw`\bupi[\/\-](?:p2[ma][\/\-]|[dc]r[\/\-])?(?:\d{6,}[\/\-])?` + M + STOP),
  // IMPS/436212345/LANDLORD, NEFT*..., RTGS/...
  P(String.raw`\b(?:imps|neft|rtgs)[\/\-*](?:[a-z]{1,4}[\/\-*])?(?:\d{5,}[\/\-*])?` + M + STOP),
  // Info: BIL*AMAZON / Info: UPI-... / InfoINF*NEFT*LANDLORD
  P(String.raw`\binfo\s*[:\-]?\s*` + M + STOP),
  // reversal from SWIGGY
  P(String.raw`\brevers(?:ed|al)\s+(?:of\s+)?(?:from|by)\s+` + M + STOP),
  // ICICI card: "on 28-Dec-26 on AMAZON."
  P(String.raw`\bon\s+\d{1,2}[-\/ ][a-z0-9]{2,3}[-\/ ]\d{2,4}\s+on\s+` + M + STOP),
  // Refund of Rs 399 from AMAZON
  P(String.raw`\b(?:refund(?:ed)?|cash\s*back|revers(?:ed|al)|credited|received)\b.{0,80}?\b(?:from|by)\s+(?!(?:rs|inr)\b)` + M + STOP),
  // to ZOMATO / trf to ZOMATO / towards
  P(String.raw`\b(?:trf\s+to|transferred\s+to|paid\s+to|sent\s+to|to\s+vpa|to|towards)\s+` + M + STOP),
  // at ZOMATO
  P(String.raw`\bat\s+` + M + STOP),
  // Axis card: "... 28-12-26 12:10:22 IST MYNTRA Avl Lmt ..."
  P(String.raw`\b\d{1,2}:\d{2}(?::\d{2})?\s*(?:ist)?\s+` + M + String.raw`(?=\s+(?:avl|avail|bal|not\s+you|if)\b|\.|$)`),
  // VPA foo@okicici
  P(String.raw`\b(?:vpa|upi\s*id)\s*[:\-]?\s*([A-Za-z0-9._-]+@[A-Za-z0-9.]+)`),
  // for ZOMATO
  P(String.raw`\bfor\s+` + M + STOP),
];

/** Merchant / payee from common Indian bank SMS templates. */
export function extractMerchant(text: string): { merchant: string; rawMerchant: string | null } {
  const body = squash(text).split(/\b(?:if\s+not|not\s+you|call\s+\d|sms\s+block|to\s+dispute|for\s+dispute|report\s+(?:it|fraud)|click\s+here|dial\s+\d)/i)[0];
  for (const re of MERCHANT_PATTERNS) {
    const g = new RegExp(re.source, "gi");
    let m: RegExpExecArray | null;
    while ((m = g.exec(body))) {
      const raw = m[1].trim();
      const cleaned = cleanMerchant(raw);
      if (acceptable(cleaned)) return { merchant: cleaned, rawMerchant: raw };
      g.lastIndex = m.index + 1;
    }
  }
  const vpa = body.match(/\b([A-Za-z0-9._-]{2,}@[A-Za-z]{2,})\b/);
  if (vpa) return { merchant: vpa[1], rawMerchant: vpa[1] };
  return { merchant: "Unknown merchant", rawMerchant: null };
}

function isUnclearMerchant(merchant: string): boolean {
  const m = merchant.trim();
  if (!m || /^unknown\s+merchant$/i.test(m)) return true;
  if (/^[\d\s-]+$/.test(m)) return true;
  if (/^[a-z0-9._-]+@[a-z0-9.-]+$/i.test(m)) return true;
  if (/^(?:upi|neft|imps|rtgs|atm|pos|cash|transfer|payment|bill|merchant|misc|others?|na|n\/a|paytmqr\w*|bharatpe\w*|q\d+)$/i.test(m)) return true;
  return m.length <= 2;
}

function inferPaymentMethod(text: string, account: BankAccountRecord | null): PersonalMethod {
  if (account?.account_type === "credit_card") return "card";
  if (account?.account_type === "wallet") return "wallet";
  if (/\bupi\b|\bvpa\b|[a-z0-9]@[a-z]{2,}|^sent\s+(?:rs|inr)/i.test(text)) return "upi";
  if (/\batm\b|\bcash\s+withdraw/i.test(text)) return "cash";
  if (/\b(?:credit\s*card|debit\s*card|card|pos|ecom)\b/i.test(text)) return "card";
  if (/\b(?:neft|imps|rtgs|net\s*banking|inb)\b/i.test(text)) return "netbanking";
  if (/\bwallet\b/i.test(text)) return "wallet";
  if (account?.account_type === "upi") return "upi";
  return "other";
}

// ───────── categories ─────────

const CATEGORY_ID_BY_NAME = new Map<string, number>();
for (const p of CATEGORY_CATALOG) {
  CATEGORY_ID_BY_NAME.set(p.name.toLowerCase(), p.id);
  for (const c of p.children) CATEGORY_ID_BY_NAME.set(c.name.toLowerCase(), c.id);
}

/** [Splitly category name, keyword pattern]. First match wins, so specific rules come first. */
const RULES: [string, RegExp][] = [
  ["Credit card bill", /\b(?:cred(?:\s*club|\.club)?|dreamplug|credit\s*card\s*bill|cc\s*bill|card\s*bill)\b/i],
  ["Quick commerce", /\b(?:blinkit|grofers|zepto|instamart|bb\s*now|dunzo|flipkart\s*minutes|amazon\s*now)\b/i],
  ["Food delivery", /\b(?:zomato|swiggy|eatsure|box8|faasos|magicpin)\b/i],
  ["Milk & dairy", /\b(?:country\s*delight|milkbasket|amul|mother\s*dairy|dairy)\b/i],
  ["Meat, fish & eggs", /\b(?:licious|fresh\s*to\s*home|meatigo|chicken|mutton)\b/i],
  ["Vegetables & fruits", /\b(?:sabzi|vegetable|fruits?|mandi)\b/i],
  ["Groceries", /\b(?:d\s*-?mart|reliance\s*(?:fresh|smart|retail)|smart\s*bazaar|more\s*(?:retail|supermarket)|big\s*basket|nature'?s\s*basket|spencer'?s?|star\s*bazaar|kirana|supermarket|super\s*market|grocery|groceries|provision|general\s*store|vishal\s*mega|jiomart|mart)\b/i],
  ["Ice cream & desserts", /\b(?:ice\s*cream|baskin|naturals\s*ice|kwality|dessert)\b/i],
  ["Bakery & sweets", /\b(?:bakery|bakers|sweets?|mithai|cake|theobroma)\b/i],
  ["Coffee & snacks", /\b(?:starbucks|blue\s*tokai|third\s*wave|coffee\s*day|ccd|chaayos|chai\s*point|chai|tea|tim\s*hortons|costa|coffee|snacks?)\b/i],
  ["Drinks", /\b(?:liquor|wine|beer|brewery|juice)\b/i],
  ["Dining out", /\b(?:restaurant|restro|cafe|café|bistro|barbeque|barbecue|haldiram'?s?|bikaner(?:vala)?|domino'?s|pizza|mcdonald'?s?|kfc|burger|subway|wow\s*momo|dhaba|dining|kitchen|biryani|food|foods|eatery|canteen|tandoor)\b/i],
  ["FASTag recharge", /\b(?:fastag|ihmcl)\b/i],
  ["Fuel", /\b(?:indian\s*oil|iocl|bharat\s*petroleum|bpcl|hpcl|hindustan\s*petroleum|shell|nayara|jio-?bp|petrol|diesel|fuel|cng|filling\s*station|petroleum|service\s*station)\b/i],
  ["Parking & tolls", /\b(?:parking|park\+|toll|nhai)/i],
  ["Service & repairs", /\b(?:tata\s*motors|maruti|hyundai|gomechanic|car\s*service|tyres?|puncture|garage|motors)\b/i],
  ["Cabs & rides", /\b(?:uber|ola|olacabs|rapido|blusmart|meru|namma\s*yatri|indrive|cab|taxi)\b/i],
  ["Auto & metro", /\b(?:dmrc|metro|bmtc|auto\s*rickshaw)\b/i],
  ["Flights", /\b(?:indigo|interglobe|air\s*india|akasa|vistara|spicejet|airlines?|airways)\b/i],
  ["Trains & buses", /\b(?:irctc|redbus|abhibus|zingbus|confirmtkt|railway|ixigo)\b/i],
  ["Hotels", /\b(?:oyo|agoda|booking\.com|marriott|treebo|fabhotel|hotel|resort|makemytrip|goibibo|cleartrip|easemytrip|yatra)\b/i],
  ["Hostels & homestays", /\b(?:airbnb|zostel|hostel|homestay)\b/i],
  ["Electricity", /\b(?:bescom|tata\s*power|adani\s*electricity|bses|dhbvn|uhbvn|uppcl|msedcl|mahadiscom|electricity|vidyut|power\s*bill|torrent\s*power)\b/i],
  ["Broadband & Wi-Fi", /\b(?:act\s*fibernet|xstream|jio\s*fib(?:er|re)|hathway|excitel|broadband|fibernet|wifi)\b/i],
  ["DTH & cable TV", /\b(?:tata\s*play|tata\s*sky|dish\s*tv|d2h|dth)\b/i],
  ["OTT & streaming", /\b(?:netflix|prime\s*video|amazon\s*prime|hotstar|jiohotstar|sony\s*liv|zee5|youtube)\b/i],
  ["Mobile recharge", /\b(?:jio|airtel|vodafone|vi\s+recharge|bsnl|recharge|prepaid|postpaid)\b/i],
  ["LPG cylinder", /\b(?:indane|hp\s*gas|bharat\s*gas|lpg)\b/i],
  ["Piped gas", /\b(?:igl|mgl|adani\s*gas|piped\s*gas)\b/i],
  ["Water bill", /\b(?:jal\s*board|water\s*bill|water\s*supply)\b/i],
  ["Music & podcasts", /\b(?:spotify|apple\s*music|gaana|jiosaavn|audible)\b/i],
  ["Cloud & software", /\b(?:apple\.com|google\s*one|icloud|openai|chatgpt|claude|anthropic|cursor|github|vercel|canva|notion|figma|microsoft|adobe)\b/i],
  ["Apps & in-app purchases", /\b(?:google\s*play|app\s*store|play\s*store)\b/i],
  ["Medicines & pharmacy", /\b(?:1mg|pharmeasy|netmeds|apollo\s*pharmacy|zeelab|medplus|pharmacy|chemist|medicals?|medicos?|dawaa)\b/i],
  ["Lab tests & diagnostics", /\b(?:lal\s*path|thyrocare|metropolis|healthians|orange\s*health|diagnostics?|pathology)\b/i],
  ["Hospital & surgery", /\b(?:hospital|fortis|medanta|manipal|nursing\s*home)\b/i],
  ["Doctor & consultation", /\b(?:practo|clinic|doctor)\b/i],
  ["Gym & fitness", /\b(?:cult\.?\s*fit|curefit|gold'?s\s*gym|anytime\s*fitness|gym|fitness)\b/i],
  ["Supplements & nutrition", /\b(?:muscleblaze|healthkart|myprotein|nutrabay|whey)\b/i],
  ["Eye care & glasses", /\b(?:lenskart|optical|titan\s*eye)\b/i],
  ["Movies & events", /\b(?:bookmyshow|pvr|inox|cinepolis|district|paytm\s*insider|cinema|movie)\b/i],
  ["Games", /\b(?:steam|playstation|xbox|epic\s*games|nintendo)\b/i],
  ["Turf & court booking", /\b(?:playo|hudle|turf|badminton|pickleball)\b/i],
  ["Clothes", /\b(?:myntra|zara|h&m|uniqlo|westside|zudio|pantaloons|max\s*fashion|snitch|souled\s*store|trends|fashion|apparel|garments?)\b/i],
  ["Footwear", /\b(?:nike|adidas|puma|skechers|bata|campus|footwear)\b/i],
  ["Electronics & gadgets", /\b(?:croma|reliance\s*digital|vijay\s*sales|apple\s*store|oneplus|samsung|electronics)\b/i],
  ["Sports gear", /\b(?:decathlon|yonex)\b/i],
  ["Cosmetics & skincare", /\b(?:nykaa|purplle|sephora|cosmetics?)\b/i],
  ["Online shopping", /\b(?:amazon|flipkart|meesho|ajio|tata\s*cliq|snapdeal)\b/i],
  ["Furniture", /\b(?:ikea|pepperfry|urban\s*ladder|furniture)\b/i],
  ["Salon & haircut", /\b(?:salon|saloon|barber|haircut|geetanjali)\b/i],
  ["Home repairs & plumber", /\b(?:urban\s*company|urbanclap|plumber|electrician)\b/i],
  ["Rent", /\b(?:rent|nobroker|housing\.com)\b/i],
  ["Laundry & ironing", /\b(?:laundry|dry\s*clean)\b/i],
  ["Health insurance", /\b(?:policybazaar|star\s*health|niva\s*bupa|care\s*health)\b/i],
  ["Vehicle insurance", /\b(?:acko|digit\s*insurance|go\s*digit)\b/i],
  ["Life & term insurance", /\b(?:lic|life\s*insurance)\b/i],
  ["Insurance & taxes", /\b(?:insurance|ergo|lombard)\b/i],
  ["Income tax", /\b(?:income\s*tax|cbdt)\b/i],
  ["Personal loan EMI", /\b(?:emi|bajaj\s*fin(?:ance|serv)?|loan)\b/i],
  ["Bank & card fees", /\b(?:annual\s*fee|sms\s*charges|bank\s*charges|service\s*charge)\b/i],
  ["Online courses", /\b(?:udemy|coursera|unacademy|byju'?s)\b/i],
  ["Books & stationery", /\b(?:stationery|book\s*store|crossword)\b/i],
  ["Donations & charity", /\b(?:donation|charity|foundation|ngo)\b/i],
  ["Temple & religious", /\b(?:temple|mandir)\b/i],
  ["Printing & courier", /\b(?:courier|dtdc|blue\s*dart|india\s*post|xerox)\b/i],
];

export const CATEGORY_RULES: [number, RegExp][] = RULES.map(([name, re]) => {
  const id = CATEGORY_ID_BY_NAME.get(name.toLowerCase());
  if (!id) throw new Error("Unknown Splitly category: " + name);
  return [id, re];
});

export function autoCategorizeMerchant(merchant: string, text: string, txnType: SmsTxnType): number {
  if (txnType === "self_transfer") return CC_BILL_RE.test(text) || /\bcred\b/i.test(merchant) ? CATEGORY_ID_BY_NAME.get("credit card bill")! : GENERAL_CATEGORY_ID;
  const known = !/^unknown\s+merchant$/i.test(merchant);
  const hay = known ? merchant : text.split(BALANCE_RE)[0];
  for (const [id, re] of CATEGORY_RULES) if (re.test(hay)) return id;
  return GENERAL_CATEGORY_ID;
}

/** Resolve a catalog id against the categories actually present in the database. */
export function resolveCategoryId(id: number, available: { id: number; name: string }[]): number {
  if (available.some((c) => c.id === id)) return id;
  for (const [name, cid] of CATEGORY_ID_BY_NAME) {
    if (cid === id) {
      const hit = available.find((c) => c.name.toLowerCase() === name);
      if (hit) return hit.id;
    }
  }
  return GENERAL_CATEGORY_ID;
}

// ───────── main ─────────

function directionOf(text: string): SmsDirection | null {
  const d = text.search(DEBIT_RE);
  const c = text.search(CREDIT_RE);
  if (d < 0 && c < 0) return null;
  if (d < 0) return "credit";
  if (c < 0) return "debit";
  return d <= c ? "debit" : "credit";
}

export function parseBankSms(payload: SmsPayload, accounts: BankAccountRecord[], userId: number, now: Date = new Date()): ParsedSmsResult {
  const sender = (payload.sender ?? "").trim();
  const text = squash(payload.text ?? "");
  const { istDate: dateIST, receivedAtIso } = parseSmsReceivedAt(payload.received_at, now);
  const dedupeHash = computeDedupeHash(userId, sender, text, dateIST);
  const ignore = (reason: string, creditHint?: CreditHint): ParsedSmsResult => ({
    kind: "ignored",
    reason,
    dedupeHash,
    receivedAtIso,
    istDate: dateIST,
    ...(creditHint ? { creditHint } : {}),
  });

  if (text.length < 10) return ignore("too_short");
  const core = text.replace(SAFETY_FOOTER_RE, " ");
  if (OTP_RE.test(core)) return ignore("otp");
  if (REQUEST_RE.test(core)) return ignore("payment_request");
  if (REMINDER_RE.test(core)) return ignore("payment_reminder");

  // "debited ... Get up to 10% cashback" is a spend with a promo footer, not a refund.
  const isRefund = REFUND_RE.test(core) && !(CASHBACK_OFFER_RE.test(core) && !/\b(?:refund(?:ed)?|revers(?:ed|al)|charge\s*back)\b/i.test(core));
  if (FAILED_RE.test(core) && !isRefund) return ignore("failed_or_declined");

  const direction = directionOf(core);
  if (PENDING_RE.test(core) && !FAILED_RE.test(core)) return ignore("pending");
  const promo = PROMO_RE.test(core) || CASHBACK_OFFER_RE.test(core);
  if (promo && !(direction && STRONG_TXN_RE.test(core))) return ignore("promotional");
  if (!direction && !isRefund) return ignore(BALANCE_RE.test(core) || /\bbalance\b/i.test(core) ? "balance_alert" : "no_transaction_verb");

  const amountCents = extractAmountCents(core);
  if (!amountCents) return ignore("no_amount");

  const { primary, otherMentioned } = matchBankAccount(sender, core, accounts);
  const { merchant, rawMerchant } = extractMerchant(core);
  const cardPaymentIn = /\bpayment\b.{0,40}?\b(?:received|credited)\b|\breceived\s+(?:a\s+)?payment\b/i.test(core) && !/\bdebited\b/i.test(core);
  const dir: SmsDirection = isRefund || cardPaymentIn ? "credit" : (direction ?? "debit");

  let txnType: SmsTxnType;
  let selfTransferReason: string | undefined;

  const merchantIsOwnBank =
    primary !== null &&
    !isRefund &&
    /\b(?:bank|card|slice|savings)\b/i.test(merchant) &&
    accounts.some(
      (a) =>
        a.is_active &&
        a.id !== primary.id &&
        a.bank_name.toLowerCase() !== primary.bank_name.toLowerCase() &&
        bankTokens(a.bank_name).some((t) => merchant.toLowerCase().includes(t)),
    );

  if (!isRefund && SELF_TRANSFER_RE.test(core)) {
    txnType = "self_transfer";
    selfTransferReason = "explicit_self_transfer";
  } else if (!isRefund && (CC_BILL_RE.test(core) || /^cred\b/i.test(merchant) || (/\bbbps\b/i.test(core) && /\b(?:credit\s*)?card\b/i.test(core)))) {
    txnType = "self_transfer";
    selfTransferReason = "credit_card_bill_payment";
  } else if (!isRefund && dir === "credit" && primary?.account_type === "credit_card" && /\bpayment\b/i.test(core)) {
    txnType = "self_transfer";
    selfTransferReason = "credit_card_bill_payment";
  } else if (!isRefund && otherMentioned.length > 0) {
    txnType = "self_transfer";
    selfTransferReason = "mentions_own_account:" + otherMentioned[0].name;
  } else if (merchantIsOwnBank) {
    txnType = "self_transfer";
    selfTransferReason = "mentions_own_bank";
  } else if (isRefund) {
    txnType = "refund";
  } else if (dir === "debit") {
    txnType = "spend";
  } else {
    return ignore("incoming_credit", {
      amountCents,
      bankAccountId: primary?.id ?? null,
      bankAccountName: primary?.name ?? null,
      merchant,
    });
  }

  const reviewReasons: string[] = [];
  if (txnType === "spend" && amountCents >= LARGE_SPEND_THRESHOLD_CENTS) reviewReasons.push("large_amount");
  if (txnType === "spend" && isUnclearMerchant(merchant)) reviewReasons.push("unclear_merchant");

  const displayMerchant =
    txnType === "refund" && merchant === "Unknown merchant"
      ? /cash\s*back/i.test(core) ? "Cashback" : "Refund"
      : txnType === "self_transfer" && merchant === "Unknown merchant"
      ? selfTransferReason === "credit_card_bill_payment"
        ? "Credit card bill payment"
        : "Self transfer"
      : merchant;

  return {
    kind: "transaction",
    txnType,
    direction: dir,
    amountCents,
    currency: "INR",
    merchant: displayMerchant,
    rawMerchant,
    istDate: dateIST,
    receivedAtIso,
    bankAccountId: primary?.id ?? null,
    bankAccountName: primary?.name ?? null,
    paymentMethod: inferPaymentMethod(core, primary),
    categoryId: autoCategorizeMerchant(merchant, core, txnType),
    needsReview: reviewReasons.length > 0,
    reviewReasons,
    dedupeHash,
    ...(selfTransferReason ? { selfTransferReason } : {}),
  };
}
