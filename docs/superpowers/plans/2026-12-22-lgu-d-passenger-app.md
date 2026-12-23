# LGU Redesign D: Passenger App Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The passenger app (`artifacts/mobile`) opens on three service cards (E-jeep, E-trike, C-trike), gains hop-on e-trike route screens with "I'm waiting" and a c-trike map with a booking pop-up, and loses the old on-demand screens.

**Architecture:** All new logic is pure TypeScript in `artifacts/mobile/lib/*.ts` with node tests. Screens are thin Expo Router files that read the generated client (`@workspace/api-client-react`), poll every 10 s only while visible, and render those view models. `RouteMap` gains stop pins, a path line and typed vehicle pins; the server is not touched, because Plan A provides every endpoint.

**Tech Stack:** Expo SDK 54, expo-router 6, React Native 0.81, react-native-maps, TanStack Query (orval-generated hooks), `@expo/vector-icons` (MaterialCommunityIcons), node:test via tsx.

**Spec:** docs/superpowers/specs/2026-12-22-lgu-etrike-ctrike-redesign-design.md and contract docs/superpowers/plans/2026-12-22-lgu-redesign-contract.md

## Global Constraints

- Release step 4 (spec §5.10): build only after Plan A step 1 (server, admin, website) and Plan B (legal text) are merged and deployed. Task 10 also needs Plan C merged (its LGU Driver and C-trike Driver dev builds). The plan order is A1 → A2 → B → C → D. Branch `feat/lgu-passenger-app` from `origin/main` after `git fetch origin` (local `main` is stale and is checked out in another worktree).
- Precondition (Task 1, step 1): the generated client on `main` exports `useListEtrikeRoutes`, `useGetEtrikeRoute`, `useCreateEtrikeWait`, `useCancelEtrikeWait`, `useGetCurrentEtrikeWait` and the types `EtrikeRouteSummary`, `EtrikeRouteDetail`, `EtrikeStop`, `EtrikeVehicle`, `EtrikeWait`, plus `NearbyDriversResponse.minimumFare` (ruling D-1 below). If any are missing, stop and report. Do not edit OpenAPI in this plan.
- No new dependencies. MaterialCommunityIcons ships in `@expo/vector-icons`, which the app already has.
- OpenAPI-first stays with Plan A (`lib/api-spec/openapi.yaml`, then `pnpm --filter @workspace/api-spec run codegen`). This plan only consumes the generated client.
- Installed passenger vc6, C-trike Driver (trike) v5 and LGU Driver (driver) v8 must keep working. This plan ships a new passenger build only and changes no server code.
- `/fixed-loop/*` responses stay byte-identical: no server change here, and the e-jeep booking flow is reused unchanged.
- The header values `ejeep-driver` / `trike-driver` are unchanged; the passenger app sends neither.
- E-trike polling is `ETRIKE_POLL_MS = 10_000`, while the screen is visible (`useScreenVisible`). C-trike nearby polling is `CTRIKE_POLL_MS = 10_000` with `CTRIKE_NEARBY_RADIUS_KM = 10`. The twin-stop radius is `ETRIKE_TWIN_STOP_RADIUS_M = 100`.
- `/api/etrike/*` is never added to `lib/query-persist-rules.ts`. The `/api/loops` rule is removed.
- Copy is exact from contract §5: cards `E-jeep`/`Timetable · LGU`, `E-trike`/`Hop on · LGU`, `C-trike`/`Ride now · Private`. Fare line: `₱{fare}, pay on board. Student, senior and PWD discounts apply on board.` Wait copy: `Waiting at {stop} · {mm} min left`, `An e-trike reached your stop`, `Your wait ended after 20 minutes`, `Wait cancelled`. Also `No e-trike on this route right now` and `Next e-trike in about {n} min`.
- Requests to `/drivers/nearby`, `/trips/fare-estimate` and `/trips` send `vehicleClass: "ctrike"` only.
- Test commands: `pnpm --filter @workspace/mobile test`; one file: `pnpm --filter @workspace/mobile exec tsx --test lib/<name>.test.ts`; typecheck: `npx tsc --build` at the repo root, then `pnpm --filter @workspace/mobile run typecheck`.
- Every commit ends with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Use `git commit -m "<subject>" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.
- Never push, merge, deploy, build a store or pilot binary, or contact production (`api.moveapayao.com`). Phone tests use the local API only.

## Review Focus

1. **The location is not known yet.** While the GPS is still on the Apayao-centre fallback, or permission is denied, the "nearest stop" must not be chosen from the fallback point. Pinned by `pickDefaultStop: fallback or missing location picks nothing` (Task 3).
2. **Twin stops on an out-and-back route.** When the nearest stop has an opposite-direction twin within 100 m, the app must ask which direction, not guess; two same-direction stops close together must not ask. Pinned by `pickDefaultStop: twin within 100 m asks; 101 m does not` and `pickDefaultStop: same-direction neighbour does not ask` (Task 3). The rule is `<= 100`; the tests pin 99 m vs 101 m, not the float-exact boundary.
3. **A full e-trike.** The ETA must not promise a ride on an e-trike marked full (spec anti-goal: a passenger left at the stop). Pinned by `etrikeEtaLine: ignores full e-trikes` and `etrikeEtaLine: all full` (Task 3).
4. **"I'm waiting" retried after a timeout or offline.** A retry at the same stop reuses its `clientRequestId`; a different stop gets a new one. A `409 ALREADY_WAITING` shows the returned wait, not an error. Pinned by `waitRequestId` and `createWaitFailure` tests (Task 4).
5. **The Classic tab bar adds any file left in `app/(tabs)` as a tab.** A forgotten `trips.tsx` or `routes.tsx` would bring the old Book or Routes tab back on Android. Pinned by `app/(tabs) holds only the tab screens` (Task 9).

## Contract Ledger (rulings this plan needs; the coordinator records them in the contract)

- **D-1 (blocking; now recorded in contract §1 and §3 and in `2026-12-22-lgu-a-server.md` Task 2 / R8):** `NearbyDriversResponse` gains a required `minimumFare: number` = `(await getActiveFarePolicy()).minimumFare` (`routes/fare-policy.ts`; with no policy row it is `DEFAULT_FARE_POLICY.minimumFare` = 40; the column is `doublePrecision`, already a number). It is set on every 200 branch of `GET /drivers/nearby` in `artifacts/api-server/src/routes/drivers.ts`: the empty-geo return (~line 468), the no-eligible return (~line 484), the final `res.json` (~line 515), and the new `vehicleClass=etrike` early return that Plan A1 adds. The contract line "`vehicleClass=etrike` → `{ drivers: [] }`" becomes `{ drivers: [], source: "redis_geo", minimumFare }`. It is additive, and vc6 ignores it. Without it, the pop-up has no source for "from ₱X": `GET /admin/fare-policy` is admin-only, and `POST /trips/fare-estimate` needs a destination and makes a billed Google call.
- **D-2:** Fares are formatted with the existing `formatReceiptPeso`, so `₱{fare}` renders as `₱15.00`. Wait minutes `{mm}` = `ceil(ms left / 60 000)`, never below 1. ETA minutes `{n}` = `round(etaSeconds / 60)`, never below 1.
- **D-3 (app-private copy):** Two added ETA strings: `E-trikes on this route are full right now` (every live e-trike is full) and `An e-trike is starting soon` (live e-trikes, none with an ETA to the stop yet); and the `ACTIVE_TRIP` alert `C-trike ride in progress` / `You can wait for an e-trike after your c-trike ride ends.`. No other surface shows e-trike ETAs or passenger waits, so these stay in this app; if one ever does, the coordinator moves them to contract §5.
- **D-4 (reduced copy, owner to see):** Spec §5.6 "Juan accepted, 3 min away" has no server ETA: `TripDriver` has `fullName` but no ETA or location. The app computes the minutes from the live tracking location with the contract §2 leg fallback (straight-line metres × 1.3 at 20 km/h, `round`, never below 1). With no location yet it shows `Juan accepted`. A server driver-to-pickup ETA is out of contract and deferred. Recorded for the owner in contract §6 "Recorded deviations".

---

### Task 1: Remove the dead screens and the `/api/loops` persist rule

**Files:**
- Delete: `artifacts/mobile/components/OnDemandHomeScreen.tsx`, `artifacts/mobile/components/OnDemandRoutesScreen.tsx`, `artifacts/mobile/app/route/[id].tsx`
- Modify: `artifacts/mobile/app/_layout.tsx` (remove `<Stack.Screen name="route/[id]" …/>`), `artifacts/mobile/lib/query-persist-rules.ts` (remove `/^\/api\/loops(\/\d+)?$/`)
- Test: `artifacts/mobile/lib/offline.test.ts`

**Interfaces:** Consumes nothing new. Produces an allowlist without `/api/loops`.

- [ ] **Step 1: Check the precondition.** Run `git fetch origin && git switch -c feat/lgu-passenger-app origin/main`, then:
  `grep -cE "useListEtrikeRoutes|useGetEtrikeRoute|useCreateEtrikeWait|useCancelEtrikeWait|useGetCurrentEtrikeWait" lib/api-client-react/src/generated/api.ts` (expect a non-zero count, all five present).
  `grep -A4 "export interface NearbyDriversResponse" lib/api-client-react/src/generated/api.schemas.ts | grep -c "minimumFare: number"` (expect 1; a bare grep for `minimumFare` matches the fare-policy types and proves nothing).
  If anything is missing, stop.
- [ ] **Step 2: Write the failing test.** In `shouldPersistQuery`, move `["/api/loops"]` and `["/api/loops/3"]` from the "persists allowlisted queries" list to the "never persists" list.
- [ ] **Step 3: Run it.** `pnpm --filter @workspace/mobile exec tsx --test lib/offline.test.ts`. Expected: FAIL on `["/api/loops"]`.
- [ ] **Step 4: Implement.** Delete the regex line and the three files, and remove the `route/[id]` stack entry. Check `git grep -n "OnDemandHomeScreen\|OnDemandRoutesScreen\|route/\[id\]\|/route/" artifacts/mobile`: it must print nothing.
- [ ] **Step 5: Run.** The same test, then the typecheck commands. Expected: PASS, and no type errors.
- [ ] **Step 6: Commit.** `git add -A artifacts/mobile/components/OnDemandHomeScreen.tsx artifacts/mobile/components/OnDemandRoutesScreen.tsx "artifacts/mobile/app/route/[id].tsx" artifacts/mobile/app/_layout.tsx artifacts/mobile/lib/query-persist-rules.ts artifacts/mobile/lib/offline.test.ts`, then `git commit -m "chore(mobile): remove dead on-demand screens and loops cache rule" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 2: Vehicle icons, map pins and RouteMap extensions

