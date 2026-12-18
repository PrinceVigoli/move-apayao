import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
dotenv.config({ path: path.join(root, "artifacts/api-server/.env.local") });
dotenv.config({ path: path.join(root, "artifacts/api-server/.env") });

/**
 * One-off backfill of GPS kilometres for completed e-jeep runs and trike trips.
 * Runs with a driver_id use it. Older runs without one are measured from the
 * loop vehicle's current driver's trail, but no driver_id is ever written.
 */
async function main() {
  if (!process.env.DATABASE_URL) throw Error("DATABASE_URL is required.");
  const { db, fixedLoopRunsTable: runs, tripsTable } = await import("@workspace/db");
  const { and, eq, isNull } = await import("drizzle-orm");
  const { recordRunDistance, recordTripDistance } = await import("../../artifacts/api-server/src/lib/trail-distance-db");

  const counts: Record<string, number> = {};
  const bump = (kind: string, source: string | null) => {
    const key = `${kind}:${source ?? "skipped"}`;
    counts[key] = (counts[key] ?? 0) + 1;
  };

  const pendingRuns = await db.select({ id: runs.id }).from(runs).where(and(eq(runs.status, "completed"), isNull(runs.distanceSource)));
  for (const { id } of pendingRuns) {
    await recordRunDistance(id, { useVehicleDriverFallback: true });
    const [row] = await db.select({ source: runs.distanceSource }).from(runs).where(eq(runs.id, id));
    bump("run", row?.source ?? null);
  }

  const pendingTrips = await db.select({ id: tripsTable.id }).from(tripsTable).where(and(eq(tripsTable.status, "completed"), isNull(tripsTable.travelledKmSource)));
  for (const { id } of pendingTrips) {
    await recordTripDistance(id);
    const [row] = await db.select({ source: tripsTable.travelledKmSource }).from(tripsTable).where(eq(tripsTable.id, id));
    bump("trip", row?.source ?? null);
  }

  console.log(`Runs examined: ${pendingRuns.length}; trips examined: ${pendingTrips.length}`);
  for (const key of Object.keys(counts).sort()) console.log(`${key} = ${counts[key]}`);
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
