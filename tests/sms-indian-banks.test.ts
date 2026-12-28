import { describe, expect, it } from "vitest";
import { extractLast4Digits, parseBankSms, type BankAccountRecord } from "../src/lib/sms-parser";
import { MACRODROID_REGEX } from "../src/lib/sms-shared";

const NOW = new Date("2026-12-28T10:00:00.000Z");

const ACCOUNTS: BankAccountRecord[] = [
  { id: 1, name: "Prathama Bank Savings", bank_name: "Prathama Bank", account_type: "savings", last4: "8812", match_keywords: "prathama,pupgb,pgb", is_active: true },
  { id: 2, name: "ICICI Bank Savings", bank_name: "ICICI Bank", account_type: "savings", last4: "1122", match_keywords: "icicib,icici acct", is_active: true },
  { id: 3, name: "ICICI Credit Card", bank_name: "ICICI Bank", account_type: "credit_card", last4: "4321", match_keywords: "icici bank card,icici credit card", is_active: true },
  { id: 4, name: "Slice Bank Savings", bank_name: "Slice Bank", account_type: "savings", last4: "8033", match_keywords: "slice,nesfb,slice upi", is_active: true },
  { id: 5, name: "Slice Credit Card", bank_name: "Slice Bank", account_type: "credit_card", last4: "9900", match_keywords: "slice card,slice credit card", is_active: true },
  { id: 6, name: "HDFC Savings", bank_name: "HDFC Bank", account_type: "savings", last4: "1234", match_keywords: "hdfc", is_active: true },
  { id: 7, name: "SBI Savings", bank_name: "SBI", account_type: "savings", last4: "1234", match_keywords: "sbi", is_active: true },
  { id: 8, name: "SBI Credit Card", bank_name: "SBI", account_type: "credit_card", last4: "5678", match_keywords: "sbi", is_active: true },
  { id: 9, name: "Saraswat Coop", bank_name: "Saraswat Cooperative Bank", account_type: "savings", last4: "2468", match_keywords: "saraswat", is_active: true },
  { id: 10, name: "Axis Credit Card", bank_name: "Axis Bank", account_type: "credit_card", last4: "1111", match_keywords: "axis", is_active: true },
  { id: 11, name: "Kotak Savings", bank_name: "Kotak Bank", account_type: "savings", last4: "5678", match_keywords: "kotak", is_active: true },
];

/** MacroDroid evaluates the trigger with Java's regex engine; JS accepts the same syntax for this pattern. */
const macro = new RegExp(MACRODROID_REGEX.slice(4), "i");

type Row = {
  bank: string;
  sender: string;
  text: string;
  type: "spend" | "refund" | "self_transfer";
  amount: number;
  merchant?: string;
  account?: number | null;
  method?: string;
};

