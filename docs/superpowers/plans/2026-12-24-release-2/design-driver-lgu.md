# Design: MOVE LGU Driver (e-jeep + e-trike)

Covers D6 (driver screens), D9 (e-trike, e-jeep), D10 (LGU items), and the offline-map research (section 7).
Paths are relative to `C:/mva/artifacts/driver`, except those starting with `api-server/` (under `C:/mva/artifacts`) and `infra/`, `lib/api-spec`, `lib/db`, `deploy/` (repo root).
Shared parts follow `design-driver-ctrike.md` (sections 2.8 to 2.12), which was written first. Code read at `fbc4daf`. Nothing was run on a phone; items that only a phone can prove are marked **PHONE**.

---

## 0. The five decisions that shape everything

1. **Every tap that records a fact goes through one small saved list on the phone** ("tap list"): hopped on, got off, booked passenger hopped on, not here, arrived at stop. A tap shows at once, is stored at once, waits 5 s (that is the Undo window), then is sent in order. No signal = it simply waits longer. Undo therefore never needs the server.
2. **The driver's screen is a full map with small overlays.** The run list, passenger list, stop list, cancel and "End duty" move to a pull-up sheet that is *not* a `Modal`, so SOS is never covered.
3. **One new map component, `LguRouteMap`, for both LGU modes.** `RouteMap.tsx` stays with the C-trike area, so the two areas never edit the same map file.
4. **"No signal" is read from React Query's paused state as well as from errors.** Today paused looks like "loading" or "nothing here".
5. **There is no downloaded offline map in the app today**, although the approved mockup's note says there is. This release saves route, stops and line. Streets without signal need the separate step in section 7.

---

## 1. How it works today

**Home routing.** `app/(tabs)/index.tsx:53` `DriveScreen` wraps everything and shows the Google Maps instruction sheet (`:69`). `LguDriveContent` (`:101`) picks the mode with `lguHomeView` (`lib/driver-mode.ts:58`). Only an e-jeep driver with a saved run list gets past "Waiting for signal…" on an offline cold start.

**E-jeep** (`components/FixedLoopOperatorPanel.tsx`, one 802-line scroll page).
- Runs polled every 15 s, manifest every 5 s, 60 s while the live stream is up (`hooks/useFixedLoopLive.tsx:173`).
- Board button only when `ticket.pickupIndex === run.currentStopIndex`; same rule on the server (`api-server/src/routes/fixed-loop.ts:224`). No-show needs `on_route` and pickup not ahead (`:227`).
- `next_stop` is refused while any booking at or before the current stop is unanswered (`fixed-loop.ts:280`).
- Walk-ins: drop-off + exact seats (`FixedLoopPlacePicker`), `requestId` idempotent, max 10 a minute (`rate-limit.ts:86`).
- Refusals are `Alert` pop-ups. After a run ends the page stays on it. Auto-pick skips a late run because it wants `departureAt >= now` first.
- No signal: another day's runs show "No runs scheduled for this date" because a paused query is neither `isLoading` nor `isError`.
- `PassengerPickupMap.tsx`: 300 dp, own position + passengers who share; no line, no stops.

**E-trike** (`components/EtrikeRoutePanel.tsx`). Polls `GET /drivers/me/etrike-route` every 10 s; tagged live and never saved (`:77`). Map is 37 % of the window, straight lines between stops because the driver response has no road line (`lib/etrike-route-map.ts:7`). `staleNotice` needs `isError`, so when signal drops (query *paused*) old waiting counts look live. Two stops are marked "next" (`ETRIKE_STOP_LOOKAHEAD = 2`).

**Charging** (`app/(tabs)/charging.tsx`). Has its own saved list but uses it only after a network *error* (`showingCache`). Paused → `stations = []` → "No charging stations yet".

**Saved data.** `lib/query-persist-rules.ts` allows runs and manifests, denies all `/drivers/me*` and `/etrike*`; the cache lives 24 h and is tied to the account (`lib/query-persist.ts`).

**Mutations** run with `networkMode: "always"` (`app/_layout.tsx:71`), so with no signal they fail at once. `customFetch` has no timeout.

**Tests.** The driver package has **no `test` script**, so `pnpm test` and CI skip all driver tests (`package.json`; the passenger app has one). Many driver tests match source text of these screens and must be rewritten with them (listed per task).

---

## 2. Final design

### 2.1 Words (new `lib/shift-words.ts`, LGU build only)

| Today | LGU build |
|---|---|
| You're online / You're offline (shift) | **On duty / Off duty** |
| Go online / Go offline | **Start duty / End duty** |
| You're offline. Showing saved information. | **No signal. Showing saved information.** |
| You're offline. Try again when you have signal. | **No signal. Try again when it's back.** |
| Back online | **Signal is back** |
| You can go offline after this run ends. | **You can end duty after this trip.** |

`export function shiftWords(variant: AppVariant): { on; off; start; end; startFailed; restoreFailed; locationNeeded }`.
`DriverStatusContext` uses it for its error strings (`:225, :277, :367, :445`). The C-trike build keeps "Online / Go online". The "No signal" strings are shared by both builds and are changed once, in the C-trike area's T3; the exact words are the ones above.

### 2.2 Home layout: use the C-trike area's `DriverMapHome`

`components/home/DriverMapHome.tsx` (C-trike design 2.8, its task T9) is used for both LGU modes. It places SOS itself, its sheet is part of the page (not a `Modal`), and it clears the tab bar and the phone's bar. How the LGU screens fill it:

