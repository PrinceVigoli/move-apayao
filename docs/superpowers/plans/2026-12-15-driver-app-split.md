# Driver App Split (Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build MOVE E-Jeep Driver (`com.moveapayao.driver`) and MOVE Trike Driver (`com.moveapayao.trike`) from `artifacts/driver`. Each app signs in only its own drivers, shows only its own screens, and is backed by server checks keyed on an `X-Move-App` header.

**Architecture:**
- `APP_VARIANT` selects the build in `app.config.js`. The app reads it back from `expo-constants` and sends `X-Move-App` on every request.
- The server checks the header in one middleware module:
  - checks on login and profile, using the driver's service class;
  - route-group guards;
  - a check of the vehicle type at registration.
- Requests with no header behave exactly as today.

**Tech Stack:** Express + Drizzle (api-server, node:test via `tsx --test`); Expo Router + React Query (driver app); orval-generated client in `lib/api-client-react`.

**Spec:** `docs/superpowers/specs/2026-12-15-driver-app-split-design.md`. Parent design: `2026-12-15-service-split-design.md` in the main checkout. Service classes are in `artifacts/api-server/src/lib/service-class.ts`.

## Global Constraints
- Header name `X-Move-App`. Its values are exactly `ejeep-driver` and `trike-driver`. Any other value is treated as absent.
- Wrong-app response: HTTP 403, body `{ "error": "<message>", "code": "WRONG_SERVICE_APP", "app": "<the app this account/route belongs to>" }`. `app` is `ejeep-driver` or `trike-driver`.
- Class to app: `ejeep` → `ejeep-driver`; `ctrike` or `etrike` → `trike-driver`.
- No header means no new check anywhere. Today's installed app must keep working unchanged.
- Admins (role `admin` or the provincial admin roles) are never blocked by the route guards.
- E-jeep-only routes:
  - `GET /fixed-loop/operator/runs`
  - `GET /fixed-loop/runs/:id/manifest`
  - `POST /fixed-loop/runs/:id/walk-ins`
  - `POST /fixed-loop/reservations/:id/check-in`
  - `POST /fixed-loop/runs/:id/control`
- Trike-only routes: `POST /trips/:id/accept`, `POST /trips/:id/decline`, `POST /trips/:id/arrive`, `POST /trips/:id/start`, `POST /trips/:id/complete`.
- `APP_VARIANT` is `ejeep` or `trike`, and defaults to `ejeep`.
- Variant identities:
  - ejeep: name "MOVE E-Jeep Driver", package/bundle `com.moveapayao.driver`, scheme `moveapayaodriver`.
  - trike: name "MOVE Trike Driver", package/bundle `com.moveapayao.trike`, scheme `moveapayaotrike`.
- Gate copy:
  - Title: "Wrong app for this account".
  - Body: "This account is for MOVE Trike Driver." or "This account is for MOVE E-Jeep Driver."
  - Buttons: "Get MOVE Trike Driver" or "Get MOVE E-Jeep Driver", which opens `https://play.google.com/store/apps/details?id=<package>`, plus "Sign out".
- Sign-up vehicle choices:
  - E-Jeep app: `e-jeepney` "E-Jeepney" with 20 seats, and `jeepney` "Jeepney" with 12 seats.
  - Trike app: `e-trike` "E-Trike" with 4 seats, and `c-trike` "C-Trike (converted)" with 4 seats.
- `serviceClassForVehicleType("c-trike")` returns `ctrike`. All other mappings stay as they are.
- Edit source with the Edit/Write tools, not shell sed, heredocs or node patch scripts.
- Commit on branch `feat/passenger-trikes-ejeep-km` and never push.

## Review Focus
1. **Old app with no header:** login, profile, trip actions and fixed-loop operator calls all behave exactly as before.
2. **An admin changes a driver's class while the driver is signed in:** the next profile fetch in the new app returns `WRONG_SERVICE_APP`, the app shows the gate, and no trike or e-jeep screen stays usable.
3. **The background location task and the SSE ticket fetch** also send the header. They use raw `fetch`, not the generated client.
4. **A `driver_applicant` whose class mismatches** is gated at login like an approved driver. A passenger signing in to a driver app keeps today's behaviour.
5. **A trike-app sign-up that sends `e-jeepney`, or an e-jeep-app sign-up that sends `e-trike`,** gets a 400 and creates no account.

---

### Task 1: Server — app header checks

**Files:**
- Create: `artifacts/api-server/src/lib/app-variant.ts`
- Create: `artifacts/api-server/src/lib/app-variant.test.ts`
- Modify: `artifacts/api-server/src/lib/service-class.ts` (`c-trike` mapping)
- Modify: `artifacts/api-server/src/routes/auth.ts` (login, profile and register checks)
- Modify: `artifacts/api-server/src/routes/fixed-loop.ts` (add the e-jeep guard to the five routes)
- Modify: `artifacts/api-server/src/routes/trips.ts` (add the trike guard to the five routes)
- Modify: `lib/api-spec/openapi.yaml`: document the optional `X-Move-App` header as a reusable parameter, and the 403 `WrongServiceApp` schema on login and profile. Then run codegen.

**Interfaces (produces):**
- `type DriverApp = "ejeep-driver" | "trike-driver"`
- `appFromRequest(req): DriverApp | null`. It reads `X-Move-App`, case-insensitive, and returns null for an unknown or absent value.
- `appForServiceClass(c: ServiceClass): DriverApp`
- `wrongAppBody(app: DriverApp)`, which returns the 403 body from the Global Constraints. The message is "This account is for MOVE Trike Driver." or "...MOVE E-Jeep Driver."
- `requireDriverApp(app: DriverApp)`: Express middleware.
  - It is a no-op when the header is absent or the caller is an admin.
  - When the header names the other app, it sends the 403 with `app` set to the guard's app.
  - It is mounted after `requireAuth`.

- [ ] Step 1: Write the tests in `app-variant.test.ts`:
  - `appFromRequest` returns null for a missing or unknown value and parses both values in any case;
  - `appForServiceClass` maps all three classes;
  - `wrongAppBody` has the exact shape;
  - `requireDriverApp` passes with no header, passes when the header matches, passes for an admin when the header mismatches, and returns the 403 when the header mismatches for a driver (use fake req/res objects);
  - `serviceClassForVehicleType("c-trike") === "ctrike"`.
- [ ] Step 2: Run `pnpm --filter @workspace/api-server test` and confirm the new tests fail.
- [ ] Step 3: Implement `app-variant.ts` and the `c-trike` mapping.
- [ ] Step 4: Wire the checks into the routes:
  - **Login:** after the password check, but before tokens are issued or `lastLoginAt` is updated, a user with role `driver` or `driver_applicant` gets their class from the driver profile, falling back to `serviceClassForVehicleType(vehicleType)`. If a header is present and the class's app differs, return the 403 and issue no tokens.
  - **Profile:** the same check, using the `driverProfile` that is already loaded.
  - **Register:** with a header and role `driver_applicant`, if `serviceClassForVehicleType(vehicleType)` maps to the other app, return 400 with `{ error: "This vehicle type is not available in this app." }` before any write.
  - **Guards:** add `requireDriverApp` to the listed routes.
- [ ] Step 5: Run the tests and `pnpm --filter @workspace/api-server run typecheck`. Then run `pnpm --filter @workspace/api-spec run codegen` and `pnpm -w run typecheck:libs`. Expected: all pass.
- [ ] Step 6: Commit with the message "feat(api): app header checks for the E-Jeep and Trike driver apps".

### Task 2: Driver app — build variants and the app header

**Files:**
- Modify: `artifacts/driver/app.config.js`: read `APP_VARIANT` and override `name`, `scheme`, `ios.bundleIdentifier` and `android.package`, and set `extra.appVariant`.
  - Optional `GOOGLE_SERVICES_JSON` handling stays as it is, since the EAS env supplies a per-profile file.
  - Throw for an unknown `APP_VARIANT` value.
- Modify: `artifacts/driver/eas.json`: add `preview-trike`, `production-trike` and `pilot-trike`. Each extends its ejeep counterpart and adds `env.APP_VARIANT: "trike"`. Make sure `extends` merges `env`, or else repeat the env values. Set `APP_VARIANT: "ejeep"` explicitly on the existing `preview`, `production`, `pilot` and `development` profiles.
- Create: `artifacts/driver/lib/app-variant.ts`. It exports:
  - `APP_VARIANT: "ejeep" | "trike"`, from `Constants.expoConfig?.extra?.appVariant`, defaulting to `"ejeep"`;
  - `DRIVER_APP_HEADER` (`ejeep-driver` / `trike-driver`);
  - `APP_DISPLAY_NAME`;
  - `OTHER_APP` (`{ name, package, header }`);
  - `appHeaders()`, which returns `{ "X-Move-App": DRIVER_APP_HEADER }`.
- Modify: `lib/api-client-react/src/custom-fetch.ts`: add `setDefaultHeaders(headers: Record<string,string> | null)`. These headers merge under the request's own headers. Export it from the package index. The passenger app does not call it.
- Modify: `artifacts/driver/app/_layout.tsx`: call `setDefaultHeaders(appHeaders())` next to `setBaseUrl`.
- Modify: `artifacts/driver/lib/session.ts` (every raw fetch), `artifacts/driver/lib/location-task.ts` and `artifacts/driver/hooks/useFixedLoopLive.tsx` (the ticket fetch): spread `appHeaders()` into the headers.

- [ ] Step 1: Implement the above.
- [ ] Step 2: Verify the config with:
  - `cd artifacts/driver && APP_VARIANT=trike npx expo config --type public --json`
  - the same with `APP_VARIANT=ejeep`;
  - again with no variant.
  - Expected: package/bundle `com.moveapayao.trike`, `com.moveapayao.driver` and `com.moveapayao.driver`; names and schemes as listed in the Global Constraints; `extra.appVariant` set.
  - If `expo config` needs env such as the maps key, set dummy values inline. Never read local secret files.
- [ ] Step 3: Run `pnpm --filter @workspace/driver run typecheck`, `pnpm --filter @workspace/mobile run typecheck` and `pnpm -w run typecheck:libs`. Expected: all exit 0.
- [ ] Step 4: Commit with the message "feat(driver): E-Jeep and Trike build variants send X-Move-App".

### Task 3: Driver app — screens per variant and the wrong-app gate

**Files:**
- Modify: `artifacts/driver/app/(tabs)/_layout.tsx`:
  - **ejeep:** show tabs `index` (title "Runs") and `profile`. Hide `earnings` and `trips` (`href: null`). Don't run the operator-runs query just to decide which tabs to show.
  - **trike:** show `index` ("Home"), `trips`, `earnings` and `profile`. Never call fixed-loop operator endpoints.
- Modify: `artifacts/driver/app/(tabs)/index.tsx`:
  - ejeep always renders the fixed-loop operator panel, including its existing no-assignment state.
  - trike always renders today's non-loop home.
  - Remove the runtime switch on `assignment.data?.service`.
- Create: `artifacts/driver/components/WrongAppGate.tsx`: a full-screen view with the exact copy from the Global Constraints, using the existing `Button` and colours. Its two actions are `Linking.openURL` to the Play page and `signOut`.
- Modify: `artifacts/driver/app/_layout.tsx` or the auth gate component. Show `WrongAppGate` instead of the tabs when either is true:
  - (a) the profile query (`useGetProfile`) fails with status 403 and `code === "WRONG_SERVICE_APP"`;
  - (b) the profile loads and `driverProfile.serviceClass` maps to the other app. This is a client-side mirror of the server check.

  Do the same when sign-in itself fails with that code: the login screen shows the gate's copy, with the Get button and no Sign out.
- Modify: `artifacts/driver/app/(auth)/signup.tsx`: choose `VEHICLES` by variant (values from the Global Constraints). Default to the first entry.
- Modify: `artifacts/driver/app/(auth)/login.tsx` and `components/BrandHero.tsx`: show `APP_DISPLAY_NAME` wherever the app is named.

- [ ] Step 1: Implement the above.
- [ ] Step 2: Run `pnpm --filter @workspace/driver run typecheck`. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): per-variant tabs, sign-up vehicles and wrong-app gate".

## Rollout notes (not tasks)
- Firebase: register `com.moveapayao.trike`, then set `GOOGLE_SERVICES_JSON` for the trike EAS profiles (owner action).
- Deploy order: test migration 0005 on a database copy, deploy the server, build the trike app, then update the e-jeep app.

---

## Part 2: Charging stations (added 2026-12-15, user: "i will pin the charging station on the system admin, so build it")

Spec: `docs/superpowers/specs/2026-12-15-charging-stations-design.md`. These constraints are added to the Global Constraints above for tasks 4–6:
- Table `charging_stations` with these columns:
  - `id` uuid pk default random
  - `name` text not null
  - `position` geometry(point, 4326) not null, using the same Drizzle `geometry(..., { type: "point", mode: "xy", srid: 4326 })` pattern as `lib/db/src/schema/gis.ts`, where x is longitude and y is latitude
  - `serves` text[] not null, non-empty, every value in `ejeep` / `ctrike` / `etrike` (enforced by a check constraint)
  - `charger_type` text null
  - `spots` integer null, check > 0
  - `opening_hours` text null
  - `contact_name` text null
  - `contact_phone` text null
  - `notes` text null
  - `is_active` boolean not null default true
  - `created_at`, `updated_at` timestamptz not null default now()
- Migration `lib/db/drizzle/0006_charging_stations.sql`, plus its snapshot and journal entry (drizzle-kit generate needs no DB). Create only. No backfill and no seed data.
- Apayao bounds check (rejects swapped lat/lon): lat 17.5–18.7, lon 120.7–121.8. Outside the bounds gives a 400 with "Location must be inside Apayao. Check that latitude and longitude are not swapped."
- Admin API (requireAuth + the existing admin role check used by other `/admin/*` routes):
  - `GET /admin/charging-stations` lists everything, active and inactive, by name.
  - `POST /admin/charging-stations` creates a station.
  - `PATCH /admin/charging-stations/:id` makes a partial update, including `isActive`.
  - There is no DELETE.
  - Every create or update writes an audit row: action `charging_station.created` or `charging_station.updated`, with the before/after fields the way other audit rows do it.
- Driver API: `GET /drivers/charging-stations?lat=&lon=` (requireAuth, role driver or admin; shared, no app guard).
  - Returns active stations whose `serves` includes the caller's driver-profile `serviceClass`. Admins see all active stations.
  - Each station includes `distanceKm`, a number rounded to 0.1, or null when lat/lon are missing or invalid.
  - With lat/lon the list is sorted nearest first; without them, by name.
- Station JSON fields: `id, name, lat, lon, serves, chargerType, spots, openingHours, contactName, contactPhone, notes, isActive, updatedAt`. The driver response adds `distanceKm`.
- Dashboard page `/charging-stations`, nav label "Charging stations" (lucide `BatteryCharging`).
- Driver app:
  - A "Charging" tab (Feather `battery-charging`) in both variants: E-Jeep tabs become Runs, Charging, Profile; Trike tabs become Home, Trips, Charging, Earnings, Profile.
  - "Directions" opens `https://www.google.com/maps/dir/?api=1&destination=<lat>,<lon>`.

### Task 4: Server — charging stations

**Files:**
- Create: `lib/db/src/schema/charging-stations.ts` and export it from the schema index.
- Create: `lib/db/drizzle/0006_charging_stations.sql`, plus the meta snapshot and journal.
- Create: `artifacts/api-server/src/lib/charging-stations.ts`, with these pure helpers:
  - `isInsideApayao(lat, lon): boolean`
  - `sortStationsForDriver(stations, origin | null)`, which uses `haversineMeters` from `lib/trail-distance.ts` and returns the stations with `distanceKm`
  - `stationsForClass(stations, serviceClass | null)`
- Create: `artifacts/api-server/src/lib/charging-stations.test.ts`.
- Create: `artifacts/api-server/src/routes/charging-stations.ts` and mount it in `routes/index.ts`.
- Modify: `lib/api-spec/openapi.yaml` with the schemas `ChargingStation`, `ChargingStationInput`, `ChargingStationUpdate` and `DriverChargingStation`, and the operations `listAdminChargingStations`, `createChargingStation`, `updateChargingStation` and `listDriverChargingStations`. Then run codegen.

- [ ] Step 1: Write the tests:
  - the bounds edges, and a swapped lat/lon being rejected;
  - filtering by class (an e-jeep driver never sees an etrike-only station; null shows all);
  - sorting nearest first with distance rounded to 0.1;
  - with no origin, sorting by name with a null distance.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the helpers.
- [ ] Step 4: Add the schema, migration and routes.
  - Validate with zod: `name` 1–120 characters; `serves` a non-empty unique array of classes; `spots` an int from 1 to 100 or null; text fields trimmed to at most 200 characters, with empty strings becoming null.
  - Read positions with `ST_Y` as lat and `ST_X` as lon, as `trail-distance-db.ts` does.
  - PATCH on an unknown id returns 404.
- [ ] Step 5: Run the api-server tests and typecheck, then codegen, then `typecheck:libs`. Expected: all pass.
- [ ] Step 6: Commit with the message "feat(api): charging stations".

### Task 5: Dashboard — Charging stations page

**Files:**
- Create: `artifacts/dashboard/src/pages/charging-stations.tsx`.
- Create: `artifacts/dashboard/src/components/station-map-picker.tsx`: a single-pin Google map using `@vis.gl/react-google-maps`, with the key and map style from `@/lib/google-maps`, following `route-map-picker.tsx`.
  - Clicking the map moves the pin.
  - With no saved point, the map centres on Pudtol (18.23, 121.37).
  - If there is no browser key, it shows the same "no key" fallback as `route-map-picker` and leaves manual lat/lon entry available.
- Modify: `artifacts/dashboard/src/App.tsx` (the route) and `components/shell.tsx` (the nav entry after "Loop Routes").

The page has:
- a table with the columns Name, Serves (E-jeep / E-trike / C-trike chips), Location (lat, lon to 5 decimals), Hours, Status (Active / Off) and Updated;
- an "Add station" button;
- a row click that opens the edit dialog.

The add/edit dialog contains:
- Name;
- Serves checkboxes;
- the map picker;
- Lat/Lon inputs that stay in sync both ways with the pin;
- Charger type, Spots, Opening hours, Contact name and phone, and Notes;
- an Active switch.

On save it calls the generated mutations and invalidates the list. It shows the server's error message, for example the Apayao bounds message. The page also has loading, empty ("No charging stations yet. Add the first one.") and error states, following the existing pages.

- [ ] Step 1: Implement the above.
- [ ] Step 2: Run `pnpm --filter @workspace/dashboard run typecheck` and `pnpm --filter @workspace/dashboard run build`. Expected: both exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): charging stations page with map pin".

### Task 6: Driver app — Charging tab

**Files:**
- Create: `artifacts/driver/app/(tabs)/charging.tsx`.
- Modify: `artifacts/driver/app/(tabs)/_layout.tsx` (the tab, in both variants, in the order given in the constraints).

The screen:
- Gets the current position with the existing `hooks/useLocation.ts` and calls `useListDriverChargingStations({ lat, lon })`. Without a position it calls with no params, so the list comes back sorted by name.
- Shows a `react-native-maps` map (as `components/RouteMap.tsx` does) with a marker per station and the driver's position. Below the map is a list of cards with:
  - the name;
  - the distance, as "2.3 km", or nothing when it's null;
  - the hours;
  - the charger type and spots;
  - a "Directions" button.
- Shows the empty state "No charging stations added yet." when the list is empty, and an error state with Retry.
- **Offline cache:** on success, save the response JSON in AsyncStorage under `moveapayao.chargingStations`. When the query errors and a cache exists, show the cached list with a note "Showing saved list — you're offline." Recompute distances from the current position with a local haversine.

- [ ] Step 1: Implement the above.
- [ ] Step 2: Run `pnpm --filter @workspace/driver run typecheck`. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): charging stations tab".

---

