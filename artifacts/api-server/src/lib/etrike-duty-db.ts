import { and, eq, gte, isNotNull, isNull, lte, sql } from "drizzle-orm";
import {
  db,
  driverProfilesTable,
  ETRIKE_SERVICE,
  etrikeDutySessionsTable as sessions,
  loopRoutesTable,
  loopVehiclesTable,
} from "@workspace/db";
import type { Transaction } from "./driver-lock";
import { dutySessionAction } from "./etrike";
import { computeTrailDistance } from "./trail-distance";
import { loadDriverTrail } from "./trail-distance-db";
import { logger } from "./logger";

/**
 * E-trike duty sessions (spec §5.7, contract §4): one row per stretch an
 * e-trike driver is on shift while assigned to an active e-trike route. Its
 * `distance_km` is the GPS km driven in that stretch, for the DOST/CO₂ e-trike
 * km. The shift lifecycle (`startDriverShift`, `endDriverShift`) and route
 * assignment keep the rows in step through `syncDutySession` and
 * `closeOpenDutySession`.
 */

/** GPS km driven by `driverId` in [startedAt, endedAt], to 3 decimals; null without enough GPS. */
async function measure(
  reader: typeof db | Transaction,
  driverId: string,
  startedAt: Date,
  endedAt: Date,
): Promise<number | null> {
  const trail = await loadDriverTrail(driverId, startedAt, endedAt, undefined, { reader });
  const { distanceKm } = computeTrailDistance(trail, startedAt, endedAt);
  return distanceKm === null ? null : Math.round(distanceKm * 1000) / 1000;
}

/** Stores a session's distance; numeric columns take strings. */
const distanceValue = (km: number | null) => (km === null ? null : km.toFixed(3));

/**
 * Closes the driver's open session at now() and stores its measured km, all
 * in `trx`. Returns the closed session's id, or null when none was open.
 */
export async function closeOpenDutySession(trx: Transaction, driverId: string): Promise<number | null> {
  const [closed] = await trx
    .update(sessions)
    .set({ endedAt: sql`now()` })
    .where(and(eq(sessions.driverId, driverId), isNull(sessions.endedAt)))
    .returning({ id: sessions.id, startedAt: sessions.startedAt, endedAt: sessions.endedAt });
  if (!closed) return null;
  const km = await measure(trx, driverId, closed.startedAt, closed.endedAt!);
  await trx.update(sessions).set({ distanceKm: distanceValue(km) }).where(eq(sessions.id, closed.id));
  return closed.id;
}

/**
 * Brings the driver's duty session in line with their shift, class and
 * route assignment (`dutySessionAction`), in `trx`: opens one, closes the
 * open one, or closes it and opens one on the new route. Concurrent calls
 * are safe without the driver lock: the open-session unique index drops a
 * second open, and a second close finds nothing open.
 */
export async function syncDutySession(
  trx: Transaction,
  driverId: string,
): Promise<{ opened: number | null; closed: number | null }> {
  const [profile] = await trx
    .select({ isOnShift: driverProfilesTable.isOnShift, serviceClass: driverProfilesTable.serviceClass })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, driverId));
  const [assigned] = await trx
    .select({ routeId: loopVehiclesTable.routeId })
    .from(loopVehiclesTable)
    .innerJoin(
      loopRoutesTable,
      and(
        eq(loopRoutesTable.id, loopVehiclesTable.routeId),
        eq(loopRoutesTable.service, ETRIKE_SERVICE),
        eq(loopRoutesTable.isActive, true),
      ),
    )
    .where(eq(loopVehiclesTable.driverId, driverId));
  const [open] = await trx
    .select({ routeId: sessions.routeId })
    .from(sessions)
    .where(and(eq(sessions.driverId, driverId), isNull(sessions.endedAt)));

  const action = dutySessionAction({
    onShift: profile?.isOnShift === true,
    serviceClass: profile?.serviceClass ?? "",
    assignedRouteId: assigned?.routeId ?? null,
    openSessionRouteId: open?.routeId ?? null,
  });

  let closed: number | null = null;
  if (action === "close" || action === "reopen") closed = await closeOpenDutySession(trx, driverId);
  let opened: number | null = null;
  if ((action === "open" || action === "reopen") && assigned) {
    const [row] = await trx
      .insert(sessions)
      .values({ driverId, routeId: assigned.routeId, startedAt: sql`now()` })
      .onConflictDoNothing()
      .returning({ id: sessions.id });
    opened = row?.id ?? null;
  }
  return { opened, closed };
}

/**
 * Re-measures the driver's closed sessions that overlap [from, to], after
 * queued GPS points for that window arrived late. Each session is measured
 * under its row lock, so the last re-measure to write has read every point
 * committed before it. Never throws; callers do not wait on it.
 */
export async function remeasureDutySessions(driverId: string, from: Date, to: Date): Promise<void> {
  try {
    const overlapping = await db
      .select({ id: sessions.id })
      .from(sessions)
      .where(
        and(
          eq(sessions.driverId, driverId),
          isNotNull(sessions.endedAt),
          lte(sessions.startedAt, to),
          gte(sessions.endedAt, from),
        ),
      );
    for (const { id } of overlapping) {
      await db.transaction(async (trx) => {
        const [session] = await trx
          .select({ startedAt: sessions.startedAt, endedAt: sessions.endedAt })
          .from(sessions)
          .where(eq(sessions.id, id))
          .for("update");
        if (!session?.endedAt) return;
        const km = await measure(trx, driverId, session.startedAt, session.endedAt);
        await trx.update(sessions).set({ distanceKm: distanceValue(km) }).where(eq(sessions.id, id));
      });
    }
  } catch (err) {
    logger.warn({ err, driverId }, "Could not re-measure e-trike duty sessions");
  }
}
