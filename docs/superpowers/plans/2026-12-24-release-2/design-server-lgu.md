# Design: server + dashboard, LGU e-jeep / e-trike / map data (D6, server side of D7)

Paths are under `C:/mva`. `api/` = `artifacts/api-server/src/`, `dash/` = `artifacts/dashboard/src/`. All changes are additive. No new npm package.

---

## 1. How it works today

**E-jeep data**
- One service row (`FIXED_LOOP_KEY = "pudtol-luna"`), one vehicle, stops in jsonb `outbound_stops` / `return_stops` (`lib/db/src/schema/fixed-loop.ts:8-20`). Each run copies the stops when created (`api/lib/fixed-loop.ts:47-61`). `to_asc` uses the outbound list, `to_pudtol` the return list (`api/lib/fixed-loop-stops.ts:255`).
- No road line is stored for the e-jeep. `loop_routes` rows with `service is null` have a Google line; nothing links row 1 to the e-jeep's stops.
- Seats: `fixed_loop_places` has one row per reservation × place × segment. Segment `i` = stop i → i+1; a booking holds `[pickupIndex, dropoffIndex)`. A partial unique index stops double use (`schema/fixed-loop.ts:88-102`). 19 seated + 10 standing = 29.

**Rules that contradict D6**

| Rule today | Where |
|---|---|
| Board only when `pickupIndex === currentStopIndex` | `api/routes/fixed-loop.ts:225` |
| No-show only when on route and `pickupIndex <= current` | `:228` |
| `next_stop` refused while a passed booking is unanswered | `:279-280` |
| Walk-in needs exact seats and a drop-off, at the current stop | `:200-211`, `api/lib/fixed-loop.ts:148` |
| Booking and cancelling close at departure (`bookingOpen`) | `api/lib/fixed-loop.ts:68,147`; `routes/fixed-loop.ts:112` |
| Walk-in is behind `sensitiveActionLimiter`: 10 a minute per user | `routes/fixed-loop.ts:200`, `api/lib/rate-limit.ts` |

- `next_stop` completes every boarded reservation with `dropoffIndex <= next`; the last stop completes the run (`:283-287`) and measures distance from GPS between `startedAt` and `endedAt` (`api/lib/trail-distance-db.ts:145`). Distance never uses stop indexes.
- Every commit publishes a bare "changed" message; the apps refetch (`api/lib/fixed-loop-live.ts`).

**What reads the indexes or place rows**
- Receipt names (`api/lib/receipt-db.ts:163-164`), pending-rating title (`api/routes/passenger-ratings.ts:106-107`), trips report stop names (`api/lib/reports/trips.ts:539-540`), pickup sharing (`api/lib/passenger-sharing.ts:30`).
- People counts use distinct `(reservation, type, number)`, whatever the segments (`api/lib/earnings.ts:458`; also `reports/ejeep-runs.ts`, `trip-export-db.ts`). **So one rider must never end up with two place numbers.**

**E-trike**
- Waits are per stop (`etrike_waits.stop_id not null`), 20 min, one live wait per passenger (`api/lib/etrike-waits-db.ts:98-167`). A driver fix within 60 m of the next stop serves that stop's waits (`api/lib/etrike-position.ts`, `etrike.ts:95-126`).
- The line is a Google polyline (precision 5) built when stops are saved (`etrike-routes-db.ts:246-255`). It is null when Google fails. The driver response has no polyline (`etrike.ts:33`).

**Map data**
- `GET /public/service-map` has e-jeep stops and e-trike lines, no e-jeep line, no vehicles. Live data is spread over `/fixed-loop/service`, `/etrike/routes/:id` and `/drivers/nearby` (25 km, 20 drivers, full photo data-URI per driver).
- OSRM: one client, 5 s timeout (`api/lib/osrm-client.ts`); only `/route` between two points (`api/lib/navigation.ts:385`) and `/match` use it.

---

## 2. Final design

### 2.1 Database (one migration, next free number; 0032 if nobody else took it)

`fixed_loop_services`
| column | type | note |
|---|---|---|
| `outbound_line` | jsonb null | `FixedLoopRoadLine` |
| `return_line` | jsonb null | same |

```ts
export type FixedLoopRoadLine = {
  polyline: string;            // Google encoding, precision 5 (apps already decode it: decodeRoutePolyline)
  lengthM: number;
  stopMeasuresM: number[];     // metres along the line for each stop, non-decreasing
  coordsKey: string;           // sha256/32 of the ordered [lat,lon] list it was built from
  stopOffsetsM: number[];      // distance from each pin to the road
  source: "osrm"; builtAt: string;
  confirmedAt: string | null;  // an admin said "this is the right road"
};
```

