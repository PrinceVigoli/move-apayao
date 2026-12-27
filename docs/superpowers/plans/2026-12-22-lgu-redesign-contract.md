# LGU redesign: shared interface contract

**Spec:** `docs/superpowers/specs/2026-12-22-lgu-etrike-ctrike-redesign-design.md` (approved 2026-12-22).

The four plans share this contract:
- A: server, admin system and website
- B: legal text
- C: driver apps
- D: passenger app

Names, shapes and values here are binding. A plan may add private helpers, but it may not rename or reshape anything listed here. If a plan finds a real problem with the contract, it records a ruling in its ledger and updates this file in the same commit.

## 1. Classes and apps

- `SERVICE_CLASSES = ["ejeep", "ctrike", "etrike"]` and `REQUESTED_CLASSES = ["any", "ctrike", "etrike"]` stay unchanged, including in OpenAPI, zod and the DB CHECKs.
- New export in `artifacts/api-server/src/lib/service-class.ts`: `ON_DEMAND_CLASSES = ["ctrike"] as const`.
- `allowedClassesFor(requested)`:
  - `"ctrike"` → `["ctrike"]`
  - `"any"` or null → `["ctrike"]`
  - `"etrike"` → `[]`
- `serviceClassForVehicleType(t)`, after trim and lowercase:
  - `"jeepney"` or `"e-jeepney"` → `"ejeep"`
  - `"e-trike"` → `"etrike"`
  - everything else, including `"c-trike"`, `"tricycle"` and unknown → `"ctrike"`
- `appForServiceClass`:
  - `ejeep` → `"ejeep-driver"`
  - `etrike` → `"ejeep-driver"`
  - `ctrike` → `"trike-driver"`
- The header values `ejeep-driver` / `trike-driver` are unchanged. The same mapping applies in `artifacts/driver/lib/wrong-app.ts`.
- Register: a request with header `trike-driver` always stores `serviceClass = "ctrike"`.
- `POST /trips` with `vehicleClass: "etrike"` → 409 `{ code: "ETRIKE_HOP_ON", error: "E-trikes now run on fixed routes. Update the MOVE Apayao app to see them." }`. No trip row is created.
- `GET /drivers/nearby` with `vehicleClass=etrike` → `{ drivers: [], source: "redis_geo", minimumFare }`. `POST /trips/fare-estimate` with etrike → answered as ctrike.

## 2. Database (migration `0031_lgu_etrike_routes`, drizzle-kit generate plus hand SQL)

- `loop_routes`:
  - `service text NULL` with CHECK `service IS NULL OR service = 'etrike'`
  - `municipality text NULL`
  - `stops_version integer NOT NULL DEFAULT 1`
- `loop_stops`:
  - `is_active boolean NOT NULL DEFAULT true`
  - `is_end boolean NOT NULL DEFAULT false`
  - `leg_seconds_to_next integer NULL`
  - `leg_meters_to_next integer NULL`
  - The unique index on `(route_id, sequence)` becomes partial: `WHERE is_active`.
- `etrike_waits`:
  - Columns:
    - `id serial PK`
    - `route_id int NOT NULL → loop_routes`
    - `stop_id int NOT NULL → loop_stops`
    - `passenger_id uuid NOT NULL → users`
    - `client_request_id text NOT NULL`
    - `status text NOT NULL` CHECK in (`waiting`, `served`, `expired`, `cancelled`)
    - `created_at timestamptz NOT NULL DEFAULT now()`
    - `expires_at timestamptz NOT NULL`
    - `ended_at timestamptz NULL`
    - `ended_reason text NULL` CHECK in (`served`, `passenger_cancelled`, `expired`, `stop_retired`, `route_inactive`, `account_deleted`)
    - `served_by_driver_id uuid NULL → users`
  - Unique `(passenger_id, client_request_id)`; partial unique `(passenger_id) WHERE status = 'waiting'`; index `(stop_id) WHERE status = 'waiting'`.
- `etrike_duty_sessions`:
  - Columns:
    - `id serial PK`
    - `driver_id uuid NOT NULL → users`
    - `route_id int NOT NULL → loop_routes`
    - `started_at timestamptz NOT NULL`
    - `ended_at timestamptz NULL`
    - `distance_km numeric(10,3) NULL`
  - Partial unique `(driver_id) WHERE ended_at IS NULL`.
- Wait expiry: `expires_at = created_at + 20 minutes` (`ETRIKE_WAIT_TTL_MS = 20 * 60 * 1000`).
- Reached-stop radius: `ETRIKE_STOP_RADIUS_M = 60`. Look-ahead: `ETRIKE_STOP_LOOKAHEAD = 2`. Reset after no stop for `ETRIKE_PROGRESS_RESET_MS = 10 * 60 * 1000`. Twin-stop radius: `ETRIKE_TWIN_STOP_RADIUS_M = 100`.
- Leg fallback: straight-line metres × 1.3 at 20 km/h.
- Live freshness: the same 3-minute limit as the e-jeep.
- The §2 constants are exported from `artifacts/api-server/src/lib/etrike.ts`.

