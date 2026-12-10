import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { all, closeDb, db, get, run } from "../src/lib/db";
import * as svc from "../src/lib/services";
import * as personal from "../src/lib/personal";
import { summarizeSpending, type SpendRaw } from "../src/lib/personal";
import { seedDemo } from "../scripts/seed-data";
import { addDays, addMonths, currentMonthIST, monthRange, todayIST } from "../src/lib/time";

let me = 0;
let asha = 0;
let goa = 0;
let flat = 0;
const cat = async (name: string) => (await get<{ id: number }>("SELECT id FROM categories WHERE name = ?", name))!.id;

beforeAll(async () => {
  await db();
  const r = await seedDemo();
  [goa, flat] = r.groups as [number, number];
  me = (await svc.findOrCreateUser("shivansh@example.com")).id;
  asha = (await svc.findOrCreateUser("asha@example.com")).id;
});
afterAll(() => closeDb());

const input = (over: Partial<personal.PersonalInput> = {}): personal.PersonalInput => ({
  description: "Chai", amount: 2000, currency: "INR", date: todayIST(), categoryId: null, ...over,
});

describe("personal expenses: add / edit / delete", () => {
  it("creates, reads, edits and soft-deletes (and restores) an expense", async () => {
    const id = await personal.createPersonalExpense(me, input({ description: "  Petrol  ", amount: 150000, categoryId: await cat("Fuel"), method: "upi", notes: " full tank " }));
    const row = (await personal.getPersonalExpense(me, id))!;
    expect(row).toMatchObject({ description: "Petrol", amount_cents: 150000, currency: "INR", payment_method: "upi", notes: "full tank", deleted_at: null });
    expect(row.category_id).toBe(await cat("Fuel"));

    await personal.updatePersonalExpense(me, id, input({ description: "Petrol + air", amount: 160000, date: addDays(todayIST(), -1), categoryId: await cat("Fuel"), method: "card" }));
    expect(await personal.getPersonalExpense(me, id)).toMatchObject({ description: "Petrol + air", amount_cents: 160000, payment_method: "card", date: addDays(todayIST(), -1) });

    await personal.setPersonalDeleted(me, id, true);
    expect((await personal.getPersonalExpense(me, id))!.deleted_at).not.toBeNull();
    await expect(personal.updatePersonalExpense(me, id, input())).rejects.toThrow("Expense not found"); // can't edit a deleted one
    await personal.setPersonalDeleted(me, id, false);
    expect((await personal.getPersonalExpense(me, id))!.deleted_at).toBeNull();
  });

  it("defaults an unknown / missing category to General and ignores a bad payment method", async () => {
    const a = await personal.createPersonalExpense(me, input({ categoryId: null }));
    const b = await personal.createPersonalExpense(me, input({ categoryId: 999999, method: "barter" }));
    expect((await personal.getPersonalExpense(me, a))!.category_id).toBe(1);
    expect(await personal.getPersonalExpense(me, b)).toMatchObject({ category_id: 1, payment_method: null });
  });

  it.each([
    [{ description: "   " }, "Add a description"],
    [{ description: "x".repeat(121) }, "too long"],
    [{ amount: 0 }, "greater than zero"],
    [{ amount: -5 }, "greater than zero"],
    [{ amount: 10.5 }, "greater than zero"],
    [{ currency: "XYZ" }, "Unknown currency"],
    [{ date: "10/12/2026" }, "Pick a date"],
    [{ date: "2026-13-45" }, "Pick a date"],
  ])("rejects bad input %j", async (over, msg) => {
    await expect(personal.createPersonalExpense(me, input(over))).rejects.toThrow(msg);
  });

  it("is private: nobody else can read, edit or delete my personal expenses", async () => {
    const id = await personal.createPersonalExpense(me, input({ description: "Secret gift" }));
    expect(await personal.getPersonalExpense(asha, id)).toBeUndefined();
    await expect(personal.updatePersonalExpense(asha, id, input())).rejects.toThrow("Expense not found");
    await expect(personal.setPersonalDeleted(asha, id, true)).rejects.toThrow("Expense not found");
    expect((await personal.getPersonalExpense(me, id))!.deleted_at).toBeNull();
    const ashas = await personal.getSpending(asha, currentMonthIST(), "INR");
    expect(ashas.items.some((i) => i.description === "Secret gift")).toBe(false);
  });

  it("personal expenses never show up in groups, friend balances or group insights", async () => {
    const before = await svc.userTotals(me);
    const marker = await personal.createPersonalExpense(me, input({ description: "Solo biryani", amount: 99900 }));
    expect(await svc.userTotals(me)).toEqual(before);
    expect((await svc.getInsights(me, { groupId: null, currency: "INR" })).byCategory.length).toBeGreaterThan(0);
    expect(await get("SELECT id FROM expenses WHERE description = ?", "Solo biryani")).toBeUndefined();
    await personal.setPersonalDeleted(me, marker, true);
  });
});

