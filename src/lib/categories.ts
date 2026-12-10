// The category catalog: 16 parent categories and their subcategories, with Indian everyday life in mind.
//
// IDs are permanent. Rows in `categories` are referenced by expenses, so:
//  - the original 6 parents / 26 subcategories keep their original ids (explicit ids below),
//  - a new subcategory gets  parentId * 100 + n  (n = its position among the NEW entries of that parent),
//    a new parent gets the next multiple of ten.
//  => Only ever APPEND to a children list, never reorder or delete. (Migration v6 inserts these with
//     ON CONFLICT DO NOTHING, so it is idempotent and never rewrites an existing row's id or name.)
// A handful of original subcategories moved to a better-fitting new parent (Health -> Health & fitness,
// Fuel -> Vehicle …). Their ids and names are unchanged, so every existing expense stays valid.

export interface CatChild {
  id: number;
  name: string;
  icon: string;
}
export interface CatParent {
  id: number;
  name: string;
  icon: string;
  color: string;
  children: CatChild[];
}

// [name, icon] for new entries, [name, icon, legacyId] for entries that already exist in production.
type Entry = [string, string] | [string, string, number];
function parent(id: number, name: string, icon: string, color: string, entries: Entry[]): CatParent {
  let n = 0;
  return { id, name, icon, color, children: entries.map(([cname, cicon, legacy]) => ({ id: legacy ?? id * 100 + ++n, name: cname, icon: cicon })) };
}

/** "General" (uncategorised) — the fallback for any expense without a category. */
export const GENERAL_CATEGORY_ID = 1;
export const GENERAL_CATEGORY = { id: GENERAL_CATEGORY_ID, name: "General", icon: "🧮", color: "#64748b" };

