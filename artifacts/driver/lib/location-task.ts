import * as TaskManager from "expo-task-manager";
import * as Location from "expo-location";
import { getAccessToken, hasSession, loadSessionIfStored } from "@/lib/session";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { enqueuePoints, flushLocationQueue } from "@/lib/location-queue";
import { toQueuePoint, type QueuedPoint } from "@/lib/location-queue-core";

/**
 * Background location task for the driver app.
 *
 * This runs OUTSIDE the React tree — even when the app is backgrounded or the
 * phone is locked — so it can't use the generated api-client hooks or the
 * app's fetch wrapper. It talks to the backend with a raw fetch, reading the
 * access token straight from the shared session store. On native builds the
 * refresh token lives in SecureStore and getAccessToken() hydrates it even
 * after Android restarts only this headless task.
 *
 * expo-task-manager requires the task to be DEFINED at module top-level and
 * this module to be imported once at app startup (see _layout.tsx) so the task
 * is registered before Location.startLocationUpdatesAsync references it.
 */

export const BACKGROUND_LOCATION_TASK = "move-apayao-driver-location";

type LocationTaskData = {
  locations: Location.LocationObject[];
};

TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
  if (error) {
    console.warn("[bg-location] task error:", error.message);
    return;
  }
  if (!data) return;

  const { locations } = data as LocationTaskData;
  if (!locations?.length || !API_BASE_URL) return;

  try {
    // In a headless runtime nothing else stops this task when the session
    // dies (DriverStatusContext only runs with the app open). No session
    // means no recording: stop the updates instead of queueing. Checked from
    // storage only, so it works with no signal.
    if (!(await loadSessionIfStored())) {
      await stopBackgroundLocation();
      return;
    }

    // Queue EVERY fix before any network call, so a failed send (no signal)
    // loses nothing. Invalid fixes are skipped: one bad point would make the
    // server reject its whole batch.
    const points = locations
      .map(toQueuePoint)
      .filter((p): p is QueuedPoint => p !== null);
    await enqueuePoints(points);
    const latest = points[points.length - 1];
    if (!latest) return;

    // Runs outside React, so it uses the shared session store directly.
    // getAccessToken() refreshes if needed, which matters here: a driver can
    // be on shift for hours, far longer than one access token lives.
    const token = await getAccessToken();
    if (!token) {
      // The refresh was refused (401): the session is gone, so stop
      // recording. Points already queued stay (rule 18), and the queue drops
      // anything captured after the sign-out. Offline: keep going.
      if (!hasSession()) await stopBackgroundLocation();
      return;
    }

    // The live PUT carries only the newest fix, so the map stays real-time.
    // If it fails, the point is still queued and the flush below retries it.
    await fetch(`${API_BASE_URL.replace(/\/+$/, "")}/api/drivers/location`, {
      method: "PUT",
      headers: {
        ...appHeaders(),
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(latest),
    }).catch((e: unknown) => {
      console.warn("[bg-location] live push failed:", e instanceof Error ? e.message : e);
    });

    // Then upload any backlog (this run's points are in it too; the server
    // dedupes on devicePointId).
    await flushLocationQueue();
  } catch (e) {
    // Background failures must never throw — just log and let the next
    // location update try again.
    console.warn(
      "[bg-location] push failed:",
      e instanceof Error ? e.message : e,
    );
  }
});

/**
 * Starts background location updates. Safe to call when already started.
 */
export type LocationCadence = "run" | "idle";

// 5 s by default (trike trips and e-jeep runs); 15 s only while an e-jeep
// driver has no run boarding or on the road.
const CADENCE_MS: Record<LocationCadence, number> = { run: 5000, idle: 15000 };
let cadence: LocationCadence = "run";
let startedCadence: LocationCadence | null = null;
// Start/stop/restart run one at a time, so a cadence switch can never leave
// two location tasks (or none) running.
let queue: Promise<void> = Promise.resolve();
function serialised(work: () => Promise<void>): Promise<void> {
  queue = queue.then(work, work);
  return queue;
}

/**
 * Sets how often the position is sent. Restarts updates only if they are
 * already running with a different cadence; never starts them on its own.
 */
export function setLocationCadence(next: LocationCadence): Promise<void> {
  cadence = next;
  return serialised(async () => {
    const running = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => false);
    if (!running || startedCadence === cadence) return;
    await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    startedCadence = null;
    try {
      await startUpdates();
    } catch (first) {
      // Never leave an online driver with no location task: try once more,
      // then report so the next status check can restart it.
      console.warn("[bg-location] restart failed, retrying:", first instanceof Error ? first.message : first);
      await startUpdates();
    }
  });
}

export function startBackgroundLocation(): Promise<void> {
  return serialised(async () => {
    const alreadyRunning = await Location.hasStartedLocationUpdatesAsync(
      BACKGROUND_LOCATION_TASK,
    ).catch(() => false);
    if (alreadyRunning) return;
    await startUpdates();
  });
}

async function startUpdates(): Promise<void> {
  const mode = cadence;
  await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
    accuracy: Location.Accuracy.High,
    // Send on a timer, not on movement: a parked e-jeep (e.g. waiting at
    // ASC for its departure) must keep reporting, or the server treats its
    // position as stale after 3 minutes and passengers stop seeing it.
    timeInterval: CADENCE_MS[mode],
    distanceInterval: 0,
    pausesUpdatesAutomatically: false,
    // Android: a persistent notification is REQUIRED for background location.
    foregroundService: {
      notificationTitle: "MOVE Apayao Driver — Online",
      notificationBody: "Sharing your location so passengers can find you.",
      notificationColor: "#2563eb",
    },
    // iOS: show the blue bar so the driver knows location is active.
    showsBackgroundLocationIndicator: true,
    activityType: Location.ActivityType.AutomotiveNavigation,
  });
  startedCadence = mode;
}

/**
 * Stops background location updates. Safe to call when not running.
 */
export function stopBackgroundLocation(): Promise<void> {
  return serialised(async () => {
    const running = await Location.hasStartedLocationUpdatesAsync(
      BACKGROUND_LOCATION_TASK,
    ).catch(() => false);
    if (running) {
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    }
    startedCadence = null;
  });
}