| Prop | E-jeep | E-trike |
|---|---|---|
| `pill` | section 2.5 | section 2.6 |
| `strips` | ON BOARD, NEXT | NEXT STOP |
| `primary` | the button block of 2.5 (Undo bar, − 1 / + 1, Arrived) | On duty toggle / Start duty |
| `secondary` | none | Full switch |
| `details` | "Trip details" | "Route 1 · ₱15.00" |
| `notices` | one of: blocked reason, lost taps, waiting taps, location off | one of: Full error, location off |

**Four additions needed in that component** (all optional, so C-trike is unaffected):
1. `detailsOpen?: boolean; onDetailsOpenChange?: (open: boolean) => void`: the pill, NEXT and "Next trip" open the sheet.
2. `bottomOverride?: React.ReactNode`: the booked passenger card replaces strips and buttons, never the top bar.
3. `pill.tone?: "normal" | "warning"`: amber "No signal · …".
4. The top bar moves down by `OFFLINE_BANNER_HEIGHT` (30) while the no-signal bar shows, and below a deferred-gate banner. Today `OfflineBanner` is drawn at `insets.top` over the screen and would cover SOS and the pill.

`LocationSettingsChip` becomes one of the `notices`. At its present place (`index.tsx:62`) it would cover the bottom buttons.

### 2.3 Map: `components/LguRouteMap.tsx`

```ts
interface LguRouteMapProps {
  kind: "ejeep" | "etrike";
  stops: LguMapStop[];                        // {key, ordinal, coordinate, title, state: "passed"|"next"|"later"|"lastReached", badge: number|null}
  line: { points: MapPoint[]; style: "road" | "joined" }[];
  me: MapPoint | null;
  people: LguPerson[];                        // {id, coordinate, label: string|null, reservationId?: number, avatarVersion?, isLive: boolean}
  fit: "route" | "follow";
  padding: EdgePadding;
  onPersonPress?: (id: string) => void;
  accessibilityLabel: string;
}
```

- `mapType="standard"`, `userInterfaceStyle="light"`, colours from the shared `lib/map-style.ts` (C-trike T1).
- `me` while off duty comes from the shared `hooks/useHomePosition.ts` (C-trike T9), which never asks for permission and sends nothing.
- Road line: 9 px `#0A1723` under 6 px colour (e-jeep `#F2A531`, e-trike `#A6F04D`). Without the dark edge lime on a light map is only 1.15:1 and amber 1.71:1.
- "joined" = 3 px dashed, straight, only between two *consecutive* stops that both have coordinates. A stop without coordinates breaks the dash; it is never bridged.
- Own marker: rounded square, 3 px white edge, dark `#0A1723` glyph on amber `#F2A531` (8.8:1, `jeepney`) or blue `#2F8FE0` (5.3:1, `rickshaw-electric`).
- Stop badge at least 14 px bold, amber when 1 or more, none when 0.
- Markers use `tracksViewChanges={false}` with their visible state in `key`; the avatar pin keeps today's load-then-freeze rule (moved unchanged from `PassengerPickupMap.tsx:25`).
- Follow: starts on; a pan stops it; a 48 dp button right of the map resumes. A second 48 dp button shows the whole route.
- A small "© OpenStreetMap" text shows whenever a road line is drawn (required by `infra/osrm/README.md`, last lines).

Pure helpers, `lib/lgu-map.ts`:
```ts
export function joinedSegments(stops: { lat?: number|null; lon?: number|null }[]): MapPoint[][];
export function runLine(i: { polyline: string|null; stops }): LguMapLine[];     // road when the polyline decodes to >= 2 points, else joined
export function alongLine(line: MapPoint[], p: MapPoint): { alongM: number; offM: number } | null;
export function metersAhead(line: MapPoint[] | null, me: MapPoint, target: MapPoint): { m: number; passed: boolean };
export function distanceText(m: number): string;                                 // "here" < 30, "120 m", "1.2 km"
```

### 2.4 Tap list: `lib/run-taps-core.ts` (pure) + `lib/run-taps.ts` (AsyncStorage, timers) + `hooks/useRunTaps.ts`

```ts
export type RunTap = { tapId: string; runId: number; at: number } & (
  | { kind: "on" }
  | { kind: "off"; reservationId?: number }
  | { kind: "board" | "no_show"; reservationId: number; name: string; places: number }
  | { kind: "arrive"; fromIndex: number; toName: string });
export interface TapStore { v: 1; owner: string; taps: RunTap[]; lost: { runId: number; count: number; reason: LostReason }[] }
export type LostReason = "run_ended" | "full" | "not_your_run" | "already_changed" | "other";

export const TAP_STORE_KEY = "moveapayao.runTaps.v1";
export const UNDO_MS = 5_000;
export const BOUNCE_MS = 300;
export const TAP_TIMEOUT_MS = 12_000;
export const RETRY_MS = [2_000, 5_000, 10_000, 30_000];

export function addTap(store: TapStore, tap: RunTap): TapStore;           // drops a same-kind tap within BOUNCE_MS; one board/no_show per reservation
export function undoLast(store: TapStore, runId: number, now: number, sendingId: string|null): { store: TapStore; undone: RunTap|null };
export function nextToSend(store: TapStore, now: number, flush: boolean): RunTap | null;     // head only; waits UNDO_MS unless flush
export type SendOutcome = "ok" | "retry" | "drop";
export function outcomeOf(tap: RunTap, error: unknown, freshRun?: { currentStopIndex: number; status: string }): { outcome: SendOutcome; reason?: LostReason };
export function projectRun(m: ManifestLike, taps: RunTap[]): RunProjection;
```

