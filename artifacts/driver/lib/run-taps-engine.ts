/**
 * Saves and sends the e-jeep driver's taps (rules: lib/run-taps-core.ts).
 *
 * - A tap is written to the phone first, and only then shown. It is there after
 *   a restart, with the same tapId.
 * - One sender for all trips, one tap at a time, the oldest first. It runs after
 *   every event that can make a tap sendable: a new tap, an answer, a timer,
 *   the signal, the app in front again, a trip that was read again.
 * - Only ever sent with the session of the driver who tapped. Another driver's
 *   list is deleted; a lost session keeps it for the same driver.
 *
 * Every side effect is passed in, so this runs under node:test with a fake
 * phone, clock and server. lib/run-taps.ts gives it the real ones.
 */
import type { FixedLoopReservation } from "@workspace/api-client-react";
import { ejeepServerRules } from "./old-server";
import {
  TAP_STORE_KEY,
  TAP_TIMEOUT_MS,
  addTap,
  checkedAnswer,
  emptyTapStore,
  forgetHops,
  isHop,
  nextToSend,
  outcomeOf,
  parseTapStore,
  projectRun,
  retryDelayMs,
  settleTap,
  undoLast,
  waitingTaps,
  type LostTaps,
  type ManifestLike,
  type RunProjection,
  type RunTap,
  type SendOutcome,
  type TapAction,
  type TapAnswer,
  type TapStore,
} from "./run-taps-core";
import { jwtStringClaim } from "./session-identity";

/** How soon hops are tried again on a server that had no address for them. */
const NO_HOPS_RETRY_MS = 60_000;

export interface TapStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

