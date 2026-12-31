import { waitsUntil } from "./ejeep-tell";
import { isRunActive, type FixedRun } from "./fixed-loop";
import { manilaDate } from "./manila-time";

/**
 * What the office should look at on the e-jeep. Only things that are wrong now
 * and that somebody can do something about; nothing is said while all is well.
 * At most a trip that nobody ended, and one more: the one that explains most.
 */

/** A trip and for how many people it is booked now. */
export type BookedTrip = { run: Pick<FixedRun, "id" | "serviceDate" | "direction" | "status" | "departureAt" | "startedAt">; booked: number };
type Kind = "trip_open" | "nobody_may_drive" | "not_left" | "not_on_duty";
export interface EjeepProblem {
  kind: Kind; runId: number; serviceDate: string; direction: string; departureAt: string; startedAt: string | null;
  people: number; more: number; atFirstStop: boolean;
}

/** Every trip takes half an hour. The page of the rides asks after the same time. */
const OPEN_TOO_LONG_MS = 3 * 60 * 60_000;
const LATE_MS = 10 * 60_000;
const SOON_MS = 30 * 60_000;

export function ejeepProblems(
  trips: readonly BookedTrip[],
  { now, mayDrive, onDuty, isAtFirstStop }: { now: Date; mayDrive: boolean; onDuty: boolean; isAtFirstStop(run: BookedTrip["run"]): boolean },
): EjeepProblem[] {
  const today = manilaDate(now);
  const byTime = [...trips].sort((a, b) => a.run.departureAt.getTime() - b.run.departureAt.getTime());
  /** Of several trips with the same problem the first is named. */
  const problem = (kind: Kind, found: readonly BookedTrip[]): EjeepProblem[] => found.slice(0, 1).map(({ run, booked }) => ({
    kind, runId: run.id, serviceDate: run.serviceDate, direction: run.direction, departureAt: run.departureAt.toISOString(), startedAt: run.startedAt?.toISOString() ?? null,
    people: booked, more: found.length - 1, atFirstStop: isAtFirstStop(run),
  }));
  const since = (date: Date) => now.getTime() - date.getTime();

  const open = byTime.filter(({ run }) => isRunActive(run) && (run.serviceDate < today || since(run.startedAt ?? run.departureAt) > OPEN_TOO_LONG_MS));
  const waiting = byTime.filter((trip) => trip.booked > 0 && (trip.run.status === "scheduled" || trip.run.status === "boarding") && trip.run.serviceDate >= today && !open.includes(trip));
  const wrong = [
    mayDrive ? [] : problem("nobody_may_drive", waiting.filter(({ run }) => waitsUntil(run) > now)),
    problem("not_left", waiting.filter(({ run }) => run.serviceDate === today && since(run.departureAt) >= LATE_MS)),
    onDuty ? [] : problem("not_on_duty", waiting.filter(({ run }) => since(run.departureAt) >= -SOON_MS)),
  ].find((found) => found.length > 0) ?? [];
  return [...problem("trip_open", open), ...wrong];
}