`RunProjection = { currentStopIndex; status; onboard; seated; standing; held; taken; full; pendingCount; reservations }`.
- `onboard` = places of `boarded` tickets, + on − off + board.
- `taken` = different places of `confirmed`/`boarded` tickets with `dropoffIndex > currentStopIndex`, plus queued changes. `full = taken >= 29`. This works from today's manifest, so **no count field is needed from the server**.
- While a tap is being sent the screen projects from the manifest captured at send start, so a poll that already contains the tap never shows it twice.

Sending rules:

| Result | Action |
|---|---|
| 2xx | write the returned manifest (or patch the ticket / run) into the query cache, then remove the tap |
| no signal, timeout, 5xx, 429 | keep the head; retry 2, 5, 10, then every 30 s; also on signal back and on app foreground; `Retry-After` wins |
| 401 | keep; wait for the session |
| 404 without a `code` on `/hops` | server older than the app: keep, retry every 60 s, line "Saved on this phone. Waiting for the MOVE server." |
| 409 on `arrive` | refetch the manifest; index already past `fromIndex` or run completed → ok; else drop (`already_changed`) |
| 409 `RUN_FULL` / `RUN_NOT_ACTIVE`, 403 | drop with reason; 403 and not-active drop the rest of that run's taps |
| any other 4xx | drop (`other`) and go on |

Dropped taps show one plain notice, dismissed by a tap: "2 taps could not be saved. The trip had already ended." / "No place left. 1 person was not counted."

One sender at a time, first in first out across runs. `flushNow(): Promise<boolean>` skips the 5 s wait and resolves false after 12 s or when signal is missing.

### 2.5 E-jeep screen

`FixedLoopOperatorPanel.tsx` stays the container (queries, cadence effect, tap list). New parts in `components/ejeep/`: `EjeepBottomBar.tsx`, `BookedPassengerCard.tsx`, `EjeepSheet.tsx`, `UndoBar.tsx`. View logic in `lib/ejeep-home.ts`:

```ts
export type EjeepHomeState = "off_duty" | "no_run" | "scheduled" | "boarding" | "on_route" | "finished";
export function ejeepHomeState(i: { onDuty: boolean; run: RunLike | null }): EjeepHomeState;
export function pickRun(runs: RunLike[], nowMs: number): { id: number; late: boolean } | null;   // active; else scheduled from now-20 min on; else none
export function nextRunAfter(runs, run, nowMs): RunLike | null;
export function timeHint(run, nowMs): string | null;     // "Boarding opens 3:30 PM" | "You can leave at 4:00 PM"
export function nearBookings(i: NearInput): { open: Reservation[]; ahead: { name: string; m: number } | null; notMarked: number };
```

Bottom area per state (top to bottom):

| State | Strip | Buttons |
|---|---|---|
| off_duty | NEXT TRIP `4:00 PM · Pudtol → ASC` | **Start duty** (56) |
| no_run | "No more trips today" | On duty toggle (ends duty) |
| scheduled | NEXT TRIP `4:00 PM · Pudtol → ASC` (+ "Late" pill) | **Open boarding**; hint line; small "End duty" |
| boarding | ON BOARD `3 of 29` · NEXT | **− 1 got off** / **+ 1 hopped on** (64), then **Start trip**; hint line |
| on_route | ON BOARD `12 of 29` · NEXT `Ana · 120 m ahead` or `4 · Payanan · 1 booked` | **− 1 got off** / **+ 1 hopped on** (64), then slim **Arrived at Payanan** (48) |
| finished | "Trip finished · 23 passengers" | **Next trip: 4:30 PM · Pudtol → ASC** |

Pill: `Off duty` · `On duty` · `Boarding · Pudtol → ASC` · `Running · Pudtol → ASC`; with no signal it turns amber and starts with `No signal ·`.

- **"Arrived at …" is not in the drawings.** Without it nothing tells the server which stretch the e-jeep is on, so booked passengers' seats would not be released at their stop and the trip would never end. It is kept as one slim button; the "Confirm arrival and alighting?" question is removed because Undo replaces it. On the last stop it reads "Arrived at ASC · End trip".
- **+ 1 hopped on**: enabled in `boarding` and `on_route` whatever GPS or signal says. When `full`: grey, "Full"; if places are held it adds "2 places are kept for bookings".
- **− 1 got off**: disabled at 0 on board. If only booked passengers are on board, it opens "Who got off?" with their names, so the wrong ticket is never closed; otherwise one tap, taken from the walk-ins.
- **Undo bar** (5 s, 48 dp, above the buttons): "1 hopped on · **Undo**", "Arrived at Payanan · **Undo**". Quick taps join: "3 hopped on"; each Undo removes one. A light haptic per tap; the new count is announced for screen readers.
- **Waiting line** while taps are unsent for more than 10 s: "3 taps saved. They will send when the signal is back."
- **Boarding / start / cancel** are not saved for later: they need the server's answer. They call `flushNow()` first. No signal: "No signal. Try again when it's back." Early taps are allowed; the server's refusal shows as an inline notice, never an `Alert`. The hint uses the phone's clock, the lock does not.
- `boarding` keeps `newWorkBlockedMessage(gate)` in the same form (pinned by `driver-gates.test.ts:34`).

