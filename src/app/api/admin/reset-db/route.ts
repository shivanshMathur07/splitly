// ONE-OFF tool (supabase-copy branch only, never on main): empties every app data table in the Supabase
// database (the one SUPABASE_DATABASE_URL points at), keeping the schema, the migration history and the
// seeded categories, resetting identity sequences, and re-asserting the RLS lockdown. Never touches Neon.
// Guarded by x-copy-token = SHA-256(SUPABASE_DATABASE_URL). POST ?confirm=empty-supabase to run; GET only reports.
import { NextResponse } from "next/server";
import { databaseUrlSource, db, dbProvider } from "@/lib/db";
import { copyTokenOk } from "@/lib/copy-config";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const KEEP = new Set(["categories", "schema_migrations"]);
const qi = (n: string) => `"${n.replace(/"/g, '""')}"`;

async function report() {
  const d = await db(); // also applies migrations + RLS lockdown if missing
  const tables = (await d.query(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`, [])).map((r) => String(r.t));
  const counts: Record<string, number> = {};
  for (const t of tables) counts[t] = Number((await d.query(`SELECT COUNT(*)::int AS n FROM public.${qi(t)}`, []))[0].n);
  const seqs = await d.query(
    `SELECT sequencename AS s, last_value AS last FROM pg_sequences WHERE schemaname = 'public' ORDER BY 1`, []);
  const [rls] = await d.query(
    `SELECT COUNT(*) FILTER (WHERE c.relrowsecurity)::int AS rls_on, COUNT(*) FILTER (WHERE NOT c.relrowsecurity)::int AS rls_off
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'`, []);
  const [g] = await d.query(
    `SELECT (SELECT COUNT(*)::int FROM information_schema.role_table_grants WHERE table_schema = 'public' AND grantee IN ('anon','authenticated')) AS table_grants,
            (SELECT COUNT(*)::int FROM information_schema.usage_privileges WHERE object_schema = 'public' AND grantee IN ('anon','authenticated')) AS sequence_grants,
            (SELECT COUNT(*)::int FROM pg_policies WHERE schemaname = 'public') AS policies`, []);
  const migrations = (await d.query("SELECT version FROM schema_migrations ORDER BY 1", [])).map((r) => Number(r.version));
  return { counts, sequences: seqs.map((s) => ({ name: s.s, last_value: s.last })), rls, apiRoleAccess: g, migrations };
}

export async function GET(req: Request) {
  if (!copyTokenOk(process.env, req.headers.get("x-copy-token"))) return new NextResponse("Not found", { status: 404 });
  try {
    if (databaseUrlSource() !== "SUPABASE_DATABASE_URL" || dbProvider() !== "supabase") throw new Error("not running on Supabase");
    return NextResponse.json({ ok: true, mode: "report", ...(await report()) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message.slice(0, 300) }, { status: 500 });
  }
}

export async function POST(req: Request) {
  if (!copyTokenOk(process.env, req.headers.get("x-copy-token"))) return new NextResponse("Not found", { status: 404 });
  try {
    if (databaseUrlSource() !== "SUPABASE_DATABASE_URL" || dbProvider() !== "supabase") throw new Error("not running on Supabase");
    if (new URL(req.url).searchParams.get("confirm") !== "empty-supabase") throw new Error("missing confirm=empty-supabase");
    const d = await db();
    const doomed = (await d.query(`SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public' ORDER BY 1`, []))
      .map((r) => String(r.t))
      .filter((t) => !KEEP.has(t));
    await d.transaction(async (ex) => {
      await ex.query(`TRUNCATE ${doomed.map((t) => `public.${qi(t)}`).join(", ")} RESTART IDENTITY`, []);
    });
    return NextResponse.json({ ok: true, mode: "reset", emptied: doomed, ...(await report()) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return NextResponse.json({ ok: false, error: (e as Error).message.slice(0, 300) }, { status: 500 });
  }
}