`fixed_loop_reservations`
| column | type | note |
|---|---|---|
| `pickup_kind` | text not null default `'stop'` | check in (`stop`,`spot`) |
| `dropoff_kind` | text not null default `'stop'` | check in (`stop`,`spot`,`tell_driver`) |
| `pickup_lat`, `pickup_lon`, `dropoff_lat`, `dropoff_lon` | double precision null | the **snapped** point, never the raw phone position; check: set exactly when kind = `spot` |
| `pickup_measure_m` | double precision null | metres along the line |
| `boarded_at` | timestamptz null | |
| `boarded_stop_index` | integer null | run's stop when boarded (may differ from `pickup_index`) |
| `no_show_source` | text null | check in (`driver`,`run_end`) |

New table `fixed_loop_taps`
| column | type |
|---|---|
| `id` | serial pk |
| `run_id` | integer not null → `fixed_loop_runs` |
| `tap_id` | text not null; **unique (`run_id`,`tap_id`)** |
| `kind` | text not null, check in (`on`,`off`) |
| `actor_id` | uuid not null → `users` (+ `guard_deleted_account_write('actor_id')` insert trigger, as in 0031) |
| `reservation_id` | integer null, **no FK** (undo deletes the reservation) |
| `place_type`, `place_number` | text / integer null |
| `stop_index` | integer not null |
| `released_place_ids` | integer[] null (off only) |
| `prev_dropoff_index` | integer null (off only) |
| `created_at` | timestamptz not null default now() |
| `undone_at` | timestamptz null |

`etrike_waits`: `spot_lat`, `spot_lon` double precision null (both or neither, check), `spot_measure_m` double precision null.

No backfill: existing rows are correct with the defaults.

### 2.2 Road line

New pure file `api/lib/road-line.ts` (no DB, no network):
```ts
export const HOP_RADIUS_M = 100;
export type LinePoint = { lat: number; lon: number };
export type Spot = LinePoint & { measureM: number; distanceM: number; segment: number };
export function coordsKey(stops: FixedLoopStop[]): string | null;        // null when a stop has no pin
export function lineForStops(line: FixedLoopRoadLine | null, stops: FixedLoopStop[]): FixedLoopRoadLine | null; // null unless coordsKey matches
export function passesNear(line, point: LinePoint): Spot[];               // one per separate pass of the road, nearest first
export function snapAhead(line, point: LinePoint, afterM: number): Spot | null;
export function segmentAt(stopMeasuresM: number[], measureM: number): number; // clamped 0..n-2
export function monotoneMeasures(points: LinePoint[], stops: LinePoint[]): number[] | null; // for e-trike lines without stored measures
export function spotLabel(stops: { name: string }[], segment: number): string; // "Between Dagupan Gym and Luna NHS"
```
`snapAhead`: among passes no more than 20 m farther than the nearest, take the first with `measureM >= afterM`. This handles a road driven twice in one direction.

New `api/lib/osrm-line.ts`:
```ts
export function buildLineUrl(base: string, stops: LinePoint[]): string;
// /route/v1/driving/{lon,lat;…}?steps=true&overview=false&geometries=polyline6&continue_straight=default
export async function fetchOsrmLine(stops: LinePoint[], opts?): Promise<{ points; stopMeasuresM; stopOffsetsM; legs: { seconds; meters }[] } | null>;
```
One request with all stops as waypoints. Joining each leg's step geometries gives the exact vertex of every stop. Any error, timeout or wrong leg count → `null` + one warn log.

**When it is built.** After the stops commit, never inside the transaction: `buildRoadLines(serviceId, { force })` in new `api/lib/fixed-loop-line-db.ts`.
1. Read the stops. Skip a direction with a missing pin, or (unless `force`) whose stored `coordsKey` still matches.
2. Ask OSRM for both directions in parallel.
3. `UPDATE … SET <line> WHERE id = ? AND <stops column> = <the stops read>::jsonb`. If another admin saved meanwhile, 0 rows change and the result is dropped.

A rename keeps the line. A moved, added, removed or reordered stop makes it stale: `lineForStops` returns null at once, before any rebuild. A rebuild that returns the same polyline keeps `confirmedAt`; otherwise it is null.

**Confirmation.** Passengers get a line only when `confirmedAt` is set. Reason: the outbound leg must follow Payanan Road and the return leg the national highway (`scripts/src/configure-fixed-loop.ts`, `lib/api-client-react/src/fixed-loop.ts`), and OSRM simply picks its fastest road. The approved mockup also says "Needed first: a check that the saved e-jeep road line is right". Nothing reads `loop_routes` row 1.

**Wrong road?** The admin adds a stop with a pin on the right road and saves; stops are only suggested places now. No separate guide-point tool.