## Part 3: Required passenger rating (added 2026-12-15, user: "the passenger must rate the driver or the trip … even if they close the app, when they open again it will have a reminder")

These constraints are added for tasks 7–8:
- **What needs a rating.**
  - A trike trip with status `completed`, a driver, and no `trip_ratings` row whose rater is the passenger.
  - An e-jeep reservation with status `completed` and no `fixed_loop_reservation_ratings` row.
  - Only items completed in the **last 7 days** count, so very old trips don't nag. This is the controller's call.
- **Required, not optional.** On every app open, sign-in and return to the foreground, the passenger app shows a full-screen rating prompt for the oldest pending item.
  - It has no close or skip button, and Android back does nothing.
  - After a submit, the next pending item shows, until none are left.
  - The server does NOT block bookings, because old installed passenger builds have no prompt.
- **Rating input** (the same as today's trip rating): 1–5 stars (required), optional tags and an optional comment of up to 500 characters.
  - Tags for both kinds of trip: the existing `DRIVER_FEEDBACK_TAGS`.
  - The e-jeep prompt rates "the trip and driver". If the run has no `driver_id`, the rating is stored with a null driver.
- **New table `fixed_loop_reservation_ratings`:**
  - `id` uuid pk;
  - `reservation_id` fk, **unique**;
  - `passenger_id` fk to users, not null;
  - `driver_id` fk to users, null;
  - `rating` int, check 1–5;
  - `comment` text null;
  - `tags` text[] not null default `{}`;
  - `created_at`.
  - Migration `0007_reservation_ratings.sql`, plus its snapshot and journal.
- **API:**
  - `GET /passenger/pending-rating` (requireAuth, role passenger) returns `{ item: null }` or `{ item: { kind: "trip" | "reservation", id, completedAt, title, driverName | null, vehiclePlate | null } }`. The item is the oldest pending one within the 7 days.
  - `POST /fixed-loop/reservations/:id/rate` (requireAuth, passenger who owns the reservation):
    - body `{ rating, comment?, tags[] }`, validated like the trip rating;
    - 400 if the reservation is not completed;
    - 403 if it isn't the passenger's;
    - 409 if it is already rated.
  - `POST /trips/:id/rate` is unchanged.
- **Prompt copy:**
  - Title: "Rate your trip".
  - Subtitle: "Your rating helps keep MOVE Apayao safe. Please rate before continuing."
  - The body shows the item's title, date and driver name.
  - Button: "Submit rating".

### Task 7: Server — pending rating and e-jeep reservation rating

**Files:**
- Create: `lib/db/src/schema` table, and migration `0007`.
- Create: `artifacts/api-server/src/lib/pending-rating.ts`. It holds the pure selection logic `pickPendingRating(trips, reservations, now)`, which returns the oldest item within the 7 days that has no rating.
- Create: its test, `pending-rating.test.ts`.
- Modify: `artifacts/api-server/src/routes/fixed-loop.ts` (rate endpoint).
- Create: the pending route in a new `routes/passenger-ratings.ts`, mounted in `routes/index.ts`.
- Modify: OpenAPI, then run codegen.

- [ ] Step 1: Write the tests:
  - items older than 7 days are excluded;
  - rated items are excluded;
  - the oldest is picked across both kinds;
  - none gives null;
  - a trip without a driver is excluded.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Add the routes, migration and OpenAPI, then run codegen.
- [ ] Step 5: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 6: Commit with the message "feat(api): pending passenger rating and e-jeep ratings".

### Task 8: Passenger app — required rating prompt

**Files:**
- Create: `artifacts/mobile/components/RequiredRatingPrompt.tsx`, a full-screen `Modal` with `onRequestClose` as a no-op. It reuses the star, tag and comment UI pattern from `app/trip/[id].tsx`, and calls `useRateTrip` or the new reservation-rate mutation depending on `kind`.
- Create: `artifacts/mobile/hooks/usePendingRating.ts`. It uses the generated pending-rating query, enabled only when signed in as a passenger, and refetches when the app returns to the foreground (`AppState` "active").
- Modify: `artifacts/mobile/app/_layout.tsx` to mount the prompt above the navigator for signed-in passengers.
- Modify: `app/trip/[id].tsx` so that a successful rating there also invalidates the pending-rating query.

Behaviour:
- After a submit, invalidate the pending-rating query and the trip or reservation queries, then show the next item.
- A 409 counts as done and moves to the next item.
- Other errors show inline under the button, and the prompt stays open.

- [ ] Step 1: Implement the above.
- [ ] Step 2: Run `pnpm --filter @workspace/mobile run typecheck`. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(passenger): required rating prompt on open".

---

## Part 4: Driver offline location queue (added 2026-12-15, user: "also add the offline queue for driver location")

Why: today `artifacts/driver/lib/location-task.ts` sends only the newest point of each batch, and drops it if the send fails. Without signal, points are lost, so kilometres undercount and trips show "no GPS". The server already keeps the time a point was captured (up to 24 h old) and dedupes on `(driver_id, device_point_id)`.

These constraints are added for tasks 9–10:
- **Batch endpoint:** `POST /drivers/locations/batch`, behind `requireAuth` and `requireRole("driver")`. It is shared, so it has no app guard.
  - Body: `{ points: [ ...UpdateLocationBody items, each with **required** capturedAt and devicePointId ] }`, with 1–200 points.
  - Response: `{ stored, duplicates, discarded }`.
- **Point rules:**
  - A point captured more than 24 h ago, or more than 5 min in the future, is `discarded`.
  - A point that conflicts on `(driver_id, device_point_id)` counts as a `duplicate`.
  - Stored points get `source = "driver_app_queue"`.
  - Batch points skip the 15 s Redis GIS throttle.
- **Trip by capture time:** a point's `trip_id` is the driver's trip whose window contains `capturedAt`.
  - The window starts at `started_at`, or `accepted_at` if `started_at` is null.
  - It ends at `completed_at`, or at now if the trip is still active.
  - Use one query per batch, not one per point.
  - The pure matching function lives in a lib file and has tests.
  - Apply the same capture-time rule in the single `PUT /drivers/location` GIS write, replacing the "current active trip" lookup.
- **Live position:** the batch updates the driver's live position (`current_lat`/`current_lon`/`last_location_at` and the Redis geo index, following the PUT's existing rules) only when the newest point in the batch is newer than `last_location_at` and less than 2 minutes old.
- **Re-measuring distance:** after a batch stores any point inside a completed trip's or completed e-jeep run's window, that trip or run's distance is recomputed. Call `recordTripDistance` or `recordRunDistance` from `trail-distance-db.ts` with `void`, after the response is sent, at most once per trip or run per batch.
- **Device queue:**
  - Kept in AsyncStorage under the key `moveapayao.locationQueue`.
  - **Every** location in each background batch is enqueued, not only the newest, in the same point shape with `devicePointId` `${Math.round(timestamp)}:${lat.toFixed(6)}:${lon.toFixed(6)}` (today's format).
  - The queue holds at most **6000** points. Past that, the oldest are dropped first.
- **Sending from the device:**
  - The live `PUT /drivers/location` with the newest point is still sent each time, so the live map stays real-time.
  - After that, the queue is flushed in chunks of 200, oldest first.
  - A chunk is removed from the queue only after a 2xx response.
  - A 400 response drops that chunk, so one bad point can't block the queue forever, and the drop is logged.
  - A 401/403 or a network error keeps the chunk and stops the flush until the next run.
  - Only one flush runs at a time (module-level in-flight promise).
  - The queue also flushes when the driver taps Go offline (best-effort, before tracking stops) and when the app returns to the foreground while signed in.
  - Sign-out clears the queue, so one driver's points are never sent under another account.

### Task 9: Server — batch location upload and capture-time trip linking

**Files:**
- Create: `artifacts/api-server/src/lib/location-batch.ts`, with the pure helpers:
  - `classifyPoint(capturedAt, now)`, which returns `"ok" | "discard"`;
  - `tripForCapture(trips, capturedAt)`;
  - `runsForCaptures(runs, captures)`.
- Create: its test, `location-batch.test.ts`.
- Modify: `artifacts/api-server/src/routes/drivers.ts` (the batch route, and capture-time linking in `safeStoreGisPoint`).
- Modify: OpenAPI, then run codegen.

- [ ] Step 1: Write the tests:
  - the 24 h and +5 min edges;
  - a point before any trip, inside a trip, inside a trip still active (null `completed_at`), and in the gap between two trips;
  - `accepted_at` used when `started_at` is null.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Add the route and its wiring, with an insert of many rows using `.onConflictDoNothing()` and counting the rows returned. Then the OpenAPI changes and codegen.
- [ ] Step 5: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 6: Commit with the message "feat(api): batch driver location upload with capture-time trip linking".

### Task 10: Driver app — offline location queue

**Files:**
- Create: `artifacts/driver/lib/location-queue.ts`. It exports:
  - `enqueuePoints(points)`, which caps at 6000 and drops the oldest;
  - `flushLocationQueue()`, single-flight, chunks of 200, with the response handling described above;
  - `clearLocationQueue()`;
  - `queueSize()`.
- Modify: `artifacts/driver/lib/location-task.ts` so it builds a point for every location, enqueues them all, sends the live PUT for the newest, and then calls `flushLocationQueue()`. The header and auth handling stay as they are now.
- Modify: `artifacts/driver/contexts/DriverStatusContext.tsx`: flush on Go offline before tracking stops, and flush when the app returns to the foreground while signed in. The `AppState` listener already exists or should be added.
- Modify: `artifacts/driver/lib/session.ts` (or the sign-out path in `AuthContext`) so that `clearLocationQueue()` runs on sign-out.
- Optional, nice-to-have: show "N location points waiting to upload" on the home screen when `queueSize() > 0`. Only if it's simple.

- [ ] Step 1: Implement the above.
- [ ] Step 2: Run `pnpm -w run typecheck:libs` and `pnpm --filter @workspace/driver run typecheck`. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): offline location queue with batch upload".

---

## Part 5: Privacy consent fixes (added 2026-12-15, user: "also add the privacy consent fixes")

Why (Data Privacy Act, RA 10173, and NPC guidance on consent):
- The sign-up checkbox sits below "Create account".
- One checkbox bundles the Terms with the privacy consent.
- There is no in-app summary of how data is used.
- Nobody is asked to agree again when the notice changes. The apps send `2026-10-30`, but the privacy notice is `2026-11-04`.
- Passengers are never asked about age or guardian permission.

The DPO's name is NOT part of this. It comes from the LGU later, as a change to the website text.

These constraints are added for tasks 11–12:
- **Versions:** `TERMS_VERSION = "2026-10-30"` and `PRIVACY_VERSION = "2026-11-04"`. They match `legalVersion` and `privacyVersion` in `artifacts/landing/src/content/site.ts`. Both apps keep them in `lib/legal.ts`, next to the existing `LEGAL_VERSION`, which stays as an alias of `TERMS_VERSION`.
- **New `users` columns:** `privacy_version` text null, `privacy_accepted_at` timestamptz null and `age_confirmed_at` timestamptz null, added by migration `0008_privacy_consent.sql`. There is no backfill: existing users have a null `privacy_version`, so they will be asked to agree again.
- **Register:**
  - The body gains `acceptedPrivacy: true`, `privacyVersion`, and, for passengers, `ageConfirmed: true`.
  - **Backward compatible:** an old app sends only `acceptedTerms`. When `acceptedPrivacy` is absent, keep today's behaviour and leave the privacy columns null, so that user is asked again in the new app.
  - When `acceptedPrivacy` is present, it must be `true`. Set `privacy_version` and `privacy_accepted_at`, plus `age_confirmed_at` when `ageConfirmed` is true.
- **Consent endpoint:** `POST /auth/consent` (requireAuth), with body `{ termsVersion, privacyVersion, acceptedTerms: true, acceptedPrivacy: true, ageConfirmed?: true }`.
  - It sets `terms_version`/`terms_accepted_at`, `privacy_version`/`privacy_accepted_at`, and `age_confirmed_at` when `ageConfirmed` is given.
  - It writes an audit row with the action `user.consent_updated`.
  - It returns the public user. `GET /auth/profile` already returns these fields through `publicUser`.
- **Sign-up layout (both apps):** the consent block goes **above** the "Create account" button. It has a short summary box, then separate checkboxes, all required:
  1. "I agree to the Terms of Service" (with a link).
  2. "I have read the Privacy Notice and I consent to MOVE Apayao processing my personal data, including my location during bookings and trips, to provide rides, safety and service reports." (with a link)
  3. Passenger app only: "I am 18 or older, or I have my parent's or guardian's permission to use this app."
- **Summary box text (passenger):**
  - "We collect your name, contact details, profile photo, bookings and your location while you book or ride."
  - "Your driver sees your name, photo and pickup point. The LGU and DOST project team see trip records for operations and safety."
  - "You can download or delete your data anytime in Account & security."

  The driver app uses the same layout, with its own text:
  - "We collect your name, contact details, licence and vehicle details, and your location while you are online."
  - "Passengers see your name, photo, vehicle and live location during their trip. The LGU and DOST project team see trip and location records for operations, safety and reports."
- **Asking again:** after sign-in, and on each profile load, if the user's `termsVersion` differs from `TERMS_VERSION` or their `privacyVersion` differs from `PRIVACY_VERSION`, a full-screen "We've updated our terms and privacy notice" screen appears.
  - It shows the same summary and checkboxes (the age box for passengers only when `ageConfirmedAt` is null) and an "Agree and continue" button, which calls `POST /auth/consent`.
  - It also has "Sign out". There is no skip, and Android back does nothing.
  - In the passenger app it shows before the required-rating prompt.

### Task 11: Server — consent fields, register and consent endpoint

**Files:**
- Modify: `lib/db/src/schema/users.ts`, and create migration `0008` with its snapshot and journal.
- Create: `artifacts/api-server/src/lib/consent.ts`, with the pure helpers:
  - `consentFieldsForRegister(body, now)`;
  - `needsReconsent(user, termsVersion, privacyVersion)`.
- Create: its test, `consent.test.ts`.
- Modify: `artifacts/api-server/src/routes/auth.ts` (the register body and the new `POST /auth/consent`).
- Modify: OpenAPI (the `User` fields, the register body and the consent operation), then run codegen.

- [ ] Step 1: Write the tests:
  - a legacy body with no `acceptedPrivacy` leaves the privacy fields null;
  - a new body sets all fields;
  - `ageConfirmed` sets `age_confirmed_at`;
  - `needsReconsent` returns true for a null or outdated version on either document, and false when both match.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Add the routes, migration and OpenAPI, then run codegen.
- [ ] Step 5: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 6: Commit with the message "feat(api): separate privacy consent, age confirmation and re-consent".

### Task 12: Passenger and driver apps — consent UI and asking again

**Files:**
- Modify: `artifacts/mobile/lib/legal.ts` and `artifacts/driver/lib/legal.ts` (the versions).
- Modify: `artifacts/mobile/app/(auth)/signup.tsx` and `artifacts/driver/app/(auth)/signup.tsx` (the consent block above the button, separate checkboxes, and the new body fields). Driver sign-up keeps its vehicle choices from Task 3.
- Create: `artifacts/mobile/components/ConsentBlock.tsx` and `artifacts/driver/components/ConsentBlock.tsx`. These are the summary plus checkboxes, reused by sign-up and the re-consent screen.
- Create: `artifacts/mobile/components/ReconsentGate.tsx` and `artifacts/driver/components/ReconsentGate.tsx`.
- Modify: each app's `app/_layout.tsx` to mount the gate for signed-in users.
  - In the driver app, the wrong-app gate takes priority over the re-consent gate.
  - While the re-consent gate shows in the driver app, location must not broadcast. Reuse the `suspended` mechanism from Task 3 so a driver can't stay online without consent.
- Modify: `artifacts/mobile/lib/session.ts` and `artifacts/driver/lib/session.ts` to send the new register fields.

- [ ] Step 1: Implement the above.
- [ ] Step 2: Run `pnpm -w run typecheck:libs`, `pnpm --filter @workspace/mobile run typecheck` and `pnpm --filter @workspace/driver run typecheck`. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(apps): separate consent checkboxes and re-consent on policy updates".

---

## Part 6: Offline Google Maps setup in driver onboarding (added 2026-12-15, user: "add the google maps offline step to driver onboarding")

Why: phone signal is unreliable in rural Apayao. The driver apps hand navigation to Google Maps (charging-station Directions, pickups), and Google Maps works with no signal if the driver has saved the area as an offline map. Google's terms don't let our app download Google tiles itself, so we guide the driver to do it in Google Maps.

These constraints are added for Task 13:
- **One-time setup card in both driver variants.** It is shown once, after sign-in, on the first Home/Runs screen the driver reaches. It is never shown while the wrong-app or re-consent gate is up.
  - It is a dismissible modal sheet, not a blocking gate.
  - AsyncStorage key: `moveapayao.offlineMapSetup`. Value `"done"` or `"later:<ISO time>"`. "Remind me later" shows it again after 3 days.
- **Copy (verbatim):**
  - Title: "Save the Apayao map for offline use"
  - Intro: "Signal drops in many parts of Apayao. Save the map in Google Maps once, on Wi-Fi, so directions keep working without signal."
  - Steps:
    1. "Connect to Wi-Fi."
    2. "Tap Open Google Maps below."
    3. "In Google Maps, tap your profile picture, then Offline maps, then Select your own map."
    4. "Move the box so it covers Pudtol, Luna and the places you drive to, then tap Download."
  - Note: "Keep Auto-update on in Offline maps settings so the saved map stays current."
  - Buttons:
    - "Open Google Maps" opens `https://www.google.com/maps/@18.29,121.36,11z`. It does not mark the setup done.
    - "I've saved the map" marks it done.
    - "Remind me later" sets the reminder.
- **Permanent entry:** a "Offline map" row in the Profile tab (both variants) opens the same sheet at any time.
- **Data:** nothing is sent to the server. This is device-only.

### Task 13: Driver app — offline map setup sheet

**Files:**
- Create: `artifacts/driver/components/OfflineMapSetupSheet.tsx`. It contains the sheet plus the hook `useOfflineMapPrompt()`, which returns `{ visible, open, markDone, remindLater }`.
- Modify: `artifacts/driver/app/(tabs)/index.tsx` to show the sheet once.
- Modify: `artifacts/driver/app/(tabs)/profile.tsx` to add the "Offline map" row.

- [ ] Step 1: Implement the above. Put the "should show" decision in a small pure function (stored value, now), so it is easy to reason about: show if no value, or if a "later" value is at least 3 days old.
- [ ] Step 2: Run `pnpm -w run typecheck:libs` and `pnpm --filter @workspace/driver run typecheck`. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): offline Google Maps setup prompt".

---

## Part 7: Offline banner and persisted query cache (added 2026-12-15, user: "also add the offline banner and persisted cache")

Why: when signal drops, the apps today show spinners or errors and forget everything on restart. With a saved cache and a clear banner, drivers and passengers can still see their trips, reservations, schedules and stations while offline.

These constraints are added for tasks 14–15, which apply to both apps (`artifacts/mobile` and `artifacts/driver`):
- **Dependencies:** install with `npx expo install`, so the versions match Expo SDK 54:
  - `@react-native-community/netinfo`
  - `@tanstack/react-query-persist-client`
  - `@tanstack/query-async-storage-persister`

  The persister packages must match the installed `@tanstack/react-query` major version. NetInfo is native, so it is included in the next EAS builds, which are planned anyway.
- **Connectivity:**
  - The device counts as offline when NetInfo reports `isConnected === false`, or `isInternetReachable === false`. A `null` reachability value counts as online.
  - Connect React Query's `onlineManager` to NetInfo, so queries pause while offline and refetch when the connection returns.
- **Banner:**
  - While offline, a slim bar shows at the top of every signed-in screen (below the status bar, above the content): "You're offline. Showing saved information."
  - It uses the app's existing warning colour tokens and has `accessibilityRole="alert"`.
  - When the connection comes back, it shows "Back online" for 2 seconds and then hides.
  - It does not appear on the auth screens. The login and sign-up error messages already cover that case.