**Booked passenger card** (replaces the bottom area, not the map or top bar):
- Opens by itself when a `confirmed` booking is within **80 m** of the e-jeep, measured to the passenger's live pin (45 s fresh) or the booked pickup point or the booked stop, whichever is nearer. A booked stop without coordinates (4 today), or no GPS: opens when that stop is the current stop.
- One: "**Ana is here**" / "Between stops 3 and 4 · Seat 07" / **Hopped on** / Not here / Later. "Ana · 2 people" when the booking has more than one place. Two or more near: "**3 booked passengers here**" with one row each, and one Later.
- "Is here" is used only with a live pin; otherwise "**Ana booked here**".
- "Not here" shows only in `on_route`; before departure the passenger may still come.
- It never opens within 2 s of a hop button tap, and ignores touches for its first 600 ms, so a tap meant for "+ 1" cannot board Ana.
- **Later** is local only: closed for that booking until the e-jeep has been more than 150 m away and comes back, or the driver opens it from NEXT or the sheet. After Later or a missed opening the strip shows "1 not marked". It never blocks "Arrived".

**Sheet "Trip details"**: passengers to board now and next, then the rest grouped by stop with Hopped on / Not here / Got off per row; finished and cancelled collapsed under "Done (12)"; day chips and trips (scrolled to the selected one); "Cancel this trip" (keeps its confirmation, it is destructive); "End duty" (locked with its reason during a trip).

Removed: `FixedLoopPlacePicker.tsx`, the availability query, "Record walk-ins", `PassengerPickupMap.tsx`.

### 2.6 E-trike screen

`EtrikeRoutePanel.tsx` keeps its queries and Full logic; layout becomes the shell.

- Pill: `On duty · Route 1` / `Off duty · Route 1` / `No signal · Route 1`.
- Strip NEXT STOP: `2 · Pudtol Market · 3 waiting`. When someone waits at a point before that stop: NEXT `1 waiting · 200 m ahead`. Before the first stop: "Drive to a stop on your route to start."
- Buttons: On duty toggle (flex) and **Full** (96 dp wide). *Full is not in the drawing*; it stays on the main screen because the driver uses it at every stop. Off duty: one **Start duty**.
- Sheet "Route 1 · ₱15.00": stop rows with the count as a 22 px number over "waiting", amber fill at 1 or more, dim at 0. **NEXT** on the first upcoming stop only. "Last stop" tag becomes **"Last reached"**.
- Waiting points: person pins without a name; tap shows "Waiting here".
- `lib/etrike-route-view.ts` changes: `isNext` only for `nextStopIds(stops, last, 1)`; new `nextUp(stops, lastStopId, points): { kind: "stop"; … } | { kind: "point"; … } | { kind: "start" }`; `waitingText(null)` → "– waiting".

### 2.7 No signal

`lib/lgu-signal.ts`:
```ts
export type DataView = "fresh" | "saved" | "no_signal" | "loading" | "error";
export function dataView(q: { data: unknown; isError: boolean; error: unknown; fetchStatus: "fetching"|"paused"|"idle" }, deviceOffline: boolean): DataView;
```
Order: data + (paused, device offline, or a failure with no HTTP status) → `saved`; data → `fresh`; no data + paused/offline/network failure → `no_signal`; HTTP failure → `error`; else `loading`.

| Screen | `saved` | `no_signal` |
|---|---|---|
| Charging | saved list + "Saved list. It will update when you have signal." | "No signal. The list will load when it's back." (never "No charging stations yet") |
| Trips, other day | the saved day | "No signal. Trips for this day will load when it's back." |
| E-jeep trip | screen works, taps are saved | "No signal. Your trips will show when it's back." + SOS, End duty |
| E-trike | saved route, "– waiting" | "No signal. Your route will show when it's back." + SOS, End duty |

"Nothing here" texts may be shown only for `fresh`. Charging also merges the persisted query and its own `CHARGING_CACHE_KEY` copy, because the query key contains the position and changes with it.

**Saved e-trike route**, `lib/etrike-saved-route.ts` (pure parse/build) and `hooks/useSavedEtrikeRoute.ts`:
```ts
export const ETRIKE_SAVED_ROUTE_KEY = "moveapayao.etrikeRoute.v1";
export interface SavedEtrikeRoute { v: 1; owner: string; savedAt: string;
  route: { id: number; name: string; fare: number }; polyline: string | null;
  stops: { id; name; sequence; lat; lon; isEnd; directionLabel }[] }
export function buildSavedRoute(owner, assignment, polyline, nowIso): SavedEtrikeRoute;   // picks fields one by one
export function parseSavedRoute(raw: string | null, owner: string | null): SavedEtrikeRoute | null;
```
- Never holds waiting counts, waiting points, Full, last stop or on-duty state. No expiry.
- Written when the content changed. Deleted when the server answers `assignment: null`, 403 or 404, when a loaded profile is not e-trike, and on sign-out.
- `query-persist-rules.ts` stays closed for `/drivers/me/etrike-route`; only `/^\/api\/public\/service-map$/` is added (static, public, no positions).
- `lguHomeView` gets `savedEtrikeRoute: boolean` and `profileFailedByNetwork: boolean`. Not loaded and (paused or network failure): saved e-trike route → `etrike`; saved e-jeep service → `ejeep`; else `waiting`. E-trike first: a loaded e-jeep profile deletes the saved route, so if it exists it is current. A profile refused by the server is still `error`.
- **Start duty** stays disabled until this session's profile has loaded: "No signal. You can start duty when it's back." **End duty** always works (local first, `DriverStatusContext.goOffline`).