const MATRIX: Row[] = [
  {
    bank: "Slice savings (reported miss)",
    sender: "JD-SLICEI",
    text: "Rs. 600 sent from a/c xx8033 on 28-Dec-26 to RIHANA (UPI Ref: 477566851744). Not you? Call 08048329999 - slice",
    type: "spend",
    amount: 60000,
    merchant: "RIHANA",
    account: 4,
    method: "upi",
  },
  {
    bank: "HDFC multiline UPI",
    sender: "VM-HDFCBK",
    text: "Sent Rs.250.00\nFrom HDFC Bank A/C *1234\nTo SWIGGY\nOn 28/12/26\nRef 536212345678",
    type: "spend",
    amount: 25000,
    merchant: "SWIGGY",
    account: 6,
    method: "upi",
  },
  {
    bank: "HDFC credit card",
    sender: "VM-HDFCBK",
    text: "Alert: You've spent Rs.1200 on HDFC Bank Card xx4321 at AMAZON on 2026-12-28",
    type: "spend",
    amount: 120000,
    merchant: "AMAZON",
  },
  {
    bank: "ICICI savings UPI",
    sender: "AX-ICICIT",
    text: "ICICI Bank Acct XX1122 debited for Rs 250.00 on 28-Dec-26; ZOMATO credited. UPI:536212345678.",
    type: "spend",
    amount: 25000,
    merchant: "ZOMATO",
    account: 2,
  },
  {
    bank: "ICICI credit card",
    sender: "VM-ICICIT",
    text: "INR 1,499.00 spent using ICICI Bank Card XX9900 on 28-Dec-26 on UBER.",
    type: "spend",
    amount: 149900,
    merchant: "UBER",
  },
  {
    bank: "SBI bare amount",
    sender: "VK-SBIINB",
    text: "Dear UPI user A/C X1234 debited by 450.0 on date 28Dec26 trf to RAPIDO Refno 536299887766.",
    type: "spend",
    amount: 45000,
    merchant: "RAPIDO",
    account: 7,
  },
  {
    bank: "SBI credit card",
    sender: "JD-SBICRD",
    text: "Rs.2,500.00 spent on your SBI Credit Card ending 5678 at FLIPKART on 28/12/26.",
    type: "spend",
    amount: 250000,
    merchant: "FLIPKART",
    account: 8,
  },
  {
    bank: "Axis card",
    sender: "AX-AXISBK",
    text: "Spent INR 899 Axis Bank Card no. XX1111 28-12-26 12:10:22 IST MYNTRA Avl Lmt INR 45000",
    type: "spend",
    amount: 89900,
    merchant: "MYNTRA",
    account: 10,
  },
  {
    bank: "Axis UPI",
    sender: "VM-AXISBK",
    text: "INR 1500.00 was debited from your A/c no. XX9876 on 28-12-2026. UPI/P2A/536212345678/RAHUL SHARMA",
    type: "spend",
    amount: 150000,
    merchant: "RAHUL SHARMA",
  },
  {
    bank: "Kotak UPI (last4 shared with SBI card)",
    sender: "VK-KOTAKB",
    text: "Sent Rs.150.00 from Kotak Bank AC X5678 to BLINKIT on 28-12-26.UPI Ref 536212345678.",
    type: "spend",
    amount: 15000,
    merchant: "BLINKIT",
    account: 11,
  },
  {
    bank: "IDFC First",
    sender: "VM-IDFCFB",
    text: "Your IDFC FIRST Bank A/c XX3344 debited by INR 1,000.00 on 28/12/2026 towards UPI/536212345678/ZEPTO. Avl Bal INR 20,000.00",
    type: "spend",
    amount: 100000,
    merchant: "ZEPTO",
  },
  {
    bank: "IndusInd",
    sender: "VM-INDUSB",
    text: "INR 2,000.00 debited from IndusInd Bank A/c XX5566 on 28-12-2026 towards UPI/536212345678/BIGBASKET. Avl Bal INR 10,000.00",
    type: "spend",
    amount: 200000,
    merchant: "BIGBASKET",
  },
  {
    bank: "Yes Bank card",
    sender: "VM-YESBNK",
    text: "INR 640.00 spent on YES BANK Card X7788 at SWIGGY on 28-12-2026. Avl Limit INR 50,000",
    type: "spend",
    amount: 64000,
    merchant: "SWIGGY",
  },
  {
    bank: "Federal Bank",
    sender: "VM-FEDBNK",
    text: "Rs 275.00 debited from your Federal Bank A/c XX8899 on 28Dec26 via UPI to ZOMATO. Ref 536212345678",
    type: "spend",
    amount: 27500,
    merchant: "ZOMATO",
  },
  {
    bank: "RBL credit card",
    sender: "VM-RBLBNK",
    text: "INR 1,100.00 spent on RBL Bank Credit Card XX2233 at AMAZON on 28-12-26",
    type: "spend",
    amount: 110000,
    merchant: "AMAZON",
  },
  {
    bank: "Amex",
    sender: "AX-AMEXIN",
    text: "INR 3,200.00 spent on your AMEX card ending 1005 at TAJ HOTEL on 28 December 2026",
    type: "spend",
    amount: 320000,
    merchant: "TAJ HOTEL",
  },
  {
    bank: "OneCard",
    sender: "VM-ONECRD",
    text: "Rs. 799 spent on your OneCard XX6543 at NETFLIX on 28-12-2026",
    type: "spend",
    amount: 79900,
    merchant: "NETFLIX",
  },
  {
    bank: "Prathama UP Gramin Bank",
    sender: "AD-PUPGBS",
    text: "Your A/c XXXXX8812 debited by Rs. 500.00 on 28-12-26 by UPI/536298765432/INDIAN OIL PETROL PUMP.",
    type: "spend",
    amount: 50000,
    merchant: "INDIAN OIL PETROL PUMP",
    account: 1,
  },
  {
    bank: "Prathama Dr Rs.",
    sender: "AD-PUPGBS",
    text: "A/c XX8812 Dr Rs.350.00 on 28-12-26 via UPI to RAMESH KUMAR. Avl Bal Rs.12,400",
    type: "spend",
    amount: 35000,
    merchant: "RAMESH KUMAR",
    account: 1,
  },
  {
    bank: "Prathama IMPS (last4 collides with ICICI card)",
    sender: "AD-PUPGBS",
    text: "Rs.1,200.00 debited from A/c no. XXXXXX4321 on 28-12-2026 by IMPS/436212345/LANDLORD.",
    type: "spend",
    amount: 120000,
    merchant: "LANDLORD",
    account: 1,
  },
  {
    bank: "Cooperative bank Dr Rs.",
    sender: "AD-SARASW",
    text: "A/c XX2468 Dr Rs.350.00 on 28-12-26 via UPI to RAMESH KUMAR. Avl Bal Rs.12,400",
    type: "spend",
    amount: 35000,
    merchant: "RAMESH KUMAR",
    account: 9,
  },
  {
    bank: "PNB UPI/DR",
    sender: "VM-PNBSMS",
    text: "A/c XX4321 debited with Rs.750.00 on 28-12-26 thru UPI/DR/4362112233/DMART.",
    type: "spend",
    amount: 75000,
    merchant: "DMART",
    account: null,
  },
  {
    bank: "Bank of Baroda",
    sender: "VM-BOBTXN",
    text: "Rs.450.00 debited from A/c ...6789 and credited to VPA swiggy@icici on 28-12-26. Ref:536212345678",
    type: "spend",
    amount: 45000,
    account: null,
  },
  {
    bank: "Canara",
    sender: "VM-CANBNK",
    text: "An amount of INR 560.00 has been DEBITED to your account XXX456 on 28/12/2026. Avl Bal INR 4,000.00",
    type: "spend",
    amount: 56000,
  },
  {
    bank: "Union Bank",
    sender: "VM-UNIONB",
    text: "A/c *XX1234 Debited for Rs:200.00 on 28-12-2026 11:20:33 by Mob Bk ref no 536212345678 Avl Bal Rs:5000.00",
    type: "spend",
    amount: 20000,
    account: null,
  },
  {
    bank: "Bank of India",
    sender: "VM-BOIIND",
    text: "Rs. 300.00 debited from your account XXXXX1234 on 28-12-2026. Info: UPI/536212345678/BLINKIT",
    type: "spend",
    amount: 30000,
    merchant: "BLINKIT",
    account: null,
  },
  {
    bank: "Indian Bank",
    sender: "VM-INDBNK",
    text: "Your a/c no. XXXXXXX1234 is debited for Rs.150.00 on 28-12-26 and credited to merchant@upi (UPI Ref no 536212345678)",
    type: "spend",
    amount: 15000,
    account: null,
  },
  {
    bank: "AU Small Finance",
    sender: "JM-AUBANK",
    text: "Rs.320.00 deducted from your AU Bank A/c XX9012 for UPI txn to ZEPTO.",
    type: "spend",
    amount: 32000,
    merchant: "ZEPTO",
  },
  {
    bank: "Equitas",
    sender: "VM-EQUTAS",
    text: "INR 420.00 debited from Equitas A/c XX1357 on 28-12-26 for UPI txn to RAPIDO",
    type: "spend",
    amount: 42000,
    merchant: "RAPIDO",
  },
  {
    bank: "Ujjivan (last4 collides with custom coop)",
    sender: "VM-UJJIVN",
    text: "Rs. 180.00 debited from Ujjivan SFB A/c XX2468 on 28-12-26 to SWIGGY UPI Ref 536212345678",
    type: "spend",
    amount: 18000,
    merchant: "SWIGGY",
    account: null,
  },
  {
    bank: "Jupiter",
    sender: "VM-JUPITR",
    text: "You spent ₹450 at ZOMATO using Jupiter. UPI Ref 536212345678",
    type: "spend",
    amount: 45000,
    merchant: "ZOMATO",
  },
  {
    bank: "Fi",
    sender: "VM-FIBANK",
    text: "₹220 paid to BLINKIT from your Fi account. UPI Ref 536212345678",
    type: "spend",
    amount: 22000,
    merchant: "BLINKIT",
  },
  {
    bank: "Paytm Payments Bank",
    sender: "VM-PAYTMB",
    text: "Rs.99 paid to JIO RECHARGE from Paytm Payments Bank A/c XX4321 on 28-12-26",
    type: "spend",
    amount: 9900,
    merchant: "JIO RECHARGE",
    account: null,
  },
  {
    bank: "Airtel Payments Bank",
    sender: "VM-AIRBNK",
    text: "Rs. 250.00 debited from Airtel Payments Bank a/c XX6789 on 28-12-26 towards UPI/536212345678/DMART",
    type: "spend",
    amount: 25000,
    merchant: "DMART",
  },
  {
    bank: "IPPB",
    sender: "VM-IPBMSG",
    text: "Your A/C XX1234 is debited by Rs. 500.00 on 28/12/26. Info: UPI/536212345678/GROCERY STORE. Avl Bal Rs. 2000.00 -IPPB",
    type: "spend",
    amount: 50000,
    merchant: "GROCERY STORE",
    account: null,
  },
  {
    bank: "ICICI NEFT info",
    sender: "VM-ICICIB",
    text: "ICICI Bank Acc XX1122 debited Rs. 750.00 on 28-Dec-26 InfoINF*NEFT*LANDLORD.Avl Bal Rs. 10,000.00",
    type: "spend",
    amount: 75000,
    merchant: "LANDLORD",
    account: 2,
  },
  {
    bank: "Central Bank signature",
    sender: "VM-CENTBK",
    text: "Your A/c XX1234 is debited by Rs.300.00 on 28-12-26 by UPI/536212345678/ZEPTO -Central Bank of India",
    type: "spend",
    amount: 30000,
    merchant: "ZEPTO",
  },
  {
    bank: "HDFC UPI reversal",
    sender: "VM-HDFCBK",
    text: "Rs 200.00 credited to HDFC Bank A/c *1234 on 28-12-26 by UPI reversal from SWIGGY Ref 536212345678",
    type: "refund",
    amount: 20000,
    merchant: "SWIGGY",
    account: 6,
  },
  {
    bank: "Debit with cashback promo footer",
    sender: "VM-AXISBK",
    text: "Dear Customer, Rs. 2,000 debited from A/c XX9876. Get up to 10% cashback on Amazon with Axis card. T&C apply",
    type: "spend",
    amount: 200000,
  },
  {
    bank: "Indian lakh grouping",
    sender: "VM-HDFCBK",
    text: "INR 1,23,456.75 debited from HDFC Bank A/C XX1234 on 28-12-26 to LANDLORD via NEFT",
    type: "spend",
    amount: 12345675,
    account: 6,
  },
  {
    bank: "No-space rupee symbol",
    sender: "JD-SLICEI",
    text: "₹1,200.50 sent from a/c xx8033 on 28-Dec-26 to BLINKIT (UPI Ref: 536233334444). - slice",
    type: "spend",
    amount: 120050,
    merchant: "BLINKIT",
    account: 4,
  },
];