- **Persisted cache:**
  - Wrap the app in `PersistQueryClientProvider`, using an AsyncStorage persister with key `moveapayao.queryCache.v1`, `maxAge` 24 h, and `buster` set to the app version (`Constants.expoConfig.version`).
  - Persist only successful queries on an allowlist of URL-key prefixes. Each app defines its own list in `lib/query-persist.ts`, as `shouldPersistQuery(query)`.
  - **Allowed:** the user's own profile; their trips and trip details; reservations and tickets; loop routes and schedules; fare info; earnings (driver); charging stations; e-jeep run lists and manifests (driver).
  - **Never persisted:** live positions (driver locations, nearby drivers, live run positions or ETAs), wallet or payment flows, admin data, and anything not on the allowlist.
  - Set the QueryClient's `gcTime` to 24 h, so the persisted entries aren't garbage-collected right after they are restored.
- **Sign-out:** clear the in-memory cache, and call `persister.removeClient()`. One user's saved data must never be shown to the next user. The driver app already calls `queryClient.clear()` on sign-out (Task 3), so extend that.
- **Actions while offline:** buttons that send data (book, cancel, rate, accept, check-in and similar) stay enabled. When one fails while offline, show "You're offline. Try again when you have signal." instead of the raw error. Do this through one shared helper, `offlineAwareErrorMessage(error)`, in each app.
  - Leave the dedicated offline paths alone: the location queue (Part 4) and the required-rating 409 handling.
- **Data and freshness:** the banner says "saved information", so stale data is labelled as such. Screens don't need their own "last updated" stamp. The Charging tab's own cache (Task 6) stays as it is.

### Task 14: Passenger app — offline banner, persisted cache and offline-aware errors

**Files:**
- Create in `artifacts/mobile`:
  - `lib/network.ts`, with `useIsOffline()` and the `onlineManager` wiring;
  - `lib/query-persist.ts`, with the persister, the `shouldPersistQuery` allowlist and `clearPersistedCache()`;
  - `components/OfflineBanner.tsx`;
  - `lib/offline-errors.ts`.
- Modify:
  - `app/_layout.tsx`: the provider and the banner;
  - the sign-out path in `AuthContext` or session;
  - the mutation error toasts or alerts on the main passenger flows: book trike, reserve e-jeep, cancel, rate.
- Add `package.json` dependencies.

- [ ] Step 1: Install the dependencies, then implement.
- [ ] Step 2: Run `pnpm -w run typecheck:libs` and `pnpm --filter @workspace/mobile run typecheck`. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(mobile): offline banner and persisted query cache".

### Task 15: Driver app — offline banner, persisted cache and offline-aware errors

**Files:**
- Create the same set in `artifacts/driver`. The allowlist covers driver data: profile, trips, earnings, e-jeep run lists and manifests, and charging stations.
- Modify:
  - `app/_layout.tsx`. The banner sits below the wrong-app and re-consent gate logic, and only on normal app screens.
  - Sign-out: `clearPersistedCache()`, next to the existing `queryClient.clear()`.
  - The main driver action errors: accept, arrive, start and complete a trip; check-in, walk-in and run control; and Go online/offline.
- Add `package.json` dependencies.

- [ ] Step 1: Install the dependencies, then implement.
- [ ] Step 2: Run `pnpm -w run typecheck:libs` and `pnpm --filter @workspace/driver run typecheck`. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): offline banner and persisted query cache".

---

## Part 8: E-trike hardware trackers and "tracker silent" alerts (added 2026-12-15, user: "also add the tracker silent alert for e-trikes")

Why: the LGU's e-trikes will carry hard-wired GPS trackers (Teltonika class) that the driver can't switch off. The office needs to know when a tracker stops reporting (it was unplugged, the power was cut, or the vehicle is in a dead zone for a long time), and when its external power is cut. Both are typical signs of tampering.

What exists already (`artifacts/api-server/src/routes/iot.ts`; `lib/db/src/schema/vehicles.ts`):
- `fleet_vehicles`, `gps_devices` (`external_id`, `vehicle_id`, `last_seen_at`, `is_active`), `vehicle_location_points` and `vehicle_driver_assignments`.
- The device endpoint `POST /iot/v1/locations`: per-device token, `https_json_v1`. It stores points, updates the live vehicle position, feeds the assigned driver's GIS points and publishes live.
- Provisioning endpoints for `developer` and `superadmin`.

Teltonika devices don't speak `https_json_v1`. Traccar (open source, self-hosted) receives the Teltonika protocol and can forward each position as JSON to a URL with a fixed header. So we add a Traccar bridge endpoint plus alerting.

These constraints are added for tasks 16–17:
- **Bridge endpoint:** `POST /iot/traccar/positions`.
  - **Auth:** header `x-traccar-secret`, compared with env `TRACCAR_FORWARD_SECRET` using a timing-safe compare. When the env var is unset, return 503 `{ error: "Traccar bridge not configured" }`. A wrong or missing secret returns 401.
  - **Body:** Traccar JSON forwarding: `{ position: { id, fixTime, latitude, longitude, speed (knots), course, accuracy, valid, attributes: { power?, battery?, batteryLevel?, ignition?, rssi? } }, device: { uniqueId, name } }`. Parse it leniently with zod `passthrough`.
  - **Device lookup:** by `gps_devices.external_id = device.uniqueId` (the IMEI). An unknown or inactive device gets 202 `{ accepted: false, reason: "unknown_device" }`, so Traccar doesn't retry forever, and is logged at warn.
  - **Point mapping:**
    - `eventId = "traccar-" + position.id`
    - `capturedAt = fixTime`
    - `speedMps = speed * 0.514444`
    - `headingDegrees = course`
    - `accuracyM = accuracy`, only when it is > 0
    - `batteryPercent = attributes.batteryLevel`, when present
  - **Invalid fixes:** a position with `valid === false` or a lat/lon of 0/0 updates the device's health (last seen and power) but stores **no** location.
  - **Shared ingestion:** valid positions go through the same storage, live update and GIS code as `/iot/v1/locations`. Extract that into `lib/iot-ingest.ts` as `ingestDevicePoint(device, point, now)`, and keep `/iot/v1/locations` behaving exactly as it does today, with the same responses.
  - **Backfill window:** the same limit applies (`IOT_MAX_BACKFILL_AGE_HOURS`). Points too old or too far in the future get 202 `{ accepted: false, reason: "out_of_window" }`, not 400, for the same retry reason as above.
- **New `gps_devices` columns:** `last_external_voltage` (double, null) and `last_power_at` (timestamptz, null). They are set from `attributes.power`, which is the external supply voltage in volts.
- **Alerts:**
  - New table `tracker_alerts`: `id` serial; `device_id` uuid FK gps_devices (cascade); `vehicle_id` uuid FK fleet_vehicles (cascade); `kind` text with a check (`silent`, `power_cut`); `started_at`; `ended_at` (null); `acknowledged_by` uuid (null, FK users, set null); `acknowledged_at` (null); `created_at`.
  - A partial unique index allows only one open alert per `(device_id, kind)` where `ended_at` is null.
  - The migration uses the next free number at the time of the task.
- **Health rules** (pure helper `evaluateTrackerHealth(device, now)` in `lib/tracker-health.ts`, with tests):
  - `TRACKER_SILENT_AFTER_MIN = 30`. A tracker is silent when `last_seen_at` is older than 30 min, or when it has never been seen and the device was created more than 30 min ago.
  - `TRACKER_POWER_CUT_BELOW_V = 9.0`. Power is cut when `last_external_voltage` is not null and below 9.0.
  - Only active devices are evaluated.
- **Opening and closing alerts:**
  - A new sweeper `startTrackerSweeper()` runs every 5 min. It is started in `index.ts` like the trip sweeper, with no overlapping runs. It opens alerts for rule violations that don't already have an open alert, and it closes (`ended_at = now`) a power_cut alert whose voltage has recovered.
  - Ingestion closes any open `silent` alert for that device right away. It also opens or closes `power_cut` from the voltage it just received.
  - Opening and closing are idempotent, because they rely on the partial unique index and `onConflictDoNothing`.
  - Deactivating a device closes its open alerts.
- **Admin API** (`requireRole("admin")`; superadmin is included as for the other admin routes):
  - `GET /admin/trackers` returns active and inactive devices with: vehicle plate, label and type; `externalId`; `isActive`; `lastSeenAt`; `lastExternalVoltage`; the vehicle's `currentLat`, `currentLon` and `lastLocationAt`; `status` (`online` | `silent` | `power_cut` | `never_reported` | `inactive`); and `openAlerts`.
  - `GET /admin/tracker-alerts?status=open|all` returns the newest first, at most 200.
  - `POST /admin/tracker-alerts/:id/acknowledge` sets `acknowledged_by` and `acknowledged_at` and writes the audit action `tracker_alert.acknowledged`. An acknowledged alert stays open until the condition clears.
  - `POST /admin/trackers` with `{ vehicleId, imei, label? }` registers a Traccar tracker: an IMEI of 15 digits becomes `external_id`, with protocol `traccar` and the `token_hash` of a random unused token. It also writes the audit action `tracker.registered`. A duplicate IMEI returns 409. The existing one-active-device-per-vehicle index applies, so a conflict returns 409 "This vehicle already has an active tracker."
  - The OpenAPI document and codegen are updated.
- **Dashboard:**
  - A "Trackers" page at `/trackers`. Its nav entry (icon `Radio`) goes after "Fleet Map", with a red count badge of open, unacknowledged alerts. The count is polled every 60 s.
  - **Table:** plate, label, IMEI, a status chip (Online / Silent for <duration> / Power cut / Never reported / Inactive), last seen (relative), external voltage, and a "View on map" link (Google Maps URL of the vehicle position).
  - **Register tracker** dialog: pick a vehicle from the fleet list, enter the IMEI and an optional label.
  - **Alerts panel:** open alerts first, each with an Acknowledge button. A toggle shows history.
  - Empty state: "No trackers registered yet."
- **Rollout notes** (a deploy step, not code; it needs the user's go-ahead):
  - Run Traccar on the VPS.
  - Open its Teltonika port (5027/TCP).
  - Set `forward.url` to `https://<api>/api/iot/traccar/positions`, `forward.json = true`, and `forward.header = x-traccar-secret: <secret>`.
  - Set `TRACCAR_FORWARD_SECRET` in the API env.
  - Configure each tracker to send at least every **10 minutes while parked**. In Teltonika, set "Min period" on stop to ≤ 600 s, so the 30-minute silent rule doesn't fire on parked e-trikes.

### Task 16: Server — Traccar bridge, tracker health and alerts

**Files:**
- Create:
  - `artifacts/api-server/src/lib/iot-ingest.ts`
  - `lib/tracker-health.ts` and its test
  - `lib/traccar.ts`: a pure mapper, `mapTraccarPosition(body)`, which returns a point, `{ invalid: true, health }`, or an error. It has its own test.
  - `lib/tracker-sweeper.ts`
  - `routes/trackers.ts`, holding the admin routes and the bridge route
- Modify:
  - `routes/iot.ts`, so it uses `ingestDevicePoint`
  - `index.ts`, to start the sweeper
  - `lib/db/src/schema/vehicles.ts`, for the new columns and the `tracker_alerts` table
  - the migration
  - OpenAPI, then run codegen

- [ ] Step 1: Write the tests:
  - **Health:** silent at exactly 30 min versus 29 min; never seen with a new versus an old device; voltage 8.9 versus 9.0 versus null; an inactive device is never flagged.
  - **Traccar mapper:** knots to m/s conversion; `valid: false`; 0/0 coordinates; a missing `attributes`; `accuracy: 0` maps to null; `batteryLevel` passed through.
- [ ] Step 2: Run the tests and confirm they fail.
- [ ] Step 3: Implement the helpers, the ingestion extraction, the routes, the sweeper and the migration. Then update OpenAPI and run codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass. Existing tests are unchanged.
- [ ] Step 5: Commit with the message "feat(api): Traccar tracker bridge with silent and power-cut alerts".

### Task 17: Dashboard — Trackers page and alert badge

**Files:**
- Create: `artifacts/dashboard/src/pages/trackers.tsx`.
- Modify:
  - `components/shell.tsx`: the nav entry and the badge.
  - `App.tsx`: the route.

- [ ] Step 1: Implement the above with the generated hooks.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): trackers page with silent and power-cut alerts".

---

## Part 9: Downloadable admin reports (added 2026-12-15, user: "as an administrator i need to be able to have downloadable reports"; chose all four reports, Excel and PDF)

Why: the LGU and DOST need period reports for monitoring and submissions. Today the dashboard can only export the daily Analytics summary as a CSV.

These constraints are added for tasks 18–20:
- **Endpoint:** `GET /admin/reports/:report?from=YYYY-MM-DD&to=YYYY-MM-DD&format=xlsx|pdf`, behind `requireRole("admin")`.
  - **Reports:** `trips`, `drivers`, `ejeep-runs`, `safety`.
  - **Dates:** they are Asia/Manila calendar days, inclusive. `to` must be on or after `from`, the range is at most 366 days, and `to` can't be after today in Manila. Anything else returns 400 `{ error }`.
  - **Response:** streams the file with `Content-Disposition: attachment; filename="move-apayao-<report>_<from>_to_<to>.<ext>"` and the correct content type.
  - **Audit:** every download writes an audit row, action `report.downloaded`, with metadata `{ report, from, to, format }`.
- **Libraries:** `exceljs` for xlsx and `pdfkit` for pdf, added to `artifacts/api-server`. A large range must not crash the server, so stream or row-limit: details sheets are capped at 50,000 rows, with a note on the Summary sheet when the cap is hit.
- **Excel layout:** every report has a "Summary" sheet and one or more detail sheets.
  - The Summary sheet shows: the report name, the period, "Generated <Manila time> by <admin name>", and the KPI table.
  - Header rows are frozen and bold, with sensible column widths. Dates are real date cells; money and km are numbers, not text.
- **PDF layout:** a printable summary only, A4 portrait.
  - The title is "MOVE Apayao — <Report name>", followed by the period and the generated line. Then the KPI table, then up to two "top 10" tables per report. The footer has the page numbers.
  - Text only: no logos or seals, because none are provided.
- **Personal data (Data Privacy Act data minimisation):** reports never include passenger phone numbers, emails or exact home addresses.
  - A passenger appears only as a short reference: the first 8 characters of their id.
  - Drivers appear by name, because they are accountable operators.
  - Pickup and drop-off appear as place labels where they exist, otherwise as coordinates rounded to 3 decimals.
- **Report contents:**
  - `trips` ("Trips and ridership"):
    - **Detail sheet "Trips":** one row per trike trip and per e-jeep reservation in the period. Columns: date and time, service (C-Trike / E-Trike / E-Jeep), reference, passenger ref, pickup, drop-off (or the e-jeep boarding and alighting stop), driver, plate, distance km, fare PHP, status, rating.
    - **KPIs:** total, completed, cancelled, no-show (e-jeep), unique passengers, total km, total recorded fares, and average rating, each split by service.
    - **PDF top 10s:** busiest days, and the most-used pickup areas or stops.
  - `drivers` ("Driver and vehicle performance"):
    - **Sheet "Drivers":** name, class, trips completed, cancellations by the driver, km, recorded fares, average rating, rating count, and hours online. Include hours online only if the data records it; otherwise leave the column out and note that in the report.
    - **Sheet "Vehicles":** plate, type, trips, km, and last seen.
    - **PDF top 10s:** drivers by completed trips, and drivers by rating (minimum 5 ratings).
  - `ejeep-runs` ("E-jeep runs and loops"):
    - **Sheet "Runs":** one row per run. Columns: date, loop or route name, scheduled departure, actual start and end if recorded, driver, plate, capacity, reserved, boarded, no-shows, walk-ins, cancelled, and km.
    - **KPIs:** runs, average load factor, no-show rate, total km.
    - **PDF top 10s:** fullest runs, and the routes with the most no-shows.
  - `safety` ("Incidents, feedback and tracker alerts"):
    - **Sheets:**
      - "Incidents": all fields except the photo; give the photo URL instead.
      - "Ratings & comments": every rating that has a comment or is 2 stars or lower, covering both trike trips and e-jeep reservations.
      - "App feedback".
      - "Tracker alerts": from Part 8. Vehicle plate, kind, started, ended, duration in minutes, and acknowledged by.
    - **PDF:** counts by type and severity, open versus resolved, and the 10 longest tracker outages.
- **Code layout:** each report's data query lives in `lib/reports/<report>.ts`. It returns plain rows plus the KPIs, and its pure KPI or aggregation helpers have tests. The xlsx and pdf writers in `lib/reports/render-xlsx.ts` and `lib/reports/render-pdf.ts` are shared by all four reports.
- **Dashboard:**
  - A "Reports" page at `/reports`. Its nav entry (icon `FileDown`) comes after "Analytics".
  - The page shows a card per report with a one-line description. A shared date range offers the presets This month, Last month, Last 7 days and Custom.
  - Each card has two buttons, "Download Excel" and "Download PDF". Each fetches the file with the admin's auth, saves it with the server's filename, and shows a spinner while it runs. The server's 400 message appears in a toast.
  - The existing Analytics CSV export stays as it is.

### Task 18: Server — report data for all four reports, with Excel output
- [ ] Step 1: Write the tests:
  - the date-range validation (`parseReportRange`): Manila day bounds, 366-day max, a future `to`, `to` before `from`;
  - the KPI helpers for each report;
  - the passenger-ref masking.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the data modules, `render-xlsx.ts`, the route with `format=xlsx` (until Task 19, `pdf` returns 501), the audit row, OpenAPI (binary responses), and codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): downloadable admin reports (Excel)".

### Task 19: Server — PDF summaries
- [ ] Step 1: Implement `render-pdf.ts` and wire up `format=pdf` for all four reports. Add a test that builds each PDF from fixture KPIs and checks that the buffer starts with `%PDF` and is not empty.
- [ ] Step 2: Run the api-server tests and typecheck. Expected: pass.
- [ ] Step 3: Commit with the message "feat(api): PDF report summaries".

### Task 20: Dashboard — Reports page
- [ ] Step 1: Implement the page, the nav entry and the route.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): reports page with Excel and PDF downloads".

---

## Part 10: Terms and conditions in the apps (added 2026-12-15, user: "we need to have terms and conditions to the app")

What exists: the website has Terms at `/terms` and a Privacy Notice at `/privacy` (`artifacts/landing/src/components/LegalPage.tsx`). Both apps open those pages in the browser, so they need internet and the user leaves the app. The Terms also describe only the original pilot, which offered point-to-point rides with cash payment. They say nothing about e-jeep reservations, required ratings, the separate driver apps, hardware trackers or data saved on the device.

These constraints are added for tasks 21–22:
- **Single source:** a new workspace package `lib/legal-content`, named `@workspace/legal-content`.
  - It exports `TERMS_VERSION`, `PRIVACY_VERSION` and the structured documents, `terms` and `privacy`. A document is `{ title, lead, sections: [{ id, title, blocks: (paragraph | bullet list)[] }] }`. Links inside the text use a small marker syntax that both renderers handle, e.g. `[Privacy Notice](privacy)`.
  - The website's `LegalPage` renders from it, and so do both apps.
  - `site.ts`'s `legalVersion` and `privacyVersion` and the apps' `lib/legal.ts` re-export the versions from it, so they can't drift apart again.