**Files:**
- Create: `artifacts/mobile/lib/vehicle-icon.ts`, a byte-for-byte copy of `artifacts/driver/lib/vehicle-icon.ts`.
- Create: `artifacts/mobile/lib/vehicle-icon.test.ts`, a copy of `artifacts/driver/lib/vehicle-icon.test.ts` plus the parity test below.
- Create: `artifacts/mobile/lib/map-pins.ts`, `artifacts/mobile/lib/map-pins.test.ts`.
- Modify: `artifacts/mobile/components/RouteMap.tsx`, `artifacts/mobile/components/OnDemandBookingScreen.tsx` (call site only), `artifacts/mobile/app/trip/[id]/track.tsx` and `artifacts/mobile/components/FixedLoopVehicleCard.tsx` (pass `driverKind`).

**Interfaces:**
- Consumes: `EtrikeStop`, `EtrikeVehicle`, `NearbyDriver` (generated types); `decodeRoutePolyline` (from `@workspace/api-client-react`).
- Produces in `lib/map-pins.ts`:
  ```ts
  export interface MapStopPin { id: number; name: string; latitude: number; longitude: number; badge: string; selected: boolean; accessibilityLabel: string }
  export interface MapVehiclePin { id: string; latitude: number; longitude: number; kind: VehicleKind; label: string; accessibilityLabel: string }
  export function etrikeStopPins(stops: readonly EtrikeStop[], selectedStopId: number | null): MapStopPin[]
  export function etrikeVehiclePins(vehicles: readonly EtrikeVehicle[]): MapVehiclePin[]
  export function ctrikeVehiclePins(drivers: readonly NearbyDriver[]): MapVehiclePin[]
  ```
- Produces in `RouteMap` props: `nearbyDrivers`, `NearbyDriverPin` and `onDriverPress` are removed. These are added:
  `vehicles?: MapVehiclePin[]`, `onVehiclePress?: (id: string) => void`, `stops?: MapStopPin[]`, `onStopPress?: (id: number) => void`, `pathPolyline?: string | null`, `driverKind?: VehicleKind` (default `"unknown"`).

- [ ] **Step 1: Write the failing tests.**
  ```ts
  // vehicle-icon.test.ts (added to the copied driver tests)
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
  test("matches the driver app's mapping", () => {
    assert.equal(read("./vehicle-icon.ts"), read("../../driver/lib/vehicle-icon.ts"));
  });
  // map-pins.test.ts
  const stop = (o: Partial<EtrikeStop>): EtrikeStop => ({ id: 1, name: "Plaza", sequence: 1, lat: 18.1, lon: 121.1, isEnd: false, directionLabel: "towards Luna", waitingCount: 0, ...o });
  test("etrikeStopPins", () => {
    const pins = etrikeStopPins([stop({ id: 1, waitingCount: 3 }), stop({ id: 2, name: "School" })], 2);
    assert.deepEqual(pins.map((p) => [p.id, p.badge, p.selected, p.latitude, p.longitude]),
      [[1, "3 waiting", false, 18.1, 121.1], [2, "", true, 18.1, 121.1]]);
    assert.deepEqual(pins.map((p) => p.accessibilityLabel),
      ["Plaza, towards Luna, 3 waiting", "School, towards Luna, nobody waiting"]);
  });
  test("etrikeVehiclePins", () => {
    const v = { lat: 18, lon: 121, lastStopId: null, etas: [] };
    const pins = etrikeVehiclePins([
      { ...v, id: 7, plateNumber: "AB 123", full: false }, { ...v, id: 8, plateNumber: null, full: true },
      { ...v, id: 9, plateNumber: "CD 456", full: true }, { ...v, id: 10, plateNumber: null, full: false },
    ]);
    assert.deepEqual(pins.map((p) => [p.id, p.kind, p.label, p.accessibilityLabel]), [
      ["etrike-7", "etrike", "AB 123", "E-trike AB 123"], ["etrike-8", "etrike", "E-trike · Full", "E-trike, full"],
      ["etrike-9", "etrike", "CD 456 · Full", "E-trike CD 456, full"], ["etrike-10", "etrike", "E-trike", "E-trike"]]);
  });
  test("ctrikeVehiclePins skips missing coordinates and non-c-trikes", () => {
    const d = { vehicleType: "c-trike", isAvailable: true, rating: 5, isNewDriver: false, distanceKm: 1, currentLat: 18, currentLon: 121 };
    const pins = ctrikeVehiclePins([
      { ...d, userId: "a", serviceClass: "ctrike" }, { ...d, userId: "b", serviceClass: "etrike" },
      { ...d, userId: "c", serviceClass: "ctrike", currentLat: null },
    ]);
    assert.deepEqual(pins.map((p) => [p.id, p.kind, p.label]), [["a", "ctrike", "Available c-trike"]]);
  });
  ```
