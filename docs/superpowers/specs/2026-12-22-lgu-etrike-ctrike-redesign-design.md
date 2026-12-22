# LGU e-trike hop-on routes, c-trike-only ride-hailing, and the three-card passenger app

Date: 2026-12-22. Status: ready for owner approval (all owner questions answered). Base: origin/main 0019267.

## 1. Intent

The owner corrected the service model: **e-jeep and e-trike are LGU-run public transport on fixed routes; only the c-trike (private tricycle) is Grab-style on-demand.** The code still treats the e-trike as on-demand next to the c-trike: it is matched to ride requests, sits in terminal queues, and uses the Trike Driver app. This redesign makes the apps, the server and the admin system follow the real model, so that:

- the LGU can run e-trikes on routes it defines and see where passengers are waiting;
- passengers pick the kind of ride first and see the vehicles that serve it;
- private c-trike drivers keep a simple ride-request app of their own.

## 2. Goals, non-goals, anti-goals

**Goals**
- E-trikes run "hop on along the route": LGU-defined routes with their own stops, no timetable, no seats, live e-trikes with arrival times, and an "I'm waiting" signal at a stop.
- On-demand matching serves c-trikes only, with the existing rules (terminal queue first, then nearest).
- Two driver apps: **LGU Driver** (e-jeep and e-trike drivers) and **C-trike Driver**.
- Passenger home: three cards, E-jeep, E-trike, C-trike, each opening its own screen. Tapping a c-trike on the map opens a booking pop-up.
- The admin system manages e-trike routes, stops, fares and assigned drivers, and shows waiting counts.
- The public website describes three services and two driver apps.

**Non-goals**
- No change to how e-jeep booking works (timetable, seats, operator panel, stops editor).
- No e-trike timetable, seat booking, in-app payment, receipts or ratings for hop-on rides.
- No driver-targeted c-trike booking (the tapped c-trike is not guaranteed the ride).
- No Google Navigation SDK.
- No push notifications for e-trikes in this release (in-app only).
- No municipal-admin access to e-trike routes in this release (provincial admins only, like the e-jeep).

**Anti-goals** (would make this a failure even if it works)
- Any change in what installed passenger app v6 or E-Jeep Driver v8 sees for the e-jeep. The e-jeep is live with real passengers.
- An e-trike driver receiving an on-demand ride offer after the release.
- E-trike positions leaking into the e-jeep live view (the e-jeep live stream has no vehicle id).
- A passenger left at a stop because the app said "an e-trike picked you up" when it drove past full.

## 3. Decisions the owner made (2026-12-22)

1. E-jeep and e-trike are LGU fixed-route services; c-trike is on-demand.
2. E-trike = hop on along a route, no timetable. Passengers tap **"I'm waiting"** at a stop.
3. C-trike booking from the map: the tap opens a pop-up; **Book** goes through normal matching. Pickup at a c-trike terminal → **terminal queue first**, then the nearest free c-trike.
4. Passenger home: **three cards** (E-jeep, E-trike, C-trike).
5. E-trikes run on **their own routes and stops**, separate from the e-jeep stops.
6. Driver apps: **e-jeep and e-trike in one app, c-trike in a separate app.**
7. Build approach: **keep the e-trike separate from the e-jeep system in the back end** (see §4).

## 4. Approaches considered

| | Approach | Trade-off |
|---|---|---|
| A | **Separate e-trike part, built on the existing "loop routes" tables** (`loop_routes`, `loop_stops`, `loop_vehicles`) plus new tables for waits. **Chosen.** | The loop routes tables already model a route with ordered, pinned stops, a fare, a road line and drivers assigned to it, and have a live-vehicle feed. E-jeep code is not touched. Cost: a second LGU subsystem to maintain; the stops editor and live map are built twice (sharing UI pieces). |
| B | Extend the e-jeep `fixed_loop_*` tables to also carry e-trikes. | One LGU system, but the e-jeep code assumes one service, one vehicle, two directions, a timetable and 19+10 seats, several of these in database CHECKs. Every e-jeep path would need "skip if e-trike", touching code that is live. The owner first chose this, then switched to A. |
| C | New e-trike module from scratch. | Duplicates what loop routes already has. |

**Important finding behind A:** the loop routes tables are not unused. The e-jeep's vehicle and driver link lives in `loop_vehicles` (production row id 1 on `loop_routes` id 1 "Pudtol-Payanan Loop", 8 placeholder stops, active, and that route is what the public website map shows today). So the tables stay; e-trike routes are new rows marked as e-trike, and route 1 stays as the e-jeep's anchor, hidden from every e-trike list.