## 3. HTTP API (OpenAPI first in `lib/api-spec/openapi.yaml`, then `pnpm --filter @workspace/api-spec run codegen`)

Schemas:
- `EtrikeRouteSummary`: `{ id: integer, name: string, fare: number, municipality: string|null, stopCount: integer, liveVehicleCount: integer }`
- `EtrikeStop`: `{ id: integer, name: string, sequence: integer, lat: number, lon: number, isEnd: boolean, directionLabel: string, waitingCount: integer }`. `directionLabel` = `"towards " + name of the next isEnd stop after this one in loop order` (the route's last stop if none is marked).
- `EtrikeVehicleEta`: `{ stopId: integer, etaSeconds: integer }`
- `EtrikeVehicle`: `{ id: integer (loop_vehicles.id), plateNumber: string|null, lat: number, lon: number, lastStopId: integer|null, full: boolean, etas: EtrikeVehicleEta[] }`. `etas` is empty until the first stop is reached ("starting soon").
- `EtrikeWait`: `{ id: integer, routeId: integer, stopId: integer, status: "waiting"|"served"|"expired"|"cancelled", createdAt: string, expiresAt: string, endedAt: string|null, endedReason: string|null }`
- `EtrikeRouteDetail`: `EtrikeRouteSummary` plus `{ description: string|null, polyline: string|null, stops: EtrikeStop[], vehicles: EtrikeVehicle[], myWait: EtrikeWait|null }`
- `DriverEtrikeRoute`: `{ route: EtrikeRouteSummary, stops: EtrikeStop[], lastStopId: integer|null, full: boolean, online: boolean }`
- `AdminEtrikeRoute`: `EtrikeRouteSummary` plus `{ description: string|null, isActive: boolean, stopsVersion: integer, polyline: string|null, stops: EtrikeStop[], assignments: { vehicleId: integer, driverId: string, driverName: string, plateNumber: string|null }[] }`
- `ReplaceEtrikeStopsBody`: `{ expectedVersion: integer, stops: { id?: integer, name: string (1–120), lat: number, lon: number, isEnd: boolean }[] }`. 2–40 stops; pins inside the same bounds as the e-jeep editor. Stop spacing (server zod and admin site agree, A1 R15): no stop within 60 m (`ETRIKE_STOP_RADIUS_M`) of the stop just before it, and, with 3 or more stops, the last stop not within 60 m of stop 1. Non-adjacent twins (out-and-back return stops) are allowed. The same rules apply to the `stops` of `adminCreateEtrikeRoute`.
- `NearbyDriversResponse` (existing) gains `minimumFare: number` (required): the active fare policy's minimum fare (`DEFAULT_FARE_POLICY.minimumFare`, 40, with no policy row), on every 200 response of `GET /drivers/nearby` (Plan D ruling D-1, A1 Task 2).
- `EtrikeWaitStats`: `{ routeId: integer, date: string, stops: { stopId: integer, name: string, waitingNow: integer, waits: integer, served: integer, expired: integer, cancelled: integer }[] }`
- `PublicServiceMap`: `{ ejeep: { name: string, stops: { name: string, lat: number|null, lon: number|null }[] } | null, etrikeRoutes: { id: integer, name: string, polyline: string|null, stops: { name: string, lat: number, lon: number }[] }[] }`

Endpoints (operationId → method and path → auth → response):

| operationId | Route | Auth | Response |
|---|---|---|---|
| `listEtrikeRoutes` | `GET /etrike/routes` | passenger | `{ routes: EtrikeRouteSummary[] }` |
| `getEtrikeRoute` | `GET /etrike/routes/{id}` | passenger | `EtrikeRouteDetail`; 404 if inactive or not e-trike |
| `createEtrikeWait` | `POST /etrike/waits` | passenger | body `{ routeId, stopId, clientRequestId }` → 201 `{ wait: EtrikeWait }`; same clientRequestId → 200 same wait; 409 `ALREADY_WAITING` `{ wait }`; 409 `ACTIVE_TRIP` |
| `cancelEtrikeWait` | `POST /etrike/waits/{id}/cancel` | owner | `{ wait }` (idempotent) |
| `getCurrentEtrikeWait` | `GET /etrike/waits/current` | passenger | `{ wait: EtrikeWait|null }`. Also returns a wait ended within the last 2 minutes, so the app can show "An e-trike reached your stop" |
| `getMyEtrikeRoute` | `GET /drivers/me/etrike-route` | driver, class etrike, `requireDriverApp("ejeep-driver")` | `{ assignment: DriverEtrikeRoute|null }` |
| `setMyEtrikeFull` | `PUT /drivers/me/etrike-full` | same as above | body `{ full: boolean }` → `{ full }` |
| `adminListEtrikeRoutes` | `GET /admin/etrike/routes` | admin | `{ routes: AdminEtrikeRoute[] }` |
| `adminCreateEtrikeRoute` | `POST /admin/etrike/routes` | admin | body `{ name, description?, fare, municipality?, stops: ReplaceEtrikeStopsBody["stops"] }` → 201 `AdminEtrikeRoute` |
| `adminUpdateEtrikeRoute` | `PATCH /admin/etrike/routes/{id}` | admin | body `{ name?, description?, fare?, municipality?, isActive? }` → 200 `AdminEtrikeRoute` |
| `adminReplaceEtrikeStops` | `PUT /admin/etrike/routes/{id}/stops` | admin | `ReplaceEtrikeStopsBody` → `AdminEtrikeRoute`; 409 `STOPS_VERSION_CONFLICT` |
| `adminAssignEtrikeDriver` | `POST /admin/etrike/routes/{id}/drivers` | admin | body `{ driverId }` → 201 `AdminEtrikeRoute`; driver must be approved, active, class etrike; 409 `ALREADY_ASSIGNED` |
| `adminUnassignEtrikeDriver` | `DELETE /admin/etrike/routes/{id}/drivers/{vehicleId}` | admin | → 200 `AdminEtrikeRoute`; refuses a `loop_vehicles` row referenced by `fixed_loop_services` (409 `EJEEP_VEHICLE`) |
| `adminGetEtrikeWaitStats` | `GET /admin/etrike/routes/{id}/waits?date=YYYY-MM-DD` | admin | `EtrikeWaitStats` (Manila date) |
| `getPublicServiceMap` | `GET /public/service-map` | none | `PublicServiceMap` |

- Wait and c-trike trip (spec §5.3, A1 final review): a wait never runs alongside a c-trike trip, in either order. `createEtrikeWait` during an active trip is 409 `ACTIVE_TRIP`. A successful `POST /trips` (201) ends the passenger's live wait in the same transaction: status `cancelled`, `endedReason: "passenger_cancelled"`. The booking is not refused. `GET /etrike/waits/current` returns that ended wait for 2 minutes. Plan D's passenger app must treat a wait that ends this way as the passenger's own choice and show no "An e-trike reached your stop" message for it.
- `createEtrikeWait` idempotency holds under a retry racing its first request: when the live wait already has the same `clientRequestId`, the answer is 200 with that wait, never 409 `ALREADY_WAITING`.
- Route fields (A1 R16): route `name` 1–120, `description` ≤ 1000, `fare` > 0 and ≤ 1000 with at most 2 decimals.
- In `adminUpdateEtrikeRoute`, `description` and `municipality` are nullable; null clears them.
- Request bodies are the named schemas `AdminCreateEtrikeRouteBody`, `AdminUpdateEtrikeRouteBody` and `AdminAssignEtrikeDriverBody`.
- `adminListEtrikeRoutes` lists active and inactive e-trike routes, never route 1.
- `adminCreateEtrikeRoute` creates the route active (A1 Task 12).
- Response codes (A1 R5):
  - `adminUpdateEtrikeRoute` → 200 `AdminEtrikeRoute`; `adminAssignEtrikeDriver` → 201 `AdminEtrikeRoute`; `adminUnassignEtrikeDriver` → 200 `AdminEtrikeRoute`.
  - `STOPS_VERSION_CONFLICT` carries `currentVersion`; `ALREADY_ASSIGNED` carries `routeId`.
  - Driver e-trike endpoints (`getMyEtrikeRoute`, `setMyEtrikeFull`): a driver whose class is not etrike gets 403 `NOT_ETRIKE_DRIVER`. Assignment (`adminAssignEtrikeDriver`) of such a driver: 400 `NOT_ETRIKE_DRIVER`.
  - `getMyEtrikeRoute` for an unassigned driver, or one on an inactive route → `{ assignment: null }`.
- `directionLabel`: `"towards " + name` of the next `isEnd` stop strictly after this one in loop order, wrapping round and reaching the stop itself last. With no end marked, every stop reads `"towards <last stop>"`.
- Stop order: `stops` in `DriverEtrikeRoute`, `EtrikeRouteDetail` and `AdminEtrikeRoute` are active stops ordered by `sequence`.
- All new passenger and driver endpoints are polled every 10 s by the apps. They are never added to the offline persist allowlists (passenger `lib/query-persist-rules.ts`, driver `lib/query-persist-rules.ts`).
- Legacy changes:
  - `GET /loops/{id}?includeRoute=true` without an admin session never calls Google.
  - `DELETE /admin/loops/{id}/vehicles/{vehicleId}` returns 409 `EJEEP_VEHICLE` instead of 500.
  - `GET /loops`, `/loops/{id}` and `/loops/{id}/vehicles` stay, so the old website keeps working until the new one is deployed in the same release.

## 4. Driver duty

- E-trike drivers go online with the existing `PUT /drivers/availability` and the existing shift-check rule.
- Online e-trike drivers are excluded from dispatch eligibility by class (`ON_DEMAND_CLASSES`).
- Going online opens an `etrike_duty_sessions` row (only when the driver is assigned to an active e-trike route). Going offline, or being reassigned or unassigned, closes it and stores `distance_km` from `driver_location_points` between start and end.
- Environment/DOST e-trike km = trip km before the release date plus `etrike_duty_sessions.distance_km` after it. Reports name the date.
- `DailyAnalyticsResponse` and `EnvironmentalImpactSummary` carry `etrikeGpsKmFrom: string|null`, the Manila date of the first `etrike_duty_sessions.started_at` (A1 R7).
- `updateDriverServiceClass` to or from etrike deletes the driver's e-trike `loop_vehicles` row and closes the open duty session. When `appForServiceClass` changes, an open shift is ended (A1 R12).

## 5. Shared UI names

- Display names: `"MOVE LGU Driver"` (variant `ejeep`, package `com.moveapayao.driver`) and `"MOVE C-trike Driver"` (variant `trike`, package `com.moveapayao.trike`).
- Server `app-variant.ts` labels match.
- The website keeps `<section id="download">`; the driver wrong-app screen opens `<site>/#download`.
- Passenger home cards, with exact copy:
  - `E-jeep` / `Timetable · LGU`
  - `E-trike` / `Hop on · LGU`
  - `C-trike` / `Ride now · Private`
- E-trike fare line: `₱{fare}, pay on board. Student, senior and PWD discounts apply on board.`
- Wait copy, by state:
  - waiting: `Waiting at {stop} · {mm} min left`
  - served: `An e-trike reached your stop`
  - expired: `Your wait ended after 20 minutes`
  - cancelled: `Wait cancelled`
- No-vehicle copy: `No e-trike on this route right now`. ETA copy: `Next e-trike in about {n} min`.
- Number formatting (Plan D ruling D-2, all apps): fares are shown with 2 decimals (`₱15.00`, `₱15.50`); `{mm}` = ceil of the minutes left, at least 1; `{n}` = round of the ETA minutes, at least 1.

## 6. Recorded deviations

- Spec §5.6 "Juan accepted, 3 min away" (Plan D ruling D-4): the server has no driver-to-pickup ETA. After acceptance the "N min away" is computed on the phone from the live tracking location with the §2 leg fallback (straight-line metres × 1.3 at 20 km/h, rounded, at least 1), and the line falls back to `Juan accepted` until the first location arrives. A server ETA is out of contract and deferred.
- Ruling R1 (Plan A1): user FKs are uuid, as `users.id` is uuid; a text FK cannot reference it.
- `GET /drivers/nearby` card (owner decision 2026-12-23, found by the Plan B final review): each driver now carries `firstName` (first word of the trimmed name, or null) and `isNewDriver: boolean` (trip count 0) instead of `totalTrips`; `fullName` stays for installed v6 apps (map-pin label) but is deprecated and carries the same first name, never the full name. Why: the server must match the Privacy Notice, which says nearby signed-in passengers see the driver's first name, photo, rating and plate before booking. Consequence: Plan D's c-trike pop-up reads `firstName` and `isNewDriver` instead of `fullName` and `totalTrips === 0`. Other endpoints (the passenger's trip after acceptance, admin, the driver's own profile) are unchanged.
- Pre-shift check (owner decision 2026-12-23: "drivers don't want that"): drivers never need the Part 15 fit-to-drive and vehicle self-check. The server never requires it, for any app or build (LGU e-jeep and e-trike, c-trike, old and new): going online never returns `SHIFT_CHECK_REQUIRED`, and dispatch offers, accept, the terminal queue (join and sweeper), walk-ups and e-jeep `boarding`/`start` no longer depend on it. `shift_check_date` is no longer recorded or read (going online clears it); the column stays. A check an installed app still sends is stored, but a failed one no longer ends or holds the shift or withdraws an offer (offer outcome `shift_check` is no longer produced). History kept: `driver_shift_checks`, its rows, `GET /admin/shift-checks` and account-deletion handling are unchanged; no migration. In the OpenAPI spec `ShiftCheckRequiredResponse` and `DriverProfile.shiftCheckDate` are marked deprecated, not removed. Removing the check screens from the driver apps is a separate task.