### 2.8 Not assigned

`components/NotAssignedView.tsx`, both modes:
- "No route yet" / "No e-jeep yet" · "Ask the MOVE office to assign you."
- **Call the office** when the phone knows the office number (`lib/office-phone.ts`), else **Email the office** (`openSupportEmail`, `lib/legal.ts`).
- **Check again** shows its spinner, then "Checked just now. Still not assigned."
- **End duty** when on duty, now also for e-jeep. SOS on top.

### 2.9 Small ones in the same screens

- Profile, LGU build: the Rating and Trips tiles are removed (both only count c-trike rides, U48).
- **FAQ**, LGU list for the shared `lib/faq-content.ts` (`driverFaq("ejeep")`, screen by C-trike T13). `driverFaq` gets a second argument `mode: "ejeep" | "etrike" | null`; null shows both lists.
  - Both: **How do I start work?** Tap "Start duty". Passengers can then see you on the map. · **How do I stop?** Open Details and tap "End duty". · **There is no signal. What now?** Keep driving. Your route and stops stay on the screen, and what you tap is sent when the signal is back. · **It says I have no route or e-jeep.** Ask the MOVE office to assign you, then tap "Check again". · **How do I use SOS?** Hold the SOS button for 3 seconds. The MOVE office gets your location. You can also call 911.
  - E-jeep: **Someone hops on between stops.** Tap "+ 1 hopped on", one tap for each person. · **I tapped by mistake.** Tap "Undo" right away. Later, use "− 1 got off". · **A booked passenger is not there.** Tap "Not here", or "Later" if they may still come. · **When do I tap "Arrived"?** At every stop, so seats are freed for the next passengers.
  - E-trike: **What does "3 waiting" mean?** Three people tapped "I'm waiting" at that stop. · **When do I use "Full"?** When you have no space. Turn it off when there is space again.
- `OfflineMapSetupSheet` removed from Home and Profile in both builds (the C-trike design leaves the LGU choice to this area): it saves a map inside the Google Maps app, which MOVE's maps do not use (U13).
- Charging keeps "Directions" (D4 says so). Its map shows the driver's vehicle marker in the LGU build.

### 2.10 API: what this app calls

| Call | Change |
|---|---|
| `POST /fixed-loop/runs/{id}/hops` | **new**, body `{ action: "on"|"off", tapId: string(10..100), reservationId?: int }` → **200** `FixedLoopManifestResponse` for both first and repeated `tapId`. Errors `{error, code}`: 409 `RUN_NOT_ACTIVE`, 409 `RUN_FULL`, 409 `NOBODY_ON_BOARD`, 403 not the operator, 404 run. Limit at least 120 a minute, **not** `sensitiveActionLimiter` (10 a minute) |
| `POST /fixed-loop/reservations/{id}/check-in` | `board`: any stop index, `boarding` or `on_route`; already boarded → 200 same ticket. `no_show`: any index while `on_route`; repeated → 200 |
| `POST /fixed-loop/runs/{id}/control` `next_stop` | no longer refused for unanswered bookings; stale `expectedStopIndex` stays 409 |
| `GET /fixed-loop/runs/{id}/manifest?view=driver` | leaves out completed walk-ins; without the parameter unchanged |
| `FixedLoopReservation` | + `pickupPoint`, `dropoffPoint`: `{lat, lon} | null`; + `pickupLabel: string` ("Between stops 3 and 4", or the stop name) |
| `GET /public/service-map` | `ejeep` + `outboundPolyline`, `returnPolyline`: `string | null` (precision 5) |
| `GET /drivers/me/etrike-route` | `assignment` + `waitingPoints: { waitId: int, lat, lon, afterStopId: int }[]` |
| `GET /fixed-loop/runs/{id}/passenger-locations` | pin stays while the booking is `confirmed`, also after its stop was passed |

All additions are optional in the generated types. This area adds **no DB column**; `hops` needs a stored `tapId` (server area).
The driver app reads the e-trike road line from `/public/service-map` by route id, so `/drivers/me/etrike-route` needs no line.

---

## 3. Old apps and mixed versions

| Case | Behaviour |
|---|---|
| Old LGU app (vc11), new server | Keeps stop-only Board, walk-ins with exact seats, `next_stop` question. Its Board button is still limited by its own `pickupIndex === current` check. After an unanswered booking it can now go on; harmless. |
| New app, old server | Release order is **server first**. If reversed: `/hops` 404 → taps stay saved, no loss; Board between stops 409 → dropped with notice; road line missing → dashed joins. |
| Old passenger app, new driver app | Books by stop: no `pickupPoint`; the card uses the stop's coordinates or the "at this stop" rule. |
| Two phones, one driver, one old one new | Server is the authority; `arrive` 409 is read back and treated as done. |
| Phone upgraded from vc11 | Saved query cache: a missing optional field is null. `moveapayao.offlineMapSetup` stays as an unused key. |
| Saved tap list from another account | Deleted on load, never sent. |

---

## 4. Edge cases and races

