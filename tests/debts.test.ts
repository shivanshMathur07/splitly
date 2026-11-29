import { describe, expect, it } from "vitest";
import { explainSimplification, netBalances, pairwiseDebts, simplifyDebts, type Transfer } from "../src/lib/debts";

const applyTransfers = (bal: Record<number, number>, ts: Transfer[]) => {
  const b = { ...bal };
  for (const t of ts) {
    b[t.from] += t.amount;
    b[t.to] -= t.amount;
  }
  return b;
};

describe("netBalances", () => {
  it("sums paid minus owed per user", () => {
    const net = netBalances([
      { shares: [{ userId: 1, paid: 300, owed: 100 }, { userId: 2, paid: 0, owed: 100 }, { userId: 3, paid: 0, owed: 100 }] },
      { shares: [{ userId: 2, paid: 60, owed: 30 }, { userId: 3, paid: 0, owed: 30 }] },
    ]);
    expect(Object.fromEntries(net)).toEqual({ 1: 200, 2: -70, 3: -130 });
  });
});

describe("simplifyDebts", () => {
  it("settles everyone with the greedy largest-debtor / largest-creditor rule", () => {
    const bal = { 1: 5000, 2: -3000, 3: -2000 };
    const ts = simplifyDebts(bal);
    expect(ts).toEqual([
      { from: 2, to: 1, amount: 3000 },
      { from: 3, to: 1, amount: 2000 },
    ]);
    expect(Object.values(applyTransfers(bal, ts)).every((v) => v === 0)).toBe(true);
  });

  it("collapses a chain A->B->C into a single transfer", () => {
    // A owes B 10, B owes C 10 => A owes C 10
    const ts = simplifyDebts({ 1: -1000, 2: 0, 3: 1000 });
    expect(ts).toEqual([{ from: 1, to: 3, amount: 1000 }]);
  });

  it("uses at most n-1 transfers and zeroes all balances", () => {
    const bal: Record<number, number> = { 1: 12345, 2: -4000, 3: -333, 4: 7000, 5: -15012 };
    const ts = simplifyDebts(bal);
    expect(ts.length).toBeLessThanOrEqual(4);
    expect(Object.values(applyTransfers(bal, ts)).every((v) => v === 0)).toBe(true);
    expect(ts.every((t) => t.amount > 0)).toBe(true);
  });

  it("returns nothing when everyone is settled", () => {
    expect(simplifyDebts({ 1: 0, 2: 0 })).toEqual([]);
  });

  it("rejects balances that do not sum to zero", () => {
    expect(() => simplifyDebts({ 1: 10, 2: -5 })).toThrow();
  });

  it("randomized: always settles exactly", () => {
    for (let trial = 0; trial < 200; trial++) {
      const n = 2 + (trial % 7);
      const bal: Record<number, number> = {};
      let s = 0;
      for (let i = 1; i < n; i++) {
        bal[i] = Math.floor(Math.sin(trial * 31 + i) * 100000);
        s += bal[i];
      }
      bal[n] = -s;
      const ts = simplifyDebts(bal);
      expect(ts.length).toBeLessThanOrEqual(n - 1);
      expect(Object.values(applyTransfers(bal, ts)).every((v) => v === 0)).toBe(true);
    }
  });
});

describe("pairwiseDebts", () => {
  it("nets debts between the same pair across expenses", () => {
    const ts = pairwiseDebts([
      { shares: [{ userId: 1, paid: 1000, owed: 500 }, { userId: 2, paid: 0, owed: 500 }] },
      { shares: [{ userId: 2, paid: 400, owed: 200 }, { userId: 1, paid: 0, owed: 200 }] },
    ]);
    expect(ts).toEqual([{ from: 2, to: 1, amount: 300 }]);
  });

  it("keeps a chain unsimplified (more transfers than simplified)", () => {
    const expenses = [
      { shares: [{ userId: 2, paid: 1000, owed: 0 }, { userId: 1, paid: 0, owed: 1000 }] }, // 1 owes 2
      { shares: [{ userId: 3, paid: 1000, owed: 0 }, { userId: 2, paid: 0, owed: 1000 }] }, // 2 owes 3
    ];
    expect(pairwiseDebts(expenses)).toHaveLength(2);
    expect(simplifyDebts(netBalances(expenses))).toEqual([{ from: 1, to: 3, amount: 1000 }]);
  });

  it("splits a debtor's shortfall across multiple payers proportionally", () => {
    const ts = pairwiseDebts([
      {
        shares: [
          { userId: 1, paid: 600, owed: 300 },
          { userId: 2, paid: 300, owed: 300 },
          { userId: 3, paid: 0, owed: 300 },
        ],
      },
    ]);
    expect(ts).toEqual([{ from: 3, to: 1, amount: 300 }]);
  });
});