## 5. Design

### 5.1 Service classes and on-demand (server)

- Add `ON_DEMAND_CLASSES = ["ctrike"]` and apply it inside driver eligibility (`getEligibleDriverProfiles` / the single eligibility function). E-trike and e-jeep drivers therefore never enter the dispatch geo index, terminal queues, nearby lists or offers, whether or not they are assigned to a route.
- `allowedClassesFor("any")` returns `["ctrike"]`.
- Installed passenger v6 still sends `vehicleClass = "etrike"`:
  - `GET /drivers/nearby?vehicleClass=etrike` → empty list (v6 shows "No E-trike nearby, try any trike", which then works).
  - `POST /trips/fare-estimate` with etrike → answered as c-trike.
  - `POST /trips` with etrike → refused before a trip is created: 409 `{code: "ETRIKE_HOP_ON", error: "E-trikes now run on fixed routes. Update the MOVE Apayao app to see them."}`. v6 shows the server's error text.
- Keep `etrike` in the request enums, OpenAPI, database CHECKs and the `waitingByClass` JSON (always 0) so old clients and historical rows stay valid.
- Terminal queue: e-trike can no longer join; at release, close open e-trike queue entries with the existing reason `reclassed`. Walk-ups become c-trike only.
- The c-trike passenger map asks `/drivers/nearby` with `radius = 10` (matching radius), not 5.

### 5.2 App routing for drivers

- `appForServiceClass`: ejeep → `ejeep-driver`, **etrike → `ejeep-driver`**, ctrike → `trike-driver`. Same change in the driver app's `wrong-app.ts`. The header values do not change (an unknown header switches off the shift-check and wrong-app rules).
- **No transition window.** Production has no real e-trike drivers: all 7 driver accounts are test accounts (1 e-jeep, 6 e-trike, including `livetest-trike`). The mapping flips with the server release. E-trike test accounts then need the new LGU Driver build.
- Vehicle type → class on the server: "jeepney"/"e-jeepney" → ejeep, "e-trike" → etrike, and **"c-trike", "tricycle" and any unknown type → ctrike** (today unknown types become etrike). A private tricycle is a c-trike; only an explicit "e-trike" is an LGU unit. The icon helpers on the pending driver and admin branches currently map "tricycle" to e-trike and are changed back to c-trike before they merge.
- Sign-up: the LGU Driver app offers E-jeepney, Jeepney and E-trike; the C-trike Driver app offers C-trike only. Every application still needs admin approval, which is how the LGU controls who drives its e-trikes. A sign-up from the C-trike app is always `ctrike`, whatever vehicle type text arrives.
- The wrong-app screen links to the website download section, not the Play Store (the driver apps are distributed as APKs).

### 5.3 E-trike hop-on routes (server)