| Case | Chosen behaviour |
|---|---|
| Double tap by accident | same button within 300 ms counts once; slower = two people, Undo fixes it |
| App killed inside the 5 s | the tap is already stored; it is sent on next open (it counts; Undo is gone, "− 1" corrects it) |
| Undo while the tap is being sent | Undo hides when sending starts; no half state |
| Response lost, tap resent | same `tapId` → same answer; `board`/`no_show` repeat → 200; `arrive` read back |
| Hop after "Arrived" with no signal | order is kept, so the server gives the seat from the right stop |
| Last stop reached with taps waiting | the trip shows as finished; taps go first, then the arrival. "Open boarding" for the next trip flushes first: "Saving the last trip first. Try again when the signal is back." |
| Admin cancels the run while taps wait | 409 `RUN_NOT_ACTIVE` → notice with the count |
| Passenger books the last place during boarding | booking closes at departure; a hop then gets `RUN_FULL` → "No place left. 1 person was not counted." |
| Passenger cancels while the card is open | the card closes at the next manifest; a Hopped on already saved → 409 → notice "Ana cancelled this booking." |
| "Not here" tapped, then she comes | within 5 s Undo; later "+ 1 hopped on" (her booking is closed) |
| GPS gone, or jumps | hop buttons unaffected; card falls back to the current-stop rule; NEXT shows the stop without metres |
| Fast pass, no fix within 80 m | card does not open; "1 not marked" stays; nothing blocks |
| Driver forgets "Arrived" | when more than 150 m past the next stop's coordinates, the button turns lime. No automatic advance |
| Late start with no signal | Start needs the server; the driver waits or drives. Hop taps in `boarding` still save |
| Device clock wrong | only hint texts, `pickRun` lateness and the 5 s use the phone clock; the server decides times |
| Sign-out with taps waiting | flush for up to 12 s; if some remain ask "2 taps are not saved yet. Sign out anyway?"; Yes deletes them. A lost session keeps them for the same account |
| E-trike route changed while offline | the saved one shows until signal; then replaced, or deleted when unassigned |
| Weak signal, connected but failing | network failure counts as `saved`, same as no signal |
| SOS during card, sheet or Undo | always visible in the top bar |
| Large font | bottom area scrolls inside at most 55 % of the window; buttons use `minHeight` |
| Distance of an offline trip | arrival time is when the server hears it, so trip end can be late in reports. Accepted; noted for the reports owner |

---

## 5. Build tasks

Test command until the driver `test` script lands (C-trike T0): `pnpm --filter @workspace/api-server exec tsx --test "../driver/lib/**/*.test.ts"`.

**T1. Signal and duty words** (S)
Files: new `lib/lgu-signal.ts`, `lib/shift-words.ts`; edit `contexts/DriverStatusContext.tsx`. The test script is C-trike T0; `offline-errors.ts` and `OfflineBanner.tsx` are C-trike T3.
Tests: `lgu-signal.test.ts` — paused without data is `no_signal`, never `loading` or `fresh`; data + paused is `saved`; HTTP 500 without data is `error`. `shift-words.test.ts` — no LGU string contains "online"/"offline"; trike words unchanged.
Produces: `dataView`, `shiftWords`.

**T2. Charging, no route, profile tiles, map-sheet removal** (S)
Files: `app/(tabs)/charging.tsx`, new `lib/charging-view.ts`, `components/NotAssignedView.tsx`, `app/(tabs)/profile.tsx`, `app/(tabs)/index.tsx` (sheet and not-assigned only), delete `OfflineMapSetupSheet.tsx`.
Tests: `charging-view.test.ts` — paused + saved list → list with note; paused + nothing → no-signal text; fresh empty list → "No charging stations yet". `not-assigned.test.ts` — phone set → tel, else mail; e-jeep on duty has End duty.
Consumes T1.

**T3. Saved e-trike route** (M)
Files: new `lib/etrike-saved-route.ts`, `hooks/useSavedEtrikeRoute.ts`; edit `lib/driver-mode.ts`, `lib/query-persist-rules.ts`, `contexts/AuthContext.tsx`, `app/(tabs)/index.tsx`, `components/EtrikeRoutePanel.tsx` (data only).
Tests: `etrike-saved-route.test.ts` — output JSON has no `waitingCount`, `full`, `lastStopId`, `online`; another owner → null; broken JSON → null. `driver-mode.test.ts` — paused + saved e-trike → `etrike`; server-refused profile → `error`; loaded e-jeep profile wins. `offline.test.ts` — `/api/drivers/me/etrike-route` still not persisted, `/api/public/service-map` is.
Consumes T1.

**T4. `DriverMapHome` additions and FAQ list** (S)
Files: `components/home/DriverMapHome.tsx` (the four additions of 2.2), `lib/faq-content.ts`.
Tests: `home-layout.test.ts` — top offset for no-signal bar, deferred banner, both, none; source check: no `Modal`. FAQ: no "pilot", "online", "Google Maps", "offline map"; each mode has 5 to 9 entries.
Consumes C-trike T9, T13.

**T5. `LguRouteMap` and helpers** (M)
Files: new `components/LguRouteMap.tsx`, `lib/lgu-map.ts`; edit `lib/etrike-route-map.ts`.
Tests: `lgu-map.test.ts` — a stop without coordinates splits the dashes; bad polyline → joined; `metersAhead` says passed behind the target; `distanceText(24)` "here", `(118)` "120 m", `(1240)` "1.2 km".
**PHONE**: light style in dark mode; markers draw with `tracksViewChanges={false}`; map mounts with no signal.
Consumes C-trike T1 (`lib/map-style.ts`).