export interface TapEngineDeps<M> {
  storage: TapStorage;
  /** Sends one tap; gives back the answer as it came. */
  send(tap: RunTap, signal: AbortSignal, token: string): Promise<unknown>;
  /** Reads the trip from the server, and keeps it. */
  readTrip(runId: number, signal: AbortSignal, token: string): Promise<M>;
  /** The trip as the phone knows it. */
  savedTrip(runId: number): M | undefined;
  /** Writes an answer into the trip the phone knows. `before`: that trip as it was before a hop. */
  apply(tap: RunTap, answer: TapAnswer, before?: M): Promise<void>;
  /** The trip changed on the server: read it again. `runsToo`: also the list of trips, it may have ended. */
  refresh(runId: number, runsToo: boolean): void;
  getAccessToken(): Promise<string | null>;
  /** The server refused the session (401). */
  renewSession(): Promise<unknown>;
  isOnline(): boolean;
  newId(): string;
  /** Date and time, for the taps themselves: a restart must not lose it. */
  now(): number;
  /** The phone's running clock in ms, for waits: nobody can set it back. */
  uptime(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export interface TapListState<M> {
  /** Taps that are saved on the phone and not confirmed by the server. */
  taps: readonly RunTap[];
  lost: readonly LostTaps[];
  /** Taps the server may already have: no Undo. */
  sent: ReadonlySet<string>;
  /** The trip as it was before the hop that is being sent, until its answer is known. */
  held: { tapId: string; runId: number; trip: M } | null;
  /** Trips whose server had no address for hops. */
  noHops: ReadonlySet<number>;
}

export type AddTapResult =
  | { ok: true; tapId: string }
  | { ok: false; reason: "double_tap" | "full" | "nobody_on_board" | "signed_out" };

type Trip = ManifestLike<FixedLoopReservation>;

/** Hops this trip's server does not take. */
const skippedBy =
  (state: Pick<TapListState<Trip>, "noHops">, trip: Trip | undefined) =>
  (tap: RunTap): boolean =>
    isHop(tap) && (state.noHops.has(tap.runId) || (!!trip && !ejeepServerRules(trip).sendsHops));

/** The trip on the screen: what the server said, and the taps it has not confirmed. */
export function shownRun<M extends Trip>(state: TapListState<M>, runId: number, trip: M): RunProjection<FixedLoopReservation> {
  // A newer list may already have the hop whose answer is not known yet.
  const base = state.held?.runId === runId ? state.held.trip : trip;
  return projectRun(base, state.taps.filter((tap) => tap.runId === runId));
}

/** How many taps wait for the signal, of all trips: those of the last trip are not sent either. */
export function waitingFor<M extends Trip>(state: TapListState<M>, tripOf: (runId: number) => M | undefined, now: number): number {
  return waitingTaps(state.taps, now, (tap) => skippedBy(state, tripOf(tap.runId))(tap));
}

export function createTapEngine<M extends Trip>(deps: TapEngineDeps<M>) {
  let owner: string | null = null;
  /** Null until this driver's list has been read. */
  let store: TapStore | null = null;
  /** Tapped, but not on the phone's storage yet. */
  const unsaved = new Set<string>();
  let sent = new Set<string>();
  let held: TapListState<M>["held"] = null;
  /** By the running clock, like `retryAt` and `notBefore`. */
  const noHopsUntil = new Map<number, number>();

  let running = false;
  let busy = false;
  let timer: unknown = null;
  let failures = 0;
  let retryAt = -Infinity;
  /** The server's own "not before" (Retry-After); the signal does not shorten it. */
  let notBefore = -Infinity;
  let stopRequest: (() => void) | null = null;
  /** Counts lists: an answer for an earlier list changes nothing in this one. */
  let list = 0;
  const flushes = new Set<(ok: boolean) => void>();

  const listeners = new Set<() => void>();
  let state: TapListState<M> = { taps: [], lost: [], sent, held, noHops: new Set() };
  const savedTaps = () => store?.taps.filter((tap) => !unsaved.has(tap.tapId)) ?? [];
  const publish = () => {
    state = {
      taps: savedTaps(),
      lost: store?.lost ?? [],
      sent: new Set(sent),
      held,
      noHops: new Set(noHopsUntil.keys()),
    };
    listeners.forEach((listener) => listener());
  };

  // Adding, undoing and changing the driver happen one after the other.
  let steps: Promise<unknown> = Promise.resolve();
  const step = <T>(job: () => Promise<T>): Promise<T> => {
    const done = steps.then(job);
    steps = done.catch(() => undefined);
    return done;
  };
  let writes: Promise<void> = Promise.resolve();
  /** Writes the list as it is by then. A phone that cannot save still sends. */
  const save = (): Promise<void> => {
    writes = writes
      .then(() =>
        store && store.taps.length + store.lost.length > 0
          ? deps.storage.setItem(TAP_STORE_KEY, JSON.stringify(store))
          : deps.storage.removeItem(TAP_STORE_KEY),
      )
      .catch(() => undefined);
    return writes;
  };

  const skips = (tap: RunTap) => skippedBy(state, deps.savedTrip(tap.runId))(tap);
  const finishFlushes = (ok: boolean) => [...flushes].forEach((done) => done(ok));

  /** Hop counts of an old server go when their trip ends. */
  const tidy = () => {
    if (!store) return;
    // The server was put back to one that does not count: show its newest list again.
    if (held && !busy && store.taps.some((tap) => tap.tapId === held?.tapId && skips(tap))) {
      held = null;
      publish();
    }
    const kept = forgetHops(store, deps.now(), (runId) => {
      const trip = deps.savedTrip(runId);
      return {
        sendsHops: trip ? ejeepServerRules(trip).sendsHops : !noHopsUntil.has(runId),
        ended: trip?.run.status === "completed" || trip?.run.status === "cancelled",
      };
    });
    if (kept === store) return;
    store = kept;
    publish();
    void save();
  };

  /** Sends the next tap, or sets a timer for it. */
  const kick = (): void => {
    if (timer !== null) deps.clearTimer(timer);
    timer = null;
    tidy();
    if (!running || !owner || !store || busy) return;
    if (!deps.isOnline()) {
      finishFlushes(false);
      return;
    }
    const now = deps.uptime();
    for (const [runId, until] of noHopsUntil) {
      if (until <= now) {
        noHopsUntil.delete(runId);
        publish();
      }
    }
    const next = nextToSend(savedTaps(), deps.now(), flushes.size > 0, skips);
    const waits = [...noHopsUntil.values()].map((until) => until - now);
    if (next) {
      const wait = Math.max("waitMs" in next ? next.waitMs : 0, retryAt - now, notBefore - now);
      if ("tap" in next && wait <= 0) {
        void sendOne(next.tap);
        return;
      }
      waits.push(wait);
    } else {
      finishFlushes(true);
    }
    if (store.taps.length > 0 && waits.length > 0) timer = deps.setTimer(kick, Math.max(50, Math.min(...waits)));
  };

  /** One request with this driver's session, stopped after 12 seconds. */
  const request = <T>(as: string, job: (signal: AbortSignal, token: string) => Promise<T>): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const controller = new AbortController();
      const stop = () => {
        controller.abort();
        reject(new Error("No answer"));
      };
      const timeout = deps.setTimer(stop, TAP_TIMEOUT_MS);
      stopRequest = stop;
      // Reading the session can hang on a weak signal too, so it is inside the 12 seconds.
      deps
        .getAccessToken()
        .then((token) => {
          if (controller.signal.aborted) throw new Error("Too late");
          if (!token || jwtStringClaim(token, "sub") !== as) throw new Error("No session of this driver");
          return job(controller.signal, token);
        })
        .then(resolve, reject)
        .finally(() => deps.clearTimer(timeout));
    });

