/**
 * The single source of driver gates (review B1, cross-cutting rule 14).
 *
 * Gates are full-screen blocks that keep a driver from working until they act.
 * They are checked in one fixed order and only the first pending gate is
 * returned. While the driver has active work (a trip from accepted to
 * in_progress, a run boarding or on_route, an open walk-up, or an open SOS),
 * every gate except wrong_app is DEFERRED: it shows as a non-blocking banner,
 * location keeps broadcasting, and the trip, run and SOS screens stay usable.
 * The gate applies once the work ends. No gate ever cancels or changes active
 * work (rule 13).
 *
 * Adding a gate (Tasks 36 and 41): add its name to DRIVER_GATE_ORDER, add its
 * input to DriverGateState, and add a line to pendingGates. Pre-shift is an
 * action precondition, not a gate. Task 44 sets `activeWork.sos`.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type { WorkVariant } from "./driver-mode";

export const DRIVER_GATE_ORDER = ["wrong_app", "reconsent", "municipality", "location"] as const;
export type DriverGate = (typeof DRIVER_GATE_ORDER)[number];

export interface DriverActiveWork {
  /** A trip in accepted, arrived or in_progress. */
  trip: boolean;
  /** An e-jeep run boarding or on_route. */
  run: boolean;
  /** An open walk-up trip (added by the walk-up task). */
  walkUp: boolean;
  /** An open SOS (Task 44). */
  sos: boolean;
}

export const NO_ACTIVE_WORK: DriverActiveWork = { trip: false, run: false, walkUp: false, sos: false };

export interface DriverGateState {
  /** The account belongs to the other driver app. */
  wrongApp: boolean;
  /** The stored Terms or Privacy version is older than the bundled one. */
  needsReconsent: boolean;
  /** Task 36: the driver has not chosen their municipality. */
  needsMunicipality?: boolean;
  /** Task 41: location permission or services are off. */
  locationOff?: boolean;
  /**
   * "unknown" until the active-work queries have been fetched this app
   * session. A deferrable gate stays deferred while unknown, so a trip is
   * never cut off on a guess.
   */
  activeWork: DriverActiveWork | "unknown";
}

export interface DriverGateDecision {
  /** The first pending gate in DRIVER_GATE_ORDER, or null. */
  gate: DriverGate | null;
  /** True when the gate is shown as a banner because of active work. */
  deferred: boolean;
  /** No new offers, shifts or runs may start. */
  blocksNewWork: boolean;
  /** Stop broadcasting location and end the local shift. */
  stopsBroadcasting: boolean;
}

/**
 * Active-work status sets. Client mirrors of the server's DRIVER_ACTIVE trip
 * set from accepted on (a matched trip is an unanswered offer, not work) and
 * of RUN_ACTIVE in api-server lib/run-status.ts.
 */
export const ACTIVE_TRIP_STATUSES: readonly string[] = ["accepted", "arrived", "in_progress"];
export const ACTIVE_RUN_STATUSES: readonly string[] = ["boarding", "on_route"];

/** Active work from the driver's trip list and e-jeep run list. */
export function activeWorkFrom(lists: {
  trips?: readonly { status: string }[];
  runs?: readonly { status: string }[];
}): DriverActiveWork {
  return {
    ...NO_ACTIVE_WORK,
    trip: (lists.trips ?? []).some((t) => ACTIVE_TRIP_STATUSES.includes(t.status)),
    run: (lists.runs ?? []).some((r) => ACTIVE_RUN_STATUSES.includes(r.status)),
  };
}

/**
 * Active work from session-latched query data (lib/session-latch.ts):
 * undefined means "not fetched successfully this session". Only an approved
 * driver has work. E-jeep runs come from several service dates (today and
 * yesterday, for a run that crosses Manila midnight); all must be known.
 * E-trike mode has no trips, runs or walk-ups (being online is not work), so
 * its active work is known at once and never "unknown"; an SOS is added by
 * withSosWork.
 */
export function deriveActiveWork(input: {
  isDriver: boolean;
  variant: WorkVariant;
  trips?: readonly { status: string }[];
  /** The trike's current walk-up (undefined until fetched this session). E-jeep ignores it. */
  walkUp?: { walkUp: unknown | null };
  runLists?: readonly (readonly { status: string }[] | undefined)[];
}): DriverActiveWork | "unknown" {
  if (!input.isDriver) return NO_ACTIVE_WORK;
  if (input.variant === "etrike") return NO_ACTIVE_WORK;
  if (input.variant === "trike") {
    if (input.trips === undefined || input.walkUp === undefined) return "unknown";
    return { ...activeWorkFrom({ trips: input.trips }), walkUp: input.walkUp.walkUp != null };
  }
  const lists = input.runLists ?? [];
  if (lists.length === 0 || lists.some((l) => l === undefined)) return "unknown";
  return activeWorkFrom({ runs: lists.flatMap((l) => l ?? []) });
}

/**
 * Adds an open SOS (Task 44) to the active work. The SOS comes from the
 * device's own SOS record, so it is known even while the trip and run lists
 * are not: an open SOS is active work for certain, and every gate but
 * wrong_app defers to a banner (B1). Trip and run stay false until fetched.
 */
export function withSosWork(work: DriverActiveWork | "unknown", sosOpen: boolean): DriverActiveWork | "unknown" {
  if (!sosOpen) return work;
  return work === "unknown" ? { ...NO_ACTIVE_WORK, sos: true } : { ...work, sos: true };
}

export function hasActiveWork(work: DriverActiveWork | "unknown"): boolean {
  if (work === "unknown") return false;
  return work.trip || work.run || work.walkUp || work.sos;
}

function pendingGates(state: DriverGateState): Record<DriverGate, boolean> {
  return {
    wrong_app: state.wrongApp,
    reconsent: state.needsReconsent,
    municipality: state.needsMunicipality === true,
    location: state.locationOff === true,
  };
}

/**
 * Task 36 / final review B minor 2: a gate deferred to a banner by active
 * work still blocks NEW work (going online, accepting an offer, starting a
 * run). The message to show, or null when new work may start. A full-screen
 * gate replaces the screen anyway, so this matters for deferred gates.
 */
export function newWorkBlockedMessage(decision: Pick<DriverGateDecision, "gate" | "blocksNewWork">): string | null {
  if (!decision.blocksNewWork || decision.gate === null) return null;
  switch (decision.gate) {
    case "reconsent":
      return "Review and accept the updated terms before taking new work.";
    case "municipality":
      return "Choose your municipality before taking new work.";
    case "location":
      return "Turn on location before taking new work.";
    case "wrong_app":
      return "This account can't take work in this app.";
  }
}

export function resolveDriverGate(state: DriverGateState): DriverGateDecision {
  const pending = pendingGates(state);
  const gate = DRIVER_GATE_ORDER.find((g) => pending[g]) ?? null;
  if (gate === null) {
    return { gate: null, deferred: false, blocksNewWork: false, stopsBroadcasting: false };
  }
  // A wrong-app account must not work in this app at all; the server already
  // refuses a class change during an active trip or run.
  const deferred =
    gate !== "wrong_app" && (state.activeWork === "unknown" || hasActiveWork(state.activeWork));
  return { gate, deferred, blocksNewWork: true, stopsBroadcasting: !deferred };
}
