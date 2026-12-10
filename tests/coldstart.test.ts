import { afterAll, describe, expect, it } from "vitest";
import { closeDb, databaseUrl, databaseUrlSource, db, dbProvider, LATEST_MIGRATION, migrate, pgliteDriver, sslFor, usesPooler, warmDb } from "../src/lib/db";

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

  it("usesPooler/dbProvider recognise Supabase and Neon hosts", () => {
    const saved = process.env.DATABASE_URL;
    try {
      process.env.DATABASE_URL = "postgresql://postgres.abcd:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres";
      expect(usesPooler()).toBe(true);
      expect(dbProvider()).toBe("supabase");
      process.env.DATABASE_URL = "postgres://u:p@ep-abc-pooler.ap-southeast-1.aws.neon.tech/db";
      expect(dbProvider()).toBe("neon");
      process.env.DATABASE_URL = "postgres://u:p@db.example.com/db";
      expect(usesPooler()).toBe(false);
      expect(dbProvider()).toBe("other");
    } finally {
      if (saved === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = saved;
    }
  });

  it("sslFor requires TLS for remote hosts only", () => {
    expect(sslFor("postgresql://u:p@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres")).toBe("require");
    expect(sslFor("postgres://u:p@localhost:5432/db")).toBeUndefined();
    expect(sslFor("postgres://u:p@127.0.0.1/db")).toBeUndefined();
    expect(sslFor("postgres://u:p@host.neon.tech/db?sslmode=require")).toBeUndefined(); // URL already decides
  });

  it("locks every public table with RLS (no policies) when a Supabase-style anon role exists", async () => {
    const d = await pgliteDriver("memory://");
    try {
      await d.exec("CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN;");
      await migrate(d);
      const open = await d.query("SELECT relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND NOT c.relrowsecurity", []);
      expect(open).toEqual([]);
      const policies = await d.query("SELECT 1 FROM pg_policies WHERE schemaname='public'", []);
      expect(policies).toEqual([]);
      const grants = await d.query("SELECT 1 FROM information_schema.role_table_grants WHERE grantee IN ('anon','authenticated') AND table_schema='public'", []);
      expect(grants).toEqual([]);
      // a table created later (e.g. by a future migration) is caught on the next migrate()
      await d.exec("CREATE TABLE later_table (id int)");
      await migrate(d);
      const [r] = await d.query("SELECT relrowsecurity AS rls FROM pg_class WHERE relname='later_table'", []);
      expect(r.rls).toBe(true);
    } finally {
      await d.close();
    }
  });

  it("does not touch RLS on databases without an anon role", async () => {
    const d = await db();
    const rows = await d.query("SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relkind='r' AND c.relrowsecurity", []);
    expect(rows).toEqual([]);
  });

  it("prefers SUPABASE_DATABASE_URL, then DATABASE_URL, then POSTGRES_URL", () => {
    const keys = ["SUPABASE_DATABASE_URL", "DATABASE_URL", "POSTGRES_URL"] as const;
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of keys) delete process.env[k];
      expect(databaseUrlSource()).toBeNull();
      expect(databaseUrl()).toBeUndefined();
      process.env.POSTGRES_URL = "postgres://u:p@c.neon.tech/db";
      expect(databaseUrlSource()).toBe("POSTGRES_URL");
      process.env.DATABASE_URL = "postgres://u:p@b-pooler.neon.tech/db";
      expect(databaseUrlSource()).toBe("DATABASE_URL");
      expect(dbProvider()).toBe("neon");
      process.env.SUPABASE_DATABASE_URL = "postgresql://postgres.x:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres";
      expect(databaseUrlSource()).toBe("SUPABASE_DATABASE_URL");
      expect(databaseUrl()).toBe(process.env.SUPABASE_DATABASE_URL);
      expect(dbProvider()).toBe("supabase");
      process.env.SUPABASE_DATABASE_URL = ""; // empty counts as unset
      expect(databaseUrlSource()).toBe("DATABASE_URL");
    } finally {
      for (const k of keys) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  });
});
