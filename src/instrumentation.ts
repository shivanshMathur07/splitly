// Runs once when a new server instance boots (i.e. on every serverless cold start).
// We start opening the database connection right away, without awaiting it, so that waking a
// scaled-to-zero Neon compute overlaps with the rest of the function's startup instead of
// happening only after the first page has started rendering.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { databaseUrlSource, warmDb } = await import("./lib/db");
  if (!databaseUrlSource()) return; // local PGlite: nothing to wake
  void warmDb();
}
