const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 5 * 60 * 1000;

/** A queued point older than 24 h, or more than 5 min ahead of the server clock, is dropped. */
export function classifyPoint(capturedAt: Date, now: Date): "ok" | "discard" {
  const t = capturedAt.getTime();
  if (Number.isNaN(t)) return "discard";
  if (t < now.getTime() - MAX_AGE_MS) return "discard";
  if (t > now.getTime() + MAX_FUTURE_MS) return "discard";
  return "ok";
}

export interface CaptureTrip {
  id: number;
  acceptedAt: Date | null;
  startedAt: Date | null;
  completedAt: Date | null;
}

/**
 * The trip whose window contains `capturedAt`. The window starts at started_at
 * (accepted_at when never started) and ends at completed_at (`now` while the
 * trip is still active). If windows overlap, the one that began last wins.
 */
export function tripForCapture(trips: CaptureTrip[], capturedAt: Date, now: Date): CaptureTrip | null {
  const t = capturedAt.getTime();
  let best: CaptureTrip | null = null;
  let bestStart = -Infinity;
  for (const trip of trips) {
    const start = (trip.startedAt ?? trip.acceptedAt)?.getTime();
    if (start === undefined) continue;
    const end = (trip.completedAt ?? now).getTime();
    if (t >= start && t <= end && start > bestStart) {
      best = trip;
      bestStart = start;
    }
  }
  return best;
}

export interface CaptureRun {
  id: number;
  status: string;
  startedAt: Date | null;
  endedAt: Date | null;
}

/** Ids of completed runs whose window holds at least one capture, each once. */
export function runsForCaptures(runs: CaptureRun[], captures: Date[]): number[] {
  const ids: number[] = [];
  for (const run of runs) {
    if (run.status !== "completed" || !run.startedAt || !run.endedAt) continue;
    const start = run.startedAt.getTime();
    const end = run.endedAt.getTime();
    if (captures.some((c) => c.getTime() >= start && c.getTime() <= end)) ids.push(run.id);
  }
  return ids;
}
