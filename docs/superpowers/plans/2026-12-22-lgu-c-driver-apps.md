# LGU Driver and C-trike Driver Apps Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the E-Jeep Driver build into "MOVE LGU Driver", whose mode comes from each signed-in account's service class (e-jeep unchanged, e-trike gets a Route tab), and turn the Trike Driver build into the c-trike-only "MOVE C-trike Driver".

**Architecture:** A pure `lib/driver-mode.ts` works out the mode from the build and the account's `serviceClass`. `DriverGateContext` exposes the mode. The home tab renders one of three separate screen components (e-jeep runs, e-trike route, c-trike on-demand), so no hook ever runs conditionally. The e-trike Route tab polls Plan A1's `getMyEtrikeRoute` every 10 s, sets Full with `setMyEtrikeFull`, and goes online through the existing `DriverStatusContext` and its shift check. App names, sign-up options, the wrong-app link and the e-trike copy change per build.

**Tech Stack:** Expo 54 / React Native 0.81, expo-router, TanStack Query with the orval-generated `@workspace/api-client-react`, and node:test via tsx for the pure `lib/*.ts` logic.

**Spec:** docs/superpowers/specs/2026-12-22-lgu-etrike-ctrike-redesign-design.md (§5.2 client side, §5.4, §5.5, §5.10 step 3). **Contract:** docs/superpowers/plans/2026-12-22-lgu-redesign-contract.md (§1, §3 driver endpoints, §5).

**Before Task 1:** branch `feat/lgu-driver-apps` from a `main` that already has Plan A1 merged, because Task 7 needs A1's generated client. Task 8 (phone tests) also needs Plan A2 merged, for the local dashboard's "E-trike routes" page and the class column in Applications. Release step 3 (spec §5.10) also needs A1 deployed and Plan B's legal version merged. None of this is needed to run Tasks 1–7's tests.

## Global Constraints

- No new dependencies. `artifacts/driver/package.json` does not change.
- OpenAPI first: this plan adds no endpoint. It only uses A1's generated `useGetMyEtrikeRoute`, `getGetMyEtrikeRouteQueryKey`, `useSetMyEtrikeFull` and `DriverEtrikeRoute`. Never hand-edit `lib/api-client-react/src/generated/*`. If a name differs, fix it in A1's `lib/api-spec/openapi.yaml`, then run `pnpm --filter @workspace/api-spec run codegen`.
- The installed apps (passenger vc6, trike v5, driver v8) must keep working. This plan changes only the new builds.
- `/fixed-loop/*` responses stay byte-identical. The e-jeep mode calls the same endpoints with the same parameters as today.
- These values do not change: header values `X-Move-App: ejeep-driver` / `trike-driver`, package ids `com.moveapayao.driver` / `com.moveapayao.trike`, and schemes `moveapayaodriver` / `moveapayaotrike`. The builds therefore install as updates.
- Display names (contract §5): `"MOVE LGU Driver"` for variant `ejeep` and `"MOVE C-trike Driver"` for variant `trike`.
- `appForServiceClass`: `ejeep` → `"ejeep-driver"`, `etrike` → `"ejeep-driver"`, `ctrike` → `"trike-driver"` (contract §1).
- E-trike mode has no ride requests, no terminal queue, no earnings, no wellness sharing (only the delete-only path, ruling C5) and no work summary. Being online is not active work. SOS works as today.
- E-trike endpoints are polled every 10 s (`ETRIKE_ROUTE_POLL_MS = 10_000`) and are never persisted to the device.
- Pure logic lives in `lib/*.ts` with no React Native imports and is tested with node:test. Every `lib/*.ts` file this plan creates or edits (`driver-mode`, `signup-vehicles`, `driver-gates`, `shift-check`, `location-gate`, `wellness-view`, `etrike-route-view`) imports with relative paths only, and takes anything from `app-variant.ts` as `import type` only. A value import of `app-variant` (or any `@/` path to it) loads expo-constants and breaks node:test. `wrong-app.ts` is the exception: it keeps its existing `@/lib/app-variant` import, and tests only read it as text.
- Contract problems found by this plan are recorded in "Rulings ledger (Plan C)" at the end. The contract edit for ruling C1 lands in Task 1's commit (contract line 11).
- Run tests from `artifacts/driver`: `../api-server/node_modules/.bin/tsx --test lib/<file>.test.ts`. Full suite: `../api-server/node_modules/.bin/tsx --test lib/*.test.ts` (this plan adds no tests outside `lib/`).
- Typecheck: `npx tsc --build` at the repo root (libs), then `pnpm --filter @workspace/driver run typecheck`.
- Every commit ends with the trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Use a second `-m` for it.
- Never push, merge, deploy, build a release profile (`preview*`, `production*`, `pilot*` point at the production API), or contact production. Phone tests use the local test server only.

## Review Focus

1. **A Full switch that never reached the server.** The driver taps Full with no signal and believes it is on, so the e-trike clears waits it cannot serve (anti-goal: a passenger left at the stop). Pinned by Task 6 `displayedFull` and Task 7 wiring (`setFullError(ETRIKE_FULL_ERROR)` on failure, and the switch reverts).
2. **No signal on the route fetch.** A failed `/drivers/me/etrike-route` must not read as "Not assigned to a route yet", and must not hide Go offline or SOS. Pinned by Task 6 `etrikeHomeState` and `etrikeOnlineControl`.
3. **Stops edited by the admin mid-shift.** If `lastStopId` points at a retired stop, or the route has fewer stops than the look-ahead, nothing wrong may be highlighted and the screen must not crash. Pinned by Task 6 `nextStopIds`.
4. **Class changed or unassigned while the app is open** (e-trike ↔ e-jeep, or to c-trike). Moving into a 403/404 from the route endpoint, or into `{ assignment: null }`, must refetch the profile once, so the mode or the wrong-app gate follows. A lasting 403 must not refetch it every 10 s. Pinned by Task 6 `routeFetchSignal` / `profileRefetchOnTransition` and Task 7 wiring.
5. **Gates in e-trike mode.** Active work must be known at once (never "unknown"), so re-consent, municipality and location are full-screen and block going online. An open SOS still defers them. If the mode's variant never reaches `deriveActiveWork`, every gate stays a deferred banner and shift restore waits forever. Pinned by Task 4 "e-trike mode: active work is never unknown" and its wiring asserts on `useDriverActiveWork(..., variant)` and `deriveActiveWork({ isDriver, variant, ...})`.

---

### Task 1: Driver mode and the LGU app mapping

**Files:**
- Create: `artifacts/driver/lib/driver-mode.ts`
- Create: `artifacts/driver/lib/driver-mode.test.ts`
- Modify: `artifacts/driver/lib/wrong-app.ts`
- Modify: `artifacts/driver/components/WrongAppGate.tsx`
- Modify: `docs/superpowers/plans/2026-12-22-lgu-redesign-contract.md` (§5: the ruling C1 line, see the ledger)

**Interfaces:**
- Consumes: `type AppVariant` from `lib/app-variant.ts` (`import type { AppVariant } from "./app-variant"`), `LEGAL_BASE_URL` from `lib/legal.ts`.
- Produces (in `lib/driver-mode.ts`):
  ```ts
  export type DriverMode = "ejeep" | "etrike" | "ctrike";
  /** The work vocabulary the copy helpers take: the C-trike build keeps its old name "trike". */
  export type WorkVariant = "ejeep" | "etrike" | "trike";
  export function appForServiceClass(serviceClass?: string | null): "ejeep-driver" | "trike-driver" | null;
  export function driverModeFor(variant: AppVariant, serviceClass: string | null | undefined): DriverMode | null;
  export function workVariantFor(mode: DriverMode | null, variant: AppVariant): WorkVariant;
  export function homeTabTitle(mode: DriverMode | null): "Runs" | "Route" | "Home";
  export function websiteDownloadUrl(siteBaseUrl: string): string;
  ```
- `lib/wrong-app.ts` re-exports `appForServiceClass` from `./driver-mode` (contract §1: the mapping lives in `wrong-app.ts`), keeps `isServiceClassForOtherApp`, and drops `playStoreUrl`.

