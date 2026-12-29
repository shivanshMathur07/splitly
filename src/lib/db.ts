// Postgres access layer.
//  • SUPABASE_DATABASE_URL, else DATABASE_URL (or POSTGRES_URL, which Neon's Vercel integration sets) → postgres.js over TCP.
//  • Neither set (local dev / tests) → PGlite, an embedded WASM Postgres stored in data/pglite
//    (or in memory when PGLITE_DIR=memory://).
// Queries use "?" placeholders (converted to $1, $2… here) and return plain objects.
// tx() runs a callback in a transaction; every all/get/run inside it joins that transaction
// automatically (tracked with AsyncLocalStorage), so service code stays simple.
import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import path from "node:path";
import { MIGRATIONS } from "./schema";

export type Row = Record<string, unknown>;
export type Param = string | number | boolean | null;

export interface Executor {
  query(sql: string, params: Param[]): Promise<Row[]>;
}
export interface Driver extends Executor {
  kind: "postgres" | "pglite";
  exec(sql: string): Promise<void>;
  transaction<T>(fn: (ex: Executor) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

/** Env vars that can hold the app's connection string, in priority order. SUPABASE_DATABASE_URL comes first
 *  because Neon's Vercel integration owns DATABASE_URL/POSTGRES_URL and they can't be overridden per branch. */
export const DB_URL_VARS = ["SUPABASE_DATABASE_URL", "DATABASE_URL", "POSTGRES_URL"] as const;
export type DbUrlVar = (typeof DB_URL_VARS)[number];

/** Name (never the value) of the env var the connection string comes from, or null for embedded PGlite. */
export function databaseUrlSource(): DbUrlVar | null {
  for (const k of DB_URL_VARS) if (process.env[k]) return k;
  return null;
}

/** Connection string for a real Postgres server, if configured. */
export function databaseUrl(): string | undefined {
  const k = databaseUrlSource();
  return k ? process.env[k] : undefined;
}

/** Where PGlite keeps its files when no DATABASE_URL is set. */
export function pgliteDir(): string {
  const d = process.env.PGLITE_DIR || path.join("data", "pglite");
  if (d.startsWith("memory://")) return d;
  return path.resolve(/*turbopackIgnore: true*/ process.cwd(), d);
}

/** Human-readable description of the database in use (never includes the password). */
export function describeDb(): string {
  const url = databaseUrl();
  if (!url) return `PGlite (embedded Postgres) at ${pgliteDir()}`;
  try {
    const u = new URL(url);
    return `Postgres at ${u.hostname}${u.pathname}`;
  } catch {
    return "Postgres (DATABASE_URL)";
  }
}

/** "SELECT ? , ?" → "SELECT $1, $2". Our SQL never contains a literal "?". */
export function toPg(sql: string): string {
  let i = 0;
  return sql.replace(/\?/g, () => `$${++i}`);
}

// COUNT(*) is bigint and SUM() is numeric in Postgres; all our values fit in a JS number.
const toNum = (x: string) => Number(x);

/** Encrypt the connection to any remote host (Supabase/Neon poolers require TLS); leave localhost alone. */
export function sslFor(url: string): "require" | undefined {
  try {
    const u = new URL(url);
    if (u.searchParams.has("sslmode") || u.searchParams.has("ssl")) return undefined; // the URL already says
    return ["localhost", "127.0.0.1", "::1", "[::1]"].includes(u.hostname) ? undefined : "require";
  } catch {
    return undefined;
  }
}

/** Pooler-safe postgres.js options (exported so tests can guard against regressions). */
export function postgresOptions(url: string) {
  return {
    max: Number(process.env.PG_POOL_MAX || 3),
    idle_timeout: 20,
    connect_timeout: 15,
    // Cap any single query (including pool queue wait) so a network/DB hiccup fails fast instead of
    // hanging a serverless instance until the 300s platform timeout.
    query_timeout: 25,
    ssl: sslFor(url),
    // Pooler-safe: Supabase's Supavisor (port 6543) and Neon's pgbouncer run in *transaction* mode, where a
    // backend connection is shared between clients. So:
    //  - no named prepared statements (prepare: false)
    //  - no query pipelining on a single socket (max_pipeline: 1): postgres.js defaults to 100, which
    //    stalls Supavisor's transaction pooler indefinitely whenever >max queries run concurrently
    //    (e.g. /spending running getSpending + getDailyBrief in parallel), wedging the shared pool.
    //  - no session state (no SET, LISTEN, session advisory locks, temp tables) – only transaction-scoped
    //    features such as pg_advisory_xact_lock inside sql.begin().
    prepare: false,
    max_pipeline: 1,
    onnotice: () => {},
    types: { num: { to: 20, from: [20, 1700], serialize: (x: unknown) => String(x), parse: toNum } },
  };
}

async function postgresDriver(url: string): Promise<Driver> {
  const { default: postgres } = await import("postgres");
  const sql = postgres(url, postgresOptions(url));
  const ex = (s: typeof sql): Executor => ({
    query: async (q, params) => Array.from(await s.unsafe(toPg(q), params as never[])) as Row[],
  });
  return {
    kind: "postgres",
    ...ex(sql),
    exec: async (q) => {
      await sql.unsafe(q);
    },
    transaction: async <T>(fn: (e: Executor) => Promise<T>) => (await sql.begin((t) => fn(ex(t as unknown as typeof sql)))) as T,
    close: () => sql.end({ timeout: 5 }),
  };
}

export async function pgliteDriver(dir: string): Promise<Driver> {
  const { PGlite } = await import("@electric-sql/pglite");
  if (!dir.startsWith("memory://")) fs.mkdirSync(dir, { recursive: true });
  const db = await PGlite.create(dir, { parsers: { 20: toNum, 1700: toNum } });
  const ex = (d: { query: typeof db.query }): Executor => ({
    query: async (q, params) => (await d.query<Row>(toPg(q), params)).rows,
  });
  return {
    kind: "pglite",
    ...ex(db),
    exec: async (q) => {
      await db.exec(q);
    },
    transaction: <T>(fn: (e: Executor) => Promise<T>) => db.transaction((t) => fn(ex(t))),
    close: () => db.close(),
  };
}

/** Highest migration version this build knows about. */
export const LATEST_MIGRATION = Math.max(...MIGRATIONS.map((m) => m.version));

/**
 * Supabase exposes every table in the public schema through its Data API (PostgREST) to the public "anon" and
 * "authenticated" roles. Splitly never uses that API – it connects directly as the owner role – so we lock the
 * tables down: row level security ON with no policies (the API sees nothing) and no grants for those roles.
 * The owner role bypasses RLS, so the app is unaffected. A no-op on databases without an "anon" role
 * (Neon, PGlite, plain Postgres). Idempotent; also covers tables created by future migrations.
 */
const UNLOCKED_TABLES_SQL = `SELECT COUNT(*) AS n FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
  WHERE ns.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity
  AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')`;

/** Tables added by later migrations that must always end up behind row level security on Supabase. */
export const RLS_LOCKED_TABLES = ["user_bank_accounts", "sms_webhook_configs", "sms_ingest_logs", "push_subscriptions"] as const;

async function lockDownPublicSchema(d: Executor): Promise<number> {
  const tables = await d.query(
    `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
     WHERE ns.nspname = 'public' AND c.relkind IN ('r','p') AND NOT c.relrowsecurity
     AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon')`,
    [],
  );
  const names = new Set(tables.map((t) => String(t.name)));
  if (names.size) {
    const listed = await d.query(
      `SELECT c.relname AS name FROM pg_class c JOIN pg_namespace ns ON ns.oid = c.relnamespace
        WHERE ns.nspname = 'public' AND c.relname IN (${RLS_LOCKED_TABLES.map((t) => "'" + t + "'").join(", ")})`,
      [],
    );
    for (const t of listed) names.add(String(t.name));
  }
  for (const name of names) await d.query(`ALTER TABLE public."${name.replace(/"/g, '""')}" ENABLE ROW LEVEL SECURITY`, []);
  if (tables.length) {
    for (const stmt of [
      "REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated",
      "REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated",
      "REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated",
      "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated",
      "ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated",
    ]) {
      try {
        await d.query(stmt, []);
      } catch {
        /* a role may not exist or the grant may be owned by someone else; RLS above is what matters */
      }
    }
  }
  return tables.length;
}

/**
 * Cold-start fast path: one round trip that tells us the schema is current (and, on Supabase, already locked
 * down), so a new serverless instance can skip the CREATE TABLE IF NOT EXISTS + full version scan. Any error
 * (e.g. a brand-new database without schema_migrations) falls back to the full migrate().
 */
async function schemaIsCurrent(d: Driver): Promise<boolean> {
  try {
    const [r] = await d.query(
      `SELECT (SELECT MAX(version) FROM schema_migrations) AS v, (${UNLOCKED_TABLES_SQL.replace(/\s+/g, " ")}) AS unlocked`,
      [],
    );
    return Number(r?.v ?? 0) >= LATEST_MIGRATION && Number(r?.unlocked ?? 0) === 0;
  } catch {
    return false;
  }
}

/** Apply pending migrations (idempotent; safe if several cold starts race, thanks to an advisory lock). */
export async function migrate(d: Driver, migrations = MIGRATIONS): Promise<number[]> {
  if (migrations === MIGRATIONS && (await schemaIsCurrent(d))) return [];
  await d.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())`);
  const done = new Set((await d.query("SELECT version FROM schema_migrations", [])).map((r) => Number(r.version)));
  const pending = migrations.filter((m) => !done.has(m.version));
  const applied: number[] = [];
  if (pending.length) {
    await d.transaction(async (ex) => {
      await ex.query("SELECT pg_advisory_xact_lock(724501)", []);
      const now = new Set((await ex.query("SELECT version FROM schema_migrations", [])).map((r) => Number(r.version)));
      for (const m of pending) {
        if (now.has(m.version)) continue;
        // multi-statement SQL can't take parameters, so run each statement on its own
        for (const stmt of splitSql(m.sql)) await ex.query(stmt, []);
        await ex.query("INSERT INTO schema_migrations (version, name) VALUES (?, ?)", [m.version, m.name]);
        applied.push(m.version);
      }
    });
  }
  await lockDownPublicSchema(d);
  return applied;
}

/** Split a migration into statements on ";" at line ends, keeping $$-quoted bodies intact. */
function splitSql(sql: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inDollar = false;
  for (const line of sql.split("\n")) {
    if (/^\s*--/.test(line) && !inDollar) continue;
    cur += line + "\n";
    if ((line.match(/\$\$/g)?.length ?? 0) % 2 === 1) inDollar = !inDollar;
    if (!inDollar && /;\s*(--.*)?$/.test(line)) {
      if (cur.trim()) out.push(cur.trim());
      cur = "";
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

export async function openDb(): Promise<Driver> {
  const url = databaseUrl();
  if (!url && process.env.VERCEL)
    throw new Error(
      "SUPABASE_DATABASE_URL / DATABASE_URL / POSTGRES_URL is not set. On Vercel, add the Neon integration (Storage → Neon) or set DATABASE_URL in Project → Settings → Environment Variables.",
    );
  const d = url ? await postgresDriver(url) : await pgliteDriver(pgliteDir());
  try {
    await migrate(d);
  } catch (e) {
    await d.close().catch(() => {});
    throw e;
  }
  return d;
}

const g = globalThis as unknown as { __splitlyDb?: Promise<Driver> };

/** Shared driver (cached on globalThis so dev hot-reload doesn't open the database twice). */
export function db(): Promise<Driver> {
  if (!g.__splitlyDb) {
    g.__splitlyDb = openDb();
    g.__splitlyDb.catch(() => (g.__splitlyDb = undefined)); // retry on the next request after a failure
  }
  return g.__splitlyDb;
}

/**
 * Open the shared connection and run a trivial query, timing both. Used by instrumentation (to
 * wake Neon early on a cold start) and by /api/health. Never throws.
 */
export async function warmDb(): Promise<{ ok: boolean; openMs: number; queryMs: number; error?: string }> {
  const t0 = performance.now();
  try {
    const d = await db();
    const t1 = performance.now();
    await d.query("SELECT 1", []);
    const t2 = performance.now();
    return { ok: true, openMs: Math.round(t1 - t0), queryMs: Math.round(t2 - t1) };
  } catch (e) {
    return { ok: false, openMs: Math.round(performance.now() - t0), queryMs: 0, error: (e as Error).message };
  }
}

/** Whether the configured host is a connection pooler (Neon "-pooler" or Supabase "pooler.supabase.com"). No secrets. */
export function usesPooler(): boolean | null {
  const url = databaseUrl();
  if (!url) return null;
  try {
    const h = new URL(url).hostname;
    return h.includes("-pooler") || h.includes(".pooler.");
  } catch {
    return null;
  }
}

/** Which Postgres host family is configured (derived from the hostname only). */
export function dbProvider(): "supabase" | "neon" | "other" | "embedded" {
  const url = databaseUrl();
  if (!url) return "embedded";
  try {
    const h = new URL(url).hostname;
    if (h.endsWith(".supabase.com") || h.endsWith(".supabase.co")) return "supabase";
    if (h.endsWith(".neon.tech")) return "neon";
  } catch {}
  return "other";
}

/** Close the shared connection (used by scripts and tests). */
export async function closeDb() {
  const p = g.__splitlyDb;
  g.__splitlyDb = undefined;
  if (p) await (await p).close();
}

const txStore = new AsyncLocalStorage<Executor>();
const executor = async (): Promise<Executor> => txStore.getStore() ?? (await db());

export async function all<T = Row>(sql: string, ...params: Param[]): Promise<T[]> {
  return (await (await executor()).query(sql, params)) as T[];
}
export async function get<T = Row>(sql: string, ...params: Param[]): Promise<T | undefined> {
  return (await all<T>(sql, ...params))[0];
}
export async function run(sql: string, ...params: Param[]): Promise<void> {
  await (await executor()).query(sql, params);
}
/** INSERT … and return the new row's id. */
export async function insert(sql: string, ...params: Param[]): Promise<number> {
  const rows = await all<{ id: number }>(`${sql} RETURNING id`, ...params);
  return Number(rows[0].id);
}

/** Run fn inside a transaction. Nested calls join the outer transaction. */
export async function tx<T>(fn: () => Promise<T>): Promise<T> {
  if (txStore.getStore()) return fn();
  const d = await db();
  return d.transaction((ex) => txStore.run(ex, fn));
}
