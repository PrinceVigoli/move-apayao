import {
  SOS_STATE_KEY,
  applyActivePoll,
  applyCancelResult,
  applyLocationResult,
  applyRaiseResult,
  locationBody,
  mergeStickyCancel,
  nextTriggerState,
  parseSosState,
  raiseBody,
  requestSosCancel,
  sosForOwner,
  sosOutboxNext,
  sosStepWantsFix,
  withFix,
  type ServerSos,
  type SosApplied,
  type SosEvent,
  type SosFix,
  type SosHttpResult,
  type SosLocalState,
  type SosTombstone,
} from "./sos-core";

/**
 * The SOS outbox engine (review B6), free of React Native so node:test can
 * drive it with an in-memory store and a fake server. lib/sos-outbox.ts
 * builds the app's one instance from AsyncStorage, the session and fetch;
 * the app (SosProvider) and the headless background task both use it.
 *
 * Every change runs under one lock per JS runtime and re-reads the stored
 * record first. The two runtimes (app and headless task) can overlap only
 * briefly; the server is idempotent on the request id and the SOS id, a
 * stale write heals at the next send (409 SOS_CLOSED clears it), and "I'm
 * safe" is sticky across such a write (review M2).
 */

/** An SOS this phone cleared (review M1): a late poll never reopens it. */
export const SOS_TOMBSTONE_KEY = "moveapayao.sosTombstone";

const REQUEST_TIMEOUT_MS = 20_000;
/** At most this many requests per drain (raise, then location or cancel). */
const MAX_STEPS = 3;