describe("explainSimplification", () => {
  // deterministic pseudo-random expenses
  const rng = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  const randomExpenses = (seed: number) => {
    const r = rng(seed);
    const people = 2 + Math.floor(r() * 5);
    return Array.from({ length: 1 + Math.floor(r() * 8) }, () => {
      const n = 2 + Math.floor(r() * (people - 1));
      const ids = Array.from({ length: people }, (_, i) => i + 1).sort(() => r() - 0.5).slice(0, n);
      const owed = ids.map(() => 100 + Math.floor(r() * 5000));
      const total = owed.reduce((a, b) => a + b, 0);
      return { shares: ids.map((userId, i) => ({ userId, paid: i === 0 ? total : 0, owed: owed[i] })) };
    });
  };

  it("matches simplifyDebts and reconciles for 300 random groups", () => {
    for (let seed = 1; seed <= 300; seed++) {
      const exps = randomExpenses(seed);
      const net = netBalances(exps);
      const original = pairwiseDebts(exps);
      const x = explainSimplification(net, original);
      expect(x.reconciles).toBe(true);
      expect(x.simplified).toEqual(simplifyDebts(net));
      expect(x.simplified.length).toBeLessThanOrEqual(Math.max(0, [...net.values()].filter((v) => v !== 0).length - 1));
      expect(x.simplifiedTotal).toBeLessThanOrEqual(x.originalTotal);
      // money owed overall = money moved when simplified
      expect(x.simplifiedTotal).toBe([...net.values()].filter((v) => v < 0).reduce((a, v) => a - v, 0));
      for (const p of x.people) {
        expect(p.receivesBefore - p.paysBefore).toBe(p.net);
        expect(p.receivesAfter - p.paysAfter).toBe(p.net);
      }
      // each step's before/after arithmetic chains correctly
      for (const s of x.steps) {
        expect(s.debtorOwedAfter).toBe(s.debtorOwedBefore - s.amount);
        expect(s.creditorDueAfter).toBe(s.creditorDueBefore - s.amount);
        expect(Math.min(s.debtorOwedAfter, s.creditorDueAfter)).toBe(0);
      }
    }
  });

  it("explains a classic chain: A owes B, B owes C → A pays C", () => {
    const net = { 1: -500, 2: 0, 3: 500 };
    const original: Transfer[] = [{ from: 1, to: 2, amount: 500 }, { from: 2, to: 3, amount: 500 }];
    const x = explainSimplification(net, original);
    expect(x.simplified).toEqual([{ from: 1, to: 3, amount: 500 }]);
    expect(x.originalTotal).toBe(1000);
    expect(x.simplifiedTotal).toBe(500);
    expect(x.steps[0]).toMatchObject({ from: 1, to: 3, amount: 500, debtorOwedBefore: 500, creditorDueBefore: 500, debtorOwedAfter: 0, creditorDueAfter: 0 });
    // B is shown (they were in the original debts) even though their net is 0
    expect(x.people.find((p) => p.id === 2)).toMatchObject({ net: 0, receivesBefore: 500, paysBefore: 500, receivesAfter: 0, paysAfter: 0 });
    expect(x.reconciles).toBe(true);
  });

  it("flags inconsistent input instead of hiding it", () => {
    const x = explainSimplification({ 1: -300, 2: 300 }, [{ from: 1, to: 2, amount: 200 }]);
    expect(x.reconciles).toBe(false);
  });
});
