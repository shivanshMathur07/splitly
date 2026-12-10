// How a personal expense was paid. (Separate file so client components can import it without pulling in the database.)
export const PAYMENT_METHODS = [
  { value: "cash", label: "Cash", icon: "💵" },
  { value: "upi", label: "UPI", icon: "📲" },
  { value: "card", label: "Card", icon: "💳" },
  { value: "netbanking", label: "Net banking", icon: "🏦" },
  { value: "wallet", label: "Wallet", icon: "👛" },
  { value: "other", label: "Other", icon: "•••" },
] as const;
export type PersonalMethod = (typeof PAYMENT_METHODS)[number]["value"];