**Per run.** `lineForRun(service, run) = lineForStops(confirmed line of its direction, run.stops)`. A departure that kept its old stops therefore has no line and stays stop-based.

**E-trike lines.** `legsFor` (`etrike-routes-db.ts:246`): when `computeDrivingLegs` returns `haversine_fallback`, try `fetchOsrmLine`, then keep the straight-line fallback. `distance_source` gets the value `osrm` (the column has no check). E-trike lines need no confirmation: they already show to passengers today.

#### Admin endpoints (`requireRole("admin")`, `no-store`; municipal admins refused as today)

`GET /admin/fixed-loop/service` and `PUT /admin/fixed-loop/service/stops`: `service` gains
```
roadLines: { outbound: RoadLineView, return: RoadLineView }
RoadLineView = { status: "missing_pins"|"not_built"|"needs_check"|"confirmed",
                 polyline: string|null, lengthM: number|null, builtAt: string|null, confirmedAt: string|null,
                 missingStops: string[], farStops: { name: string, distanceM: number }[] }   // farStops: pin > 100 m from the road
```
PUT waits for the build (at most about 5 s) and **always** succeeds for the stops, even with OSRM down.

| Endpoint | Body | Answers |
|---|---|---|
| `POST /admin/fixed-loop/service/road-line` | `{}` | 200 `{ service }`; 409 `STOPS_NEED_PINS` when neither direction has all pins; 503 `ROAD_SERVICE_UNAVAILABLE` |
| `POST /admin/fixed-loop/service/road-line/confirm` | `{ direction: "outbound"\|"return", builtAt }` | 200 `{ service }`; 409 `LINE_CHANGED` when `builtAt` differs or the stops moved on |

Audit: `fixed_loop.road_line_built`, `fixed_loop.road_line_confirmed` (service id, direction, length). After confirm or build: `publishFixedLoopChange(serviceId, 0)`.

### 2.3 E-jeep: passenger books a point

New `POST /fixed-loop/pickups` (passenger, `sensitiveActionLimiter`). The old `POST /fixed-loop/reservations` is untouched.
```
{ runId, requestId (10..100), people: 1..10 = 1,
  pickup:  { kind:"spot", lat, lon } | { kind:"stop", index, key? },
  dropoff: { kind:"spot", lat, lon } | { kind:"stop", index, key? } | { kind:"tell_driver" } }
```
201 new / 200 replay of the same `requestId`, `{ reservation: FixedLoopReservation }`. The server gives places: lowest free seats over the journey, then standing.

| Status / code | When | Copy |
|---|---|---|
| 409 `NO_ROAD_LINE` | a spot was sent and the run has no confirmed line | "You can't pick a spot on the road yet. Choose a stop instead." |
| 409 `TOO_FAR_FROM_ROUTE` + `nearest { lat, lon, distanceM }` | pickup or drop-off > 100 m from the line | "The e-jeep doesn't pass there. Use the nearest point on the route." |
| 409 `ALREADY_PASSED` | pickup behind the e-jeep | "The e-jeep has already passed this spot. Choose the next trip." |
| 409 `WRONG_WAY` | drop-off not after pickup in this direction | "This trip goes the other way. Choose another trip." |
| 409 `FULL` | not enough places | "This trip is full." |
| 409 `STOPS_CHANGED` | stop key mismatch (existing code) | existing text |
| 409 `PICKUP_CLOSED` | run finished/cancelled, or scheduled more than 60 min ago and not started | "This trip is closed." |
| 409 `ALREADY_BOOKED` | active reservation on this run | existing text |

**Indexes.**
- Pickup spot in segment i → `pickup_index = i`. Drop-off spot in segment j → `dropoff_index = j + 1` (holds through segment j).
- Both in the same segment is fine: holds `[i, i+1)`, which the check constraint allows. Drop-off must be at least 50 m after pickup, else `WRONG_WAY`.
- `tell_driver` → `dropoff_index = last`.

**When it is open.** Runs `scheduled` (within the 7-day window), `boarding` **and `on_route`**. On route: a stop needs `index > currentStopIndex`; a spot needs `segment >= currentStopIndex`. If the e-jeep has a fix under 60 s old that lies within 100 m of the line, a spot more than 100 m behind it is also `ALREADY_PASSED`. No fix → stop index only.

**Ticket fields added** (`ticketResponse`, everywhere a reservation is returned)
```
pickup:  { kind, lat|null, lon|null, label, segment }
dropoff: { kind, lat|null, lon|null, label, segment|null }
canCancel: boolean      boardedAt: string|null      noShowSource: "driver"|"run_end"|null
```
A stop's `lat/lon` come from its pin. `pickupName` / `dropoffName` (read by old apps) = the label: stop name, "Between A and B", or "Anywhere (passenger tells the driver)".

