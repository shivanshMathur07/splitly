import { describe, expect, it } from "vitest";
import { CATEGORY_CATALOG, CATEGORY_COUNT, GENERAL_CATEGORY_ID, categoryCatalogSql } from "../src/lib/categories";
import { migrate, pgliteDriver, type Driver } from "../src/lib/db";
import { MIGRATIONS } from "../src/lib/schema";

// The category tree exactly as production has it before migration v6 (ids and names are frozen).
const LEGACY: { id: number; name: string; icon: string; color: string; children: [string, string][] }[] = [
  { id: 10, name: "Food & drink", icon: "🍽️", color: "#f97316", children: [["Groceries", "🛒"], ["Dining out", "🍜"], ["Coffee & snacks", "☕"], ["Drinks", "🍹"]] },
  { id: 20, name: "Travel", icon: "🧭", color: "#0ea5e9", children: [["Flights", "✈️"], ["Hotels", "🏨"], ["Cabs & rides", "🚕"], ["Fuel", "⛽"], ["Trains & buses", "🚆"], ["Parking & tolls", "🅿️"]] },
  { id: 30, name: "Home", icon: "🏠", color: "#22c55e", children: [["Rent", "🔑"], ["Furniture", "🛋️"], ["Household supplies", "🧴"], ["Maintenance", "🛠️"]] },
  { id: 40, name: "Bills", icon: "🧾", color: "#a855f7", children: [["Electricity", "💡"], ["Internet & phone", "📶"], ["Water & gas", "🚰"], ["Subscriptions", "🔁"]] },
  { id: 50, name: "Fun", icon: "🎉", color: "#ec4899", children: [["Movies & events", "🎬"], ["Games", "🎮"], ["Sports", "🏸"], ["Gifts", "🎁"]] },
  { id: 60, name: "Personal", icon: "🧑", color: "#eab308", children: [["Shopping", "🛍️"], ["Health", "💊"], ["Education", "📚"], ["Other", "📦"]] },
];

/** The database as production has it now: migrations 1–5 and the original category seed. */
async function productionAtV5(): Promise<Driver> {
  const d = await pgliteDriver("memory://");
  expect(await migrate(d, MIGRATIONS.filter((m) => m.version <= 5))).toEqual([1, 2, 3, 4, 5]);
  const ins = (id: number, parent: number | null, name: string, icon: string, color: string) =>
    d.query("INSERT INTO categories (id, parent_id, name, icon, color) VALUES (?, ?, ?, ?, ?)", [id, parent, name, icon, color]);
  await ins(1, null, "General", "🧮", "#64748b");
  let id = 10;
  for (const p of LEGACY) {
    const pid = id++;
    expect(pid).toBe(p.id);
    await ins(pid, null, p.name, p.icon, p.color);
    for (const [name, icon] of p.children) await ins(id++, pid, name, icon, p.color);
    id = Math.ceil(id / 10) * 10;
  }
  return d;
}

const legacyIds = () => {
  const out = new Map<string, number>();
  let id = 10;
  for (const p of LEGACY) {
    id++;
    for (const [name] of p.children) out.set(name, id++);
    id = Math.ceil(id / 10) * 10;
  }
  return out;
};

describe("category catalog", () => {
  const children = CATEGORY_CATALOG.flatMap((p) => p.children.map((c) => ({ ...c, parent: p })));
  const everyId = [GENERAL_CATEGORY_ID, ...CATEGORY_CATALOG.map((p) => p.id), ...children.map((c) => c.id)];
  const everyName = [CATEGORY_CATALOG.map((p) => p.name), children.map((c) => c.name)].flat();

  it("is substantially richer than before (16 categories, 140+ sub-categories)", () => {
    expect(CATEGORY_CATALOG.length).toBe(16);
    expect(children.length).toBeGreaterThanOrEqual(140);
    expect(CATEGORY_COUNT).toBe(everyId.length);
  });
  it("has unique ids and unique names (seed data and the pickers look categories up by name)", () => {
    expect(new Set(everyId).size).toBe(everyId.length);
    expect(new Set(everyName).size).toBe(everyName.length);
  });
  it("covers everyday Indian spending", () => {
    for (const n of [
      "Food delivery", "Quick commerce", "Groceries", "Fuel", "FASTag recharge", "Parking & tolls", "Rent", "Society maintenance", "Electricity",
      "Mobile recharge", "DTH & cable TV", "LPG cylinder", "Home loan EMI", "Credit card bill", "Auto & metro", "Trains & buses", "Flights",
      "Doctor & consultation", "Medicines & pharmacy", "Gym & fitness", "OTT & streaming", "Subscriptions", "Clothes", "Electronics & gadgets",
      "Gifts", "Festivals & puja", "Donations & charity", "Health insurance", "Tuition & coaching", "Maid, cook & help", "Salon & haircut",
    ])
      expect(everyName, n).toContain(n);
  });
  it("new sub-category ids follow parent*100+n and never collide with the original ids", () => {
    for (const c of children) if (c.id >= 100) expect(Math.floor(c.id / 100)).toBe(c.parent.id);
  });
  it("every entry has an icon", () => {
    for (const x of [...CATEGORY_CATALOG, ...children]) expect(x.icon.length).toBeGreaterThan(0);
  });
  it("generates one statement per line, ending in ';' (what the migration runner splits on), with quotes escaped", () => {
    const sql = categoryCatalogSql();
    for (const line of sql.split("\n")) expect(line.endsWith(";")).toBe(true);
    expect(sql).toContain("'Kids'' activity classes'");
    expect(sql).not.toContain("?"); // "?" is the parameter placeholder in the db layer
  });
});