- [ ] **Step 1: Write the failing test** `lib/driver-mode.test.ts`:
  ```ts
  import { test } from "node:test";
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  import { appForServiceClass, driverModeFor, homeTabTitle, websiteDownloadUrl, workVariantFor } from "./driver-mode";

  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

  test("appForServiceClass: e-jeep and e-trike use the LGU app, c-trike its own", () => {
    assert.equal(appForServiceClass("ejeep"), "ejeep-driver");
    assert.equal(appForServiceClass("etrike"), "ejeep-driver");
    assert.equal(appForServiceClass("ctrike"), "trike-driver");
    assert.equal(appForServiceClass(undefined), null);
    assert.equal(appForServiceClass("bus"), null);
  });

  test("driverModeFor: the LGU build follows the account, the C-trike build is c-trike only", () => {
    assert.equal(driverModeFor("ejeep", "ejeep"), "ejeep");
    assert.equal(driverModeFor("ejeep", "etrike"), "etrike");
    assert.equal(driverModeFor("ejeep", "ctrike"), "ejeep"); // the wrong-app gate blocks this account
    assert.equal(driverModeFor("ejeep", undefined), null);   // profile not fetched yet: never guess
    assert.equal(driverModeFor("ejeep", null), null);
    assert.equal(driverModeFor("trike", "ctrike"), "ctrike");
    assert.equal(driverModeFor("trike", "etrike"), "ctrike"); // the wrong-app gate blocks this account
    assert.equal(driverModeFor("trike", undefined), "ctrike");
  });

  test("workVariantFor and homeTabTitle", () => {
    assert.equal(workVariantFor("etrike", "ejeep"), "etrike");
    assert.equal(workVariantFor("ejeep", "ejeep"), "ejeep");
    assert.equal(workVariantFor("ctrike", "trike"), "trike");
    assert.equal(workVariantFor(null, "ejeep"), "ejeep");
    assert.equal(workVariantFor(null, "trike"), "trike");
    assert.equal(homeTabTitle("ejeep"), "Runs");
    assert.equal(homeTabTitle("etrike"), "Route");
    assert.equal(homeTabTitle("ctrike"), "Home");
    assert.equal(homeTabTitle(null), "Runs");
  });

  test("the wrong-app screen links to the website download section, not the Play Store", () => {
    assert.equal(websiteDownloadUrl("https://moveapayao.com"), "https://moveapayao.com/#download");
    assert.equal(websiteDownloadUrl("https://moveapayao.com/"), "https://moveapayao.com/#download");
    assert.doesNotMatch(read("./wrong-app.ts"), /play\.google\.com|playStoreUrl/);
    assert.match(read("./wrong-app.ts"), /appForServiceClass[^;]*from "\.\/driver-mode"/);
    const gate = read("../components/WrongAppGate.tsx");
    assert.match(gate, /websiteDownloadUrl\(LEGAL_BASE_URL\)/);
    assert.doesNotMatch(gate, /playStoreUrl|openOtherAppStore/);
  });
  ```
- [ ] **Step 2: Run it.** `cd artifacts/driver && ../api-server/node_modules/.bin/tsx --test lib/driver-mode.test.ts`. Expected: FAIL, `Cannot find module './driver-mode'`.
- [ ] **Step 3: Implement.**
  - `lib/driver-mode.ts`, using relative and type-only imports only:
    - `driverModeFor`: `"trike"` gives `"ctrike"`. `"ejeep"` gives `null` for null or undefined, `"etrike"` for `"etrike"`, and `"ejeep"` for anything else.
    - `workVariantFor`: `"etrike"` gives `"etrike"` and `"ctrike"` gives `"trike"`. `"ejeep"` gives `"ejeep"`, and `null` falls back to the build (`"trike"` or `"ejeep"`).
    - `websiteDownloadUrl` strips trailing slashes and appends `/#download`.
  - `lib/wrong-app.ts`: delete the local `appForServiceClass` and `playStoreUrl`. Add both `import { appForServiceClass } from "./driver-mode";` (a re-export binds no local name, and `isServiceClassForOtherApp` calls it) and `export { appForServiceClass } from "./driver-mode";`. Keep the `DRIVER_APP_HEADER, OTHER_APP` import from `@/lib/app-variant` as it is (this file is not loaded by node:test; the test reads it as text). `WRONG_APP_BODY` and `GET_OTHER_APP_LABEL` stay as they are; they pick up the new names in Task 2.
  - `components/WrongAppGate.tsx`: rename `openOtherAppStore` to `openOtherAppDownload()` and make it call `Linking.openURL(websiteDownloadUrl(LEGAL_BASE_URL))`. Drop the `OTHER_APP` and `playStoreUrl` imports.
  - Contract §5: append the bullet "The website keeps `<section id="download">`; the driver wrong-app screen opens `<site>/#download`." (ruling C1), unless the coordinator has already added it.
- [ ] **Step 4: Run it.** Same command. Expected: PASS (4 tests).
- [ ] **Step 5: Commit.** `git add artifacts/driver/lib/driver-mode.ts artifacts/driver/lib/driver-mode.test.ts artifacts/driver/lib/wrong-app.ts artifacts/driver/components/WrongAppGate.tsx docs/superpowers/plans/2026-12-22-lgu-redesign-contract.md && git commit -m "feat(driver): driver mode and LGU app mapping for e-trike accounts" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 2: App names and location permission text per build

**Files:**
- Modify: `artifacts/driver/app.config.js`
- Modify: `artifacts/driver/lib/app-variant.ts`
- Modify: `artifacts/driver/lib/wellness-view.ts`
- Modify: `artifacts/driver/lib/wellness-view.test.ts`
- Modify: `artifacts/driver/app/wellness.tsx`
- Create: `artifacts/driver/lib/app-config.test.ts`

**Interfaces:**
- Produces: `VARIANTS[*].name` in both `app.config.js` and `lib/app-variant.ts` = `"MOVE LGU Driver"` (ejeep) / `"MOVE C-trike Driver"` (trike). This makes `APP_DISPLAY_NAME`, `OTHER_APP.name`, `WRONG_APP_BODY` ("This account is for MOVE C-trike Driver.") and the in-app brand ("MOVE LGU" / "MOVE C-trike" + "Driver") follow.
- Produces: `app.config.js` `VARIANTS[*].locationText`, written into the `expo-location` plugin entry's `locationWhenInUsePermission` and `locationAlwaysAndWhenInUsePermission`:
  - ejeep: `"MOVE LGU Driver uses your location while you are online to show your vehicle to passengers on your route and to keep you safe."`
  - trike: `"MOVE C-trike Driver uses your location to broadcast your position to nearby passengers and match you with ride requests."`

- [ ] **Step 1: Write the failing test** `lib/app-config.test.ts`:
  ```ts
  import { test } from "node:test";
  import assert from "node:assert/strict";
  import { createRequire } from "node:module";
  import { readFileSync } from "node:fs";

  const require = createRequire(import.meta.url);
  const LGU_TEXT = "MOVE LGU Driver uses your location while you are online to show your vehicle to passengers on your route and to keep you safe.";
  const CTRIKE_TEXT = "MOVE C-trike Driver uses your location to broadcast your position to nearby passengers and match you with ride requests.";

  function configFor(variant: string) {
    const prev = process.env.APP_VARIANT;
    process.env.APP_VARIANT = variant;
    try {
      delete require.cache[require.resolve("../app.config.js")];
      return require("../app.config.js")();
    } finally {
      if (prev === undefined) delete process.env.APP_VARIANT; else process.env.APP_VARIANT = prev;
    }
  }
  const locationPlugin = (c: any) => c.plugins.find((p: unknown) => Array.isArray(p) && p[0] === "expo-location")[1];

  test("LGU build: new name, same ids, no 'ride requests' in the permission text", () => {
    const c = configFor("ejeep");
    assert.equal(c.name, "MOVE LGU Driver");
    assert.equal(c.scheme, "moveapayaodriver");
    assert.equal(c.android.package, "com.moveapayao.driver");
    assert.equal(c.ios.bundleIdentifier, "com.moveapayao.driver");
    assert.equal(locationPlugin(c).locationWhenInUsePermission, LGU_TEXT);
    assert.equal(locationPlugin(c).locationAlwaysAndWhenInUsePermission, LGU_TEXT);
    assert.doesNotMatch(LGU_TEXT, /ride requests/);
  });

  test("C-trike build: new name, same ids", () => {
    const c = configFor("trike");
    assert.equal(c.name, "MOVE C-trike Driver");
    assert.equal(c.scheme, "moveapayaotrike");
    assert.equal(c.android.package, "com.moveapayao.trike");
    assert.equal(locationPlugin(c).locationWhenInUsePermission, CTRIKE_TEXT);
    assert.equal(locationPlugin(c).locationAlwaysAndWhenInUsePermission, CTRIKE_TEXT);
  });

  test("other plugins and the location flags are unchanged", () => {
    const base = require("../app.json").expo;
    const names = (ps: unknown[]) => ps.map((p) => (Array.isArray(p) ? p[0] : p));
    for (const v of ["ejeep", "trike"]) {
      const c = configFor(v);
      assert.deepEqual(names(c.plugins), names(base.plugins));
      assert.equal(locationPlugin(c).isAndroidBackgroundLocationEnabled, true);
      assert.equal(locationPlugin(c).isAndroidForegroundServiceEnabled, true);
    }
  });

  test("lib/app-variant.ts carries the same names", () => {
    const src = readFileSync(new URL("./app-variant.ts", import.meta.url), "utf8");
    assert.match(src, /name: "MOVE LGU Driver"/);
    assert.match(src, /name: "MOVE C-trike Driver"/);
    assert.doesNotMatch(src, /MOVE E-Jeep Driver|MOVE Trike Driver/);
  });
  ```
  In `lib/wellness-view.test.ts`, change the `TRIKE_WELLNESS_INTRO` assertion to `assert.match(TRIKE_WELLNESS_INTRO, /only for e-jeep drivers in MOVE LGU Driver/);`.
- [ ] **Step 2: Run it.** `../api-server/node_modules/.bin/tsx --test lib/app-config.test.ts lib/wellness-view.test.ts`. Expected: FAIL. The name is still "MOVE E-Jeep Driver" and the permission text is still app.json's "MOVE Apayao Driver ... ride requests".
- [ ] **Step 3: Implement.**
  - `app.config.js`: update the names, add `locationText`, and return `plugins: base.plugins.map(...)`. The map replaces only the two permission strings of the `["expo-location", {...}]` entry and spreads its other options. `app.json` is not changed.
  - `lib/app-variant.ts`: change the two `name` values.
  - `lib/wellness-view.ts`: set `TRIKE_WELLNESS_INTRO` to `"Wellness sharing is only for e-jeep drivers in MOVE LGU Driver. You can delete the wellness data from your earlier e-jeep driving here."`.
  - `app/wellness.tsx`: change "Update MOVE E-Jeep Driver" to "Update MOVE LGU Driver".
- [ ] **Step 4: Run it.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/driver/app.config.js artifacts/driver/lib/app-variant.ts artifacts/driver/lib/app-config.test.ts artifacts/driver/lib/wellness-view.ts artifacts/driver/lib/wellness-view.test.ts artifacts/driver/app/wellness.tsx && git commit -m "feat(driver): MOVE LGU Driver and MOVE C-trike Driver names" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 3: Sign-up options per build

**Files:**
- Create: `artifacts/driver/lib/signup-vehicles.ts`
- Create: `artifacts/driver/lib/signup-vehicles.test.ts`
- Modify: `artifacts/driver/app/(auth)/signup.tsx`

**Interfaces:**
- Consumes: `vehicleTypeLabel` (`import { vehicleTypeLabel } from "./vehicle-label"`), `import type { AppVariant } from "./app-variant"`.
- Produces: `export interface SignupVehicle { value: string; label: string; seats: number }` and `export function signupVehiclesFor(variant: AppVariant): SignupVehicle[]`.

- [ ] **Step 1: Write the failing test** `lib/signup-vehicles.test.ts`:
  ```ts
  import { test } from "node:test";
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  import { signupVehiclesFor } from "./signup-vehicles";

  test("LGU build offers E-jeepney, Jeepney and E-trike; the first stays the default", () => {
    assert.deepEqual(signupVehiclesFor("ejeep"), [
      { value: "e-jeepney", label: "E-jeep", seats: 20 },
      { value: "jeepney", label: "Jeepney", seats: 12 },
      { value: "e-trike", label: "E-trike", seats: 4 },
    ]);
  });

  test("C-trike build offers C-trike only", () => {
    assert.deepEqual(signupVehiclesFor("trike"), [{ value: "c-trike", label: "C-trike (converted)", seats: 4 }]);
  });

  test("wiring: the sign-up screen uses the build's list", () => {
    const src = readFileSync(new URL("../app/(auth)/signup.tsx", import.meta.url), "utf8");
    assert.match(src, /const VEHICLES = signupVehiclesFor\(APP_VARIANT\)/);
  });
  ```
- [ ] **Step 2: Run it.** `../api-server/node_modules/.bin/tsx --test lib/signup-vehicles.test.ts`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `lib/signup-vehicles.ts` with the two lists above. Labels come from `vehicleTypeLabel(value)`; the c-trike label is `` `${vehicleTypeLabel("c-trike")} (converted)` ``. In `signup.tsx`, replace the inline `VEHICLES` ternary with `const VEHICLES = signupVehiclesFor(APP_VARIANT);`. No server change is needed: after A1, "e-trike" from the `ejeep-driver` header maps to `ejeep-driver` (contract §1).
- [ ] **Step 4: Run it.** Same command. Expected: PASS (3 tests).
- [ ] **Step 5: Commit.** `git add artifacts/driver/lib/signup-vehicles.ts artifacts/driver/lib/signup-vehicles.test.ts "artifacts/driver/app/(auth)/signup.tsx" && git commit -m "feat(driver): sign-up options per build" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 4: E-trike mode in gates, active work and the Profile cards