describe("Indian bank SMS matrix", () => {
  it.each(MATRIX)("$bank", (row) => {
    const res = parseBankSms({ sender: row.sender, text: row.text, received_at: "21:10" }, ACCOUNTS, 1, NOW);
    expect(res.kind, row.text).toBe("transaction");
    if (res.kind !== "transaction") return;
    expect(res.txnType, row.text).toBe(row.type);
    expect(res.amountCents, row.text).toBe(row.amount);
    if (row.merchant) expect(res.merchant, row.text).toBe(row.merchant);
    if (row.account !== undefined) expect(res.bankAccountId, row.text).toBe(row.account);
    if (row.method) expect(res.paymentMethod, row.text).toBe(row.method);
    expect(macro.test(row.text), "MacroDroid regex: " + row.text).toBe(true);
  });

  it("uses the broadened MacroDroid regex, including Dr/Cr without matching words like android", () => {
    expect(MACRODROID_REGEX).toContain("sent");
    expect(MACRODROID_REGEX).toContain("\\bdr\\b");
    expect(macro.test("A/c XX1234 Dr Rs.350.00 on 28-12-26 via UPI to RAMESH KUMAR.")).toBe(true);
    expect(macro.test("Your android app update is ready")).toBe(false);
    expect(macro.test("Your order has been shipped")).toBe(false);
  });

  it("extracts last4 from dotted, starred and ending-with masks", () => {
    expect(extractLast4Digits("debited from A/c ...6789")).toEqual(["6789"]);
    expect(extractLast4Digits("HDFC Bank A/C *1234")).toEqual(["1234"]);
    expect(extractLast4Digits("SBI Credit Card ending 5678")).toEqual(["5678"]);
    expect(extractLast4Digits("A/c XXXXX8812")).toEqual(["8812"]);
    expect(extractLast4Digits("a/c xx8033")).toEqual(["8033"]);
  });

  it("matches a custom cooperative bank by its own keywords even when the sender is unknown", () => {
    const res = parseBankSms(
      { sender: "VK-SARBK", text: "Saraswat Bank: A/c XX2468 debited by Rs. 90.00 on 28-12-26 to TEA STALL" },
      ACCOUNTS,
      1,
      NOW,
    );
    expect(res.kind).toBe("transaction");
    if (res.kind === "transaction") expect(res.bankAccountId).toBe(9);
  });

  it("still ignores OTPs, promos, balance alerts, due reminders, mandates and failed or pending txns", () => {
    const ignored: [string, string][] = [
      ["482910 is your OTP for transaction of Rs. 1,200.00 at Amazon. Do not share this OTP.", "otp"],
      ["Congratulations! You are eligible for a pre-approved personal loan of Rs 5,00,000. Apply now!", "promotional"],
      ["Get flat 10% cashback on your next order. Use code SAVE. Rs 100 cashback on spends above Rs 999", "promotional"],
      ["Available balance in your A/c XX1122 is Rs. 45,120.50 as on 28-Dec-26.", "balance_alert"],
      ["Your ICICI Bank Credit Card XX4321 statement is generated. Total Amt Due Rs. 12,400. Pay by 05-Jan.", "payment_reminder"],
      ["E-mandate! Rs.499.00 will be debited from your HDFC Bank account XX1234 on 01/01/27 for NETFLIX", "payment_reminder"],
      ["Transaction of Rs. 2,500 at Flipkart on Card XX4321 was declined due to insufficient funds.", "failed_or_declined"],
      ["Your UPI txn of Rs 300 to ZOMATO is pending", "pending"],
    ];
    for (const [text, reason] of ignored) {
      const res = parseBankSms({ sender: "VM-ICICIB", text }, ACCOUNTS, 1, NOW);
      expect(res.kind, text).toBe("ignored");
      if (res.kind === "ignored") expect(res.reason, text).toBe(reason);
    }
  });
});