**T6. E-trike home** (M)
Files: `components/EtrikeRoutePanel.tsx`, `lib/etrike-route-view.ts`.
Tests: only one row `isNext`; `nextUp` picks a point before the next stop; saved view gives "– waiting"; rewrite the source checks in `etrike-route-map.test.ts:117-140`, `etrike-route-view.test.ts:100-127`, `review-2026-12-23.test.ts:85-88` (full-screen map is now interactive).
Consumes T3, T4, T5; server `waitingPoints` (works without).

**T7. Tap list core** (M)
Files: new `lib/run-taps-core.ts`.
Tests: `run-taps-core.test.ts` — bounce; order kept; not sent before 5 s unless flush; Undo removes the newest unsent and not the one being sent; projection on/off/board/arrive; `full` at 29 with 27 on board + 2 kept; off at 0 stays 0; `outcomeOf` for every row of the table in 2.4; arrive 409 with a moved index → ok; run ended drops only that run.

**T8. Tap list storage and sender** (M)
Files: new `lib/run-taps.ts`, `hooks/useRunTaps.ts`; edit `contexts/AuthContext.tsx`, `lib/network.ts` (signal-back hook).
Tests: `run-taps-engine.test.ts` with fake storage, clock and sender — stored before the screen updates; survives a restart; single sender; same `tapId` on retry; other owner deleted; `flushNow` false after 12 s; timeout aborts.
Consumes T7; server `/hops`, relaxed `check-in` and `next_stop`.

**T9. E-jeep home** (L, one sitting if T5, T7, T8 are done)
Files: `components/FixedLoopOperatorPanel.tsx`, new `components/ejeep/EjeepBottomBar.tsx`, `EjeepSheet.tsx`, `UndoBar.tsx`, `lib/ejeep-home.ts`; delete `FixedLoopPlacePicker.tsx`; edit `app/(tabs)/index.tsx`.
Tests: `ejeep-home.test.ts` — state per run status; `pickRun` at 4:02 returns the 4:00 trip as late, at 4:21 the 4:30 trip; finished → next trip; hints; other-day no signal is not "No trips". Source checks: no `Alert` for refusals, hop buttons not disabled by GPS or signal, `newWorkBlockedMessage` line kept, no `useGetFixedLoopAvailability`.

**T10. Booked passenger card** (M)
Files: new `components/ejeep/BookedPassengerCard.tsx`, `lib/booked-near.ts`; delete `PassengerPickupMap.tsx`; edit the panel; update `review-2026-12-23.test.ts:89`.
Tests: `booked-near.test.ts` — opens at 80 m by live pin, point, or stop; stale pin ignored; no coordinates → only at that stop; Later stays closed until > 150 m and back; two near → list; no "Not here" in boarding; 600 ms and 2 s guards; "is here" only with a live pin.

**T11. Phone pass** (S) **PHONE**
Bottom buttons clear the bar on the owner's Samsung; aeroplane mode: open app cold (both modes), 5 hops, 2 arrivals, signal back → server counts equal; SOS reachable with sheet and card open; screenshots for the owner.

Order: C-trike T0, T1, T3, T9 first; then T1 → T2, T3 → T4, T5 → T6 → T7 → T8 → T9 → T10 → T11. T7 and T8 need no screen and can start at once. No new package.

---

## 6. Open conflicts and needs

**Decisions that cannot stand exactly as written**
1. Mockup note "All maps still use the downloaded offline map": no such map exists. See section 7.
2. "Undo" is done on the phone before sending; the server needs no undo endpoint. If the server area planned one, drop it.
3. The drawings have no "Arrived at …" (e-jeep) and no "Full" (e-trike). Both are kept as small buttons; the owner should see them in the phone screenshots.
4. Section 1 draws "SEATS 9/19" and a "Trip running" toggle; section 6, newer and tied to D6, draws "ON BOARD 12 of 29" and two buttons. Section 6 is used.
5. "− 1 got off", one tap: true for walk-ins. With only booked passengers on board it asks who, or the wrong person's ticket would close.