**Data**
- `loop_routes`: add `service` (`null` = legacy/e-jeep anchor, `'etrike'`), `municipality` (nullable, for later scoping), and a `stops_version` counter. Reuse `name`, `description`, `is_active`, `base_fare` (the route's fixed fare), `route_polyline`, `distance_km`, `route_duration_seconds`.
- `loop_stops`: reuse (ordered, pins required). Add `is_active` (stops are retired, never deleted, because waits point at them) and `leg_seconds_to_next` / `leg_meters_to_next` (travel to the next stop in order, computed when stops are saved).
- **Route shape: one ordered list that loops back to the first stop.** An out-and-back route lists its return stops after the far end. Direction comes from the order.
- `loop_vehicles`: one row per **e-trike driver** assigned to an e-trike route (assignment is by driver account; production has no fleet vehicles or trackers). The unique driver rule means a driver serves one route at a time. The e-jeep's row stays as it is.
- New `etrike_waits`: id, route_id, stop_id, passenger_id, status (`waiting`, `served`, `expired`, `cancelled`), created_at, expires_at (created + 20 min), ended_at, ended_reason, served_by_driver_id, client_request_id. Partial unique index: one `waiting` row per passenger. Rows are kept for reports.
- New per-driver live state in Redis: last stop reached and a "full" flag.

**Live positions**
- Use the existing best-location helper (`getBestDriverLocations`: tracker first, then phone), only for e-trike drivers who are online and assigned to the route, with the same freshness limit as the e-jeep (3 minutes).
- Listen to both location sources (phone `PUT /drivers/location`, offline batch, and tracker feed), following the pattern in `routes/tracking.ts`.
- Public ids: vehicles are identified by their `loop_vehicles.id`, never the driver's account id. Passengers see the plate and the route, not the driver's name.

**Arrival times and "passed my stop"**
- A driver "reaches" a stop when their position comes within 60 m of it **and that stop is one of the next two stops in order after their last stop reached**. Proximity alone is not enough: on an out-and-back route the same roadside spot appears twice (once per direction), and an e-trike going away must neither clear waits on the other side nor move its "last stop" to the wrong half of the loop. If no stop has been reached for 10 minutes (e.g. a detour or a fresh start), the next stop within 60 m resets the position.
- The first stop reached after going online sets the start; until then no ETA is shown for that e-trike ("starting soon").
- Each stop carries a direction label, "towards <the route's next named end>", shown to passengers and drivers. When the passenger's nearest stop has a twin within 100 m, the app asks which direction they are going instead of guessing.
- ETA to stop S = the sum of `leg_seconds_to_next` from the driver's last stop forward (wrapping round) to S, minus the time already driven on the current leg, never below 1 minute.
- When a driver who is **not marked full** reaches a stop, all `waiting` rows at that stop become `served` (served_by_driver_id set). A full e-trike reaching the stop clears nothing.
- Leg times come from the road route computed when stops are saved (the same Google Routes call the admin route preview already uses, stored once). If it fails, use straight-line distance × 1.3 at 20 km/h.

**Waits**
- One active wait per passenger. A passenger may hold one while also holding an e-jeep reservation, but not during an active c-trike trip.
- Clears when served, cancelled by the passenger, after 20 minutes, when the stop or route is retired, or when the passenger account is deleted.
- Expiry runs in the existing sweeper.

**Endpoints** (OpenAPI first, then codegen)
- Passenger, signed in:
  - `GET /etrike/routes`: active e-trike routes with name, fare, stop count and number of live e-trikes.
  - `GET /etrike/routes/:id`: road line, stops with waiting counts, live e-trikes with position and ETA per stop, and my active wait.
  - `POST /etrike/waits` `{routeId, stopId, clientRequestId}`: 201, or 409 `ALREADY_WAITING` with the current wait.
  - `POST /etrike/waits/:id/cancel`, `GET /etrike/waits/current`.
- E-trike driver (header `ejeep-driver`, class etrike):
  - `GET /drivers/me/etrike-route`: my route, stops in order with waiting counts, my last stop.
  - `PUT /drivers/me/etrike-full` `{full}`.
- Admin (provincial):
  - list, create, update (name, fare, description, municipality, active) e-trike routes;
  - replace the stop list with `expectedVersion` (409 on a stale version; retired stops cancel their waits);
  - assign and unassign e-trike drivers (only approved, active `etrike` drivers; never the e-jeep's vehicle row);
  - waiting counts now and per day.
- Public (no login), for the website: `GET /public/service-map`: the e-jeep stops and each active e-trike route's road line and stops. No live positions.
- Live updates: clients poll every 10 seconds while the screen is open. These new endpoints are never added to the apps' offline-cache allowlists. (A live stream can come later; it must not reuse the e-jeep stream.)

**Driver duty**
- E-trike drivers go online and offline like e-jeep drivers, after today's shift check. Online = shown on the route map and able to clear waits. Being online is not "active work" (they can go offline at any time).
- No subscription is needed to be shown on a route (subscriptions gate on-demand dispatch only).
- Wellness stays e-jeep only.
- SOS works as today (class-independent).

**Safety fixes that come with it**
- Unassigning the e-jeep's driver from the old Loops page returns a clear 409, not a 500.
- `GET /loops/:id?includeRoute=true` without login can no longer trigger a billed Google call.
- Live positions on the old `GET /loops/:id/vehicles` (no login) stop being public once the website uses the new endpoint.

### 5.4 LGU Driver app (today's E-Jeep Driver build)

- Display name **"MOVE LGU Driver"**. Same package id, scheme and header, so it installs as an update.
- The mode is chosen per signed-in account from its service class:
  - **e-jeep:** unchanged (Runs tab, operator panel, work summary, wellness).
  - **e-trike:** a **Route** tab with:
    - my route and its stops in order;
    - "N waiting" on each stop, the next stops highlighted;
    - go online / offline;
    - a **Full** switch;
    - SOS.
    No ride requests, no terminal queue, no earnings.
- Built as separate components per mode (hooks never run conditionally).
- Active-work and gate logic gain the e-trike mode (no runs, never "unknown").
- Copy changes for e-trike: shift-check result line, location prompts, the "not assigned to a route yet" notice, and a location-permission text that no longer says "match you with ride requests".

### 5.5 C-trike Driver app (today's Trike Driver build)

- Display name **"MOVE C-trike Driver"**. Same package id, scheme and header.
- C-trike only: sign-up offers C-trike; everything else stays as today (offers, terminal queue, walk-ups, navigation, chat, earnings).
- An e-trike account signing in sees the wrong-app screen pointing to the LGU Driver download.

### 5.6 Passenger app

**Home:** three cards in a row, E-jeep · E-trike · C-trike, with one-line descriptions ("Timetable · LGU", "Hop on · LGU", "Ride now · Private"). Tabs become **Home, My rides, Profile**. The Book and Routes tabs go; the e-jeep stop list moves into the e-jeep screen.

**E-jeep card:** opens today's e-jeep booking screen unchanged, with the live e-jeep card and the stop list.

**E-trike card**
- A list of routes (name, fare, live e-trikes), then a route screen:
  - map with the road line, stops (with waiting counts) and live e-trikes;
  - "Next e-trike in about N min" for the selected stop, or "No e-trike on this route right now";
  - the selected stop defaults to the nearest one when location is allowed, otherwise the passenger taps one;
  - **I'm waiting** / **Cancel**;
  - fare: "₱X, pay on board. Student, senior and PWD discounts apply on board."
- Wait states shown: waiting (with time left), "An e-trike reached your stop", expired, cancelled.

**C-trike card**
- A map of nearby c-trikes (10 km, refreshed every 10 s).
- Tapping one opens a pop-up: first name, photo, rating, plate, colour, distance, and "from ₱X" (the fare policy's minimum).
- **Book** continues to the existing booking flow (pickup defaults to here or the terminal, then destination and exact fare). Normal matching runs, and the passenger sees "Finding a c-trike…", then "Juan accepted, 3 min away", or "No c-trike available" after 5 minutes.
- The Any / E-trike / C-trike chips go; requests send `ctrike`.

**Other**
- Distinct marker icons per vehicle type, matching the driver apps and admin system.
- A stored service choice of "trike" from older installs is read as c-trike.
- Dead screens are removed: the old on-demand home and routes screens, `route/[id]`, and the `/api/loops` cache rule.

### 5.7 Admin system

- **New "E-trike routes" page** (provincial):
  - route cards (name, fare, active, stops, live e-trikes, waiting now);
  - create with the existing map picker (click to add stops, road preview);
  - edit details;
  - a stops editor that reuses the e-jeep editor's draft/move/rename/conflict logic for one ordered list with required pins, plus an overview map with the road line;
  - assign e-trike drivers;
  - waiting counts per stop, now and today.
- **Loops page becomes "E-jeep":** the runs table and the e-jeep stops editor stay. The legacy "Route designs" section and the "New loop route" button go.
- Fleet map: filter by vehicle type (uses an endpoint municipal admins may call).
- Drivers:
  - changing a class to or from e-trike warns which app the driver must use, and unassigns them from their route;
  - the applications tab shows the class.
- Terminals, fare policy and analytics are relabelled as c-trike only.
- **E-trike km for the DOST/CO₂ statistics (owner, 2026-12-22): all km an e-trike drives while its driver is online on an assigned route**, from the GPS trail, including driving to and from the route. E-trike km from trips before the release stay in the same series; reports and the admin statistics page say from which date e-trike km is GPS km on duty. Duty periods need their own record (a new `etrike_duty_sessions` table: driver, route, started_at, ended_at), because `shift_started_at` is a single column cleared on going offline.

### 5.8 Website

- Three services (E-jeep: timetable; E-trike: hop on along a route; C-trike: ride now).
- Two driver apps: **MOVE LGU Driver** ("LGU e-jeep and e-trike drivers") and **MOVE C-trike Driver** ("Private c-trike drivers"). The APK file names and links stay.
- FAQ, how-it-works, meta description and anchors updated; `#how-trike` keeps working.
- The coverage map uses `GET /public/service-map` instead of the newest `loop_routes` row.

### 5.9 Legal

- The Terms and Privacy Notice name the old apps and describe e-trikes as point-to-point rides. Changes:
  - update the app names, the e-trike hop-on service and the "I'm waiting" records (passenger, stop, time, kept for service planning);
  - say that a c-trike's first name, photo, rating and plate are shown before booking.
- The version is bumped, so installed apps ask users to accept again. The server ships before any app that bundles the new version, because the server refuses a newer version than its own.
- I draft the new wording; **the owner or the LGU reviews it before release.** It ships in its own small server and website deploy (step 2 in §5.10), so the main server release does not wait for the review and the public text never describes apps that are not out yet.

### 5.10 Release order

0. **Merge the pending branches first**, then build on top: passenger UI refresh, driver UI refresh, driver shift-restore fix, admin vehicle icons. They rewrite many of the same files.
1. **Server, admin system and website**, in one deploy:
   - database migration (new columns and table; no data deleted);
   - on-demand becomes c-trike only;
   - the e-trike app mapping flips;
   - e-trike queue entries are closed.

   Installed passenger v6 keeps working: the e-jeep is unchanged, "Any trike" means c-trike, and "E-trike" gets an "update the app" message.
2. **Legal text deploy** (server and website only): the reviewed Terms and Privacy Notice with the bumped version. Must happen before step 3.
3. **LGU Driver and C-trike Driver builds** (bundling the new legal version), tested on the phone, then published on the website.
4. **Passenger build**, tested, then published.

Production has no c-trike accounts today, so after step 1 nobody can be matched for a trike ride until a c-trike driver is approved. Testing on production uses a new approved c-trike test account, `livetest-ctrike@moveapayao.test`, made after step 1 with the existing account script on the server (the owner types the password); `livetest-trike` stays an e-trike for route mode. All livetest accounts are deleted after testing.

The LGU must enter real e-trike routes and stops before the passenger build is announced. Route 1's placeholder stops stay as they are, because they only anchor the e-jeep.

## 6. My calls (the owner can change any of these)

1. Assign **driver accounts** to routes, not physical vehicles (production has no fleet vehicles or trackers yet).
2. One ordered stop list per route that loops back; one route per driver at a time.
3. A stop is "reached" within 60 m; a **Full** switch stops a passing e-trike from clearing waits.
4. Waits expire after 20 minutes; one at a time; allowed alongside an e-jeep reservation, not during a c-trike trip.
5. Signed-in passengers only for e-trike routes; they see plates, not driver names.
6. ETA shown in minutes to the selected stop.
7. Polling every 10 s instead of a live stream for e-trikes in this release.
8. Fare: one flat amount per route, paid on board, with a note that discounts apply on board. No discount handling in the app.
9. No transition window for e-trike drivers (only test accounts exist).
10. Installed v6 "E-trike" requests get an "update the app" message; "Any trike" means c-trike.
11. App names "MOVE LGU Driver" and "MOVE C-trike Driver"; icons stay shared for now.
12. Provincial admins only for e-trike routes; `municipality` is stored for later scoping.
13. Waits are kept as history for reports.
14. Wrong-app screen links to the website, not the Play Store.
15. "Tricycle" and unknown vehicle types become c-trike; only an explicit "e-trike" is an LGU e-trike.
16. Reached-stop detection only counts the next two stops in order; stops show a direction label; the app asks for the direction when two stops are within 100 m.
17. The legal update is a separate small deploy between the server release and the app builds; I draft, the owner or LGU reviews.

## 7. Left to the builder

- Exact table and column names, indexes, and migration SQL (next migration number 0031, drizzle-kit generate, valid on an empty database).
- How the e-trike live state is kept in Redis (keys, TTLs), and how "reached a stop" is detected across phone, batch and tracker locations.
- Exact UI layout within the agreed screens, and reuse of existing components.
- Test design.

## 8. Testing

- **Server:**
  - unit tests for ETA along the loop, reached-stop detection, wait state changes, and the class/app mapping;
  - DB tests (run locally with `TEST_DATABASE_URL`; CI does not run them) for waits, routes, stop versioning, assignments and on-demand exclusion of e-trikes;
  - integration: an e-trike driver going online never appears in `/drivers/nearby` or gets an offer.
- **Compatibility checks with recorded v6/v8 requests:**
  - `/fixed-loop/*` responses are byte-identical;
  - `vehicleClass=etrike` and `any` behave as in §5.1.
- **Apps:**
  - logic in `lib/*.ts` with node tests (driver mode, wait states, ETA text, service-choice migration, pop-up view model);
  - phone tests on the local test server before any production deploy.
- **Admin and website:** existing test suites, plus tests for the new pages and the public map endpoint.

## 9. Open questions for the owner

1. **Pending branches.** Merge `feat/driver-ui-refresh`, `feat/passenger-ui-refresh`, `fix/driver-shift-restore` and `feat/vehicle-icons-dashboard` as they are (after the "tricycle" fix), before this work starts?
2. ~~DOST/CO₂ e-trike km~~: answered, all km while on duty (§5.7).
3. ~~C-trike test account~~: answered, a new account `livetest-ctrike` (§5.10).
