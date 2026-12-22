# LGU Redesign A2: Admin System and Website Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give provincial admins an "E-trike routes" page (routes, stops, drivers, waiting counts), turn the Loops page into the "E-jeep" page, relabel the on-demand pages as c-trike only, and make the public website describe three services and two driver apps with a coverage map from `GET /public/service-map`.

**Architecture:** All dashboard rules live in pure `src/lib/*.ts` modules tested with node:test. The pages and components only wire those rules to the hooks that Plan A1's codegen produces. The e-trike stops editor reuses the e-jeep editor's draft model (`lib/ejeep-stops.ts` helpers) for one ordered, looping list with required pins and `isEnd`. The website reads the public map with a plain `fetch`. A pure module turns the response into map layers, so the website gets no API-client dependency.

**Tech Stack:** React 19 + wouter + TanStack Query + orval hooks (`@workspace/api-client-react`), `@vis.gl/react-google-maps`, lucide-react 0.545, Vite, node:test via tsx.

**Spec:** docs/superpowers/specs/2026-12-22-lgu-etrike-ctrike-redesign-design.md (§5.7, §5.8). **Contract:** docs/superpowers/plans/2026-12-22-lgu-redesign-contract.md (binding names and shapes).

## Global Constraints

- **Dependencies on Plan A1 (`docs/superpowers/plans/2026-12-22-lgu-a-server.md`), merged into this branch first:**
  - Tasks 1–4 need A1 **Task 10** ("OpenAPI for the e-trike endpoints", codegen committed): schemas `AdminEtrikeRoute`, `EtrikeStop`, `ReplaceEtrikeStopsBody`, `EtrikeWaitStats`, the named body schemas `AdminCreateEtrikeRouteBody` / `AdminUpdateEtrikeRouteBody` / `AdminAssignEtrikeDriverBody`, and the operations `adminListEtrikeRoutes`, `adminCreateEtrikeRoute`, `adminUpdateEtrikeRoute`, `adminReplaceEtrikeStops`, `adminAssignEtrikeDriver`, `adminUnassignEtrikeDriver`, `adminGetEtrikeWaitStats`. Browser checks of those pages also need A1 **Task 12** ("Admin e-trike endpoints") running locally.
  - Task 3 also needs the ruling on contract problem 5d (nullable `description` / `municipality` in `adminUpdateEtrikeRoute`). Recorded in contract §3 and A1 Tasks 4, 8, 10, 12 (ruling R16).
  - Task 7 needs A1 **Task 14** ("Admin reclass and account deletion") and the ruling on contract problem 3. Recorded in contract §4 (A1 R12).
  - Task 8 needs A1 **Task 15** ("E-trike km for DOST/CO2 statistics": `etrikeGpsKmFrom` on `DailyAnalyticsResponse` and `EnvironmentalImpactSummary`) and the ruling on contract problem 1. Recorded in contract §4 (A1 R7).
  - Task 10 needs A1 **Task 13** ("Public service map and legacy `/loops` safety") running locally.
- Work on the A1 branch after its codegen commit. Run commands in a worktree that already has `node_modules`. Never `pnpm add` or upgrade a package. **No new dependencies.** Icons come only from the installed lucide-react 0.545.
- OpenAPI first: A2 adds no endpoint and edits no `lib/api-spec/openapi.yaml` itself. If a ruling changes the spec, A1 edits it and regenerates with `pnpm --filter @workspace/api-spec run codegen`. A2 then uses the generated names verbatim (hooks `use<OperationId>`, keys `get<OperationId>QueryKey`, body types as named in A1 Task 10).
- Installed passenger v6, trike-driver v5 and driver v8 apps must keep working. A2 changes no server, app or legal code. `/fixed-loop/*` responses stay byte-identical. The header values `ejeep-driver` / `trike-driver` are unchanged. The website keeps the APK file names and the `VITE_DRIVER_ANDROID_URL` / `VITE_TRIKE_DRIVER_ANDROID_URL` / `VITE_PASSENGER_ANDROID_URL` links.
- E-jeep code: only two mechanical changes are allowed. `longestIncreasing` gets exported from `lib/ejeep-stops.ts`, and `PinFields` moves unchanged into `components/stop-pin-fields.tsx`. E-jeep behaviour, copy and tests stay the same.
- E-trike routes are provincial only: `/etrike-routes` is never added to `MUNICIPAL_PATHS`. The Fleet map must keep calling only `GET /admin/drivers/live`.
- Stop rules (contract §3 `ReplaceEtrikeStopsBody`): 2–40 stops; names 1–120 characters after collapsing spaces; every stop needs a pin; pins must be inside `minLat 17.5, maxLat 18.7, minLon 120.6, maxLon 121.8` (the e-jeep `STOP_PIN_BOUNDS`). Reached-stop radius `ETRIKE_STOP_RADIUS_M = 60` (contract §2).
- Dates on the admin side are Manila dates (`Asia/Manila`, `YYYY-MM-DD`). The e-trike page polls `ETRIKE_ROUTES_POLL_MS = 15_000`, the same as the Fleet map.
- Display names (contract §5): `"MOVE LGU Driver"` (audience "LGU e-jeep and e-trike drivers") and `"MOVE C-trike Driver"` (audience "Private c-trike drivers").
- Test commands:
  - one dashboard file: `pnpm --filter @workspace/dashboard exec tsx --test src/lib/<file>.test.ts`
  - dashboard suite: `pnpm --filter @workspace/dashboard test`
  - dashboard typecheck: `pnpm --filter @workspace/dashboard run typecheck`
  - landing: the same three with `@workspace/landing`, plus `pnpm --filter @workspace/landing run build`.
- Every commit ends with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` (second `-m`). Never push, merge, deploy or contact production.

## Review Focus

1. An auto-refresh (every 15 s) brings a new `stopsVersion` while the admin has unsaved stop edits. This happens when another admin saved, or the same admin saved in a second tab. The draft must stay, and Save stays blocked until "Load latest" is pressed. The reverse also bites: right after this admin's own save, the polled list still holds the older version, which must not reload old stops or flag the draft stale. → Task 4 test "a newer saved version never replaces unsaved edits".
2. An admin works after 00:00 Manila (16:00 UTC). "Today" waiting counts must use the Manila date, not the UTC or browser date. → Task 2 test "today is the Manila date".
3. On an out-and-back route, the last stop may be the start's twin within 60 m of stop 1, or two consecutive pins may lie within 60 m of each other. Either makes one stop "reach" another. → Task 1 test "stops within 60 m of the stop before, or of stop 1 at the end, are refused".
4. The "Assign driver" list could offer a driver who was just switched to e-trike but is not yet approved or active, or one who already serves another route. The server would answer 409 or 400. → Task 3 test "only approved, active e-trike drivers who serve no route can be assigned".
5. The public map may contain an e-jeep stop without a pin, an e-trike route with a null or garbage polyline (the decoder never throws: it returns one point or out-of-range points), or a malformed body. The website must draw stop-to-stop lines or show its empty state, and never throw. → Task 10 tests "a malformed body is refused", "layers draw from stops when the road line is missing" and "a garbage polyline falls back to the stops".

---

### Task 1: E-trike stops draft model

**Files:**
- Modify: `artifacts/dashboard/src/lib/ejeep-stops.ts` (add `export` to `function longestIncreasing`; nothing else)
- Create: `artifacts/dashboard/src/lib/etrike-stops.ts`
- Test: `artifacts/dashboard/src/lib/etrike-stops.test.ts`

**Interfaces:**
- Consumes: types `AdminEtrikeRoute`, `EtrikeStop`, `ReplaceEtrikeStopsBody` (A1 codegen); `nameProblem`, `normaliseName`, `pinProblem`, `type Pin`, `type PinBounds`, `type StopLimits` from `./ejeep-stops`.
- Produces (all exported from `lib/etrike-stops.ts`):
  - `ETRIKE_STOP_LIMITS: StopLimits = { minStops: 2, maxStops: 40, maxNameLength: 120 }`, `ETRIKE_PIN_BOUNDS: PinBounds = { minLat: 17.5, maxLat: 18.7, minLon: 120.6, maxLon: 121.8 }`, `ETRIKE_STOP_RADIUS_M = 60`
  - `interface EtrikeDraftStop { id: string; stopId: number | null; name: string; lat: number | null; lon: number | null; isEnd: boolean }`; `type EtrikeDraft = EtrikeDraftStop[]`; `type SavedStops = Pick<AdminEtrikeRoute, "stops">`
  - `draftFromRoute(route: SavedStops): EtrikeDraft` (sorted by `sequence`); `draftFromPicker(stops: ReadonlyArray<{ name: string; sequence: number; lat: number; lon: number }>): EtrikeDraft`
  - `toStopInputs(draft: EtrikeDraft): ReplaceEtrikeStopsBody["stops"]` (`id` only when `stopId !== null`; names normalised); `toReplaceBody(draft: EtrikeDraft, expectedVersion: number): ReplaceEtrikeStopsBody`
  - `isDraftChanged(route: SavedStops, draft: EtrikeDraft): boolean`
  - `renameStop(draft, id: string, name: string)`, `setStopPin(draft, id: string, pin: Pin | null)` (rounds to 7 decimals), `setStopEnd(draft, id: string, isEnd: boolean)`, `moveStop(draft, index: number, delta: -1 | 1)`, `removeStop(draft, index: number)`: each returns `EtrikeDraft`. Out-of-range input is a no-op.
  - `addStop(draft, place: { name: string; pin: Pin | null }, position?: number): { draft: EtrikeDraft; stop: EtrikeDraftStop }`
  - `removedStops(route: SavedStops, draft: EtrikeDraft): EtrikeStop[]`; `restoreStop(route, draft, stopId: number): { draft: EtrikeDraft; stop: EtrikeDraftStop; position: number } | null` (inserted after the nearest earlier saved stop still in the list, as `restoreStop` in ejeep-stops)
  - `metresBetween(a: Pin, b: Pin): number` (haversine, R = 6 371 000 m)
  - `interface EtrikeDraftIssues { stops: Record<string, string>; list: string | null; messages: string[] }`; `validateEtrikeDraft(draft: EtrikeDraft, limits = ETRIKE_STOP_LIMITS, bounds = ETRIKE_PIN_BOUNDS): EtrikeDraftIssues`
  - `endHint(draft: EtrikeDraft): string | null`

- [ ] **Step 1: Write the failing tests** in `etrike-stops.test.ts`:

```ts
const s = (id: number, sequence: number, name: string, lat: number, lon: number, isEnd = false, waitingCount = 0) =>
  ({ id, sequence, name, lat, lon, isEnd, directionLabel: "towards ASC Gate", waitingCount })
const route = { stops: [s(12, 2, "Luna Plaza", 18.32, 121.36), s(11, 1, "Pudtol Market", 18.3, 121.3), s(13, 3, "ASC Gate", 18.36, 121.4, true)] }

test("saved stops load in sequence order, unchanged, valid, and round-trip", () => {
  const draft = draftFromRoute(route)
  assert.deepEqual(draft.map((x) => x.stopId), [11, 12, 13])
  assert.equal(isDraftChanged(route, draft), false)
  assert.deepEqual(validateEtrikeDraft(draft).messages, [])
  assert.deepEqual(toReplaceBody(draft, 4), { expectedVersion: 4, stops: [
    { id: 11, name: "Pudtol Market", lat: 18.3, lon: 121.3, isEnd: false },
    { id: 12, name: "Luna Plaza", lat: 18.32, lon: 121.36, isEnd: false },
    { id: 13, name: "ASC Gate", lat: 18.36, lon: 121.4, isEnd: true } ] })
})

