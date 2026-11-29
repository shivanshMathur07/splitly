// Batched / parallel data access must give exactly the same results and errors as before.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { all, closeDb, db, get } from "../src/lib/db";
import * as svc from "../src/lib/services";
import { seedDemo } from "../scripts/seed-data";

let goa = 0;
let flat = 0;
let me = 0;

beforeAll(async () => {
  await db();
  const r = await seedDemo();
  [goa, flat] = r.groups;
  me = (await get<{ id: number }>("SELECT id FROM users WHERE email = ?", r.ownerEmail))!.id;
});
afterAll(() => closeDb());

const newUser = async (email: string) => (await svc.findOrCreateUser(email, email.split("@")[0])).id;
const expense = (groupId: number | null, payer: number, people: number[], amount = 900) =>
  ({ groupId, description: "Test", amount, currency: "INR", date: "2026-11-28", splitType: "equal", participants: people.map((userId) => ({ userId })), payers: [{ userId: payer, paid: amount }] }) as never;

describe("batched balances match the per-group versions", () => {
  it("groupBalancesMany == groupBalances for each group", async () => {
    const many = await svc.groupBalancesMany([goa, flat, goa]);
    expect([...many.keys()]).toEqual([goa, flat]);
    expect(many.get(goa)).toEqual(await svc.groupBalances(goa));
    expect(many.get(flat)).toEqual(await svc.groupBalances(flat));
    expect((await svc.groupBalancesMany([])).size).toBe(0);
  });

  it("friendBalances with preloaded balances == without; totals and nets agree", async () => {
    const groups = await svc.listGroups(me);
    const balances = await svc.groupBalancesMany(groups.map((g) => g.id));
    const pre = await svc.friendBalances(me, { groups, balances });
    expect(pre).toEqual(await svc.friendBalances(me));
    expect(svc.totalsFromBalances(pre)).toEqual(await svc.userTotals(me));
    for (const g of groups) expect(svc.netForUser(balances.get(g.id)!, me)).toEqual(await svc.groupNetForUser(g.id, me));
  });
});

describe("batched membership / friendship checks keep the same errors", () => {
  it("rejects an expense when the actor isn't in the group", async () => {
    const outsider = await newUser("outsider@example.com");
    await expect(svc.createExpense(outsider, expense(goa, outsider, [outsider, me]))).rejects.toThrow("You're not in that group");
  });

  it("rejects an expense with a non-member participant", async () => {
    const stranger = await newUser("stranger@example.com");
    await expect(svc.createExpense(me, expense(goa, me, [me, stranger]))).rejects.toThrow("Everyone on the expense must be in the group");
  });

  it("rejects a non-group expense with a non-friend", async () => {
    const stranger = await newUser("stranger2@example.com");
    await expect(svc.createExpense(me, expense(null, me, [me, stranger]))).rejects.toThrow("You can only split with friends outside a group");
  });

  it("a non-group expense with friends writes all shares, one activity row per person", async () => {
    const friends = (await svc.listFriends(me)).slice(0, 3).map((f) => f.id);
    const id = await svc.createExpense(me, expense(null, me, [me, ...friends], 1200));
    const shares = await all<{ user_id: number; paid_cents: number; owed_cents: number }>("SELECT user_id, paid_cents, owed_cents FROM expense_shares WHERE expense_id = ? ORDER BY user_id", id);
    expect(shares.map((s) => s.user_id).sort()).toEqual([me, ...friends].sort());
    expect(shares.reduce((a, s) => a + s.owed_cents, 0)).toBe(1200);
    const act = (await get<{ id: number }>("SELECT id FROM activities WHERE expense_id = ? ORDER BY id DESC", id))!;
    const users = await all<{ user_id: number }>("SELECT user_id FROM activity_users WHERE activity_id = ?", act.id);
    expect(users.map((u) => u.user_id).sort()).toEqual([me, ...friends].sort()); // actor deduped
  });

  it("payments still require both people in the group", async () => {
    const stranger = await newUser("stranger3@example.com");
    await expect(svc.recordPayment(me, { groupId: goa, from: me, to: stranger, amount: 100, currency: "INR" })).rejects.toThrow("Both people must be in the group");
  });

  it("getGroupForUser returns null for non-members and the row for members", async () => {
    const stranger = await newUser("stranger4@example.com");
    expect(await svc.getGroupForUser(goa, stranger)).toBeNull();
    expect((await svc.getGroupForUser(goa, me))?.id).toBe(goa);
  });
});

describe("friend links", () => {
  it("makeFriendsMany makes mutual links, skips self, and is idempotent", async () => {
    const a = await newUser("fa@example.com");
    const b = await newUser("fb@example.com");
    const c = await newUser("fc@example.com");
    await svc.makeFriendsMany(a, [b, c, a, b]);
    await svc.makeFriendsMany(a, [b]);
    expect(await svc.friendIdsAmong(a, [a, b, c])).toEqual(new Set([b, c]));
    expect(await svc.areFriends(b, a)).toBe(true);
    expect(await svc.areFriends(c, a)).toBe(true);
    expect(await svc.areFriends(b, c)).toBe(false);
    expect((await get<{ n: number }>("SELECT COUNT(*) AS n FROM friendships WHERE user_id = ? OR friend_id = ?", a, a))!.n).toBe(4);
  });

  it("joining a group befriends every member", async () => {
    const joiner = await newUser("joiner@example.com");
    expect(await svc.addMember(flat, joiner, joiner)).toBe(true);
    const members = (await svc.groupMembers(flat)).map((m) => m.id).filter((id) => id !== joiner);
    expect(await svc.friendIdsAmong(joiner, members)).toEqual(new Set(members));
  });
});

describe("migration v5 indexes", () => {
  it("exist", async () => {
    const names = (await all<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE schemaname = 'public'")).map((r) => r.indexname);
    for (const n of ["idx_group_members_user", "idx_activity_users_user", "idx_activities_group"]) expect(names).toContain(n);
  });
});

describe("simplify explanation on real group balances", () => {
  it("reconciles for every currency of every seeded group", async () => {
    const { explainSimplification } = await import("../src/lib/debts");
    for (const g of [goa, flat])
      for (const b of await svc.groupBalances(g)) {
        const x = explainSimplification(b.net, b.original);
        expect(x.reconciles).toBe(true);
        expect(x.simplified).toEqual(b.simplified);
      }
  });
});
