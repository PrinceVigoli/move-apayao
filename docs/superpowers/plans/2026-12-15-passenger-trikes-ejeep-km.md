# Passenger Trike Booking and E-jeep Kilometres Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Passengers can book c-trikes and e-trikes (Any / E-trike / C-trike) from the passenger app. Matching respects the class, and e-jeep runs and trike trips get GPS kilometres in the reports.

**Architecture:** One new pure module computes the class rules and one computes trail distances; both are unit-tested. A migration adds the class, the trip and run columns and the backfill. The existing matching, nearby-driver, run-control and trip-complete code paths gain the class filter and the distance hooks. The hidden on-demand passenger screens are mounted again behind an E-jeep | Trike switch.

**Tech Stack:**
- API: Express, Drizzle and Postgres with PostGIS, `node:test` via `tsx --test`.
- Types: OpenAPI with orval codegen (`pnpm --filter @workspace/api-spec run codegen`).
- Apps: the Expo Router passenger app (`artifacts/mobile`) and the Vite/React dashboard (`artifacts/dashboard`).

**Spec:** `docs/superpowers/specs/2026-12-15-passenger-trikes-ejeep-km-design.md`

All paths are relative to the worktree `C:\Users\micha\Downloads\MOVEAPAYAO-live`, on branch `feat/passenger-trikes-ejeep-km`.

## Global Constraints

- **Service classes:** exactly `ejeep`, `ctrike`, `etrike`. Requested trike class: `any`, `etrike`, `ctrike`, default `any`.
- **Class rules:**
  - `any` matches `ctrike` or `etrike`.
  - `ejeep` drivers are never matched to, or shown for, trike trips.
- **Backfill:**
  - A driver becomes `ejeep` if assigned in `loop_vehicles.driver_id`, or if `vehicle_type` (lower-cased) is `jeepney` or `e-jeepney`.
  - Everyone else becomes `etrike`.
- **GPS cleaning:**
  - Drop points with `accuracy_m > 50` and points where `is_mocked` is true.
  - Jump threshold: implied speed above 80 km/h. Discard the point and keep the anchor.
  - Jitter floor: under 10 m from the anchor. Skip the point and keep the anchor.
- **Coverage:**
  - Fewer than 10 kept points: `distance_km = null`, source `no_gps`.
  - Any gap over 3 minutes between kept points, or kept-trail span under 80% of the window: source `gps_partial`.
  - Otherwise: source `gps`.
- **Measured windows:**
  - E-jeep: only `completed` runs, over `started_at` → `ended_at`.
  - Trikes: completed trips, over `started_at` → `completed_at`.
- **Run `driver_id`:** the user who pressed Start if their role is `driver`, otherwise the loop vehicle's current `driver_id`.
- **Backfill guess:** the backfill never writes a guessed `driver_id`.
- **Trip classes:**
  - `trips.requested_class` never changes after insert.
  - `trips.vehicle_class` is set whenever a driver is assigned: at create, on decline-rematch and by the sweeper.
- **Old app builds** that send no `vehicleClass` behave as `any`.
- **Reporting time zone:** daily reports use the existing `REPORTING_TIME_ZONE` (Manila).
- **Passenger app layout:** the tabs stay Home, Book, Routes and Profile, and the e-jeep screens are unchanged in behaviour.
- **Commits:** every commit message ends with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. No pushes or merges.

## Review Focus

1. **A passenger picks "C-trike only" while only e-trikes are online.** No match should happen (status `requested`), and the app offers "Try any trike". Pinned in Task 3 and Task 7.
2. **A run's driver changed mid-day, or the run was started by an admin.** km are computed from the right driver's points or recorded as `no_gps`, never from a guessed driver. Pinned in Task 5.
3. **A GPS jump in the middle of a trail** (one point 2 km away, then back). It adds nothing. Pinned in Task 1.
4. **A jeep parked with GPS jitter for 20 minutes.** It adds about 0 km. Pinned in Task 1.
5. **An old passenger build posts a trip without `vehicleClass`.** It is accepted and stored as `any`. Pinned in Task 3.

---

### Task 1: Class rules and trail-distance pure modules

