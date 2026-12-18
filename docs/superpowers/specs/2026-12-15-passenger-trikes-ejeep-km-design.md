# Passenger trike booking and e-jeep kilometres: design

Date: 2026-12-15 · Status: approved in conversation; builder check done

This is the first step of the e-jeep/trike service split (`2026-12-15-service-split-design.md`). The user chose to upgrade the **passenger app first**. Terminals, the trike queue and the separate Trike Driver app come later.

## Why

- **Trike booking:** passengers ride trikes as well as the e-jeep, and the passenger app only offers the e-jeep today. The project also needs to compare converted trikes (c-trikes) with electric trikes (e-trikes), so the system has to tell them apart.
- **E-jeep kilometres:** the project needs distance travelled per run, per unit and per day for its reports and CO₂ figures.

## Goals

1. **Passenger Home** offers two choices: **E-jeep · scheduled loop** and **Trike · ride now**.
2. **Trike booking flow:**
   - pick pickup and drop-off;
   - see the fare estimate;
   - choose **Any trike / E-trike only / C-trike only** (default Any);
   - book;
   - follow the matched driver live on the existing trip screen.
3. **Driver service class:** every driver has a class, `ejeep`, `ctrike` or `etrike`.
   - The server sets it for existing drivers.
   - Admins can change it on the dashboard, and each change is audit-logged.
4. **Matching follows the passenger's choice:** "E-trike only" matches only `etrike` drivers, "C-trike only" only `ctrike`, and "Any" matches either. E-jeep drivers are never matched to trike trips.
5. **E-jeep kilometres:**
   - Distance for each e-jeep run is computed from the driver's saved GPS trail between the run starting and ending.
   - It is stored on the run, and existing completed runs are backfilled.
   - It is shown per run, per unit and per day on the dashboard and in the daily analytics report.

## Non-goals

- No terminals, queues or walk-up trips (later phase).
- No new driver app. Today's driver app already takes trike rides.
- No change to how e-jeep loops, schedules and reservations work.
- No separate fares per class: both trike classes use today's fare policy.
- No odometer integration. These are GPS kilometres.

## Anti-goals

- The e-jeep side of the passenger app changes behaviour or becomes harder to reach.
- A passenger who chose "E-trike only" gets a c-trike (or the reverse).
- An e-jeep driver on a run is offered a trike trip.
- GPS glitches or a parked jeep inflate the kilometres, giving wrong report figures.
- The live server breaks for today's installed apps: older passenger builds that send no class must still work, and are treated as "Any".

## What exists today

- **Server trip booking** (`artifacts/api-server/src/routes/trips.ts`):
  - fare estimate and `POST /trips`;
  - nearest-driver, capacity-aware matching (`lib/matching.ts`, which reads Redis geo and then checks eligibility and capacity in Postgres);
  - offer, accept, arrive, start, complete and cancel;
  - live trip tracking stream (`routes/tracking.ts`).
- **Passenger trike screens:** these were built but are no longer mounted.
  - `components/OnDemandBookingScreen.tsx` (1,087 lines), `OnDemandHomeScreen.tsx` and `OnDemandRoutesScreen.tsx`;
  - the trip screen `app/trip/[id].tsx` is still in the app.
  - The Book tab (`app/(tabs)/trips.tsx`) re-exports `FixedLoopBookingScreen`.
- **Driver profile vehicle type:** `driver_profiles.vehicle_type` is free text (`e-trike`, `tricycle`, `jeepney`…), and there is no class column.
- **GPS history:** `driver_location_points` is a PostGIS point table.
  - The location upload stores at most one point per driver every 15 s (`routes/drivers.ts` `safeStoreGisPoint`), for all drivers, including e-jeep drivers.
- **E-jeep runs** (`fixed_loop_runs`) have `started_at`, `ended_at` and `vehicle_id`.
  - The vehicle (`loop_vehicles`) has the current `driver_id`, but the run does not record who drove it.
- **Codegen and migrations:**
  - API types are generated from `lib/api-spec/openapi.yaml` by orval into `lib/api-client-react` and `lib/api-zod`.
  - Database migrations are SQL files in `lib/db/drizzle/` (latest `0004_account_deletion.sql`), applied by the `migrate` service in `compose.production.yml`.