describe("migration v6 on a database that is already in production (v5)", () => {
  it("is additive: applies once, keeps every original category id/name, adds the new ones", async () => {
    const d = await productionAtV5();
    const before = await d.query("SELECT id, name, icon FROM categories ORDER BY id", []);
    expect(before.length).toBe(33);

    expect(await migrate(d)).toEqual([6, 7, 8, 9]);
    expect(await migrate(d)).toEqual([]); // idempotent

    const after = await d.query("SELECT id, parent_id, name, icon FROM categories ORDER BY id", []);
    expect(after.length).toBe(CATEGORY_COUNT);
    const byId = new Map(after.map((r) => [Number(r.id), r]));
    for (const b of before) {
      const a = byId.get(Number(b.id))!;
      expect(a, `category ${b.id} still exists`).toBeDefined();
      expect([a.name, a.icon]).toEqual([b.name, b.icon]); // never renamed
    }
    // every sub-category points at a real parent; parents are top-level
    for (const r of after) if (r.parent_id !== null) expect(byId.get(Number(r.parent_id))!.parent_id).toBeNull();
    await d.close();
  });

  it("keeps existing expenses valid and re-homes the moved sub-categories", async () => {
    const d = await productionAtV5();
    const ids = legacyIds();
    await d.query("INSERT INTO users (email, name) VALUES ('a@x.com','A')", []);
    // one expense in each of the original 26 sub-categories
    for (const [name, cid] of ids) {
      await d.query("INSERT INTO expenses (description, amount_cents, date, category_id, created_by) VALUES (?, 100, '2026-12-01', ?, 1)", [name, cid]);
    }
    await migrate(d);
    const rows = await d.query(
      `SELECT e.description, e.category_id, c.name AS cat, c.parent_id, p.name AS parent
         FROM expenses e JOIN categories c ON c.id = e.category_id JOIN categories p ON p.id = c.parent_id`,
      [],
    );
    expect(rows.length).toBe(26); // all still resolve to a category and a parent
    for (const r of rows) expect(r.cat).toBe(r.description); // same category, same name
    const parentOf = (n: string) => rows.find((r) => r.description === n)!.parent;
    expect(parentOf("Health")).toBe("Health & fitness");
    expect(parentOf("Education")).toBe("Education & learning");
    expect(parentOf("Shopping")).toBe("Shopping & lifestyle");
    expect(parentOf("Fuel")).toBe("Vehicle");
    expect(parentOf("Parking & tolls")).toBe("Vehicle");
    expect(parentOf("Subscriptions")).toBe("Subscriptions & apps");
    expect(parentOf("Gifts")).toBe("Gifts & giving");
    // ones that did not move
    expect(parentOf("Groceries")).toBe("Food & drink");
    expect(parentOf("Flights")).toBe("Travel");
    expect(parentOf("Rent")).toBe("Home");
    expect(parentOf("Other")).toBe("Personal");
    await d.close();
  });

  it("the previous release's category queries still work against the v6 database", async () => {
    const d = await productionAtV5();
    await migrate(d);
    // what old code does: list everything ordered by id, look a category up by id and by parent
    const list = await d.query("SELECT * FROM categories ORDER BY id", []);
    expect(list[0]!.id).toBe(1);
    const old = await d.query("SELECT id, name FROM categories WHERE name = ?", ["Dining out"]);
    expect(old).toEqual([{ id: 12, name: "Dining out" }]);
    await d.close();
  });
});

describe("fresh database", () => {
  it("gets the whole catalog from the migrations alone", async () => {
    const d = await pgliteDriver("memory://");
    expect(await migrate(d)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const [{ n }] = (await d.query("SELECT COUNT(*) AS n FROM categories", [])) as { n: number }[];
    expect(Number(n)).toBe(CATEGORY_COUNT);
    expect((await d.query("SELECT name FROM categories WHERE id = 1", []))[0]!.name).toBe("General");
    expect((await d.query("SELECT name FROM categories WHERE id = 62", []))[0]!.name).toBe("Health");
    await d.close();
  });
});
