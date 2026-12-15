# Driver app split, phase 1: design

Date: 2026-12-15. Status: proposed.

Builds on `2026-12-15-service-split-design.md` (§2 driver apps, builder-check
decisions 2 and 3) and on branch `feat/passenger-trikes-ejeep-km`, which already
added driver service classes (`ejeep`, `ctrike`, `etrike`).

## Why
E-jeep operators and trike drivers work differently. One driver app that swaps
screens at runtime fits neither group, and its store listing describes neither.
Passengers keep one app. Drivers get one app each, built from one codebase.

## Scope: phase 1
- Two Android builds from `artifacts/driver`:
  - **MOVE E-Jeep Driver**, `com.moveapayao.driver`, scheme `moveapayaodriver`.
    It keeps today's package, so today's installs update into it.
  - **MOVE Trike Driver**, `com.moveapayao.trike`, scheme `moveapayaotrike`. A
    new listing.
- **Sign-in check by class.** The E-Jeep app signs in only `ejeep` drivers. The
  Trike app signs in only `ctrike` and `etrike` drivers.
- **Each app shows only its own screens.**
  - E-Jeep: Runs and Profile.
  - Trike: Home, Trips, Earnings and Profile.
- **Sign-up.** The E-Jeep app offers E-jeepney and Jeepney. The Trike app offers
  E-trike and C-trike (converted tricycle). C-trike sign-ups become `ctrike`.

## Not in phase 1
- Terminals and the terminal queue. Trikes keep nearest-driver matching, which
  was the recommended default since the user did not choose otherwise.
- Charging stations, the offline queue, the privacy changes and the location
  gate. Each is its own follow-up.

## Decisions
1. **Variant mechanism.**
   - `APP_VARIANT` (`ejeep` | `trike`, default `ejeep`) is read in
     `app.config.js`. It sets the name, package, iOS bundle id, scheme and
     `extra.appVariant`.
   - The EAS profiles come in pairs. Today's `preview`, `production` and `pilot`
     stay E-Jeep. New `preview-trike`, `production-trike` and `pilot-trike` set
     `APP_VARIANT=trike`.
   - Both apps stay in the same EAS project.
2. **Firebase.**
   - Push notifications need `google-services.json` to contain an Android client
     for `com.moveapayao.trike`.
   - The project owner registers that package in the Firebase console and stores
     the file in the EAS env as `GOOGLE_SERVICES_JSON` for the trike profiles.
     This is a manual step and blocks the first Trike build, not the code.
3. **App header.**
   - Every request from the new builds carries `X-Move-App: ejeep-driver` or
     `X-Move-App: trike-driver`. That covers the generated client, the
     background location task and the SSE stream.
   - Requests with no header come from today's installed app and stay allowed,
     unchanged.
4. **Server checks, only when the header is present.**
   - `POST /auth/login` and `GET /auth/profile` reject a driver or driver
     applicant whose class does not belong to that app:
     `403 { error, code: "WRONG_SERVICE_APP", app: "<other app>" }`. Login issues
     no tokens in that case.
   - Route groups:
     - E-jeep only: fixed-loop operator endpoints (runs, run control, manifest,
       walk-ins, check-ins).
     - Trike only: the driver-side trip actions (accept, decline, arrive, start,
       complete, and rating the passenger).
     - Shared: profile, location, availability, earnings, notifications,
       account.
     - A request from the wrong app gets the same 403.
   - `POST /auth/register` with the header rejects a vehicle type of the other
     class with 400.
5. **App gate.**
   - After sign-in, and on any `WRONG_SERVICE_APP` response, the app shows a
     full screen. Its body is "This account is for MOVE Trike Driver" (or "MOVE
     E-Jeep Driver") with two buttons: "Get MOVE Trike Driver" opens that app's
     Play Store page, and "Sign out".
   - The gate also catches an admin changing a driver's class while the driver
     is signed in, on the next profile refresh.
6. **E-Jeep Home** always shows the operator panel. A driver with no run
   assigned today sees the panel's existing empty state, not trike screens.
7. **Look.** Same design system. App names, store titles and the sign-in hero
   text name the app. Both use today's icon for now; separate icons come later.

## Rollout
1. Deploy the server, after migration 0005 is tested on a database copy.
2. Build the Trike app and hand it out by APK or closed testing. Trike drivers
   move over.
3. Ship the E-Jeep update to today's package.
