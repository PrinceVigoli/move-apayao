import * as TaskManager from "expo-task-manager";
import * as Location from "expo-location";
import { backgroundFetch } from "@workspace/api-client-react";
import { getAccessToken, hasSession, loadSessionIfStored } from "@/lib/session";
import { API_BASE_URL } from "@/lib/api-config";
import { APP_DISPLAY_NAME, APP_VARIANT, appHeaders } from "@/lib/app-variant";
import { shiftWords } from "@/lib/shift-words";
import { enqueuePoints, flushLocationQueue } from "@/lib/location-queue";
import { toQueuePoint, type QueuedPoint } from "@/lib/location-queue-core";
import {
  locationModeFor,
  locationOptionsFor,
  activeWorkMarkerLive,
  locationTaskShouldRun,
  needsLocationRestart,
  positionIsLate,
  taskTickAction,
  sosNoticeKey,
  type SosNoticeKey,
  type LocationCadence,
  type LocationMode,
  type LocationReason,
} from "@/lib/location-mode";
import { navigationNotice, noticeRestartWanted, type NavLeg } from "@/lib/navigation";
import { clearOldRingsNowAndThen } from "@/lib/offer-ring";
import { recheckRunTaps } from "@/lib/run-taps";
import { drainSos, readSos } from "@/lib/sos-outbox";
import { sosIsActive, type SosFix } from "@/lib/sos-core";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";

/** "1" while the driver's shift is on (owned by DriverStatusContext). */
export const SHIFT_ONLINE_KEY = "moveapayao.driverShiftOnline";
/**
 * When the "activeWork" reason was last asserted (ms epoch), while a trip,
 * run or walk-up is active (final review B-I1). Lets a headless tick keep
 * an active trip's trail going after the driver went offline. Owned by
 * setActiveWorkLocationReason; cleared when the work ends or the session goes.
 */
export const ACTIVE_WORK_KEY = "moveapayao.driverActiveWorkAt";

async function activeWorkSaved(): Promise<boolean> {
  const raw = await AsyncStorage.getItem(ACTIVE_WORK_KEY).catch(() => null);
  return activeWorkMarkerLive(raw, Date.now());
}

function sosFixFrom(loc: Location.LocationObject | undefined): SosFix | null {
  if (!loc) return null;
  const { latitude, longitude, accuracy } = loc.coords;
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return {
    lat: latitude,
    lon: longitude,
    accuracyM: typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
    capturedAt: Number.isFinite(loc.timestamp) ? loc.timestamp : Date.now(),
  };
}

/**
 * Background location task for the driver app.
 *
 * This runs OUTSIDE the React tree — even when the app is backgrounded or the
 * phone is locked — so it can't use the generated api-client hooks or the
 * app's fetch wrapper. It talks to the backend with backgroundFetch (the
 * answers of a plain fetch wait until the app is in front again), reading the
 * access token straight from the shared session store. On native builds the
 * refresh token lives in SecureStore and getAccessToken() hydrates it even
 * after Android restarts only this headless task.
 *
 * expo-task-manager requires the task to be DEFINED at module top-level and
 * this module to be imported once at app startup, before the pages (see
 * index.js: without a screen no page is loaded).
 */

export const BACKGROUND_LOCATION_TASK = "move-apayao-driver-location";

const LIVE_PUT_TIMEOUT_MS = 20_000;
let livePutRunning = false;
let leftOut: QueuedPoint | null = null;
let newestLiveAtMs: number | null = null;
let lastWasLate = false;

/**
 * The newest position, so the map stays real-time. The track itself comes with
 * the upload of the queue (enqueuePoints).
 *
 * One at a time, whoever sends it: a fix comes every 4 to 5 s, so on a silent
 * line several requests ran at once. A phone keeps five open to one server: an
 * SOS or the renewal of the session then had to wait for its turn.
 *
 * The newest one that had to wait goes out right after. Without "Allow all the
 * time" a vehicle that stands gives no further position, and the server does
 * not take one from the upload that is older than its last answer: the map
 * would keep the place before the last one.
 */
