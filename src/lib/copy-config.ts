// Config checks for the one-off Neon → Supabase copy route (supabase-copy branch only).
// Pure functions so they can be unit-tested; nothing here ever returns or logs a connection string.
import crypto from "node:crypto";

type Env = Record<string, string | undefined>;
export type CopyEndpoints =
  | { ok: true; sourceVar: "DATABASE_URL_UNPOOLED" | "DATABASE_URL"; source: string; target: string }
  | { ok: false; reason: string };

const hostOf = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.hostname}:${x.port || "5432"}${x.pathname}`;
  } catch {
    return null;
  }
};

/** Source = Neon (DATABASE_URL_UNPOOLED, else DATABASE_URL); target = SUPABASE_DATABASE_URL. */
export function copyEndpoints(env: Env): CopyEndpoints {
  const target = env.SUPABASE_DATABASE_URL;
  if (!target) return { ok: false, reason: "SUPABASE_DATABASE_URL is not set" };
  const sourceVar = env.DATABASE_URL_UNPOOLED ? "DATABASE_URL_UNPOOLED" : env.DATABASE_URL ? "DATABASE_URL" : null;
  if (!sourceVar) return { ok: false, reason: "no Neon source (DATABASE_URL_UNPOOLED / DATABASE_URL)" };
  const source = env[sourceVar]!;
  const sh = hostOf(source), th = hostOf(target);
  if (!sh || !th) return { ok: false, reason: "unparseable connection string" };
  if (source === target || sh === th) return { ok: false, reason: "source and target are the same database" };
  const sHost = new URL(source).hostname, tHost = new URL(target).hostname;
  if (!sHost.endsWith(".neon.tech")) return { ok: false, reason: "source is not a Neon host" };
  if (!(tHost.endsWith(".supabase.com") || tHost.endsWith(".supabase.co"))) return { ok: false, reason: "target is not a Supabase host" };
  return { ok: true, sourceVar, source, target };
}

/** Expected x-copy-token: SHA-256 (hex) of SUPABASE_DATABASE_URL. */
export function expectedCopyToken(env: Env): string | null {
  const t = env.SUPABASE_DATABASE_URL;
  return t ? crypto.createHash("sha256").update(t).digest("hex") : null;
}

export function copyTokenOk(env: Env, got: string | null): boolean {
  const want = expectedCopyToken(env);
  if (!want || !got) return false;
  const a = Buffer.from(got), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