**Files:**
- Modify: `artifacts/driver/lib/driver-gates.ts`
- Modify: `artifacts/driver/lib/driver-gates.test.ts`
- Modify: `artifacts/driver/contexts/DriverGateContext.tsx`
- Modify: `artifacts/driver/app/_layout.tsx`
- Modify: `artifacts/driver/components/WorkSummaryCard.tsx`
- Modify: `artifacts/driver/lib/wellness-view.ts`
- Modify: `artifacts/driver/lib/wellness-view.test.ts`
- Modify: `artifacts/driver/components/WellnessProfileRow.tsx`
- Modify: `artifacts/driver/app/wellness.tsx`

**Interfaces:**
- Consumes: `DriverMode`, `WorkVariant`, `driverModeFor`, `workVariantFor` (Task 1).
- Produces:
  - `deriveActiveWork` input `variant: WorkVariant` (was `"trike" | "ejeep"`). For `"etrike"`, an approved driver gets `NO_ACTIVE_WORK`, never `"unknown"`.
  - `DriverGateValue.mode: DriverMode | null`, set to `driverModeFor(APP_VARIANT, profileData?.driverProfile?.serviceClass)` from this session's profile.
  - In `lib/wellness-view.ts`: `export function wellnessDeleteOnly(appVariant: string, serviceClass: string | null | undefined): boolean` (true for the C-trike build, or for an e-trike account in the LGU build), and `showTrikeWellnessRow(input: { deleteOnly: boolean; leftover: WellnessLeftoverLike | undefined }): boolean` (was `appVariant: string`). Ruling C5: an e-trike account keeps the delete-only wellness path the Trike build gives it today.

- [ ] **Step 1: Write the failing tests.** Append to `lib/driver-gates.test.ts`, after the `SCREEN`/`BANNER` helpers, and import `withSosWork`:
  ```ts
  test("e-trike mode: active work is never unknown; gates are full screen unless an SOS is open", () => {
    const work = deriveActiveWork({ isDriver: true, variant: "etrike" });
    assert.deepEqual(work, NO_ACTIVE_WORK);
    assert.deepEqual(deriveActiveWork({ isDriver: true, variant: "etrike", runLists: [undefined] }), NO_ACTIVE_WORK);
    assert.deepEqual(resolveDriverGate({ ...base, needsReconsent: true, activeWork: work }), SCREEN("reconsent"));
    assert.deepEqual(resolveDriverGate({ ...base, locationOff: true, activeWork: work }), SCREEN("location"));
    assert.deepEqual(resolveDriverGate({ ...base, needsReconsent: true, activeWork: withSosWork(work, true) }), BANNER("reconsent"));
  });

  test("wiring: the gate context derives the mode and only the e-jeep mode reads runs", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const ctx = read("../contexts/DriverGateContext.tsx");
    assert.match(ctx, /driverModeFor\(APP_VARIANT, profileData\?\.driverProfile\?\.serviceClass\)/);
    assert.match(ctx, /const runsOn = enabled && isDriver && variant === "ejeep"/);
    // The mode's variant must reach deriveActiveWork, or e-trike stays "unknown" forever (Review Focus 5).
    assert.match(ctx, /useDriverActiveWork\([^)]*variant\)/);
    assert.match(ctx, /deriveActiveWork\(\{\s*isDriver,\s*variant,/);
    assert.doesNotMatch(ctx, /isTrike \? "trike" : "ejeep"/);
    assert.match(read("../app/_layout.tsx"), /FixedLoopLiveProvider enabled=\{isAuthenticated && APP_VARIANT === "ejeep" && gate\.mode !== "etrike"\}/);
    // null (profile not loaded yet, e.g. an offline cold start) keeps today's card and its saved data.
    assert.match(read("../components/WorkSummaryCard.tsx"), /if \(APP_VARIANT !== "ejeep" \|\| mode === "etrike"\) return null;/);
  });
  ```
  In `lib/wellness-view.test.ts`, add `import { readFileSync } from "node:fs";` and `wellnessDeleteOnly` to the imports. Replace the four `showTrikeWellnessRow` assertions in "the Profile row shows only in the Trike build…" with:
  ```ts
  assert.equal(showTrikeWellnessRow({ deleteOnly: true, leftover: { hasData: true } }), true);
  assert.equal(showTrikeWellnessRow({ deleteOnly: true, leftover: { hasData: false } }), false);
  assert.equal(showTrikeWellnessRow({ deleteOnly: true, leftover: undefined }), false);
  assert.equal(showTrikeWellnessRow({ deleteOnly: false, leftover: { hasData: true } }), false);
  ```
  and append:
  ```ts
  describe("e-trike accounts in MOVE LGU Driver: delete-only wellness", () => {
    it("wellnessDeleteOnly: the C-trike build, or an e-trike account in the LGU build", () => {
      assert.equal(wellnessDeleteOnly("trike", "ctrike"), true);
      assert.equal(wellnessDeleteOnly("trike", undefined), true);
      assert.equal(wellnessDeleteOnly("ejeep", "etrike"), true);
      assert.equal(wellnessDeleteOnly("ejeep", "ejeep"), false);
      assert.equal(wellnessDeleteOnly("ejeep", null), false);
    });
    it("wiring: the Profile row and the screen pick the delete-only path from it", () => {
      const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
      const row = read("../components/WellnessProfileRow.tsx");
      assert.match(row, /if \(wellnessDeleteOnly\(APP_VARIANT, serviceClass\)\) return <TrikeRow serviceClass=\{serviceClass\} \/>;/);
      assert.match(row, /showTrikeWellnessRow\(\{ deleteOnly: true, leftover \}\)/);
      const screen = read("../app/wellness.tsx");
      assert.match(screen, /const deleteOnly = wellnessDeleteOnly\(APP_VARIANT, useDriverGate\(\)\.mode\);/);
      assert.match(screen, /\{deleteOnly \? \(\s*<TrikeWellnessBody/);
    });
  });
  ```