export async function sendLivePosition(point: QueuedPoint): Promise<void> {
  if (!API_BASE_URL) return;
  const takenAtMs = Date.parse(point.capturedAt);
  lastWasLate = positionIsLate({ takenAtMs, newestAtMs: newestLiveAtMs, nowMs: Date.now(), lastWasLate });
  if (lastWasLate) return;
  newestLiveAtMs = takenAtMs;
  if (livePutRunning) {
    leftOut = point;
    return;
  }
  livePutRunning = true;
  try {
    const token = await getAccessToken();
    if (!token) return;
    await backgroundFetch(`${API_BASE_URL.replace(/\/+$/, "")}/api/drivers/location`, {
      method: "PUT",
      headers: {
        ...appHeaders(),
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(point),
      timeoutMs: LIVE_PUT_TIMEOUT_MS,
    });
  } catch (e) {
    console.warn("[bg-location] live push failed:", e instanceof Error ? e.message : e);
  } finally {
    livePutRunning = false;
    const next = leftOut;
    leftOut = null;
    // Not awaited: the upload that follows must not wait for it.
    if (next) void sendLivePosition(next);
  }
}

type LocationTaskData = {
  locations: Location.LocationObject[];
};

// Part 16 / Task 41: a task error (permission revoked, location services
// turned off) asks the location gate in this JS runtime to re-check now
// instead of at the next 30 s tick. The gate decides from a fresh permission
// and services check, never from the error alone. In a headless runtime
// nobody listens: the next app start checks, and the server drops a driver
// whose location went stale from dispatch on its own.
const taskErrorListeners = new Set<() => void>();

/** Subscribes to background location task errors. Returns the unsubscribe. */
export function onBackgroundLocationError(listener: () => void): () => void {
  taskErrorListeners.add(listener);
  return () => {
    taskErrorListeners.delete(listener);
  };
}

TaskManager.defineTask(BACKGROUND_LOCATION_TASK, async ({ data, error }) => {
  if (error) {
    console.warn("[bg-location] task error:", error.message);
    for (const listener of taskErrorListeners) {
      try {
        listener();
      } catch {
        /* a listener must never break the task */
      }
    }
    return;
  }
  if (!data) return;

  const { locations } = data as LocationTaskData;
  if (!locations?.length || !API_BASE_URL) return;
  lastTaskFixAtMs = Date.now();
  void clearOldRingsNowAndThen();

  try {
    // In a headless runtime nothing else stops this task when the session
    // dies (DriverStatusContext only runs with the app open). No session
    // means no recording: stop the updates instead of queueing. Checked from
    // storage only, so it works with no signal.
    if (!(await loadSessionIfStored())) {
      await stopAllBackgroundLocation();
      return;
    }

    // Task 44 (B6): an open SOS is served first on every tick: the raise is
    // retried with its request id, and a location goes to the SOS endpoint
    // every 30 s (the outbox decides what is due). Works in the headless
    // runtime too, after the OS killed the app.
    if (sosIsActive(await readSos().catch(() => null))) {
      const fix = sosFixFrom(locations[locations.length - 1]);
      await drainSos(async () => fix);
    }
    // Review I2: decide from stored state (after the drain, which may have
    // closed the SOS), so a headless or cold-started runtime that never held
    // a reason still stops an orphaned task. Off shift with an SOS: SOS
    // sends only (C16: no dispatch pings, no trip points).
    const action = taskTickAction({
      sosOpen: sosIsActive(await readSos().catch(() => null)),
      shiftSaved: (await AsyncStorage.getItem(SHIFT_ONLINE_KEY).catch(() => null)) === "1",
      shiftHeldHere: reasons.has("shift"),
      activeWorkSaved: await activeWorkSaved(),
      activeWorkHeldHere: reasons.has("activeWork"),
    });
    if (action === "stop") {
      await stopAllBackgroundLocation();
      return;
    }
    if (action === "sos_only") return;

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
      if (!hasSession()) await stopAllBackgroundLocation();
      return;
    }

    // Taps of an e-jeep driver that did not get through: the timer for their
    // next try stands still behind the lock screen.
    recheckRunTaps();

    await sendLivePosition(latest);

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

export type { LocationCadence } from "@/lib/location-mode";

// 5 s by default (trike trips and e-jeep runs); 15 s only while an e-jeep
// driver has no run boarding or on the road. During active work the precise
// mode applies on top (Part 24, lib/location-mode.ts).
let cadence: LocationCadence = "run";
let precise = false;
let startedMode: LocationMode | null = null;
// Part 25: while the navigation screen is open, the foreground-service
// notification reads "MOVE: Navigating to pickup — tap to return".
let navigationLeg: NavLeg | null = null;
let startedNavigationLeg: NavLeg | null = null;
// The running updates began while Location was off: expo-location then asks
// the phone for nothing, and never does later (askForPositionsAgain).
let startedUnasked = false;
// When this JS runtime last received a fix from the task (for the
// stationary keepalive in DriverStatusContext).
let lastTaskFixAtMs: number | null = null;
// Start/stop/restart run one at a time, so a mode switch can never leave
// two location tasks (or none) running.
let queue: Promise<void> = Promise.resolve();
function serialised(work: () => Promise<void>): Promise<void> {
  queue = queue.then(work, work);
  return queue;
}

/** When the background task last delivered a fix to this runtime, if ever. */
export function lastBackgroundFixAtMs(): number | null {
  return lastTaskFixAtMs;
}

/**
 * The one restart path for every mode change (cadence or precision). Only
 * restarts updates that are already running in another mode; never starts
 * them on its own, and a repeat call with the same mode does nothing.
 */
function applyMode(): Promise<void> {
  return serialised(async () => {
    const running = await Location.hasStartedLocationUpdatesAsync(BACKGROUND_LOCATION_TASK).catch(() => false);
    const desired = locationModeFor({ cadence, precise });
    // A text-only change restarts the task only in the foreground (review
    // I4): Android 12+ restricts starting a foreground service from the
    // background, and a failed restart would leave an online driver with no
    // task. The new text waits for the next foreground (listener below).
    // Fix round 3: while an SOS is open its text wins, so a navigation leg
    // change never restarts the foreground service.
    const noticeChanged = !reasons.has("sos") && noticeRestartWanted({
      running,
      startedLeg: startedNavigationLeg,
      desiredLeg: navigationLeg,
      appActive: AppState.currentState === "active",
    });
    // Fix round 1 (M3): the SOS-only text and the shift text follow the
    // reasons. Same foreground-only rule; a task started by another runtime
    // (unknown text) is restarted once to show the right one.
    const sosNoticeChanged =
      running &&
      startedSosOnly !== sosOnlyNotice() &&
      AppState.currentState === "active";
    if (!needsLocationRestart({ running, startedMode, desired }) && !noticeChanged && !sosNoticeChanged) return;
    await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    startedMode = null;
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

/**
 * Sets how often the position is sent. Restarts updates only if they are
 * already running in a different mode; never starts them on its own.
 */
export function setLocationCadence(next: LocationCadence): Promise<void> {
  cadence = next;
  return applyMode();
}

/**
 * Turns the active-work precise mode (BestForNavigation on the 5 s timer, no
 * distance interval) on or off. Owned by DriverStatusContext, which derives
 * it from active work; it never starts or stops the task (rule 15), it only
 * restarts a running one.
 */
export function setPreciseLocation(next: boolean): Promise<void> {
  precise = next;
  return applyMode();
}

/**
 * Sets the leg the navigation screen is guiding (null when it closes), so
 * the foreground-service notification says "Navigating to …". Restarts
 * updates only if they are already running; never starts them (rule 15).
 */
export function setNavigationNotice(leg: NavLeg | null): Promise<void> {
  navigationLeg = leg;
  return applyMode();
}

// Apply a notification text deferred while the app was in the background.
// applyMode does nothing when no change is pending.
let foregroundListener: { remove(): void } | null = null;
function listenForForeground(): void {
  if (foregroundListener) return;
  foregroundListener = AppState.addEventListener("change", (state) => {
    // While an SOS is open its text wins: a leg change alters nothing.
    const legChanged = !reasons.has("sos") && startedNavigationLeg !== navigationLeg;
    if (state === "active" && (legChanged || noticeStale())) {
      applyMode().catch((e: unknown) =>
        console.warn("[bg-location] notice restart failed:", e instanceof Error ? e.message : e),
      );
    }
  });
}
listenForForeground();

// Rule 15 (review B6): why the task runs in this JS runtime. It stops only
// when no reason is left, so going offline (or a gate) never cuts an open
// SOS trail, and closing the SOS never ends an online shift.
const reasons = new Set<LocationReason>();
// Which SOS text the running task shows; null when this runtime did not
// start it (unknown) or it is stopped.
let startedSosOnly: SosNoticeKey | null = null;

/**
 * The SOS text wanted now (lib/location-mode sosNoticeKey): "MOVE SOS
 * active" wins over the shift and navigation texts, and its body depends on
 * the shift (fix round 3: a shift change restarts it).
 */
function sosOnlyNotice(): SosNoticeKey {
  return sosNoticeKey({ sos: reasons.has("sos"), shift: reasons.has("shift") });
}

/** A running task (started here) shows the other reason's text. */
function noticeStale(): boolean {
  return startedSosOnly !== null && startedSosOnly !== sosOnlyNotice();
}

function shouldRun(): boolean {
  return locationTaskShouldRun({
    shift: reasons.has("shift"),
    activeWork: reasons.has("activeWork"),
    sos: reasons.has("sos"),
  });
}

function startIfStopped(): Promise<void> {
  return serialised(async () => {
    const alreadyRunning = await Location.hasStartedLocationUpdatesAsync(
      BACKGROUND_LOCATION_TASK,
    ).catch(() => false);
    if (alreadyRunning) return;
    await startUpdates();
  });
}

function stopUnlessNeeded(): Promise<void> {
  return serialised(async () => {
    if (shouldRun()) return;
    const running = await Location.hasStartedLocationUpdatesAsync(
      BACKGROUND_LOCATION_TASK,
    ).catch(() => false);
    if (running) {
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    }
    startedMode = null;
    startedSosOnly = null;
  });
}

/**
 * Starts background location updates for the driver's shift (the "shift"
 * reason). Safe to call when already started; a task started for an SOS
 * gets the shift's notification text (in the foreground).
 */
export async function startBackgroundLocation(): Promise<void> {
  reasons.add("shift");
  await startIfStopped();
  await applyMode();
}

/**
 * Task 44: keeps the task running while an SOS is open, even off shift, so
 * the SOS trail continues in the background. Needs the "Always" location
 * permission; without it the SOS screen's own timer sends while the app is
 * open. Never stops a task another reason needs.
 *
 * Off (review I2): also when this runtime never recorded the reason (a cold
 * start after a headless runtime started the task for an SOS): the task is
 * stopped unless a shift is saved or held here.
 */
export async function setSosLocationReason(on: boolean): Promise<void> {
  if (!on) {
    const had = reasons.delete("sos");
    if (!had) {
      if (shouldRun()) return;
      const shiftSaved = (await AsyncStorage.getItem(SHIFT_ONLINE_KEY).catch(() => null)) === "1";
      if (shiftSaved || (await activeWorkSaved())) return;
    }
    await stopUnlessNeeded();
    await applyMode();
    return;
  }
  if (reasons.has("sos")) return;
  reasons.add("sos");
  const bg = await Location.getBackgroundPermissionsAsync().catch(() => null);
  if (bg?.status !== "granted") return;
  await startIfStopped();
  await applyMode();
}

/**
 * Final review B-I1 (rule 15, race review B4): keeps the task running while
 * a trip, run or walk-up is active, so going offline mid-trip never cuts the
 * trail the passenger's map, the km and the arrival checks rely on. Owned by
 * DriverStatusContext, which derives it from active work fetched this
 * session. On: records the reason and a timestamp marker (for a headless
 * tick), and starts the task if it is stopped and "Always" is granted
 * (without it the foreground watch carries the trail while the app is open).
 * Off: drops the reason and the marker; the task stops unless the shift or
 * an SOS still needs it. Repeat calls are cheap: an "on" only refreshes the
 * marker once the reason is held.
 */
export async function setActiveWorkLocationReason(on: boolean): Promise<void> {
  if (!on) {
    await AsyncStorage.removeItem(ACTIVE_WORK_KEY).catch(() => undefined);
    if (!reasons.delete("activeWork")) return;
    await stopUnlessNeeded();
    await applyMode();
    return;
  }
  await AsyncStorage.setItem(ACTIVE_WORK_KEY, String(Date.now())).catch(() => undefined);
  if (reasons.has("activeWork")) return;
  reasons.add("activeWork");
  const bg = await Location.getBackgroundPermissionsAsync().catch(() => null);
  if (bg?.status !== "granted") return;
  await startIfStopped();
  await applyMode();
}

let look: ReturnType<typeof setTimeout> | undefined;
/**
 * Nobody tells when Location comes on: the quick panel does not pause the
 * app. So the updates look by themselves, as long as they are not asking (the
 * driver may lock the phone right after). Timers stand still behind another app.
 */
function lookAgain(): void {
  clearTimeout(look);
  look = setTimeout(() => void askForPositionsAgain().catch(() => undefined), 1_000);
}

/**
 * Location is on: updates that began while it was off ask for positions now.
 * Called at every check that finds it on (useLocationGateCheck), and every
 * second by themselves (lookAgain). Without a stop first: Android refuses a
 * start while the app is not in front, and the updates then stay as they are
 * until the next check.
 */
export function askForPositionsAgain(): Promise<void> {
  return serialised(async () => {
    if (!startedUnasked) return;
    const running = await Location.hasStartedLocationUpdatesAsync(
      BACKGROUND_LOCATION_TASK,
    ).catch(() => false);
    if (!running) return;
    // Still off: a start would ask for nothing again.
    if ((await Location.hasServicesEnabledAsync().catch(() => null)) === false) return lookAgain();
    await startUpdates();
  });
}

async function startUpdates(): Promise<void> {
  const locationOn = (await Location.hasServicesEnabledAsync().catch(() => null)) !== false;
  const mode = locationModeFor({ cadence, precise });
  const options = locationOptionsFor(mode);
  const leg = navigationLeg;
  const sosOnly = sosOnlyNotice();
  // "Online" in the C-trike build, "On duty" in the LGU build.
  const shiftOn = shiftWords(APP_VARIANT).on;
  const notice = sosOnly !== "none"
    ? {
        title: "MOVE SOS active",
        body: sosOnly === "sos_shift"
          ? `Sharing your location with the MOVE Apayao office (and passengers while ${shiftOn.toLowerCase()}).`
          : "Sharing your location with the MOVE Apayao office.",
      }
    : leg
      ? navigationNotice(leg)
      : {
          // The build's own name (D7): "MOVE C-trike Driver" or "MOVE LGU Driver".
          title: `${APP_DISPLAY_NAME} — ${shiftOn}`,
          body: "Sharing your location so passengers can find you.",
        };
  await Location.startLocationUpdatesAsync(BACKGROUND_LOCATION_TASK, {
    accuracy:
      options.accuracy === "bestForNavigation"
        ? Location.Accuracy.BestForNavigation
        : Location.Accuracy.High,
    // Every mode reports on a timer, not on movement, so a stationary
    // vehicle stays fresh (see lib/location-mode.ts). Precise only raises
    // the accuracy.
    timeInterval: options.timeInterval,
    distanceInterval: options.distanceInterval,
    pausesUpdatesAutomatically: false,
    // Android: a persistent notification is REQUIRED for background location.
    // Tapping it opens the app (navigation-resume.ts returns to the
    // navigation screen after a cold start).
    foregroundService: {
      notificationTitle: notice.title,
      notificationBody: notice.body,
      notificationColor: "#2563eb",
    },
    // iOS: show the blue bar so the driver knows location is active.
    showsBackgroundLocationIndicator: true,
    activityType: Location.ActivityType.AutomotiveNavigation,
  });
  startedMode = mode;
  startedNavigationLeg = leg;
  startedSosOnly = sosOnly;
  startedUnasked = !locationOn;
  if (startedUnasked) lookAgain();
}

/**
 * Drops the shift reason: stops background location updates unless an open
 * SOS still needs them (rule 15). Safe to call when not running.
 */
export async function stopBackgroundLocation(): Promise<void> {
  reasons.delete("shift");
  await stopUnlessNeeded();
  // Still running for an SOS: show the SOS text (foreground only).
  await applyMode();
}

/**
 * Stops the updates whatever the reasons: the session is gone, so nothing
 * can be sent (the headless task with no stored session).
 */
export function stopAllBackgroundLocation(): Promise<void> {
  reasons.clear();
  return serialised(async () => {
    await AsyncStorage.removeItem(ACTIVE_WORK_KEY).catch(() => undefined);
    const running = await Location.hasStartedLocationUpdatesAsync(
      BACKGROUND_LOCATION_TASK,
    ).catch(() => false);
    if (running) {
      await Location.stopLocationUpdatesAsync(BACKGROUND_LOCATION_TASK);
    }
    startedMode = null;
    startedSosOnly = null;
  });
}
