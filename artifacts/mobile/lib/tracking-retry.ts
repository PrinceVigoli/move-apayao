/**
 * The live position of the c-trike: the connection that never gives up while
 * the ride is on, how old the last position is, and which status wins. Pure
 * (the network comes in as functions), so it is unit tested with node:test.
 *
 * Ages use the server's clock and the phone's running clock, never the
 * phone's date, which can be wrong.
 */
import type { Trip } from "@workspace/api-client-react";
import type { EventStreamHandle, EventStreamHandlers } from "./event-stream";
import { ANSWER_TIMEOUT_MS, answerWithin } from "./offline-errors";
import { isTripEnded } from "./trip-share";
import { tripPollMs, tripStage } from "./trip-view";

const RETRY_MS = [3_000, 6_000, 12_000, 15_000] as const;

/** The wait before try number `failures` + 1. */
export function trackingRetryMs(failures: number): number {
  return RETRY_MS[Math.min(Math.max(0, failures), RETRY_MS.length - 1)]!;
}

/** The server sends a ping every 25 s; silent this long, the connection is dead. */
const SILENT_MS = 60_000;

export interface DriverLocation {
  driverId: string;
  vehicleId: string | null;
  lat: number;
  lon: number;
  /** By the server's clock. */
  ts: number;
  source?: "iot_gps" | "smartphone_gps";
}

export type TrackingLinkState = "live" | "reconnecting" | "stopped";

export interface TrackingSnapshot {
  location: DriverLocation | null;
  /** When that position was taken, on the phone's running clock. */
  lastFixAt: number | null;
  /** The last status the stream sent. */
  tripStatus: string | null;
  state: TrackingLinkState;
}

export const NO_TRACKING: TrackingSnapshot = {
  location: null,
  lastFixAt: null,
  tripStatus: null,
  state: "stopped",
};

export interface TicketAnswer {
  status: number;
  ticket?: string;
  /** The server's clock when it answered, when known. */
  serverNowMs?: number | null;
}

export interface TrackingDeps {
  /** May throw: that is a failed try like any other. */
  ticket: () => Promise<TicketAnswer>;
  open: (ticket: string, handlers: EventStreamHandlers) => EventStreamHandle;
  /** The phone's running clock, in ms. */
  now: () => number;
  onChange: (snapshot: TrackingSnapshot) => void;
}

export interface TrackingLink {
  start: () => void;
  /**
   * The signal is back, or the app is in front again: connect anew at once. A
   * connection from before can be dead without saying so.
   */
  nudge: () => void;
  stop: () => void;
}

const num = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

export function createTrackingLink(deps: TrackingDeps): TrackingLink {
  let snapshot: TrackingSnapshot = { ...NO_TRACKING, state: "reconnecting" };
  let stopped = false;
  let failures = 0;
  let stream: EventStreamHandle | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let silentTimer: ReturnType<typeof setTimeout> | null = null;
  /** The server's clock minus the phone's running clock; null while not known. */
  let clockGap: number | null = null;
  /** Only the newest try may speak. */
  let attempt = 0;

  const set = (change: Partial<TrackingSnapshot>) => {
    snapshot = { ...snapshot, ...change };
    deps.onChange(snapshot);
  };
  const disconnect = () => {
    attempt++;
    if (retryTimer) clearTimeout(retryTimer);
    if (silentTimer) clearTimeout(silentTimer);
    retryTimer = null;
    silentTimer = null;
    stream?.close();
    stream = null;
  };
  const finish = (change: Partial<TrackingSnapshot> = {}) => {
    stopped = true;
    disconnect();
    set({ ...change, state: "stopped" });
  };
  /** Without the server's clock nobody can say how old the last position is: not live. */
  const doubtLastFix = () => {
    if (clockGap !== null || snapshot.lastFixAt === null) return;
    set({ lastFixAt: Math.min(snapshot.lastFixAt, deps.now() - VEHICLE_OLD_MS) });
  };
  const retry = () => {
    if (stopped) return;
    disconnect();
    set({ state: "reconnecting" });
    doubtLastFix();
    retryTimer = setTimeout(() => void connect(), trackingRetryMs(failures++));
  };
  const heard = () => {
    if (silentTimer) clearTimeout(silentTimer);
    silentTimer = setTimeout(retry, SILENT_MS);
  };

  const readLocation = (payload: Record<string, unknown>) => {
    const { driverId, lat, lon, ts } = payload;
    if (typeof driverId !== "string" || !num(lat) || !num(lon)) return;
    const now = deps.now();
    // Without the server's clock: from when it came. "Last known" is old.
    let fixAt = payload.stale === true ? now - VEHICLE_OLD_MS : now;
    if (clockGap !== null && num(ts)) fixAt = Math.min(now, ts - clockGap);
    const seen = snapshot.location;
    if (seen && seen.driverId === driverId && num(ts) && ts < seen.ts) return;
    set({
      location: {
        driverId,
        vehicleId: typeof payload.vehicleId === "string" ? payload.vehicleId : null,
        lat,
        lon,
        ts: num(ts) ? ts : 0,
        source: payload.source === "iot_gps" ? "iot_gps" : "smartphone_gps",
      },
      lastFixAt: fixAt,
    });
  };

  const connect = async (): Promise<void> => {
    const mine = ++attempt;
    const current = () => !stopped && mine === attempt;
    retryTimer = null;
    let answer: TicketAnswer;
    try {
      answer = await answerWithin(deps.ticket(), ANSWER_TIMEOUT_MS);
    } catch {
      if (current()) retry();
      return;
    }
    if (!current()) return;
    if (answer.status === 403 || answer.status === 404) return finish();
    if (answer.status !== 200 || !answer.ticket) return retry();
    if (num(answer.serverNowMs)) {
      const now = deps.now();
      clockGap = answer.serverNowMs - now;
      const last = snapshot.location;
      if (last && last.ts > 0) set({ lastFixAt: Math.min(now, last.ts - clockGap) });
    } else doubtLastFix();

    heard();
    const opened = deps.open(answer.ticket, {
      onOpen: (status) => {
        if (!current()) return;
        if (status === 200) {
          failures = 0;
          heard();
          set({ state: "live" });
        } else if (status === 403 || status === 404) finish();
        else retry();
      },
      onEvent: ({ event, data }) => {
        if (!current()) return;
        heard();
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(data) as Record<string, unknown>;
        } catch {
          return;
        }
        if (!payload || typeof payload !== "object") return;
        if (event === "location") readLocation(payload);
        else if (event === "status" && typeof payload.status === "string") {
          if (isTripEnded(payload.status)) finish({ tripStatus: payload.status });
          else set({ tripStatus: payload.status });
        } else if (event === "end") {
          const reason = typeof payload.reason === "string" ? payload.reason : null;
          if (isTripEnded(reason)) finish({ tripStatus: reason });
          else if (reason === "trip_not_found") finish();
          else retry();
        }
      },
      onEnd: () => {
        if (current()) retry();
      },
    });
    if (current()) stream = opened;
    else opened.close();
  };

  return {
    start: () => {
      deps.onChange(snapshot);
      void connect();
    },
    nudge: () => {
      if (stopped) return;
      disconnect();
      failures = 0;
      // The running clock can stand still while the phone sleeps.
      clockGap = null;
      set({ state: "reconnecting" });
      void connect();
    },
    stop: () => {
      stopped = true;
      disconnect();
    },
  };
}