- [ ] **Step 2: Run them.** `pnpm --filter @workspace/mobile exec tsx --test lib/vehicle-icon.test.ts lib/map-pins.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement.**
  - `lib/vehicle-icon.ts`: copy the driver file unchanged.
  - `lib/map-pins.ts`, with the values the tests pin:
    - e-trike pin `id = "etrike-" + id`; `label = (plateNumber ?? "E-trike") + (full ? " · Full" : "")`; `accessibilityLabel = "E-trike" + (plateNumber ? " " + plateNumber : "") + (full ? ", full" : "")`;
    - c-trike pins drop `serviceClass` `"etrike"` and `"ejeep"`;
    - `kind = vehicleKind({ serviceClass, vehicleType })`;
    - `accessibilityLabel = "Available c-trike"`.
  - `RouteMap.tsx`:
    - Draw `pathPolyline`, decoded, whenever it has 2 or more points. Use `strokeColor={colors.primary}`, `strokeWidth={4}`, `zIndex={0}`, independent of route mode.
    - Stop markers: a 28 dp circle. Selected: `colors.primary` fill. Unselected: `colors.card` fill with a `colors.primary` border. Show `badge` above the circle when it is non-empty. `onPress` calls `onStopPress(id)`. `accessibilityLabel={pin.accessibilityLabel}` on the `Marker`, as the terminal markers do.
    - Vehicle markers: the existing `etrikePin` style, with `<MaterialCommunityIcons name={vehicleIconName({ serviceClass: pin.kind })} size={16} />`. `title={label}`, `accessibilityLabel={pin.accessibilityLabel}`; `onPress` calls `onVehiclePress(id)`.
    - The `driver` marker uses `vehicleIconName({ serviceClass: driverKind })` the same way.
    - Add `const isFramedMode = isRouteMode || (stops?.length ?? 0) > 0`. It replaces `isRouteMode` in the auto-centre effect and in `shouldShowRecenter`. `framePoints` include the stops.
    - Update the doc comment: nearby mode shows c-trikes.
  - `OnDemandBookingScreen.tsx`: delete `driverPins`. Pass `vehicles={bothSet ? undefined : ctrikeVehiclePins(nearbyData?.drivers ?? [])}`.
  - `track.tsx`: pass `driverKind={vehicleKind({ serviceClass: trip.vehicleClass, vehicleType: data?.driver?.vehicleType })}`.
  - `FixedLoopVehicleCard.tsx`: pass `driverKind="ejeep"` to its `RouteMap` (otherwise the e-jeep pin falls back to the `unknown` car glyph).
- [ ] **Step 4: Run.** The two test files, then typecheck. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/mobile/lib/vehicle-icon.ts artifacts/mobile/lib/vehicle-icon.test.ts artifacts/mobile/lib/map-pins.ts artifacts/mobile/lib/map-pins.test.ts artifacts/mobile/components/RouteMap.tsx artifacts/mobile/components/OnDemandBookingScreen.tsx "artifacts/mobile/app/trip/[id]/track.tsx" artifacts/mobile/components/FixedLoopVehicleCard.tsx`, then `git commit -m "feat(mobile): typed vehicle pins, stop pins and path line on RouteMap" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 3: E-trike route logic (fare, ETA, route line, default stop)

**Files:** Create `artifacts/mobile/lib/etrike-route.ts`. Test: `artifacts/mobile/lib/etrike-route.test.ts`.

**Interfaces:**
- Consumes: `EtrikeStop`, `EtrikeVehicle`, `EtrikeRouteSummary`; `distanceMeters` (`lib/terminal-pickup.ts`); `formatReceiptPeso` (`lib/receipt-view.ts`).
- Produces:
  ```ts
  export const ETRIKE_POLL_MS = 10_000;
  export const ETRIKE_TWIN_STOP_RADIUS_M = 100;
  export const NO_ETRIKE_COPY = "No e-trike on this route right now";
  export function etrikeFareLine(fare: number): string
  export function etrikeEtaLine(vehicles: readonly EtrikeVehicle[], stopId: number): string
  export function etrikeRouteSubtitle(route: Pick<EtrikeRouteSummary, "fare" | "liveVehicleCount">): string
  export type DefaultStop = { kind: "none" } | { kind: "stop"; stopId: number } | { kind: "ask"; stopIds: number[] };
  export function pickDefaultStop(stops: readonly EtrikeStop[], here: { lat: number; lon: number; isFallback: boolean } | null): DefaultStop
  ```

- [ ] **Step 1: Write the failing tests.**
  ```ts
  const v = (o: Partial<EtrikeVehicle>): EtrikeVehicle => ({ id: 1, plateNumber: null, lat: 18, lon: 121, lastStopId: 1, full: false, etas: [], ...o });
  test("etrikeFareLine", () => assert.equal(etrikeFareLine(15),
    "₱15.00, pay on board. Student, senior and PWD discounts apply on board."));
  test("etrikeEtaLine: soonest non-full e-trike", () => {
    assert.equal(etrikeEtaLine([], 5), "No e-trike on this route right now");
    assert.equal(etrikeEtaLine([v({ etas: [{ stopId: 5, etaSeconds: 430 }] }), v({ id: 2, etas: [{ stopId: 5, etaSeconds: 200 }] })], 5), "Next e-trike in about 3 min");
    assert.equal(etrikeEtaLine([v({ etas: [{ stopId: 5, etaSeconds: 20 }] })], 5), "Next e-trike in about 1 min");
  });
  test("etrikeEtaLine: ignores full e-trikes", () =>
    assert.equal(etrikeEtaLine([v({ full: true, etas: [{ stopId: 5, etaSeconds: 60 }] }), v({ id: 2, etas: [{ stopId: 5, etaSeconds: 600 }] })], 5), "Next e-trike in about 10 min"));
  test("etrikeEtaLine: all full", () =>
    assert.equal(etrikeEtaLine([v({ full: true, etas: [{ stopId: 5, etaSeconds: 60 }] })], 5), "E-trikes on this route are full right now"));
  test("etrikeEtaLine: starting soon", () =>
    assert.equal(etrikeEtaLine([v({ etas: [] })], 5), "An e-trike is starting soon"));
  test("etrikeRouteSubtitle", () => {
    assert.equal(etrikeRouteSubtitle({ fare: 15, liveVehicleCount: 0 }), "₱15.00 · No e-trike right now");
    assert.equal(etrikeRouteSubtitle({ fare: 15, liveVehicleCount: 1 }), "₱15.00 · 1 e-trike on the route");
    assert.equal(etrikeRouteSubtitle({ fare: 15, liveVehicleCount: 2 }), "₱15.00 · 2 e-trikes on the route");
  });
  const s = (id: number, lat: number, sequence = id, directionLabel = "towards X") => ({ id, name: `S${id}`, sequence, lat, lon: 121, isEnd: false, directionLabel, waitingCount: 0 });
  test("pickDefaultStop: fallback or missing location picks nothing", () => {
    assert.deepEqual(pickDefaultStop([s(1, 18)], null), { kind: "none" });
    assert.deepEqual(pickDefaultStop([s(1, 18)], { lat: 18, lon: 121, isFallback: true }), { kind: "none" });
    assert.deepEqual(pickDefaultStop([], { lat: 18, lon: 121, isFallback: false }), { kind: "none" });
  });
  test("pickDefaultStop: nearest stop", () =>
    assert.deepEqual(pickDefaultStop([s(1, 18.01), s(2, 18.0)], { lat: 18, lon: 121, isFallback: false }), { kind: "stop", stopId: 2 }));
  test("pickDefaultStop: twin within 100 m asks; 101 m does not", () => {
    const here = { lat: 18, lon: 121, isFallback: false };
    assert.deepEqual(pickDefaultStop([s(9, 18.00089, 9, "towards Y"), s(2, 18.0, 2)], here), { kind: "ask", stopIds: [2, 9] }); // ~99 m apart, sorted by sequence
    assert.deepEqual(pickDefaultStop([s(9, 18.00091, 9, "towards Y"), s(2, 18.0, 2)], here), { kind: "stop", stopId: 2 }); // ~101 m
  });
  test("pickDefaultStop: same-direction neighbour does not ask", () =>
    assert.deepEqual(pickDefaultStop([s(3, 18.00045, 3), s(2, 18.0, 2)], { lat: 18, lon: 121, isFallback: false }), { kind: "stop", stopId: 2 })); // ~50 m, both "towards X"
  ```
- [ ] **Step 2: Run them.** `pnpm --filter @workspace/mobile exec tsx --test lib/etrike-route.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement** the signatures above.
  - ETA: take the minimum `etaSeconds` over non-full vehicles' `etas` for `stopId`. `n = Math.max(1, Math.round(s / 60))`. With no live vehicles, use `NO_ETRIKE_COPY`. If every vehicle is full, use the all-full string; otherwise use the starting-soon string.
  - Default stop:
    - The nearest stop is the smallest `distanceMeters`; on a tie, the lower `sequence`.
    - Its twins are the other stops with `distanceMeters(nearest, s) <= ETRIKE_TWIN_STOP_RADIUS_M` and a `directionLabel` different from the nearest stop's.
    - When there are twins, return `ask` with the nearest stop plus its twins, sorted by `sequence`.