describe("summarizeSpending (pure)", () => {
  const cats = [
    { id: 1, parent_id: null, name: "General", icon: "🧮", color: "#64748b" },
    { id: 10, parent_id: null, name: "Food", icon: "🍽️", color: "#f97316" },
    { id: 11, parent_id: 10, name: "Dining", icon: "🍜", color: "#f97316" },
    { id: 20, parent_id: null, name: "Vehicle", icon: "🚗", color: "#78716c" },
    { id: 21, parent_id: 20, name: "Fuel", icon: "⛽", color: "#78716c" },
  ];
  const raw: SpendRaw = {
    personal: [
      { id: 1, description: "first day", amount_cents: 1000, date: "2026-12-01", category_id: 21, payment_method: "upi" },
      { id: 2, description: "last day", amount_cents: 2000, date: "2026-12-31", category_id: 11, payment_method: null },
      { id: 3, description: "prev month end", amount_cents: 5000, date: "2026-11-30", category_id: 11, payment_method: null },
      { id: 4, description: "next month start", amount_cents: 7000, date: "2027-01-01", category_id: 11, payment_method: null },
      { id: 5, description: "no category", amount_cents: 300, date: "2026-12-15", category_id: null, payment_method: null },
      { id: 6, description: "ghost category", amount_cents: 400, date: "2026-12-15", category_id: 424242, payment_method: null },
    ],
    shared: [
      { id: 9, description: "group dinner", amount_cents: 9000, date: "2026-12-10", category_id: 11, group_id: 5, group_name: "Goa", owed_cents: 3000 },
      { id: 10, description: "movie with friend", amount_cents: 1000, date: "2026-12-10", category_id: null, group_id: null, group_name: null, owed_cents: 500 },
    ],
  };
  const s = summarizeSpending(raw, cats, "2026-12", "INR");

  it("counts only the month, inclusive of its first and last day", () => {
    expect(s.from).toBe("2026-12-01");
    expect(s.to).toBe("2026-12-31");
    expect(s.items.map((i) => i.description)).not.toContain("prev month end");
    expect(s.items.map((i) => i.description)).not.toContain("next month start");
    expect(s.items.map((i) => i.description)).toEqual(expect.arrayContaining(["first day", "last day"]));
  });
  it("personal + group share = total, and each part is tagged", () => {
    expect(s.personal).toBe(1000 + 2000 + 300 + 400);
    expect(s.group).toBe(3000 + 500); // MY SHARE, not the 9000 / 1000 bills
    expect(s.total).toBe(s.personal + s.group);
    expect(s.count).toBe(s.personalCount + s.groupCount);
    expect(s.items.find((i) => i.description === "group dinner")).toMatchObject({ kind: "group", amount: 3000, fullAmount: 9000, groupName: "Goa" });
    expect(s.items.find((i) => i.description === "movie with friend")!.kind).toBe("friend");
    expect(s.items.find((i) => i.description === "first day")!.kind).toBe("personal");
  });
  it("rolls sub-categories up into their parent; unknown / missing categories become General", () => {
    const by = Object.fromEntries(s.byCategory.map((c) => [c.name, c]));
    expect(by.Food).toMatchObject({ personal: 2000, group: 3000, total: 5000 });
    expect(by.Vehicle).toMatchObject({ personal: 1000, group: 0 });
    expect(by.General).toMatchObject({ personal: 700, group: 500 });
    expect(s.byCategory.reduce((a, c) => a + c.total, 0)).toBe(s.total);
    expect(s.bySubcategory.reduce((a, c) => a + c.total, 0)).toBe(s.total);
    expect(s.byCategory.map((c) => c.total)).toEqual([...s.byCategory.map((c) => c.total)].sort((a, b) => b - a));
  });
  it("lists newest first and groups day totals consistently", () => {
    const dates = s.items.map((i) => i.date);
    expect(dates).toEqual([...dates].sort().reverse());
    expect(s.byDay.reduce((a, d) => a + d.total, 0)).toBe(s.total);
  });
  it("gives a 6-month trend ending at the selected month, including empty months", () => {
    expect(s.byMonth.map((m) => m.month)).toEqual(["2026-07", "2026-08", "2026-09", "2026-10", "2026-11", "2026-12"]);
    expect(s.byMonth.find((m) => m.month === "2026-11")).toMatchObject({ personal: 5000, group: 0 });
    expect(s.byMonth.find((m) => m.month === "2026-08")!.total).toBe(0);
    expect(s.byMonth.at(-1)).toMatchObject({ personal: s.personal, group: s.group, total: s.total });
  });
  it("is empty (not broken) when nothing was spent", () => {
    const e = summarizeSpending({ personal: [], shared: [] }, cats, "2026-02", "INR");
    expect(e).toMatchObject({ total: 0, count: 0, items: [], byCategory: [] });
    expect(e.byMonth).toHaveLength(6);
  });
});