export const CATEGORY_CATALOG: CatParent[] = [
  parent(10, "Food & drink", "🍽️", "#f97316", [
    ["Groceries", "🛒", 11], ["Dining out", "🍜", 12], ["Coffee & snacks", "☕", 13], ["Drinks", "🍹", 14],
    ["Food delivery", "🛵"], ["Quick commerce", "⚡"], ["Vegetables & fruits", "🥦"], ["Milk & dairy", "🥛"],
    ["Meat, fish & eggs", "🍗"], ["Street food & chaat", "🥟"], ["Bakery & sweets", "🍰"], ["Ice cream & desserts", "🍨"],
    ["Tiffin & mess", "🍱"], ["Office lunch & canteen", "🥡"], ["Party & catering", "🥳"],
  ]),
  parent(20, "Travel", "🧭", "#0ea5e9", [
    ["Flights", "✈️", 21], ["Hotels", "🏨", 22], ["Cabs & rides", "🚕", 23], ["Trains & buses", "🚆", 25],
    ["Auto & metro", "🚇"], ["Bike & car rental", "🏍️"], ["Hostels & homestays", "🛏️"], ["Sightseeing & tours", "🗺️"],
    ["Trekking & adventure", "🥾"], ["Visa & passport", "🛂"], ["Forex & card charges", "💱"], ["Airport & lounge", "🛄"], ["Travel gear", "🧳"],
  ]),
  parent(30, "Home", "🏠", "#22c55e", [
    ["Rent", "🔑", 31], ["Furniture", "🛋️", 32], ["Household supplies", "🧴", 33], ["Maintenance", "🛠️", 34],
    ["Society maintenance", "🏘️"], ["Home repairs & plumber", "🔧"], ["Maid, cook & help", "🧹"], ["Appliances", "🔌"],
    ["Home decor", "🖼️"], ["Cleaning & pest control", "🪳"], ["Brokerage & deposit", "🤝"], ["Laundry & ironing", "👕"], ["Packers & movers", "🚚"],
  ]),
  parent(40, "Bills", "🧾", "#a855f7", [
    ["Electricity", "💡", 41], ["Internet & phone", "📶", 42], ["Water & gas", "🚰", 43],
    ["Mobile recharge", "📱"], ["DTH & cable TV", "📺"], ["Broadband & Wi-Fi", "🌐"], ["LPG cylinder", "🛢️"],
    ["Piped gas", "🔥"], ["Water bill", "🚿"], ["Other bills", "🧾"],
  ]),
  parent(50, "Fun", "🎉", "#ec4899", [
    ["Movies & events", "🎬", 51], ["Games", "🎮", 52], ["Sports", "🏸", 53],
    ["Concerts & shows", "🎤"], ["Nightlife & clubs", "🪩"], ["Amusement & theme parks", "🎢"], ["Hobbies & crafts", "🎨"],
    ["Turf & court booking", "🏟️"], ["Bowling & arcade", "🎳"],
  ]),
  parent(60, "Personal", "🧑", "#eab308", [
    ["Other", "📦", 64],
    ["Salon & haircut", "💇"], ["Spa & massage", "💆"], ["Personal care & grooming", "🧼"], ["Cosmetics & skincare", "💄"],
    ["Tailoring & alterations", "🧵"], ["Documents & govt fees", "🪪"], ["Printing & courier", "📮"],
  ]),
  parent(70, "Shopping & lifestyle", "🛍️", "#f43f5e", [
    ["Shopping", "🛍️", 61],
    ["Clothes", "👗"], ["Footwear", "👟"], ["Electronics & gadgets", "💻"], ["Mobile & accessories", "🔋"],
    ["Online shopping", "🏷️"], ["Jewellery & watches", "💍"], ["Bags & accessories", "👜"], ["Books & stationery", "✏️"],
    ["Toys & games", "🧸"], ["Sports gear", "🏏"],
  ]),
  parent(80, "Health & fitness", "🩺", "#ef4444", [
    ["Health", "💊", 62],
    ["Doctor & consultation", "🩺"], ["Medicines & pharmacy", "💉"], ["Lab tests & diagnostics", "🧪"], ["Dental", "🦷"],
    ["Eye care & glasses", "👓"], ["Hospital & surgery", "🏥"], ["Gym & fitness", "🏋️"], ["Yoga & wellness", "🧘"],
    ["Supplements & nutrition", "🥗"], ["Therapy & mental health", "🧠"], ["Physio & ayurveda", "🌿"],
  ]),
  parent(90, "Education & learning", "🎓", "#6366f1", [
    ["Education", "📚", 63],
    ["School & college fees", "🏫"], ["Tuition & coaching", "🧑‍🏫"], ["Online courses", "💻"], ["Books & study material", "📖"],
    ["Exam & application fees", "📝"], ["Language & skill classes", "🗣️"], ["Kids' activity classes", "🎻"],
  ]),
  parent(100, "Loans & EMI", "🏦", "#475569", [
    ["Home loan EMI", "🏠"], ["Vehicle loan EMI", "🚗"], ["Personal loan EMI", "💸"], ["Education loan EMI", "🎓"],
    ["Credit card bill", "💳"], ["Phone & appliance EMI", "📲"], ["Bank & card fees", "🏦"], ["Interest & late fees", "⏰"],
  ]),
  parent(110, "Insurance & taxes", "🛡️", "#0891b2", [
    ["Health insurance", "🏥"], ["Life & term insurance", "❤️"], ["Vehicle insurance", "🚘"], ["Home insurance", "🏡"],
    ["Travel insurance", "🌍"], ["Income tax", "🧾"], ["Property tax", "🏛️"], ["Other taxes & govt fees", "📑"],
  ]),
  parent(120, "Subscriptions & apps", "🔁", "#8b5cf6", [
    ["Subscriptions", "🔁", 44],
    ["OTT & streaming", "📺"], ["Music & podcasts", "🎧"], ["Cloud & software", "☁️"], ["Apps & in-app purchases", "📲"],
    ["News & magazines", "📰"], ["Gaming subscriptions", "🕹️"], ["Memberships & clubs", "🎟️"],
  ]),
  parent(130, "Vehicle", "🚗", "#78716c", [
    ["Fuel", "⛽", 24], ["Parking & tolls", "🅿️", 26],
    ["FASTag recharge", "🛣️"], ["Service & repairs", "🔩"], ["Car wash & cleaning", "🧽"], ["Challans & fines", "🚨"],
    ["Vehicle accessories", "🛞"], ["Driving & licence fees", "🪪"],
  ]),
  parent(140, "Family & kids", "👪", "#84cc16", [
    ["Kids & baby supplies", "🍼"], ["Childcare & daycare", "👶"], ["Pet food & supplies", "🐾"], ["Vet & pet grooming", "🐕"],
    ["Money to family", "🤲"], ["Elder care", "👵"],
  ]),
  parent(150, "Gifts & giving", "🎁", "#d946ef", [
    ["Gifts", "🎁", 54],
    ["Birthday & anniversary", "🎂"], ["Weddings & functions", "💒"], ["Festivals & puja", "🪔"], ["Temple & religious", "🛕"],
    ["Donations & charity", "🙏"], ["Tips & service", "💁"],
  ]),
  parent(160, "Work & business", "💼", "#1d4ed8", [
    ["Office supplies", "🖇️"], ["Coworking & office rent", "🏢"], ["Software & tools", "🧰"],
    ["Professional fees", "⚖️"], ["Client entertainment", "🤝"],
  ]),
];

export const CATEGORY_COUNT = 1 + CATEGORY_CATALOG.length + CATEGORY_CATALOG.reduce((a, p) => a + p.children.length, 0);

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

/**
 * The SQL for migration v6: one statement per line (the migration runner splits on line-ending ";").
 * Inserts are ON CONFLICT DO NOTHING, so rows that already exist (production) are never touched;
 * the UPDATEs only re-parent the original subcategories that moved to a better parent.
 */
export function categoryCatalogSql(): string {
  const lines: string[] = [];
  const ins = (id: number, parentId: number | null, name: string, icon: string, color: string) =>
    lines.push(
      `INSERT INTO categories (id, parent_id, name, icon, color) VALUES (${id}, ${parentId ?? "NULL"}, ${q(name)}, ${q(icon)}, ${q(color)}) ON CONFLICT (id) DO NOTHING;`,
    );
  ins(GENERAL_CATEGORY.id, null, GENERAL_CATEGORY.name, GENERAL_CATEGORY.icon, GENERAL_CATEGORY.color);
  for (const p of CATEGORY_CATALOG) ins(p.id, null, p.name, p.icon, p.color);
  for (const p of CATEGORY_CATALOG) for (const c of p.children) ins(c.id, p.id, c.name, c.icon, p.color);
  // Original subcategories (ids < 100) may have been created under their old parent: point them at the current one.
  for (const p of CATEGORY_CATALOG)
    for (const c of p.children)
      if (c.id < 100) lines.push(`UPDATE categories SET parent_id = ${p.id}, color = ${q(p.color)} WHERE id = ${c.id} AND parent_id IS DISTINCT FROM ${p.id};`);
  return lines.join("\n");
}