- [ ] **Step 4: Run.** The same command. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/mobile/lib/etrike-route.ts artifacts/mobile/lib/etrike-route.test.ts`, then `git commit -m "feat(mobile): e-trike fare, ETA and nearest-stop logic" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 4: E-trike wait logic (states, request id, errors, announcement)

**Files:** Create `artifacts/mobile/lib/etrike-wait.ts`. Test: `artifacts/mobile/lib/etrike-wait.test.ts`.

**Interfaces:**
- Consumes: `EtrikeWait`; `offlineAwareErrorMessage` (`lib/offline-errors.ts`).
- Produces:
  ```ts
  export const WAIT_COPY = { served: "An e-trike reached your stop", expired: "Your wait ended after 20 minutes", cancelled: "Wait cancelled", otherRoute: "You are waiting on another e-trike route." } as const;
  export interface EtrikeWaitView { state: "none" | "waiting" | "served" | "expired" | "cancelled" | "other_route"; text: string | null; canStartWait: boolean; canCancel: boolean }
  export function etrikeWaitView(wait: EtrikeWait | null, routeId: number, stopName: (stopId: number) => string | undefined, nowMs: number): EtrikeWaitView
  export function waitRequestId(current: { stopId: number; id: string } | null, stopId: number, makeId: () => string): { stopId: number; id: string }
  export type CreateWaitFailure = { kind: "already_waiting"; wait: EtrikeWait } | { kind: "active_trip" } | { kind: "error"; message: string };
  export function createWaitFailure(error: unknown): CreateWaitFailure
  export function waitAnnouncement(prev: EtrikeWait | null, next: EtrikeWait | null): string | null
  ```

- [ ] **Step 1: Write the failing tests.**
  ```ts
  const NOW = Date.parse("2026-12-22T08:00:00Z");
  const w = (o: Partial<EtrikeWait>): EtrikeWait => ({ id: 4, routeId: 1, stopId: 3, status: "waiting", createdAt: "2026-12-22T07:50:00Z", expiresAt: new Date(NOW + 12.5 * 60_000).toISOString(), endedAt: null, endedReason: null, ...o });
  const names = (id: number) => (id === 3 ? "Plaza" : undefined);
  test("waiting shows stop and minutes left, never below 1", () => {
    assert.deepEqual(etrikeWaitView(w({}), 1, names, NOW), { state: "waiting", text: "Waiting at Plaza · 13 min left", canStartWait: false, canCancel: true });
    assert.equal(etrikeWaitView(w({ expiresAt: new Date(NOW + 20_000).toISOString() }), 1, names, NOW).text, "Waiting at Plaza · 1 min left");
    assert.equal(etrikeWaitView(w({ expiresAt: new Date(NOW - 5_000).toISOString() }), 1, names, NOW).text, "Waiting at Plaza · 1 min left");
  });
  test("ended states", () => {
    for (const [status, text] of [["served", "An e-trike reached your stop"], ["expired", "Your wait ended after 20 minutes"], ["cancelled", "Wait cancelled"]] as const)
      assert.deepEqual(etrikeWaitView(w({ status }), 1, names, NOW), { state: status, text, canStartWait: true, canCancel: false });
    assert.deepEqual(etrikeWaitView(null, 1, names, NOW), { state: "none", text: null, canStartWait: true, canCancel: false });
  });
  test("a wait on another route", () => {
    assert.deepEqual(etrikeWaitView(w({ routeId: 2 }), 1, names, NOW), { state: "other_route", text: "You are waiting on another e-trike route.", canStartWait: false, canCancel: false });
    assert.equal(etrikeWaitView(w({ routeId: 2, status: "served" }), 1, names, NOW).state, "none");
  });
  test("waitRequestId reuses the id only for the same stop", () => {
    let n = 0; const make = () => `id-${++n}`;
    const a = waitRequestId(null, 3, make);
    assert.deepEqual(a, { stopId: 3, id: "id-1" });
    assert.equal(waitRequestId(a, 3, make), a);
    assert.deepEqual(waitRequestId(a, 4, make), { stopId: 4, id: "id-2" });
  });
  test("createWaitFailure", () => {
    const wait = w({});
    assert.deepEqual(createWaitFailure({ status: 409, data: { code: "ALREADY_WAITING", wait } }), { kind: "already_waiting", wait });
    assert.deepEqual(createWaitFailure({ status: 409, data: { code: "ACTIVE_TRIP" } }), { kind: "active_trip" });
    assert.deepEqual(createWaitFailure({ status: 500, data: { error: "Server down" } }), { kind: "error", message: "Server down" });
    assert.deepEqual(createWaitFailure({}), { kind: "error", message: "Could not save your wait. Try again." });
  });
  test("waitAnnouncement only on the same wait leaving waiting", () => {
    assert.equal(waitAnnouncement(w({}), w({ status: "served" })), "An e-trike reached your stop");
    assert.equal(waitAnnouncement(w({}), w({ status: "expired" })), "Your wait ended after 20 minutes");
    assert.equal(waitAnnouncement(w({}), null), null);
    assert.equal(waitAnnouncement(null, w({})), null);
    assert.equal(waitAnnouncement(w({}), w({ id: 5, status: "served" })), null);
  });
  ```
