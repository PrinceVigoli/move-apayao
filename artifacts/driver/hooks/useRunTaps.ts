import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { FixedLoopManifestResponse, FixedLoopReservation } from "@workspace/api-client-react";
import { runTapsState, savedRunTrip, subscribeRunTaps } from "@/lib/run-taps";
import { shownRun, waitingFor } from "@/lib/run-taps-engine";
import { nextChangeMs, undoOffer, type LostTaps, type RunProjection, type RunTap } from "@/lib/run-taps-core";

export interface RunTapsView {
  /** The trip with the driver's own taps in it; null until the trip is known. */
  run: RunProjection<FixedLoopReservation> | null;
  /** The newest tap that can still be taken back, and how many like it. */
  undo: { tap: RunTap; count: number } | null;
  /** Taps of any trip that are not sent yet, once they have been waiting for the signal. */
  waiting: number;
  /** Taps of any trip that could not be saved. */
  lost: readonly LostTaps[];
}

/** Every tap that is not confirmed yet, of all trips. */
export function useUnsentTaps(): readonly RunTap[] {
  return useSyncExternalStore(subscribeRunTaps, runTapsState, runTapsState).taps;
}

/**
 * What an e-jeep trip looks like now. The taps themselves: lib/run-taps.ts.
 * Call it where the trip is read (useGetFixedLoopManifest), not in a child: a
 * child gets the new trip a moment after the tap left the list, and the count
 * would jump back and forth. A trip that never loaded can still be counted in,
 * and those taps can be undone, so `runId` comes on its own.
 */
export function useRunTaps(runId: number | null, trip: FixedLoopManifestResponse | undefined): RunTapsView {
  const state = useSyncExternalStore(subscribeRunTaps, runTapsState, runTapsState);
  const run = useMemo(() => (trip ? shownRun(state, trip.run.id, trip) : null), [state, trip]);

  // Undo ends and the waiting line starts by the clock, without a new tap.
  const [, redraw] = useState(0);
  useEffect(() => {
    const ms = nextChangeMs(state.taps, Date.now());
    if (ms === null) return;
    const timer = setTimeout(() => redraw((n) => n + 1), ms);
    return () => clearTimeout(timer);
  });

  const now = Date.now();
  return {
    run,
    undo: runId === null ? null : undoOffer(state.taps, runId, now, state.sent),
    waiting: waitingFor(state, (id) => (id === trip?.run.id ? trip : savedRunTrip(id)), now),
    lost: state.lost,
  };
}