describe("getSpending on real data (personal + my share of group expenses)", () => {
  const month = currentMonthIST();
  const { from, to } = monthRange(month);

  it("my group share equals what I owe on non-deleted, non-payment expenses in the month", async () => {
    const s = await personal.getSpending(me, month, "INR");
    const [{ owed }] = await all<{ owed: number }>(
      `SELECT COALESCE(SUM(s.owed_cents), 0) AS owed FROM expense_shares s JOIN expenses e ON e.id = s.expense_id
        WHERE s.user_id = ? AND e.deleted_at IS NULL AND e.is_payment = 0 AND e.currency = 'INR' AND e.date >= ? AND e.date <= ?`,
      me, from, to,
    );
    expect(s.group).toBe(Number(owed));
    const [{ mine }] = await all<{ mine: number }>(
      "SELECT COALESCE(SUM(amount_cents), 0) AS mine FROM personal_expenses WHERE user_id = ? AND deleted_at IS NULL AND currency = 'INR' AND date >= ? AND date <= ?",
      me, from, to,
    );
    expect(s.personal).toBe(Number(mine));
    expect(s.total).toBe(s.personal + s.group);
    expect(s.byCategory.reduce((a, c) => a + c.total, 0)).toBe(s.total);
  });

  it("uses every month of the seeded history consistently (reconciles per month)", async () => {
    for (let k = 0; k < 4; k++) {
      const m = addMonths(month, -k);
      const s = await personal.getSpending(me, m, "INR");
      expect(s.items.reduce((a, i) => a + i.amount, 0)).toBe(s.total);
      expect(s.byMonth.at(-1)!.total).toBe(s.total);
    }
  });

  it("adding a group expense raises my share by exactly my part; a personal one by its full amount", async () => {
    const before = await personal.getSpending(me, month, "INR");
    await svc.createExpense(me, {
      groupId: flat, description: "Gas cylinder", amount: 120000, currency: "INR", date: todayIST(), categoryId: await cat("LPG cylinder"),
      splitType: "equal", participants: [me, asha].map((userId) => ({ userId, value: 0 })), payers: [{ userId: asha, paid: 120000 }], seed: 77,
    });
    const afterGroup = await personal.getSpending(me, month, "INR");
    expect(afterGroup.group - before.group).toBe(60000); // half of 1200.00, even though Asha paid
    expect(afterGroup.personal).toBe(before.personal);
    const row = afterGroup.items.find((i) => i.description === "Gas cylinder")!;
    expect(row).toMatchObject({ kind: "group", groupName: "Flat 302", amount: 60000, fullAmount: 120000 });
    expect(afterGroup.byCategory.find((c) => c.name === "Bills")!.group).toBeGreaterThanOrEqual(60000);

    await personal.createPersonalExpense(me, input({ description: "Recharge", amount: 29900, categoryId: await cat("Mobile recharge") }));
    const afterPersonal = await personal.getSpending(me, month, "INR");
    expect(afterPersonal.personal - afterGroup.personal).toBe(29900);
    expect(afterPersonal.group).toBe(afterGroup.group);
  });

  it("leaves out deleted group expenses and settle-up payments", async () => {
    const before = await personal.getSpending(me, month, "INR");
    const id = await svc.createExpense(me, {
      groupId: flat, description: "Mistaken entry", amount: 50000, currency: "INR", date: todayIST(), categoryId: null,
      splitType: "equal", participants: [me, asha].map((userId) => ({ userId, value: 0 })), payers: [{ userId: me, paid: 50000 }], seed: 78,
    });
    expect((await personal.getSpending(me, month, "INR")).group).toBe(before.group + 25000);
    await svc.setExpenseDeleted(me, id, true);
    expect((await personal.getSpending(me, month, "INR")).group).toBe(before.group);
    await svc.recordPayment(me, { groupId: flat, from: asha, to: me, amount: 10000, currency: "INR", date: todayIST() });
    const afterPay = await personal.getSpending(me, month, "INR");
    expect(afterPay.group).toBe(before.group);
    expect(afterPay.items.some((i) => i.description === "Mistaken entry")).toBe(false);
  });

  it("is per currency, and lists the currencies I actually have spending in", async () => {
    // the seeded USD Parasailing expense doesn't involve me, so only INR to begin with
    expect(await personal.spendingCurrencies(me, "INR")).toEqual(["INR"]);
    await svc.createExpense(me, {
      groupId: goa, description: "Sunset cruise", amount: 8000, currency: "USD", date: todayIST(), categoryId: await cat("Sightseeing & tours"),
      splitType: "equal", participants: [me, asha].map((userId) => ({ userId, value: 0 })), payers: [{ userId: me, paid: 8000 }], seed: 80,
    });
    expect(await personal.spendingCurrencies(me, "INR")).toEqual(["INR", "USD"]);
    expect(await personal.spendingCurrencies(me, "USD")).toEqual(["USD", "INR"]);
    const usd = await personal.getSpending(me, month, "USD");
    expect(usd).toMatchObject({ group: 4000, personal: 0, total: 4000 });
    const inr = await personal.getSpending(me, month, "INR");
    expect(inr.items.some((i) => i.description === "Sunset cruise")).toBe(false); // never mixed into INR
  });

  it("only counts a share where I actually owe something (not expenses I only paid for)", async () => {
    const id = await svc.createExpense(me, {
      groupId: flat, description: "Asha's own thing", amount: 80000, currency: "INR", date: todayIST(), categoryId: null,
      splitType: "exact", participants: [{ userId: asha, value: 80000 }, { userId: me, value: 0 }], payers: [{ userId: me, paid: 80000 }], seed: 79,
    });
    const s = await personal.getSpending(me, currentMonthIST(), "INR");
    expect(s.items.some((i) => i.description === "Asha's own thing")).toBe(false);
    await svc.setExpenseDeleted(me, id, true);
  });

  it("buckets by the IST date: a spend stored on the last IST day of a month stays in that month", async () => {
    const last = monthRange(addMonths(month, -2)).to;
    const id = await personal.createPersonalExpense(me, input({ description: "Month-end bill", amount: 12300, date: last }));
    const s = await personal.getSpending(me, addMonths(month, -2), "INR");
    expect(s.items.find((i) => i.description === "Month-end bill")?.date).toBe(last);
    const next = await personal.getSpending(me, addMonths(month, -1), "INR");
    expect(next.items.some((i) => i.description === "Month-end bill")).toBe(false);
    await personal.setPersonalDeleted(me, id, true);
  });

  it("an upgraded user with no personal spends still gets a valid empty-ish summary", async () => {
    const fresh = (await svc.findOrCreateUser("newbie@example.com")).id;
    const s = await personal.getSpending(fresh, month, "INR");
    expect(s).toMatchObject({ total: 0, personal: 0, group: 0, count: 0 });
    await run("DELETE FROM users WHERE id = ?", fresh);
  });
});