- [ ] **Step 2: Run them.** `pnpm --filter @workspace/mobile exec tsx --test lib/etrike-wait.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement.**
  - Minutes left: `Math.max(1, Math.ceil((Date.parse(expiresAt) - nowMs) / 60_000))`.
  - An unknown stop name renders as `your stop`.
  - A wait on another route counts only while its status is `waiting`.
  - `createWaitFailure` reads `status` and `data` from the error (the shape of `ApiError`). Its fallback is `offlineAwareErrorMessage(error, "Could not save your wait. Try again.")`.
- [ ] **Step 4: Run.** The same command. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/mobile/lib/etrike-wait.ts artifacts/mobile/lib/etrike-wait.test.ts`, then `git commit -m "feat(mobile): e-trike wait states and idempotent request ids" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 5: E-trike screens (route list and route screen)

**Files:**
- Create: `artifacts/mobile/app/etrike/index.tsx`, `artifacts/mobile/app/etrike/[id].tsx`, `artifacts/mobile/components/EtrikeWaitPanel.tsx`.
- Modify: `artifacts/mobile/app/_layout.tsx` (add `etrike/index` and `etrike/[id]`, both `{ headerShown: false, presentation: "card" }`).
- Test: `artifacts/mobile/lib/offline.test.ts`.

**Interfaces:**
- Consumes:
  - `useListEtrikeRoutes` / `getListEtrikeRoutesQueryKey()`, `useGetEtrikeRoute` / `getGetEtrikeRouteQueryKey(id)`, `useGetCurrentEtrikeWait` / `getGetCurrentEtrikeWaitQueryKey()`, `useCreateEtrikeWait` (`mutate({ data: { routeId, stopId, clientRequestId } })`), `useCancelEtrikeWait` (`mutate({ id })`).
  - Tasks 2–4 exports.
  - `useScreenVisible` (`hooks/useTripChat.ts`), `useLocation` (`hooks/useLocation.ts`), `uuidV4` (`lib/cancel-reasons.ts`).
- Produces: routes `/etrike` and `/etrike/[id]`. `EtrikeWaitPanel({ view, onWait, onCancel, waitPending, cancelPending, stopSelected })`.

- [ ] **Step 1: Write the guard test.** In the "never persists" list add `["/api/etrike/routes"]`, `["/api/etrike/routes/3"]` and `["/api/etrike/waits/current"]`.
- [ ] **Step 2: Run it.** `pnpm --filter @workspace/mobile exec tsx --test lib/offline.test.ts`. Expected: PASS. This is a guard, and it must stay passing after this task.
- [ ] **Step 3: Implement `app/etrike/index.tsx`.**
  - `<Screen>` with `ScreenHeader title="E-trike routes" subtitle="Hop on along the route. Pay on board." onBack={router.back}`.
  - Routes come from `useListEtrikeRoutes` with `refetchInterval: visible ? ETRIKE_POLL_MS : false`.
  - Each route is a `ListRow`: `title=name`, `subtitle=etrikeRouteSubtitle(route)`. It opens `/etrike/${id}`.
  - Empty: `EmptyState icon="map" title="No e-trike routes yet" body="Routes appear here once the LGU adds them."`.
  - Error: `ErrorState title="Could not load routes" message="Check your connection and try again."`.
- [ ] **Step 4: Implement `app/etrike/[id].tsx`.**
  - Polling: the route detail and the current wait both poll `ETRIKE_POLL_MS` while visible. The wait state comes from `getCurrentEtrikeWait` only; `myWait` is not read.
  - States: `LoadingState` until the detail first loads. A 404 is handled below. Any other error shows `ErrorState title="Could not load this route" message="Check your connection and try again."` with retry (`refetch`).
  - Layout (only once the detail has loaded):
    - A 300 dp `RouteMap`, mounted only after the detail has loaded, because `RouteMap` frames the stops only through `initialRegion`. It gets `pathPolyline`, `stops=etrikeStopPins(...)`, `vehicles=etrikeVehiclePins(...)`, `userLocation` (only when not `isFallback`), and `onStopPress` = select.
    - Below it, a scroll view: route name header; `etrikeFareLine(fare)`; `etrikeEtaLine(vehicles, selectedStopId)` when a stop is selected, else `Tap your stop on the map or in the list.`; the twin prompt; the stop list (`ListRow` per stop, `title=name`, `subtitle={directionLabel} · {n} waiting`; the selected row gets `trailing={<Feather name="check" size={20} color={colors.primary} />}` and `accessibilityLabel` = `{name}, {subtitle}, selected`); the `EtrikeWaitPanel`.
  - Default stop: evaluate `pickDefaultStop(stops, { lat, lon, isFallback })` when route data exists, `!location.loading`, and the `defaultAppliedRef` latch is unset; re-evaluate when `isFallback` turns false. Set the latch only when the result is `stop` or `ask`, or when the passenger taps a stop; a `none` (for example, GPS still on the fallback) leaves it unset so a later real fix still selects a stop.
    - `stop`: selects it.
    - `ask`: shows a `Card` titled `Which way are you going?`. It has one block `ChoiceChip` per candidate (`label=directionLabel`, `description=name`). Choosing one selects that stop and hides the prompt.
    - A tap anywhere selects the stop and hides the prompt.
  - I'm waiting:
    - Set `requestRef.current = waitRequestId(requestRef.current, selectedStopId, uuidV4)` and mutate.
    - Success: `setQueryData(getGetCurrentEtrikeWaitQueryKey(), res)`, invalidate the route key, `requestRef.current = null`.
    - Error, by `createWaitFailure`:
      - `already_waiting`: set the query data to `{ wait }` and clear the ref.
      - `active_trip`: `Alert.alert("C-trike ride in progress", "You can wait for an e-trike after your c-trike ride ends.")` and clear the ref.
      - `error`: `Alert.alert("Could not save your wait", message)` and keep the ref, so a retry is idempotent.
  - Cancel: `cancelEtrikeWait.mutate({ id: wait.id })`; on success set the query data to `{ wait }` and invalidate `getGetEtrikeRouteQueryKey(routeId)` (the screen's route id) so the stop's waiting count drops at once. There is no confirm dialog (cancel is idempotent).
  - The panel shows `etrikeWaitView(...)` text, the `I'm waiting` button (enabled when `canStartWait && selectedStopId != null`) and the `Cancel` button (when `canCancel`).
  - On every wait change, `waitAnnouncement(prev, next)`: when it returns text, call `AccessibilityInfo.announceForAccessibility(text)`; on `served`, also `Haptics.notificationAsync(Success)`.
  - A 404 from the route (`error.status === 404`) shows `EmptyState title="This route is not running" body="Choose another route."` with action `Back`.
