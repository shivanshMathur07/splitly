// Demo data used by `npm run setup` / `npm run seed`.
import { get, run } from "../src/lib/db";
import { addDays, todayIST } from "../src/lib/time";
import * as svc from "../src/lib/services";
import * as personal from "../src/lib/personal";

const daysAgo = (n: number) => addDays(todayIST(), -n);
const cat = async (name: string) => (await get<{ id: number }>("SELECT id FROM categories WHERE name = ?", name))?.id ?? 1;

export async function seedDemo(ownerEmail = "shivansh@example.com") {
  const mk = async (email: string, name: string) => {
    const u = await svc.findOrCreateUser(email, name);
    await run("UPDATE users SET joined_at = COALESCE(joined_at, utc_now()) WHERE id = ?", u.id);
    return u.id;
  };
  const me = await mk(ownerEmail, "Shivansh");
  const asha = await mk("asha@example.com", "Asha");
  const rahul = await mk("rahul@example.com", "Rahul");
  const meera = await mk("meera@example.com", "Meera");

  // Trip group with every split type
  const goa = await svc.createGroup(me, { name: "Goa trip", type: "trip", currency: "INR", simplify: true });
  for (const u of [asha, rahul, meera]) await svc.addMember(goa, u, me);
  const all4 = [me, asha, rahul, meera];
  const add = async (actor: number, groupId: number | null, e: Omit<svc.ExpenseInput, "groupId">) => await svc.createExpense(actor, { groupId, ...e });

  await add(me, goa, {
    description: "Villa booking", amount: 2400000, currency: "INR", date: daysAgo(40), categoryId: await cat("Hotels"),
    splitType: "equal", participants: all4.map((userId) => ({ userId, value: 0 })), payers: [{ userId: me, paid: 2400000 }], seed: 1,
  });
  await add(asha, goa, {
    description: "Flights BLR → GOI", amount: 1859900, currency: "INR", date: daysAgo(41), categoryId: await cat("Flights"),
    splitType: "exact",
    participants: [{ userId: me, value: 465000 }, { userId: asha, value: 465000 }, { userId: rahul, value: 464900 }, { userId: meera, value: 465000 }],
    payers: [{ userId: asha, paid: 1859900 }], seed: 2,
  });
  await add(rahul, goa, {
    description: "Seafood dinner", amount: 640000, currency: "INR", date: daysAgo(38), categoryId: await cat("Dining out"),
    splitType: "percent",
    participants: [{ userId: me, value: 3000 }, { userId: asha, value: 2000 }, { userId: rahul, value: 3000 }, { userId: meera, value: 2000 }],
    payers: [{ userId: rahul, paid: 640000 }], seed: 3,
  });
  await add(meera, goa, {
    description: "Scooter rentals", amount: 360000, currency: "INR", date: daysAgo(39), categoryId: await cat("Cabs & rides"),
    splitType: "shares", participants: [{ userId: me, value: 100 }, { userId: asha, value: 100 }, { userId: rahul, value: 200 }, { userId: meera, value: 200 }],
    payers: [{ userId: meera, paid: 360000 }], seed: 4,
  });
  await add(me, goa, {
    description: "Groceries & drinks", amount: 412550, currency: "INR", date: daysAgo(37), categoryId: await cat("Groceries"),
    splitType: "adjustment", participants: [{ userId: me, value: 0 }, { userId: asha, value: 0 }, { userId: rahul, value: 50000 }, { userId: meera, value: 0 }],
    payers: [{ userId: me, paid: 212550 }, { userId: asha, paid: 200000 }], seed: 5,
  });
  await add(asha, goa, {
    description: "Parasailing", amount: 12000, currency: "USD", date: daysAgo(36), categoryId: await cat("Sports"),
    splitType: "equal", participants: [asha, rahul, meera].map((userId) => ({ userId, value: 0 })), payers: [{ userId: asha, paid: 12000 }], seed: 6,
  });
  await svc.recordPayment(rahul, { groupId: goa, from: rahul, to: me, amount: 300000, currency: "INR", date: daysAgo(30) });

  // Flat group, monthly bills
  const flat = await svc.createGroup(me, { name: "Flat 302", type: "home", currency: "INR", simplify: false });
  await svc.addMember(flat, asha, me);
  for (const [i, m] of [[60, "Rent"], [30, "Rent"], [2, "Rent"]].entries()) {
    await add(me, flat, {
      description: `${m[1]} — month ${i + 1}`, amount: 3600000, currency: "INR", date: daysAgo(m[0] as number), categoryId: await cat("Rent"),
      splitType: "equal", participants: [me, asha].map((userId) => ({ userId, value: 0 })), payers: [{ userId: me, paid: 3600000 }], seed: 10 + i,
    });
  }
  await add(asha, flat, {
    description: "Electricity bill", amount: 284733, currency: "INR", date: daysAgo(12), categoryId: await cat("Electricity"),
    splitType: "equal", participants: [me, asha].map((userId) => ({ userId, value: 0 })), payers: [{ userId: asha, paid: 284733 }], seed: 20,
  });
  await add(asha, flat, {
    description: "Wi-Fi", amount: 99900, currency: "INR", date: daysAgo(10), categoryId: await cat("Internet & phone"),
    splitType: "equal", participants: [me, asha].map((userId) => ({ userId, value: 0 })), payers: [{ userId: asha, paid: 99900 }], seed: 21,
  });

  // Friend-to-friend (no group)
  await svc.makeFriends(me, meera);
  await add(meera, null, {
    description: "Movie night", amount: 98000, currency: "INR", date: daysAgo(5), categoryId: await cat("Movies & events"),
    splitType: "equal", participants: [me, meera].map((userId) => ({ userId, value: 0 })), payers: [{ userId: meera, paid: 98000 }], seed: 30,
  });

  // Personal (not shared) spends for the owner — over the last few months
  const mine: [number, string, number, string, string][] = [
    [0, "Petrol", 120000, "Fuel", "upi"], [1, "Swiggy dinner", 38500, "Food delivery", "upi"], [2, "Blinkit — fruits & milk", 46200, "Quick commerce", "upi"],
    [3, "Jio recharge", 69900, "Mobile recharge", "upi"], [4, "Gym membership", 250000, "Gym & fitness", "card"], [6, "Metro card top-up", 50000, "Auto & metro", "upi"],
    [8, "Netflix", 64900, "OTT & streaming", "card"], [9, "Haircut", 35000, "Salon & haircut", "cash"], [11, "Car EMI", 1450000, "Vehicle loan EMI", "netbanking"],
    [14, "Pharmacy", 82000, "Medicines & pharmacy", "upi"], [17, "FASTag recharge", 100000, "FASTag recharge", "upi"], [21, "Zomato lunch", 31200, "Food delivery", "upi"],
    [33, "Petrol", 110000, "Fuel", "upi"], [35, "Car EMI", 1450000, "Vehicle loan EMI", "netbanking"], [38, "Birthday gift for Anu", 180000, "Birthday & anniversary", "card"],
    [47, "Doctor consult", 90000, "Doctor & consultation", "cash"], [63, "Car EMI", 1450000, "Vehicle loan EMI", "netbanking"], [66, "Online course", 399900, "Online courses", "card"],
  ];
  for (const [d, description, amount, category, method] of mine)
    await personal.createPersonalExpense(me, { description, amount, currency: "INR", date: daysAgo(d), categoryId: await cat(category), method });
  return { ownerEmail, groups: [goa, flat] };
}