export interface SosStore {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

/** A forced token refresh: a new token, a dead session, or no answer. */
export type SosRefresh = { kind: "token"; token: string } | { kind: "expired" } | { kind: "network" };

export interface SosEngineDeps {
  store: SosStore;
  /** The signed-in user (kept from storage while the token is expired). */
  getOwnerId(): Promise<string | null>;
  /** A usable access token, refreshed if it looks expired; null without one. */
  getToken(): Promise<string | null>;
  /** Refresh now, whatever the token's expiry says (review I1). */
  refreshToken(): Promise<SosRefresh>;
  /** One HTTP call; never rejects (no answer is `{ kind: "network" }`). */
  request(path: string, body: Record<string, unknown> | null, token: string): Promise<SosHttpResult>;
  now(): number;
}

export type SosListener = (state: SosLocalState | null, event: SosEvent) => void;

/** A place for the send that waits for it: the alert itself, or the next point after it. */
export type SosFixSource = (step: "raise" | "location") => Promise<SosFix | null>;

export function createSosEngine(deps: SosEngineDeps) {
  const listeners = new Set<SosListener>();
  let lock: Promise<unknown> = Promise.resolve();
  let draining: Promise<void> | null = null;

  function emit(state: SosLocalState | null, event: SosEvent): void {
    for (const l of listeners) {
      try {
        l(state, event);
      } catch {
        /* a listener must never break the outbox */
      }
    }
  }

  function locked<T>(work: () => Promise<T>): Promise<T> {
    const run = lock.then(work, work);
    lock = run.catch(() => undefined);
    return run;
  }

  async function readRaw(): Promise<SosLocalState | null> {
    return parseSosState(await deps.store.getItem(SOS_STATE_KEY).catch(() => null));
  }

  async function readTombstone(): Promise<SosTombstone | null> {
    const raw = await deps.store.getItem(SOS_TOMBSTONE_KEY).catch(() => null);
    if (!raw) return null;
    try {
      const t = JSON.parse(raw) as Partial<SosTombstone>;
      if (typeof t.clearedAt !== "number") return null;
      return { sosId: typeof t.sosId === "number" ? t.sosId : null, clearedAt: t.clearedAt };
    } catch {
      return null;
    }
  }

  async function write(prev: SosLocalState | null, state: SosLocalState | null): Promise<void> {
    if (state) {
      await deps.store.setItem(SOS_STATE_KEY, JSON.stringify(state));
      return;
    }
    await deps.store.removeItem(SOS_STATE_KEY);
    if (prev) {
      const tomb: SosTombstone = { sosId: prev.sosId, clearedAt: deps.now() };
      await deps.store.setItem(SOS_TOMBSTONE_KEY, JSON.stringify(tomb)).catch(() => undefined);
    }
  }

  /**
   * Applies `change` to the stored record under the lock. `change` gets the
   * current record of this owner (or null) and returns the outcome; a record
   * of another account is left alone unless `replaceOther`.
   */
  function update(
    ownerId: string,
    change: (current: SosLocalState | null) => SosApplied,
    replaceOther = false,
  ): Promise<SosApplied> {
    return locked(async () => {
      const stored = await readRaw();
      const foreign = stored !== null && stored.ownerId !== ownerId;
      if (foreign && !replaceOther) return { state: null, event: "none" as const };
      const raw = foreign ? null : stored;
      const applied = change(raw);
      let next = mergeStickyCancel(raw, applied.state);
      if (next !== raw) {
        // Another runtime may have confirmed "I'm safe" since the read.
        const latest = await readRaw();
        if (latest && latest.ownerId === ownerId) next = mergeStickyCancel(latest, next);
        await write(raw, next);
      }
      const out = { state: next, event: applied.event };
      emit(out.state, out.event);
      return out;
    });
  }

  /**
   * Sends once; a 401 forces a token refresh and resends once with the same
   * body (review I1), so only a 401 on a freshly refreshed token counts.
   * "expired": the refresh itself was refused, the session is dead.
   */
  async function send(
    path: string,
    body: Record<string, unknown> | null,
  ): Promise<SosHttpResult | { kind: "expired" }> {
    const token = await deps.getToken().catch(() => null);
    if (!token) return { kind: "network" };
    const first = await deps.request(path, body, token);
    if (first.kind !== "http" || first.status !== 401) return first;
    const fresh = await deps.refreshToken().catch((): SosRefresh => ({ kind: "network" }));
    if (fresh.kind === "network") return { kind: "network" };
    if (fresh.kind === "expired") return fresh;
    return deps.request(path, body, fresh.token);
  }

  /** "expired" outside the raise: just try again later. */
  function asResult(r: SosHttpResult | { kind: "expired" }): SosHttpResult {
    return r.kind === "expired" ? { kind: "network" } : r;
  }

  async function runDrain(getFix?: SosFixSource): Promise<void> {
    const ownerId = await deps.getOwnerId().catch(() => null);
    if (!ownerId) return;
    let fixAsked = false;
    for (let i = 0; i < MAX_STEPS; i += 1) {
      const state = sosForOwner(await readRaw(), ownerId);
      const step = sosOutboxNext(state, deps.now());
      if (!state || step.kind === "none" || step.kind === "wait") return;
      if (getFix && !fixAsked && sosStepWantsFix(step)) {
        fixAsked = true;
        const fix = await getFix(step.kind).catch(() => null);
        if (fix) await api.recordSosFix(ownerId, fix);
      }
      const current = sosForOwner(await readRaw(), ownerId);
      if (!current) return;
      if (step.kind === "raise") {
        const sent = await send("/drivers/me/sos", raiseBody(current, deps.now()));
        // A dead session: never refused, never dropped. The record is kept
        // as it is (rule 18) and the sign-in screen shows "SOS not sent"
        // (review I4); signing in again sends it with the same id.
        if (sent.kind === "expired") return;
        const result = sent;
        await update(ownerId, (now) =>
          now && now.requestId === current.requestId && now.phase === "sending"
            ? applyRaiseResult(now, result, deps.now())
            : { state: now, event: "none" },
        );
        if (result.kind !== "ok") return;
      } else if (step.kind === "location") {
        const body = locationBody(current, deps.now());
        if (!body || current.sosId === null) {
          // No fix yet: try again at the next tick that has one.
          await update(ownerId, (now) =>
            now ? applyLocationResult(now, { kind: "network" }, deps.now()) : { state: null, event: "none" },
          );
          return;
        }
        const result = asResult(await send(`/drivers/me/sos/${current.sosId}/location`, body));
        await update(ownerId, (now) =>
          // A cancel confirmed meanwhile wins; never resurrect a cleared SOS.
          now && now.sosId === current.sosId && !now.cancelRequested
            ? applyLocationResult(now, result, deps.now())
            : { state: now, event: "none" },
        );
        return;
      } else if (step.kind === "cancel") {
        if (current.sosId === null) return;
        const result = asResult(await send(`/drivers/me/sos/${current.sosId}/cancel`, {}));
        await update(ownerId, (now) =>
          now && now.sosId === current.sosId ? applyCancelResult(now, result, deps.now()) : { state: now, event: "none" },
        );
        return;
      }
    }
  }

  const api = {
    /** Called with the stored record after every change in this runtime. */
    subscribe(listener: SosListener): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    /** The stored SOS of the signed-in user (null for another account or signed out). */
    async readSos(): Promise<SosLocalState | null> {
      const [state, userId] = await Promise.all([readRaw(), deps.getOwnerId().catch(() => null)]);
      return sosForOwner(state, userId);
    },

    /** The stored SOS of any account: the sign-in screens (review I4). */
    readAnyOwner(): Promise<SosLocalState | null> {
      return readRaw();
    },

    /**
     * The hold completed: stores the SOS before anything is sent, so it
     * survives no signal and a restart. An SOS already sending or open is
     * kept (one alert, A8); otherwise a new record with a fresh id from
     * `mintId`. A record left by another account is replaced: this driver's
     * emergency comes first.
     */
    async storeNewSos(input: {
      ownerId: string;
      fix: SosFix | null;
      driverName?: string | null;
      plate?: string | null;
      mintId: () => string;
    }): Promise<SosLocalState | null> {
      const applied = await update(
        input.ownerId,
        (current) => {
          const next = nextTriggerState(current, { ...input, now: deps.now() }, input.mintId);
          return { state: next, event: next === current ? "none" : "retry" };
        },
        true,
      );
      return applied.state;
    },

    /** Records a newer fix (the background task and the app timer both call it). */
    async recordSosFix(ownerId: string, fix: SosFix): Promise<void> {
      await update(ownerId, (current) =>
        current ? { state: withFix(current, fix), event: "none" } : { state: null, event: "none" },
      );
    },

    /** "I'm safe" confirmed. The cancel itself is sent by the next drain. */
    async requestCancel(ownerId: string): Promise<SosLocalState | null> {
      const applied = await update(ownerId, (current) =>
        current ? { state: requestSosCancel(current, deps.now()), event: "none" } : { state: null, event: "none" },
      );
      return applied.state;
    },

    /** The active SOS poll's answer (restore after a restart; the office resolved it). */
    async applyPoll(ownerId: string, poll: { sos: ServerSos | null; requestedAt: number }): Promise<SosApplied> {
      const tomb = await readTombstone();
      return update(ownerId, (current) => applyActivePoll(current, poll, ownerId, deps.now(), tomb));
    },

    /** Forgets the stored SOS (a refused one dismissed, or the sign-in card dismissed). */
    async forgetSos(ownerId: string): Promise<void> {
      // "none": the driver removed it here; nothing to announce as "closed".
      await update(ownerId, () => ({ state: null, event: "none" }));
    },

    /** The sign-in screen's "Dismiss": forgets whatever SOS is stored. */
    async forgetAnyOwner(): Promise<void> {
      await locked(async () => {
        const prev = await readRaw();
        await write(prev, null);
        // Not "closed": dismissing never announces "Your SOS is closed."
        emit(null, "none");
      });
    },

    /**
     * Sends whatever the stored SOS needs now: the raise (retried every 15 s,
     * same request id), a location every 30 s, or the cancel. One drain at a
     * time per runtime; callers during a drain share it. `getFix` is asked
     * only when a send is due. Never rejects.
     */
    drain(getFix?: SosFixSource): Promise<void> {
      if (!draining) {
        draining = runDrain(getFix)
          .catch((e: unknown) => {
            console.warn("[sos] drain failed:", e instanceof Error ? e.message : e);
          })
          .finally(() => {
            draining = null;
          });
      }
      return draining;
    },
  };
  return api;
}

export type SosEngine = ReturnType<typeof createSosEngine>;

/** The engine's HTTP call over fetch (20 s timeout); never rejects. */
export function fetchSosRequest(
  baseUrl: string,
  headers: () => Record<string, string>,
): SosEngineDeps["request"] {
  return async (path, body, token) => {
    if (!baseUrl) return { kind: "network" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      const resp = await fetch(`${baseUrl.replace(/\/+$/, "")}/api${path}`, {
        method: body ? "POST" : "GET",
        headers: { ...headers(), "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: body ? JSON.stringify(body) : undefined,
        signal: controller.signal,
      });
      const data: unknown = await resp.json().catch(() => null);
      if (resp.ok) return { kind: "ok", status: resp.status, body: data };
      const code = (data as { code?: unknown } | null)?.code;
      return { kind: "http", status: resp.status, code: typeof code === "string" ? code : null, body: data };
    } catch {
      return { kind: "network" };
    } finally {
      clearTimeout(timer);
    }
  };
}
