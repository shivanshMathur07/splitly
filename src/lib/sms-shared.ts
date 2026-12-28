// Client-safe constants and types for SMS spend tracking (no database imports).

export type BankAccountType = "savings" | "credit_card" | "upi" | "wallet";
export type SmsTxnType = "spend" | "refund" | "self_transfer";

export const ACCOUNT_TYPES: { value: BankAccountType; label: string }[] = [
  { value: "savings", label: "Savings account" },
  { value: "credit_card", label: "Credit card" },
  { value: "upi", label: "UPI" },
  { value: "wallet", label: "Wallet" },
];

export const TXN_TYPES: { value: SmsTxnType; label: string }[] = [
  { value: "spend", label: "Spend" },
  { value: "refund", label: "Refund / cashback" },
  { value: "self_transfer", label: "Self-transfer" },
];

export interface BankAccountRecord {
  id: number;
  name: string;
  bank_name: string;
  account_type: BankAccountType;
  last4: string | null;
  match_keywords: string;
  is_active: boolean;
}

export interface BankAccountPreset {
  name: string;
  bank_name: string;
  account_type: BankAccountType;
  match_keywords: string;
}

export const BANK_ACCOUNT_PRESETS: BankAccountPreset[] = [
  { name: "Prathama Bank Savings", bank_name: "Prathama Bank", account_type: "savings", match_keywords: "prathama,pupgb,upgb,up gramin" },
  { name: "ICICI Bank Savings", bank_name: "ICICI Bank", account_type: "savings", match_keywords: "icici" },
  { name: "ICICI Credit Card", bank_name: "ICICI Bank", account_type: "credit_card", match_keywords: "icici" },
  { name: "Slice Bank Savings", bank_name: "Slice Bank", account_type: "savings", match_keywords: "slice,nesfb" },
  { name: "Slice Credit Card", bank_name: "Slice Bank", account_type: "credit_card", match_keywords: "slice" },
];

export const SAMPLE_TEST_SMS = [
  {
    label: "ICICI Credit Card · Swiggy",
    sender: "VM-ICICIT",
    text: "INR 485.00 spent using ICICI Bank Card XX4321 on 28-Dec-26 on SWIGGY. Avl Limit: INR 95,000.00. If not you, call 1800 2662/SMS BLOCK 4321 to 9215676766.",
  },
  {
    label: "ICICI Savings · UPI",
    sender: "AX-ICICIT",
    text: "ICICI Bank Acct XX1122 debited for Rs 250.00 on 28-Dec-26; ZOMATO credited. UPI:536212345678. Call 18002662 for dispute. SMS BLOCK 1122 to 9215676766.",
  },
  {
    label: "Prathama Bank · UPI",
    sender: "AD-PUPGBS",
    text: "Your A/c XX8812 debited by Rs. 500.00 on 28-12-26 by UPI/536298765432/INDIAN OIL PETROL PUMP. Avl Bal: Rs 18,400.00.",
  },
  {
    label: "Slice Credit Card · Uber",
    sender: "JD-SLICEI",
    text: "Rs. 320.00 spent on your slice credit card xx9900 at UBER on 28-Dec-26 (UPI Ref: 536211112222). If not you, call 080-4832-9999 - slice",
  },
  {
    label: "Slice Savings · UPI",
    sender: "JD-SLICEI",
    text: "Rs. 199.00 sent from a/c xx7744 on 28-Dec-26 to BLINKIT (UPI Ref: 536233334444). If not you, call 08048329999 - slice",
  },
  {
    label: "Credit card bill (self-transfer)",
    sender: "AX-ICICIT",
    text: "ICICI Bank Acct XX1122 debited for Rs 12,500.00 on 28-Dec-26; CRED Club credited. UPI:536255556666. Call 18002662 for dispute.",
  },
  {
    label: "Refund",
    sender: "VM-ICICIT",
    text: "Refund of INR 399.00 from AMAZON has been credited to your ICICI Bank Credit Card XX4321 on 28-Dec-26.",
  },
  {
    label: "OTP (ignored)",
    sender: "VM-ICICIB",
    text: "482910 is the OTP for transaction of INR 1,200.00 at Amazon. Do not share this OTP with anyone.",
  },
] as const;

export const MACRODROID_REGEX =
  "(?i)(debited|debit|spent|paid|withdrawn|withdrawal|credited|refund|reversed|reversal|cashback|sent|transferred|deducted|charged|purchase|used at|used for|txn|transaction|trf|\\bdr\\b|\\bcr\\b|auto-?debited)";
export const MACRODROID_BODY = '{"sender":"{sms_number}","text":"{sms_message}","received_at":"{hour}:{minute}"}';