- **Terms update:** `TERMS_VERSION = "2026-12-15"`. This triggers the re-consent screen from Part 5 for everyone, which is intended. The existing ten sections stay, with these edits and additions in plain language, written as a draft for LGU legal review:
  - **Service area:** the Pudtol–Luna pilot in Apayao.
  - **Services:** e-jeep seat reservations on scheduled runs and trike (C-Trike and E-Trike) point-to-point rides.
  - **E-jeep reservations:**
    - a reservation holds a numbered seat or standing place on one departure;
    - show the ticket when boarding;
    - a reservation not boarded by departure is recorded as a no-show;
    - cancel in the app if you can't make it;
    - walk-ins depend on space;
    - repeated no-shows may lead to booking limits after review.
  - **Ratings:** after each completed trip, passengers are asked to rate it before continuing. Ratings and comments must be honest and respectful, and they are used for service quality and safety.
  - **Driver apps:** E-Jeep and Trike drivers use their own app (MOVE E-Jeep Driver / MOVE Trike Driver) and must use the one for their vehicle class.
  - **LGU vehicles and trackers:**
    - some vehicles carry fixed GPS trackers that report location and power status to the operator;
    - disconnecting, covering or tampering with a tracker or its power is prohibited;
    - it is detected and may lead to suspension.
  - **Offline use and saved data:** the apps keep some information on the phone for offline use. Sign out on shared phones.
  - **Charging stations:** information is provided for convenience and may change.
  - **Eligibility:** users must be 18 or older, or have a parent's or guardian's permission.
- **Privacy notice:** `PRIVACY_VERSION` stays "2026-11-04" unless the content changes. Add these sections, and bump `PRIVACY_VERSION` to "2026-12-15" if any are added:
  - hardware tracker data, meaning vehicle location and power, linked to the assigned driver;
  - data saved on the device;
  - ratings and comments;
  - admin reports with minimised passenger data.
- **In-app screens:** both apps get a `legal/[doc].tsx` route (`doc` is `terms` or `privacy`). It renders the bundled document offline, with the title, "Version <date>", the sections and a "View on website" link.
  - The sign-up consent block (Part 5), the re-consent gate and Profile ("Terms and conditions", "Privacy notice") open these in-app screens instead of the browser. "Delete account" still opens the website.
- **No change** to how acceptance is stored. That stays with Part 5's register and consent fields.

### Task 21: `@workspace/legal-content` package, updated Terms, website renders from it
- [ ] Step 1: Create the package. It needs no build step, matching how the other `lib/*` packages are consumed. Move the current Terms and Privacy text into it, apply the Terms changes above, and update the versions.
- [ ] Step 2: Make the landing `LegalPage` render from the package, keeping its look. `site.ts` re-exports the versions. Update the server's consent helper (Part 5) if it hard-codes versions.
- [ ] Step 3: Add a test for the package (node:test or the repo's lib test runner) asserting that every section has a unique id, there are no empty blocks, and every link marker points to a known target.
- [ ] Step 4: Run `typecheck:libs` and the landing typecheck and build. Expected: exit 0.
- [ ] Step 5: Commit with the message "feat(legal): shared terms and privacy content, terms updated for e-jeep, ratings and trackers".

### Task 22: In-app Terms and Privacy screens (passenger and driver)
- [ ] Step 1: Add the `legal/[doc].tsx` screens and a shared `LegalDocumentView` component in each app. Point the sign-up, re-consent and Profile links to them. `lib/legal.ts` re-exports the versions.
- [ ] Step 2: Run `typecheck:libs` and the mobile and driver typechecks. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(apps): read terms and privacy in the app, offline".

---

## Part 11: Trike terminals and the terminal queue (added 2026-12-15, user: "also add the terminals and queue for e-trikes")

Source: the approved service-split design, section 3, "Terminals and queue". That spec lives in the main checkout at `docs/superpowers/specs/2026-12-15-service-split-design.md` and is restated here. This part applies to the trike classes (ctrike and etrike), and both share one queue.

Constraints for tasks 23–27:
- **Terminal table `trike_terminals`:**
  - Columns: `id` serial, `name`, `position` (PostGIS point, same convention as `charging_stations`), `radius_m` int (default 75, check 25–500), `status` text (`open` | `closed`, default `open`), `notes`, `created_at`, `updated_at`.
  - Admin CRUD: `GET`/`POST /admin/terminals` and `PATCH /admin/terminals/:id`. There is no DELETE; closing a terminal is the replacement. Positions use the same Apayao bounds check as charging stations. Audit actions: `terminal.created` and `terminal.updated`.
  - Closing a terminal empties its queue, and those drivers get the push "Terminal <name> closed".
- **Queue table `trike_terminal_queue`:** `id` serial, `terminal_id`, `driver_id`, `joined_at`, `left_at` (null while queued), `leave_reason` (`left` | `offline` | `accepted` | `out_of_radius` | `terminal_closed` | `walk_up`).
  - A partial unique index allows one open entry per driver (`left_at` is null), so a driver is in at most one queue.
  - A driver's place is their order by `joined_at` among the open entries at that terminal, counting from 1.
- **Driver endpoints** (trike-only via `requireDriverApp("trike-driver")`, as in Task 1; the driver must be online, eligible and of class ctrike or etrike):
  - `GET /drivers/terminals?lat=&lon=` lists the open terminals, nearest first, each with `waitingCount` and `insideRadius`.
  - `POST /terminals/:id/queue/join`.
    - Joining needs the driver's latest location (`driver_profiles` current lat/lon, under 2 minutes old) to be inside the radius. Otherwise it returns 400 "Move inside the terminal area to join the queue."
    - It returns 409 when the driver is already queued, or has an active trip.
  - `POST /terminals/queue/leave`.
  - `GET /drivers/me/queue` returns `{ terminal, place, waitingCount, joinedAt } | null`.
- **Automatic leaving:**
  - **Going offline** (the existing availability endpoint) closes the entry with `offline`.
  - **Accepting any trip** closes it with `accepted`.
  - **Out of radius:** the location ping handler tracks the first ping outside the radius in Redis key `queue:out:<driverId>`, and clears it when a ping is back inside. A new sweeper, `startQueueSweeper()`, runs every 30 s and closes entries that have been out for 3 minutes or more (`out_of_radius`). The same sweeper also closes entries for drivers whose location is older than 5 min, on the grounds that the phone has gone silent.
  - The pure rule functions live in `lib/terminal-queue.ts` with tests: `placeInQueue`, `isInsideTerminal` (haversine ≤ radius), and `shouldDropForRadius(firstOutsideAt, now)`.
- **Dispatch** (this changes the trike matching in `lib/matching.ts` or its caller):
  - A booking whose pickup lies inside an open terminal's radius offers the trip to that terminal's queued drivers first, in queue order.
  - The same eligibility, class (`requested`) and capacity filters apply as in `pickCandidate`.
  - The offer TTL is **20 s**, a new constant `TERMINAL_OFFER_TTL_MS`. A decline or expiry moves the offer to the next queued driver, using the existing decline and rematch path. The trip remembers that it is in "terminal mode" through a nullable column on trips, `terminal_id`.
  - Once the queue is exhausted or empty, the trip falls back to today's nearest-driver matching with the normal TTL.
  - A booking outside every terminal is unchanged.
  - Cover the pure selection with tests: `pickFromQueue(queue, profiles, passengerCount, allowed, excluded)`.
- **Walk-up trips** (a passenger without the app, boarding at a terminal):
  - Table `walk_up_trips`: `id`, `driver_id`, `terminal_id` (null), `service_class`, `passenger_count` (1–6), `started_at`, `start_position`, `ended_at`, `end_position`, `distance_m` (null), `fare` numeric(10,2) (null, entered by the driver), `status` (`in_progress` | `completed` | `cancelled`).
  - `POST /drivers/walk-up-trips` takes `{ passengerCount }` and starts one. It requires the driver to be online, with no active trip and no open walk-up. If the driver is queued, it closes the entry with `walk_up`. It marks the driver unavailable for dispatch for the duration, the same way an accepted trip does.
  - `POST /drivers/walk-up-trips/:id/complete` takes `{ fare }`. It sets the end, computes the distance from the driver's location points in the window (reuse `trail-distance`), and makes the driver available again.
  - `POST /drivers/walk-up-trips/:id/cancel`.
  - Walk-ups count in earnings and in the Part 9 reports. They are a separate source with service "C-Trike/E-Trike (walk-up)". Task 18 must include them; it is executed after this part.
- **Passenger visibility:**
  - Public (authed passenger) `GET /terminals` returns the open terminals with `{ id, name, lat, lon, radiusM, waitingCount }`. It carries counts only and never driver details.
  - In the trike booking flow, the pickup defaults to the nearest open terminal when the passenger is inside its radius. The passenger can still move the pin.
  - The passenger trike map shows the terminals with a "<n> trikes waiting" label.
- **Trike Driver app (Home):**
  - When online, it shows a nearest-terminal card: name, distance, and "Join queue" (enabled only inside the radius) or "In queue · #<place> of <n>" with a Leave button. The card polls `GET /drivers/me/queue` every 15 s.
  - A "Walk-up trip" button (passenger count picker) starts a walk-up. An in-progress walk-up shows its elapsed time and a "Finish" button with a fare entry.
  - A 20 s terminal offer uses the existing incoming-request UI, with the countdown matching the server TTL.
  - E-Jeep variant: none of this.
- **Dashboard:** a "Terminals" page at `/terminals`, with nav after "Charging Stations" and icon `MapPinned`.
  - A map picker with the radius circle (reuse the station picker pattern) and an open/closed toggle.
  - A table showing name, status, waiting now and walk-ups today, plus a "Trips per terminal per day" table for the last 14 days.
  - Empty state: "No terminals yet. Add the first one."
- **OpenAPI and codegen** are updated for every endpoint above.

### Task 23: Server — terminals, queue, and automatic leaving
- [ ] Step 1: Write the tests for `lib/terminal-queue.ts`: place ordering, the inside/outside radius edge, and the 3-minute boundary.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the tables and migration (next free number), the admin CRUD, the driver queue endpoints, the auto-leave hooks in availability, accept and location, the queue sweeper, the passenger `GET /terminals`, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): trike terminals and queue".

### Task 24: Server — terminal-first dispatch and walk-up trips
- [ ] Step 1: Write the tests for `pickFromQueue` and for the walk-up state rules: you can't start a walk-up while on an active trip, and you can't complete one twice.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the dispatch change (the `trips.terminal_id` column, the 20 s TTL, rematch through the queue, then the fallback), the walk-up endpoints with the distance calculation, and walk-ups in the driver earnings endpoint. Then OpenAPI and codegen.
- [ ] Step 4: Run the api-server tests and typecheck. Expected: pass. The existing matching tests are unchanged.
- [ ] Step 5: Commit with the message "feat(api): terminal-first trike dispatch and walk-up trips".

### Task 25: Dashboard — Terminals page
- [ ] Step 1: Implement the page, nav and route. Step 2: Run the dashboard typecheck and build. Step 3: Commit with the message "feat(dashboard): terminals page".

### Task 26: Trike Driver app — queue card and walk-up trips
- [ ] Step 1: Implement in the trike Home: the terminal card, join and leave, the place number, the walk-up start and finish, and the terminal offer countdown. Step 2: Run `typecheck:libs` and the driver typecheck. Step 3: Commit with the message "feat(driver): terminal queue and walk-up trips".

### Task 27: Passenger app — terminals on the trike map
- [ ] Step 1: Implement the terminal markers with waiting counts and the default pickup at the nearest terminal. Step 2: Run `typecheck:libs` and the mobile typecheck. Step 3: Commit with the message "feat(mobile): show trike terminals and default pickup".

---

## Part 12: Environmental indicators and the sustainability report (added 2026-12-15, user: "Yes, add them", in reply to the PESTLE Environmental rows 27 and 29)

Why: the project's PESTLE analysis needs estimated carbon reductions, energy use and avoided fuel, shown on the dashboard and in periodic sustainability reports. Distance per trip and run by service class already exists. What's missing are conversion factors and the calculation.

These constraints are added for tasks 28–29:
- **Factor table `environmental_factor_sets`:**
  - Columns: `id` serial, `effective_from` date (unique), `source_note` text (required, e.g. "DOST memo …"), `created_by`, `created_at`, and `factors` jsonb.
  - Rows are versioned, so a past period is always calculated with the factors that applied then.
  - `factors` shape, where every number is nullable until the project enters it:
    - per class (`ejeep`, `ctrike`, `etrike`): `kwhPerKm`, `baselineFuel` (`gasoline` | `diesel`) and `baselineLitresPerKm`;
    - global: `fuelEmissionKgPerLitre` with keys `gasoline` and `diesel`, and `gridEmissionKgPerKwh`.
  - The seed defaults are `fuelEmissionKgPerLitre.gasoline = 2.31` and `diesel = 2.68`, labelled as standard IPCC-based values for DOST to confirm. Everything else starts as null; there is no default grid factor.
  - Endpoints:
    - `GET /admin/environment/factors` lists the sets, newest first.
    - `POST /admin/environment/factors` creates a new set and writes the audit action `environment_factors.created`. Editing an old set isn't possible; you add a new one.
    - Both are `requireRole("admin")`.
- **Calculation** (pure, `lib/environment.ts`, with tests), per class, for the km driven in a period:
  - `energyKwh = km × kwhPerKm`
  - `fuelAvoidedL = km × baselineLitresPerKm`
  - `co2AvoidedKg = fuelAvoidedL × fuelEmission[baselineFuel] − energyKwh × gridEmission`
  - Any missing factor makes the dependent outputs null, and the factor is listed in `missingFactors`. Nothing is ever silently treated as 0.
  - When a period spans factor-set changes, each day uses the set effective on that day.
  - **Km source:** completed trike trips (stored distance), completed e-jeep runs (stored distance) and completed walk-up trips (Part 11). Unmeasured items are counted and reported as `unmeasuredCount`.
- **Summary endpoint:** `GET /admin/environment/summary?from&to` (Manila days, same range rules as Part 9). It returns per-class and total `{ km, energyKwh, fuelAvoidedL, co2AvoidedKg, unmeasuredCount }`, plus `missingFactors` and the factor sets used.
- **Sustainability report:**
  - It is the fifth report in Part 9's framework, `sustainability` ("Sustainability (estimated)"), in xlsx and pdf.
  - **Sheets:**
    - "Summary": the totals, with the label "Estimated — based on the factors listed";
    - "By month": month × class rows;
    - "Factors used": every set applied, with its source note.
  - **PDF:** the totals, the monthly table, and a factors box with the sources. The wording "estimated" is on every figure.
- **Dashboard:**
  - An "Environmental factors" page at `/environment`, with nav after "Reports" and icon `Leaf`. It shows the current set, the history, and an "Add new factor set" form with per-class fields and a required source note.
  - An "Environmental impact (estimated)" card on the Analytics page for the selected range: km, kWh, fuel avoided and CO₂ avoided. If factors are missing, it says "Set the environmental factors to see estimates" and links to the page.
  - The Reports page lists the fifth report.

### Task 28: Server — environmental factors, calculation, summary and sustainability report
- [ ] Step 1: Write the tests for `lib/environment.ts`:
  - each output's formula;
  - a missing factor gives null plus a `missingFactors` entry;
  - a period spanning two factor sets;
  - a negative CO₂ result is allowed and kept, for when the grid factor is high.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the table and migration, the seed row, the endpoints, the summary, and the `sustainability` report through the Part 9 renderers. Then OpenAPI and codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): environmental factors and sustainability report".

### Task 29: Dashboard — environmental factors page and impact card
- [ ] Step 1: Implement the page, the Analytics card and the Reports entry.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): environmental factors and impact card".

---

## Part 13: Driver wellness monitoring with Garmin (added 2026-12-15, user: "also add the driver wellness check", chose "Garmin watch monitoring")

Spec (authority): `docs/superpowers/specs/2026-12-14-driver-wellness-design.md`, copied into this branch. Read it for the "Decided by the project owner" and "Builder's calls" sections, which are binding here.

Summary of the binding points:
- **No action:** monitoring only. The system never shows alerts, prompts, blocks or verdict wording. Dashboard colours are neutral.
- **Who:** e-jeep drivers only, so only the E-Jeep Driver app variant. They must opt in with consent, and can opt out, which deletes their data.
- **Feature switch:** off by default, and only a superadmin can change it. While it is off:
  - new summaries are rejected (202 ignored);
  - nothing is shown to admins or drivers;
  - consents and watch links are kept;
  - 30-day deletion keeps running.
- **Wellness access:** a separate per-account permission that a superadmin grants. It is not automatic for every admin.
- **Logging and retention:** every admin read is written to the audit log. Summaries are kept for 30 days. There are no exports in v1, so wellness data never appears in the Part 9 reports.
- **Watch:**
  - A Forerunner 55 runs a Connect IQ app.
  - A background service runs every 5 minutes and sends a summary: avg, min and max bpm and the sample count for the window.
  - Plausibility rules: 30–220 bpm, window ≤ 10 min, not in the future.
  - Only while the driver is online and consented. Missed summaries are not backed up.
  - A summary window must start at or after `shift_started_at`; one that starts before the shift is rejected as `offline`. With the watch's 15-minute offline backoff, the first summary of a shift can arrive up to about 20 minutes after going online.

Constraints for tasks 30–33:
- **Settings and permissions:**
  - A new table `system_settings` (`key` text primary key, `value` jsonb, `updated_by`, `updated_at`) with the key `wellness_monitoring_enabled`. It defaults to false when the row is absent.
  - `GET /admin/settings/wellness` is for admins with wellness access or superadmins. `PUT` is superadmin-only and writes the audit action `settings.wellness_toggled`.
  - A new column `users.can_view_wellness` (boolean, default false). Superadmins can always view.
  - `PATCH /admin/users/:id/wellness-access` (superadmin-only, audited) sets the column. Granting works on admin and superadmin accounts only; removal works on any account. Both superadmin writes use `sensitiveActionLimiter`.
  - A role change to anything but admin (`scripts/src/set-staff-role.ts`), superadmin included, clears `can_view_wellness`, audited `user.wellness_access_changed`. A later change back to admin then needs a fresh grant.
- **Shift:** `driver_profiles.shift_started_at` is set when the driver goes online and cleared when they go offline.
  - "Since last break" is the time since the last gap of at least 15 minutes with no run in status `on_route`.
  - Put this in the pure helper `lib/wellness.ts` as `drivingTimes(shiftStartedAt, runIntervals, now)`, with tests. Also put `isPlausibleSummary` there.
- **Consent:** table `wellness_consents` (`driver_id` primary key, `consented_at`, `withdrawn_at`, `consent_version`).
  - Consent text version: `WELLNESS_CONSENT_VERSION = "2026-12-15"`. The text is the spec's consent note, and it is a draft for project and DOST review.
  - `POST /drivers/me/wellness/consent` records consent.
  - `DELETE /drivers/me/wellness` withdraws consent, deletes the driver's summaries, and revokes their watch devices.
  - These are allowed for e-jeep drivers only (`requireDriverApp("ejeep-driver")` together with an ejeep class check).
- **Watch linking:** per the spec's "Linking the watch" section.
  - Table `wellness_pairings`: `id` uuid, `code` (6 characters, uppercase alphanumeric, no lookalike characters), `poll_secret_hash`, `expires_at` (+10 min), `driver_id` (null until linked), `device_id` (null), `created_at`.
  - Table `wellness_devices`: `id` uuid, `driver_id`, `token_hash` (`lib/device-auth.ts` pattern), `created_at`, `revoked_at`. One active device per driver: issuing a new one revokes the old.
  - **Flow:**
    1. The watch calls `POST /wellness/pairings` (no auth, rate-limited) and gets back `{ pairingId, code, pollSecret, expiresAt }`.
    2. The driver app calls `POST /drivers/me/wellness/link` with `{ code }`. This requires consent and links the driver.
    3. The watch polls `GET /wellness/pairings/:id`, with header `x-poll-secret`, until it receives `{ deviceToken }`. The token is returned exactly once.
- **Ingest:** `POST /wellness/summaries`, authenticated with `Authorization: Device <token>`, body `{ windowStart, windowEnd, avgBpm, minBpm, maxBpm, sampleCount }`.
  - It returns 202 `{ stored: false, reason }` when the feature is off, there is no consent, the driver is offline, or the summary isn't plausible.
  - A bad token returns 401.
  - Accepted summaries go into the table `wellness_summaries`.