**Run fields added** (`runResponse`): `pickupOpen: boolean`, `hasRoadLine: boolean` (needs the service row, so callers pass it; false when not passed).

**Cancel.** Allowed while `confirmed` on a scheduled, boarding or on-route run (`routes/fixed-loop.ts:112` drops the `bookingOpen` test). Without this a passenger who taps "Pick me up here" on a running e-jeep could never take it back. `canCancel` mirrors it.

**List filter.** `GET /fixed-loop/reservations?active=true` → only `confirmed`/`boarded` on runs not completed or cancelled, earliest departure first. For the Home "right now" card.

### 2.4 E-jeep: driver taps

New file `api/lib/fixed-loop-hops.ts`. Routes: driver/admin, `requireDriverApp("ejeep-driver")`, `requireOperator`, new `hopTapLimiter` (120 a minute per user).

`POST /fixed-loop/runs/{id}/hops` — `{ tapId: string(10..100), kind: "on"|"off", reservationId?: int }`
`POST /fixed-loop/runs/{id}/hops/{tapId}/undo` — `{ kind }`

Both answer 200:
```
{ tapId, kind, undone: boolean, replayed: boolean,
  place: { type: "seated"|"standing", number } | null, reservationId: int|null, load: RunLoad }
RunLoad = { onBoard, seated, standing, booked, capacity: 29, placesFree, full }
```
| 409 code | When |
|---|---|
| `RUN_NOT_ACTIVE` | run not boarding / on route |
| `FULL` | `on` with `load.full` |
| `NOBODY_ON_BOARD` | `off` with nobody aboard |
| `UNDO_TOO_LATE` | not the latest tap that still counts, or the freed place was taken since |

The server never looks at GPS for these.

**Load** (`runLoad(reader, run)`):
- `onBoard` = distinct places of `boarded` reservations that still have an unreleased row.
- `booked` = distinct unreleased places of `confirmed` reservations.
- `placesFree = max(0, min(29 − onBoard, places with no unreleased row in the current segment))`; `full = placesFree === 0`.

So a seat booked from here is not given away, but a seat booked only from a later stop still counts as free now.

**Hop on.** Under `lockRun`, after the tap-id check. Creates a normal reservation: `source='walk_in'`, `status='boarded'`, `passenger_id` null, `request_id='hop:'+tapId`, `pickup_index=current`, `dropoff_index=last`, `dropoff_kind='tell_driver'`. Place, first match:
1. lowest seat free from here to the end; 2. lowest standing free to the end;
3. seat, then standing, free now for the longest stretch; only that stretch is written.

Case 3 happens only when almost everything is booked. The rider keeps that one place number and stays counted after the stretch ends.

**Got off.** Takes one place, chosen in this order (or from `reservationId` when sent):
1. booked riders whose drop-off is due: `dropoff_index <= current + 1`, lowest first;
2. hop-on riders, standing first, then highest seat number (when someone leaves, a standing rider sits down);
3. any other rider aboard, nearest drop-off first.

It sets `released_at` on that place's rows. When a reservation has no place left it becomes `completed` through `releaseReservation` (keeps the driver-name snapshot for the receipt). For `tell_driver`, `dropoff_index = min(current + 1, last)`, so reports show where they really got off.

**Idempotency.** `(run_id, tap_id)` is read under the run lock. Known → same answer, `replayed: true`, fresh `load`. Two taps with different ids are two people; the app blocks a second press for about 350 ms.

**Undo.** Newest first only.
- `on`: delete its place rows and reservation; the tap row stays with `undone_at` as the record. No report ever sees it.
- `off`: clear `released_at` on `released_place_ids`, set `boarded` and `prev_dropoff_index` back.
- Undo of an unknown tap id: store the tap as already undone and answer 200. If the lost tap arrives later it does nothing.
- Undo of an undone tap: 200, `replayed: true`.

Taps write no `audit_logs` rows; the tap table holds who, when and what.

### 2.5 E-jeep: booked passengers, stops, end of run

`POST /fixed-loop/reservations/{id}/check-in` — `action` gains `undo`.

| action | allowed | effect |
|---|---|---|
| `board` | run boarding / on route; status `confirmed` or `no_show`; **any stop** | `boarded`, `boarded_at`, `boarded_stop_index` |
| `no_show` | run on route; status `confirmed`; **any stop** | `no_show`, `no_show_source='driver'`, places released |
| `undo` | run active; status `boarded` or `no_show` | back to `confirmed`, places held again |

A repeated action answers 200 with the ticket (today 409). "Not here" stays refused before departure: the passenger may still arrive.