**Needs from other areas**
- *Server e-jeep*: every row of 2.10 for the e-jeep; `tapId` unique per run; first free seat then standing over the stops from the current one to the last; `off` takes a walk-in unless `reservationId` is given; one change message per hop is fine.
- *Server e-trike*: `waitingPoints`; a point wait is served near its point; `waitingCount` of a stop does not include point waits.
- *Dashboard / road line*: polylines at precision 5 (`decodeRoutePolyline` reads 5; navigation's `decodePolyline6` is a different format). OSRM calls in the server today ask for `polyline6` (`api-server/src/lib/navigation.ts:295`, `road-match.ts:69`), so the new e-jeep line must be asked for or re-encoded as 5, or it draws in the wrong place.
- *C-trike driver*: its T0, T1, T3, T9 early; the four additions of 2.2 agreed; `driverFaq(variant, mode)`. Both areas edit `app/(tabs)/index.tsx`, `profile.tsx` and `_layout.tsx`: C-trike first, this area rebases. After T6 the stops mode in `RouteMap.tsx` is unused and is removed here together with `etrike-route-map.test.ts:144-152`. **One difference to settle:** its design keeps the offline-map sheet in the LGU build; this design removes it, because it does not help MOVE's maps in either build.
- *SOS area*: tap feedback must work inside the 52 dp top-bar button.
- *Passenger*: the same colours and icons per vehicle; `pickupPoint` sent with new bookings.
- *FAQ area*: no text may promise a downloaded street map until section 7 is built.
- *Owner*: 4 stop locations; confirm the e-jeep road line.

---

## 7. "Driver maps download automatically so they work offline"

### 7.1 What is true today
Nothing is downloaded by the app. The setup sheet asks the driver to save a map inside *Google Maps*; that copy belongs to that app. MOVE's own maps show only whatever Google's SDK happens to have cached, which nobody controls or can promise.

### 7.2 What react-native-maps 1.20.1 can do on Android (read from the installed source)
- **Google's own map cannot be pre-downloaded.** The library has no such call, and Google's terms forbid it: section 3.2.3(a) no pre-fetching or bulk download of tiles, 3.2.3(b) no caching except where the service terms allow.
- `LocalTile` reads `{z}/{x}/{y}` image files from a phone folder (`MapLocalTile.java`). A missing file = empty tile; it does not scale from lower zooms.
- `UrlTile` with `tileCachePath` saves only tiles that were *looked at*; `offlineMode` then reads that folder and scales up to 3 zooms (`MapTileProvider.java`). With a cache path each missing tile is fetched through WorkManager with a 0.5 s wait, so it is slow for live use. There is no "download this area"; our code would have to put the files there (`expo-file-system` is already installed).
- `mapType="none"` gives a blank base for such tiles. Line, stops and markers are drawn by the phone and need no tiles.
- Not verified: whether the Google map view starts on a phone that has *never* been online since install. **PHONE**

### 7.3 Map data we may use
| Source | Allowed? |
|---|---|
| Google tiles | No |
| `tile.openstreetmap.org` | No: its policy forbids bulk fetching and offline-download features |
| **OpenStreetMap data, served by us** | **Yes** (ODbL): show "© OpenStreetMap contributors"; a derived data file we publish must itself be offered under ODbL. The Apayao extract is already on our VPS for OSRM (`infra/osrm/prepare.sh`) |
| Commercial offline map services | Yes, with an account and fees |

### 7.4 Options
Tile counts were calculated for a box of about 25 × 25 km (Pudtol–Luna) and the 20 km service radius. Sizes assume 10–20 KB per tile and must be measured.

| | What the driver sees without signal | Download | Work |
|---|---|---|---|
| **A. Route only** | blank map with road line, stops, own vehicle | a few KB | in this release (T3, T5) |
| **B. A + saved roads** | also main roads, rivers, barangay names, drawn as lines and labels | one file, aim under 500 KB | about 2–3 engineer days |
| C. Own picture tiles in react-native-maps | full street map to zoom 15, blurry beyond | 741 to 1,780 tiles (to z15), roughly 7–35 MB; z16: 2,766 to 6,820 tiles | about 1–2 engineer weeks, plus a tile renderer on the VPS |
| D. MapLibre with one map file | full sharp street map, no Google | a few MB to tens of MB | about 2–4 engineer weeks; new native package; every driver map rewritten, navigation included |

C has a legal doubt: Google's section 3.2.3(e) restricts using its maps together with a non-Google map, and C puts another map inside the Google map view. D has no such doubt. B draws our own lines on the map like the route line we already draw; the same clause should still be read by whoever approves the legal text.

### 7.5 Recommendation: A now, B next, D only if the owner wants full streets
A is honest and already meets "never nothing here". B is the smallest thing that deserves the words "map downloaded".

**B in detail**
- *VPS*: `infra/offline-map/build.sh` reads the existing `/opt/move-osrm/data/apayao.osm.pbf`, keeps motorway to residential roads, rivers and place names in the service area, simplifies to about 10 m, writes `offline-map-v1.json`. **Installs nothing on the server itself**; like `prepare.sh` it uses a throw-away Debian container that fetches `osmium-tool`. Run with the monthly OSRM refresh.
- *API*: `GET /api/public/offline-map` → 200 `{ version, generatedAt, attribution, roads: [{ class, name|null, polyline }], water: [...], places: [{ name, lat, lon, kind }] }`, `ETag`, 304; 404 when not built.
- *App*: fetched automatically after sign-in on any connection, checked weekly, stored with `expo-file-system` (`offline-map-v1.json`, written to a temporary file then renamed). Drawn only while there is no signal. Not account data, so it stays after sign-out.
- *Status* in Profile: "Map for no signal: Saved 24 Dec" / "Not saved yet. It downloads by itself when there is signal."
- *Limit*: at most 400 lines, or cheap phones will stutter; joining roads of one class and dropping residential roads away from routes comes first. **Measure the real count before building; if it cannot fit, go to D rather than C.**
- *No* new package. It needs a new APK (as this release does) and one file on the VPS; both wait for the owner's OK.

**Text until B exists**: on the map with no signal, "No signal. Streets may not show. Your route and stops are saved." Never "map downloaded".

Sources: [Google Maps Platform terms](https://cloud.google.com/maps-platform/terms), [OSM tile policy](https://operations.osmfoundation.org/policies/tiles/), [Protomaps downloads](https://docs.protomaps.com/basemaps/downloads), [MapLibre React Native](https://maplibre.org/maplibre-react-native/docs/setup/getting-started), [MapLibre PMTiles on Android](https://maplibre.org/maplibre-native/android/examples/data/PMTiles/).