- [ ] **Step 5: Run.** `pnpm --filter @workspace/mobile test`, then typecheck. Expected: PASS.
- [ ] **Step 6: Commit.** `git add artifacts/mobile/app/etrike artifacts/mobile/components/EtrikeWaitPanel.tsx artifacts/mobile/app/_layout.tsx artifacts/mobile/lib/offline.test.ts`, then `git commit -m "feat(mobile): e-trike route list and route screen with I'm waiting" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 6: C-trike view model (pop-up, nearby count, trip copy)

**Files:** Create `artifacts/mobile/lib/ctrike-view.ts`. Test: `artifacts/mobile/lib/ctrike-view.test.ts`.

**Interfaces:**
- Consumes: `NearbyDriver`; `formatReceiptPeso`; `distanceMeters` (`lib/terminal-pickup.ts`).
- Note: GET /drivers/nearby sends `firstName` and `isNewDriver`, never the full name or trip count; `fullName` is a deprecated first-name-only alias (owner decision 2026-12-23, see contract section 6 "Recorded deviations").
- Produces:
  ```ts
  export const CTRIKE_NEARBY_RADIUS_KM = 10;
  export const CTRIKE_POLL_MS = 10_000;
  export interface CtrikePopupView { firstName: string; photoUrl: string | null; ratingText: string; plateText: string; colourText: string | null; distanceText: string; fromFareText: string | null; accessibilityLabel: string }
  export function ctrikePopupView(driver: NearbyDriver, minimumFare: number | null | undefined): CtrikePopupView
  export function ctrikeNearbyLabel(count: number): string
  // Takes Trip.requestedClass (always set at booking), never Trip.vehicleClass (null until a driver holds the offer).
  export function tripSearchingTitle(requestedClass: string | null | undefined): string
  export function tripNoDriverTitle(requestedClass: string | null | undefined): string
  export function pickupEtaSeconds(driver: { lat: number; lon: number }, pickup: { lat: number; lon: number }): number
  export function tripAcceptedTitle(fullName: string | null | undefined, etaSeconds: number | null): string
  ```

- [ ] **Step 1: Write the failing tests.**
  ```ts
  const juan: NearbyDriver = { userId: "u1", vehicleType: "c-trike", serviceClass: "ctrike", isAvailable: true, firstName: "Juan", fullName: "Juan", avatarUrl: "https://x/a.jpg", rating: 4.76, isNewDriver: false, plateNumber: "ABC 123", vehicleColor: "Red", distanceKm: 0.346, currentLat: 18, currentLon: 121 };
  test("ctrikePopupView", () => assert.deepEqual(ctrikePopupView(juan, 40), {
    firstName: "Juan", photoUrl: "https://x/a.jpg", ratingText: "4.8 ★", plateText: "ABC 123", colourText: "Red",
    distanceText: "350 m away", fromFareText: "from ₱40.00",
    accessibilityLabel: "Juan, rating 4.8, plate ABC 123, Red, 350 m away, from ₱40.00" }));
  test("ctrikePopupView fallbacks", () => {
    const v = ctrikePopupView({ ...juan, firstName: null, fullName: "  ", avatarUrl: null, isNewDriver: true, plateNumber: null, vehicleColor: null, distanceKm: 2.345 }, undefined);
    assert.deepEqual([v.firstName, v.photoUrl, v.ratingText, v.plateText, v.colourText, v.distanceText, v.fromFareText],
      ["C-trike driver", null, "New driver", "Plate not set", null, "2.3 km away", null]);
    assert.equal(v.accessibilityLabel, "C-trike driver, New driver, plate not set, 2.3 km away");
    assert.deepEqual([0.996, 0.004].map((km) => ctrikePopupView({ ...juan, distanceKm: km }, 40).distanceText), ["1.0 km away", "10 m away"]);
  });
  test("ctrikeNearbyLabel", () => assert.deepEqual([0, 1, 3].map(ctrikeNearbyLabel), ["0 c-trikes nearby", "1 c-trike nearby", "3 c-trikes nearby"]));
  test("trip copy", () => {
    assert.deepEqual(["ctrike", "any", "etrike", null, undefined].map(tripSearchingTitle),
      ["Finding a c-trike…", "Finding a c-trike…", "Looking for a driver…", "Finding a c-trike…", "Finding a c-trike…"]);
    assert.deepEqual(["ctrike", "any", "etrike", null, undefined].map(tripNoDriverTitle),
      ["No c-trike available", "No c-trike available", "No driver available", "No c-trike available", "No c-trike available"]);
  });
  test("accepted copy", () => {
    assert.equal(tripAcceptedTitle("Juan Dela Cruz", 170), "Juan accepted, 3 min away");
    assert.equal(tripAcceptedTitle("Juan", 10), "Juan accepted, 1 min away");
    assert.equal(tripAcceptedTitle("Juan", null), "Juan accepted");
    assert.equal(tripAcceptedTitle("  ", null), "Your driver accepted");
    assert.equal(tripAcceptedTitle(null, 300), "Your driver accepted, 5 min away");
    // 1 000 m straight line × 1.3 at 20 km/h = 234 s
    assert.equal(Math.round(pickupEtaSeconds({ lat: 18, lon: 121 }, { lat: 18 + 1000 / 111_195, lon: 121 })), 234);
  });
  ```
- [ ] **Step 2: Run them.** `pnpm --filter @workspace/mobile exec tsx --test lib/ctrike-view.test.ts`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement.**
  - The first name is `firstName` (first whitespace token, trimmed); only when it is missing, for an older server, the first whitespace token of the trimmed `fullName`; else `C-trike driver`.
  - Rating text: `rating.toFixed(1) + " ★"`, or `New driver` when `isNewDriver` is true. In the accessibility label it reads `rating 4.8` or `New driver`.
  - Distance: `m = Math.max(10, Math.round(km * 100) * 10)`; when `m < 1000` show `{m} m away`, otherwise `{km.toFixed(1)} km away` (so 0.996 km never reads "1000 m").
  - Trip titles: `"etrike"` gets the generic copy; every other value, including null and undefined, gets the c-trike copy.
  - `pickupEtaSeconds` = `distanceMeters(driver, pickup) * 1.3 / (20_000 / 3600)` (contract §2 leg fallback). `tripAcceptedTitle`: `{first name} accepted`, or `Your driver accepted` when the name is blank; plus `, {n} min away` when `etaSeconds` is a number, `n = Math.max(1, Math.round(etaSeconds / 60))`.
  - `from ${formatReceiptPeso(minimumFare)}` only when `minimumFare` is a finite number.
  - The accessibility label joins these parts with `", "`, skipping the null ones: first name; `rating 4.8` or `New driver`; `plate {plateNumber}` or `plate not set`; colour; distance; the "from" text.
- [ ] **Step 4: Run.** The same command. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/mobile/lib/ctrike-view.ts artifacts/mobile/lib/ctrike-view.test.ts`, then `git commit -m "feat(mobile): c-trike pop-up view model and copy" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 7: C-trike screen (map, pop-up, c-trike-only booking) and copy fixes

**Files:**
- Create: `artifacts/mobile/app/ctrike.tsx` (renders `<OnDemandBookingScreen />`), `artifacts/mobile/components/CtrikeDriverPopup.tsx`.
- Modify: `artifacts/mobile/components/OnDemandBookingScreen.tsx`, `artifacts/mobile/app/_layout.tsx` (add `ctrike`, `{ headerShown: false, presentation: "card" }`), `artifacts/mobile/app/trip/[id].tsx`, `artifacts/mobile/lib/location-gate.ts`.
- Test: `artifacts/mobile/lib/location-gate.test.ts`.

**Interfaces:**
- Consumes: Task 6 exports; `ctrikeVehiclePins`; `NearbyDriversResponse.minimumFare` (D-1); `Trip.requestedClass`, `Trip.pickupLat`/`pickupLon`; `useTripTracking(tripId, enabled)` (`hooks/useTripTracking.ts`, returns `{ location: DriverLocation | null, … }`).
- Produces: route `/ctrike`; `CtrikeDriverPopup({ view, onBook, onClose })`.

- [ ] **Step 1: Write the failing test.** In `location-gate.test.ts`, expect `TRIKE_LOCATION_GATE_BODY === "Turn on location to book a c-trike. MOVE uses it to set your pickup and show your c-trike arriving."`.
- [ ] **Step 2: Run it.** `pnpm --filter @workspace/mobile exec tsx --test lib/location-gate.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `location-gate.ts`: the new body string.
  - `OnDemandBookingScreen.tsx`:
    - Remove `TrikeClass`, `CLASS_CHIPS`, `CLASS_NAME`, `chooseClass`, the "Trike type" section and the `Try any trike` action.
    - Send `vehicleClass: "ctrike"` in nearby, fare-estimate and create. `unmatchedClass` becomes `unmatched: boolean`. The no-match notice reads `No c-trike nearby right now`, with no action.
    - Nearby query: `{ lat, lon, radius: CTRIKE_NEARBY_RADIUS_KM, vehicleClass: "ctrike" }`, with `refetchInterval: visible ? CTRIKE_POLL_MS : false` (`useScreenVisible`).
    - The count pill uses `ctrikeNearbyLabel(n)`. The selected-vehicle card title is `C-trike`. Terminals use `waitingLabel(t, "ctrike")`.
    - The top bar gets a leading `IconButton icon="arrow-left" accessibilityLabel="Back"` (`router.back()`). History moves to the right of the count pill.
    - The sheet bottom padding changes from `TAB_BAR_CLEARANCE` to `spacing.xl`. The gate-cleared announcement reads `Location is on. You can book a c-trike.`.
    - `onVehiclePress(id)` stores a snapshot of that `NearbyDriver` as `popupDriver`. It is not refreshed by later polls, because the booking is not driver-targeted. It also collapses the sheet.
    - `CtrikeDriverPopup` shows `ctrikePopupView(popupDriver, nearbyData?.minimumFare)`: the photo (expo-image, initials fallback), first name, rating, plate, colour, distance, "from" line, `Book` (primary) and `Close`.
    - `Book` clears `popupDriver`, expands the sheet and sets `selectMode("dropoff")`, so the existing pickup default, destination and fare flow continues.
  - `trip/[id].tsx`:
    - "Looking for a driver…" becomes `tripSearchingTitle(trip.requestedClass)`. The "No driver available" notice title becomes `tripNoDriverTitle(trip.requestedClass)`. Not `trip.vehicleClass`: it is null while `requested` and after a released offer.
    - Accepted (D-4): call `useTripTracking(tripId, trip?.status === "accepted" && tripScreenVisible)` unconditionally (the existing `tripScreenVisible` closes the stream when `track.tsx` is on top, so only one stream is open). `eta = location && !location.stale ? pickupEtaSeconds(location, { lat: trip.pickupLat, lon: trip.pickupLon }) : null`. When `trip.status === "accepted"`, show `tripAcceptedTitle(data.driver?.fullName, eta)` as the heading above the driver card, with `accessibilityLiveRegion="polite"`.
- [ ] **Step 4: Run.** `pnpm --filter @workspace/mobile test`, then typecheck. Then `git grep -n "Any trike\|Available E-trike\|vehicleClass: \"any\"\|\"etrike\"" artifacts/mobile/components artifacts/mobile/app`: it must print only the old-trip labels in `app/trip/[id].tsx` and `app/history.tsx`. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/mobile/app/ctrike.tsx artifacts/mobile/components/CtrikeDriverPopup.tsx artifacts/mobile/components/OnDemandBookingScreen.tsx artifacts/mobile/app/_layout.tsx "artifacts/mobile/app/trip/[id].tsx" artifacts/mobile/lib/location-gate.ts artifacts/mobile/lib/location-gate.test.ts`, then `git commit -m "feat(mobile): c-trike map with booking pop-up, c-trike-only requests" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 8: Service choice migration and home card copy

