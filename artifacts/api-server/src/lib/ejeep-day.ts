import { and, asc, eq, gte, inArray, isNull, or, sql } from "drizzle-orm";
import { db, fixedLoopPlacesTable as places, fixedLoopRunsTable as runs, fixedLoopServicesTable as services } from "@workspace/db";
import { canStillRun, comeBack, ridersWhoLost, takenBySwitch, whyNotCancel } from "./ejeep-cancel";
import { countPeople, openBookings, partiesOf } from "./ejeep-people";
import { ejeepProblems } from "./ejeep-problems";
import { helpsUntil, peopleToCall, type PersonToCall } from "./ejeep-tell";
import { ensureRuns, FixedLoopError, LATE_DEPARTURE_MS, operatorOf, type FixedRun, type Transaction } from "./fixed-loop";
import { BOOKING_DAYS, FIXED_LOOP_KEY, SEATED_CAPACITY, STANDING_CAPACITY } from "./fixed-loop-schedule";
import { isIsoDate } from "./iso-date";
import { addDays, manilaDate } from "./manila-time";
import { shownPlaces } from "./places-db";
import { RUN_ACTIVE } from "./run-status";
import { nearestPlace } from "./sos-place";
import { haversineMeters } from "./trail-distance";
import { getBestDriverLocations } from "./vehicles";

/** One day of the e-jeep for the office, and what is wrong with it now. */

type Service = typeof services.$inferSelect;
/** One moment for everything on the page, and no lock. */
const READ = { isolationLevel: "repeatable read", accessMode: "read only" } as const;
const CAPACITY = SEATED_CAPACITY + STANDING_CAPACITY;
const FRESH_MS = 3 * 60_000;
/** "At the first stop": the e-jeep may wait a little way off. */
const AT_STOP_M = 1_000;

async function findService(): Promise<Service | null> {
  const [service] = await db.select().from(services).where(eq(services.key, FIXED_LOOP_KEY));
  return service ?? null;
}

/** The trips that are under way or still to come, those of `date` too, the driver, and what is wrong. */
async function look(tx: Transaction, service: Service, now: Date, date?: string) {
  const today = manilaDate(now);
  const rows = await tx.select().from(runs).where(and(eq(runs.serviceId, service.id), or(
    inArray(runs.status, [...RUN_ACTIVE]), and(eq(runs.status, "scheduled"), gte(runs.serviceDate, today)), date === undefined ? undefined : eq(runs.serviceDate, date),
  ))).orderBy(asc(runs.departureAt));
  const parties = await partiesOf(tx, rows.map(({ id }) => id));
  const trips = rows.map((run) => {
    const own = parties.filter(({ runId }) => runId === run.id);
    const canCancel = (run.status === "scheduled" || run.status === "boarding") && whyNotCancel(run, today) === null;
    // Whom a message about a cancel would not help any more. The window says so before the press.
    const late = canCancel ? openBookings(own).filter((booking) => helpsUntil(run, booking) <= now) : [];
    return { run, canCancel, people: { ...countPeople(own, run), tooLate: late.reduce((sum, { held }) => sum + held, 0) } };
  });

  const operator = await operatorOf(tx, service.vehicleId);
  const onDuty = operator.onShift ?? false;
  const seen = onDuty ? (await getBestDriverLocations([operator.driverId], tx)).get(operator.driverId) : undefined;
  const isFresh = seen !== undefined && now.getTime() - seen.capturedAt.getTime() <= FRESH_MS;
  const firstStop = (id: number) => rows.find((run) => run.id === id)?.stops[0];
  const problems = ejeepProblems(trips.map(({ run, people }) => ({ run, booked: people.booked })), {
    now, onDuty, mayDrive: operator.problem === null,
    isAtFirstStop: ({ id }) => {
      const stop = firstStop(id);
      return isFresh && stop?.lat != null && stop.lon != null && haversineMeters(seen, { lat: stop.lat, lon: stop.lon }) <= AT_STOP_M;
    },
  });
  return { trips, operator, onDuty, seen, problems };
}

function stateOf(run: FixedRun, now: Date): string {
  if (run.status === "scheduled") return now.getTime() - run.departureAt.getTime() > LATE_DEPARTURE_MS ? "not_left" : "planned";
  return run.status === "completed" && run.cancelledBy !== null ? "ended_early" : run.status;
}