## Approaches considered

| Approach | Gain | Cost |
|---|---|---|
| **A. Reconnect and update the existing on-demand screens; add a class column and filter in matching; compute km from the GPS trail** | Reuses tested screens and server flow; km needs no app change | The old screens need updating to today's design. **Chosen.** |
| B. Write new trike booking screens from scratch | Clean slate | Duplicates 1,000+ lines that already work. Rejected. |
| C. E-jeep km = route length × completed runs | Trivial | Measures the plan rather than the trip, and fixed-loop stops have no reliable coordinates or road length. Rejected. |

## Design

### 1. Service class

- **New column:** `driver_profiles.service_class` (text, not null), with a check that it is one of `ejeep`, `ctrike` or `etrike`.
- **Migration backfill:**
  - a driver assigned to a loop vehicle (`loop_vehicles.driver_id`), or whose `vehicle_type` is `jeepney` or `e-jeepney`, becomes `ejeep`;
  - everyone else becomes `etrike`.
- **New drivers:** registration sets the class from the vehicle type the same way. Admins re-mark c-trikes by hand.
- **Admin endpoint:** `PATCH /api/drivers/:id/service-class` (admin only) writes an audit-log entry with the old and new value. The dashboard Drivers page gets a class column and an edit control.

### 2. Matching by class

- **Booking requests** (`POST /trips/fare-estimate` and `POST /trips`) accept an optional `vehicleClass`: `any`, `etrike` or `ctrike`, default `any`.
- **New trip columns:** the trip stores the requested class (`trips.requested_class`) and the matched driver's class (`trips.vehicle_class`, set at match time, for reports).
- **Matching filter:** `matchDriverForTrip` gains a class filter that is applied with the eligibility and capacity checks.
  - "any" means `ctrike` or `etrike`.
  - `ejeep` drivers are always excluded from trike trips, which also fixes the anti-goal for today's app.
- **Every other path that assigns a driver uses the same filter:**
  - rematch after decline or timeout;
  - the sweeper.
- **Nearby drivers:** `GET` nearby drivers (the passenger map) takes the same filter, so the passenger sees only trikes of the chosen class.

### 3. Passenger app

- **Home** (`app/(tabs)/index.tsx`) gets a two-card choice at the top:
  - **E-jeep · scheduled loop** keeps today's Home content below the cards, as now.
  - **Trike · ride now** opens trike booking.
- **Tabs:** they stay Home, Book, Routes and Profile.
  - Book shows a segmented switch at the top, **E-jeep | Trike**. It remembers the last choice and defaults to E-jeep.
  - E-jeep shows `FixedLoopBookingScreen` unchanged. Trike shows `OnDemandBookingScreen`.
- **Trike booking** (`OnDemandBookingScreen`):
  - It is brought up to the current design system (colours and components used by the e-jeep screens).
  - It adds the **Any trike / E-trike / C-trike** chip row above the fare.
  - The fare estimate and booking send `vehicleClass`. The nearby-driver pins use the same filter.
  - If no driver of the chosen class is nearby, it says so and offers "Try any trike" when the choice wasn't Any.
- **Trip screen and history:** after booking, the passenger goes to the existing `app/trip/[id]` live screen. History (`app/history.tsx`) lists both e-jeep reservations and trike trips, which it already does for trips. Each trike trip shows its class.
- **Location:** trike booking needs location. If permission is denied, the trike screen explains this and offers to open settings. E-jeep screens are not affected.

### 4. E-jeep kilometres (and trike kilometres)

- **New columns on `fixed_loop_runs`:**
  - `driver_id` (uuid, nullable): who drove the run.
    - When a driver presses Start, it is that driver.
    - When an admin starts the run, it is the loop vehicle's current `driver_id`.
  - `distance_km` (double, nullable).
  - `distance_source` (text): `gps`, `gps_partial` or `no_gps`.
- **Which runs are measured:**
  - Only **completed** runs, over the window `started_at` → `ended_at`.
  - Boarding before Start is not counted.
  - Cancelled runs get no km.