- **Retention:** a daily cleanup deletes summaries older than 30 days, and expired pairings. Start it in `index.ts` like the other timers.
- **Reads:**
  - `GET /admin/wellness/drivers` returns the consented e-jeep drivers who are online now: latest summary, minutes since it arrived, the shift's summaries, and `drivingTimes`.
  - `GET /admin/wellness/drivers/:id/history` returns the last 24 h.
  - Both require wellness access and write the audit actions `wellness.viewed_list` and `wellness.viewed_driver`.
  - `GET /drivers/me/wellness` returns the driver's own status (feature on or off, consented, linked) and their last 24 h.
- **OpenAPI and codegen** cover everything except the watch-only endpoints. Those are documented too, but the generated hooks aren't used for them.
- **Privacy notice:** add a section "Driver wellness (optional, e-jeep drivers)" to `@workspace/legal-content` privacy (Part 10). Cover what is collected, why, who sees it, the 30 days, and that it is optional. Task 21 runs earlier and includes this section, so no extra version bump is needed.
- **E-Jeep Driver app:** Profile shows a "Driver wellness" row, only when the feature is on and the driver is ejeep. The screen has:
  - the consent note with "Turn on wellness sharing";
  - when consented but not linked: the steps (install MOVE Wellness on the watch, open it, type the code shown on the watch) and a code input;
  - when linked: a "Sharing" status, the last 24 h as a simple list or line, and "Turn off and delete my wellness data" behind a confirm dialog.
- **Dashboard:** a "Driver wellness" page at `/wellness`, visible only to accounts with wellness access, with nav icon `HeartPulse`.
  - **Table:** name, latest avg bpm, the min–max of the last summary, "<n> min ago" (greyed when over 15), on shift, since last break, and a small line chart.
  - Clicking a row shows the 24 h history.
  - When the feature is off, the page shows "Driver wellness monitoring is turned off."
  - A superadmin sees an on/off switch on the page, and the Users page has a "Wellness access" toggle for admin and superadmin accounts.
- **Watch app:** new folder `artifacts/wellness-watch`, a Connect IQ project in Monkey C targeting the Forerunner 55 (`fr55`). Permissions: Background, SensorHistory, Communications.
  - Screen: "MOVE Wellness", then "Sharing" / "Not linked", the pairing code while pairing, and the time the last summary was sent.
  - The background service is registered every 5 minutes. It reads the last 5 minutes of `SensorHistory` heart rate, computes avg, min, max and count, and posts them with `Communications.makeWebRequest`.
  - The API base URL comes from a build constant.
  - A README covers how to generate a developer key, build with the Connect IQ SDK, and sideload over USB.
  - **This task can't be compiled or run here**, because the SDK and watch aren't available. The implementer must say so plainly. Verification is the README plus a careful review. Device testing is a follow-up that needs the user's watch.

### Task 30: Server — wellness settings, consent, pairing, ingest, retention and reads
- [ ] Step 1: Write the tests:
  - `isPlausibleSummary`: the bpm and window edges, a future window, `min > max`;
  - `drivingTimes`: no runs, back-to-back legs, a 15-minute gap boundary;
  - the pairing code alphabet and format.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the tables and migration (next free number), the endpoints, `shift_started_at` on the availability endpoint, the cleanup timer, OpenAPI and codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): opt-in driver wellness monitoring (off by default)".

### Task 31: E-Jeep Driver app — wellness screen
- [ ] Step 1: Implement the Profile row and the screen with its consent, link, status and delete states.
- [ ] Step 2: Run `typecheck:libs` and the driver typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): wellness sharing screen".

### Task 32: Dashboard — Driver wellness page and access controls
- [ ] Step 1: Implement the page, the superadmin switch, and the Users page toggle. Use the chart library the Analytics page already uses.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): driver wellness page".

### Task 33: MOVE Wellness watch app (Connect IQ)
- [ ] Step 1: Create `artifacts/wellness-watch` with the manifest, the app, the background service and the README, so it is not part of the pnpm workspace build.
- [ ] Step 2: If the Connect IQ SDK isn't available, skip compiling and state that in the report.
- [ ] Step 3: Commit with the message "feat(watch): MOVE Wellness Connect IQ app (untested on device)".

---

## Part 14: Municipal Admin role (added 2026-12-15, user: "a new role Municipal Admin — they can only see the registered drivers to those specific municipality"; chose: driver picks municipality at sign-up; powers = view, approve and reports)

These constraints are added for tasks 34–37:
- **Municipalities** of Apayao (fixed list, code = display name): `Calanasan`, `Conner`, `Flora`, `Kabugao`, `Luna`, `Pudtol`, `Santa Marcela`.
  - Export it as `APAYAO_MUNICIPALITIES` from `lib/db/src/schema/municipalities.ts`.
  - Expose it as an OpenAPI enum `Municipality`, so the apps and the dashboard get it through codegen.
- **Data:**
  - `driver_profiles.municipality`: text, null, checked against the list.
  - `users.municipality`: text, null, checked against the list.
  - The `users` role check gains `municipal_admin`. A new check makes `municipal_admin` require a non-null `users.municipality`.
  - One migration, using the next free number.
- **Access rules:**
  - `municipal_admin` is NOT a provincial admin. `hasProvincialAdminAccess` and `canAccessAnyRole(...,"admin")` stay unchanged, so every existing `requireRole("admin")` route keeps refusing it.
  - Municipal access is opted into per route with a new middleware, `requireAdminScope()`. It allows admin, superadmin and municipal_admin, and sets `req.adminScope` to `{ kind: "province" }` or `{ kind: "municipality", municipality }`.
  - Pure helpers live in `lib/admin-scope.ts`, with tests:
    - `scopeFor(user)`;
    - `canActOnDriver(scope, driverMunicipality)`: a municipal admin can never act on a driver with a null municipality or a different one;
    - `driverScopeCondition`, for SQL filters.
- **Endpoints switched to `requireAdminScope()` and scoped** (a municipal admin sees and acts only on drivers whose `driver_profiles.municipality` equals theirs):
  - `GET /admin/drivers/applications`;
  - the admin driver list and detail endpoints that the dashboard's Drivers page uses (find them), including each driver's trips and ratings;
  - `PATCH /admin/drivers/:id/approval` (approve, reject, revoke = suspend, re-approve = reinstate). An out-of-scope target returns **404**, not 403, so a municipal admin can't probe other towns.
  - `GET /admin/reports/:report` (Part 9) and the Part 12 sustainability report are scoped too: only trips, runs, reservations, walk-ups, incidents, ratings and feedback linked to in-scope drivers, and tracker alerts for vehicles assigned to in-scope drivers. Every report shows "Municipality: <name>" under the title, and the filename includes the municipality.
  - **Everything else** stays provincial-only: users, settings, fare policy, loops, charging stations, terminals, trackers, fleet map, analytics, audit logs, wellness and service-class changes. This covers both the API and the dashboard nav.
  - Passengers' accounts are never visible to a municipal admin, except as the masked passenger ref in reports.
- **Audit:**
  - Approvals keep their existing audit rows, plus `metadata.scope`.
  - The municipal admin's driver list and detail views write `municipal_admin.viewed_drivers` and `municipal_admin.viewed_driver`.
  - Report downloads already write `report.downloaded`; add `municipality` to its metadata.
- **Driver municipality:**
  - Register (driver apps) requires `municipality`. The passenger register ignores it.
  - `PATCH /drivers/me/municipality` lets a driver set it **only while it is null**. Afterwards it returns 409 "Ask the MOVE Apayao office to change your municipality."
  - `PATCH /admin/drivers/:id/municipality` is provincial admins only and writes the audit action `driver.municipality_changed`.
- **Municipal admin accounts:** `POST /auth/admins` (superadmin) accepts `{ role: "admin" | "municipal_admin", municipality? }`. The role defaults to `admin`, and `municipal_admin` requires a municipality. The audit metadata includes both.
- **Driver apps (both variants):**
  - Sign-up gets a required "Municipality" picker with the 7 towns, labelled "Municipality where you operate".
  - Existing drivers with a null municipality see a full-screen "Choose your municipality" gate after sign-in. It sits after the wrong-app and re-consent gates, and while it is up the driver can't go online, using the `suspended` mechanism. It offers the same picker, "Save", and "Sign out".
  - Profile shows the municipality, read-only.
- **Dashboard:**
  - Login accepts `municipal_admin`. For that role, the shell nav shows only "Drivers" (with applications) and "Reports", and the header shows "Municipal admin · <municipality>". Any other route shows "You don't have access to this page."
  - Provincial admins see a Municipality column and filter on the Drivers page, plus a "Change municipality" action.
  - The superadmin's create-admin form gains a role choice (Admin / Municipal admin) and a municipality select.
  - The Reports page works the same way for municipal admins, already scoped by the server, and shows the scope line.

### Task 34: Server — municipalities, municipal_admin role, scoped driver access and approvals
- [ ] Step 1: Write the tests for `lib/admin-scope.ts`: province versus municipality scope, a null driver municipality, a different town, and a non-admin role getting no scope.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the constants, migration, middleware, scoped endpoints (404 when out of scope), the driver and admin municipality endpoints, the create-admin changes, the audit rows, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass, with existing tests unchanged.
- [ ] Step 5: Commit with the message "feat(api): municipal admin role scoped to a municipality's drivers".

### Task 35: Server — municipality-scoped reports
- [ ] Step 1: Write the tests for the scope filter applied to each report's data module, using pure row-filter helpers where the queries allow it.
- [ ] Step 2: Implement scoping in all five reports, including the header line and filename.
- [ ] Step 3: Run the api-server tests and typecheck. Expected: pass.
- [ ] Step 4: Commit with the message "feat(api): scope admin reports to a municipal admin's municipality".

### Task 36: Driver apps — municipality at sign-up and a one-time gate for existing drivers
- [ ] Step 1: Implement the sign-up picker, the gate and the Profile display in `artifacts/driver`.
- [ ] Step 2: Run `typecheck:libs` and the driver typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): choose municipality".

### Task 37: Dashboard — municipal admin experience and admin tools
- [ ] Step 1: Implement the restricted nav, route guard and header for `municipal_admin`; the Municipality column, filter and change action for provincial admins; and the create-admin role and municipality fields.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): municipal admin role".

---

## Part 15: Pre-shift self-check for drivers (added 2026-12-15, user: "also add the pre-shift self-check for drivers")

Why: before driving, a driver confirms they are fit to drive and the vehicle is safe. This applies to every driver in both apps (E-Jeep and Trike) and needs no hardware. It is separate from the opt-in Garmin monitoring in Part 13.

These constraints are added for tasks 38–40:
- **Checklist** (fixed in v1; `lib/shift-check.ts` exports `SHIFT_CHECK_ITEMS` with `id` and `label`, and the apps get the same labels through the API, so there is one source).

  Every item is answered **Yes** or **No**, and nothing is pre-selected:
  - "Fit to drive":
    - `rested`: "I slept enough and feel rested."
    - `well`: "I feel well enough to drive safely."
    - `no_alcohol`: "I have not had alcohol, or any drug or medicine that makes me drowsy, in the last 12 hours."
    - `licence`: "I have my driver's licence with me."
  - "Vehicle":
    - `brakes_lights`: "Brakes, lights and horn work."
    - `tyres`: "Tyres look OK — no flats or damage."
    - `battery`: "The battery is charged enough for my shift."
    - `no_warnings`: "No warning lights, smoke or unusual noises."
  - An optional note, up to 300 characters.
- **Data:**
  - Table `driver_shift_checks`: `id` serial, `driver_id` (FK users, cascade), `manila_date` date, `checked_at`, `answers` jsonb (`{ [itemId]: boolean }`, all items required), `passed` boolean (true only when every answer is Yes), `failed_items` text[], `note`, `app` (the X-Move-App value).
  - Index on `(manila_date, driver_id)`. Every attempt is kept.
  - The migration uses the next free number.
- **Endpoints:**
  - `GET /drivers/me/shift-check` returns `{ items, today: { passed, checkedAt, failedItems } | null }`.
  - `POST /drivers/me/shift-check` takes `{ answers, note? }`. It returns 400 when an item is missing or unknown, and 201 with the stored check.
  - Both are for drivers in both apps, so there is no variant guard.
- **Going online is enforced:**
  - When the request carries `X-Move-App` (the new apps only; old builds are unaffected, as in Task 1), the existing go-online availability endpoint returns 409 `{ error: "Complete today's pre-shift check before going online.", code: "SHIFT_CHECK_REQUIRED" }` unless the driver has a **passed** check for today's Manila date.
  - A failed check doesn't lock the driver out. They may retake it after fixing the problem (for example charging the battery). Every failed attempt stays visible to admins.
  - Going offline is never blocked.
- **Driver apps (both variants):**
  - Tapping "Go online", or opening Runs on E-Jeep before a shift, opens the check screen "Pre-shift check" when today's check isn't passed, instead of going online.
  - Items appear in the two groups with Yes/No toggles, then "Submit".
  - **If any answer is No**, the screen shows:
    - a fitness item: "Please don't drive today. Rest, and contact the MOVE Apayao office if you need help.";
    - a vehicle item: "Fix the problem before driving. You can report it in Report an issue.";
    - buttons "Retake check" and "Close". The driver stays offline.
  - **If all are Yes**, it shows "Check complete" and continues going online.
  - The 409 `SHIFT_CHECK_REQUIRED` response also opens the screen, so the server stays the source of truth.
  - Home shows a small "Today's check: done ✓" line once it has passed.
- **Dashboard:**
  - A "Shift checks" page at `/shift-checks`, with nav after "Drivers" and icon `ClipboardCheck`.
  - It has a date picker, default today in Manila.
  - The table shows each approved driver: name, class, status (Passed / Failed / Failed then passed / Not done), the time of the last check, failed items as labels, and the note.
  - Wording and colours are neutral: no "unfit" labels.
  - `GET /admin/shift-checks?date=` uses `requireAdminScope()` from Part 14, so a municipal admin sees their own town's drivers. Part 14 runs before this part, so reuse its scope helper.
- **Reports:** the Part 9 `safety` report gains a sheet "Shift checks (failed)": date, driver, failed items, note, and whether a later attempt passed. The `drivers` report gains the columns "Shift checks done" and "Failed checks".

### Task 38: Server — shift checks and the go-online rule
- [ ] Step 1: Write the tests for `lib/shift-check.ts`:
  - `evaluateCheck(answers)`: all Yes passes; any No fails and lists that item; a missing item or an unknown key is an error;
  - `hasPassedToday(checks, now)`: the Manila midnight boundary.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the table and migration, the endpoints, the go-online rule (header-gated), the admin list, the report additions, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): driver pre-shift self-check".

### Task 39: Driver apps — pre-shift check screen
- [ ] Step 1: Implement the screen, the go-online interception (both variants), the 409 handling, and the Home "done" line.
- [ ] Step 2: Run `typecheck:libs` and the driver typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): pre-shift self-check".

### Task 40: Dashboard — Shift checks page
- [ ] Step 1: Implement the page, the nav entry (visible to provincial and municipal admins) and the route.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): shift checks page".

---

## Part 16: Location-required gate (added 2026-12-15, user: "also add the location required gate")

Source: the approved service-split design, §7, "Last phase: location required", restated here.

These constraints are added for tasks 41–42:
- **Driver apps (both variants):**
  - A full-screen gate, "Turn on location", blocks the app while location permission is denied ("while using the app" is the minimum) or the phone's location services are off.
    - Body: "MOVE needs your location to show you to passengers, record your trips and keep you safe. Turn on location to continue."
  - **Buttons:**
    - "Open settings" goes to app settings (`Linking.openSettings()`) when permission is missing. When the device's location is off, it goes to the system location settings: on Android, `expo-intent-launcher` with `ACTION_LOCATION_SOURCE_SETTINGS`, installed with `npx expo install` if missing; on iOS, `Linking.openSettings()`.
    - "Try again" re-checks.
    - "Sign out".
  - **Re-checks:** the app re-checks on AppState "active" and every 30 s while the app is in the foreground.
  - **Gate order:** wrong-app, then re-consent (Part 5), then municipality (Part 14), then location. Only one gate shows at a time.
  - **If location is lost mid-shift** (detected by the re-check, or by the background task failing with a permission or services error), the driver is taken offline:
    - stop broadcasting;
    - the server availability call goes offline, which also leaves the terminal queue (Part 11);
    - clear the saved shift state;
    - show the gate.

    Reuse the `suspended` mechanism from Task 3.
  - Background location ("Allow all the time") stays as it is today: it is requested when going online. The gate itself needs only foreground permission plus services on.
  - Pure decision helper: `locationGateState({ permission, servicesEnabled })`, returning `ok`, `no_permission` or `services_off`, in `lib/location-gate.ts`.
- **Passenger app:**
  - The same gate (copy: "Turn on location to book a trike. MOVE uses it to set your pickup and show your trike arriving.") shows **only when starting a trike booking**, and inside the trike booking screens.
  - E-jeep schedules, reservations, history and the account work without location.
  - The buttons are the same, except there is "Back" instead of "Sign out".
- **No server changes.** The server already drops queue entries when location goes stale (Part 11).

### Task 41: Driver apps — location gate and taking the driver offline when location is lost
- [ ] Step 1: Implement the gate, its ordering among the other gates, the 30 s and AppState re-check, and the offline-on-loss path, including detection by the background task.
- [ ] Step 2: Run `typecheck:libs` and the driver typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): location required gate".

### Task 42: Passenger app — location gate for trike booking
- [ ] Step 1: Implement the gate in the trike booking entry point and screens. E-jeep flows are untouched.
- [ ] Step 2: Run `typecheck:libs` and the mobile typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(mobile): location required for trike booking".

---

## Part 17: Driver SOS button (added 2026-12-15, user: "also add the driver incident SOS button")

What exists today:
- `incident_reports`, with types `accident`, `flood` and `fleet_issue`, and `POST /incidents`.
- The driver trip screen has an "Emergency" button that only offers "Call 911".
- The passenger app has its own emergency button; it is unchanged.

There is no one-touch alert that reaches the office.

These constraints are added for tasks 43–45:
- **Data:**
  - `incident_reports` gains a type `sos`; there is no DB check on `type`, so only the zod enum changes.
  - New nullable columns: `fixed_loop_run_id` (FK runs, set null), `vehicle_plate` text, `last_location_at`, `acknowledged_by` (FK users, set null), `acknowledged_at`, and `cancelled_by_reporter` boolean (default false).
  - New table `incident_location_updates`: `id` bigserial, `incident_id` (FK, cascade), `captured_at`, `position` point, `accuracy_m`. It holds the live trail while an SOS is open.
  - The migration uses the next free number.
- **Driver endpoints** (any approved driver, both apps):
  - `POST /drivers/me/sos` takes `{ lat?, lon?, accuracyM?, note? }`.
    - Missing coordinates are filled from `driver_profiles` current lat/lon. If there is none, coordinates are left null, so the lat/lon columns become nullable for `sos` only (relax the not-null constraint).
    - The SOS is linked to the driver's active trip or active e-jeep run, and to the vehicle plate.
    - It is created with severity `critical` and status `open`.
    - **De-duplication:** if the driver already has an open SOS created within the last 10 minutes, the call returns that one (200) and adds a location update, rather than creating a second.
    - A new SOS returns 201.
  - `POST /drivers/me/sos/:id/location` takes `{ lat, lon, accuracyM?, capturedAt }`. It appends an update and refreshes the incident's lat/lon and `last_location_at`. It only works while the SOS is open or reviewing.
  - `POST /drivers/me/sos/:id/cancel` takes `{ note? }`. It sets the status to resolved with `cancelled_by_reporter = true`.
  - All three write audit rows: `sos.raised`, `sos.location`, which is throttled to at most 1 audit row a minute, and `sos.cancelled`.