  const sendOne = async (tap: RunTap): Promise<void> => {
    busy = true;
    const as = owner!;
    const ofList = list;
    sent.add(tap.tapId);
    if (isHop(tap) && held?.tapId !== tap.tapId) {
      const trip = deps.savedTrip(tap.runId);
      held = trip ? { tapId: tap.tapId, runId: tap.runId, trip } : null;
    }
    publish();
    try {
      let result: SendOutcome;
      let failure: unknown = null;
      try {
        const answer = checkedAnswer(tap, await request(as, (signal, token) => deps.send(tap, signal, token)));
        if (!answer) throw new Error("Not an answer to this tap");
        await deps.apply(tap, answer, held?.tapId === tap.tapId ? held.trip : undefined).catch(() => undefined);
        result = { outcome: "ok" };
      } catch (error) {
        failure = error;
        if ((error as { status?: unknown } | null)?.status === 401) void deps.renewSession().catch(() => undefined);
        result = outcomeOf(tap, error);
        if (result.outcome === "read_again") {
          result = await request(as, (signal, token) => deps.readTrip(tap.runId, signal, token)).then(
            (trip) => outcomeOf(tap, error, trip),
            (readError: unknown) => {
              failure = readError;
              return outcomeOf(tap, readError);
            },
          );
        }
      }
      if (ofList !== list || !store) return;

      if (result.outcome === "ok" || result.outcome === "drop") {
        store = settleTap(store, tap, result, skips);
        held = null;
        failures = 0;
        retryAt = notBefore = -Infinity;
        publish();
        void save();
        if (result.outcome === "drop" || !store.taps.some((other) => other.runId === tap.runId && !skips(other))) {
          deps.refresh(tap.runId, tap.kind === "arrive" || result.outcome === "drop");
        }
      } else if (result.outcome === "old_server") {
        noHopsUntil.set(tap.runId, deps.uptime() + NO_HOPS_RETRY_MS);
        held = null;
        failures = 0;
        retryAt = -Infinity;
        publish();
      } else {
        const afterMs = "afterMs" in result ? result.afterMs : undefined;
        retryAt = deps.uptime() + retryDelayMs(failures);
        failures += 1;
        if (afterMs !== undefined) notBefore = deps.uptime() + afterMs;
        // No signal after all: whoever waits for the taps is told now.
        if (typeof (failure as { status?: unknown } | null)?.status !== "number") finishFlushes(false);
      }
    } finally {
      busy = false;
      kick();
    }
  };

  /** Forgets the list in memory; what was asked for it no longer counts. */
  const reset = () => {
    list += 1;
    stopRequest?.();
    store = null;
    held = null;
    sent = new Set();
    unsaved.clear();
    noHopsUntil.clear();
    failures = 0;
    retryAt = notBefore = -Infinity;
    finishFlushes(false);
  };