- **Computing the distance** runs when a run is completed, and in the backfill:
  - Take the driver's `driver_location_points` in the window, ordered by `captured_at`.
  - Drop points with `accuracy_m > 50` and mocked points.
  - Walk the points with an **anchor**, which starts at the first point. For each next point, measure the geodesic distance from the anchor:
    - Implied speed above 80 km/h: a GPS jump. Discard the point and keep the anchor.
    - Under 10 m: jitter. Skip the point and keep the anchor, so slow creeping still adds up once it passes 10 m.
    - Otherwise, add the distance and move the anchor to this point.
- **Coverage:**
  - If fewer than 10 points survive, `distance_km` stays **null** and the source is `no_gps`.
  - If any gap between kept points is longer than 3 minutes, or the trail covers less than 80% of the window, the distance is still stored, with the source `gps_partial`.
  - The report shows how many runs are `gps_partial` or `no_gps`, so missing data is visible and never guessed.
  - There is no planned-route fallback: fixed-loop stops have no reliable coordinates or road length.
- **Backfill:**
  - A one-off script fills completed runs that have no `distance_km`.
  - Old runs have no `driver_id`, so it uses the loop vehicle's current driver.
  - If that driver has no trail in the window, the run becomes `no_gps`. The guessed driver is not written to `driver_id`.
- **Trike kilometres:**
  - GPS points already carry `trip_id` while a trip is active.
  - When a trip completes, `trips.travelled_km` is computed with the same rule from points with that `trip_id`, from `started_at` (in_progress) to `completed_at`.
  - The booked estimate stays in `trips.distance_km`.
  - Reports use `travelled_km` where present, fall back to `distance_km`, and label which is which.
- **Reports:**
  - The `GET /api/analytics/daily` rows gain:
    - e-jeep km (sum over completed runs that day, Manila time) with the count of `gps_partial` and `no_gps` runs;
    - trike km split into `etrike` and `ctrike`.
  - The dashboard Loops page shows km per run, and per unit per day.

### 5. Compatibility and rollout

- **Older passenger builds** send no `vehicleClass` and get "any", so behaviour is unchanged.
- **Server first:** migration 0005, then the API. Then the dashboard. Then the passenger app (new EAS build, versionCode 10).
- **Driver app:** no change is needed. Today's build already handles trike offers.

#### Rollout

Before deploying, on a copy of the production database:

1. Run the preflight query. It counts deleted accounts that the 0005 backfill would otherwise touch (migration 0005 now skips them, so a non-zero count is informational):
   `select count(*) from driver_profiles dp join users u on u.id=dp.user_id where u.deleted_at is not null and (dp.user_id in (select driver_id from loop_vehicles where driver_id is not null) or lower(trim(dp.vehicle_type)) in ('jeepney','e-jeepney'))`
2. Apply migration 0005.
3. Hit `GET /api/analytics/daily`.
4. Run the distance backfill.

After the production deploy, run the distance backfill against production:

`docker compose --profile tools run migrate pnpm --filter @workspace/scripts run distance:backfill`

(`migrate` is the one-off service in `compose.production.yml`, under the `tools` profile. The `Dockerfile.migrate` image holds the full repo, so the scripts package is available.)

## Decisions I made (open to correction)

- C-trikes are re-marked by hand, because nothing in today's data tells them apart.
- The GPS cleaning thresholds are 50 m accuracy, 80 km/h and a 10 m jitter floor.
- There is no planned-route fallback: missing GPS is reported as `no_gps`, not guessed.
- Rematch and the sweeper overwrite `trips.vehicle_class` with the new driver's class, and `requested_class` never changes.
  - The class is a snapshot taken at match time, so a later admin reclass doesn't rewrite past trips.
- `GET /drivers/nearby` gains the class filter and returns each driver's class for the map pins.
- After the backfill, the service class is managed by admins only: assigning or unassigning a loop vehicle doesn't change it.
- The passenger app is `artifacts/mobile`. The driver app (`artifacts/driver`) is unchanged.
- The Book tab gets an E-jeep | Trike switch instead of a fifth tab.

## Left to the builder

- Exact UI styling within the existing design system.
- SQL versus TypeScript for the distance sum (PostGIS `ST_DistanceSphere` over `LAG` is fine).
- Test layout, following existing `node:test` files.
