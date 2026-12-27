/**
 * The e-trike driver's own route, kept on the phone so the app can start
 * without signal. Pure, so it runs under node:test; hooks/useSavedEtrikeRoute.ts
 * gives it the phone's storage.
 *
 * Only what stays true without signal is kept: the route, its stops and its
 * road line. Never who is waiting, Full, the last stop or the shift. It has no
 * expiry: the server's answer replaces or removes it.
 */
export const ETRIKE_SAVED_ROUTE_KEY = "moveapayao.etrikeRoute.v1";

export interface SavedEtrikeStop {
  id: number;
  name: string;
  sequence: number;
  lat: number;
  lon: number;
  isEnd: boolean;
  directionLabel: string;
}

export interface SavedEtrikeRoute {
  v: 1;
  /** The driver this belongs to. */
  owner: string;
  savedAt: string;
  route: { id: number; name: string; fare: number };
  /** Null: from a server that does not count changes to the stops. */
  stopsVersion: number | null;
  polyline: string | null;
  stops: SavedEtrikeStop[];
}

/** The parts of GET /drivers/me/etrike-route that are kept. */
export interface SavableEtrikeRoute {
  route: { id: number; name: string; fare: number };
  stops: readonly SavedEtrikeStop[];
  stopsVersion?: number;
}

/** Copies field by field, so a new field in the answer is never saved by accident. */
export function buildSavedRoute(
  owner: string,
  { route, stops, stopsVersion }: SavableEtrikeRoute,
  polyline: string | null,
  nowIso: string,
): SavedEtrikeRoute {
  return {
    v: 1,
    owner,
    savedAt: nowIso,
    route: { id: route.id, name: route.name, fare: route.fare },
    stopsVersion: stopsVersion ?? null,
    polyline,
    stops: stops.map((s) => ({
      id: s.id,
      name: s.name,
      sequence: s.sequence,
      lat: s.lat,
      lon: s.lon,
      isEnd: s.isEnd,
      directionLabel: s.directionLabel,
    })),
  };
}

function isStop(value: unknown): value is SavedEtrikeStop {
  const s = value as Partial<SavedEtrikeStop> | null;
  return (
    !!s &&
    typeof s.id === "number" &&
    typeof s.name === "string" &&
    typeof s.sequence === "number" &&
    typeof s.lat === "number" &&
    typeof s.lon === "number" &&
    typeof s.directionLabel === "string"
  );
}

/** The saved copy if it is whole and belongs to `owner`, else null. */
export function parseSavedRoute(raw: string | null, owner: string | null): SavedEtrikeRoute | null {
  if (!raw || !owner) return null;
  try {
    const saved = JSON.parse(raw) as Partial<SavedEtrikeRoute> | null;
    if (saved?.v !== 1 || saved.owner !== owner) return null;
    const { route, stops } = saved;
    if (typeof route?.id !== "number" || typeof route.name !== "string" || typeof route.fare !== "number") return null;
    if (!Array.isArray(stops) || stops.length === 0 || !stops.every(isStop)) return null;
    return saved as SavedEtrikeRoute;
  } catch {
    return null;
  }
}

const without = (saved: SavedEtrikeRoute, ...fields: (keyof SavedEtrikeRoute)[]): string =>
  JSON.stringify(saved, (key, value) => (fields.includes(key as keyof SavedEtrikeRoute) ? undefined : value));

export interface SavedRouteState {
  /** Whose copy has been read from the phone; null before that. */
  owner: string | null;
  route: SavedEtrikeRoute | null;
}

export interface SavedRouteStoreDeps {
  storage: {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
  };
  /** Who is signed in now; null when nobody is. */
  signedIn: () => Promise<string | null>;
  now: () => number;
}

/** One copy on the phone. Steps run one after the other, so a late save never undoes a `forget`. */
export function createSavedRouteStore({ storage, signedIn, now }: SavedRouteStoreDeps) {
  let state: SavedRouteState = { owner: null, route: null };
  const listeners = new Set<() => void>();
  let queue: Promise<void> = Promise.resolve();
  const step = (job: () => Promise<void>): Promise<void> => {
    queue = queue.then(job).catch(() => undefined);
    return queue;
  };
  const set = (next: SavedRouteState) => {
    state = next;
    listeners.forEach((listener) => listener());
  };
  const readFor = async (owner: string) =>
    parseSavedRoute(await storage.getItem(ETRIKE_SAVED_ROUTE_KEY).catch(() => null), owner);

  return {
    getState: (): SavedRouteState => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Reads this driver's copy, once. */
    load: (owner: string) =>
      step(async () => {
        if (state.owner !== owner) set({ owner, route: await readFor(owner) });
      }),
    /**
     * Keeps the route the server just gave. `polyline` undefined: the road is
     * not known yet, so the saved line stays while the stops are the same.
     */
    keep: (owner: string, route: SavableEtrikeRoute, polyline: string | null | undefined) =>
      step(async () => {
        if ((await signedIn()) !== owner) return;
        const before = state.owner === owner ? state.route : await readFor(owner);
        const next = buildSavedRoute(owner, route, polyline ?? null, new Date(now()).toISOString());
        if (polyline === undefined && before && without(before, "savedAt", "polyline") === without(next, "savedAt", "polyline")) {
          next.polyline = before.polyline;
        }
        if (before && without(before, "savedAt") === without(next, "savedAt")) {
          if (state.owner !== owner) set({ owner, route: before });
          return;
        }
        set({ owner, route: next });
        // A phone too full for the new route must not keep an old one.
        await storage
          .setItem(ETRIKE_SAVED_ROUTE_KEY, JSON.stringify(next))
          .catch(() => storage.removeItem(ETRIKE_SAVED_ROUTE_KEY));
      }),
    /** No route any more, not an e-trike driver, or signed out. */
    forget: () =>
      step(async () => {
        if (state.route) set({ owner: state.owner, route: null });
        await storage.removeItem(ETRIKE_SAVED_ROUTE_KEY);
      }),
  };
}