**Seats when boarding early or late.** Needed = `[current, dropoff_index)`. Missing segments are added with the **same** place number if free; if not, the rider boards anyway with the rows already held. Never a second number, never a refusal.
From `no_show` (or `undo` of it): take back the released rows; if any is now used, delete them and give the first free place; none free → 409 `FULL`.

`POST /fixed-loop/runs/{id}/control`
- `next_stop`: unanswered bookings no longer block. New optional `keepBoarded: true`: booked riders due at that stop stay aboard until "− 1 got off", so each person is counted once. Without it (old app) they are completed on arrival as today. `expectedStopIndex` still stops double advances.
- New `action: "finish"`: on route only; ends the trip from any stop. Boarded riders and no `confirmAlighted` → 409, as for `cancel`. Already completed → 200. The new screen puts stops in the background, so a driver must not need eight "next stop" taps to end a trip.
- Completing (last `next_stop` or `finish`): `boarded` → `completed`; still `confirmed` → `no_show` with `no_show_source='run_end'`; `current_stop_index = last`; then `recordRunDistance` as today.

`GET …/manifest` gains `load: RunLoad`. For `boarded` tickets, `seats`/`standing` leave out places already tapped off, so old apps' "on board" sum stays right.
`GET /fixed-loop/operator/runs`: `service` gains `lines: { to_asc: MapLine|null, to_pudtol: MapLine|null }` (confirmed only).

### 2.6 E-trike: wait at a point

`POST /etrike/waits` — body becomes `{ routeId, clientRequestId, stopId? , spot?: { lat, lon, nextStopId? } }`, exactly one of `stopId` / `spot`.
- Snap to the route line, 100 m rule. The stored `stop_id` is the **next** stop in loop order after the point.
- Why the next stop: the vehicle passes the passenger before reaching it, so existing serving, expiry, stats and old driver apps all keep working. The previous stop would mark the wait "served" too early.
- Out-and-back roads pass a point in two directions. `nextStopId` picks one.

| Code | When |
|---|---|
| 409 `NO_ROAD_LINE` | route has no line |
| 409 `TOO_FAR_FROM_ROUTE` + `nearest` | over 100 m |
| 409 `DIRECTION_NEEDED` + `options: [{ nextStopId, directionLabel }]` | two directions fit and no `nextStopId` |
| existing | `ACTIVE_TRIP`, `ALREADY_WAITING`, 404s unchanged |

`EtrikeWait` gains `spot: { lat, lon, label } | null`. `EtrikeVehicle` (route detail) gains `etaToMySpotSeconds: int|null` = ETA to the next stop minus the share of that leg after the spot, at least 60 s.

**Served** (`noteEtrikePosition`): besides the existing stop rule, a wait with a spot is served when the fix is within 60 m of the spot **and** its `stop_id` is the stop right after the driver's last stop. A vehicle going the other way on the same road does not serve it. A Full driver serves nobody, as today.

**Driver** `GET /drivers/me/etrike-route` gains `polyline`, `stopsVersion`, `spotWaits: [{ id, lat, lon, nextStopId, label }]` (no name or photo). `EtrikeStop` gains `spotWaitingCount`; `waitingCount` still includes them.

### 2.7 Map calls for the passenger home

New `api/routes/map.ts`, `api/lib/map-routes.ts`, `api/lib/map-live.ts`. Passenger only. `/public/service-map` is untouched.

`GET /map/routes` — static, may be saved on the phone. `Cache-Control: private, max-age=300`, `ETag` = `version`, 304 on match.
```
{ version, hopRadiusM: 100, attribution: "© OpenStreetMap contributors",
  ejeep: null | { serviceId, name, unitLabel,
    directions: [{ direction: "to_asc"|"to_pudtol", stops: [{ key, name, lat|null, lon|null }],
                   line: MapLine|null, noLineReason: "stops_missing"|"not_ready"|null }] },
  etrikeRoutes: [{ id, name, fare, municipality, stopsVersion,
                   stops: [{ id, name, sequence, lat, lon, isEnd, directionLabel }], line: MapLine|null }] }
MapLine = { polyline (precision 5), lengthM, stopMeasuresM: number[] }
```
The app can snap a point itself with `stopMeasuresM`; the server checks again on booking.