- [ ] **Step 2: Run it.** `../api-server/node_modules/.bin/tsx --test lib/driver-gates.test.ts lib/wellness-view.test.ts`. Expected: FAIL. The e-trike case falls into the e-jeep branch and returns `"unknown"`, the wiring regexes do not match, and `wellnessDeleteOnly` is not exported.
- [ ] **Step 3: Implement.**
  - `lib/driver-gates.ts`: add `if (input.variant === "etrike") return NO_ACTIVE_WORK;` after the `isDriver` check, and type `variant` with `WorkVariant` (type-only import from `./driver-mode`).
  - `DriverGateContext.tsx`:
    - Compute `const mode = driverModeFor(APP_VARIANT, profileData?.driverProfile?.serviceClass);` and `const variant = workVariantFor(mode, APP_VARIANT);`.
    - Give `useDriverActiveWork` a third parameter `variant: WorkVariant` and call it as `useDriverActiveWork(isAuthenticated && !!user && !wrongApp, user?.role === "driver", variant)`. Inside it, delete `isTrike`, set `tripsOn = enabled && isDriver && variant === "trike"` and `const runsOn = enabled && isDriver && variant === "ejeep"`, and call `deriveActiveWork({ isDriver, variant, trips, walkUp, runLists })`.
    - Add `mode` to the context value and the `useMemo` deps.
  - `app/_layout.tsx`: `FixedLoopLiveProvider enabled={isAuthenticated && APP_VARIANT === "ejeep" && gate.mode !== "etrike"}`. This keeps an e-trike account off the e-jeep stream; `null` keeps today's behaviour.
  - `WorkSummaryCard.tsx`: first line `const mode = useDriverGate().mode;`, then `if (APP_VARIANT !== "ejeep" || mode === "etrike") return null;`. No hook may come after an early return (React Compiler is on), so the hook call goes first. The profile is never persisted, so `mode` is `null` on an offline cold start; the card must still show its saved `/drivers/me/work-summary` data then, as today.
  - `lib/wellness-view.ts`: `wellnessDeleteOnly` returns `appVariant === "trike" || serviceClass === "etrike"`. `showTrikeWellnessRow` returns `input.deleteOnly && input.leftover?.hasData === true`. Update its doc comment.
  - `WellnessProfileRow.tsx`: `if (wellnessDeleteOnly(APP_VARIANT, serviceClass)) return <TrikeRow serviceClass={serviceClass} />;` then `return <Row … />`. `Row` and `TrikeRow` are separate components, so switching between them when the class changes remounts and never reorders hooks; update the comment that says it depends on the build only. `TrikeRow` calls `showTrikeWellnessRow({ deleteOnly: true, leftover })`. The leftover endpoint has no app guard, so it answers from the LGU build too.
  - `app/wellness.tsx`: first line of `WellnessScreen`, before any other hook result is used: `const deleteOnly = wellnessDeleteOnly(APP_VARIANT, useDriverGate().mode);`. Render `{deleteOnly ? (<TrikeWellnessBody … />) : (<WellnessBody … />)}`. Without this, an e-trike account gets `WellnessBody`, which the server answers with 403 `WELLNESS_EJEEP_ONLY`.