**Files:** Create `artifacts/mobile/lib/service-choice.ts`, `artifacts/mobile/lib/home-cards.ts`. Test: `artifacts/mobile/lib/service-choice.test.ts`.

**Interfaces:**
- Consumes: `VehicleIconName` (Task 2).
- Produces:
  ```ts
  export type ServiceChoice = "ejeep" | "etrike" | "ctrike";
  export function parseServiceChoice(stored: string | null | undefined): ServiceChoice | null
  export interface HomeServiceCard { service: ServiceChoice; title: string; description: string; href: "/ejeep" | "/etrike" | "/ctrike"; icon: VehicleIconName }
  export const HOME_SERVICE_CARDS: readonly HomeServiceCard[]
  export function homeCardAccessibilityLabel(card: HomeServiceCard, lastUsed: ServiceChoice | null): string
  ```

- [ ] **Step 1: Write the failing tests.**
  ```ts
  test("parseServiceChoice reads old 'trike' as c-trike", () => {
    assert.deepEqual(["ejeep", "etrike", "ctrike", "trike"].map(parseServiceChoice), ["ejeep", "etrike", "ctrike", "ctrike"]);
    assert.deepEqual([null, undefined, "", "bus"].map(parseServiceChoice), [null, null, null, null]);
  });
  test("home cards use the contract copy", () => {
    assert.deepEqual(HOME_SERVICE_CARDS.map((c) => [c.service, c.title, c.description, c.href, c.icon]), [
      ["ejeep", "E-jeep", "Timetable · LGU", "/ejeep", "jeepney"],
      ["etrike", "E-trike", "Hop on · LGU", "/etrike", "rickshaw-electric"],
      ["ctrike", "C-trike", "Ride now · Private", "/ctrike", "rickshaw"],
    ]);
    assert.equal(homeCardAccessibilityLabel(HOME_SERVICE_CARDS[0], null), "E-jeep. Timetable, LGU");
    assert.equal(homeCardAccessibilityLabel(HOME_SERVICE_CARDS[2], "ctrike"), "C-trike. Ride now, Private. Last used");
  });
  ```
- [ ] **Step 2: Run them.** `pnpm --filter @workspace/mobile exec tsx --test lib/service-choice.test.ts`. Expected: FAIL (modules missing).
- [ ] **Step 3: Implement** the signatures above.
  - The accessibility label is `{title}. {description with " · " replaced by ", "}`, plus `. Last used` when `lastUsed === card.service`.
  - The migration happens only when the value is read; the old value is not written back.
- [ ] **Step 4: Run.** The same command. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/mobile/lib/service-choice.ts artifacts/mobile/lib/home-cards.ts artifacts/mobile/lib/service-choice.test.ts`, then `git commit -m "feat(mobile): three-service home card copy and choice migration" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 9: Navigation (Home, My rides, Profile tabs; e-jeep screen with stop list)

**Files:**
- Create: `artifacts/mobile/lib/tabs.ts`, `artifacts/mobile/lib/tabs.test.ts`, `artifacts/mobile/app/(tabs)/rides.tsx`, `artifacts/mobile/app/ejeep.tsx`, `artifacts/mobile/components/FixedLoopStopList.tsx`.
- Modify: `artifacts/mobile/app/(tabs)/_layout.tsx`, `artifacts/mobile/app/(tabs)/index.tsx`, `artifacts/mobile/app/_layout.tsx` (add `ejeep`, `{ headerShown: false, presentation: "card" }`), `artifacts/mobile/hooks/useServiceChoice.ts`, `artifacts/mobile/components/FixedLoopBookingScreen.tsx`.
- Delete: `artifacts/mobile/app/(tabs)/trips.tsx`, `artifacts/mobile/app/(tabs)/routes.tsx`, `artifacts/mobile/components/ServiceSwitch.tsx`.

**Interfaces:**
- Consumes: Task 8 exports; `FixedLoopStop`.
- Produces:
  - In `lib/tabs.ts`: `export const PASSENGER_TABS: readonly { name: "index" | "rides" | "profile"; title: string; sf: { default: SFName; selected: SFName }; feather: FeatherName }[]`, with `type SFName = import("expo-symbols").SymbolViewProps["name"]` (a type-only import: `SymbolView name` and `NativeTabs` `Icon sf` require `SFSymbol`, so `string` fails typecheck with TS2322; tsx erases the import, so the node test still runs) and `FeatherName` as a local string-literal union `"home" | "list" | "user"`.
  - `useServiceChoice(): { service: ServiceChoice | null; setService(s: ServiceChoice): void }`.
  - `FixedLoopStopList({ title, road, stops }: { title: string; road: string; stops: readonly FixedLoopStop[] })`.
  - `FixedLoopBookingScreen({ onBack }: { onBack: () => void })`.

- [ ] **Step 1: Write the failing tests.**
  ```ts
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  test("tabs are Home, My rides, Profile", () => {
    assert.deepEqual(PASSENGER_TABS.map((t) => [t.name, t.title, t.sf.default, t.feather]), [
      ["index", "Home", "house", "home"], ["rides", "My rides", "list.bullet.rectangle", "list"], ["profile", "Profile", "person", "user"]]);
  });
  test("app/(tabs) holds only the tab screens", () => {
    assert.deepEqual(readdirSync(new URL("../app/(tabs)/", import.meta.url)).sort(), ["_layout.tsx", "index.tsx", "profile.tsx", "rides.tsx"]);
  });
  test("both tab layouts render from PASSENGER_TABS", () => {
    const src = read("../app/(tabs)/_layout.tsx");
    assert.equal(src.match(/PASSENGER_TABS\.map/g)?.length, 2);
    assert.doesNotMatch(src, /"(trips|routes)"/);
  });
  ```
- [ ] **Step 2: Run them.** `pnpm --filter @workspace/mobile exec tsx --test lib/tabs.test.ts`. Expected: FAIL (module missing; the directory still has `trips.tsx` and `routes.tsx`).
- [ ] **Step 3: Implement.**
  - `PASSENGER_TABS`, with selected symbols `house.fill`, `list.bullet.rectangle.fill` and `person.fill`. `NativeTabLayout` maps it to `NativeTabs.Trigger` (`Icon sf`, `Label`). `ClassicTabLayout` maps it to `Tabs.Screen`: iOS uses `SymbolView name={sf.default}`, others use `Feather name={feather}`. All existing styling is kept.
  - `rides.tsx`: `<Screen tabBar>`, `ScreenHeader title="My rides" size="display"`, and one `Card` with two `ListRow`s:
    - `icon="bookmark" title="E-jeep tickets" subtitle="Your reservations, all in one place"` opens `/reservations`;
    - `icon="clock" title="C-trike trips" subtitle="Trip history and receipts"` opens `/history`.
  - `index.tsx`:
    - Remove the fleet and runs queries, `FixedLoopVehicleCard`, "Plan your trip" and the `Pudtol–Luna fixed loop` line.
    - The display line becomes `How do you want to ride?`, and the `SectionHeader title="How do you want to ride?"` is removed so the question is not repeated.
    - Render `HOME_SERVICE_CARDS` as three `ServiceTile`s. `ServiceTile` changes from Feather icon + `kicker` + body to `MaterialCommunityIcons name={card.icon}` + `title` + `description`, with `accessibilityLabel={homeCardAccessibilityLabel(card, service)}`, and a `Badge label="Last used" capitalize={false}` when `service === card.service` (`Badge` capitalizes by default). The stacking rule stays `fontScale >= 1.3 || windowWidth < 340`.
    - A tap calls `setService(card.service)`, then `router.push(card.href as never)`.
    - Pull-to-refresh refetches the profile. The brand row and the feedback link stay.
  - `useServiceChoice.ts`: the type comes from `lib/service-choice`, the default is `null`, and `loadOnce` publishes `parseServiceChoice(stored)` when it is non-null.
  - `FixedLoopStopList.tsx`: the direction card from `routes.tsx`, moved verbatim (rail, numbered dots, end stops filled).
  - `FixedLoopBookingScreen.tsx`:
    - The title block becomes `<ScreenHeader title="Reserve your place" subtitle="Your daily loop. Your place, reserved." onBack={onBack} />`.
    - Bottom padding changes from `TAB_BAR_CLEARANCE` to `spacing.xl`.
    - While `!runId`, `FixedLoopStopList` renders after step 2 for the chosen direction: `to_asc` gives `("Pudtol → ASC", "Via Payanan Road", service.outboundStops)`; `to_pudtol` gives `("ASC → Pudtol", "Via national highway", service.returnStops)`.
    - Nothing else changes.
  - `app/ejeep.tsx`: `<FixedLoopBookingScreen onBack={() => router.back()} />`.
  - Delete `trips.tsx`, `routes.tsx` and `ServiceSwitch.tsx`.