**Files:**
- Create: `artifacts/api-server/src/lib/service-class.ts`
- Create: `artifacts/api-server/src/lib/trail-distance.ts`
- Test: `artifacts/api-server/src/lib/service-class.test.ts`
- Test: `artifacts/api-server/src/lib/trail-distance.test.ts`

**Interfaces:**
- Produces:
  - `type ServiceClass = "ejeep" | "ctrike" | "etrike"`
  - `type RequestedClass = "any" | "ctrike" | "etrike"`
  - `const SERVICE_CLASSES: readonly ServiceClass[]`, `const REQUESTED_CLASSES: readonly RequestedClass[]`
  - `serviceClassForVehicleType(vehicleType: string | null | undefined): ServiceClass` returns `ejeep` for `jeepney` or `e-jeepney` (any case), else `etrike`.
  - `allowedClassesFor(requested: RequestedClass | null | undefined): ServiceClass[]`: `any`, null or undefined give `["ctrike","etrike"]`; `etrike` gives `["etrike"]`; `ctrike` gives `["ctrike"]`.
  - `interface TrailPoint { lat: number; lon: number; capturedAt: Date; accuracyM: number | null; isMocked: boolean }`
  - `type DistanceSource = "gps" | "gps_partial" | "no_gps"`
  - `computeTrailDistance(points: TrailPoint[], windowStart: Date, windowEnd: Date): { distanceKm: number | null; source: DistanceSource; keptPoints: number }`
  - `haversineMeters(a: {lat:number;lon:number}, b: {lat:number;lon:number}): number`

- [ ] **Step 1: Write the failing tests**

  `service-class.test.ts` covers:
  - `serviceClassForVehicleType("Jeepney") === "ejeep"`
  - `serviceClassForVehicleType("e-jeepney") === "ejeep"`
  - `serviceClassForVehicleType("e-trike") === "etrike"`
  - `serviceClassForVehicleType("tricycle") === "etrike"`
  - `serviceClassForVehicleType(undefined) === "etrike"`
  - `allowedClassesFor(undefined)` deep-equals `["ctrike","etrike"]`
  - `allowedClassesFor("ctrike")` deep-equals `["ctrike"]`
  - no result of `allowedClassesFor` ever contains `"ejeep"`

  `trail-distance.test.ts`: build points along a meridian, where 0.001° latitude is about 111.2 m, 15 s apart, inside a 30-minute window.
  - `straight line`: 121 points with 0.001° steps over 30 min. Expect `distanceKm` within 1% of 13.34 km and `source === "gps"`.
  - `gps jump ignored`: the same line, but point 60 is moved 0.02° (about 2.2 km) east. Expect the distance within 1% of the straight-line result.
  - `parked jitter`: 121 points within ±0.00003° (about 3 m) of one spot. Expect `distanceKm < 0.05`.
  - `slow creep accumulates`: 121 points, each 4 m further along. Expect `distanceKm` within 15% of 0.48 km, which proves the anchor is kept.
  - `inaccurate and mocked dropped`: points with `accuracyM: 80` or `isMocked: true` don't count toward the distance.
  - `too few points`: 9 points. Expect `{ distanceKm: null, source: "no_gps" }`.
  - `gap gives partial`: the straight line with points between minutes 10 and 15 removed. Expect `source === "gps_partial"` and a non-null `distanceKm`.
  - `short span gives partial`: points covering only the first 20 of 30 minutes. Expect `source === "gps_partial"`.

- [ ] **Step 2: Run them to see them fail**

  Run: `pnpm --filter @workspace/api-server exec tsx --test src/lib/service-class.test.ts src/lib/trail-distance.test.ts`

  Expected: FAIL, because the modules aren't found.

- [ ] **Step 3: Implement both modules**

  - Sort the points by `capturedAt`.
  - Use the anchor algorithm from Global Constraints. The speed for a candidate is its distance from the anchor divided by the seconds since the anchor's `capturedAt`.
  - Coverage measures gaps between consecutive kept points, and the span from the first to the last kept point against the window length.

- [ ] **Step 4: Run the tests to see them pass**

  Same command. Expected: all PASS.

- [ ] **Step 5: Commit**

  Commit as `feat(api): service-class rules and GPS trail distance`.