- **Notifying people:**
  - On a new SOS, send a push (`lib/push.ts`) to every admin and superadmin with a registered device, and to municipal admins whose municipality matches the driver's (Part 14):
    - Title: "SOS from <driver name>".
    - Body: "<plate> · tap to open". It deep-links to the incident.
  - Push failures never fail the request.
- **Admin endpoints:**
  - `GET /admin/sos/active` returns open and reviewing SOS incidents, newest first, with: driver name and phone, plate, the trip or run, the latest location and its age, and `acknowledged_by`.
  - `GET /admin/sos/:id/trail` returns the updates.
  - `POST /admin/sos/:id/acknowledge` sets the status to reviewing plus `acknowledged_by`/`acknowledged_at`, and writes the audit action `sos.acknowledged`.
  - Resolving uses the existing incident PATCH.
  - These use `requireAdminScope()` from Part 14, so a municipal admin sees their own town's drivers. Part 14 runs earlier.
- **Driver apps (both variants):**
  - **Where the button is:** a red "SOS" button is always reachable while signed in. It sits on Home (Trike) and Runs (E-Jeep), on the trip and run screens, and on the location gate and pre-shift check screens.
  - The trip screen's current "Emergency" button opens the same SOS flow.
  - **Trigger:** press and **hold for 3 seconds**, with a progress ring and haptics, so pocket taps can't set it off. Letting go early cancels it.
  - **After triggering**, a full-screen "SOS sent" screen appears:
    - "The MOVE Apayao office has been alerted with your location."
    - Buttons: "Call 911" (`tel:911`), "Call MOVE office" (shown only if `EXPO_PUBLIC_SUPPORT_PHONE` is set), and "I'm safe — cancel SOS", which asks for confirmation.
  - **Live location:** while the SOS is open, the app sends its location to `/sos/:id/location` every 30 s. This uses foreground and background, reusing the location task, and runs even if the driver is offline for dispatch.
  - **No signal:**
    - The SOS request is retried every 15 s until it is accepted.
    - The screen says "No signal — still trying. Call 911 if you can."
    - If `EXPO_PUBLIC_SUPPORT_PHONE` is set, a "Send SMS instead" button opens `sms:` to that number with the text: "MOVE SOS: <driver name>, <plate>, at https://maps.google.com/?q=<lat>,<lon>".
  - The SOS state is persisted, so reopening the app returns to the "SOS sent" screen until it is cancelled or resolved. The app polls `GET /drivers/me/sos/active` every 30 s to learn when the office resolves it.
- **Dashboard:**
  - A global SOS banner appears on every page when there is any open SOS: red, "SOS: <driver> · <plate> · <n> min ago", with Open and Acknowledge buttons.
  - The banner polls every 10 s. It plays a short sound when a new SOS appears, using the Web Audio API; if the browser blocks sound, it says "Click anywhere to enable SOS sound". It also flashes the browser tab title.
  - The incident detail for an SOS shows a map with the trail, the latest location and its age, a call link for the driver's phone, and Acknowledge and Resolve.
  - The Incidents page can filter by type, including "SOS".
- **Reports:** the Part 9 `safety` report already includes incidents. Add the SOS-specific columns there: acknowledged-by, time to acknowledge, and cancelled by the driver.

### Task 43: Server — SOS endpoints, location trail and push to admins
- [ ] Step 1: Write the tests for the pure helpers in `lib/sos.ts`:
  - `shouldReuseOpenSos(existing, now)` (the 10-minute window);
  - `sosPushRecipients(admins, driverMunicipality)` (provincial admins always, plus municipal admins for the same town);
  - the audit throttle.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the migration, the endpoints, the push, the safety-report columns, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): driver SOS alerts with live location".

### Task 44: Driver apps — SOS button and SOS screen
- [ ] Step 1: Implement the hold-to-send button, the SOS screen, the persisted state, the live location sends, the retry and SMS fallback, and the trip "Emergency" redirect.
- [ ] Step 2: Run `typecheck:libs` and the driver typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): SOS button".

### Task 45: Dashboard — SOS banner, sound and SOS incident view
- [ ] Step 1: Implement the global banner with polling, sound and title flash; the SOS incident detail with the trail map; and the type filter.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): SOS alerts".

---

## Part 18: Driver earnings breakdown (added 2026-12-15, user: "also add the driver earnings breakdown")

**Today:** the Trike app's Earnings tab shows 30 days of daily totals (`GET /analytics/earnings`: trip count, total and average fare per day). Fares are cash. `trips.fare_amount` is computed from the trip's fare policy as `max(minimum, base + km × perKm + extraPassengers × extraPassenger)`. E-jeep reservations have **no fare** stored, and there is no commission, boundary or platform fee anywhere.

**Scope:**
- Show where each trike peso came from, and add week, month and custom periods.
- E-jeep drivers get a work summary: runs, km and passengers. It shows no pesos, because no e-jeep fare exists.
- Nothing invented: no commission, fees, payouts or wallet.

Constraints for tasks 46–48:
- **Pure breakdown:** `lib/earnings.ts` exports `fareBreakdown(trip, policy)`.
  - Return shape: `{ base, distance, extraPassengers, minimumTopUp, total }`.
  - `minimumTopUp` = `max(0, minimum − (base + distance + extra))`.
  - The parts must add up to `trip.fare_amount`. If they differ by more than ₱0.01, because the policy changed or the fare was entered by hand, return `{ ..., unexplained: fare − sum }`. Never silently rescale.
  - It uses the trip's own `fare_policy_id` policy row. If the trip has none, everything goes into `unexplained`.
  - Amounts are pesos, rounded to 2 decimals only for display.
- **`GET /drivers/me/earnings?period=today|week|month|custom&from&to`** (days in Manila; a week runs Monday to Sunday). It returns:
  - `{ period: { from, to }, totals: { trips, fare, base, distance, extraPassengers, minimumTopUp, unexplained, km, passengers, onlineMinutes }, byDay: [{ date, trips, fare, km }], trips: [{ id, completedAt, pickupLabel, dropoffLabel, km, passengers, fare, breakdown }] }`, newest first, at most 200 trips.
  - `onlineMinutes` is summed from the driver's availability sessions if they are recorded. If they aren't, it returns null and the app hides the field: don't add tracking just for this.
  - Cancelled trips are excluded. Fares are shown as "cash collected".
  - It is for Trike drivers in both trike classes.
- **`GET /drivers/me/work-summary?period=...`** (E-Jeep app): `{ runs, km, passengers (completed reservations + walk-on counts if stored), activeMinutes, byDay }`.
- **Admin view:** `GET /admin/drivers/:id/earnings` returns the same response. It uses `requireAdminScope()` from Part 14, so a municipal admin sees only their own town's drivers. The dashboard driver detail gets an "Earnings" tab with the period picker, the totals and the trips list.
- **Trike app Earnings tab:**
  - Period chips: Today / This week / This month / Custom. Custom uses a date-range picker and is limited to 92 days.
  - A big total ("Cash collected").
  - A stacked bar or simple rows: Base fare, Distance, Extra passengers, Minimum fare top-up, and "Other" (only if `unexplained` ≠ 0).
  - Stats: trips, km and passengers, plus "hours online" when available.
  - The daily list, then the trip list. Tapping a trip shows its breakdown lines.
  - Footnote: "Fares are paid in cash to you. MOVE Apayao does not take a cut." This must be confirmed by the project; flag it in the report and the ledger.
  - It keeps working offline from the persisted cache (Part 7). Add the query key to the allowlist.
- **E-Jeep app:**
  - A "My work" card on Runs, or in Profile, showing the work summary with the same period chips.
  - Don't add an Earnings tab; the E-Jeep tabs stay as they are.
- **The old `/analytics/earnings` stays** for older app builds.

### Task 46: Server — earnings breakdown and work summary endpoints
- [ ] Step 1: Write the tests for `fareBreakdown`:
  - a normal trip;
  - a trip that hits the minimum;
  - extra passengers;
  - a mismatch giving `unexplained`;
  - a missing policy;
  - the period helper's Manila week and month bounds.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the endpoints, the admin variant, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): driver earnings breakdown".

### Task 47: Driver apps — Trike earnings breakdown and E-Jeep work summary
- [ ] Step 1: Implement the screens above, plus the cache allowlist entry.
- [ ] Step 2: Run `typecheck:libs` and the driver typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): earnings breakdown".

### Task 48: Dashboard — driver earnings tab
- [ ] Step 1: Implement the Earnings tab on the driver detail.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): driver earnings tab".

---

## Part 19: Driver trip history export (added 2026-12-15, user: "also add the driver trip history export")

Why: drivers need their own records, such as proof of income for loans or their association, or for their own bookkeeping. This applies to both apps and covers the driver's own data only.

Constraints for tasks 49–50:
- **Server:** `GET /drivers/me/trips/export?from&to&format=pdf|xlsx`
  - Dates are Manila days. The range is at most 366 days. `from` must not be in the future.
  - It reuses the Part 9 report builders (exceljs / pdfkit helpers) and Part 18's `fareBreakdown`.
  - Trike drivers get one row per completed trip:
    - date and time completed, pickup and dropoff labels, km, passengers, fare (cash), base, distance, extra passengers and minimum top-up;
    - their rating of that trip, if any;
    - **no passenger name, phone or id.**
  - E-Jeep drivers get one row per completed run: date, loop name, start and end time, km, and passengers (completed reservations).
  - **Header:** "MOVE Apayao — Trip history", the driver's full name, plate, period, and generated-at time (Manila).
  - **Footer totals:** trips or runs, km, passengers, and fare total (trike only).
  - **PDF wording:** the footer of every PDF says "Generated from MOVE Apayao records. Fares are recorded as collected in cash." This is not an official receipt; don't style it as an official document or add seals.
  - **Response:** `Content-Disposition` with filename `move-trips-<yyyymmdd>-<yyyymmdd>.<ext>`. A period with no trips still returns a file showing "No trips in this period".
  - **Limits and audit:** rate limit of 10 exports per hour per driver, and the audit action `driver.trips_exported` with period and format.
- **Driver apps (both variants):**
  - The Trips screen (Trike) and the My work card (E-Jeep) get an "Export" button. It opens a sheet with a period (This month / Last month / This year / Custom, limited to 366 days), a format (PDF / Excel) and "Download".
  - The file is downloaded with the auth header into the cache directory (`expo-file-system`), then opened in the OS share sheet (`expo-sharing`). Install each with `npx expo install` if missing.
  - Errors: if offline, show "You're offline. Connect to download your trip history." A 429 shows "Too many downloads. Try again later."
- **Dashboard:** none. Admins already have the Part 9 reports. The admin driver Earnings tab (Part 18) gets an "Export this driver's trips" button that calls `GET /admin/drivers/:id/trips/export`, which returns the same file. It uses `requireAdminScope()`, so municipal admins get their own town only. It is audited.

### Task 49: Server — trip history export
- [ ] Step 1: Write the tests for the pure row builders: trike rows include no passenger identifiers; the totals; the empty period; the 366-day range check.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement both endpoints, the rate limit, the audit, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): driver trip history export".

### Task 50: Driver apps and dashboard — export button
- [ ] Step 1: Implement the driver export sheet with download and share (both variants), and the dashboard button.
- [ ] Step 2: Run `typecheck:libs`, the driver typecheck, and the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(driver): export trip history".

---

## Part 20: Passenger trip receipts (added 2026-12-15, user: "also add the passenger trip receipts")

Why: passengers want a record of a ride and what they paid, to keep, share or show for reimbursement.

**Facts:**
- Fares are paid in cash, and the app does not record that the passenger paid.
- The fare and its parts come from the trip's fare policy, using `fareBreakdown` from Part 18.
- E-jeep reservations have no fare.

So a receipt is a **trip receipt / ride record**, not an official receipt (OR) or BIR document. It must say so.

These constraints are added for tasks 51–52:
- **Server:**
  - `GET /trips/:id/receipt?format=json|pdf`, for the passenger who owns the trip only (404 otherwise; admins use the existing admin views). It covers completed trips only; any other status returns 409.
  - `GET /fixed-loop/reservations/:id/receipt?format=json|pdf`, for the reservation owner, completed reservations only.
  - **Receipt number:** `MA-T-<tripId padded to 6>`, or `MA-E-<reservationId padded to 6>` for e-jeep. It is deterministic, so no new table is needed.
  - **Trike content:**
    - receipt number;
    - date and time of pickup and drop-off, in Manila time;
    - pickup and drop-off labels;
    - distance in km (the measured `distance_km`; if it is missing, show "—");
    - passengers;
    - the driver's first name plus last initial, the plate and the vehicle class;
    - the fare lines (Base fare, Distance, Extra passengers, Minimum fare top-up, and Other if unexplained ≠ 0), then **Total fare (cash)**.
  - **E-jeep content:** receipt number, loop name, boarding stop and drop-off stop, run date and times, driver and unit, and "Fare: none recorded".
  - **Footer** on both: "This is a trip receipt from MOVE Apayao, not an official receipt. Fare paid in cash to the driver."
  - **PDF:** A6-ish portrait, built with pdfkit and reusing the Part 9 helpers. Its filename is `move-receipt-<number>.pdf`. It shows no passenger phone or email; the passenger's name is shown.
  - Each PDF generation writes the audit action `receipt.generated`. Rate limit: 30 per hour per user.
- **Passenger app:**
  - The trip detail and history items for completed trips get a **"Receipt"** button. It opens a receipt screen that renders the JSON nicely and has "Share PDF". Share downloads the file with the auth header to the cache directory (`expo-file-system`) and opens the share sheet (`expo-sharing`), installed with `npx expo install` if missing.
  - The trip-complete screen shows "View receipt".
  - **Offline:** the receipt JSON query is added to the persisted cache allowlist (Part 7), so receipts already opened still show offline. Share PDF while offline shows "You're offline. Connect to share the PDF receipt."
- **Email receipt:** `POST /trips/:id/receipt/email` and `POST /fixed-loop/reservations/:id/receipt/email` (owner only, completed only) send the PDF as an attachment to the passenger account's own email address, through the existing `lib/mailer.ts` (add `sendTripReceiptEmail`). The address is never taken from the request body. When `isMailConfigured()` is false, these return 503 `{ error: "Email is not available right now." }`. They share the 30 per hour receipt rate limit and are audited as `receipt.emailed`. The receipt screen gets an "Email to me" button that shows the masked address (for example `ju***@gmail.com`) in its confirmation toast.

### Task 51: Server — trip and reservation receipts
- [ ] Step 1: Write the tests for the pure `buildTripReceipt` and `buildReservationReceipt`:
  - receipt number format;
  - the driver name shortening;
  - fare lines that add up to the total;
  - the unexplained line;
  - missing distance;
  - no passenger contact fields.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the endpoints, the PDF, the email endpoints, the audit and rate limit, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): passenger trip receipts".

### Task 52: Passenger app — receipt screen and share
- [ ] Step 1: Implement the Receipt buttons, the receipt screen, the PDF share, and the cache allowlist entry.
- [ ] Step 2: Run `typecheck:libs` and the mobile typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(mobile): trip receipts".

---

## Part 21: Passenger trip sharing (added 2026-12-15, user: "also add the passenger trip sharing")

Why: a passenger riding a trike can send a family member or friend a link to follow the ride live. It's a safety feature: the person following needs no app and no account.

These constraints are added for tasks 53–55:
- **Scope:** trike trips only (on-demand, both trike classes). E-jeep runs follow a fixed loop and already have a live view, so they are not in v1.
- **Share tokens:**
  - Table `trip_share_links`:
    - `id` uuid; `trip_id` (FK, cascade); `created_by` (passenger);
    - `token_hash` (store only the SHA-256 of a 32-byte random token, base64url);
    - `created_at`; `expires_at`; `revoked_at`; `view_count`; `last_viewed_at`.
  - The migration uses the next free number.
  - **`POST /trips/:id/share`:**
    - Only the trip's own passenger may call it, and only while the trip status is matched, accepted, arrived or in_progress. Otherwise it returns 409 "You can share a trip once a driver is on the way."
    - It returns `{ url, expiresAt }`.
    - Calling it again for the same trip returns a fresh token and revokes the previous one, so there is one live link per trip.
    - Rate limit: 10 per hour.
    - Audit: `trip.share_created`.
  - **`DELETE /trips/:id/share`** revokes the link (audit `trip.share_revoked`).
  - **Expiry:** the link stops working 30 minutes after the trip is completed or cancelled. The hard cap is 6 hours after creation.
- **Public read:** `GET /public/trip-share/:token`, with no auth.
  - **Rate limit:** 120 requests a minute per IP and token. Unknown, expired or revoked tokens return 404 `{ error: "This trip link has ended." }`, with the same response for all three.
  - **It returns ONLY:**
    - `status` (in plain words);
    - the passenger's first name;
    - the driver's first name plus last initial, the vehicle class and the plate;
    - pickup and drop-off labels and coordinates;
    - the vehicle's latest position (lat/lon/heading) and its age in seconds — but **only** while the status is accepted, arrived or in_progress;
    - ETA if the trip already computes one;
    - `updatedAt`.
  - **It never returns:** any phone number, email, id, fare, rating, the driver's photo, or the position after the trip ends.
  - `view_count` and `last_viewed_at` are updated, throttled to once a minute.
  - CORS is allowed only from the landing site origin (env `PUBLIC_SITE_ORIGIN`), with `Cache-Control: no-store`.
- **Public page:** on the website (`artifacts/landing`).
  - The route is `/t/<token>` in `App.tsx`'s pathname switch. It uses the existing `@vis.gl/react-google-maps` with the landing site's existing browser Maps key setup; check how `.env` keys are wired and don't read env files.
  - The page polls every 10 s, and stops when the trip ends.
  - **It shows:**
    - "<Passenger first name> is riding with MOVE Apayao";
    - a status line ("Driver on the way", "Driver has arrived", "On the trip", "Trip completed", "Trip cancelled");
    - the driver, class and plate;
    - the map with pickup, drop-off and the vehicle marker;
    - "Updated <n> s ago";
    - and, if the position is more than 2 minutes old, "Location may be delayed — weak signal on the road."
  - **Emergency:** the page has a visible "Emergency? Call 911" (`tel:911`) link.
  - **When the link has ended:** the page shows "This trip link has ended."
  - `<meta name="robots" content="noindex">`, and the token never appears in analytics.
  - In the deployed site, `/t/*` must serve `index.html`. Check the landing hosting config (the SPA fallback that `/terms` already relies on). If none is found, note it in the report as a deploy step.
- **Passenger app:**
  - The trip tracking screen (`trip/[id]/track.tsx`) gets a "Share trip" button. It calls create, then opens the OS share sheet (`Share.share` from react-native) with the message: "Follow my MOVE Apayao trike ride live: <url>".
  - When a link is active, it shows "Sharing with a link · Stop sharing".
  - It is not offered for e-jeep reservations.
  - Copy on first use: "Anyone with this link can see your trike's location until 30 minutes after your trip ends."
- **Privacy notice:** add a short "Trip sharing" paragraph to the privacy content (`@workspace/legal-content`, Part 10). Task 21 runs first, so do it here without a version bump. Note that a privacy notice change doesn't require re-consent.

### Task 53: Server — share links and the public trip status
- [ ] Step 1: Write the tests for the pure helpers:
  - `shareExpiry(trip, createdAt)`, covering the 30-minute after-end rule and the 6-hour cap;
  - `publicTripView(trip, driver, position)`: no contact fields; position only in active statuses;
  - token hashing and lookup.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the table and migration, the endpoints, the rate limits, CORS, the audit, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): passenger trip share links".

### Task 54: Website — public live trip page
- [ ] Step 1: Implement `/t/<token>` in `artifacts/landing`.
- [ ] Step 2: Run the landing typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(landing): live trip share page".