  return {
    getState: (): TapListState<M> => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    start(): void {
      running = true;
      kick();
    },
    stop(): void {
      running = false;
      kick();
      finishFlushes(false);
    },

    /** The signed-in driver. Null: signed out or a lost session; the taps stay, unsent. */
    setOwner: (next: string | null): Promise<void> =>
      step(async () => {
        owner = next;
        if (next && store?.owner !== next) {
          reset();
          const ofList = list;
          await writes;
          const raw = await deps.storage.getItem(TAP_STORE_KEY).catch(() => null);
          if (ofList !== list) return; // signed out meanwhile
          const saved = parseTapStore(raw, next);
          store = saved ?? emptyTapStore(next);
          // Nobody knows which of these the server already has.
          sent = new Set(store.taps.map((tap) => tap.tapId));
          publish();
          if (raw && !saved) await save();
        }
        kick();
      }),

    /** The driver signed out: nothing is kept. */
    clear(): void {
      reset();
      owner = null;
      publish();
      void save();
    },

    /** Saves a tap, then shows it. A tap that cannot count is refused here. */
    add(input: { runId: number } & TapAction): Promise<AddTapResult> {
      const at = deps.now();
      return step(async (): Promise<AddTapResult> => {
        if (!owner || !store) return { ok: false, reason: "signed_out" };
        const trip = held?.runId === input.runId ? held.trip : deps.savedTrip(input.runId);
        if (trip && (input.kind === "on" || input.kind === "off")) {
          // Counted with the taps the screen does not show yet.
          const { load } = projectRun(trip, store.taps.filter((tap) => tap.runId === input.runId));
          if (input.kind === "on" && load.full) return { ok: false, reason: "full" };
          if (input.kind === "off" && load.onBoard === 0) return { ok: false, reason: "nobody_on_board" };
        }
        const tap: RunTap = { ...input, tapId: deps.newId(), at };
        const next = addTap(store, tap, sent);
        if (next === store) return { ok: false, reason: "double_tap" };
        store = next;
        unsaved.add(tap.tapId);
        await save();
        unsaved.delete(tap.tapId);
        publish();
        kick();
        return { ok: true, tapId: tap.tapId };
      });
    },

    /** Takes back the newest tap of this trip. Null: too late. */
    undo(runId: number): Promise<RunTap | null> {
      const at = deps.now();
      return step(async () => {
        if (!store) return null;
        const { store: next, undone } = undoLast(store, runId, at, sent);
        if (!undone) return null;
        store = next;
        publish();
        void save();
        kick();
        return undone;
      });
    },

    dismissLost(): void {
      if (!store || store.lost.length === 0) return;
      store = { ...store, lost: [] };
      publish();
      void save();
    },

    /** Taps that could still be sent. */
    unsent: (): number => store?.taps.filter((tap) => !skips(tap)).length ?? 0,

    /**
     * Sends everything now, without the 5 seconds. False: something is still on
     * the phone, because there is no signal or 12 seconds are over.
     */
    async flushNow(): Promise<boolean> {
      await steps;
      if (!store || !store.taps.some((tap) => !skips(tap))) return true;
      if (!running || !owner || !deps.isOnline()) return false;
      return new Promise<boolean>((resolve) => {
        const done = (ok: boolean) => {
          flushes.delete(done);
          deps.clearTimer(timeout);
          resolve(ok);
        };
        const timeout = deps.setTimer(() => done(false), TAP_TIMEOUT_MS);
        flushes.add(done);
        retryAt = -Infinity;
        kick();
      });
    },

    /** Signal is back, or the app is in front again: do not wait for the next try. */
    wake(): void {
      failures = 0;
      retryAt = -Infinity;
      kick();
    },
    /**
     * A trip was read again: its server may have been updated, or the trip
     * ended. Or the phone is locked, where no timer comes: then every new
     * position asks.
     */
    recheck(): void {
      if (store && store.taps.length > 0) kick();
    },
  };
}
