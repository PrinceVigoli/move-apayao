import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  APIProvider,
  Map as GoogleMap,
  Marker as GoogleMarker,
  useMap,
} from "@vis.gl/react-google-maps";
import {
  CircleAlert,
  CircleCheck,
  CircleX,
  ExternalLink,
  LoaderCircle,
  MapPin,
  Phone,
  RefreshCw,
  Truck,
} from "lucide-react";
import {
  DELAYED_COPY,
  ENDED_COPY,
  GONE_STATE,
  INITIAL_STATE,
  announcement,
  currentVehicleAge,
  formatCoordinates,
  formatManilaTime,
  formatUpdatedAgo,
  googleMapsUrl,
  headline,
  isLocationDelayed,
  nextState,
  parsePublicTripShare,
  TOKEN_STORAGE_KEY,
  nextPollDelayMs,
  resolveShareToken,
  shouldPoll,
  type PageState,
  type PollOutcome,
  type PublicTripShare,
} from "@/lib/trip-share";

const API_BASE = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "");
const browserMapsKey = import.meta.env.VITE_GOOGLE_MAPS_BROWSER_API_KEY?.trim();

/**
 * The token is a bearer credential. This file never logs it, never writes it
 * to storage, and only sends it in the API request path.
 */
async function fetchShare(
  token: string,
  signal: AbortSignal,
): Promise<PollOutcome> {
  try {
    const response = await fetch(
      `${API_BASE}/api/public/trip-share/${encodeURIComponent(token)}`,
      {
        signal,
        cache: "no-store",
        credentials: "omit",
        headers: { Accept: "application/json" },
      },
    );
    if (response.status === 404) return { kind: "gone" };
    if (!response.ok) return { kind: "error" };
    const data = parsePublicTripShare(await response.json());
    return data ? { kind: "ok", data } : { kind: "error" };
  } catch {
    return { kind: "error" };
  }
}

function takeShareToken(): string | null {
  let storage: Storage | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  const resolved = resolveShareToken(window.location.pathname, storage);
  if (resolved.persist && resolved.token) {
    try {
      storage?.setItem(TOKEN_STORAGE_KEY, resolved.token);
    } catch {
      // Storage blocked: the token stays in memory for this load only.
    }
  }
  if (resolved.cleanPath) {
    window.history.replaceState(null, "", resolved.cleanPath);
  }
  return resolved.token;
}

function useTripShare(token: string | null) {
  const [state, setState] = useState<PageState>(
    token ? INITIAL_STATE : GONE_STATE,
  );
  const stateRef = useRef(state);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let controller: AbortController | undefined;

    const poll = async () => {
      timer = undefined;
      controller = new AbortController();
      const outcome = await fetchShare(token, controller.signal);
      if (cancelled) return;
      const next = nextState(stateRef.current, outcome, Date.now());
      stateRef.current = next;
      setState(next);
      if (shouldPoll(next)) timer = setTimeout(poll, nextPollDelayMs(next));
    };

    // A phone that was asleep catches up as soon as the page is visible.
    const onVisible = () => {
      if (
        document.visibilityState === "visible" &&
        timer !== undefined &&
        shouldPoll(stateRef.current)
      ) {
        clearTimeout(timer);
        void poll();
      }
    };
    document.addEventListener("visibilitychange", onVisible);

    void poll();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [token, attempt]);

  const retry = useCallback(() => {
    const current = stateRef.current;
    const next: PageState = {
      ...current,
      phase: current.data ? current.phase : "loading",
    };
    stateRef.current = next;
    setState(next);
    setAttempt((n) => n + 1);
  }, []);

  return { state, retry };
}

/** Re-render every second while `enabled`, so "Updated n s ago" counts up. */
function useNow(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [enabled]);
  return now;
}

/**
 * Keep the page out of search results and keep the token out of Referer
 * headers. The `origin` policy (not `no-referrer`) is deliberate: Google Maps
 * rejects a key restricted by HTTP referrer when no Referer is sent, and the
 * origin alone never contains the path.
 */