### Task 55: Passenger app — Share trip button and privacy paragraph
- [ ] Step 1: Implement the button, the active and stop states, the first-use note, and the privacy paragraph.
- [ ] Step 2: Run `typecheck:libs` and the mobile typecheck. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(mobile): share trip link".

---

## Part 22: Race-condition and logic hardening (added 2026-12-15, user: "we need to carefully plan the race conditions, logics, and others")

Source: `docs/superpowers/plans/2026-12-15-race-and-logic-review.md`, which holds 57 items (11 High) with exact interleavings, rules and tests. **That file's "Cross-cutting rules" section (rules 1–25) is binding on every remaining task.** Where this Part, or that review, conflicts with an earlier Part, this Part wins.

**User and controller rulings (2026-12-15):**
- **Terminal queues (overrides Part 11 "both share one queue"):** each terminal keeps **separate lines per class**: `etrike`, LGU-run, and `ctrike`, private TODA units.
  - A terminal passenger who asked for a class goes to that line.
  - A passenger with no class preference goes to the line whose head driver has waited longest.
  - `trike_terminal_queue` keys positions by `(terminal_id, service_class)`.
- **E-trikes:** the user said they "will be left for now since the e-trikes will be managed by LGU" (for the LGU's own purposes). The e-trike line is built, but its queue rules stay at the defaults below until the LGU decides. Each class's line reads its settings from one constant map `QUEUE_RULES[serviceClass]` in `lib/terminal-queue.ts`, so the LGU's choice is a one-line change.
- **Missed or declined offer (both lines, default; C11):** the driver keeps their place, and the trip goes to the next driver, excluded for that trip only. After **3 consecutive unanswered (expired) offers** they leave the line with `leave_reason = 'offer_timeout'`. Declines don't count toward the 3.
- **Ordinary bookings and queued drivers (C12; user: "treat them like anyone"):** nearest-driver matching for bookings away from a terminal may claim a queued driver exactly like any other driver. If such a trip is accepted, that driver leaves the queue with `leave_reason = 'trip'`.
- **SOS (A8):** an open or reviewing SOS is **always reused, at any age.** The 10-minute window only governs re-raising after one was resolved. There is one open SOS per driver, enforced by a partial unique index, and the client sends a `sosRequestId`.
- **Trip sharing (C1; overrides Part 21 "matched"):** sharing is allowed only from `accepted`: `SHAREABLE = [accepted, arrived, in_progress]`.
- **Fare rounding (C7):** `lib/fare.ts` is the single fare function. The breakdown shows a separate **"Rounding"** line (±₱0.50), hidden when it is 0. "Other" appears only for a real mismatch.
- **Environmental factor sets (C14):** `effective_from` must be today (Manila) or later, unless `correction: true` is sent together with a `source_note`. Corrections are audited.
- **Legal versions (C13):** re-consent compares `stored < bundled`, and the server keeps `GREATEST(existing, submitted)`.

**Ownership:** every review item goes into the task named in the review's "Owner" lines (see the review's "Suggested plan wiring"). When dispatching task N, the controller lists the review IDs owned by N. The implementer reads those sections in the review file, implements the rule, and adds the named tests in Step 1. Items marked "final fix wave" go into the final review's fix wave. Items B4, B7 and B8 (originally Task 15) move to Task 56.

### Task 56: Hardening — refresh-token grace, keeping device data on forced sign-out, sweeper locks, Manila time, local-first go-offline
This runs **next**, before Task 11, because D1 affects every driver in production today.
- **D1 (refresh grace):** add a pure `classifyRefresh({ revokedAt, replacedBy }, now, graceMs = 60_000) → 'rotate' | 'grace_reissue' | 'replay'` in `lib/tokens.ts`.
  - On a grace reissue: revoke the successor, issue a fresh pair, and log it. Don't revoke all sessions, and don't call `takeAccountOutOfDriverPool`.
  - Replays outside the grace window keep today's behaviour.
  - **Client (driver):** an involuntary sign-out (refresh 401) no longer clears the owner-tagged location queue. An explicit user sign-out still clears it. This matches cross-cutting rule 18.
- **A18 / D7 (sweeper locks):**
  - Add `lib/sweeper-lock.ts` with `runExclusive(name, fn)`, using `pg_try_advisory_xact_lock(hashtext(name))` inside a transaction, plus a pure name→key test.
  - Wrap every existing timer in `index.ts` (the trip sweeper and the others) in it.
- **C6 (Manila time):** add `lib/manila-time.ts`, with `manilaDate(d)`, `manilaDayRange(date)`, `manilaWeekRange(date)` (Monday–Sunday), `manilaMonthRange(date)` and the SQL fragment helpers.
  - Switch existing duplicates to use it. The review lists where they are; examples are analytics and the reporting range.
  - Tests cover the 16:00Z boundary, Monday weeks and month ends.
- **B4 (local-first go-offline):** in the driver app, going offline stops broadcasting locally at once. The availability=false call is retried in the background until it succeeds, using the same single-flight pattern. Going offline is never blocked by lack of signal.
- **B8 (offline cold start):** the driver app no longer routes to login when the startup token refresh fails for **network** reasons and a stored session exists. It stays signed in, shows the offline banner, and retries the refresh on reconnect. Shift restore still waits for a fresh profile, as in Task 15.
- **B7 (persisted cache):** confirm Task 15's allowlist meets cross-cutting rule 16. Add queue, SOS, shift-check, walk-up and offer keys to the deny list ahead of time.

**Steps:**
- [ ] Step 1: Write the pure tests named above: `classifyRefresh`, sweeper lock key, Manila time helpers, and the driver go-offline retry helper.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement.
- [ ] Step 4: Run the api-server tests, the driver tests, `typecheck:libs`, and the api-server and driver typechecks. Expected: pass.
- [ ] Step 5: Commit with the message "fix: refresh-token grace, sweeper locks, Manila time, local-first go-offline".

---

## Part 23: Trip cancellation reasons for passengers, with the driver side considered (added 2026-12-15, user: "also add the passenger trip cancellation reasons (but we need to consider driver here)")

**Today** (`routes/trips.ts:1000-1085`):
- `POST /trips/:id/cancel` takes one reason enum that mixes passenger and driver reasons (`changed_mind`, …, `driver_emergency`, `other`) plus details. It is allowed from requested, matched, accepted or arrived, and stores `cancel_reason_code`, `cancel_details` and `cancelled_by`.
- The passenger app shows a reason list. The driver app has no cancel flow after accepting; its only options are decline (offer stage) and "Emergency".
- Both sides get the same push, "The booking was cancelled before pickup."
- E-jeep reservation cancel takes no reason.

**What "consider the driver" means here:**
1. Drivers get their own reasons, including a fair **passenger no-show** path.
2. A passenger's reason that blames the driver is never taken as proof. It is recorded as the passenger's statement, not as a driver fault.
3. Drivers are told why a trip was cancelled, in neutral wording.
4. Cancellation counts are split by **who cancelled and why**, so drivers aren't marked down for passenger-side cancellations.
5. There are no automatic penalties or bans for either side in v1. The dashboard shows patterns and admins decide.

These constraints are added for tasks 57–59:
- **Reason sets.** Create `lib/cancel-reasons.ts`, the single source, exported to apps through an OpenAPI enum per actor.
  - **Passenger reasons**, by stage:
    - Before a driver accepts (requested or matched): `changed_mind`, `wrong_pickup`, `found_other_ride`, `waited_too_long_for_match`, `other`.
    - After accept (accepted or arrived): `changed_mind`, `wrong_pickup`, `found_other_ride`, `driver_taking_too_long`, `driver_not_moving`, `cannot_contact_driver`, `driver_asked_to_cancel`, `safety_concern`, `other`.
    - `other` requires details of 5–300 characters.
  - **Driver reasons** (accepted or arrived only; new driver cancel flow):
    - `passenger_no_show`, restricted (see below);
    - `passenger_asked_to_cancel`;
    - `cannot_reach_pickup` (road, flood or unsafe);
    - `vehicle_problem`;
    - `unsafe_passenger`;
    - `wrong_pickup_location`;
    - `driver_emergency`;
    - `other`, which requires details.
  - The existing legacy codes stay valid on input for old app builds and are mapped: `driver_emergency` sent by a passenger is stored as `other`. They are stored unchanged in `cancel_reason_code`.
- **Who may cancel, and when** (conditional `UPDATE … WHERE status IN (...) RETURNING`, per cross-cutting rule 1):
  - Passengers: requested, matched, accepted or arrived.
  - Drivers: accepted or arrived.
  - Nobody cancels from `in_progress` in the app. A started trip ends with "Complete" or through an admin.
  - Admins: any non-final status, with a reason `admin_*` and details.
  - The server validates that the reason belongs to the caller's actor set and stage, returning 400 otherwise.
  - The same-actor replay of an already cancelled trip returns 200, per rule 1.
  - A cancel racing accept, arrive or start is settled by the conditional update. The loser gets 409 "This trip already changed — refresh", never a silent success.
- **New columns:** add `cancelled_by_role` (`passenger` | `driver` | `admin` | `system`) and `cancel_stage` (the status at the time of the cancel) to `trips`. The existing sweeper timeouts write `system` with the reason `no_driver_found` or `offer_timeouts_exhausted`. The migration backfills `cancelled_by_role` from `cancelled_by` joined to the users' role.
- **Passenger no-show (driver fairness):**
  - `passenger_no_show` is allowed only when the trip is `arrived`, AND at least **5 minutes** have passed since `arrived_at` (server time), AND the driver's latest location (fresh per `lib/freshness.ts`) is within **150 m** of the pickup.
  - Otherwise the call returns 409 with the remaining wait, so the app can show a countdown.
  - Use a pure `canCancelAsNoShow(trip, driverPos, now)` with tests.
  - **App flow:** the driver app's arrived screen shows "Passenger not here?", disabled with a countdown until 5:00. It first offers "Call passenger" if a contact path exists, then "Cancel — passenger didn't show".
  - The passenger is notified: "Your driver waited 5 minutes at the pickup and cancelled the trip."
- **Notifications:** push copy is chosen by the actor and the reason, from a table in `lib/cancel-reasons.ts`, and is neutral. The other party sees a short reason label, never the free-text details.
  - The driver sees "The passenger cancelled — changed their mind" or "— found another ride". Driver-blaming reasons show as "The passenger cancelled the trip", without the blame.
  - The passenger sees "Your driver cancelled — vehicle problem". `unsafe_passenger` shows only "Your driver cancelled the trip".
- **Driver availability after a cancel:** the driver is marked available again, via `markDriverAvailable` (or `startDriverShift` / `endDriverShift` per rule 12) inside the transaction lock. The exception is `vehicle_problem` or `driver_emergency`, which take the driver **offline** with a toast "You're offline. Go online when you're ready." `unsafe_passenger` and `safety_concern` also create an `incident_reports` row of type `safety_report` (severity `high`) linked to the trip, so the office reviews it.
- **E-jeep reservations:**
  - The passenger cancel takes the optional reason `changed_mind | schedule_changed | found_other_ride | other`.
  - Stored as the new `fixed_loop_reservations.cancel_reason_code` and `cancel_details`, and shown on the run manifest.
  - The e-jeep driver doesn't act on it.
- **Ratings:** a cancelled trip is never rated, which is consistent with Part 3.
- **Dashboard:**
  - Trips list filter: cancelled by passenger / driver / system, and by reason.
  - Driver detail gets a "Cancellations" card: driver-initiated count and rate over 30 days, broken down by reason. Passenger-initiated cancels on that driver's trips are shown **separately**, labelled "Passenger cancellations (not counted against the driver)".
  - A passenger account view shows the passenger's own cancel count over 30 days.
  - No automatic flags or penalties in v1.
- **Reports:** the Part 9 `trips` report gains `cancelled_by_role`, `cancel_stage` and reason columns. The `drivers` report gains the columns "Driver cancellations", "Driver cancel rate", "Passenger no-shows" and "Passenger cancellations on their trips".
- **Earnings and receipts:** cancelled trips are excluded, as already stated in Parts 18 and 20. There is no cancellation fee, because fares are cash only and no fee exists.

### Task 57: Server — reason sets, the driver cancel path, no-show rule and cancel metadata
- [ ] Step 1: Write the tests:
  - reason-set validation by actor and stage;
  - legacy code mapping;
  - `canCancelAsNoShow` at 4:59 and 5:00, at 149 m and 151 m, with a stale location;
  - notification copy that never leaks details or blame;
  - a backfill-mapping pure helper.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the migration, the cancel endpoint changes (actor-aware, still conditional), system cancels in the sweeper, the safety-report incident, the e-jeep reservation reason, the report columns, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): actor-aware trip cancellation reasons and passenger no-show".

### Task 58: Passenger and driver apps — reason pickers and the no-show flow
- [ ] Step 1: Implement:
  - **Passenger:** the stage-aware reason list, and required details for "Other". The e-jeep cancel shows the optional reason.
  - **Driver (Trike):** "Cancel trip" on accepted and arrived, with the driver reasons; the arrived-screen no-show countdown; the handling of the offline-on-vehicle-problem path; neutral cancel notices.
  - Both buttons are disabled while pending (rule 7) and send a `clientRequestId` (rule 6).
- [ ] Step 2: Run `typecheck:libs`, then the mobile and driver typechecks. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(apps): cancellation reasons and passenger no-show".

### Task 59: Dashboard — cancellation filters and driver cancellation card
- [ ] Step 1: Implement the trips filters, the driver Cancellations card with the passenger-side split, and the passenger count.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): cancellation insights".

---

## Part 24: Street-level maps, road-snapped distance (OSRM) and precise geolocation (added 2026-12-15, user: "the maps should be street level, so we can measure the most accurate distance right and geolocating the driver or passenger"; chose: our own OSRM server; fare stays the quoted road route)

**Today:**
- The fare quote already uses Google Routes road distance. That is `trips.distance_km` with source `google_routes`, and there is a labelled `haversine_fallback` that booking rejects.
- Travelled distance (`trips.travelled_km` / `travelled_km_source`, and the e-jeep run `distance_km`) is the sum of straight lines between 5 s GPS points, filtered by accuracy (≤ 50 m), speed (≤ 80 km/h) and a 10 m jitter floor (`lib/trail-distance.ts`). It cuts corners on winding roads, and GPS drift can add phantom distance.
- The passenger app locates the passenger with `Accuracy.Balanced`, which can be off by about 100 m.
- The tightest map zoom shows about 1 km across (`USER_ZOOM_DELTA = 0.01`).

**Decisions:**
- The **fare stays the quoted road route** (user). This keeps cross-cutting rule 20: `distance_km` = the fare route, `travelled_km` = the measured distance.
- **Measured distance becomes road-snapped** using a self-hosted **OSRM** `match` service on OpenStreetMap (user). Our earlier coverage check found about 400 km of mapped roads around each of Pudtol and Luna, so the road geometry is good enough for matching.
- The existing GPS method stays as the fallback.

These constraints are added for tasks 60–63:
- **OSRM service (infra):**
  - Add `infra/osrm/` containing:
    - `prepare.sh`: download the Geofabrik Philippines extract, `osmium extract` it to the bounding box of Apayao plus a 15 km buffer, then `osrm-extract` with the car profile, `osrm-partition` and `osrm-customize` (MLD);
    - a README;
    - a compose service `osrm` in `compose.production.yml`: image `ghcr.io/project-osrm/osrm-backend` pinned by tag; `osrm-routed --algorithm mld --max-matching-size 500`; on the **private** network only, never public; memory limit 1 GB; healthcheck.
  - The clipped extract is small: tens of MB, so tens to a few hundred MB of RAM.
  - A monthly refresh is documented as a manual re-run of `prepare.sh`.
  - **Deploying it to the VPS is a separate step that needs the user's go-ahead.** It includes the server-side download of the OSM extract. Nothing in this Part runs against the VPS.
- **Server — road matching:**
  - `lib/road-match.ts` exports `matchTrail(points) → { distanceKm, source: 'osrm_match' | 'osrm_partial' | ..., confidence, matchedPolyline }`.
  - **Request:** call `${OSRM_URL}/match/v1/driving/{coords}` with:
    - `timestamps` from `capturedAt` (after the skew correction from C5 where it is available);
    - `radiuses` = `clamp(accuracyM, 5, 50)`;
    - `gaps=split`, `tidy=true`, `overview=full`, `geometries=polyline6`, `annotations=distance`.
  - **Chunking:** points are chunked at 500, with a 1-point overlap between chunks. Use the same filtering as `computeTrailDistance` first: drop mocked fixes, accuracy > 50 m and speed > 80 km/h.
  - **Result:** the sum of the matchings' `distance`.
    - If the confidence-weighted coverage is below 0.6, or OSRM is unreachable, slower than 5 s, or not configured (`OSRM_URL` unset), fall back to today's `computeTrailDistance`, with source `gps` / `gps_partial` as now.
    - Split matchings (signal gaps) are summed with a straight-line bridge only when the gap is < 3 min (`MAX_GAP_MS`). Otherwise the source becomes `osrm_partial`.
  - **Where it's used:** `recordTripDistance` and `recordRunDistance` (`lib/trail-distance-db.ts`) call `matchTrail` first. The check constraint `trips_travelled_km_source_check` and the e-jeep equivalent are widened to include `osrm_match` and `osrm_partial` (migration).
  - **Concurrency (rules 8 and 22):** the batch recompute (Task 9) and trip completion can both call this. Writes are conditional on the newest `computed_at`, so an older computation never overwrites a newer one. Add a `travelled_km_computed_at` column.
  - Store the matched polyline in `trips.travelled_polyline` (polyline6, nullable) for the dashboard and receipts.
  - **Tests (pure):** request URL and parameter building; chunking with overlap; result summing; the confidence fallback; gap handling; the source mapping. Fixture OSRM responses are committed as JSON. No live OSRM is used in tests.
- **Admin visibility:**
  - Trip detail shows quoted vs travelled km with its source, and the matched route drawn over the planned route.
  - The trips list flags `|travelled − quoted| > 30% and > 1 km` as "Distance differs". This is information only, with no automatic action.
- **Street-level maps (apps and dashboard):**
  - **Passenger app:** pickup selection and live tracking use a street-level zoom (`latitudeDelta` about 0.003, roughly zoom 17–18) centred on the passenger or vehicle.
    - Pickup selection is a **draggable pin on the street-level map**, with reverse-geocoded text. The passenger can fine-tune the exact gate or corner.
    - It shows the GPS accuracy circle.
  - **Driver apps:** the pickup map and trip map follow the driver at street level, with a recentre button. The charging map keeps its overview.
  - **Dashboard:** trip detail and the live fleet map allow zoom to street level (maxZoom 20). Driver and vehicle markers show an accuracy halo when it is above 30 m.
- **Precise geolocation:**
  - **Passenger:** pickup and booking use `Accuracy.High` (`BestForNavigation` on iOS), watched for up to 10 s, keeping the best fix.
    - If the best fix is still above 50 m, show "Your location is approximate — drag the pin to your exact pickup spot" and require a pin confirm before booking.
    - The request sends `pickupAccuracyM` and `pickupSource` (`gps` | `pin_adjusted`), stored on the trip (new nullable columns).
  - **Driver:** during `accepted`, `arrived` and `in_progress`, the location task uses `Accuracy.BestForNavigation` with `distanceInterval: 10` **plus** the existing 5 s time cadence, so curves get points. Idle and online-without-trip keep the current cadence for battery.
  - The cadence switch reuses the existing single start/stop/restart mechanism in `location-task.ts`. Per rule 15, features never stop background location directly.
  - The arrival and no-show checks (Part 23, 150 m) use the fresh, accuracy-filtered position.

### Task 60: Infra — OSRM service files (no deploy)
- [ ] Step 1: Add `infra/osrm/prepare.sh`, the README, and the `osrm` service in `compose.production.yml` (private network, pinned image, memory limit, healthcheck). Add `OSRM_URL` to the API service environment and to the env example docs. Don't touch real env files.
- [ ] Step 2: Validate the compose file syntax (`docker compose -f compose.production.yml config` if Docker is available; otherwise say so).
- [ ] Step 3: Commit with the message "infra: self-hosted OSRM for road matching (not deployed)".