test("edits: whitespace renames are no change; ends, pins, moves and new stops are", () => {
  const d0 = draftFromRoute(route)
  assert.equal(isDraftChanged(route, renameStop(d0, d0[1]!.id, "  Luna   Plaza ")), false)
  assert.equal(isDraftChanged(route, setStopEnd(d0, d0[0]!.id, true)), true)
  const pinned = setStopPin(d0, d0[1]!.id, { lat: 18.123456789, lon: 121.987654321 })
  assert.deepEqual([pinned[1]!.lat, pinned[1]!.lon], [18.1234568, 121.9876543])
  assert.deepEqual(moveStop(d0, 2, -1).map((x) => x.stopId), [11, 13, 12])
  assert.equal(moveStop(d0, 0, -1), d0)
  const { draft: added } = addStop(d0, { name: "Tumog School", pin: { lat: 18.34, lon: 121.38 } }, 1)
  assert.deepEqual(toStopInputs(added)[1], { name: "Tumog School", lat: 18.34, lon: 121.38, isEnd: false })
  assert.deepEqual(draftFromPicker([{ name: "Stop 1", sequence: 1, lat: 18.1, lon: 121.1 }]).map((x) => [x.stopId, x.isEnd]), [[null, false]])
})

test("stop count, names, required pins and the service-area box", () => {
  const d0 = draftFromRoute(route)
  assert.deepEqual(validateEtrikeDraft(d0.slice(0, 1)).messages, ["Add at least 2 stops."])
  const many = Array.from({ length: 41 }, (_, i) => addStop([], { name: `S${i}`, pin: { lat: 17.6 + i * 0.01, lon: 121 } }).stop)
  assert.equal(validateEtrikeDraft(many).list, "Use at most 40 stops (now 41).")
  const unpinned = addStop(d0, { name: "Tumog School", pin: null }).draft
  assert.deepEqual(validateEtrikeDraft(unpinned).messages, ["Stop 4: Drop a map pin for this stop. E-trike stops need one."])
  assert.deepEqual(validateEtrikeDraft(renameStop(d0, d0[1]!.id, "  ")).messages, ["Stop 2: Enter a name."])
  assert.match(validateEtrikeDraft(setStopPin(d0, d0[1]!.id, { lat: 19, lon: 121.36 })).messages[0]!, /^Stop 2: This pin is outside the Apayao service area/)
  assert.deepEqual(validateEtrikeDraft(renameStop(d0, d0[2]!.id, "luna plaza")).messages,
    ["Stop 3: The same name as stop 2 just before it. Rename or remove one of them."])
})

test("stops within 60 m of the stop before, or of stop 1 at the end, are refused", () => {
  assert.equal(Math.round(metresBetween({ lat: 18.3, lon: 121.3 }, { lat: 18.3004, lon: 121.3 })), 44)
  const d0 = draftFromRoute(route)
  assert.deepEqual(validateEtrikeDraft(setStopPin(d0, d0[1]!.id, { lat: 18.3004, lon: 121.3 })).messages,
    ["Stop 2: Within 60 m of stop 1 just before it, so an e-trike reaching one reaches both. Move one pin or remove one stop."])
  const twin = addStop(d0, { name: "Pudtol Market (return)", pin: { lat: 18.3004, lon: 121.3 } }).draft
  assert.deepEqual(validateEtrikeDraft(twin).messages,
    ["Stop 4: Within 60 m of stop 1. The route returns to stop 1 by itself, so remove this stop."])
  // An out-and-back twin that is not next to its pair is allowed, even with the same name.
  const outAndBack = addStop(addStop(d0, { name: "Far End", pin: { lat: 18.4, lon: 121.45 } }).draft, { name: "Luna Plaza", pin: { lat: 18.3203, lon: 121.3603 } }).draft
  assert.deepEqual(validateEtrikeDraft(outAndBack).messages, [])
})

test("ends: a hint when none is marked; removed stops can be restored with their id", () => {
  const d0 = draftFromRoute(route)
  assert.equal(endHint(d0), null)
  assert.equal(endHint(setStopEnd(d0, d0[2]!.id, false)), 'No stop is marked as a route end. Passengers then see every stop as "towards ASC Gate".')
  assert.equal(endHint([]), null)
  const without = removeStop(d0, 1)
  assert.deepEqual(removedStops(route, without).map((x) => x.id), [12])
  const restored = restoreStop(route, without, 12)!
  assert.deepEqual([restored.position, restored.stop.stopId, restored.stop.name, restored.stop.isEnd], [1, 12, "Luna Plaza", false])
  assert.equal(restoreStop(route, d0, 12), null)
})
```

- [ ] **Step 2: Run** `pnpm --filter @workspace/dashboard exec tsx --test src/lib/etrike-stops.test.ts`. Expected: FAIL (cannot find module `./etrike-stops`).
- [ ] **Step 3: Implement** `lib/etrike-stops.ts` with the signatures above. Write it in the style of `ejeep-stops.ts`, with a local copy of its id counter, `round7` and `nameKey` (those are not exported, and Global Constraints allow exporting only `longestIncreasing`); names compare by `normaliseName(...).toLocaleLowerCase("en")`. `validateEtrikeDraft` reports the first problem per stop in this order:
  1. `nameProblem`
  2. missing pin: `"Drop a map pin for this stop. E-trike stops need one."`
  3. `pinProblem`
  4. same name as the stop before: `"The same name as stop {i} just before it. Rename or remove one of them."`
  5. within `ETRIKE_STOP_RADIUS_M` of the stop before (`metresBetween(a, b) <= 60`, the same boundary as the server's R15 refine): `"Within 60 m of stop {i} just before it, so an e-trike reaching one reaches both. Move one pin or remove one stop."`
  6. for the last stop of a list of 3 or more, within 60 m of stop 1 (`metresBetween(last, first) <= 60`): `"Within 60 m of stop 1. The route returns to stop 1 by itself, so remove this stop."`

  List message: `"Add at least {min} stops."` / `"Use at most {max} stops (now {n})."`. `messages` holds the list message first, then each stop's message as `"Stop {n}: …"` in list order. `endHint` returns null for an empty draft or when any stop `isEnd`; otherwise `No stop is marked as a route end. Passengers then see every stop as "towards {normaliseName of the last stop's name}".`
- [ ] **Step 4: Run** the same command plus `pnpm --filter @workspace/dashboard exec tsx --test src/lib/ejeep-stops.test.ts` and `pnpm --filter @workspace/dashboard run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/dashboard/src/lib/ejeep-stops.ts artifacts/dashboard/src/lib/etrike-stops.ts artifacts/dashboard/src/lib/etrike-stops.test.ts`
  `git commit -m "feat(dashboard): e-trike stops draft model" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 2: E-trike routes page (route cards, create) and its nav/access wiring

**Files:**
- Create: `artifacts/dashboard/src/lib/etrike-routes.ts`, `artifacts/dashboard/src/pages/etrike-routes.tsx`
- Modify: `artifacts/dashboard/src/lib/admin-access.ts`, `artifacts/dashboard/src/lib/nav.ts`, `artifacts/dashboard/src/components/nav-icons.ts`, `artifacts/dashboard/src/App.tsx`
- Test: `artifacts/dashboard/src/lib/etrike-routes.test.ts`, `artifacts/dashboard/src/lib/nav.test.ts`, `artifacts/dashboard/src/lib/admin-access.test.ts`, Create `artifacts/dashboard/src/components/nav-icons.test.ts`

