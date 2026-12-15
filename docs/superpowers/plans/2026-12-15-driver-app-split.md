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