### Task 61: Server — OSRM road matching for travelled distance
- [ ] Step 1: Write the pure tests listed above, using fixture JSON.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement `lib/road-match.ts`; wire it into `recordTripDistance` and `recordRunDistance` with fallback; add the migration (source checks, `travelled_km_computed_at`, `travelled_polyline`, `pickup_accuracy_m`, `pickup_source`); add the API fields and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): road-snapped travelled distance via OSRM with GPS fallback".

### Task 62: Apps — street-level maps, draggable pickup pin, precise location
- [ ] Step 1: Passenger: street zoom, draggable pin with the accuracy circle and the approximate-location rule, sending `pickupAccuracyM` and `pickupSource`.
- [ ] Step 2: Driver: street-level follow maps, and the trip-time `BestForNavigation` plus 10 m cadence.
- [ ] Step 3: Run `typecheck:libs`, then the mobile and driver typechecks. Expected: exit 0.
- [ ] Step 4: Commit with the message "feat(apps): street-level maps and precise pickup location".

### Task 63: Dashboard — street-level zoom, matched route and distance difference flag
- [ ] Step 1: Implement maxZoom 20, the matched route overlay, quoted vs travelled km, the accuracy halos, and the "Distance differs" flag.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): street-level trip maps and distance comparison".

---

## Part 25: In-app turn-by-turn navigation for drivers, on our OSRM (added 2026-12-15, user: "also add the driver navigation turn-by-turn", then "can we not do it in move driver app itself?"; chose: our OSRM server)

**Today:** the Trike trip screen hands off to Google Maps (`artifacts/driver/app/trip/[id].tsx:41-46`), and nothing brings the driver back. The OSRM server comes from Part 24 (Tasks 60–61) and must exist first.

**Decision:** turn-by-turn runs **inside the MOVE Trike Driver app** and uses our own OSRM. It costs nothing per trip. The route for each leg is downloaded when the leg starts, so guidance keeps working through dead zones; rerouting needs signal. The old Google hand-off stays only as an error fallback: when no route can be fetched, the app shows "Navigation unavailable. Open Google Maps instead?". E-Jeep is excluded, because its loop is fixed.

These constraints are added for tasks 64–65:
- **Server route proxy.** The driver app never calls OSRM directly, because OSRM is on the private network.
  - `GET /drivers/me/navigation/route?tripId=&fromLat=&fromLon=`, for the trip's own driver only, while it is `accepted` (destination = pickup) or `in_progress` (destination = drop-off). Any other status returns 409.
  - **The server picks the destination from the trip, never from the client.**
  - It calls `${OSRM_URL}/route/v1/driving/{from};{to}?steps=true&overview=full&geometries=polyline6&annotations=distance,duration&continue_straight=default`.
  - It returns `{ leg: 'to_pickup'|'to_dropoff', destination, distanceM, durationS, polyline, steps: [{ maneuver: { type, modifier, location, bearingAfter }, distanceM, durationS, name, ref, instruction }] }`.
  - `instruction` is generated server-side by a pure `stepInstruction(step)` in English. Examples:
    - "Turn left", "Turn left onto Rizal St." (the name is used only when present; most Apayao roads have none in OSM);
    - "Keep right";
    - "At the roundabout, take the 2nd exit";
    - "Make a U-turn";
    - "Continue for 1.2 km";
    - "You have arrived at the pickup" / "… at the drop-off".
  - Rate limit: 30 a minute per driver. Responses are `Cache-Control: no-store`.
  - When `OSRM_URL` is unset or OSRM fails or times out (5 s), it returns 503 `{ code: "NAV_UNAVAILABLE" }`.
  - No audit row per call (it's frequent). Errors are logged.
- **Driver app navigation screen** (`app/trip/[id]/navigate.tsx`, opened by "Navigate to pickup" or "Navigate to drop-off" on the trip screen):
  - **Layout:** a street-level map (Part 24 zoom), heading-up, following the driver, with the route line. A top banner shows the maneuver arrow icon, the distance to the next maneuver ("200 m") and the instruction. A bottom bar shows the remaining distance and ETA, plus a "Trip" button back to the trip screen with its actions. Recentre appears when the driver pans.
  - **Progress:** a pure `navProgress(route, fix)` snaps the fix to the polyline and returns `{ stepIndex, distanceToManeuverM, remainingM, offRouteM }`. It uses only fresh fixes with accuracy ≤ 30 m (lower-quality fixes keep the previous state).
  - **Voice:** `expo-speech`, installed with `npx expo install`. Prompts:
    - at the start;
    - about 300 m before a maneuver ("In 300 metres, turn left");
    - about 50 m before it ("Turn left");
    - and on arrival.
    - Each prompt is spoken once per step (pure `voicePrompt(prev, next)`).
    - **Language:** English by default. Filipino (`fil-PH`) only if the device has a voice for it and the driver picks it in Profile ("Navigation voice: English / Filipino"). Filipino instruction strings live in the same pure module and need a native speaker's review (flag in the report).
    - A mute toggle sits on the screen.
  - **Off route:** off route means `offRouteM > 50` for **3 consecutive good fixes**, or for 10 s. The app then fetches a new route from the current position.
    - Reroutes are single-flight, at most one every 15 s.
    - Offline, it shows "Off route — reconnect to reroute" and keeps showing distance and direction to the destination.
    - Pure `shouldReroute(state, fix, now)`.
  - **Leg changes:** when the trip moves to `in_progress` (Start trip), the app fetches the drop-off leg automatically. On `arrived` or `completed` navigation stops. If the trip is cancelled, it stops and shows the cancel notice (Part 23). Trip state always comes from the server, via fresh data (rule 16).
  - **Arrival nudges:** within **75 m** of the pickup while `accepted`, "You're at the pickup" is spoken and shown, with a "Mark Arrived" button that the driver must tap. The same applies at the drop-off with "Complete trip". Nothing changes state automatically (rule 13). Pure `shouldNudge`, once per phase.
  - **Screen and background:** `expo-keep-awake` keeps the screen on while navigating. If the app goes to the background, voice guidance pauses (an OS limit), tracking continues, and the foreground-service notification reads "MOVE: Navigating to pickup — tap to return", deep-linking back to the navigation screen.
  - **Battery and network:** the route is fetched only once per leg and on reroutes. GPS cadence follows Part 24's trip-time `BestForNavigation` plus 10 m.
  - **Safety:** a first-use tip says "Keep your eyes on the road. Tricycles may not be allowed on national highways — follow local rules." It needs LGU confirmation (flag in the report). There is no typing on the navigation screen.
- **Offers and messages while navigating:** a new offer can't arrive during an active trip, because the driver is busy. Trip cancellation and passenger messages show as a banner over the navigation screen.

### Task 64: Server — navigation route proxy with step instructions
- [ ] Step 1: Write the pure tests:
  - `stepInstruction` for each maneuver type and modifier, with and without a name, roundabout exits, and arrive and depart;
  - the URL builder;
  - the response mapping from fixture OSRM JSON;
  - the destination choice by trip status.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the endpoint, the 503 fallback, the rate limit, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): in-app navigation route proxy on OSRM".

### Task 65: Trike Driver app — in-app turn-by-turn navigation screen
- [ ] Step 1: Write the pure tests (node:test, `lib/navigation*.ts`) for `navProgress` (snapping, step advance, remaining distance), `voicePrompt` (300 m and 50 m, spoken once), `shouldReroute` (3 fixes or 10 s, the 15 s throttle, offline) and `shouldNudge` (75 m, once per phase, stale fix).
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the navigation screen, voice with the language setting and mute, reroute, leg switching, nudges, keep-awake, the notification text and deep link, the Google Maps fallback when navigation is unavailable, and the first-use tip.
- [ ] Step 4: Run `typecheck:libs` and the driver typecheck. Expected: exit 0.
- [ ] Step 5: Commit with the message "feat(driver): in-app turn-by-turn navigation".

---

## Part 26: Driver ↔ passenger trip chat (added 2026-12-15, user: "also add the driver chat with passenger (but make sure it is perfectly implemented)"; chose: trike trips only; keep 90 days and admins can always read, audit-logged)

**Today:**
- The only way to reach the other party is the phone button. The driver trip screen opens `tel:` with the passenger phone.
- There is no messaging table or route.
- Live updates already use SSE with short-lived, trip-scoped tickets (`routes/tracking.ts`, `signTrackingTicket`) over Redis, with a Postgres fallback.
- Push goes through `sendPushToUser` (`lib/push.ts`).

**Scope:** one-to-one chat between a trike trip's passenger and its **currently assigned** driver. E-jeep is out.

### Rules

These constraints are added for tasks 66–69. They are binding, together with the Part 22 cross-cutting rules.

**Data**
- **`trip_messages`:**

  | Column | Definition |
  |---|---|
  | `id` | bigserial (it is the ordering key) |
  | `trip_id` | FK to trips, `ON DELETE CASCADE` |
  | `driver_id` | the trip's assigned driver at send time; scopes the conversation |
  | `sender_id` | FK to users, nullable, `ON DELETE SET NULL` |
  | `sender_role` | `passenger` \| `driver` |
  | `kind` | `text` \| `quick_reply` \| `location` \| `deleted` |
  | `body` | text, nullable |
  | `quick_reply_code` | text, nullable |
  | `lat` / `lon` | nullable |
  | `client_message_id` | uuid, not null |
  | `created_at` | timestamptz, default `now()` (DB time, rule 9) |

  - **Unique** `(trip_id, sender_id, client_message_id)`.
  - Indexes `(trip_id, id)` and `(created_at)` (for retention).
  - Checks:
    - `text` → body 1–500 characters after trim;
    - `quick_reply` → a code from the allowed list, with the body holding the rendered text at send time;
    - `location` → lat/lon inside the Apayao bounding box `120.70,17.50,121.80,18.70`, body null;
    - `deleted` → body, lat and lon null.
- **`trip_chat_reads`:** `(trip_id, user_id)` primary key, `last_read_message_id` bigint, `updated_at`. Updates are monotonic: `GREATEST(existing, new)`, never lower.

**Who sees what**
- **Participants:** the passenger, and the assigned driver.
- **Rematch** (the driver changes after decline or timeout):
  - The new driver sees only messages with `driver_id` = themselves.
  - The old driver loses access immediately (403).
  - The passenger sees every message, with a divider "New driver assigned".
- **Admin and superadmin:** read-only access to any trip chat.
- **Municipal admin:** read-only access only for trips whose driver is in their municipality (Part 14 scope). Anything else returns 404.
- **Every admin open** writes an audit row `trip_chat.viewed` with the trip id. The row records that a view happened, not the content.

**When sending is allowed**
- Sending is allowed only while the trip is `accepted`, `arrived` or `in_progress`, **or** within 30 minutes after `completed`, for lost items.
- After `cancelled`, or once those 30 minutes have passed, the chat is **read-only**. Sending returns 409 `CHAT_CLOSED`.
- `requested` / `matched` (offer stage) → no chat.
- The status check, the driver-assignment check and the insert run in **one transaction**, with `SELECT … FOR SHARE` on the trip row (rules 1 and 2), so a send cannot slip past a cancel or rematch.

**Sending**
- `POST /trips/:id/messages` `{ clientMessageId, kind, body?, quickReplyCode?, lat?, lon? }`.
- **Idempotent:** a replay of the same `clientMessageId` returns the original message with 200; a new message returns 201 (rule 6).
- **Text normalization:** NFC, trim, collapse runs of more than 2 newlines, strip control characters except newline. Invisible-only text returns 400.
- **Not filtered:** phone numbers and links. The office can review chats.
- **Rate limit:** 20 messages a minute per user per trip, and 300 per trip in total. Over the limit returns 429 with `retryAfter`.
- **Fetching:** `GET /trips/:id/messages?after=<id>&limit=50` (ascending) or `?before=<id>` (paging back). It returns `{ messages, otherLastReadId, myLastReadId, chatOpen, closesAt }`.
- **Mark read:** `POST /trips/:id/messages/read { lastReadId }`, monotonic. An id higher than the trip's newest message is clamped to it.

**Realtime**
- **Stream:** `GET /trips/:id/chat/stream?ticket=` (SSE). The ticket is short-lived and scoped to the trip and `chat`; reuse the ticket pattern with a separate scope claim so a tracking ticket can't open the chat.
- **Publishing:** after commit, publish the message to Redis channel `trip-chat:<tripId>` (rule 22).
- **Gap-free reconnect:** the stream **subscribes first, then replays from the DB** where `id > Last-Event-ID` (or `?after`), and de-duplicates by id. Each SSE `id:` is the message id.
- **Events:**
  - `message`;
  - `read` (the other side's cursor);
  - `closed` (the chat became read-only: cancel, or 30 minutes after completion);
  - `ping` every 25 s.
- **Without Redis:** fall back to polling the DB every 3 s inside the stream.
- **The client also polls** `GET …?after=` every 15 s while the chat screen is open, as a safety net. It de-duplicates by id.

**Push**
- **When to push:** after commit, push to the recipient **only if they have no live chat stream for this trip**. Presence is a Redis key `chat-presence:<tripId>:<userId>`, TTL 40 s, refreshed by the ping.
- **Batching:** pushes are coalesced per recipient per trip, at most one every 20 s. The text is "New message from your driver" or "…from your passenger".
- **Content:** the first 80 characters of the message, or the quick-reply text. A location message shows "Shared a location".
- **Delivery:** use the high-priority channel. Tapping it deep-links to the chat.
- **No push** once the chat is closed.

**Quick replies** (single tap; English, with Filipino labels where the app language is Filipino)
- **Driver:**
  - `on_my_way` "I'm on my way"
  - `arrived` "I've arrived at the pickup"
  - `running_late` "Running about 5 minutes late"
  - `wait_at_road` "Please wait by the main road"
  - `cant_find_you` "I can't find you — where exactly are you?"
- **Passenger:**
  - `coming_out` "I'm coming out now"
  - `at_pickup` "I'm at the pickup point"
  - `wait_2_min` "Please wait 2 minutes"
  - `where_are_you` "Where are you?"
  - `share_location` sends a `location` message with the passenger's current fresh fix (Part 24 accuracy rules), and shows a map pin to the driver.

**Driver road safety**
- While the trip is `accepted` or `in_progress` and the latest fresh speed is > 10 km/h, the **text box is disabled**, with "Pull over to type — quick replies still work". Quick replies stay one tap.
- Incoming messages show as a short banner on the navigation screen (Part 25). When voice is unmuted, quick-reply and short text messages are spoken: "Passenger says: I'm coming out now".

**Apps (both)**
- **Chat screen** `trip/[id]/chat`, opened from the trip screen and showing an unread badge.
- **Message states:** sending (clock), sent (tick), seen ("Seen" under your last message the other side has read). Failed shows "Tap to retry".
- **Outbox:** the pure `lib/chat-core.ts` (tests) keeps the outbox. It is stamped with the owner and persisted in AsyncStorage, like the location queue (rule 18). It has:
  - its own `clientMessageId`;
  - exponential retry (2, 4, 8 … 60 s) while online;
  - immediate send on reconnect (NetInfo);
  - on 409 `CHAT_CLOSED`, every pending message is marked failed with the reason "Chat closed";
  - on sign-out, the outbox is cleared (explicit sign-out) or kept owner-tagged (involuntary sign-out, rule 18).
- **Ordering and merging:** server messages sort by `id`. Pending local messages always sort after every server message, in creation order. When the server echo arrives, the pending item is matched by `clientMessageId` and replaced, so nothing duplicates or jumps.
- **Paging:** "Load earlier" pages with `before`.
- **Accessibility:** a long message wraps; links are tappable but open with a confirm, "Open link outside MOVE?"; `accessibilityLabel` on each bubble includes the sender and time.
- **Read-only state:** shows "Chat closed" with the reason.
- **Report:** on any received message, "Report message" creates an `incident_reports` row of type `chat_report` linked to the trip and message id, severity `medium`. A message that has been reported is retained past 90 days until the incident is closed.
- **Calls:** the call button stays.
- **Offline:** chat history comes from the persisted query cache (Part 6 rules). The composer works offline and queues.

**Retention and deletion**
- **Retention:** the sweeper, run through `runExclusive` with a last-run row (rule 8), deletes `trip_messages` and `trip_chat_reads` for trips that ended more than **90 days** ago. It skips trips with an open incident, SOS or `chat_report`.
- **Account deletion (C17):**
  - The user's own messages become `kind='deleted'`: body, lat and lon are nulled, and `sender_id` is set to null.
  - The other party's messages are kept.
  - The user's `trip_chat_reads` rows are deleted.
- **Privacy notice:** Task 21's text must add that trip chats are kept 90 days, can be read by MOVE Apayao administrators for safety, support and disputes, and that admin access is logged.

**Dashboard**
- The trip detail gets a **Chat** tab: read-only transcript, divider at rematch, location pins on a small map, and reported messages flagged. It is in scope for municipal admins.
- The audit row is written when the tab is opened.
- There is no way to send from the dashboard.

### Task 66: Server — trip chat storage, send/read/fetch, SSE stream, push, retention
- [ ] Step 1: Write the pure tests:
  - text normalization (control characters, NFC, newline collapse, invisible-only rejected);
  - the send-window rule (each status, the 30-minute boundary, cancelled);
  - the participant/visibility rule (passenger, assigned driver, old driver after rematch, admin, municipal scope);
  - the quick-reply code list;
  - the location bounding box;
  - the push coalescing decision;
  - the stream replay/de-duplication merge.

  Write the DB tests (`chat.db.test.ts`, skipped without `TEST_DATABASE_URL`):
  - idempotent replay;
  - send racing a cancel (exactly one wins);
  - rematch hides the old driver's view;
  - the read cursor never goes down;
  - retention skips trips with an open incident;
  - account deletion.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the migration, routes, ticket scope, stream with presence, push after commit, rate limits, incident `chat_report`, the retention sweeper, account deletion, and OpenAPI with codegen.
- [ ] Step 4: Run the api-server tests and typecheck, then `typecheck:libs`. Expected: pass.
- [ ] Step 5: Commit with the message "feat(api): driver-passenger trip chat".

### Task 67: Passenger app — chat screen, outbox, quick replies, location share
- [ ] Step 1: Write the pure tests for `lib/chat-core.ts`:
  - outbox add, retry schedule, and owner stamp;
  - merge/order rules (pending after server, echo replaces pending, de-duplication by id);
  - the `CHAT_CLOSED` handling;
  - the seen-marker position.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the chat screen, unread badge, SSE with a polling safety net, push deep link, the read-only state, and report message.
- [ ] Step 4: Run `typecheck:libs` and the mobile typecheck. Expected: exit 0.
- [ ] Step 5: Commit with the message "feat(mobile): chat with your driver".

### Task 68: Trike Driver app — chat screen, quick replies, typing lock while moving, spoken messages
- [ ] Step 1: Write the pure tests for `lib/chat-core.ts` (same as Task 67; share by copying the module with the same tests, since the apps don't share a package) and `canTypeWhileMoving(speedKmh, freshness)`.
- [ ] Step 2: Run them and confirm they fail.
- [ ] Step 3: Implement the chat screen, the nav-screen message banner and spoken prompt, the unread badge, the typing lock, and the push deep link.
- [ ] Step 4: Run `typecheck:libs` and the driver typecheck. Expected: exit 0.
- [ ] Step 5: Commit with the message "feat(driver): chat with your passenger".

### Task 69: Dashboard — trip chat transcript (read-only, audited)
- [ ] Step 1: Implement the Chat tab, the rematch divider, location pins, reported flags, and the municipal scope.
- [ ] Step 2: Run the dashboard typecheck and build. Expected: exit 0.
- [ ] Step 3: Commit with the message "feat(dashboard): trip chat transcript".