### Task 2: Migration 0005 and Drizzle schema

**Files:**
- Modify: `lib/db/src/schema/driver-profiles.ts`, `lib/db/src/schema/trips.ts`, `lib/db/src/schema/fixed-loop.ts`
- Create: `lib/db/drizzle/0005_service_class_distance.sql`, plus a `meta/` snapshot and journal entry from `drizzle-kit generate`

**Interfaces:**
- Produces these columns:
  - `driverProfilesTable.serviceClass`: text, not null, default `'etrike'`, check in (`ejeep`,`ctrike`,`etrike`).
  - `tripsTable.requestedClass`: text, not null, default `'any'`, check in (`any`,`ctrike`,`etrike`).
  - `tripsTable.vehicleClass`: text, nullable, check null or in the three service classes.
  - `tripsTable.travelledKm`: double, nullable.
  - `tripsTable.travelledKmSource`: text, nullable, check null or in (`gps`,`gps_partial`,`no_gps`).
  - `fixedLoopRunsTable.driverId`: uuid, nullable, references users.
  - `fixedLoopRunsTable.distanceKm`: double, nullable.
  - `fixedLoopRunsTable.distanceSource`: text, nullable, same check.

- [ ] **Step 1: Edit the three schema files**

- [ ] **Step 2: Generate the migration**

  Run `pnpm --filter @workspace/db run generate`. Rename the generated SQL to `0005_service_class_distance.sql`, and keep the journal tag consistent.

- [ ] **Step 3: Add the backfill to the end of the SQL**

  - Set `driver_profiles.service_class = 'ejeep'` where `user_id in (select driver_id from loop_vehicles where driver_id is not null)` or `lower(vehicle_type) in ('jeepney','e-jeepney')`.
  - Backfill `trips.vehicle_class` for trips with a `driver_id` from that driver's backfilled class.

- [ ] **Step 4: Verify**

  Run: `pnpm -w run typecheck:libs`. Expected: exits 0.

  If a local Postgres is configured (`DATABASE_URL`), also run `pnpm --filter @workspace/db run migrate`. Expected: it applies with no error. If none is configured, say so in the report.

- [ ] **Step 5: Commit**

  Commit as `feat(db): service class, trip class and run distance columns`.

### Task 3: Class-aware matching, nearby drivers and the API contract

**Files:**
- Modify: `artifacts/api-server/src/lib/driver-eligibility.ts`, `artifacts/api-server/src/lib/matching.ts`, `artifacts/api-server/src/lib/trip-sweeper.ts`
- Modify: `artifacts/api-server/src/routes/trips.ts`, `artifacts/api-server/src/routes/drivers.ts`, `artifacts/api-server/src/routes/auth.ts`
- Modify: `lib/api-spec/openapi.yaml`, then regenerate the clients
- Test: `artifacts/api-server/src/lib/matching.test.ts` (create)

**Interfaces:**
- Consumes from Task 1: `allowedClassesFor`, `serviceClassForVehicleType` and `RequestedClass`.
- Consumes from Task 2: the new columns.
- Produces:
  - `getEligibleDriverProfiles(ids, options & { classes?: ServiceClass[] })`, which returns rows that also have `serviceClass`.
  - `matchDriverForTrip(lat, lon, passengerCount, radiusKm = 10, excludeDriverId?: string, requested: RequestedClass = "any"): Promise<MatchResult | null>`, where `MatchResult` gains `serviceClass: ServiceClass`.
  - OpenAPI changes:
    - `TripRouteBody` and `CreateTripBody` gain an optional `vehicleClass` enum `[any, etrike, ctrike]`;
    - `Trip` gains `requestedClass`, `vehicleClass`, `travelledKm` and `travelledKmSource`;
    - `NearbyDriver` gains `serviceClass`;
    - the `/drivers/nearby` query gains an optional `vehicleClass`.