function useSharePageMeta() {
  useEffect(() => {
    const previousTitle = document.title;
    document.title = "Live trip | MOVE Apayao";
    const added: HTMLMetaElement[] = [];
    for (const [name, content] of [
      ["robots", "noindex, nofollow"],
      ["referrer", "origin"],
    ] as const) {
      const meta = document.createElement("meta");
      meta.name = name;
      meta.content = content;
      document.head.appendChild(meta);
      added.push(meta);
    }
    return () => {
      document.title = previousTitle;
      for (const meta of added) meta.remove();
    };
  }, []);
}

function vehicleIcon(heading: number | null) {
  const rotation = heading ?? 0;
  const arrow =
    heading === null
      ? ""
      : `<path d="M20 5 26 17H14Z" fill="#ffffff" transform="rotate(${rotation} 20 20)"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><circle cx="20" cy="20" r="16" fill="#145c3b" stroke="#b8ed50" stroke-width="4"/>${heading === null ? '<circle cx="20" cy="20" r="5" fill="#ffffff"/>' : arrow}</svg>`;
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg)}`;
}

function FitTrip({
  points,
  refitKey,
}: {
  points: Array<{ lat: number; lng: number }>;
  refitKey: string;
}) {
  const map = useMap();
  const pointsRef = useRef(points);
  pointsRef.current = points;
  useEffect(() => {
    const current = pointsRef.current;
    if (!map || current.length === 0) return;
    if (current.length === 1) {
      map.setCenter(current[0]!);
      map.setZoom(15);
      return;
    }
    map.fitBounds(
      {
        north: Math.max(...current.map((p) => p.lat)),
        south: Math.min(...current.map((p) => p.lat)),
        east: Math.max(...current.map((p) => p.lng)),
        west: Math.min(...current.map((p) => p.lng)),
      },
      48,
    );
  }, [map, refitKey]);
  return null;
}

function hasCoords(place: {
  lat: number | null;
  lon: number | null;
}): place is { lat: number; lon: number } & typeof place {
  return place.lat !== null && place.lon !== null;
}

function TripMap({ data }: { data: PublicTripShare }) {
  const pickup = hasCoords(data.pickup) ? data.pickup : null;
  const dropoff = hasCoords(data.dropoff) ? data.dropoff : null;
  const vehicle = data.vehicle;

  const points = useMemo(() => {
    const list: Array<{ lat: number; lng: number }> = [];
    if (pickup) list.push({ lat: pickup.lat, lng: pickup.lon });
    if (dropoff) list.push({ lat: dropoff.lat, lng: dropoff.lon });
    if (vehicle) list.push({ lat: vehicle.lat, lng: vehicle.lon });
    return list;
  }, [pickup, dropoff, vehicle]);

  if (!browserMapsKey || points.length === 0) return null;

  return (
    <div
      role="group"
      aria-label="Map showing the pickup, the drop-off and the vehicle. The same details are listed below the map."
      className="h-[300px] overflow-hidden rounded-2xl border border-border sm:h-[360px]"
    >
      <APIProvider apiKey={browserMapsKey} language="en" region="PH">
        <GoogleMap
          defaultCenter={points[0]!}
          defaultZoom={14}
          gestureHandling="cooperative"
          mapTypeControl={false}
          streetViewControl={false}
          fullscreenControl
          clickableIcons={false}
        >
          <FitTrip
            points={points}
            refitKey={`${pickup ? 1 : 0}${dropoff ? 1 : 0}${vehicle ? 1 : 0}`}
          />
          {pickup && (
            <GoogleMarker
              position={{ lat: pickup.lat, lng: pickup.lon }}
              title={`Pickup: ${pickup.label ?? "pickup point"}`}
              label="A"
            />
          )}
          {dropoff && (
            <GoogleMarker
              position={{ lat: dropoff.lat, lng: dropoff.lon }}
              title={`Drop-off: ${dropoff.label ?? "drop-off point"}`}
              label="B"
            />
          )}
          {vehicle && (
            <GoogleMarker
              position={{ lat: vehicle.lat, lng: vehicle.lon }}
              title="Vehicle"
              icon={vehicleIcon(vehicle.heading)}
              zIndex={10}
            />
          )}
        </GoogleMap>
      </APIProvider>
    </div>
  );
}

function EmergencyLink() {
  return (
    <a
      href="tel:911"
      className="inline-flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border-2 border-red-700 bg-white px-5 py-3 font-bold text-red-700 transition hover:bg-red-50 focus-visible:outline-offset-2 sm:w-auto"
    >
      <Phone size={18} aria-hidden="true" />
      Emergency? Call 911
    </a>
  );
}

function Frame({
  liveText,
  children,
}: {
  liveText: string;
  children: React.ReactNode;
}) {
  return (
    <main className="min-h-screen bg-background px-4 py-8 sm:px-6 sm:py-12">
      <div className="mx-auto w-full max-w-xl space-y-5">
        <p className="eyebrow text-primary">MOVE Apayao live trip</p>
        {/* Always mounted so screen readers pick up changes. Its text only
            changes when the trip status or the delayed warning changes. */}
        <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {liveText}
        </p>
        {children}
        <div className="pt-1">
          <EmergencyLink />
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          You are following this ride through a link the passenger shared. You
          do not need an account. MOVE Apayao is a project of DOST.
        </p>
      </div>
    </main>
  );
}

function StatusIcon({ data }: { data: PublicTripShare }) {
  const cls = "h-6 w-6 shrink-0";
  if (data.status === "completed")
    return <CircleCheck className={cls} aria-hidden="true" />;
  if (data.status === "cancelled")
    return <CircleX className={cls} aria-hidden="true" />;
  return <Truck className={cls} aria-hidden="true" />;
}

function LiveTrip({
  state,
  age,
  delayed,
  onRetry,
}: {
  state: PageState;
  age: number | null;
  delayed: boolean;
  onRetry: () => void;
}) {
  const data = state.data!;
  const vehicle = data.vehicle;
  const updated = formatManilaTime(data.updatedAt);
  const stale = state.failures > 0 && state.phase === "live";
  const finished = state.phase === "ended";

  return (
    <>
      <section
        aria-labelledby="trip-headline"
        className="rounded-[1.5rem] border border-border bg-white p-5 shadow-[0_18px_60px_rgba(15,34,26,0.10)] sm:p-7"
      >
        <h1
          id="trip-headline"
          className="text-2xl font-extrabold tracking-tight sm:text-3xl"
        >
          {headline(data.passengerFirstName)}
        </h1>
        <p
          className={`mt-4 flex items-center gap-3 rounded-xl px-4 py-3 text-lg font-bold ${
            data.status === "cancelled"
              ? "bg-red-50 text-red-800"
              : "bg-primary/10 text-primary"
          }`}
        >
          <StatusIcon data={data} />
          <span>{data.statusText}</span>
        </p>

        {data.driver && (
          <dl className="mt-5 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-muted-foreground">Driver</dt>
            <dd className="font-semibold">{data.driver.name ?? "Not shown"}</dd>
            <dt className="text-muted-foreground">Vehicle</dt>
            <dd className="font-semibold">
              {data.driver.vehicleClassLabel ?? "Trike"}
            </dd>
            <dt className="text-muted-foreground">Plate</dt>
            <dd className="font-semibold">{data.driver.plate ?? "Not shown"}</dd>
          </dl>
        )}

        {finished && (
          <p className="mt-5 text-sm leading-6 text-muted-foreground">
            This trip is over, so the vehicle's location is no longer shown.
            {updated && <> Last update {updated} (Manila time).</>}
          </p>
        )}
      </section>

      {!finished && <TripMap data={data} />}

      <section
        aria-label="Trip details"
        className="rounded-[1.5rem] border border-border bg-white p-5 text-sm sm:p-6"
      >
        <ul className="space-y-3">
          <li className="flex gap-3">
            <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            <span>
              <span className="block text-muted-foreground">Pickup</span>
              <span className="font-semibold">
                {data.pickup.label ?? "Not shown"}
              </span>
            </span>
          </li>
          <li className="flex gap-3">
            <MapPin className="mt-0.5 h-5 w-5 shrink-0 text-red-700" aria-hidden="true" />
            <span>
              <span className="block text-muted-foreground">Drop-off</span>
              <span className="font-semibold">
                {data.dropoff.label ?? "Not shown"}
              </span>
            </span>
          </li>
          {vehicle && (
            <li className="flex gap-3">
              <Truck className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
              <span>
                <span className="block text-muted-foreground">
                  Vehicle location
                </span>
                <span className="font-semibold">
                  {formatCoordinates(vehicle.lat, vehicle.lon)}
                </span>
                <span className="block text-muted-foreground">
                  {age !== null && formatUpdatedAgo(age)}
                  {age !== null && updated && <> &middot; </>}
                  {updated && <>{updated} Manila time</>}
                </span>
                <a
                  href={googleMapsUrl(vehicle.lat, vehicle.lon)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-flex items-center gap-1 font-semibold text-primary underline-offset-2 hover:underline"
                >
                  Open in Google Maps
                  <ExternalLink size={14} aria-hidden="true" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </span>
            </li>
          )}
        </ul>

        {!finished && !vehicle && (
          <p className="mt-4 text-muted-foreground">
            The vehicle's location is not available yet.
          </p>
        )}
        {delayed && (
          <p className="mt-4 flex gap-2 rounded-xl bg-amber-50 px-4 py-3 font-semibold text-amber-900">
            <CircleAlert className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            {DELAYED_COPY}
          </p>
        )}
        {stale && (
          <p className="mt-4 flex flex-wrap items-center gap-3 text-muted-foreground">
            Can't refresh right now. Trying again automatically.
            <button
              type="button"
              onClick={onRetry}
              className="inline-flex items-center gap-1 font-semibold text-primary hover:underline"
            >
              <RefreshCw size={14} aria-hidden="true" /> Retry now
            </button>
          </p>
        )}
      </section>
    </>
  );
}

export function TripShare() {
  useSharePageMeta();
  // Runs before any map or script mounts: the token moves to sessionStorage
  // and the address bar becomes /t/live, so location.href (which the Maps
  // loader may send to Google) never holds it. StrictMode's second run reads
  // the token back from storage.
  const token = useMemo(() => takeShareToken(), []);
  const { state, retry } = useTripShare(token);

  // The clock ticks every second so "Updated n s ago" counts up, but the live
  // region text below only changes when `delayed` flips, so it is not read
  // out on every tick or poll.
  const vehicle = state.data?.vehicle ?? null;
  const now = useNow(vehicle !== null && state.phase === "live");
  const age = vehicle
    ? currentVehicleAge(vehicle.ageSeconds, state.receivedAt ?? now, now)
    : null;
  const delayed = vehicle !== null && isLocationDelayed(age);

  let liveText = "";
  let body: React.ReactNode;

  if (state.phase === "loading") {
    liveText = "Loading the trip.";
    body = (
      <p className="flex items-center gap-3 rounded-2xl border border-border bg-white p-6 text-muted-foreground">
        <LoaderCircle className="h-5 w-5 animate-spin" aria-hidden="true" />
        Loading the trip&hellip;
      </p>
    );
  } else if (state.phase === "gone") {
    liveText = ENDED_COPY;
    body = (
      <section className="rounded-[1.5rem] border border-border bg-white p-6 sm:p-8">
        <h1 className="text-2xl font-extrabold tracking-tight">{ENDED_COPY}</h1>
        <p className="mt-3 leading-7 text-muted-foreground">
          The trip is over, or the passenger stopped sharing it. Open the link
          your contact sent you, or ask them for a new one.
        </p>
      </section>
    );
  } else if (state.phase === "error") {
    liveText = "Could not load the trip.";
    body = (
      <section className="rounded-[1.5rem] border border-border bg-white p-6 sm:p-8">
        <h1 className="text-2xl font-extrabold tracking-tight">
          Can't load the trip right now
        </h1>
        <p className="mt-3 leading-7 text-muted-foreground">
          Check your internet connection and try again.
        </p>
        <button
          type="button"
          onClick={retry}
          className="mt-5 inline-flex min-h-12 items-center gap-2 rounded-xl bg-primary px-5 py-3 font-bold text-white transition hover:bg-primary-strong"
        >
          <RefreshCw size={18} aria-hidden="true" /> Try again
        </button>
      </section>
    );
  } else {
    liveText = announcement(state.data, delayed);
    body = (
      <LiveTrip state={state} age={age} delayed={delayed} onRetry={retry} />
    );
  }

  return <Frame liveText={liveText}>{body}</Frame>;
}