`GET /map/live` — `no-store`, `readIntensiveLimiter` (60 a minute). Poll every 10 s. Same content for everyone, so it is built at most once per 3 s per process.
```
{ generatedAt, staleAfterSeconds: 180,
  ejeep:   { online, vehicles: [{ id, unitLabel, lat, lon, capturedAt, runId|null, direction|null,
             status: "between_trips"|"boarding"|"on_route", nextStopName|null, placesFree|null, capacity: 29 }] },
  etrikes: { online, vehicles: [{ id, routeId, routeName, plateNumber|null, lat, lon, capturedAt, full, directionLabel|null }] },
  ctrikes: { online, vehicles: [{ driverId, firstName|null, plateNumber|null, vehicleColor|null, rating, isNewDriver, lat, lon, capturedAt }] },
  nextEjeepDeparture: null | { runId, departureAt, direction, fromStopName, toStopName } }
```
- `online` is always `vehicles.length`, so counts and pins agree.
- E-jeep: same rule as `serviceResponse` (on shift, fix under 3 min). `nextStopName` uses the position along the line when there is one, else `currentStopIndex + 1`.
- E-trike: `loadLiveEtrikeDrivers`. C-trike: `getEligibleDriverProfiles`, the rule `/drivers/nearby` already uses, over all on-shift c-trikes (cap 200).
- `nextEjeepDeparture`: first `scheduled`/`boarding` run after now, today then tomorrow (`ensureRuns` for both).
- One failing part returns `online: 0` and its name in `unavailable: ("ejeep"|"etrikes"|"ctrikes")[]`, never a 500 for the whole map. The app then says "can't update", not "none now".

`GET /map/live/c-trikes/{driverId}` — the `nearbyDriverView` fields without `distanceKm`, including the photo; 404 when no longer available. Photos are data-URIs up to 180,000 characters, too big for a 10-second poll.

### 2.8 Dashboard: e-jeep stops editor

New card "Road line" under the two stop columns in `dash/components/ejeep-stops-editor.tsx`, as `dash/components/ejeep-road-line-card.tsx`; wording in pure `dash/lib/ejeep-road-line.ts`. Tabs "Pudtol → ASC" / "ASC → Pudtol". Map: existing `RouteStopsMap` with the pinned stops. It must not draw straight lines when there is no polyline (new prop `requireLine`).

| State | Text | Button |
|---|---|---|
| `missing_pins` | "Set the map pin for: {names}. The road line needs every stop." | — |
| `not_built` | "The road line is not built yet. Passengers can still choose a stop." | Build road line |
| `needs_check` | "Is this the road the e-jeep takes? Passengers can't pick a spot on the road until you confirm. Wrong road? Add a stop on the right road, set its pin and save." | Yes, this is the road · Build again |
| `confirmed` | "Confirmed {date}. {km} km. Passengers can be picked up anywhere on this line." | Build again |
| unsaved pin or order edits | "Save the stops to redraw the road line." | all disabled |
| `farStops` | "{name}'s pin is {m} m from the road. Check the pin." | — |
| 503 | "The road service did not answer. The stops are saved. Try again in a minute." | Build road line |

Map credit under the map: "© OpenStreetMap contributors".

### 2.9 Reports, receipts, ratings, privacy
- Names: new `placeLabel(stops, reservation, side)` in `api/lib/fixed-loop.ts`, used by tickets, receipts, pending ratings and pickup sharing. The trips report keeps stop names (start of the segment / end of the segment).
- `ejeep-runs`: hop-ons appear as walk-ins, one each. No formula changes. Its note adds: "No-shows include booked places the driver had not marked when the trip ended."
- Ratings: `completed` only, unchanged.
- Account deletion: round the four reservation coordinates to 2 decimals and clear `pickup_measure_m`; same for `etrike_waits` spots (as `coarsenDeletedPassengerTrips` does).

---

## 3. Old apps

| Old app | Situation | Result |
|---|---|---|
| LGU vc11 driver | "Confirm boarded" at the pickup stop | works as before |
| | unanswered booking, then next stop | now advances; the card keeps only "Mark no-show" |
| | arrives at a stop | due riders completed automatically (no `keepBoarded`) |
| | seat-picker walk-in | works; "− 1" from a new phone can take them off |
| | spot booking on the list | shows "Between A and B" as the pickup |
| | hop-ons made by a new app | normal walk-in tickets, counted in "on board" |
| LGU vc11 e-trike | passenger waits at a point | counted at the next stop; served by the existing rule |
| Passenger vc14 and older | stop booking, seat map | unchanged, same endpoint and errors |
| | ticket made on a newer phone | readable names; extra fields ignored |
| | trip ends without an answer | "No-show" |
| | cancel after departure | button still hidden (`bookingOpen`), nothing breaks |
| | e-trike wait at a spot (newer phone) | shows as a wait at the next stop |
| Old dashboard tab | saves stops | body unchanged; line is built, waits for confirmation |
| Website | `/public/service-map` | unchanged |

New app against an old server cannot happen: the server deploys first.

---

## 4. Edge cases and races

