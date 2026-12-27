/**
 * "₱67 received" on the C-trike Home, for the ride just finished
 * (lib/finished-ride.ts). Pure rules, tested with node:test.
 */
import { pesoA11yLabel, pesoText } from "./earnings-view";
import type { FinishedRide } from "./finished-ride";

/** Older than this when Home comes in front, the line is not shown any more. */
const TOO_OLD_MS = 60_000;

/** Today's earnings as the phone has them. */
export interface TodayRead {
  pesos: number;
  trips: number;
  /** The query's dataUpdatedAt; 0 when never read. */
  readAt: number;
}

export interface PaidLine {
  title: string;
  titleA11y: string;
  /** "₱540 today · 7 trips" */
  today: string;
  todayA11y: string;
  /** False while the sum is from before this ride: `today` then only keeps the place, unseen. */
  todayKnown: boolean;
}

export function paidLine(ride: FinishedRide, read: TodayRead): PaidLine {
  const fare = ride.fareAmount ?? 0;
  // Just past midnight, today has no trip yet: this ride was yesterday.
  const todayKnown = read.readAt > ride.finishedAt && read.trips > 0;
  const { pesos, trips } = todayKnown ? read : { pesos: read.pesos + fare, trips: read.trips + 1 };
  const count = `${trips} ${trips === 1 ? "trip" : "trips"}`;
  return {
    title: fare ? `${pesoText(fare)} received` : "Ride finished",
    titleA11y: fare ? `${pesoA11yLabel(fare)} received` : "Ride finished",
    today: `${pesoText(pesos)} today · ${count}`,
    todayA11y: `Earned today: ${pesoA11yLabel(pesos)}, ${count}.`,
    todayKnown,
  };
}

/** How long the line still stays when Home is in front; 0: it goes. */
export function paidLineMsLeft(input: {
  /** Since the ride was finished. */
  ageMs: number;
  /** How long the driver has had it in front of them already. */
  seenMs: number;
  /** How long it stays in all. */
  staysMs: number;
}): number {
  if (input.ageMs > TOO_OLD_MS) return 0;
  return Math.max(0, input.staysMs - input.seenMs);
}