- [ ] **Step 4: Run it.** Same command. Expected: PASS. Then run the full suite. Expected: PASS, because the existing `variant: "trike" | "ejeep"` callers still type-check.
- [ ] **Step 5: Commit.** `git add artifacts/driver/lib/driver-gates.ts artifacts/driver/lib/driver-gates.test.ts artifacts/driver/contexts/DriverGateContext.tsx artifacts/driver/app/_layout.tsx artifacts/driver/components/WorkSummaryCard.tsx artifacts/driver/lib/wellness-view.ts artifacts/driver/lib/wellness-view.test.ts artifacts/driver/components/WellnessProfileRow.tsx artifacts/driver/app/wellness.tsx && git commit -m "feat(driver): e-trike mode in gates, active work and profile cards" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 5: E-trike copy for the shift check and location

**Files:**
- Modify: `artifacts/driver/lib/shift-check.ts`
- Modify: `artifacts/driver/lib/shift-check.test.ts`
- Modify: `artifacts/driver/lib/location-gate.ts`
- Modify: `artifacts/driver/lib/location-gate.test.ts`
- Modify: `artifacts/driver/app/shift-check.tsx`
- Modify: `artifacts/driver/components/DeferredGateBanner.tsx`
- Modify: `artifacts/driver/components/LocationGate.tsx`
- Modify: `artifacts/driver/contexts/DriverStatusContext.tsx`

**Interfaces:**
- Consumes: `WorkVariant`, `workVariantFor`, and `useDriverGate().mode`.
- Produces: `failOutcomeLine(outcome, variant: WorkVariant)`, `afterPassAction({..., variant: WorkVariant})`, `locationDeferredWorkCopy(variant: WorkVariant)`, `locationGateBody(variant: WorkVariant): string` and `backgroundLocationTip(variant: WorkVariant): string`. The e-jeep and c-trike strings stay byte-identical.

- [ ] **Step 1: Write the failing tests.**
  - In `lib/shift-check.test.ts`, inside the I2 test:
    ```ts
    assert.equal(failOutcomeLine("held", "etrike"), "You won't be shown on your route until a check passes.");
    assert.match(failOutcomeLine("ended", "etrike"), /^Your shift has ended\./);
    assert.doesNotMatch(failOutcomeLine("held", "etrike"), /\b(trip|run|rides?)\b/);
    ```
  - Add an `afterPassAction` case using the file's `PassInput` helper: `variant: "etrike"`, `reason: "check"`, `appOnline: true`, `hasActiveWork: false`, and a profile `{ isOnShift: true, isAvailable: false, shiftCheckDate: TODAY }`. Expect `"none"` (only the C-trike prompts on `isAvailable`).
  - In `lib/location-gate.test.ts`:
    ```ts
    test("e-trike location copy says route, never trip or ride", () => {
      assert.equal(locationDeferredWorkCopy("etrike"), LOCATION_DEFERRED_UNKNOWN);
      assert.equal(locationGateBody("etrike"), "MOVE needs your location to show your e-trike to passengers on your route and keep you safe. Turn on location to continue.");
      assert.equal(locationGateBody("trike"), LOCATION_GATE_BODY);
      assert.equal(locationGateBody("ejeep"), LOCATION_GATE_BODY);
      assert.equal(backgroundLocationTip("etrike"), 'Tip: allow location "Always" so passengers keep seeing you on your route when the app is in the background.');
      const old = 'Tip: allow location "Always" so you keep receiving rides when the app is in the background.';
      assert.equal(backgroundLocationTip("trike"), old);
      assert.equal(backgroundLocationTip("ejeep"), old); // e-jeep copy unchanged (spec §5.4)
    });
    test("wiring: screens pass the mode's work variant", () => {
      const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
      assert.match(read("../contexts/DriverStatusContext.tsx"), /setError\(backgroundLocationTip\(workVariantRef\.current\)\)/);
      assert.match(read("../components/LocationGate.tsx"), /locationGateBody\(workVariantFor\(/);
      assert.match(read("../components/DeferredGateBanner.tsx"), /locationDeferredWorkCopy\(workVariantFor\(/);
      const sc = read("../app/shift-check.tsx");
      assert.match(sc, /const variant = workVariantFor\(gate\.mode, APP_VARIANT\);/);
      assert.match(sc, /failOutcomeLine\(failOutcome\(\{[^}]*\}\), variant\)/);
      assert.equal(sc.match(/afterPassAction\(\{[^}]*\bvariant,/g)?.length, 2);
      assert.doesNotMatch(sc, /variant: APP_VARIANT/);
    });
    ```
    The file has no `node:fs` import yet: add `import { readFileSync } from "node:fs";`, and add `backgroundLocationTip` and `locationGateBody` to the existing `./location-gate` import list (`LOCATION_DEFERRED_UNKNOWN`, `LOCATION_GATE_BODY` and `locationDeferredWorkCopy` are already there).
- [ ] **Step 2: Run it.** `../api-server/node_modules/.bin/tsx --test lib/shift-check.test.ts lib/location-gate.test.ts`. Expected: FAIL. `locationGateBody` and `backgroundLocationTip` are not exported, and `failOutcomeLine("held","etrike")` returns the trip text.
- [ ] **Step 3: Implement.**
  - `lib/shift-check.ts` and `lib/location-gate.ts` take `WorkVariant` as `import type { WorkVariant } from "./driver-mode";` (Global Constraints import rule).
  - `failOutcomeLine` returns the line above for `held` + `"etrike"`. The other outcomes are unchanged.
  - `afterPassAction` only widens its type.
  - `locationDeferredWorkCopy("etrike")` returns `LOCATION_DEFERRED_UNKNOWN`.
  - `shift-check.tsx`: right after `const gate = useDriverGate();`, compute `const variant = workVariantFor(gate.mode, APP_VARIANT);`. Use it as the shorthand `variant,` in both `afterPassAction` calls and as `failOutcomeLine(failOutcome({ appOnline, profile: shift }), variant)`.
  - `DeferredGateBanner`: build the `location` entry inside the component from `workVariantFor(useDriverGate().mode, APP_VARIANT)`. Put the hook call at the top of the component, before any return.
  - `LocationGate`: render `locationGateBody(workVariantFor(useDriverGate().mode, APP_VARIANT))`, with the hook call likewise at the top of the component.
  - `DriverStatusContext`: keep `workVariantRef.current = workVariantFor(gate.mode, APP_VARIANT)` up to date each render, and replace the literal tip with `setError(backgroundLocationTip(workVariantRef.current))`.
- [ ] **Step 4: Run it.** Same command. Expected: PASS. Then run the full suite. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/driver/lib/shift-check.ts artifacts/driver/lib/shift-check.test.ts artifacts/driver/lib/location-gate.ts artifacts/driver/lib/location-gate.test.ts artifacts/driver/app/shift-check.tsx artifacts/driver/components/DeferredGateBanner.tsx artifacts/driver/components/LocationGate.tsx artifacts/driver/contexts/DriverStatusContext.tsx && git commit -m "feat(driver): e-trike copy for shift check and location" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 6: E-trike route view model; e-trike endpoints are never persisted

**Files:**
- Create: `artifacts/driver/lib/etrike-route-view.ts`
- Create: `artifacts/driver/lib/etrike-route-view.test.ts`
- Modify: `artifacts/driver/lib/query-persist-rules.ts`
- Modify: `artifacts/driver/lib/offline.test.ts`

**Interfaces:**
- Consumes: the shape of contract `EtrikeStop` / `DriverEtrikeRoute`, typed structurally so the module stays free of the client.
- Produces (in `lib/etrike-route-view.ts`):
  ```ts
  export const ETRIKE_STOP_LOOKAHEAD = 2;        // mirrors contract §2
  export const ETRIKE_ROUTE_POLL_MS = 10_000;    // contract §3
  export interface EtrikeStopLike { id: number; name: string; sequence: number; directionLabel: string; waitingCount: number }
  export interface EtrikeStopRow { id: number; name: string; directionLabel: string; waitingText: string; isNext: boolean; isLast: boolean }
  export type EtrikeHomeState = "loading" | "error" | "unassigned" | "assigned";
  export function sortStops<T extends { sequence: number }>(stops: readonly T[]): T[];
  export function nextStopIds(stops: readonly EtrikeStopLike[], lastStopId: number | null, lookahead?: number): number[];
  export function waitingText(count: number): string;
  export function etrikeStopRows(stops: readonly EtrikeStopLike[], lastStopId: number | null): EtrikeStopRow[];
  export function etrikeHomeState(q: { data: { assignment: unknown | null } | undefined; isError: boolean }): EtrikeHomeState;
  export function etrikeOnlineControl(i: { state: EtrikeHomeState; isOnline: boolean }): "go_online" | "go_offline" | "none";
  export function displayedFull(serverFull: boolean, pending: boolean | null): boolean;
  export function etrikeStatusLine(i: { isOnline: boolean; lastStopName: string | null }): string;
  export function shouldRefetchProfileAfter(err: unknown): boolean;
  /** What the latest route fetch says about the account; null = no answer (loading, network or 5xx). */
  export type RouteFetchSignal = "assigned" | "unassigned" | "denied";
  export function routeFetchSignal(q: { data: { assignment: unknown | null } | undefined; error: unknown; isError: boolean }): RouteFetchSignal | null;
  /** prev = the last non-null signal this panel saw (null before the first). */
  export function profileRefetchOnTransition(prev: RouteFetchSignal | null, next: RouteFetchSignal | null): boolean;
  ```
  Copy constants:
  - `ETRIKE_NOT_ASSIGNED_TITLE = "Not assigned to a route yet"`
  - `ETRIKE_NOT_ASSIGNED_BODY = "An administrator has not assigned you to an e-trike route. Tap Refresh or check back soon."`
  - `ETRIKE_LOAD_ERROR_TITLE = "Couldn't load your route."`
  - `ETRIKE_START_HINT = "Drive to a stop on your route to start."`
  - `ETRIKE_OFFLINE_LINE = "You're offline. Passengers can't see you on the route map."`
  - `ETRIKE_FULL_LABEL = "Full"`
  - `ETRIKE_FULL_HINT = "Turn on when there is no room. Passengers at the stops you pass stay waiting for the next e-trike."`
  - `ETRIKE_FULL_ERROR = "Couldn't change Full. Check your signal and try again."`

- [ ] **Step 1: Write the failing tests** `lib/etrike-route-view.test.ts`:
  ```ts
  import { test } from "node:test";
  import assert from "node:assert/strict";
  import * as v from "./etrike-route-view";

  const stop = (id: number, sequence: number, waitingCount = 0) =>
    ({ id, name: `Stop ${id}`, sequence, directionLabel: "towards Stop 3", waitingCount });
  const LOOP = [stop(1, 1), stop(2, 2), stop(3, 3, 2), stop(4, 4)];

  test("nextStopIds: the next two in loop order, wrapping, ordered by sequence", () => {
    assert.deepEqual(v.nextStopIds(LOOP, 1), [2, 3]);
    assert.deepEqual(v.nextStopIds(LOOP, 3), [4, 1]);
    assert.deepEqual(v.nextStopIds(LOOP, 4), [1, 2]);
    assert.deepEqual(v.nextStopIds([LOOP[3], LOOP[0], LOOP[2], LOOP[1]], 1), [2, 3]);
  });

  test("nextStopIds: nothing before the first stop, for a retired stop, or past the route's size", () => {
    assert.deepEqual(v.nextStopIds(LOOP, null), []);
    assert.deepEqual(v.nextStopIds(LOOP, 99), []);
    assert.deepEqual(v.nextStopIds([stop(1, 1), stop(2, 2)], 1), [2]); // never the last stop itself
    assert.deepEqual(v.nextStopIds([stop(1, 1)], 1), []);
    assert.deepEqual(v.nextStopIds([], null), []);
  });

  test("etrikeStopRows: waiting count on every stop, next and last marked", () => {
    const rows = v.etrikeStopRows(LOOP, 1);
    assert.deepEqual(rows.map((r) => [r.id, r.isLast, r.isNext, r.waitingText]), [
      [1, true, false, "0 waiting"], [2, false, true, "0 waiting"], [3, false, true, "2 waiting"], [4, false, false, "0 waiting"],
    ]);
    assert.equal(rows[0].directionLabel, "towards Stop 3");
    assert.equal(v.waitingText(-1), "0 waiting");
    assert.equal(v.waitingText(3), "3 waiting");
    // Rows come out in sequence order whatever order the server sends (ruling C4).
    assert.deepEqual(v.etrikeStopRows([LOOP[2], LOOP[0], LOOP[3], LOOP[1]], 1).map((r) => r.id), [1, 2, 3, 4]);
    assert.deepEqual(v.sortStops([LOOP[1], LOOP[0]]).map((s) => s.id), [1, 2]);
  });

  test("etrikeHomeState: a failed fetch is never 'not assigned'; a saved answer is kept", () => {
    const A = { route: {}, stops: [] };
    assert.equal(v.etrikeHomeState({ data: undefined, isError: false }), "loading");
    assert.equal(v.etrikeHomeState({ data: undefined, isError: true }), "error");
    assert.equal(v.etrikeHomeState({ data: { assignment: null }, isError: false }), "unassigned");
    assert.equal(v.etrikeHomeState({ data: { assignment: A }, isError: true }), "assigned");
  });

  test("etrikeOnlineControl: go online only when assigned; go offline is always reachable", () => {
    for (const state of ["loading", "error", "unassigned", "assigned"] as const) {
      assert.equal(v.etrikeOnlineControl({ state, isOnline: true }), "go_offline", state);
    }
    assert.equal(v.etrikeOnlineControl({ state: "assigned", isOnline: false }), "go_online");
    assert.equal(v.etrikeOnlineControl({ state: "unassigned", isOnline: false }), "none");
    assert.equal(v.etrikeOnlineControl({ state: "error", isOnline: false }), "none");
  });

  test("displayedFull: the value being sent wins until the PUT settles", () => {
    assert.equal(v.displayedFull(false, true), true);
    assert.equal(v.displayedFull(true, false), false);
    assert.equal(v.displayedFull(true, null), true);
    assert.equal(v.displayedFull(false, null), false);
  });

  test("etrikeStatusLine", () => {
    assert.equal(v.etrikeStatusLine({ isOnline: false, lastStopName: "Stop 1" }), v.ETRIKE_OFFLINE_LINE);
    assert.equal(v.etrikeStatusLine({ isOnline: true, lastStopName: null }), v.ETRIKE_START_HINT);
    assert.equal(v.etrikeStatusLine({ isOnline: true, lastStopName: "Stop 1" }), "Last stop reached: Stop 1");
  });

  test("shouldRefetchProfileAfter: 403/404 mean the class or assignment changed; network and 5xx do not", () => {
    assert.equal(v.shouldRefetchProfileAfter({ status: 403 }), true);
    assert.equal(v.shouldRefetchProfileAfter({ status: 404 }), true);
    assert.equal(v.shouldRefetchProfileAfter({ status: 500 }), false);
    assert.equal(v.shouldRefetchProfileAfter(new TypeError("Network request failed")), false);
    assert.equal(v.shouldRefetchProfileAfter(null), false);
  });

  test("routeFetchSignal: denied wins over saved data; network and 5xx say nothing", () => {
    const A = { route: {}, stops: [] };
    assert.equal(v.routeFetchSignal({ data: undefined, error: { status: 403 }, isError: true }), "denied");
    assert.equal(v.routeFetchSignal({ data: { assignment: A }, error: { status: 404 }, isError: true }), "denied");
    assert.equal(v.routeFetchSignal({ data: { assignment: null }, error: null, isError: false }), "unassigned");
    assert.equal(v.routeFetchSignal({ data: { assignment: A }, error: null, isError: false }), "assigned");
    assert.equal(v.routeFetchSignal({ data: { assignment: A }, error: new TypeError("Network request failed"), isError: true }), null);
    assert.equal(v.routeFetchSignal({ data: undefined, error: { status: 500 }, isError: true }), null);
    assert.equal(v.routeFetchSignal({ data: undefined, error: null, isError: false }), null);
  });

  test("profileRefetchOnTransition: once on moving into denied or unassigned, never per poll", () => {
    assert.equal(v.profileRefetchOnTransition(null, "denied"), true);
    assert.equal(v.profileRefetchOnTransition("assigned", "denied"), true);
    assert.equal(v.profileRefetchOnTransition("denied", "denied"), false);     // a lasting 403 (pending, suspended)
    assert.equal(v.profileRefetchOnTransition("assigned", "unassigned"), true); // class change answered 200 { assignment: null }
    assert.equal(v.profileRefetchOnTransition(null, "unassigned"), true);
    assert.equal(v.profileRefetchOnTransition("unassigned", "unassigned"), false);
    assert.equal(v.profileRefetchOnTransition("denied", "unassigned"), true);
    assert.equal(v.profileRefetchOnTransition("unassigned", "assigned"), false);
    assert.equal(v.profileRefetchOnTransition("assigned", null), false);
  });
  ```
  In `lib/offline.test.ts`, inside `describe("shouldPersistQuery")`:
  ```ts
  it("never persists the e-trike endpoints (live only)", () => {
    for (const path of ["/api/drivers/me/etrike-route", "/api/drivers/me/etrike-full", "/api/etrike/routes", "/api/etrike/routes/3", "/api/etrike/waits/current"]) {
      assert.equal(isDeniedPersistPath(path), true, path);
      assert.equal(shouldPersistQuery(q([path])), false, path);
    }
  });
  ```
- [ ] **Step 2: Run it.** `../api-server/node_modules/.bin/tsx --test lib/etrike-route-view.test.ts lib/offline.test.ts`. Expected: FAIL. The module is missing, and `isDeniedPersistPath("/api/etrike/routes")` is false.
- [ ] **Step 3: Implement.** The module has no imports.
  - `sortStops`: a sorted copy, ascending `sequence`; the input is not mutated.
  - `nextStopIds`: sort by `sequence`, find the index of `lastStopId` (return `[]` if absent or null), then return the ids at `(i + k) % n` for `k = 1 .. min(lookahead, n - 1)`. `lookahead` defaults to `ETRIKE_STOP_LOOKAHEAD`.
  - `waitingText`: `` `${Math.max(0, Math.trunc(count))} waiting` ``.
  - `etrikeStopRows`: `sortStops(stops)` mapped to `{ id, name, directionLabel, waitingText: waitingText(waitingCount), isNext: nextStopIds(stops, lastStopId).includes(id), isLast: id === lastStopId }`.
  - `etrikeHomeState`: `data` present gives `assignment ? "assigned" : "unassigned"`, whatever `isError` says. Otherwise `isError ? "error" : "loading"`.
  - `etrikeOnlineControl`: `isOnline` gives `"go_offline"`. Otherwise `state === "assigned" ? "go_online" : "none"`.
  - `displayedFull`: `pending ?? serverFull`.
  - `etrikeStatusLine`: offline gives `ETRIKE_OFFLINE_LINE`; online with no `lastStopName` gives `ETRIKE_START_HINT`; else `` `Last stop reached: ${lastStopName}` ``.
  - `shouldRefetchProfileAfter`: a numeric `status` of 403 or 404.
  - `routeFetchSignal`: `isError && shouldRefetchProfileAfter(error)` gives `"denied"`. Otherwise, with `data` present and `!isError`, `assignment ? "assigned" : "unassigned"`. Everything else is `null`.
  - `profileRefetchOnTransition`: `(next === "denied" || next === "unassigned") && next !== prev`.
  - `lib/query-persist-rules.ts`: add `/^\/api\/etrike(\/|$)/` to `DENIED_PATHS` with a comment ("e-trike hop-on data: live only, contract §3"). `/api/drivers/me/etrike-*` is already covered by the `/drivers/me` rule.
- [ ] **Step 4: Run it.** Same command. Expected: PASS.
- [ ] **Step 5: Commit.** `git add artifacts/driver/lib/etrike-route-view.ts artifacts/driver/lib/etrike-route-view.test.ts artifacts/driver/lib/query-persist-rules.ts artifacts/driver/lib/offline.test.ts && git commit -m "feat(driver): e-trike route view model; e-trike endpoints never persisted" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 7: E-trike Route tab in MOVE LGU Driver

**Files:**
- Create: `artifacts/driver/components/EtrikeRoutePanel.tsx`
- Modify: `artifacts/driver/app/(tabs)/index.tsx`
- Modify: `artifacts/driver/app/(tabs)/_layout.tsx`
- Test: `artifacts/driver/lib/etrike-route-view.test.ts` (wiring)

**Interfaces:**
- Consumes (generated by A1; check first):
  - `useGetMyEtrikeRoute` and `getGetMyEtrikeRouteQueryKey`. Response: `{ assignment: DriverEtrikeRoute | null }`, where `DriverEtrikeRoute = { route: EtrikeRouteSummary, stops: EtrikeStop[], lastStopId, full, online }`.
  - `useSetMyEtrikeFull`, called as `mutateAsync({ data: { full } })` and returning `{ full }`.
  - `getGetProfileQueryKey`.
  - From the app: `useDriverStatus()` (`isOnline`, `toggling`, `restoring`, `error`, `goOnline`, `goOffline`), `useShiftCheckStatus`, `showDoneLine`, `SHIFT_CHECK_DONE_LINE`, `SosButton`, `StateView`, `Card`, `Notice`, `Button`, `LIVE_QUERY_TAG`, `formatPeso` (`lib/earnings-view.ts`, existing: always 2 decimals, `₱15.00`), and everything from Task 6.
- Produces: `export function EtrikeRoutePanel(): JSX.Element`. In `index.tsx`, the e-jeep body moves unchanged into `function EjeepRunsContent()`, and a new `function LguDriveContent()` chooses the mode.

- [ ] **Step 1: Check the generated client and write the failing wiring test.** `grep -nE "export (function|const) (useGetMyEtrikeRoute|getGetMyEtrikeRouteQueryKey|useSetMyEtrikeFull)\b" lib/api-client-react/src/generated/api.ts` from the repo root. Expected: 3 lines. If any are missing, stop: A1 is not merged. Then add `import { readFileSync } from "node:fs";` to the imports of `lib/etrike-route-view.test.ts` and append:
  ```ts
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

  test("wiring: one screen component per mode, no conditional hooks", () => {
    const home = read("../app/(tabs)/index.tsx");
    assert.match(home, /if \(APP_VARIANT === "trike"\) return <OnDemandDriveScreen \/>;/);
    assert.match(home, /mode === "etrike" \? <EtrikeRoutePanel \/> : <EjeepRunsContent \/>/);
    assert.match(read("../app/(tabs)/_layout.tsx"), /title: homeTabTitle\(mode\)/);
  });

  test("wiring: the Route panel polls, goes online via DriverStatusContext, and has no on-demand parts", () => {
    const panel = read("../components/EtrikeRoutePanel.tsx");
    assert.match(panel, /refetchInterval: ETRIKE_ROUTE_POLL_MS/);
    assert.match(panel, /useDriverStatus\(\)/);
    assert.match(panel, /<SosButton/);
    assert.match(panel, /SHIFT_CHECK_DONE_LINE/);
    assert.match(panel, /setFullError\(ETRIKE_FULL_ERROR\)/);
    assert.match(panel, /const routeKey = \[\.\.\.getGetMyEtrikeRouteQueryKey\(\), LIVE_QUERY_TAG\] as const;/);
    assert.match(panel, /setQueryData\(routeKey/);
    assert.match(panel, /cancelQueries\(\{ queryKey: routeKey \}\)/);
    assert.match(panel, /profileRefetchOnTransition\(lastSignalRef\.current, signal\)/);
    assert.match(panel, /invalidateQueries\(\{ queryKey: getGetProfileQueryKey\(\) \}\)/);
    assert.match(panel, /Fare \$\{formatPeso\(/);                       // contract §5: fares with 2 decimals
    assert.doesNotMatch(panel, /useListTrips|useListFixedLoopOperatorRuns|TrikeTerminalPanel|useGetEarnings|useGetMyWellness/);
  });
  ```
- [ ] **Step 2: Run it.** `../api-server/node_modules/.bin/tsx --test lib/etrike-route-view.test.ts`. Expected: FAIL, `ENOENT ... EtrikeRoutePanel.tsx`.
- [ ] **Step 3: Implement.**
  - `index.tsx`:
    - `DriveContent` has no hooks: `if (APP_VARIANT === "trike") return <OnDemandDriveScreen />; return <LguDriveContent />;`.
    - `LguDriveContent` calls `useGetProfile()`. While `profile.isLoading`, show `StateView` loading "Loading…" (the mode is not known yet, so not "Loading your runs…"). On `profile.isError` with no data, show today's e-jeep error view: "Couldn't load your service assignment." / "Check your signal and try again." with "Try again" (`profile.refetch()`). Both carry the `SosButton` leading, as today. The only e-jeep change is that "Loading…" shows briefly before "Loading your runs…" (Task 8 check 1). Then compute `const mode = driverModeFor("ejeep", profile.data?.driverProfile?.serviceClass) ?? "ejeep";` and render `mode === "etrike" ? <EtrikeRoutePanel /> : <EjeepRunsContent />`.
    - `EjeepRunsContent` is today's e-jeep branch, with its run query and state views byte-for-byte. Drop the `isEjeep` flag.
  - `(tabs)/_layout.tsx`: `const mode = useDriverGate().mode;` and the index tab gets `title: homeTabTitle(mode)`. The other tabs are unchanged; trips and earnings stay hidden in the LGU build.
  - `EtrikeRoutePanel`:
    - **Route query:** `const routeKey = [...getGetMyEtrikeRouteQueryKey(), LIVE_QUERY_TAG] as const;` then `useGetMyEtrikeRoute({ query: { queryKey: routeKey, refetchInterval: ETRIKE_ROUTE_POLL_MS } })`. Every `cancelQueries`, `setQueryData` and `invalidateQueries` on the route uses `routeKey`; without the tag they hit a different cache entry. Get the state from `etrikeHomeState`.
    - **Profile refetch:** `const signal = routeFetchSignal(routeQuery);` and a `lastSignalRef` (initially `null`). In an effect on `[signal]`: if `profileRefetchOnTransition(lastSignalRef.current, signal)`, call `queryClient.invalidateQueries({ queryKey: getGetProfileQueryKey() })`; then, if `signal !== null`, set `lastSignalRef.current = signal`. So a lasting 403 refetches the profile once, not every poll, and a class change answered `{ assignment: null }` (ruling C2) still refetches it.
    - **Header:** brand, greeting and `<SosButton />` in every state.
    - **Online card:** "You're online" or "You're offline", plus `etrikeStatusLine`. The status line takes `lastStopName`, which is the name of the stop whose id is `assignment.lastStopId`. The button follows `etrikeOnlineControl`: `goOnline()` or `goOffline()`, `loading={toggling || restoring}`. Going offline is never blocked. Show the `driver.error` Notice and the `SHIFT_CHECK_DONE_LINE` Notice when `showDoneLine(shiftCheck?.today, Date.now())`. The app's own `isOnline` drives this card; `assignment.online` is not used (ruling C3). (The `SHIFT_CHECK_DONE_LINE` notice is superseded by ruling C6: no pre-shift check.)
    - **States:**
      - loading: `StateView` loading.
      - error: `StateView` error with `ETRIKE_LOAD_ERROR_TITLE`, "Try again" (refetch), and Go offline as `secondaryAction` when the control says `go_offline`.
      - unassigned: `StateView` empty with `ETRIKE_NOT_ASSIGNED_TITLE` / `ETRIKE_NOT_ASSIGNED_BODY`, Refresh, and the same `secondaryAction`.
      - assigned: a route card (name, `` `Fare ${formatPeso(route.fare)}` ``, so a fare of 15.5 reads `Fare ₱15.50` and 15 reads `Fare ₱15.00`, as contract §5 requires; `{n} stops`), the Full switch when `isOnline`, then one row per `etrikeStopRows(stops, lastStopId)`. Each row shows its name, `directionLabel` and `waitingText`. Next rows get the highlight tone, and the last-reached row gets a "Last stop" tag.
      - With saved data and `isError`, show a small `Notice`: "Showing the last saved route. Check your signal."
    - **Full switch:** `accessibilityRole="switch"` with `checked: displayedFull(assignment.full, pendingFull)`. It is disabled while `pendingFull !== null`, with a single-flight ref. On tap:
      1. set `pendingFull = !shown` and clear the error;
      2. `await queryClient.cancelQueries({ queryKey: routeKey })`;
      3. call `mutateAsync({ data: { full: next } })`;
      4. on success, `queryClient.setQueryData(routeKey, …)` with the returned `full` written into `assignment.full` (leave `{ assignment: null }` untouched); on failure, `setFullError(ETRIKE_FULL_ERROR)`;
      5. finally set `pendingFull = null` and `invalidateQueries({ queryKey: routeKey })`.

      The hint `ETRIKE_FULL_HINT` sits under the switch.
    - **No map, ETA, offers, queue or earnings** in this panel. (The "no map" part is superseded by ruling C7: the Route tab shows a route map. No ETA, offers, queue or earnings still holds.)
- [ ] **Step 4: Run it.** Run the same test command (expected: PASS). Then run the full suite, `../api-server/node_modules/.bin/tsx --test lib/*.test.ts` (expected: PASS). Then run `npx tsc --build` at the repo root and `pnpm --filter @workspace/driver run typecheck` (expected: exit 0).
- [ ] **Step 5: Commit.** `git add artifacts/driver/components/EtrikeRoutePanel.tsx "artifacts/driver/app/(tabs)/index.tsx" "artifacts/driver/app/(tabs)/_layout.tsx" artifacts/driver/lib/etrike-route-view.test.ts && git commit -m "feat(driver): e-trike Route tab in MOVE LGU Driver" -m "Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"`

### Task 8: Full check and phone tests on the local test server

**Files:** none changed. Record the results (pass/fail per numbered check) in the PR description, not in a file.

**Interfaces:**
- Consumes: Tasks 1–7.
- Consumes: A1 running on a **local** API server with a migrated local database and Redis. Never production.
- Consumes: Plan A2 merged on this branch's base, for the local dashboard's "E-trike routes" page and the class column in Applications. If A2 is not merged, stop here and wait for it.
- Consumes: the installed `development` / `development-trike` dev clients.

- [ ] **Step 1: Automated checks.** From `artifacts/driver`, run `../api-server/node_modules/.bin/tsx --test lib/*.test.ts`. From the repo root, run `npx tsc --build` and `pnpm --filter @workspace/driver run typecheck`. Expected: all PASS / exit 0. Then run `APP_VARIANT=ejeep npx expo config --type public | grep -E '"name"|Permission'` and the same with `APP_VARIANT=trike` from `artifacts/driver`. Expected: the two names and texts from Task 2.
- [ ] **Step 2: Local server.**
  - Point `artifacts/api-server/.env.local` at the local Postgres and Redis, with `PORT=5000`.
  - Run `DATABASE_URL=<local url> pnpm --filter @workspace/db run migrate` (applies 0031), then `pnpm --filter @workspace/api-server run dev`, then the local dashboard with `pnpm --filter @workspace/dashboard run dev`.
  - Run the apps with `EXPO_PUBLIC_API_URL=http://<PC LAN IP>:5000`. LGU build: `APP_VARIANT=ejeep pnpm --filter @workspace/driver run dev`. C-trike build: `APP_VARIANT=trike pnpm --filter @workspace/driver run dev`.
  - Before testing, confirm in the dev menu that the bundle URL and API host are the LAN IP.
  - A dev client built before Task 2 keeps the old native name and permission text. That is expected; Step 1 covers them. Do not build any release profile.
- [ ] **Step 3: Test accounts (local only).**
  - **LGU app:** sign up one E-jeep and two E-trike accounts. Check that the chips are E-jeep, Jeepney and E-trike. In the local dashboard, approve them, then check the class shown in Applications: ejeep / etrike.
  - **C-trike app:** sign up one account. Check that C-trike is the only chip, and that it is approved as ctrike.
  - **Route:** in the local dashboard's "E-trike routes", create a route with 4+ stops. Put stop 1 at the tester's current position. Assign e-trike account A; leave account B unassigned.
  - **Passenger (for check 4):** sign up one passenger in the passenger dev build (`EXPO_PUBLIC_API_URL=http://<PC LAN IP>:5000 pnpm --filter @workspace/mobile run dev`). Read its token with `curl -s -X POST http://localhost:5000/api/auth/login -H "Content-Type: application/json" -d '{"identifier":"<email>","password":"<password>","client":"mobile"}'`; the `accessToken` field is the bearer token. Keep it in a shell variable only; never paste it anywhere.
  - Use local test passwords from the scripts' defaults or new ones. Never reuse real ones.
- [ ] **Step 4: LGU app checks.**
  1. E-jeep account: the tab reads "Runs", and the Runs screen, operator panel, My work and wellness row are as before. The one accepted change: "Loading…" shows briefly before "Loading your runs…". Go online goes straight online (no pre-shift check, ruling C6). Then, in airplane mode, kill and reopen the app: My work still shows its saved figures.
  2. E-trike account B: the tab reads "Route". The screen shows "Not assigned to a route yet", Refresh and SOS, and no Go online. Profile shows no My work and no wellness row (B has no wellness data, so the delete-only row stays hidden).
  3. Account A: stops are listed in order with direction labels and "0 waiting". Go online goes straight online (no pre-shift check, ruling C6) and shows "Drive to a stop on your route to start."
  4. Create a wait at stop 3 as the local passenger: `curl -s -X POST http://localhost:5000/api/etrike/waits -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"routeId":<id>,"stopId":<stop 3 id>,"clientRequestId":"phone-test-0001"}'`, or use the Plan D dev build. Within 10 s, stop 3 reads "1 waiting".
  5. At stop 1, after the server marks it reached: "Last stop reached: Stop 1", and stops 2 and 3 are highlighted.
  6. Full on: kill and reopen the app, and Full is still on. Turn on airplane mode and toggle Full: the error shows and the switch reverts. Turn Full off again.
  7. Airplane mode on the Route tab: the route stays, with the saved-route note; never "Not assigned". Go offline and SOS stay usable.
  8. Go offline works at once. Hold SOS: it reaches the local dashboard's SOS page. Cancel it.
  9. Turn location off while idle: the full-screen gate shows the e-trike text. Back online, the "Always" prompt tip uses the route text if background permission is refused.
  10. In the dashboard, unassign A while it is online: within 10 s it shows "Not assigned…" with Go offline. Change A's class to e-jeep: the Runs screen appears after the next profile fetch. Change it to c-trike: the wrong-app screen reads "This account is for MOVE C-trike Driver.", and Get opens `https://moveapayao.com/#download` (or the `EXPO_PUBLIC_LEGAL_BASE_URL` host).
  11. Account A, Route tab (ruling C7): the Route tab map shows the route line, the stops with waiting counts, and the driver's position. The map sits under the Full card and the stop list is still in view below it; the stop with a wait shows its count, the last stop reached and the next stops are marked as in the list, and "Show the whole route" brings every stop back into view. In airplane mode the saved stops and line still show (the map tiles may be blank).
- [ ] **Step 5: C-trike app checks.**
  12. C-trike account: Home is as before. Go online, the terminal panel works, and a local passenger request becomes an offer.
  13. E-trike account A signing in: the inline wrong-app shows "This account is for MOVE LGU Driver.", and Get opens the website download section.
- [ ] **Step 6: Finish.** Sign out the local test accounts. Nothing is pushed, merged or deployed. Hand the branch to the owner with the PR description checklist.

---

## Rulings ledger (Plan C)

- **C1 (contract addition, Task 1): the wrong-app link target.** The wrong-app screen opens `websiteDownloadUrl(LEGAL_BASE_URL)`, i.e. `<site>/#download` (default site `https://moveapayao.com`, or `EXPO_PUBLIC_LEGAL_BASE_URL`). That only works while the website keeps `<section id="download">` (today `artifacts/landing/src/components/Body.tsx`), and Plan A2 Task 9 rewrites `Body.tsx`. Task 1 appends to contract §5: "The website keeps `<section id="download">`; the driver wrong-app screen opens `<site>/#download`." Plan A2 Task 9 needs a test that `Body.tsx` still contains `id="download"`. This plan cannot add it, so the coordinator must.
- **C2 (status codes of `getMyEtrikeRoute` / `setMyEtrikeFull`).** Contract §3 gives only the auth column. Plan A1 R5 settles most of it:
  - non-e-trike class → 403 `NOT_ETRIKE_DRIVER`;
  - wrong app header → 403 `WRONG_SERVICE_APP`;
  - unassigned or inactive route → 200 `{ assignment: null }`.

  Still open in A1: what `setMyEtrikeFull` returns for an unassigned driver, and whether either endpoint refuses an offline driver. The driver does not depend on either answer. Moving into any 403/404, or into `{ assignment: null }`, refetches the profile once (`routeFetchSignal` / `profileRefetchOnTransition`). Any other Full failure shows `ETRIKE_FULL_ERROR` and reverts the switch.
- **C3 (`DriverEtrikeRoute.online` is ignored).** The online card follows the app's own `DriverStatusContext.isOnline`. The server's `online` (`is_on_shift`) lags the local toggle by up to one poll, and showing both would give two answers.
- **C4 (stop order and retired stops).** Contract §3 does not say how `stops` is ordered or whether it holds retired stops. A1's `loadRouteStops` returns active stops by `sequence`. The driver sorts by `sequence` itself (`sortStops`) and assumes every stop it gets is active. A stop id that is missing (`lastStopId` of a retired stop) highlights nothing. Proposed contract line for §3, for the coordinator: "`stops` in `DriverEtrikeRoute` and `EtrikeRouteDetail` holds active stops only, ordered by `sequence`."
- **C5 (builder's call, Task 4): wellness deletion for e-trike accounts.** Today an e-trike account uses the Trike build, whose delete-only wellness path lets a driver moved from e-jeep delete leftover data. After this plan, e-trike accounts use the LGU build, so `wellnessDeleteOnly` routes them to the same delete-only row and screen. Wellness sharing itself stays e-jeep only (spec §5.4).
- **C6 (owner decision 2026-12-23): no pre-shift check.** Drivers never do the pre-shift check: "Go online" goes straight online in every mode of both driver apps, the check screen and the "Today's check" line are removed, and an older server's `SHIFT_CHECK_REQUIRED` shows a plain error message. This supersedes the shift-check parts of Tasks 5, 7 and 8.
- **C7 (owner decision 2026-12-23): the e-trike Route tab shows a route map.** The owner asked "where is the map of the driver?" during phone tests and chose "Driver app needs a map": e-trike drivers had a map on the old Trike Driver Home. Between the Full card and the stop list (about 37% of the window, 220–420 dp) the Route tab shows the stops in loop order as numbered pins with their waiting counts (the last stop reached and the next stops marked as in the list), a line joining them, closing back to stop 1, and the driver's own position with the e-trike icon when `DriverStatusContext` has one. The line is straight segments: the road polyline is only on `GET /etrike/routes/:id`, which is passenger-only, and this ruling changes no server code or spec. The map opens fitted to every stop plus the driver; "Show the whole route" refits it. No map while loading, after a failed first fetch or with no assignment; offline with a saved route it still draws the saved stops. Pure logic in `lib/etrike-route-map.ts` (and `lib/map-region.ts`, RouteMap's region math moved unchanged); `RouteMap` gains a stops mode and its other callers are unchanged. This supersedes Task 7's "no map" bullet and adds Task 8 check 11.

## Self-review notes

- **Spec coverage, by spec section:**
  - §5.2 client:
    - mapping: Task 1;
    - wrong-app link: Task 1;
    - sign-up per variant: Task 3.
  - §5.4:
    - name and ids: Task 2;
    - mode per account: Tasks 1, 4 and 7;
    - Route tab contents (route and stops in order, N waiting, next stops highlighted, direction labels, online and offline with the shift check, Full, SOS): Tasks 6 and 7;
    - separate components: Task 7;
    - active work and gates: Task 4;
    - copy (shift-check line, location prompts, not-assigned notice, permission text): Tasks 2, 5 and 6;
    - no requests, queue or earnings: Task 7 wiring;
    - wellness and work summary for e-jeep only: Tasks 2 and 4 (an e-trike account keeps only the delete-only wellness path, ruling C5).
  - §5.5: name (Task 2), C-trike only sign-up (Task 3) and the wrong-app screen for e-trike accounts (Task 1).
  - Persist rules: Task 6.
  - Phone tests: Task 8.
- **Contract names used verbatim:**
  - `appForServiceClass`;
  - `getMyEtrikeRoute` / `setMyEtrikeFull` and their generated hooks;
  - `DriverEtrikeRoute`, `EtrikeStop` fields (`id, name, sequence, directionLabel, waitingCount, isEnd`), `lastStopId`, `full`;
  - display names;
  - `ETRIKE_STOP_LOOKAHEAD = 2` and the 10 s poll.
- Nothing in this plan changes the server, OpenAPI, the passenger app or the e-jeep request flow.