- [ ] **Step 4: Run.** `pnpm --filter @workspace/mobile test`, then typecheck. Then `git grep -n "ServiceSwitch\|(tabs)/trips\|\"/trips\"\|\"/routes\"" artifacts/mobile`: it must print nothing. Expected: PASS.
- [ ] **Step 5: Commit.** `git add -A "artifacts/mobile/app/(tabs)" artifacts/mobile/app/ejeep.tsx artifacts/mobile/app/_layout.tsx artifacts/mobile/lib/tabs.ts artifacts/mobile/lib/tabs.test.ts artifacts/mobile/hooks/useServiceChoice.ts artifacts/mobile/components/FixedLoopStopList.tsx artifacts/mobile/components/FixedLoopBookingScreen.tsx artifacts/mobile/components/ServiceSwitch.tsx`, then `git commit -m "feat(mobile): three-card home, My rides tab and e-jeep screen with stops" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`.

### Task 10: Full verification and phone tests on the local test server

**Files:** Modify `LOCAL_VALIDATION.md` (append a dated "LGU passenger app (Plan D)" section with the results, after Plan B's `## LGU redesign: legal text deploy (release step 2)` section).

**Interfaces:** Consumes the local API with Plan A migrations, the Plan C LGU Driver and C-trike Driver dev builds (Plan C merged, see Global Constraints), the Plan B legal version (Plan B merged into `main`), and the passenger dev build.

- [ ] **Step 1: Automated checks.**
  - `pnpm --filter @workspace/mobile test`, `npx tsc --build`, `pnpm --filter @workspace/mobile run typecheck`. Expected: all PASS.
  - `git grep -n "OnDemandHomeScreen\|OnDemandRoutesScreen\|nearbyDrivers\|onDriverPress\|api.loops" -- artifacts/mobile ":!*.test.ts"`: it must print nothing.
- [ ] **Step 2: Local server.** Follow `LOCAL_VALIDATION.md` "Repeat the local API checks":
  - Use an isolated database with every migration through `0031_lgu_etrike_routes`, local Redis and `PORT=5500`.
  - Run `adb reverse tcp:5500 tcp:5500` and `adb reverse tcp:8081 tcp:8081`.
  - Start Metro with `EXPO_PUBLIC_API_URL=http://127.0.0.1:5500`.
  - Create local test accounts: one passenger; one e-trike driver (`pnpm --filter @workspace/scripts run seed:driver -- --vehicle=e-trike …`); one c-trike driver (`--vehicle=c-trike`). Choose throwaway passwords and write them nowhere in the repo.
  - `seed-driver.ts` inserts `driver_profiles` without `serviceClass`, and the column defaults to `'etrike'`, so the c-trike account is an e-trike on the server. On the isolated local DB only, run `UPDATE driver_profiles SET service_class = 'ctrike' WHERE user_id = '<c-trike user id>';` (or change the class in the local dashboard), then sign that account into the C-trike Driver build. Check the e-trike account has `service_class = 'etrike'`, `approval_status = 'approved'` and `users.is_active = true` before assigning it to the route.
  - In the local dashboard, create an e-trike route of 4 or more stops. It must include a twin pair less than 100 m apart near the tester, with different direction labels (the two sides of the road), and one stop marked as an end. Assign the e-trike driver to it.
  - Before Step 3, rebase onto a `main` that contains Plan B (`feat/lgu-legal`) and Plan C: `git fetch origin && git rebase origin/main`, then confirm `git grep -n '"etrike-waits"' origin/main -- lib/legal-content/src/privacy.ts` prints a line (Plan B's new privacy section) and `git grep -n "EtrikeRoutePanel" origin/main -- artifacts/driver/components` prints a line (Plan C). If either is missing, stop and report: check 1 ("accept the Plan B legal version") and the driver-build checks cannot run. Rebuild the passenger dev build after the rebase so it bundles the Plan B legal version, and restart the local API from the rebased tree so the server expects the same version.
- [ ] **Step 3: Phone checklist.** Use the Galaxy A54 with the local development passenger build. Record pass or fail for each item.
  1. First launch asks to accept the Plan B legal version once. The tab bar shows only Home, My rides and Profile. Home shows the three cards with the exact copy.
  2. **E-jeep.** The screen opens with the live card and the stop list for the chosen direction. Switching direction switches the list. Reserve and cancel a seat on a local run. Back returns Home.
     - The live card shows its map. With the e-jeep driver online and sharing GPS, the e-jeep pin uses the jeepney glyph and the caption reads `Live E-jeep location`.
     - On a confirmed reservation, `Track the E-jeep` opens this e-jeep screen with the live map, not Home.
  3. **E-trike list.** It shows name, `₱x.00` and the live count. With the e-trike driver offline, the route screen shows `No e-trike on this route right now`.
  4. **E-trike route screen.** The road line and stops draw, and the e-trike marker has the electric-rickshaw icon.
     - At the twin pair, `Which way are you going?` appears with both direction labels.
     - With location denied, no stop is preselected (when the passenger has no live wait on this route).
     - While waiting at one stop of the twin pair, go Home and reopen the route: that stop is selected, its ETA shows, and `Which way are you going?` does not appear.
  5. **E-trike live.** With the LGU Driver build online and moving along the route (or mock locations), the marker and `Next e-trike in about N min` update within about 10 s.
     - Set **Full**: the ETA line drops that e-trike.
  6. **I'm waiting.** Tap it: the stop shows `1 waiting`, and the wait reads `Waiting at {stop} · {mm} min left`.
     - Airplane mode, tap, an error shows; airplane mode off, tap again: still exactly one wait (the admin count is 1).
     - Cancel shows `Wait cancelled`.
     - Wait again, and let the e-trike, not full, reach the stop: `An e-trike reached your stop` is announced.
     - A wait left alone for 20 minutes shows `Your wait ended after 20 minutes`.
  7. **C-trike.** Online c-trikes up to 10 km away show with the rickshaw icon and move within about 10 s. There are no class chips.
     - Tap a marker: the pop-up shows first name, photo, rating, plate, colour, distance and `from ₱40.00` (local policy).
     - `Book` opens destination entry. The fare appears, and booking shows `Finding a c-trike…`. The driver accepts: `{first name} accepted, N min away` appears (or `{first name} accepted` until the first location arrives). With no driver online, `No c-trike available` appears after 5 minutes.
     - With the pop-up open, tap the map to set a destination instead of `Book`: the pop-up closes; the sheet stays collapsed and shows `To: {place}`; expanding it shows the `Book a ride · ₱N` button.
     - At the largest system font size (Settings > Display > Font size and style, font size at maximum), the top bar still shows Back, the count pill and History on screen. The count label wraps inside the pill, and Back and History both respond to a tap.
  8. **Offline relaunch.** The e-trike screens show the error state, never stale routes or waits. The e-jeep tickets still open from cache.
- [ ] **Step 4: Record and commit.** Append the results (date, device, build, each item's pass or fail, any defect found and fixed) to `LOCAL_VALIDATION.md`, after Plan B's `## LGU redesign: legal text deploy (release step 2)` section (already on the rebased `main`, so there is no merge conflict). Then `git add LOCAL_VALIDATION.md` and `git commit -m "docs: LGU passenger app local phone validation" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`. Do not push, build a pilot APK or publish. Report back for owner approval.
