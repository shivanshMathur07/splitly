import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db, LATEST_MIGRATION, migrate, usesPooler, warmDb } from "../src/lib/db";

afterAll(() => closeDb());

describe("cold-start helpers", () => {
  it("warmDb opens the database and runs a query", async () => {
    const r = await warmDb();
    expect(r.ok).toBe(true);
    expect(r.openMs).toBeGreaterThanOrEqual(0);
  });

  it("migrate() is a no-op once the schema is current (fast path)", async () => {
    const d = await db();
    expect(await migrate(d)).toEqual([]);
    const [r] = await d.query("SELECT MAX(version) AS v FROM schema_migrations", []);
    expect(Number(r.v)).toBe(LATEST_MIGRATION);
  });

  it("usesPooler only reports the host shape", () => {
    const saved = { d: process.env.DATABASE_URL, p: process.env.POSTGRES_URL };
    try {
      delete process.env.POSTGRES_URL;
      process.env.DATABASE_URL = "postgres://u:p@ep-abc-123-pooler.ap-southeast-1.aws.neon.tech/db";
      expect(usesPooler()).toBe(true);
      process.env.DATABASE_URL = "postgres://u:p@ep-abc-123.ap-southeast-1.aws.neon.tech/db";
      expect(usesPooler()).toBe(false);
      delete process.env.DATABASE_URL;
      expect(usesPooler()).toBeNull();
    } finally {
      if (saved.d === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved.d;
      if (saved.p !== undefined) process.env.POSTGRES_URL = saved.p;
    }
  });
});