- [ ] **Step 1: Write the failing test**

  `matching.test.ts` tests a pure helper: `pickCandidate(candidates: {driverId:string; distanceKm:number}[], profiles: {userId:string; capacity:number; serviceClass:ServiceClass}[], passengerCount:number, allowed: ServiceClass[]): string[]`. It returns the claim order, and `matchDriverForTrip` uses it.
  - A nearer `etrike` and a farther `ctrike` with `allowed=["ctrike"]` give `[ctrikeId]`.
  - An `ejeep` profile is never returned, even with `allowed` of both trike classes.
  - Capacity 4 with `passengerCount=5` excludes the driver.
  - Nearest-first order is kept.

- [ ] **Step 2: Run it to see it fail**

  Run: `pnpm --filter @workspace/api-server exec tsx --test src/lib/matching.test.ts`

  Expected: FAIL, because `pickCandidate` isn't exported.

- [ ] **Step 3: Implement**

  - Export `pickCandidate` from `matching.ts`, and pass `allowedClassesFor(requested)` to `getEligibleDriverProfiles` as `classes`.
  - In `trips.ts`, accept `vehicleClass` in the local zod `TripRouteBody` (optional, default `"any"`).
    - Store `requestedClass`.
    - Set `vehicleClass` from the match result on insert and on decline-rematch (the `safeMatchDriverForTrip` call at about line 626 passes the trip's `requestedClass`).
  - In `trip-sweeper.ts`, at both `matchDriverForTrip` calls, pass the trip's `requestedClass` and write `vehicleClass` with the driver.
  - Nearby drivers (`routes/drivers.ts`) take an optional `vehicleClass` query, filter through `classes`, and return `serviceClass`.
  - Registration (`routes/auth.ts`) sets `serviceClass: serviceClassForVehicleType(body.vehicleType)`.
  - Edit `openapi.yaml`, then run `pnpm --filter @workspace/api-spec run codegen`.

- [ ] **Step 4: Verify**

  Run: `pnpm --filter @workspace/api-server test` and `pnpm --filter @workspace/api-server run typecheck`. Expected: all pass and exit 0.

  Add one test in `matching.test.ts` (Review Focus 5): the trips route body schema parses `{...}` with no `vehicleClass` to `vehicleClass === "any"`. Export the schema from `routes/trips.ts` as `TripRouteBodySchema` for this.

- [ ] **Step 5: Commit**

  Commit as `feat(api): match and list trikes by requested class`.

### Task 4: Admin class editing

**Files:**
- Modify: `artifacts/api-server/src/routes/drivers.ts` and `lib/api-spec/openapi.yaml` (then codegen)
- Modify: `artifacts/dashboard/src/pages/drivers.tsx`

**Interfaces:**
- Produces: `PATCH /api/admin/drivers/:id/service-class`
  - Body: `{ serviceClass: ServiceClass }`.
  - Requires `requireAuth` and `requireRole("admin")`.
  - Responses:
    - `200 { userId, serviceClass }`;
    - `404` for an unknown driver;
    - `400` for an invalid class;
    - `409` "Driver has an active trip" if they have an active trip.
  - Inserts `auditLogsTable { actorUserId, action: "driver.service_class_changed", metadata: { driverId, from, to } }`.
  - Admin driver lists return `serviceClass`.

- [ ] **Step 1: Implement the endpoint**

  Follow the shape of the existing `PATCH /admin/drivers/:id/approval` handler. Add it to the OpenAPI spec and run codegen.

- [ ] **Step 2: Dashboard**

  The Drivers table gets a "Class" column showing `E-jeep`, `C-trike` or `E-trike`. A row action opens a select with those three options and calls the generated mutation, then invalidates the drivers list. The search filter matches the class label too.

- [ ] **Step 3: Verify**

  Run: `pnpm --filter @workspace/api-server run typecheck` and `pnpm --filter @workspace/dashboard run typecheck` (or the dashboard's `build` script if there's no typecheck script). Expected: exits 0.

- [ ] **Step 4: Commit**

  Commit as `feat(admin): set a driver's service class`.

### Task 5: Record kilometres for runs and trips, plus backfill

**Files:**
- Create: `artifacts/api-server/src/lib/trail-distance-db.ts`
- Modify: `artifacts/api-server/src/routes/fixed-loop.ts` (run control at about lines 185–205), `artifacts/api-server/src/routes/trips.ts` (`/trips/:id/complete`)
- Create: `scripts/src/backfill-distances.ts`, and add `"distance:backfill": "tsx ./src/backfill-distances.ts"` to `scripts/package.json`
- Test: `artifacts/api-server/src/lib/trail-distance-db.test.ts`

**Interfaces:**
- Consumes: `computeTrailDistance` and `TrailPoint` (Task 1); `fixedLoopRunsTable.driverId`, `distanceKm` and `distanceSource`, and `tripsTable.travelledKm` and `travelledKmSource` (Task 2).
- Produces:
  - `loadDriverTrail(driverId: string, from: Date, to: Date, tripId?: number): Promise<TrailPoint[]>` reads `driver_location_points` with `ST_X`/`ST_Y`, ordered by `captured_at`.
  - `recordRunDistance(runId: number): Promise<void>`
  - `recordTripDistance(tripId: number): Promise<void>`
  - `runDriverForStart(actor: { id: string; role: string }, vehicleDriverId: string | null): string | null`, a pure function.
  - Neither recorder ever throws: errors are logged at warn level.

- [ ] **Step 1: Write the failing test**

  `trail-distance-db.test.ts` tests `runDriverForStart`:
  - `({id:"d1",role:"driver"}, "d2")` gives `"d1"`;
  - `({id:"a1",role:"admin"}, "d2")` gives `"d2"`;
  - `({id:"a1",role:"admin"}, null)` gives `null`.

- [ ] **Step 2: Run it to see it fail**

  Run: `pnpm --filter @workspace/api-server exec tsx --test src/lib/trail-distance-db.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement**

  - **On `start`:** set `driverId: current.driverId ?? runDriverForStart(req.user, vehicle.driverId)` in the same update that sets `startedAt`.
  - **On completion** (the `completed` branch): after the transaction commits, `void recordRunDistance(saved.id)`.
    - `recordRunDistance` loads the run. It does nothing unless the status is `completed` and `startedAt`, `endedAt` and `driverId` are all set.
    - If `driverId` is null, it writes `distanceSource: "no_gps"` and `distanceKm: null`.
  - **`/trips/:id/complete`:** after commit, `void recordTripDistance(id)`. It uses points where `trip_id = id`, in the window `startedAt` → `completedAt`.
  - **Backfill script:**
    - For completed runs with a null `distance_source`: if the run has a `driver_id`, call `recordRunDistance`. Otherwise load the loop vehicle's current driver's trail in the window and compute, without writing `driver_id`; when there's no trail, write `no_gps`.
    - Then backfill completed trips with a null `travelled_km_source` through `recordTripDistance`.
    - Print counts per source.

- [ ] **Step 4: Verify**

  Run: `pnpm --filter @workspace/api-server test`, `pnpm --filter @workspace/api-server run typecheck` and `pnpm --filter @workspace/scripts run typecheck`. Expected: all pass and exit 0.

- [ ] **Step 5: Commit**

  Commit as `feat(api): record GPS kilometres for e-jeep runs and trike trips`.

### Task 6: Kilometres in reports and the dashboard

**Files:**
- Modify: `artifacts/api-server/src/routes/analytics.ts` (`/analytics/daily`) and `lib/api-spec/openapi.yaml` `DailyAnalyticsResponse` (then codegen)
- Modify: `artifacts/api-server/src/routes/fixed-loop.ts` or `loops.ts`, whichever serves the dashboard's runs list, so that runs return `distanceKm` and `distanceSource`
- Modify: `artifacts/dashboard/src/pages/analytics.tsx` and `artifacts/dashboard/src/pages/loops.tsx`

**Interfaces:**
- Produces: `/analytics/daily` keeps `dailyTrips` unchanged and adds `dailyDistance: Array<{ date: string; ejeepKm: number; ejeepRuns: number; ejeepPartialRuns: number; ejeepNoGpsRuns: number; etrikeKm: number; ctrikeKm: number; trikeKmEstimatedTrips: number }>`.
  - The day is Manila time, from `ended_at` for runs and `completed_at` for trips.
  - Trike km is `coalesce(travelled_km, distance_km)` over completed trips, split by `vehicle_class`.
  - `trikeKmEstimatedTrips` counts the trips where `travelled_km` is null or `travelled_km_source = 'no_gps'`.

- [ ] **Step 1: Implement the API and OpenAPI changes, then run codegen**

- [ ] **Step 2: Dashboard**

  - **Analytics:** add a "Distance" table and chart: E-jeep km, E-trike km and C-trike km per day. Include a note row: "N runs partly tracked, M without GPS; K trike trips use the booked estimate".
  - **Loops page:** the runs list shows km per run (`—` when `no_gps`, `~` prefix when `gps_partial`), plus a per-unit daily total.

- [ ] **Step 3: Verify**

  Run: the api-server tests and typecheck, and the dashboard typecheck or build. Expected: all pass.

- [ ] **Step 4: Commit**

  Commit as `feat(reports): e-jeep and trike kilometres`.

### Task 7: Passenger app trike booking

**Files:**
- Modify: `artifacts/mobile/app/(tabs)/index.tsx`, `artifacts/mobile/app/(tabs)/trips.tsx`, `artifacts/mobile/components/OnDemandBookingScreen.tsx`, `artifacts/mobile/app/history.tsx`, `artifacts/mobile/app/trip/[id].tsx` (class label only)
- Create: `artifacts/mobile/components/ServiceSwitch.tsx` and `artifacts/mobile/hooks/useServiceChoice.ts`
- Modify: `artifacts/mobile/app.json` (Android `versionCode` 9 → 10)

**Interfaces:**
- Consumes the generated hooks from Tasks 3 and 6: `useCreateTrip` and the fare-estimate mutation with `vehicleClass`, and `useGetNearbyDrivers` with the `vehicleClass` param.
- Produces:
  - `useServiceChoice(): { service: "ejeep" | "trike"; setService(s): void }`, persisted with `AsyncStorage` key `moveapayao.serviceChoice`, default `"ejeep"`;
  - `<ServiceSwitch value onChange />`, a segmented control labelled **E-jeep | Trike**.

- [ ] **Step 1: Book tab**

  `(tabs)/trips.tsx` renders `ServiceSwitch` at the top. Below it, `FixedLoopBookingScreen` for `ejeep` or `OnDemandBookingScreen` for `trike`.

- [ ] **Step 2: Home**

  Two cards at the top of Home:
  - **E-jeep · scheduled loop**, with the subtitle "Reserve a seat on the Pudtol–Luna loop": sets the service to `ejeep` and navigates to `/(tabs)/trips`.
  - **Trike · ride now**, with the subtitle "Book a c-trike or e-trike": sets the service to `trike` and navigates to `/(tabs)/trips`.

  The rest of Home stays as it is.

- [ ] **Step 3: Trike booking screen**

  - **Restyle:** use the same `useColors` tokens, `Button` and card styles as `FixedLoopBookingScreen`.
  - **Chip row** above the fare: **Any trike / E-trike / C-trike**, default Any. The choice is sent as `vehicleClass` to the fare estimate, the booking and the nearby query.
  - **No match:** when the trip comes back `requested` with no driver, or there are no nearby drivers of a specific class, show "No {E-trike|C-trike} nearby right now" with a **Try any trike** button. That button sets the class to `any` and retries the nearby query. It never auto-books.
  - **Location denied:** show "Trike booking needs your location" with **Open settings** (`Linking.openSettings()`). The E-jeep switch stays usable.
  - **After booking:** go to `/trip/[id]`.

- [ ] **Step 4: Labels**

  The trip screen and the history rows show the class ("E-trike" or "C-trike") when `vehicleClass` is set.

- [ ] **Step 5: Verify**

  Run: `pnpm --filter @workspace/mobile run typecheck` (or `pnpm --filter mobile exec tsc --noEmit`). Expected: exits 0.

- [ ] **Step 6: Commit**

  Commit as `feat(passenger): trike booking with class choice`.

### Task 8: Whole-branch verification

- [ ] **Step 1: Run everything**

  Run: `pnpm -w run typecheck:libs`, `pnpm --filter @workspace/api-server test`, and each package's typecheck (api-server, dashboard, mobile, driver, scripts). Expected: all pass. Record the output in the report.

- [ ] **Step 2: Check the driver app still compiles**

  The driver app gets no changes, but the regenerated client must still typecheck there.
