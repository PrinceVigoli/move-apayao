import { and, asc, eq, gte, or } from "drizzle-orm";
import { auditLogsTable, db, fixedLoopRunsTable as runs, fixedLoopServicesTable as services, type FixedLoopCancelReason } from "@workspace/db";
import { assertMayDrive, bringBack, comeBack, ridersWhoLost, takeAway } from "./ejeep-cancel";
import { driverOf, NOBODY_TOLD, tellDriver, tellRiders, type Told } from "./ejeep-tell";
import { switchedOff, switchedOn } from "./ejeep-words";
import { departuresOf, FixedLoopError } from "./fixed-loop";
import { publishFixedLoopChange } from "./fixed-loop-live";
import { FIXED_LOOP_KEY } from "./fixed-loop-schedule";
import { lockService } from "./fixed-loop-stops-db";
import { manilaDate } from "./manila-time";
import { Outbox } from "./push-queue";

/**
 * PUT /admin/fixed-loop/enabled. Off: nobody can book or start, and every
 * coming trip is cancelled, so nobody waits at a stop. On: what the switch
 * cancelled runs again. Trips of new days are not made while it is off
 * (`ensureRuns` waits for the lock of the service row and then looks again).
 */
export async function switchEjeep(actorId: string, { enabled, reason }: { enabled: boolean; reason: FixedLoopCancelReason | null }) {
  const outbox = new Outbox();
  const { serviceId, answer } = await db.transaction(async (tx) => {
    const service = await lockService(tx, FIXED_LOOP_KEY);
    const now = new Date();
    const today = manilaDate(now);
    const nothing = { enabled, changed: false, trips: 0, keptPlaces: 0, told: NOBODY_TOLD as Told };
    if (service.enabled === enabled) return { serviceId: service.id, answer: nothing };
    const ofService = eq(runs.serviceId, service.id);

    if (!enabled) {
      const [onTheRoad] = await tx.select({ id: runs.id }).from(runs).where(and(ofService, eq(runs.status, "on_route"))).limit(1);
      if (onTheRoad) throw new FixedLoopError(409, "A trip is on the road. Switch the e-jeep off when it has ended.", "TRIP_ON_THE_ROAD");
      await tx.update(services).set({ enabled }).where(eq(services.id, service.id));
      const coming = await tx.select().from(runs)
        .where(and(ofService, or(eq(runs.status, "boarding"), and(eq(runs.status, "scheduled"), gte(runs.serviceDate, today)))))
        .orderBy(asc(runs.id)).for("update");
      const trips = await takeAway(tx, coming, { reason, by: "switch", at: now });
      const told = await tellRiders(tx, outbox, await ridersWhoLost(tx, trips, now), now);
      const driver = await tellDriver(tx, outbox, await driverOf(tx, service.vehicleId), switchedOff());
      await tx.insert(auditLogsTable).values({ actorUserId: actorId, action: "fixed_loop.switched_off", metadata: { reason, runIds: trips.map(({ id }) => id), people: told.people } });
      return { serviceId: service.id, answer: { ...nothing, changed: true, trips: trips.length, told: { ...told, driver } } };
    }

    await assertMayDrive(tx, service);
    await tx.update(services).set({ enabled }).where(eq(services.id, service.id));
    const taken = await tx.select().from(runs)
      .where(and(ofService, eq(runs.status, "cancelled"), eq(runs.cancelledBy, "switch"), gte(runs.serviceDate, today)))
      .orderBy(asc(runs.id)).for("update");
    const { saved, riders, keptPlaces } = await bringBack(tx, service, taken.filter((run) => comeBack(run, now) !== null), now);
    // Today's earlier departures did not run. Made later as planned ones, they would look as if the driver had not come.
    const over = departuresOf(service, today).filter(({ departureAt }) => departureAt < now);
    if (over.length > 0) {
      await tx.insert(runs).values(over.map((run) => ({ ...run, status: "cancelled", endedAt: run.departureAt, cancelledBy: "switch" as const })))
        .onConflictDoNothing({ target: [runs.serviceId, runs.departureAt] });
    }
    const told = await tellRiders(tx, outbox, riders, now);
    const driver = await tellDriver(tx, outbox, await driverOf(tx, service.vehicleId), switchedOn());
    await tx.insert(auditLogsTable).values({ actorUserId: actorId, action: "fixed_loop.switched_on", metadata: { runIds: saved.map(({ id }) => id), people: told.people, keptPlaces } });
    return { serviceId: service.id, answer: { ...nothing, changed: true, trips: saved.length, keptPlaces, told: { ...told, driver } } };
  });
  outbox.send();
  if (answer.changed) void publishFixedLoopChange(serviceId, 0);
  return answer;
}