/** GET /admin/fixed-loop/day. Without a date it is today, by the clock of the server. */
export async function ejeepDay(requested: string | undefined) {
  const service = await findService();
  if (!service) throw new FixedLoopError(404, "The e-jeep service has not been set up yet.");
  const date = requested || manilaDate();
  if (!isIsoDate(date) || date > addDays(manilaDate(), BOOKING_DAYS - 1)) throw new FixedLoopError(400, "Choose a day that is at most six days ahead.");
  if (date >= manilaDate()) await ensureRuns(service, date);
  const named = await shownPlaces();

  return db.transaction(async (tx) => {
    const now = new Date();
    const today = manilaDate(now);
    const { trips, operator, onDuty, seen, problems } = await look(tx, service, now, date);

    const held = new Map((trips.length === 0 ? [] : await tx
      .select({ runId: places.runId, people: sql<number>`count(distinct (${places.placeType}, ${places.placeNumber}))::int` }).from(places)
      .where(and(inArray(places.runId, trips.map(({ run }) => run.id)), isNull(places.releasedAt))).groupBy(places.runId)).map(({ runId, people }) => [runId, people]));
    // Also of one that arrived: who booked it after that.
    const lost = await ridersWhoLost(tx, trips.map(({ run }) => run).filter(({ status }) => status === "cancelled" || status === "completed"), now);
    const toCall = await peopleToCall(tx, lost.filter(({ until }) => until > now));
    const canRun = service.enabled && operator.problem === null;

    const view = ({ run, canCancel, people }: (typeof trips)[number]) => {
      const isOpen = run.status === "scheduled" || run.status === "boarding";
      return {
        id: run.id, serviceDate: run.serviceDate, direction: run.direction, departureAt: run.departureAt.toISOString(), arrivalAt: run.arrivalAt.toISOString(),
        state: stateOf(run, now), startedAt: run.startedAt?.toISOString() ?? null, endedAt: run.endedAt?.toISOString() ?? null,
        ...people, free: isOpen ? CAPACITY - (held.get(run.id) ?? 0) : null,
        cancelReason: run.cancelReasonCode, cancelledBy: run.cancelledBy,
        left: canStillRun(run, now), canCancel, canEnd: run.status === "on_route",
        comeBack: canRun ? comeBack(run, now) : null,
        toCall: toCall.filter((person: PersonToCall) => person.runId === run.id),
        distanceKm: run.distanceKm, distanceSource: run.distanceSource,
      };
    };

    const taken = service.enabled ? [] : await tx.select().from(runs).where(takenBySwitch(service.id, now));
    // What the switch would cancel: every trip that has not left, but none that was planned for an earlier day.
    const coming = trips.filter(({ canCancel }) => canCancel);
    const first = coming.find(({ people }) => people.booked > people.tooLate)?.run;
    return {
      date, today, lastDay: addDays(today, BOOKING_DAYS - 1), now: now.toISOString(), enabled: service.enabled,
      driver: {
        id: operator.driverId, name: operator.name, phone: operator.phone,
        onDutySince: onDuty ? (operator.shiftStartedAt ?? now).toISOString() : null, problem: operator.problem,
      },
      place: seen ? { at: seen.capturedAt.toISOString(), near: nearestPlace(named, seen) } : null,
      coming: {
        people: coming.reduce((sum, { people }) => sum + people.booked - people.tooLate, 0), tooLate: coming.reduce((sum, { people }) => sum + people.tooLate, 0),
        first: first ? { serviceDate: first.serviceDate, direction: first.direction, departureAt: first.departureAt.toISOString() } : null,
      },
      runAgain: taken.filter((run) => comeBack(run, now) !== null).length,
      problems,
      runs: trips.filter(({ run }) => run.serviceDate === date).map(view),
      open: trips.filter(({ run }) => run.serviceDate !== date && run.serviceDate < today && (run.status === "boarding" || run.status === "on_route")).map(view),
    };
  }, READ);
}

/** The part of GET /admin/waits. A trip that nobody ended stands under the rides there. */
export async function ejeepWaits() {
  const service = await findService();
  if (!service) return { problems: [] };
  const { problems } = await db.transaction((tx) => look(tx, service, new Date()), READ);
  return { problems: problems.filter(({ kind }) => kind !== "trip_open") };
}
