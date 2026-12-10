// ONE-OFF migration tool (lives only on the `supabase-copy` branch, never on main): copies every app
// table from the Neon database (DATABASE_URL_UNPOOLED, else DATABASE_URL, opened READ ONLY in a REPEATABLE READ snapshot)
// into the database the app is configured for (SUPABASE_DATABASE_URL), then verifies row counts and a
// content checksum per table. Guarded by x-copy-token = SHA-256(SUPABASE_DATABASE_URL). Returns only counts/booleans, never rows.
//   GET  ?mode=inspect   – compare source vs target, change nothing
//   POST ?mode=copy      – replace the target's data with the source's
import { NextResponse } from "next/server";
import { databaseUrlSource, db, sslFor } from "@/lib/db";
import { copyEndpoints, copyTokenOk } from "@/lib/copy-config";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

type Q = (sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;
const qi = (n: string) => `"${n.replace(/"/g, '""')}"`;
async function run(req: Request, mode: "inspect" | "copy") {
  void req;
  const ep = copyEndpoints(process.env);
  if (!ep.ok) throw new Error(ep.reason);
  if (databaseUrlSource() !== "SUPABASE_DATABASE_URL") throw new Error("app is not using SUPABASE_DATABASE_URL");
  const srcUrl = ep.source;
  const { default: postgres } = await import("postgres");
  const src = postgres(srcUrl, { max: 1, ssl: sslFor(srcUrl), prepare: false, connect_timeout: 30, onnotice: () => {} });
  const report: Record<string, unknown> = { mode, sourceVar: ep.sourceVar, targetVar: "SUPABASE_DATABASE_URL" };
  try {
    const target = await db(); // runs migrations (+ RLS lockdown) on the target if needed
    const tq: Q = (sql, params = []) => target.query(sql, params as never[]);
    const tables = async (q: Q) =>
      (await q(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'schema_migrations' ORDER BY 1`)).map((r) => String(r.t));
    const cols = async (q: Q, t: string) =>
      (await q(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema='public' AND table_name = $1 ORDER BY ordinal_position`, [t])).map((r) => String(r.c));

    await src.begin("isolation level repeatable read read only", async (stx) => {
      const sx: Q = async (sql, params = []) => Array.from(await stx.unsafe(sql, params as never[])) as Record<string, unknown>[];
      const srcTables = await tables(sx);
      const tgtTables = await tables(tq);
      const missing = srcTables.filter((t) => !tgtTables.includes(t));
      report.sourceOnlyTables = missing;
      report.targetOnlyTables = tgtTables.filter((t) => !srcTables.includes(t));
      report.sourceMigrations = (await sx("SELECT version FROM schema_migrations ORDER BY 1")).map((r) => Number(r.version));
      report.targetMigrationsBefore = (await tq("SELECT version FROM schema_migrations ORDER BY 1")).map((r) => Number(r.version));
      if (missing.length) throw new Error("source has tables the target lacks: " + missing.join(","));

      // parents before children (FK order, ignoring self-references)
      const fks = await tq(
        `SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent FROM pg_constraint c
         JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = 'public' AND c.conrelid <> c.confrelid`,
      );
      const strip = (x: unknown) => String(x).replace(/^public\./, "").replace(/^"|"$/g, "");
      const deps = new Map(srcTables.map((t) => [t, new Set<string>()]));
      for (const f of fks) deps.get(strip(f.child))?.add(strip(f.parent));
      const order: string[] = [];
      while (order.length < srcTables.length) {
        const next = srcTables.filter((t) => !order.includes(t) && [...(deps.get(t) ?? [])].every((p) => order.includes(p) || !deps.has(p)));
        if (!next.length) throw new Error("cyclic foreign keys");
        order.push(...next);
      }

      const colMap = new Map<string, string[]>();
      for (const t of order) {
        const sc = await cols(sx, t), tc = await cols(tq, t);
        const lacking = sc.filter((c) => !tc.includes(c));
        if (lacking.length) throw new Error(`target table ${t} lacks columns: ${lacking.join(",")}`);
        colMap.set(t, sc);
      }
      const fingerprint = async (q: Q, t: string) => {
        const list = colMap.get(t)!.map(qi).join(", ");
        const [r] = await q(
          `SELECT COUNT(*)::int AS n, COALESCE(md5(string_agg(x.r, '|' ORDER BY x.r)), '') AS h FROM (SELECT row(${list})::text AS r FROM public.${qi(t)}) x`,
        );
        return { n: Number(r.n), h: String(r.h) };
      };

      if (mode === "copy") {
        await target.transaction(async (ex) => {
          await ex.query(`TRUNCATE ${order.map((t) => `public.${qi(t)}`).join(", ")} RESTART IDENTITY CASCADE`, []);
          for (const t of order) {
            const [{ j }] = await sx(`SELECT COALESCE(json_agg(x), '[]'::json)::text AS j FROM public.${qi(t)} x`);
            const list = colMap.get(t)!.map(qi).join(", ");
            await ex.query(`INSERT INTO public.${qi(t)} (${list}) SELECT ${list} FROM json_populate_recordset(null::public.${qi(t)}, CAST(CAST(? AS text) AS json))`, [String(j)]);
          }
          // keep SERIAL sequences ahead of the copied ids
          for (const t of order) {
            for (const c of colMap.get(t)!) {
              const [s] = await ex.query(`SELECT pg_get_serial_sequence(?, ?) AS s`, [`public.${qi(t)}`, c]);
              if (!s?.s) continue;
              await ex.query(`SELECT setval(?, COALESCE((SELECT MAX(${qi(c)}) FROM public.${qi(t)}), 1), (SELECT COUNT(*) > 0 FROM public.${qi(t)}))`, [String(s.s)]);
            }
          }
          // mirror the migration history exactly
          await ex.query(`DELETE FROM schema_migrations`, []);
          for (const m of await sx("SELECT version, name, applied_at::text AS at FROM schema_migrations ORDER BY 1"))
            await ex.query(`INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?::timestamptz)`, [Number(m.version), String(m.name), String(m.at)]);
        });
      }

      const result: Record<string, unknown> = {};
      let allMatch = true;
      for (const t of order) {
        const a = await fingerprint(sx, t), b = await fingerprint(tq, t);
        const match = a.n === b.n && a.h === b.h;
        if (mode === "copy" && !match) allMatch = false;
        result[t] = { source: a.n, target: b.n, same: match };
      }
      report.tables = result;
      report.allTablesMatch = mode === "copy" ? allMatch : null;
      report.targetMigrationsAfter = (await tq("SELECT version FROM schema_migrations ORDER BY 1")).map((r) => Number(r.version));
      const [rls] = await tq(
        `SELECT COUNT(*) FILTER (WHERE c.relrowsecurity)::int AS rls_on, COUNT(*) FILTER (WHERE NOT c.relrowsecurity)::int AS rls_off
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`,
      );
      report.rls = rls;
      const [g] = await tq(
        `SELECT
           (SELECT COUNT(*)::int FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')) AS table_grants,
           (SELECT COUNT(*)::int FROM information_schema.usage_privileges WHERE object_schema = 'public' AND grantee IN ('anon','authenticated')) AS sequence_grants,
           (SELECT COUNT(*)::int FROM pg_policies WHERE schemaname = 'public') AS policies,
           (SELECT COUNT(*)::int FROM pg_roles WHERE rolname IN ('anon','authenticated')) AS api_roles`,
      );
      report.apiRoleAccess = g;
    });
    return report;
  } finally {
    await src.end({ timeout: 5 });
  }
}

async function handle(req: Request, mode: "inspect" | "copy") {
  if (!copyTokenOk(process.env, req.headers.get("x-copy-token"))) return new NextResponse("Not found", { status: 404 });
  try {
    return NextResponse.json({ ok: true, ...(await run(req, mode)) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message.slice(0, 300) }, { status: 500 });
  }
}

export const GET = (req: Request) => handle(req, "inspect");
export const POST = (req: Request) => handle(req, new URL(req.url).searchParams.get("mode") === "copy" ? "copy" : "inspect");