| Case | Chosen behaviour |
|---|---|
| Same tap sent twice | second answer is a replay |
| Tap committed, reply lost, driver taps Undo | undone; a late retry replays as undone |
| Undo arrives before the tap | stored as undone; the tap then does nothing |
| 29th place: tap and booking together | run lock orders them; the loser gets `FULL` |
| Undo of "got off" after the place was booked | `UNDO_TOO_LATE`; "+ 1" if there is room |
| "− 1" picks a booked rider although a hop-on left | totals stay right; that ticket completes a little early |
| Driver forgets "− 1" | count too high until the trip ends; "− 1" fixes it at any time |
| Late boarder on a full e-jeep | allowed; count may show 30 of 29, `placesFree` stays 0 |
| Passenger cancels while the driver taps "Hopped on" | run lock; the second gets 409 and the ticket's real state |
| "Not here" by mistake | `undo`, or "Hopped on" directly |
| No-show rebooked, then old booking boarded | unique active-booking index → 409, use the newer card |
| Phone offline with queued taps | app sends taps in order **before** `next_stop` / `finish`; a tap after the run ended → `RUN_NOT_ACTIVE`, dropped with a note |
| `finish` tapped twice | second → 200 completed |
| Run cancelled with hop-ons aboard | as today: confirm, everyone released |
| Admin moves a stop while runs are booked | those runs keep their stops, have no line, stay stop-based; stored spots still show |
| Two admins save while a line is building | stale line is not stored; the later save builds its own |
| OSRM down | stops saved, line `not_built`; booking by stop works |
| Any of the 4 stops without a pin | `stops_missing`; the other direction still works if complete |
| Driver never taps "next stop" | hop-ons hold from the old segment; "passed" and "next stop" use GPS |
| Spot on a road driven twice | first pass ahead of the e-jeep |
| E-trike stops replaced during a spot wait | next stop kept → wait stays; retired → `stop_retired` as today |
| Redis down | e-trike shown without direction; Full reads false, as today |

---

## 5. Build tasks

Order: 1 → 2 → 3; then 4 → 5 → 6, 7, 8 → 9 in parallel lanes; 10 after 6; 11 after 3. DB tests use `TEST_DATABASE_URL` and skip without it, as the existing ones do.

**T1. Schema and migration.** `lib/db/src/schema/fixed-loop.ts`, `etrike.ts`, new drizzle SQL + snapshot, `api/lib/fixed-loop-schema.db.test.ts`.
Tests: *spot without coordinates is refused*; *old-style insert gets kind stop*; *same tap id twice on one run is refused, on two runs is fine*; *wait with only spot_lat is refused*; *deleted account cannot insert a tap*.
Produces: columns and types for all.

**T2. API contract.** `lib/api-spec/openapi.yaml` + codegen in `lib/api-zod`, `lib/api-client-react`; new `api/lib/fixed-loop-openapi.test.ts`. All of section 2, new response fields optional in the spec so saved old caches still type-check.
Tests: *every new operation is under its path and method*; *CreateEtrikeWaitBody no longer requires stopId*.
Produces: hooks for the app teams. `getMapRoutes`, `getMapLive`, `getMapCtrike`, `createFixedLoopPickup`, `recordFixedLoopHop`, `undoFixedLoopHop`, `buildFixedLoopRoadLine`, `confirmFixedLoopRoadLine`.

**T3. Road line.** `api/lib/road-line.ts`, `osrm-line.ts`, `fixed-loop-line-db.ts`, `fixed-loop-stops-db.ts` (view), `routes/fixed-loop.ts` (admin part) + tests.
Tests (fake fetch): *stop measures match the leg joints*; *150 m away has distance 150 ± 2*; *out-and-back line: snapAhead picks the pass ahead*; *a moved stop makes the line null, a rename does not*; *a missing pin builds nothing and names the stop*; *OSRM timeout still saves the stops*; *a save during the build drops the old line*; *confirm with an old builtAt → LINE_CHANGED*; municipal admin sweep stays green.
Consumes T1, T2.

**T4. Point bookings.** `api/lib/fixed-loop-pickups.ts`, `fixed-loop.ts` (`ticketResponse`, `runResponse`, `placeLabel`), `routes/fixed-loop.ts` (pickups, cancel, `active=true`).
Tests: *point between stops 3 and 4 holds from segment 2*; *drop-off point in segment 4 holds through 4*; *same-segment ride holds one segment*; *tell_driver holds to the end*; *101 m → TOO_FAR with nearest, 99 m books*; *running trip: ahead books, behind → ALREADY_PASSED*; *no confirmed line → NO_ROAD_LINE but stop pickup works*; *replay returns 200 and one row*; *old reservations endpoint still closes at departure*; *cancel on a running trip frees the place*.
Consumes T3.