**Interfaces:**
- Consumes: `useAdminListEtrikeRoutes`, `getAdminListEtrikeRoutesQueryKey`, `useAdminCreateEtrikeRoute`, `Municipality`, `type AdminEtrikeRoute`, `type AdminCreateEtrikeRouteBody`, `type ReplaceEtrikeStopsBody` (A1); `RouteMapPicker`, `type RouteStop` (`components/route-map-picker.tsx`, unchanged); `MUNICIPALITY_OPTIONS`, `isMunicipality` (`lib/create-admin.ts`); Task 1's `draftFromPicker`, `toStopInputs`, `validateEtrikeDraft`; `normaliseName` (`lib/ejeep-stops.ts`).
- Produces:
  - `lib/admin-access.ts`: `export const ETRIKE_ROUTES_PATH = "/etrike-routes"`, inserted into `PROVINCIAL_PATHS` right after `"/loops"`
  - `lib/nav.ts`: `{ href: "/etrike-routes", label: "E-trike routes" }` right after `/loops` in the `network` group
  - `components/nav-icons.ts`: `"/etrike-routes": Signpost`
  - `App.tsx`: `const EtrikeRoutes = lazy(() => import('@/pages/etrike-routes'))` and `<Route path="/etrike-routes" component={EtrikeRoutes} />` after `/loops`, in the provincial `Switch` only
  - `lib/etrike-routes.ts`:
    - `ETRIKE_ROUTES_POLL_MS = 15_000`
    - `manilaToday(now: Date): string`
    - `routeWaitingNow(route: Pick<AdminEtrikeRoute, "stops">): number`
    - `interface RouteDetailsForm { name: string; fare: string; description: string; municipality: string }` (`municipality` is `""` for none)
    - `NO_MUNICIPALITY_VALUE = "none"`; `municipalitySelectValue(form: string): string` (`""` → `"none"`) and `municipalityFormValue(select: string): string` (`"none"` → `""`). A Radix `SelectItem` cannot have `value=""`, so the Select works in these values, as `drivers.tsx`'s municipality filter does.
    - `interface RouteDetails { name: string; fare: number; description: string | null; municipality: Municipality | null }`
    - `ROUTE_NAME_MAX = 120`, `ROUTE_DESCRIPTION_MAX = 1000`, `ROUTE_FARE_MAX = 1000` (A1 Task 4's zod: name 1–120, description ≤ 1000, fare ≤ 1000)
    - `validateRouteDetails(form: RouteDetailsForm): { ok: true; value: RouteDetails } | { ok: false; errors: Partial<Record<"name" | "fare" | "description" | "municipality", string>> }`
    - `createRouteBody(details: RouteDetails, stops: ReplaceEtrikeStopsBody["stops"]): AdminCreateEtrikeRouteBody` (omits `description` / `municipality` when null)
    - `upsertRouteInList(old: { routes: AdminEtrikeRoute[] } | undefined, route: AdminEtrikeRoute): { routes: AdminEtrikeRoute[] } | undefined` (replaces the route with the same `id`, else appends; `undefined` stays `undefined`). Used with `queryClient.setQueryData(getAdminListEtrikeRoutesQueryKey(), …)` after a create (here) and a stops save (Task 4).
    - `etrikeAdminErrorText(error: unknown, fallback: string): string`

- [ ] **Step 1: Write the failing tests.**
  `etrike-routes.test.ts`:

```ts
test("today is the Manila date", () => {
  assert.equal(manilaToday(new Date("2026-12-22T15:59:59Z")), "2026-12-22")
  assert.equal(manilaToday(new Date("2026-12-22T16:00:00Z")), "2026-12-23")
})
test("route details: names, peso fares and towns", () => {
  assert.deepEqual(validateRouteDetails({ name: "  Luna   Loop ", fare: "15", description: "  ", municipality: "" }),
    { ok: true, value: { name: "Luna Loop", fare: 15, description: null, municipality: null } })
  const fare = (f: string) => { const r = validateRouteDetails({ name: "A", fare: f, description: "", municipality: "" }); return r.ok ? r.value.fare : r.errors.fare }
  assert.equal(fare("15.50"), 15.5)
  for (const bad of ["", "15,50", "₱15", "abc"]) assert.equal(fare(bad), "Enter the fare in pesos, e.g. 15.", bad)
  for (const bad of ["0", "-2"]) assert.equal(fare(bad), "The fare must be more than ₱0.", bad)
  assert.equal(fare("15.555"), "Use at most 2 decimal places.")
  assert.equal(fare("1000"), 1000)
  assert.equal(fare("1000.01"), "The fare must be at most ₱1,000.")
  const err = (f: Partial<RouteDetailsForm>) => { const r = validateRouteDetails({ name: "A", fare: "15", description: "", municipality: "", ...f }); return r.ok ? null : r.errors }
  assert.deepEqual(err({ name: " " }), { name: "Enter a route name." })
  assert.deepEqual(err({ name: "x".repeat(121) }), { name: "Use at most 120 characters (now 121)." })
  assert.deepEqual(err({ description: "x".repeat(1001) }), { description: "Use at most 1000 characters (now 1001)." })
  assert.deepEqual(err({ municipality: "Atlantis" }), { municipality: "Choose a municipality from the list." })
  assert.equal(err({ municipality: "Luna" }), null)
  assert.deepEqual([municipalitySelectValue(""), municipalitySelectValue("Luna"), municipalityFormValue("none"), municipalityFormValue("Luna")], ["none", "Luna", "", "Luna"])
})
test("create body, list upsert and waiting count", () => {
  const stops = [{ name: "Stop 1", lat: 18.1, lon: 121.1, isEnd: false }, { name: "Stop 2", lat: 18.2, lon: 121.2, isEnd: false }]
  assert.deepEqual(createRouteBody({ name: "Luna Loop", fare: 15, description: null, municipality: "Luna" }, stops),
    { name: "Luna Loop", fare: 15, municipality: "Luna", stops })
  assert.equal(routeWaitingNow({ stops: [{ waitingCount: 2 }, { waitingCount: 0 }, { waitingCount: 3 }] as AdminEtrikeRoute["stops"] }), 5)
  const rt = (id: number, stopsVersion: number) => ({ id, stopsVersion }) as AdminEtrikeRoute
  assert.deepEqual(upsertRouteInList({ routes: [rt(3, 1), rt(4, 1)] }, rt(3, 2)), { routes: [rt(3, 2), rt(4, 1)] })
  assert.deepEqual(upsertRouteInList({ routes: [rt(3, 1)] }, rt(5, 1)), { routes: [rt(3, 1), rt(5, 1)] })
  assert.equal(upsertRouteInList(undefined, rt(5, 1)), undefined)
})
test("admin error texts name the contract codes; other errors show the server text or the fallback", () => {
  const e = (code: string) => ({ status: 409, data: { code, error: "x" } })
  assert.equal(etrikeAdminErrorText(e("STOPS_VERSION_CONFLICT"), "f"), "Another admin changed these stops. Load the latest stops, then make your change again.")
  assert.equal(etrikeAdminErrorText(e("ALREADY_ASSIGNED"), "f"), "This driver already serves an e-trike route. Remove them from that route first.")
  assert.equal(etrikeAdminErrorText(e("EJEEP_VEHICLE"), "f"), "This is the e-jeep's vehicle link and cannot be removed here.")
  assert.equal(etrikeAdminErrorText({ status: 400, data: { error: "Name too long" } }, "f"), "Name too long")
  assert.equal(etrikeAdminErrorText(new Error("boom"), "Could not save the route."), "Could not save the route.")
})
```

  `nav.test.ts`: add a test that in the `network` group, `/etrike-routes` follows `/loops` and `navLabelFor("/etrike-routes") === "E-trike routes"`. The existing "every page a role can see has exactly one nav row" test then fails until `nav.ts` has the row.

  `admin-access.test.ts`:
  - New test "E-trike routes: provincial admins only":
    - `ETRIKE_ROUTES_PATH === "/etrike-routes"`
    - `canOpenPath` is true for `admin` and `superadmin`, and false for `municipal_admin`, `developer`, `driver` and `null`
    - `!navPathsFor("municipal_admin").includes("/etrike-routes")`
    - in `navPathsFor("admin")`, `/etrike-routes` comes right after `/loops`
  - In the "route gating" test, add `"/etrike-routes"` to the `provincialOnly` list.
  - Also assert that the provincial `Switch` contains `<Route path="/etrike-routes" component={EtrikeRoutes} />`. That `Switch` is the text from the first `<Switch>` after the municipal block's `</Switch>` up to its own `</Switch>`.

  `components/nav-icons.test.ts`:

```ts
test("every nav row has its own icon; E-trike routes is a signpost", () => {
  const hrefs = NAV_GROUPS.flatMap((g) => g.items.map((i) => i.href))
  for (const href of hrefs) assert.ok(NAV_ICONS[href], href)
  assert.equal(new Set(hrefs.map((h) => NAV_ICONS[h])).size, hrefs.length)
  assert.equal(NAV_ICONS["/etrike-routes"], Signpost)
})
```

- [ ] **Step 2: Run** `pnpm --filter @workspace/dashboard exec tsx --test src/lib/etrike-routes.test.ts src/lib/nav.test.ts src/lib/admin-access.test.ts src/components/nav-icons.test.ts`. Expected: FAIL (missing module; nav/access/route assertions).
- [ ] **Step 3: Implement.**
  - `manilaToday`: `Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit" })`.
  - Fare parsing, checked in this order:
    1. trim, then require `/^-?\d+(\.\d+)?$/`, else `"Enter the fare in pesos, e.g. 15."`;
    2. more than 2 decimals: `"Use at most 2 decimal places."`;
    3. value `<= 0`: `"The fare must be more than ₱0."`;
    4. value `> ROUTE_FARE_MAX`: `"The fare must be at most ₱1,000."`.
  - Names: `normaliseName`, then `"Enter a route name."` / `"Use at most 120 characters (now {n})."`. Description: trimmed, `""` → null, longer than 1000 → `"Use at most 1000 characters (now {n})."`.
  - `etrikeAdminErrorText` reads `error.data.code` / `error.data.error` the way `ejeep-stops-editor.tsx`'s `ApiErrorLike` does.
  - `pages/etrike-routes.tsx` (default export `EtrikeRoutes`):
    - `PageHeader`: title `"E-trike routes"`, icon `navIcon("/etrike-routes")`, description `"LGU e-trike routes, their stops, drivers and waiting passengers."`, meta `["Refreshes every 15 seconds", "Dates are Manila dates"]`, action button `"New e-trike route"`.
    - Data: `useAdminListEtrikeRoutes` with `refetchInterval: ETRIKE_ROUTES_POLL_MS`.
    - States: loading, error (`ErrorState` with retry), empty (`EmptyState` "No e-trike routes yet").
    - One card per route: name, municipality, `Active`/`Inactive` `ToneBadge`, fare `formatPHP(fare)`, stops `stopCount`, live e-trikes `liveVehicleCount`, waiting now `routeWaitingNow`, and a "Manage" button that sets `selectedRouteId` (the dialog is added in Task 3).
    - Create dialog: name / fare / municipality `Select` (`MUNICIPALITY_OPTIONS` plus `<SelectItem value="none">No municipality</SelectItem>`; `value={municipalitySelectValue(form.municipality)}`, `onValueChange={(v) => set municipality to municipalityFormValue(v)}`) / description fields and `RouteMapPicker`.
      - On submit, run `validateRouteDetails`, then `validateEtrikeDraft(draftFromPicker(stops))`. Show field errors and the first stop message.
      - If both pass, call `mutate({ data: createRouteBody(value, toStopInputs(draftFromPicker(stops))) })`.
      - On success (201 `AdminEtrikeRoute`): close the dialog, `setQueryData(getAdminListEtrikeRoutesQueryKey(), (old) => upsertRouteInList(old, created))`, invalidate the same key and toast `"Route created"`. Task 4 then opens the new route's stops.
      - On error: toast `etrikeAdminErrorText(error, "Could not create the route.")`.
    - Follow the existing `pages/loops.tsx` create-dialog markup (labels, `aria-invalid`, `useReturnFocus`).
- [ ] **Step 4: Run** the Step 2 command, then `pnpm --filter @workspace/dashboard test` and `pnpm --filter @workspace/dashboard run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/dashboard/src/lib/etrike-routes.ts artifacts/dashboard/src/lib/etrike-routes.test.ts artifacts/dashboard/src/pages/etrike-routes.tsx artifacts/dashboard/src/lib/admin-access.ts artifacts/dashboard/src/lib/admin-access.test.ts artifacts/dashboard/src/lib/nav.ts artifacts/dashboard/src/lib/nav.test.ts artifacts/dashboard/src/components/nav-icons.ts artifacts/dashboard/src/components/nav-icons.test.ts artifacts/dashboard/src/App.tsx`
  `git commit -m "feat(dashboard): E-trike routes page with route cards and create" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 3: Route detail: details, active switch, overview map, drivers, waiting counts

**Files:**
- Create: `artifacts/dashboard/src/components/etrike-route-panels.tsx`
- Modify: `artifacts/dashboard/src/lib/etrike-routes.ts`, `artifacts/dashboard/src/pages/etrike-routes.tsx`
- Test: `artifacts/dashboard/src/lib/etrike-routes.test.ts`

**Interfaces:**
- Consumes: `useAdminUpdateEtrikeRoute`, `useAdminAssignEtrikeDriver`, `useAdminUnassignEtrikeDriver`, `useAdminGetEtrikeWaitStats`, `getAdminGetEtrikeWaitStatsQueryKey`, `type AdminUpdateEtrikeRouteBody`, `type EtrikeWaitStats` (A1); `useListDriverApplications`, `type DriverApplication` (existing); `RouteStopsMap` (`components/route-map-picker.tsx`, unchanged).
- **Do not start before the ruling on contract problem 5d** (nullable `description` / `municipality` in `adminUpdateEtrikeRoute`; now recorded in contract §3 and A1 R16) and A1's codegen of it. `updateRouteBody` sends `{ municipality: null }` and `{ description: null }` to clear them; if `AdminUpdateEtrikeRouteBody` types them as non-null, this task's test and page fail typecheck and an admin can never clear a municipality.
- Produces, in `lib/etrike-routes.ts`:
  - `detailsFormFor(route: AdminEtrikeRoute): RouteDetailsForm` (null description and municipality → `""`)
  - `updateRouteBody(route: AdminEtrikeRoute, details: RouteDetails): AdminUpdateEtrikeRouteBody | null` (only changed fields; null when nothing changed; `""` and `null` descriptions are equal; a cleared description or municipality is sent as `null`)
  - `deactivateWarning(route: Pick<AdminEtrikeRoute, "stops">): string`
  - `assignableEtrikeDrivers(applications: readonly DriverApplication[], routes: ReadonlyArray<Pick<AdminEtrikeRoute, "assignments">>): DriverApplication[]` (sorted by `fullName ?? email`, `localeCompare(…, "en")`)
  - `waitTotals(stats: EtrikeWaitStats): { waitingNow: number; waits: number; served: number; expired: number; cancelled: number }`

  In `components/etrike-route-panels.tsx`: `EtrikeRouteDetails({ route })`, `EtrikeRouteDrivers({ route, routes })`, `EtrikeRouteWaits({ route })`.

- [ ] **Step 1: Add the failing tests** to `etrike-routes.test.ts`:

```ts
const r = { id: 3, name: "Luna Loop", fare: 15.5, municipality: "Luna", description: null, isActive: true, stopsVersion: 2,
  stopCount: 2, liveVehicleCount: 0, polyline: null, assignments: [],
  stops: [{ waitingCount: 2 }, { waitingCount: 0 }] } as unknown as AdminEtrikeRoute
test("details form and update body: only what changed", () => {
  assert.deepEqual(detailsFormFor(r), { name: "Luna Loop", fare: "15.5", description: "", municipality: "Luna" })
  const same = { name: "Luna Loop", fare: 15.5, description: null, municipality: "Luna" as const }
  assert.equal(updateRouteBody(r, same), null)
  assert.deepEqual(updateRouteBody(r, { ...same, fare: 20, name: "Luna Town Loop" }), { name: "Luna Town Loop", fare: 20 })
  assert.deepEqual(updateRouteBody(r, { ...same, municipality: null }), { municipality: null })
  const described = { ...r, description: "Riverside" } as AdminEtrikeRoute
  assert.deepEqual(updateRouteBody(described, same), { description: null })
})
test("turning a route off says who is waiting", () => {
  assert.equal(deactivateWarning(r), "2 passengers waiting on this route are told their wait ended. The route disappears from the passenger app until you turn it back on.")
  assert.equal(deactivateWarning({ stops: [{ waitingCount: 1 }] } as AdminEtrikeRoute), "1 passenger waiting on this route is told their wait ended. The route disappears from the passenger app until you turn it back on.")
  assert.equal(deactivateWarning({ stops: [] }), "No one is waiting on this route. It disappears from the passenger app until you turn it back on.")
})
test("only approved, active e-trike drivers who serve no route can be assigned", () => {
  const a = (userId: string, fullName: string, over: Partial<DriverApplication> = {}) =>
    ({ userId, fullName, email: `${userId}@x.ph`, approvalStatus: "approved", isActive: true, serviceClass: "etrike", ...over }) as DriverApplication
  const apps = [a("u1", "Ana"), a("u2", "Carl", { serviceClass: "ctrike" }), a("u3", "Dina", { approvalStatus: "pending" }),
    a("u4", "Eli", { isActive: false }), a("u5", "Ben"), a("u6", "Abe")]
  const routes = [{ assignments: [] }, { assignments: [{ vehicleId: 9, driverId: "u5", driverName: "Ben", plateNumber: null }] }]
  assert.deepEqual(assignableEtrikeDrivers(apps, routes).map((x) => x.fullName), ["Abe", "Ana"])
})
test("wait totals add up the stops", () => {
  const stats = { routeId: 3, date: "2026-12-22", stops: [
    { stopId: 1, name: "A", waitingNow: 1, waits: 5, served: 3, expired: 1, cancelled: 0 },
    { stopId: 2, name: "B", waitingNow: 0, waits: 2, served: 1, expired: 0, cancelled: 1 } ] }
  assert.deepEqual(waitTotals(stats), { waitingNow: 1, waits: 7, served: 4, expired: 1, cancelled: 1 })
})
```

- [ ] **Step 2: Run** `pnpm --filter @workspace/dashboard exec tsx --test src/lib/etrike-routes.test.ts`. Expected: FAIL (functions not exported).
- [ ] **Step 3: Implement** the five functions, then the UI:
  - In `pages/etrike-routes.tsx`, a `Dialog` (`max-w-5xl`) opens for `selectedRouteId`. It reads the route from the polled list and has `Tabs`: "Stops" (default), "Details", "Drivers", "Waiting".
  - The "Stops" tab shows `RouteStopsMap` with `stops={route.stops}` and `routePolyline={route.polyline}` above a placeholder for the editor, which Task 4 fills.
  - `EtrikeRouteDetails`:
    - The form is prefilled with `detailsFormFor` and validated with `validateRouteDetails`. Its municipality `Select` uses `municipalitySelectValue` / `municipalityFormValue` as in Task 2.
    - Save sends `updateRouteBody`, and is disabled when that returns null.
    - The "Active" `Switch` sends `{ isActive }`. Turning it off first opens an `AlertDialog` that shows `deactivateWarning(route)`.
  - `EtrikeRouteDrivers`:
    - Lists `route.assignments` (driver name and plate) with Remove: `mutate({ id, vehicleId })`.
    - A `Select` of `assignableEtrikeDrivers(applications, routes)`. Assign sends `mutate({ id, data: { driverId } })`.
    - Empty list text: `"No e-trike drivers assigned. This route shows no live e-trikes."`
  - `EtrikeRouteWaits`:
    - A date `Input` defaults to `manilaToday(new Date())`.
    - `useAdminGetEtrikeWaitStats(id, { date })` with `refetchInterval: ETRIKE_ROUTES_POLL_MS`.
    - A table with columns Stop, Waiting now, Waits, Served, Expired, Cancelled, and a footer row from `waitTotals`.
  - Every mutation invalidates `getAdminListEtrikeRoutesQueryKey()`. Errors toast `etrikeAdminErrorText(error, …)`. These panels do not read mutation response bodies; only the create (Task 2) and the stops save (Task 4) do.
- [ ] **Step 4: Run** `pnpm --filter @workspace/dashboard test` and `pnpm --filter @workspace/dashboard run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/dashboard/src/lib/etrike-routes.ts artifacts/dashboard/src/lib/etrike-routes.test.ts artifacts/dashboard/src/components/etrike-route-panels.tsx artifacts/dashboard/src/pages/etrike-routes.tsx`
  `git commit -m "feat(dashboard): e-trike route details, drivers and waiting counts" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 4: E-trike stops editor

**Files:**
- Create: `artifacts/dashboard/src/components/stop-pin-fields.tsx` (moved `PinFields` + `pinFieldsError`, unchanged), `artifacts/dashboard/src/components/etrike-stops-editor.tsx`
- Modify: `artifacts/dashboard/src/components/ejeep-stops-editor.tsx` (import `PinFields`/`pinFieldsError` from the new file; delete its local copies), `artifacts/dashboard/src/lib/etrike-stops.ts`, `artifacts/dashboard/src/pages/etrike-routes.tsx`
- Test: `artifacts/dashboard/src/lib/etrike-stops.test.ts`

**Interfaces:**
- Consumes: Task 1 model; `longestIncreasing` from `./ejeep-stops`; `useAdminReplaceEtrikeStops`, `getAdminListEtrikeRoutesQueryKey` (A1); Task 2's `upsertRouteInList`, `etrikeAdminErrorText`; `useUnsavedChangesGuard`; `StationMapPicker` through `PinFields`.
- Produces, in `lib/etrike-stops.ts`:
  - `interface EtrikeStopsChangeSummary { added: string[]; removed: string[]; moved: Array<{ name: string; position: number }>; renamed: Array<{ from: string; to: string }>; pinsMoved: string[]; endsMarked: string[]; endsCleared: string[]; count: number }`
  - `summariseEtrikeChanges(route: SavedStops, draft: EtrikeDraft): EtrikeStopsChangeSummary`
  - `etrikeChangeLines(summary): string[]`
  - `removedStopsEffect(route: SavedStops, draft: EtrikeDraft): string | null`
  - `type RemoteState = "same" | "follow" | "stale"`; `remoteState(baseVersion: number, latestVersion: number, dirty: boolean): RemoteState`: `latest <= base` → `"same"` (covers the polled list still holding the pre-save version); `latest > base && !dirty` → `"follow"`; `latest > base && dirty` → `"stale"`.
- Produces, in `components/etrike-stops-editor.tsx`: `EtrikeStopsEditor({ route, onDirtyChange }: { route: AdminEtrikeRoute; onDirtyChange: (dirty: boolean) => void })`.

- [ ] **Step 1: Add the failing tests** to `etrike-stops.test.ts` (reuse `route` and `s` from Task 1):

```ts
test("change summary: renames, pins and ends", () => {
  let d = draftFromRoute(route)
  d = renameStop(d, d[1]!.id, "Luna Town Plaza")
  d = setStopPin(d, d[1]!.id, { lat: 18.321, lon: 121.36 })
  d = setStopEnd(setStopEnd(d, d[0]!.id, true), d[2]!.id, false)
  const sum = summariseEtrikeChanges(route, d)
  assert.equal(sum.count, 4)
  assert.deepEqual(etrikeChangeLines(sum), ['Renamed "Luna Plaza" to "Luna Town Plaza"', "Map pin moved: Luna Town Plaza",
    "Marked as route end: Pudtol Market", "No longer a route end: ASC Gate"])
})
test("change summary: moves report the fewest stops; adds and removes", () => {
  const d0 = draftFromRoute(route)
  assert.deepEqual(etrikeChangeLines(summariseEtrikeChanges(route, moveStop(moveStop(d0, 2, -1), 1, -1))), ["Moved ASC Gate to stop 1"])
  const d = addStop(removeStop(d0, 1), { name: "Tumog School", pin: { lat: 18.34, lon: 121.38 } }).draft
  assert.deepEqual(etrikeChangeLines(summariseEtrikeChanges(route, d)), ["Added Tumog School", "Removed Luna Plaza"])
})
test("removing a stop tells its waiting passengers", () => {
  const waiting = (n: number) => ({ stops: route.stops.map((x) => (x.id === 12 ? { ...x, waitingCount: n } : x)) })
  const d = removeStop(draftFromRoute(route), 1)
  assert.equal(removedStopsEffect(waiting(3), d), "3 passengers waiting at the removed stops are told their wait ended.")
  assert.equal(removedStopsEffect(waiting(1), d), "1 passenger waiting at the removed stops is told their wait ended.")
  assert.equal(removedStopsEffect(waiting(0), d), "No one is waiting at the removed stops.")
  assert.equal(removedStopsEffect(route, draftFromRoute(route)), null)
})
test("a newer saved version never replaces unsaved edits", () => {
  assert.equal(remoteState(4, 4, true), "same")
  assert.equal(remoteState(4, 5, false), "follow")
  assert.equal(remoteState(4, 5, true), "stale")
  // Just after this admin's own save the polled list is one version behind the base.
  assert.equal(remoteState(5, 4, false), "same")
  assert.equal(remoteState(5, 4, true), "same")
})
```

- [ ] **Step 2: Run** `pnpm --filter @workspace/dashboard exec tsx --test src/lib/etrike-stops.test.ts`. Expected: FAIL (new functions not exported).
- [ ] **Step 3: Implement.**
  - Summary: lines come in the order added, removed, moved, renamed, pins moved, ends marked, ends cleared. Their wording is `"Added {list}"`, `"Removed {list}"`, `"Moved {name} to stop {n}"`, `'Renamed "{from}" to "{to}"'`, `"Map pin moved: {list}"`, `"Marked as route end: {list}"` and `"No longer a route end: {list}"`, with lists joined by `", "`. Moves use `longestIncreasing` over the kept stops' saved indexes, as `summariseChanges` does in ejeep-stops.
  - Move `PinFields` and `pinFieldsError` byte-for-byte into `components/stop-pin-fields.tsx` as named exports, and import them back in `ejeep-stops-editor.tsx`.
  - `EtrikeStopsEditor` copies the e-jeep editor's patterns:
    - Base and draft state. `useUnsavedChangesGuard(dirty, "You have unsaved changes to the e-trike stops. Leave this page and lose them?")`.
    - Focus handling after list edits, a pin dialog using `PinFields`, an add-stop dialog with name, pin and position, and restore buttons for `removedStops`.
    - A confirmation `AlertDialog` that lists `etrikeChangeLines` plus `removedStopsEffect(route, draft)`. Pass the latest polled `route` prop, not `base`: the waiting counts on `base` may be minutes old, and the confirmation must show the current count.
  - It adds two things of its own:
    - an "End of route" `Checkbox` per row (`setStopEnd`);
    - the `endHint` note above the list.
  - Each row shows its saved `directionLabel` and `waitingCount`. New stops show "Direction shown after saving".
  - When `route.stopsVersion` changes, apply `remoteState(base.stopsVersion, route.stopsVersion, dirty)`: `"follow"` reloads the draft and shows "The stops were updated by another admin"; `"stale"` disables Save and shows "Load latest".
  - Save calls `mutate({ id: route.id, data: toReplaceBody(draft, base.stopsVersion) })`. On 200, in this order (as `ejeep-stops-editor.tsx`'s `handleSave` does):
    1. `queryClient.setQueryData(getAdminListEtrikeRoutesQueryKey(), (old) => upsertRouteInList(old, result))`, so the sync effect never sees the pre-save list;
    2. load `result` as the new base and draft;
    3. invalidate `getAdminListEtrikeRoutesQueryKey()`.

    On 409 `STOPS_VERSION_CONFLICT`, set stale. Other errors show `etrikeAdminErrorText`.
  - `onDirtyChange(dirty)` lets the page's dialog `onOpenChange(false)` ask `window.confirm` with the same leave message while dirty.
  - Mount the editor in the "Stops" tab under the overview map.
  - New routes: `RouteMapPicker` names stops "Stop N" and cannot mark ends, and A1 Task 12 creates routes active, so the public map shows those names at once. In `pages/etrike-routes.tsx`, the create `onSuccess` (Task 2) also sets `selectedRouteId = created.id` and `createdRouteId = created.id`; the Manage dialog then opens on the "Stops" tab, and while `selectedRouteId === createdRouteId` the tab shows a `role="status"` notice `"Name the stops and mark the route ends."` above the editor. Closing the dialog clears `createdRouteId`.
- [ ] **Step 4: Run** `pnpm --filter @workspace/dashboard test` (the `ejeep-stops` tests must stay green) and `pnpm --filter @workspace/dashboard run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/dashboard/src/components/stop-pin-fields.tsx artifacts/dashboard/src/components/etrike-stops-editor.tsx artifacts/dashboard/src/components/ejeep-stops-editor.tsx artifacts/dashboard/src/lib/etrike-stops.ts artifacts/dashboard/src/lib/etrike-stops.test.ts artifacts/dashboard/src/pages/etrike-routes.tsx`
  `git commit -m "feat(dashboard): e-trike stops editor" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 5: Loops page becomes "E-jeep"

**Files:**
- Modify: `artifacts/dashboard/src/pages/loops.tsx`, `artifacts/dashboard/src/lib/nav.ts`
- Test: Create `artifacts/dashboard/src/lib/page-copy.test.ts`; modify `artifacts/dashboard/src/lib/nav.test.ts`

**Interfaces:**
- Consumes: nothing new. The page keeps `useListAdminFixedLoopRuns` and `EjeepStopsEditor`.
- Produces: nav label `"/loops" → "E-jeep"`. The path `/loops` is unchanged, so bookmarks still work.

- [ ] **Step 1: Write the failing test** `page-copy.test.ts` (readFileSync pattern from `admin-access.test.ts`):

```ts
const here = new URL(".", import.meta.url)
const read = (p: string) => readFileSync(new URL(p, here), "utf8")
test("the Loops page is the E-jeep page: runs and stops editor, no legacy route designs", () => {
  const page = read("../pages/loops.tsx")
  assert.match(page, /title="E-jeep"/)
  assert.match(page, /<EjeepStopsEditor \/>/)
  for (const gone of [/Route designs/, /New loop route/, /useListLoopRoutes/, /useCreateLoopRoute/, /useGetLoopRoute/,
    /useAssignLoopDriver/, /useUnassignLoopDriver/, /useListLoopDriverAssignments/, /RouteMapPicker/]) assert.doesNotMatch(page, gone)
})
```

  In `nav.test.ts`, extend "navLabelFor" with `assert.equal(navLabelFor("/loops"), "E-jeep")`.
- [ ] **Step 2: Run** `pnpm --filter @workspace/dashboard exec tsx --test src/lib/page-copy.test.ts src/lib/nav.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - In `loops.tsx`:
    - Delete the "Route designs" section, both "New loop route" buttons, the create dialog, the route-detail dialog, and their state, handlers and imports.
    - Change the `PageHeader` to title `"E-jeep"`, description `"Daily e-jeep runs and the e-jeep stops."`, keep the meta, and remove the actions.
  - In `nav.ts`, set the `/loops` label to `"E-jeep"`.
- [ ] **Step 4: Run** `pnpm --filter @workspace/dashboard test` and `pnpm --filter @workspace/dashboard run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/dashboard/src/pages/loops.tsx artifacts/dashboard/src/lib/nav.ts artifacts/dashboard/src/lib/nav.test.ts artifacts/dashboard/src/lib/page-copy.test.ts`
  `git commit -m "feat(dashboard): Loops page becomes the E-jeep page" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 6: Fleet map vehicle-type filter

**Files:**
- Modify: `artifacts/dashboard/src/lib/fleet-display.ts`, `artifacts/dashboard/src/pages/fleet-map.tsx`
- Test: `artifacts/dashboard/src/lib/fleet-display.test.ts`, `artifacts/dashboard/src/lib/admin-access.test.ts`

**Interfaces:**
- Consumes: `type FleetDriver`, `type FleetDriverStatus` (`lib/fleet.ts`, type-only import); `SERVICE_CLASS_LABEL`.
- Produces, in `lib/fleet-display.ts`:
  - `type FleetVehicleFilter = "all" | "ejeep" | "etrike" | "ctrike"`
  - `matchesVehicleFilter(driver: Pick<FleetDriver, "serviceClass">, filter: FleetVehicleFilter): boolean`
  - `fleetFilterCounts(drivers: ReadonlyArray<Pick<FleetDriver, "status" | "serviceClass">>, filters: { status: "all" | FleetDriverStatus; vehicle: FleetVehicleFilter }): { status: Record<"all" | FleetDriverStatus, number>; vehicle: Record<FleetVehicleFilter, number> }`
  - Each chip group counts the drivers that pass the other group's filter.

- [ ] **Step 1: Write the failing tests.**

```ts
const d = (serviceClass: FleetDriver["serviceClass"], status: FleetDriverStatus) => ({ serviceClass, status })
const drivers = [d("ejeep", "available"), d("etrike", "available"), d("etrike", "offline"), d("ctrike", "on_trip"), d("ctrike", "available")]
test("vehicle filter matches the service class", () => {
  assert.equal(matchesVehicleFilter(d("etrike", "offline"), "etrike"), true)
  assert.equal(matchesVehicleFilter(d("etrike", "offline"), "ctrike"), false)
  assert.equal(matchesVehicleFilter(d("ejeep", "offline"), "all"), true)
})
test("each chip group counts the drivers passing the other filter", () => {
  assert.deepEqual(fleetFilterCounts(drivers, { status: "all", vehicle: "all" }),
    { status: { all: 5, available: 3, on_trip: 1, offline: 1 }, vehicle: { all: 5, ejeep: 1, etrike: 2, ctrike: 2 } })
  assert.deepEqual(fleetFilterCounts(drivers, { status: "available", vehicle: "etrike" }),
    { status: { all: 2, available: 1, on_trip: 0, offline: 1 }, vehicle: { all: 3, ejeep: 1, etrike: 1, ctrike: 1 } })
})
```

  In the `admin-access.test.ts` "route gating" test, add `assert.match(page, /fleetFilterCounts\(/)`. Also add `/useAdmin\w*Etrike/` (any admin e-trike hook) and `/\/api\/admin\/etrike/` to the list of patterns the fleet page must not match, because a municipal admin gets 403 on all of them.
- [ ] **Step 2: Run** `pnpm --filter @workspace/dashboard exec tsx --test src/lib/fleet-display.test.ts src/lib/admin-access.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** the two functions. In `fleet-map.tsx`:
  - add `const [vehicle, setVehicle] = useState<FleetVehicleFilter>("all")`;
  - filter with `matchesVehicleFilter`;
  - take both chip groups' counts from `fleetFilterCounts`;
  - add a second `FilterChips<FleetVehicleFilter>` labelled `"Vehicle type"` with options All / E-jeep / E-trike / C-trike (labels from `SERVICE_CLASS_LABEL`), next to the status chips;
  - include `vehicle !== "all"` in `filtersActive`.

  No other hook or fetch is added.
- [ ] **Step 4: Run** `pnpm --filter @workspace/dashboard test` and `pnpm --filter @workspace/dashboard run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/dashboard/src/lib/fleet-display.ts artifacts/dashboard/src/lib/fleet-display.test.ts artifacts/dashboard/src/pages/fleet-map.tsx artifacts/dashboard/src/lib/admin-access.test.ts`
  `git commit -m "feat(dashboard): fleet map vehicle-type filter" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 7: Drivers: class-change warning and the class on applications

**Files:**
- Modify: `artifacts/dashboard/src/lib/service-class.ts`, `artifacts/dashboard/src/pages/drivers.tsx`
- Test: Create `artifacts/dashboard/src/lib/service-class.test.ts`; modify `artifacts/dashboard/src/lib/page-copy.test.ts`

**Interfaces:**
- Consumes: `getAdminListEtrikeRoutesQueryKey` (A1); A1 Task 14's server behaviour, where `updateDriverServiceClass` from `etrike` deletes the driver's e-trike `loop_vehicles` row and closes any open duty session, and a change of app (`appForServiceClass(from) !== appForServiceClass(to)`) ends an open shift (A1 R12).
- **Do not start before the ruling on contract problem 3** records that behaviour in contract §4 (now recorded: contract §4 "`updateDriverServiceClass` to or from etrike …"). The `REMOVED` line and the extra list invalidation state it to the admin; without the ruling and A1 Task 14 merged, this task must not ship them.
- Produces, in `lib/service-class.ts`:
  - `type DriverClass = "ejeep" | "etrike" | "ctrike"`
  - `DRIVER_APP_FOR_CLASS: Readonly<Record<DriverClass, string>> = { ejeep: "MOVE LGU Driver", etrike: "MOVE LGU Driver", ctrike: "MOVE C-trike Driver" }`
  - `classChangeWarnings(from: DriverClass, to: DriverClass, name: string): string[]`

- [ ] **Step 1: Write the failing tests** `service-class.test.ts`:

```ts
const ASSIGN = "Assign them to a route on the E-trike routes page. Until then the app shows them no route."
const REMOVED = "They are removed from their e-trike route."
const OFFLINE = "If they are online, they are taken offline now."
test("class changes name the app to use and the route effect", () => {
  assert.deepEqual(classChangeWarnings("ctrike", "ctrike", "Ana"), [])
  assert.deepEqual(classChangeWarnings("etrike", "ctrike", "Ana"), ["Ana must sign in to the MOVE C-trike Driver app from now on, not the MOVE LGU Driver app.", OFFLINE, REMOVED])
  assert.deepEqual(classChangeWarnings("ctrike", "etrike", "Ana"), ["Ana must sign in to the MOVE LGU Driver app from now on, not the MOVE C-trike Driver app.", OFFLINE, ASSIGN])
  assert.deepEqual(classChangeWarnings("ejeep", "etrike", "Ana"), ["Ana keeps the MOVE LGU Driver app, which switches to its e-trike mode.", ASSIGN])
  assert.deepEqual(classChangeWarnings("etrike", "ejeep", "Ana"), ["Ana keeps the MOVE LGU Driver app, which switches to its e-jeep mode.", REMOVED])
  assert.deepEqual(classChangeWarnings("ejeep", "ctrike", "Ana"), ["Ana must sign in to the MOVE C-trike Driver app from now on, not the MOVE LGU Driver app.", OFFLINE])
})
test("the offline line follows A1 R12: only a change of app ends the shift", () => {
  for (const [from, to] of [["etrike", "ctrike"], ["ctrike", "etrike"], ["ejeep", "ctrike"], ["ctrike", "ejeep"]] as const)
    assert.ok(classChangeWarnings(from, to, "Ana").includes(OFFLINE), `${from} → ${to}`)
  for (const [from, to] of [["ejeep", "etrike"], ["etrike", "ejeep"], ["ctrike", "ctrike"]] as const)
    assert.ok(!classChangeWarnings(from, to, "Ana").includes(OFFLINE), `${from} → ${to}`)
})
```

  In `page-copy.test.ts`, assert that `drivers.tsx` matches `/classChangeWarnings\(/`, `/serviceClassLabel\(application\.serviceClass\)/` and `/getAdminListEtrikeRoutesQueryKey\(\)/`.
- [ ] **Step 2: Run** `pnpm --filter @workspace/dashboard exec tsx --test src/lib/service-class.test.ts src/lib/page-copy.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Warnings: the app line comes first, and only when the app differs or e-trike is involved. When the app differs (`DRIVER_APP_FOR_CLASS[from] !== DRIVER_APP_FOR_CLASS[to]`, the "must sign in to … from now on" line), `"If they are online, they are taken offline now."` follows it: A1 R12 ends an open shift when `appForServiceClass` changes. The "keeps the MOVE LGU Driver app" line (e-jeep ↔ e-trike) gets no offline line, because A1 keeps that driver on shift. Then `REMOVED` when `from === "etrike"`, and `ASSIGN` when `to === "etrike"`.
  - In `drivers.tsx`, the "Change service class" dialog renders `classChangeWarnings(classEdit.current, classChoice, classEdit.name)` as a `role="status"` list above the footer.
  - `classMutation.onSuccess` also invalidates `getAdminListEtrikeRoutesQueryKey()`.
  - Both application lists (the cards near line 750 and the compact rows near line 860) gain a "Service" item showing `serviceClassLabel(application.serviceClass)`.
- [ ] **Step 4: Run** `pnpm --filter @workspace/dashboard test` and `pnpm --filter @workspace/dashboard run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/dashboard/src/lib/service-class.ts artifacts/dashboard/src/lib/service-class.test.ts artifacts/dashboard/src/pages/drivers.tsx artifacts/dashboard/src/lib/page-copy.test.ts`
  `git commit -m "feat(dashboard): warn which driver app a class change needs; show class on applications" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 8: C-trike relabels and the e-trike km date on Analytics

**Files:**
- Modify: `artifacts/dashboard/src/pages/terminals.tsx`, `artifacts/dashboard/src/pages/fare-policy.tsx`, `artifacts/dashboard/src/pages/analytics.tsx`, `artifacts/dashboard/src/components/environment-impact-card.tsx`, `artifacts/dashboard/src/lib/nav.ts`, `artifacts/dashboard/src/lib/environment.ts`
- Test: `artifacts/dashboard/src/lib/environment.test.ts`, `artifacts/dashboard/src/lib/nav.test.ts`, `artifacts/dashboard/src/lib/page-copy.test.ts`

**Interfaces:**
- Consumes: `DailyAnalyticsResponse.etrikeGpsKmFrom: string | null` and `EnvironmentalImpactSummary.etrikeGpsKmFrom: string | null` (Manila `YYYY-MM-DD`, A1 Task 15, ruling R7: the Manila date of the first e-trike duty session). These fields are now recorded in contract §4 (Contract problems, item 1). Do not start this task before A1 Task 15's codegen.
- Produces: `etrikeCutoverNotes(since: string | null): { distance: string; trips: string }` in `lib/environment.ts`. Nav labels `"/terminals" → "C-trike terminals"` and `"/fare-policy" → "C-trike fare policy"`.

- [ ] **Step 1: Write the failing tests.**

```ts
test("analytics names the date e-trike km became GPS km on duty", () => {
  assert.deepEqual(etrikeCutoverNotes("2026-12-23"), {
    distance: "E-trike km before Dec 23, 2026 comes from trip GPS; from Dec 23, 2026 it is all GPS km while the driver is on duty on an assigned route.",
    trips: "C-trike rides; days before Dec 23, 2026 also include e-trike rides.",
  })
  assert.deepEqual(etrikeCutoverNotes(null), { distance: "E-trike km comes from trip GPS.", trips: "C-trike and e-trike rides." })
})
```

  - `nav.test.ts`: `navLabelFor("/terminals") === "C-trike terminals"` and `navLabelFor("/fare-policy") === "C-trike fare policy"`.
  - `page-copy.test.ts`:
    - `terminals.tsx` matches `/title="C-trike terminals"/` and does not match `/waitingByClass\.etrike/`;
    - `fare-policy.tsx` matches `/title="C-trike fare policy"/`;
    - `analytics.tsx` matches `/etrikeCutoverNotes\(/` and `/etrikeGpsKmFrom/`;
    - `components/environment-impact-card.tsx` (the DOST/CO₂ figures) matches `/etrikeCutoverNotes\(/` and `/etrikeGpsKmFrom/`.
- [ ] **Step 2: Run** `pnpm --filter @workspace/dashboard exec tsx --test src/lib/environment.test.ts src/lib/nav.test.ts src/lib/page-copy.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
  - `etrikeCutoverNotes`: format the date from its parts as `"{Mon} {d}, {yyyy}"` with English short month names, so the result does not depend on the time zone.
  - Terminals:
    - header title `"C-trike terminals"`, description `"C-trike terminals, their driver queues and how busy they are."`;
    - empty-state text `"Add a terminal so c-trike drivers can queue there."`;
    - remove the `E-trike … · C-trike …` sub-line under "Waiting now".
  - Fare policy: title `"C-trike fare policy"`, description `"Control c-trike booking fares without deploying new code. E-trike routes have one flat fare each, set on the E-trike routes page."`.
  - Analytics:
    - the trips card title becomes `"On-demand trips and recorded fare"`, and its description becomes `` `${notes.trips} ${rangeLabel}` ``;
    - the Distance card description becomes `` `Kilometres travelled per day by service. ${notes.distance}` ``;
    - the two `DistanceNote` labels become `"C-trike and e-trike trips using the booked estimate"` and `"C-trike and e-trike trips partly tracked"`;
    - `notes = etrikeCutoverNotes(dailyAnalytics?.etrikeGpsKmFrom ?? null)`.
  - `EnvironmentImpactCard`: its description becomes `{startDate} to {endDate}, Manila time. {ESTIMATED_LABEL}. {etrikeCutoverNotes(summary?.etrikeGpsKmFrom ?? null).distance}`. The card reads the date from its own summary, so its props do not change.
  - `nav.ts`: set the two new labels.
- [ ] **Step 4: Run** `pnpm --filter @workspace/dashboard test` and `pnpm --filter @workspace/dashboard run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/dashboard/src/pages/terminals.tsx artifacts/dashboard/src/pages/fare-policy.tsx artifacts/dashboard/src/pages/analytics.tsx artifacts/dashboard/src/components/environment-impact-card.tsx artifacts/dashboard/src/lib/nav.ts artifacts/dashboard/src/lib/nav.test.ts artifacts/dashboard/src/lib/environment.ts artifacts/dashboard/src/lib/environment.test.ts artifacts/dashboard/src/lib/page-copy.test.ts`
  `git commit -m "feat(dashboard): relabel on-demand pages as c-trike; name the e-trike km date" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 9: Website: three services, two driver apps, FAQ, meta, anchors

**Files:**
- Create: `artifacts/landing/src/content/app-names.ts`, `artifacts/landing/src/content/site-copy.test.ts`
- Modify: `artifacts/landing/src/content/site.ts`, `artifacts/landing/src/lib/app-links.ts`, `artifacts/landing/src/lib/service-nav.ts`, `artifacts/landing/src/components/Top.tsx`, `artifacts/landing/src/components/Body.tsx`, `artifacts/landing/src/index.css`, `artifacts/landing/index.html`, `artifacts/landing/README.md`, `artifacts/landing/.env.example`, `artifacts/landing/scripts/validate-production.mjs` (comments only)
- Test: `artifacts/landing/src/lib/app-links.test.ts`, `artifacts/landing/src/lib/service-nav.test.ts`

**Interfaces:**
- Produces:
  - `content/app-names.ts` (no `import.meta.env`):
    - `APP_NAMES = { passenger: "MOVE Apayao", lguDriver: "MOVE LGU Driver", ctrikeDriver: "MOVE C-trike Driver" } as const`
    - `APP_AUDIENCES = { lguDriver: "LGU e-jeep and e-trike drivers", ctrikeDriver: "Private c-trike drivers" } as const`
  - `lib/app-links.ts`: `pilotAccessSubject(appName: string): string` → `` `${appName} pilot access` ``.
  - `lib/service-nav.ts`: `SERVICE_HASH_ALIASES: Readonly<Record<string, string>> = { trike: "ctrike" }`; `serviceFromHash(hash, ids, aliases = SERVICE_HASH_ALIASES)`.
  - `content/site.ts`:
    - `type ServiceId = "ejeep" | "etrike" | "ctrike"`
    - `type FeatureTag = "All" | "E-jeep" | "E-trike" | "C-trike"`
    - `drivers.apps` ids `"lgu"` and `"ctrike"`
    - the download `apps` ids stay `"ejeep-driver"` and `"trike-driver"`, with the same links.

- [ ] **Step 1: Write the failing tests.**
  - `service-nav.test.ts`: change `IDS` to `["ejeep", "etrike", "ctrike"] as const`. In "reads a known service", change `serviceFromHash("#how-trike", IDS)`'s expected value from `"trike"` to `"ctrike"` and add `assert.equal(serviceFromHash("#how-etrike", IDS), "etrike")`. Then add:

```ts
it("keeps old #how-trike links working: they open the C-trike tab", () => {
  assert.equal(serviceFromHash("#how-trike", IDS), "ctrike");
  assert.equal(serviceFromHash("#how-etrike", IDS), "etrike");
  assert.equal(serviceFromHash("#how-ctrike", IDS), "ctrike");
  assert.equal(serviceFromHash("#how-trike", ["ejeep"] as const), null);
});
```

  - `app-links.test.ts`: replace `TRIKE_SUBJECT` with `pilotAccessSubject(APP_NAMES.ctrikeDriver)`, and add `assert.equal(pilotAccessSubject("MOVE C-trike Driver"), "MOVE C-trike Driver pilot access")`. Rename "Trike Driver URL" in the test titles to "C-trike Driver URL". In "encodes the subject", the expected link becomes `"mailto:support@moveapayao.com?subject=MOVE%20C-trike%20Driver%20pilot%20access"`; the other assertions use the variable and stay as they are.
  - `content/site-copy.test.ts` (readFileSync of `site.ts`, `../components/Top.tsx`, `../components/Body.tsx`, `../../index.html`):

```ts
it("uses the contract app names and audiences", () => {
  assert.deepEqual(APP_NAMES, { passenger: "MOVE Apayao", lguDriver: "MOVE LGU Driver", ctrikeDriver: "MOVE C-trike Driver" });
  assert.deepEqual(APP_AUDIENCES, { lguDriver: "LGU e-jeep and e-trike drivers", ctrikeDriver: "Private c-trike drivers" });
});
it("no page text still describes on-demand e-trikes or the old app names", () => {
  for (const text of [site, top, body, html])
    for (const stale of [/MOVE Trike Driver/, /MOVE E-Jeep Driver/, /Any trike/, /E-trike only/, /C-trike only/, /c-trike or e-trike/i])
      assert.doesNotMatch(text, stale);
  assert.match(html, /<meta\s+name="description"\s+content="[^"]*hop on[^"]*c-trike[^"]*"/s);
  assert.match(site, /id: "etrike"/);
  assert.match(site, /id: "ctrike"/);
});
it("keeps the #download anchor the driver apps' wrong-app screen opens (Plan C ruling C1, contract §5)", () => {
  assert.match(body, /<section id="download"/);
});
```

- [ ] **Step 2: Run** `pnpm --filter @workspace/landing exec tsx --test src/lib/service-nav.test.ts src/lib/app-links.test.ts src/content/site-copy.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement** (copy as below; keep the existing structure and classes).
  - **hero**:
    - `title: "Ride the e-jeep, hop on an e-trike, or book a c-trike."`
    - `body: "One passenger app for three pilot services: reserve a place on the scheduled Pudtol–Luna e-jeep, hop on an LGU e-trike along its route, or book a private c-trike for a ride now."`
    - `comingSoonPrimaryCta: "See the three services"`
    - In `Top.tsx`, the trust item `"Trikes on demand"` becomes `"Hop-on e-trikes"`. The trike arrival pill becomes `C-trike · ride now` / `Private c-trikes near you`.
  - **servicesIntro**: `{ eyebrow: "Three services, one app", title: "Plan ahead, hop on, or go now.", body: "Reserve a place on the scheduled e-jeep, wait at a stop for an LGU e-trike, or book a private c-trike for a ride right now." }`.
  - **services**:
    - ejeep:
      - label becomes `"E-jeep · Timetable · LGU"`; the rows stay as they are.
    - etrike:
      - label `"E-trike · Hop on · LGU"`, name `"LGU e-trike routes"`, summary `"Hop on an electric tricycle along a route the LGU runs. No timetable, no booking."`
      - rows:
        - When: `"While LGU e-trikes are on duty"`
        - Where: `"Along LGU e-trike routes, at their marked stops"`
        - Booking: `"Open the route, see when the next e-trike reaches your stop, and tap I'm waiting"`
        - Fare: `"A flat fare per route, paid on board. Student, senior and PWD discounts apply on board"`
      - note `"Run by the LGU on fixed routes."`
    - ctrike:
      - label `"C-trike · Ride now · Private"`, name `"Private c-trike"`, summary `"Book a point-to-point ride with a nearby private tricycle."`
      - rows:
        - When: `"On demand, while c-trike drivers are online"`
        - Where: `"Point to point within the Pudtol–Luna pilot service area"`
        - Booking: `"Tap a c-trike on the map or set pickup and drop-off, check the fare, then book. A driver in the terminal queue or the nearest free c-trike gets the ride"`
        - Fare: `"Pay the driver in cash at drop-off. No online payment in the app"`
      - note `"Run by private tricycle drivers registered with the project."`
  - **howItWorks**:
    - `etrike` (tab "E-trike"), steps:
      1. "Pick a route": "Open E-trike to see the LGU routes, their fares and how many e-trikes are on each."
      2. "Choose your stop": "The app picks the stop nearest you, or tap one. It shows when the next e-trike should reach it."
      3. "Tap I'm waiting": "The driver sees that someone is waiting at your stop. Your wait ends after 20 minutes or when an e-trike reaches the stop."
      4. "Hop on and pay": "Wave the e-trike down and pay the route fare on board."
    - `ctrike` (tab "C-trike"), steps:
      1. "See c-trikes near you": "Open C-trike to see private tricycles within 10 km. Tap one to see the driver, plate and starting fare."
      2. "Book your ride": "Set pickup and drop-off and check the fare estimate before you book."
      3. "Get matched": "A driver in the terminal queue, or the nearest free c-trike, gets the request."
      4. "Ride and pay in cash": "Follow your driver on the trip screen and pay in cash at drop-off."
    - `Top.tsx`:
      - `SERVICE_ORDER = ["ejeep", "etrike", "ctrike"]`
      - `SERVICE_ICONS = { ejeep: CalendarClock, etrike: Signpost, ctrike: Navigation }`
      - `STEP_ICONS.etrike = [Signpost, MapPin, Hand, Ticket]`, `STEP_ICONS.ctrike = [MapPin, Receipt, Users, Navigation]`
      - initialise `tabRefs` with all three ids
      - the service grid becomes `lg:grid-cols-3`
      - card link texts: "How e-jeep booking works", "How e-trike hop-on works", "How c-trike booking works".
  - **features**:
    - Tag `"Both"` becomes `"All"`, shown as `"All services"`.
    - The "Fare estimate first" tag becomes `"C-trike"`. Add `{ icon: "MapPin", tag: "E-trike", title: "Next e-trike at your stop", body: "See the live e-trikes on a route and about how many minutes until the next one reaches your stop." }`.
    - "Two services in one app" becomes `"Three services in one app"`, body `"Choose E-jeep, E-trike or C-trike from Home."`.
    - In `Body.tsx`, `TAG_CLASS` maps "E-trike" and "C-trike" to `"chip chip-trike"`. The features heading becomes "for all three services".
  - **drivers**:
    - `body: "LGU drivers and private c-trike drivers work differently, so each has its own Android app. Each app signs in only its own drivers."`
    - apps:
      - `{ id: "lgu", name: APP_NAMES.lguDriver, audience: APP_AUDIENCES.lguDriver, points: ["E-jeep: run the timetable, boarding and walk-ins", "E-trike: see your route, its stops and who is waiting", "Go online to share your location", "Mark the e-trike full so passing stops stay waiting"] }`
      - `{ id: "ctrike", name: APP_NAMES.ctrikeDriver, audience: APP_AUDIENCES.ctrikeDriver, points: ["Go online to receive nearby ride requests", "Join a terminal queue or take walk-ups", "Navigate, start and complete the trip", "See your trips and earnings"] }`
    - In `Body.tsx`, `driverLinks = { lgu: appLinks.driverAndroid, ctrike: appLinks.trikeDriverAndroid }`.
  - **apps** (downloads):
    - `"ejeep-driver"`: name `APP_NAMES.lguDriver`, audience `APP_AUDIENCES.lguDriver`, body `"E-jeep runs and boarding, or your e-trike route and waiting passengers."`
    - `"trike-driver"`: name `APP_NAMES.ctrikeDriver`, audience `APP_AUDIENCES.ctrikeDriver`, body `"Receive and complete c-trike ride requests."`, update `"A separate app from the LGU Driver app."`
    - Passenger body: `"Reserve e-jeep places, wait for e-trikes and book c-trikes."`
  - **appLinks** subjects: `pilotAccessSubject(APP_NAMES.lguDriver)` and `pilotAccessSubject(APP_NAMES.ctrikeDriver)`.
  - **stakeholders** item "Driver service classes": `"Each driver is set as e-jeep, e-trike or c-trike. Ride requests reach c-trike drivers only; e-trike drivers serve LGU routes set in the operations dashboard."`
  - **faqGroups**: "E-jeep" stays as it is.
    - New "E-trike" group:
      - "What is an LGU e-trike?" → "An electric tricycle the LGU runs along fixed routes with marked stops. There is no timetable and no booking: you hop on along the route."
      - "How do I know when one is coming?" → "Open E-trike, pick the route and your stop. The app shows the live e-trikes and about how many minutes until the next one reaches your stop."
      - "What does I'm waiting do?" → "It tells the drivers on that route that someone is waiting at your stop. It ends when an e-trike reaches the stop, when you cancel, or after 20 minutes."
      - "How do I pay?" → "Pay the route's flat fare on board. Student, senior and PWD discounts apply on board."
    - The "Trike" group becomes "C-trike":
      - "What is a c-trike?" → "A privately run tricycle registered with the project."
      - The booking answer is rewritten without classes: "In the passenger app, choose C-trike. Tap a c-trike on the map or set your pickup and drop-off, check the fare estimate and book. A driver in the terminal queue, or the nearest free c-trike, gets the ride."
      - The fare and area answers stay, with "trike" replaced by "c-trike".
    - In "Apps and accounts", "Which driver app should I install?" → "LGU e-jeep and e-trike drivers install MOVE LGU Driver. Private c-trike drivers install MOVE C-trike Driver. Each app signs in only its own drivers and points you to the other app if you picked the wrong one. Driver accounts are approved by the project team."
  - **coverage**:
    - `eyebrow: "Where the services run"`, `title: "The e-jeep loop"`, `titleAccent: "and the e-trike routes."`
    - The body stays and gets one more sentence: `" E-trike routes are set by the LGU and shown on the map with their stops."`
    - Rename `trikeNote` to `ctrikeNote: "C-trikes do not follow these routes. C-trike rides go point to point, with pickup and drop-off both inside the Pudtol–Luna pilot service area."` and update `Body.tsx`.
  - **Footer banner**: `"One app for the e-jeep, e-trikes and c-trikes."`
  - **index.css**: change `.service-card-trike` (both rules) to `.service-card-etrike, .service-card-ctrike`.
  - **index.html**:
    - `<title>` and `og:title`/`twitter:title` become `"MOVE Apayao — E-jeep, e-trike and c-trike rides in Apayao"`.
    - `description` becomes `"Reserve a place on the scheduled Pudtol–Luna e-jeep, hop on an LGU e-trike along its route, or book a private c-trike now. Android pilot apps for passengers and drivers. A DOST project."`.
    - `og:description`/`twitter:description` become `"Reserve a place on the Pudtol–Luna e-jeep, hop on an LGU e-trike, or book a c-trike in the Apayao pilot. A project of DOST."`.
    - The JSON-LD description becomes `"Scheduled e-jeep reservations, hop-on e-trike routes and on-demand c-trike rides in Apayao."`.
  - README, `.env.example` and the `validate-production.mjs` comments say "LGU Driver" and "C-trike Driver". Variable names do not change. `src/content/i18n.ts` (hidden Ilocano draft, `ILOCANO_READY = false`) is left alone.
- [ ] **Step 4: Run** `pnpm --filter @workspace/landing test`, `pnpm --filter @workspace/landing run typecheck` and `pnpm --filter @workspace/landing run build`. Expected: PASS.
- [ ] **Step 5: Commit**
  `git add artifacts/landing/src/content/app-names.ts artifacts/landing/src/content/site-copy.test.ts artifacts/landing/src/content/site.ts artifacts/landing/src/lib/app-links.ts artifacts/landing/src/lib/app-links.test.ts artifacts/landing/src/lib/service-nav.ts artifacts/landing/src/lib/service-nav.test.ts artifacts/landing/src/components/Top.tsx artifacts/landing/src/components/Body.tsx artifacts/landing/src/index.css artifacts/landing/index.html artifacts/landing/README.md artifacts/landing/.env.example artifacts/landing/scripts/validate-production.mjs`
  `git commit -m "feat(landing): three services and two driver apps" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 10: Website coverage map from `GET /public/service-map`

**Files:**
- Create: `artifacts/landing/src/lib/service-map.ts`, `artifacts/landing/src/lib/use-service-map.ts`, `artifacts/landing/src/lib/service-map.test.ts`
- Delete: `artifacts/landing/src/lib/loops.ts`
- Modify: `artifacts/landing/src/components/CoverageMap.tsx`, `artifacts/landing/src/components/RouteStrip.tsx`, `artifacts/landing/src/components/Body.tsx`, `artifacts/landing/src/components/ProductPhone.tsx` (the hero phone mock, mounted in `Top.tsx`; it imports `decodeGooglePolyline` and `useFeaturedLoop` from `@/lib/loops` today)

**Interfaces:**
- Consumes: `GET ${VITE_API_URL}/api/public/service-map` → `PublicServiceMap` (contract §3; A1's `getPublicServiceMap`).
- Produces:
  - `lib/service-map.ts` (pure; no `import.meta.env`):
    - `interface PublicServiceMap` mirroring the contract exactly
    - `isPublicServiceMap(value: unknown): value is PublicServiceMap`
    - `interface LatLng { lat: number; lng: number }`
    - `interface CoverageLayer { key: string; kind: "ejeep" | "etrike"; name: string; path: LatLng[]; stops: Array<{ name: string; position: LatLng }> }`
    - `coverageLayers(map: PublicServiceMap | null): CoverageLayer[]`
    - `coveragePoints(layers: readonly CoverageLayer[]): LatLng[]` (every layer's `path` points, concatenated; used for `fitBounds`)
    - `decodeGooglePolyline(encoded: string): LatLng[]` (moved unchanged from `loops.ts`)
  - `lib/use-service-map.ts`: `useServiceMap(): { data: PublicServiceMap | null; isLoading: boolean; error: Error | null }`. It has the same once-per-page promise cache as the old `useFeaturedLoop`, so its two callers (`Body.tsx` `Coverage` and `ProductPhone`) share one request.
  - `CoverageMap({ layers }: { layers: CoverageLayer[] })`; `RouteStrip({ tone, name, stops }: { tone?: "dark" | "light"; name: string | null; stops: string[] })`.

- [ ] **Step 1: Write the failing tests** `service-map.test.ts`:

```ts
const map = {
  ejeep: { name: "Pudtol–ASC e-jeep", stops: [{ name: "Pudtol Market", lat: 18.3, lon: 121.3 }, { name: "Dagupan Gym", lat: null, lon: null }, { name: "ASC", lat: 18.36, lon: 121.4 }] },
  etrikeRoutes: [
    { id: 7, name: "Luna Loop", polyline: "_p~iF~ps|U_ulLnnqC_mqNvxq`@", stops: [{ name: "A", lat: 18.31, lon: 121.31 }, { name: "B", lat: 18.32, lon: 121.32 }] },
    { id: 8, name: "Payanan Loop", polyline: null, stops: [{ name: "C", lat: 18.4, lon: 121.4 }, { name: "D", lat: 18.41, lon: 121.41 }, { name: "E", lat: 18.42, lon: 121.4 }] },
    { id: 9, name: "Empty", polyline: null, stops: [] } ],
}
it("decodes Google's documented example polyline", () => {
  assert.deepEqual(decodeGooglePolyline("_p~iF~ps|U_ulLnnqC_mqNvxq`@"), [{ lat: 38.5, lng: -120.2 }, { lat: 40.7, lng: -120.95 }, { lat: 43.252, lng: -126.453 }]);
});
it("a malformed body is refused", () => {
  assert.equal(isPublicServiceMap(map), true);
  assert.equal(isPublicServiceMap({ ejeep: null, etrikeRoutes: [] }), true);
  for (const bad of [null, [], { ejeep: null }, { ejeep: null, etrikeRoutes: [{ id: "7", name: "x", polyline: null, stops: [] }] },
    { ejeep: { name: "x", stops: [{ name: "a", lat: "18", lon: 121 }] }, etrikeRoutes: [] }])
    assert.equal(isPublicServiceMap(bad), false, JSON.stringify(bad));
});
it("layers draw from stops when the road line is missing", () => {
  const layers = coverageLayers(map);
  assert.deepEqual(layers.map((l) => [l.key, l.kind]), [["ejeep", "ejeep"], ["etrike-7", "etrike"], ["etrike-8", "etrike"]]);
  assert.deepEqual(layers[0]!.stops.map((s) => s.name), ["Pudtol Market", "ASC"]);
  assert.deepEqual(layers[0]!.path, [{ lat: 18.3, lng: 121.3 }, { lat: 18.36, lng: 121.4 }]);
  assert.equal(layers[1]!.path.length, 3);
  assert.deepEqual(layers[2]!.path, [{ lat: 18.4, lng: 121.4 }, { lat: 18.41, lng: 121.41 }, { lat: 18.42, lng: 121.4 }, { lat: 18.4, lng: 121.4 }]);
  assert.equal(coveragePoints(layers).length, 2 + 3 + 4);
  assert.deepEqual(coverageLayers(null), []);
  assert.deepEqual(coverageLayers({ ejeep: { name: "x", stops: [{ name: "a", lat: null, lon: null }] }, etrikeRoutes: [] }), []);
});
it("a garbage polyline falls back to the stops", () => {
  // "_" and "\u0000\u0001" decode to one point; "~~~~~?" x4 decodes to two points with |lat| > 90.
  for (const polyline of ["_", "\u0000\u0001", "~~~~~?".repeat(4)]) {
    const [layer] = coverageLayers({ ejeep: null, etrikeRoutes: [{ ...map.etrikeRoutes[1]!, polyline }] });
    assert.deepEqual(layer!.path, [{ lat: 18.4, lng: 121.4 }, { lat: 18.41, lng: 121.41 }, { lat: 18.42, lng: 121.4 }, { lat: 18.4, lng: 121.4 }], JSON.stringify(polyline));
  }
});
```

- [ ] **Step 2: Run** `pnpm --filter @workspace/landing exec tsx --test src/lib/service-map.test.ts`. Expected: FAIL (cannot find module).
- [ ] **Step 3: Implement.**
  - `isPublicServiceMap`:
    - checks every field type in the contract;
    - e-jeep `lat`/`lon` are numbers or null; e-trike stop pins are numbers;
    - `id` is an integer; `polyline` is a string or null.
  - `coverageLayers`:
    - e-jeep: the pinned stops in order, `path` through them with no closing segment. The layer is dropped when it has no pinned stop.
    - each e-trike route with at least one stop:
      - `path` is the decoded polyline only when it decodes to 2 or more points and every point is finite with |lat| ≤ 90 and |lng| ≤ 180 (`decodeGooglePolyline` never throws; on bad input it returns too few or out-of-range points);
      - otherwise the stops in order, closed back to stop 1 when there are 3 or more stops (the route loops).
  - `useServiceMap` fetches `${API_BASE}/api/public/service-map`. It throws `new Error("Service map unavailable")` on a non-OK status or when `isPublicServiceMap` fails.
  - `CoverageMap`:
    - draws each layer's `GooglePolyline` (e-jeep `#1B5E3A` weight 6; e-trike `#C2410C` weight 5) and its stop markers (`stopMarkerIcon` kept; marker title `"{layer name}: {n}. {stop}"`);
    - fits bounds to `coveragePoints`;
    - with no layers it shows `"No routes are published yet."`.
  - `RouteStrip`: shows `name ?? "Route not configured"`, the code chip `"E-JEEP"`, and the given stop names.
  - `Body.tsx` `Coverage`:
    - uses `useServiceMap` and `coverageLayers(data)`;
    - header eyebrow `"E-jeep and e-trike routes"`; h3 is `data?.ejeep?.name ?? "E-jeep route"` plus `" · {n} e-trike route(s)"` when n > 0;
    - badge `error ? "Map unavailable" : layers.length ? "Published routes" : "Not configured"`;
    - `RouteStrip` gets `name={data?.ejeep?.name ?? null}` and `stops={data?.ejeep?.stops.map((s) => s.name) ?? []}`;
    - add a two-item legend (E-jeep / E-trike colours) under the map.
  - `ProductPhone.tsx`:
    - replace the `@/lib/loops` import with `useServiceMap` (`@/lib/use-service-map`) and `coverageLayers` (`@/lib/service-map`);
    - `const { data } = useServiceMap()`, then `const ejeep = coverageLayers(data).find((l) => l.kind === "ejeep")`;
    - when `ejeep` exists and `ejeep.path.length >= 2`, project `ejeep.path` with stops `ejeep.stops.map((s) => s.position)`; otherwise use `fallbackStops` for both path and stops (so path and stops always share one projection);
    - keep `fallbackStops`, `projectRoute` and the `route.stops.slice(0, -1)` rendering unchanged.
  - Delete `lib/loops.ts`. `grep -r "lib/loops" artifacts/landing/src` must return nothing.
- [ ] **Step 4: Run** `pnpm --filter @workspace/landing test`, `pnpm --filter @workspace/landing run typecheck` and `pnpm --filter @workspace/landing run build`. Expected: PASS. On the local stack (`VITE_API_URL` pointing at the local A1 server), open the landing page. The map must show the e-jeep stops and each active e-trike route, and the browser network log must show no `/api/loops` request.
- [ ] **Step 5: Commit**
  `git add artifacts/landing/src/lib/service-map.ts artifacts/landing/src/lib/use-service-map.ts artifacts/landing/src/lib/service-map.test.ts artifacts/landing/src/components/CoverageMap.tsx artifacts/landing/src/components/RouteStrip.tsx artifacts/landing/src/components/Body.tsx artifacts/landing/src/components/ProductPhone.tsx`
  `git rm artifacts/landing/src/lib/loops.ts`
  `git commit -m "feat(landing): coverage map from the public service map" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

---

## Contract problems (all resolved)

All items below were raised while drafting and are now recorded in the contract and Plan A1; they are kept for history. Nothing in this plan waits on them.

1. **The e-trike km switch-over date has no API field.** Spec §5.7 says "reports and the admin statistics page say from which date e-trike km is GPS km on duty". Contract §4 says only "Reports name the date", and no schema carries it. A1 Task 15 (ruling R7) adds `etrikeGpsKmFrom: string | null` (Manila `YYYY-MM-DD`, the date of the first duty session) to `DailyAnalyticsResponse` and `EnvironmentalImpactSummary`; A2 adopts that name. Proposed §4 line: "`DailyAnalyticsResponse` and `EnvironmentalImpactSummary` carry `etrikeGpsKmFrom: string | null`, the Manila date from which e-trike km is GPS km on duty." Resolved: contract §4 (A1 R7).
2. **`directionLabel` is ambiguous for end stops.** The rule says "towards + the next isEnd stop after this one … (the route's last stop if none is marked)". It does not say whether "after this one" excludes the stop itself. If it does not, an `isEnd` stop, or the last stop when none is marked, would read "towards <its own name>". A2 only displays the server's labels, so the server rule is what needs fixing. Resolved: contract §3 `directionLabel` rule (strictly after this stop, wrapping round).
3. **Class change and e-trike unassignment are not in the contract.** Spec §5.7 says changing a class to or from e-trike "unassigns them from their route". Contract §4 covers closing duty sessions on unassignment but never says that `updateDriverServiceClass` unassigns; A1 Task 14 does it. Task 7's warning text ("They are removed from their e-trike route.") depends on it. Proposed §4 line: "`updateDriverServiceClass` to or from etrike deletes the driver's e-trike `loop_vehicles` row and closes any open duty session." Resolved: contract §4 (A1 R12).
4. **Route field bounds are unspecified.** The contract gives routes only `name`, `description?` and `fare: number`; it bounds stop names only. A1 Task 4's zod originally used fare 0–1000. A2 (Task 2) uses name 1–120 after collapsing spaces, description ≤ 1000, and a fare more than ₱0, at most ₱1,000, with at most 2 decimals. Proposed §3 line: "Route `name` 1–120 characters, `description` at most 1000 characters, `fare` more than 0 and at most 1000 with at most 2 decimals." A1's zod then refuses a ₱0 fare as the dashboard does. Resolved: contract §3 route-fields line (A1 R16): fare > 0 and ≤ 1000, at most 2 decimals.
5. **Minor gaps.**
   - a. `adminListEtrikeRoutes` does not say it includes inactive routes. A2 assumes it lists every e-trike route (active and inactive) and never route 1, which reactivation needs. Resolved: contract §3.
   - b. The responses of `adminUpdateEtrikeRoute`, `adminAssignEtrikeDriver` and `adminUnassignEtrikeDriver` are not specified; A1 ruling R5 makes each an `AdminEtrikeRoute`. A2 does not depend on them: it refetches the list after every mutation (resolved: contract §3). A2 reads only the contract's own responses: the 201 `AdminEtrikeRoute` of `adminCreateEtrikeRoute` (Tasks 2 and 4) and the `AdminEtrikeRoute` of `adminReplaceEtrikeStops` (Task 4).
   - c. `AdminEtrikeRoute` carries no `limits` or `pinBounds` the way the e-jeep GET does, so A2 hard-codes 2/40/120 and the e-jeep box.
   - d. `adminUpdateEtrikeRoute` does not say whether `description` and `municipality` accept `null` to clear them. Task 3's `updateRouteBody` sends `{ municipality: null }` / `{ description: null }` when the admin clears them, so the OpenAPI schema must mark both nullable. Proposed §3 line: "In the `adminUpdateEtrikeRoute` body, `description` and `municipality` are nullable; null clears them." Resolved: contract §3 (A1 R16).
   - e. The contract does not say whether `adminCreateEtrikeRoute` creates the route active. A1 Task 12 creates it active, so `GET /public/service-map` shows the picker's placeholder names ("Stop 1…N", "towards Stop N") until an admin renames them. Task 4 opens the new route's stops with a notice to name them. Open question for the ruling: should a new route start inactive? If yes, A1 creates it with `isActive = false` (or the contract adds an optional `isActive` to the create body), and A2 only extends the notice with "Then turn the route on in Details." Resolved: contract §3, created active (A1 Task 12), with no `isActive` in the create body; Task 4's notice to name the stops stays.
   - f. The type names `AdminCreateEtrikeRouteBody` and `AdminUpdateEtrikeRouteBody` that A2 imports hold because A1 Task 10 declares named schemas with exactly those names. Resolved: contract §3.

## Not planned here, and why

- **Legal text** on the website (`/terms`, `/privacy` via `@workspace/legal-content`) belongs to Plan B.
- **Ilocano draft** (`i18n.ts`): it is hidden behind `ILOCANO_READY = false` and still describes on-demand e-trikes. It needs a native speaker's review, so it is left alone.
- **Browser checks of the admin pages** (map clicks, the pin dialog) need the local API with A1's endpoints and a Google Maps browser key. The plan pins all logic in unit tests and leaves visual checks to the reviewer on the local stack, never production.