// --- How old the position is ---------------------------------------------------

const VEHICLE_OLD_MS = 60_000;
const VEHICLE_GONE_MS = 5 * 60_000;

export function fixAgeMs(tracking: TrackingSnapshot, nowMs: number): number | null {
  return tracking.lastFixAt === null ? null : Math.max(0, nowMs - tracking.lastFixAt);
}

/** `old`: drawn grey. `gone`: not drawn. */
export function vehicleLook(ageMs: number | null): "live" | "old" | "gone" {
  if (ageMs === null || ageMs >= VEHICLE_GONE_MS) return "gone";
  return ageMs >= VEHICLE_OLD_MS ? "old" : "live";
}

/** This driver's position, only while it is fresh enough to count minutes from. */
export function freshPosition(
  tracking: TrackingSnapshot,
  driverId: string | null | undefined,
  nowMs: number,
): DriverLocation | null {
  if (!tracking.location || tracking.location.driverId !== driverId) return null;
  return vehicleLook(fixAgeMs(tracking, nowMs)) === "live" ? tracking.location : null;
}

/** `ageMs`: of the last position; null when there was none. */
export function connectionText(state: TrackingLinkState, ageMs: number | null): string {
  if (state === "stopped" || (ageMs !== null && vehicleLook(ageMs) === "gone")) {
    return "We can't see the c-trike right now. You can still call the driver.";
  }
  if (ageMs === null) return state === "live" ? "Waiting for the c-trike's position…" : "Connecting…";
  const minutes = Math.floor(ageMs / 60_000);
  const seen = minutes === 0 ? "just now" : `${minutes} min ago`;
  if (state === "reconnecting") return `Reconnecting… last seen ${seen}`;
  return minutes === 0 ? "Live position" : `Last seen ${seen}`;
}

export function progressPercent(status: string): number {
  switch (status) {
    case "accepted":
      return 10;
    case "arrived":
      return 45;
    case "in_progress":
    case "completing":
      return 60;
    case "completed":
      return 100;
    default:
      return 0;
  }
}

/** The words under the line; the middle one says how the ride is now. */
export function progressWords(status: string): readonly string[] {
  switch (status) {
    case "arrived":
      return ["Driver confirmed", "Driver is here", "Drop-off"];
    case "in_progress":
    case "completing":
    case "completed":
      return ["Driver confirmed", "On board", "Drop-off"];
    default:
      return ["Driver confirmed", "Driver arriving", "Drop-off"];
  }
}

// --- Which status wins -----------------------------------------------------------

export interface StatusMemory {
  tripId: number;
  status: string | null;
  pollAt: number;
  stream: string | null;
}

/** The newest status of the trip and the stream. Completed and cancelled are final. */
export function rememberStatus(
  memory: StatusMemory | null,
  seen: { tripId: number; poll: { status: string; at: number } | null; stream: string | null },
): StatusMemory {
  const old: StatusMemory =
    memory?.tripId === seen.tripId ? memory : { tripId: seen.tripId, status: null, pollAt: -1, stream: null };
  const news: (string | null)[] = [];
  if (seen.poll && seen.poll.at !== old.pollAt) news.push(seen.poll.status);
  if (seen.stream !== old.stream) news.push(seen.stream);
  return {
    tripId: seen.tripId,
    status: news.reduce((status, next) => (isTripEnded(status) ? status : (next ?? status)), old.status),
    pollAt: seen.poll?.at ?? old.pollAt,
    stream: seen.stream,
  };
}

/** How often the tracking screen asks for the trip itself. */
export function trackPollMs(
  trip: Pick<Trip, "status" | "offerPending" | "fareConfirm"> | undefined,
  live: boolean,
): number | false {
  if (!trip) return 5_000;
  if (!["accepted", "arrived", "riding"].includes(tripStage(trip))) return tripPollMs(trip);
  return live ? 10_000 : 5_000;
}