**T5. Boarding and run control.** `routes/fixed-loop.ts` check-in and control, new `api/lib/fixed-loop-boarding.ts`, `scripts/fixed-loop-integration.mjs` (lines 111 and 115 assert the old refusals).
Tests: *board two stops early adds the segments with the same number*; *early board with that number taken still boards, one number only*; *board late*; *repeat board → 200*; *next_stop with an unanswered booking advances and keeps the seat*; *without keepBoarded due riders complete, with it they stay*; *finish from stop 2 completes boarded, marks confirmed as run_end no-show, stores distance*; *undo restores the seat*.
Consumes T4.

**T6. Hop taps.** `api/lib/fixed-loop-hops.ts`, routes, `rate-limit.ts`.
Tests: *first tap is seat 1, 20th is standing 1, 30th is FULL*; *a seat booked from here is skipped*; *same tapId ×2 → one rider*; *10 parallel taps → 10 riders, 10 places*; *off prefers due booking, then standing hop-on*; *off on a 3-place booking completes it only on the third*; *undo on leaves no reservation or place*; *undo off restores the same place*; *undo of an older tap → UNDO_TOO_LATE*; *undo before the tap*; *passengersForReservations equals the riders carried*.
Consumes T5.

**T7. E-trike points.** `etrike.ts`, `etrike-waits-db.ts`, `etrike-position.ts`, `etrike-routes-db.ts`, `routes/etrike.ts`, `etrike-live.ts`.
Tests: *spot is stored under the next stop*; *spot after the last stop wraps to stop 1*; *two directions → DIRECTION_NEEDED with both labels*; *reaching the previous stop does not serve it, passing the spot does*; *opposite direction does not*; *old body { stopId } unchanged*; *driver response has spotWaits without passenger data*; *Google down, OSRM up → line stored, source osrm*.
Consumes T1-T3.

**T8. Static map.** `api/routes/map.ts`, `api/lib/map-routes.ts`, `routes/index.ts`.
Tests: *unconfirmed line is not sent, reason not_ready*; *304 with the same ETag, new ETag after confirm*; *loop_routes row 1 never appears*; *driver → 403*; *no position, driver or plate in the JSON*.
Consumes T3.

**T9. Live map.** `api/lib/map-live.ts`, `driver-eligibility.ts` (list helper), `routes/map.ts`.
Tests: *online equals vehicles.length*; *3-minute-old fix is absent*; *full names and photos never appear*; *busy or offline c-trike absent*; *after the last trip the next departure is tomorrow 6:00 AM*; *one failing part is listed in unavailable, the rest still answer*; *two calls within 3 s run one build*.
Consumes T6 (`runLoad`), T8.

**T10. Receipts, ratings, reports, deletion.** `receipt-db.ts`, `passenger-ratings.ts`, `passenger-sharing.ts`, `reports/ejeep-runs.ts` (note), `account-deletion-erase.ts`, `routes/account-deletion.ts`.
Tests: *receipt of a spot ride says Between A and B*; *undone hop is in no report*; *deleted passenger's spots have 2 decimals*.

**T11. Dashboard card.** Files in 2.8.
Tests (`dash/lib/ejeep-road-line.test.ts`): *text and buttons for each state*; *dirty draft disables all*; *rename only does not count as a line change*. Then a manual look in the browser.
Consumes T2, T3.

---

## 6. Open conflicts and needs

**Decisions that need a small change**
1. *Line built on save.* OSRM picks its fastest road, which may not be Payanan Road. Added: one "Yes, this is the road" tap per direction before passengers see it.
2. *"Pick me up here" on a running e-jeep* is drawn in the mockup, but booking and cancelling close at departure today. Both are opened for this flow.
3. *"− 1 got off"* cannot know who left. Rule in 2.4; totals are always right, a single ticket can complete early.
4. *Unanswered at trip end* becomes "no-show", source `run_end`, though the passenger may have ridden. Passenger copy should be neutral: "The trip ended before the driver marked you on board."
5. *Stops stay manual.* The mockup shows no "next stop" or "end trip" button. Both must exist somewhere on the driver screen.

**Needs**
- LGU driver app: tap queue in order, flushed before `next_stop`/`finish`; `keepBoarded: true`; a new `tapId` per press; end-trip button with a confirm; distance to the next passenger worked out on the phone.
- Passenger app: which `runId` to book (running trip or next departure, and direction) comes from the drop-off or a "Which way?" question; copy for each code; OSM credit on maps with our lines; never save `/map/live`.
- C-trike server area: keep `getEligibleDriverProfiles` and `nearbyDriverView` stable; agree on migration numbers; its OSRM distance helper should also go through `osrm-client.ts`.
- FAQ: "You can cancel until you are on board."
- Owner: pins for Pudtol Public Market, Dagupan Gym, Luna NHS and Tumog NHS. Three are on the outbound list and three on the return list, so **neither direction can have a line until they are set**.
