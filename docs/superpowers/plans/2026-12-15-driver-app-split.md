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
