import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { copyEndpoints, copyTokenOk, expectedCopyToken } from "../src/lib/copy-config";

const NEON_DIRECT = "postgresql://u:p@ep-abc-123.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
const NEON_POOLED = "postgresql://u:p@ep-abc-123-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require";
const SUPA = "postgresql://postgres.ref:pw@aws-0-ap-southeast-1.pooler.supabase.com:6543/postgres";

describe("copy route config", () => {
  it("uses DATABASE_URL_UNPOOLED as source when present, else DATABASE_URL; target is SUPABASE_DATABASE_URL", () => {
    const a = copyEndpoints({ DATABASE_URL_UNPOOLED: NEON_DIRECT, DATABASE_URL: NEON_POOLED, SUPABASE_DATABASE_URL: SUPA });
    expect(a).toMatchObject({ ok: true, sourceVar: "DATABASE_URL_UNPOOLED", source: NEON_DIRECT, target: SUPA });
    const b = copyEndpoints({ DATABASE_URL: NEON_POOLED, SUPABASE_DATABASE_URL: SUPA });
    expect(b).toMatchObject({ ok: true, sourceVar: "DATABASE_URL", source: NEON_POOLED });
  });

  it("refuses when the target is missing", () => {
    expect(copyEndpoints({ DATABASE_URL: NEON_POOLED })).toEqual({ ok: false, reason: "SUPABASE_DATABASE_URL is not set" });
    expect(copyEndpoints({ DATABASE_URL: NEON_POOLED, SUPABASE_DATABASE_URL: "" }).ok).toBe(false);
  });

  it("refuses when source and target are the same database", () => {
    expect(copyEndpoints({ DATABASE_URL: SUPA, SUPABASE_DATABASE_URL: SUPA }).ok).toBe(false);
    const sameHostDifferentPassword = SUPA.replace(":pw@", ":other@");
    const r = copyEndpoints({ DATABASE_URL: sameHostDifferentPassword, SUPABASE_DATABASE_URL: SUPA });
    expect(r).toEqual({ ok: false, reason: "source and target are the same database" });
  });

  it("refuses a non-Neon source or a non-Supabase target", () => {
    expect(copyEndpoints({ DATABASE_URL: "postgres://u:p@db.example.com/x", SUPABASE_DATABASE_URL: SUPA }).ok).toBe(false);
    expect(copyEndpoints({ DATABASE_URL: NEON_POOLED, SUPABASE_DATABASE_URL: "postgres://u:p@db.example.com/x" }).ok).toBe(false);
  });

  it("guard token is the SHA-256 of SUPABASE_DATABASE_URL", () => {
    const env = { SUPABASE_DATABASE_URL: SUPA, DATABASE_URL: NEON_POOLED };
    const want = crypto.createHash("sha256").update(SUPA).digest("hex");
    expect(expectedCopyToken(env)).toBe(want);
    expect(copyTokenOk(env, want)).toBe(true);
    expect(copyTokenOk(env, crypto.createHash("sha256").update(NEON_POOLED).digest("hex"))).toBe(false);
    expect(copyTokenOk(env, null)).toBe(false);
    expect(copyTokenOk({ DATABASE_URL: NEON_POOLED }, want)).toBe(false);
  });
});
