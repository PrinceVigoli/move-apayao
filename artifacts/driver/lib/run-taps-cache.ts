import type { QueryClient } from "@tanstack/react-query";
import {
  getGetFixedLoopManifestQueryKey,
  getListFixedLoopOperatorRunsQueryKey,
  type FixedLoopManifestResponse,
} from "@workspace/api-client-react";
import { withAnswer, type RunTap, type TapAnswer } from "./run-taps-core";

/**
 * The e-jeep trips in the app's memory, as the driver's tap list reads and
 * changes them. Apart from lib/run-taps.ts so it runs under node:test with a
 * real QueryClient.
 */
export function tripCache(client: QueryClient) {
  const read = (runId: number) =>
    client.getQueryData<FixedLoopManifestResponse>(getGetFixedLoopManifestQueryKey(runId));

  return {
    saved: read,

    keep(trip: FixedLoopManifestResponse): void {
      client.setQueryData(getGetFixedLoopManifestQueryKey(trip.run.id), trip);
    },

    /** Writes the answer to a tap into its trip. `before`: the trip as it was before the tap. */
    async apply(tap: RunTap, answer: TapAnswer, before?: FixedLoopManifestResponse): Promise<void> {
      const queryKey = getGetFixedLoopManifestQueryKey(tap.runId);
      // A list that was asked for before this tap must not come in after its answer.
      await client.cancelQueries({ queryKey });
      const trip = read(tap.runId);
      if (trip) client.setQueryData(queryKey, withAnswer(trip, tap, answer, before));
      // Its first read was just stopped: without another one the screen keeps loading.
      else void client.invalidateQueries({ queryKey });
    },

    /** The trip changed on the server. `runsToo`: it may have ended, so the lists of trips are old as well. */
    refresh(runId: number, runsToo: boolean): void {
      void client.invalidateQueries({ queryKey: getGetFixedLoopManifestQueryKey(runId) });
      // Every list of trips: a trip that ends also ends the precise location mode.
      if (runsToo) void client.invalidateQueries({ queryKey: getListFixedLoopOperatorRunsQueryKey() });
    },
  };
}
