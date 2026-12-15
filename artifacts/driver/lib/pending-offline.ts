import AsyncStorage from "@react-native-async-storage/async-storage";
import { updateDriverAvailability } from "@workspace/api-client-react";
import { getSessionUserId, hasSession } from "@/lib/session";
import { createPendingOffline, offlineRetryDelayMs } from "@/lib/pending-offline-core";

/**
 * The app's single pending go-offline (see pending-offline-core.ts). Going
 * offline marks it and returns at once; it is then sent in the background and
 * retried with backoff, on reconnect and when the app returns to the
 * foreground, until the server has heard it.
 */
const pendingOffline = createPendingOffline({
  storage: AsyncStorage,
  getOwnerId: getSessionUserId,
  send: async () => {
    await updateDriverAvailability({ isAvailable: false });
  },
});

let retryTimer: ReturnType<typeof setTimeout> | null = null;
let attempt = 0;

function stopRetries(): void {
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
}

/** Sends the pending go-offline now, if any, and schedules a retry if it fails. */
export function syncPendingOffline(): void {
  stopRetries();
  // Without a session there is no token to send it with; signing in again
  // (as the same driver) triggers the next attempt.
  if (!hasSession()) return;
  void pendingOffline.sync().then((done) => {
    if (done) {
      attempt = 0;
      return;
    }
    stopRetries();
    retryTimer = setTimeout(syncPendingOffline, offlineRetryDelayMs(attempt++));
  });
}

/**
 * Call synchronously when the driver taps "Go offline" (before any await)
 * and pass the result to markWentOffline, so a go-online in between wins.
 */
export function offlineGeneration(): number {
  return pendingOffline.generation();
}

/** Records the go-offline and starts sending it. Never waits for the network. */
export async function markWentOffline(startedIn: number = offlineGeneration()): Promise<void> {
  await pendingOffline.mark(startedIn);
  attempt = 0;
  syncPendingOffline();
}

/**
 * Going online: drop the pending go-offline and wait (at most 3 s) for a
 * request already in flight, so it cannot reach the server after the
 * go-online request.
 */
export async function cancelPendingOffline(): Promise<void> {
  stopRetries();
  await pendingOffline.cancel();
  // The cancelled in-flight send may have scheduled a retry as it finished.
  stopRetries();
  attempt = 0;
}
