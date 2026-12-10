// Runs once when a new server instance boots (i.e. on every serverless cold start).
// We start opening the database connection right away, without awaiting it, so that waking a
// scaled-to-zero Neon compute overlaps with the rest of the function's startup instead of
// happening only after the first page has started rendering.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (!(process.env.DATABASE_URL || process.env.POSTGRES_URL)) return; // local PGlite: nothing to wake
  const { warmDb } = await import("./lib/db");
  void warmDb();
}
