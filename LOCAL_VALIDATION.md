# Local Android validation and Google Play assessment

Date: 2026-10-30 (Asia/Manila).

The passenger app now opens the Pudtol?Luna fixed loop and supports dated directional departures, selected stops, numbered seats/standing places, tickets and cancellation. The assigned driver sees daily runs, manifests, boarding/no-shows, walk-ins and explicit arrival/alighting controls. This is local validation for a review branch, not production release approval.

## Changes made during validation

- Pin transitive `proxy-addr` to 2.0.8 and `shell-quote` to 1.11.0 to remove
  the two critical advisories reported by the repository's dependency gate.
- Make both apps open legal documents on `https://moveapayao.com` by default.
  The previous fallback used the API origin, whose `/privacy` returns 404.
  Explicit `EXPO_PUBLIC_LEGAL_BASE_URL` overrides remain supported; environment
  examples now use the working public website.
- Add `scripts/local-api-smoke.mjs` for reproducible runtime API checks against
  a loopback server with an explicit write opt-in and disposable account.
- Declare `babel-preset-expo` in both apps. A clean transform of the changed
  legal module exposed a missing direct dependency that prior Metro caches
  had masked.
- Resolve the image-parser security probe through the actual Expo CLI
  dependency chains. A clean pnpm install can shorten package-store names,
  so a folder-name check incorrectly rejected the patched parser in CI.
  The malformed-input and timeout checks remain enforced.

## Automated and API results

| Check | Result |
| --- | --- |
| Pinned Node.js 22.23.1, pnpm 11.17.0 | Used for final workspace validation |
| `pnpm run release:check` | Passed: security regression, 22 tests, all workspace type checks and builds |
| Passenger and driver Expo SDK compatibility | Passed against online compatibility data |
| Passenger and driver Android Hermes exports | Passed on final source with clean Metro caches and Node.js 22 |
| Committed database migrations | Passed on isolated local PostgreSQL/PostGIS database |
| Local API runtime smoke test | 15 checks passed, including verification that new passengers receive no annual plan |
| `pnpm audit --prod --audit-level critical` | Passed after fixes: 0 critical; 42 high, 27 moderate and 2 low findings remain |
| Public API `/api/livez` and `/api/healthz` | HTTP 200 in read-only checks |
| Public website `/privacy` and `/terms` | HTTP 200 in read-only checks |
| GitHub CI on implementation commit `0d1f136` | All System checks passed, including fresh-database integration and both Android exports, in [run 40968019704](https://github.com/PrinceVigoli/move-apayao/actions/runs/40968019704) |

The isolated API runs on port 5500, uses database
`move_apayao_validation_20261029` and local Redis database 15. Disposable smoke-test accounts
remain deactivated there; the isolated phone fixtures remain active for review. No live accounts, bookings or database records were
changed. Local health reports degraded because Google Routes credentials are
intentionally absent; paid routing, matching a real driver, push delivery and
physical journeys have not been validated.

The dashboard build emits an existing tooltip source-map warning but succeeds.
The remaining high-severity audit findings need dependency-path and runtime
exposure review before publication; passing the critical-only gate does not
establish that the dependency tree is free of vulnerabilities.

## Android device results

A Samsung Galaxy A54 (SM-A546E, Android 16/API 36) ran a separate source-built development APK, package com.moveapayao.mobile.localtest. USB reverse connects it to the isolated API. Physical checks passed for sign-in/session restore, the fixed-loop service and directional departure picker, numbered seat selection, reservation ticket, cancellation, Profile without an annual plan, and feedback submission with a server-issued reference. The greeting now uses Asia/Manila and refreshes on foreground/minute boundaries; the observed morning greeting matched the phone's 6 AM clock.

The local e-jeep is deliberately off duty with no fabricated GPS. A live map and actual pickup/alighting journey remain unverified. The separate local-test package previously showed blank Google map tiles; native Maps package/signing restrictions must be verified for final release packages. No map is rendered when vehicle GPS is unavailable.

A separate source-built driver APK, com.moveapayao.driver.localtest, also installed and ran on the same device. Local operator sign-in, automatic fixed-loop mode, the Runs/Profile navigation, dated run selection and the shared manifest passed. The manifest showed the cancelled passenger booking and a second confirmed reservation with seat 4, while actual onboard counts correctly remained zero. Driver boarding/alighting and walk-in lifecycle were exercised in the runtime integration suite; physical route travel and live GPS remain pending. Final native artifacts are local development builds, not signed store binaries. The phone has 4 KB memory pages, so these checks do not establish 16 KB compatibility.

## Fixed-loop runtime integration

All four migrations apply from an empty isolated PostgreSQL/PostGIS database. scripts/fixed-loop-integration.mjs passed eight groups against a second database (move_apayao_validation_suite_final_20261030), API 5501 and Redis 14:

- Correct directional stops, 19 seated/10 standing, 16 daily half-hour legs and seven-day booking horizon.
- Concurrent final-seat attempts yield exactly one success; database uniqueness also rejects occupied duplicate segments.
- Separate seat/standing capacity, full inventory, invalid selections and stop order.
- Idempotent booking retries, one active passenger booking per run, segment reuse, cancellation and privacy.
- Driver boarding without double deduction, departure cutoff, no-shows, walk-ins using shared inventory, explicit alighting protecting downstream reservations and retry-safe stop advancement.
- Completed departures reject new reservations; cancellation with onboard passengers requires alighting confirmation.
- Feedback input validation, privileged inbox/status updates and passenger access restrictions.
- Fresh GPS visibility requires an active shift; stale GPS is withheld and fixed-loop drivers remain excluded from on-demand dispatch.

CI now runs the same integration suite with disposable PostGIS/Redis services. It requires a freshly seeded database whose name starts with move_apayao_validation_suite_ or move_apayao_validation_ci, a loopback API URL and LOCAL_FIXED_LOOP_TEST=1. The suite adjusts only its disposable run timestamps to test departure rules at any hour. Local fixture credentials remain in ignored local-secrets and are never committed.

## Google Play decision

Status: not ready for production publication. The screenshot establishes a
personal Play Console account, but not when that account was created or whether
its verification and production-access requirements are complete.

Before publication:

1. Verify exact stop pins, physical seat labels, fares and daily timetable
   feasibility with the configured live pilot operator. Complete an actual pilot journey.
2. Complete physical Android tests: onboarding, permissions, map display,
   registration/login, offline/reconnect behavior, notifications and actual trip
   flows for both passenger and driver. Device launch alone is insufficient.
3. Operate the account-deletion queue and confirm the lawful retention rules
   with the project operator. The verified web request, in-app links, admin
   completion and personal-data cleanup are now implemented; see ACCOUNT_DELETION.md.
4. Review the remaining high-severity dependency findings and resolve applicable
   risks before producing the publication candidate.
5. Produce signed production AABs, verify target API and 16 KB page-size support
   on the final binaries, and validate permanent API, native Maps restrictions
   and Firebase configuration. The existing pilot APK and installed React
   Native Gradle defaults target API 36; that does not certify a future AAB.
6. Complete accurate store listing, screenshots, privacy policy, Data safety,
   content rating, app-access reviewer credentials and the driver's background
   location declaration where applicable. Use a controlled test track first.
7. If the personal developer account was created after November 13, 2023,
   complete the required closed test with at least 12 continuously opted-in
   testers for 14 days before applying for production access.

Official sources checked on the assessment date:

- [Personal-account testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465?hl=en)
- [Account deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en)
- [Target API requirements: API 36 for new phone apps from August 31, 2026](https://support.google.com/googleplay/android-developer/answer/11926878?hl=en)
- [16 KB page-size support](https://developer.android.com/guide/practices/page-sizes)
- [proxy-addr advisory](https://github.com/advisories/GHSA-jqcg-44mw-7w3h)
- [shell-quote advisory](https://github.com/advisories/GHSA-pqg4-j6r4-53mv)

## Repeat the local API checks

Use Node.js from `.nvmrc`, apply the committed migrations to an isolated test
database, then start the API with that database, local Redis, a development JWT
secret, and `PORT=5500`. Do not point this at live services.

```powershell
$env:LOCAL_SMOKE_API_URL='http://127.0.0.1:5500'
$env:LOCAL_SMOKE_ALLOW_WRITES='true'
node scripts/local-api-smoke.mjs
```

The script creates and deactivates one account per run and does not print
passwords or session tokens. It expects a fresh local rate-limit budget. Set
`EXPO_PUBLIC_API_URL=http://127.0.0.1:5500` when starting the test Metro server,
and use `adb reverse tcp:5500 tcp:5500` plus `adb reverse tcp:8081 tcp:8081` for
a phone connected over USB. Those settings belong only to local testing.

## Standalone pilot update

The pilot APK profiles target the live API and are separate from Play Store submission. Live service provisioning uses the guarded seed/configuration scripts in FIXED_LOOP_PLAN.md. The website describes scheduled e-jeep reservations, numbered seats/standing places and driver manifests rather than the later on-demand enhancement. Shared VPS download storage is configurable with RELEASE_DOWNLOADS_DIR so versioned releases preserve the published APKs.

Account-deletion verification passed six runtime test groups after the eight fixed-loop groups on an isolated local database. A fresh browser submitted and refreshed a private request receipt. No live user account was erased. Schema and server guards prevent ordinary reactivation and new personal records after permanent deletion; financial/service holds and recorded retention remain administrator responsibilities.

### VPS and standalone APK verification — October 30, 2026

Release source `1aa23ca` passed GitHub System checks (run `40989949858`) and
was deployed with protected source/database backups, verified dump manifest,
rollback images and the previous APKs retained on the VPS. All five migrations
are applied. Public website, admin, documentation, API health, deletion page
and both APK downloads returned HTTP 200.

The guarded provisioning scripts configured the dedicated approved pilot
driver, confirmed directional stops, 19 numbered seats, 10 standing places and
16 daily half-hour legs. The vehicle remains off duty without fabricated GPS.
A dedicated live passenger test verified booking, shared driver manifest and
cancellation restoring availability. A disposable account verified the live
deletion page's password-authenticated submission, private receipt and refresh.

Signed standalone APKs were installed as updates on the Galaxy A54 (Android 16)
using the same certificates as the previously installed packages:

| App | Package | Version code | SHA-256 |
| --- | --- | --- | --- |
| Passenger | `com.moveapayao.mobile` | 4 | `1f0795dfaa3a7486db3d271c9f549e401851be4ada02ea9089c911833e21e87a` |
| Driver | `com.moveapayao.driver` | 2 | `8ac2eec8c3b91a6aa3d2e31ef468cc29766459dab9d261490d5f483709ef3eda` |

On the production passenger APK, live sign-in, fixed-loop home, tomorrow's
departure, numbered-seat availability and seat 4 booking succeeded. The driver
APK displayed the same reference and seat in its matching run manifest. The
passenger cancelled that reservation successfully. Both public download
responses matched the local APK hashes. Neither APK needs Metro or a USB
connection. This verifies pilot software flows, not an actual vehicle journey,
native GPS/background tracking, physical stops or fare operations.

### Passenger and driver design update — November 3, 2026

The approved fixed-loop design is implemented in the passenger home, vehicle
summary, reservation flow, seat/standing selector, driver daily runs and boarding
manifest. Driver primary actions use lime with dark text. Existing API calls,
availability refreshes, reservation request keys, and boarding/alighting
confirmations remain connected. Reservation submission now has a review step.

Validation on the changed source:

- Passenger and driver TypeScript checks passed.
- Both Android Hermes exports passed using Node.js 22.23.1.
- An isolated React Native Web component preview with sample API data passed
  320px and 390px width checks, seat selection and mixed seated/standing selection.
  The preview substitutes platform adapters and icons; it is not a physical-device
  or live-service test. Implementation screenshots are in `design-previews/*-implemented-v2.png`.
- `git diff --check` passed.

This is a source-code update. New signed APKs have not been built or published
for this design, so the existing website downloads still contain the October 30
pilot binaries. No production database changes are required by this UI update.
### Signed redesign APK publication — November 3, 2026

The source-only note above is superseded by this signed release. Both pilot APKs
were built from `f713692bd81438a7971ae7621930bc8836e48750` using the production
EAS environment and existing remote signing credentials. GitHub System checks
passed in run `41633873410` before publication.

| App | Version code | SHA-256 |
| --- | --- | --- |
| Passenger | 5 | `fc86a2e4cf13f4813d37ace855a0c93809080c1a1762f43aec2da3ea2e9c9d76` |
| Driver | 3 | `9c7eeebda79f307f07c12889f77193abbffbbcf151a04e43b68d8442a0a7ab1f` |

Both retain version name `1.0.0` and the original package IDs. Android signature
verification passed, and certificate SHA-256 fingerprints match the October 30
published apps. Package/version checks passed; each APK contains the standalone
redesigned bundle and permanent production API URL, without a debuggable manifest.
These checks do not claim a new physical-device journey or GPS validation.

The installers replaced the stable `/downloads/move-apayao-passenger.apk` and
`/downloads/move-apayao-driver.apk` files on the VPS after upload hash checks.
Previous installers remain in protected backup storage. The release manifest
records exact build IDs, package IDs, hashes and certificates without credentials.
No database migration or running backend/container update was needed.
Public HTTP downloads returned 200 and matched both release SHA-256 hashes.
The production API health endpoint also returned 200 after publication.

### Profile photos and passenger pickup map — November 4, 2026

Version 1.0.1 adds passenger profile photos (gallery selection, resized JPEG
upload, replacement and removal). Names and phone numbers remain editable.
The profile tab and home avatar display the saved photo. Photos use the existing
user avatar column and are deleted by the existing account-deletion flow; no
database migration is required.

A confirmed fixed-loop passenger can opt in on their reservation screen to
share pickup GPS, name and photo with the assigned approved driver. Sharing is
limited to the pickup window, stops on leaving the screen/backgrounding or
boarding, and expires without fresh updates. The driver run screen shows photo
markers and booked pickup stops. Redis sessions use compare-and-update/revoke
operations so delayed requests cannot restore a stopped session or revoke a
newer one. Live GPS polling does not resend photo data; the driver loads photos
separately through an authenticated, assignment-checked endpoint.

Release prebuild enables R8 minification, resource shrinking, optimised ProGuard
rules, edge-to-edge, rotation and resizing. Development launcher/menu modules
are excluded from release builds; development builds retain them. The passenger
uses the system photo picker without broad photo-library/storage permissions.
The image picker is intentionally retained for profile photos. Compatibility
calls inside React Native, Material and image-picker dependencies may still be
reported by Google Play; their disappearance and Play's optimisation percentages
must be checked against the final uploaded binary, not inferred from config.

Source validation: full workspace typechecks, 25 API unit tests, the patched
image-parser security regression, both final Android Hermes exports, the landing
build, 8 booking integration groups, 5 new profile/location-sharing integration
groups and 6 account-deletion integration groups passed. Integration tests used
the disposable `move_apayao_validation_suite_release_20261104` database and
localhost-only MOVE Apayao containers. They verified owner/driver access,
invalid/stale/future fixes, persisted/removable photos, session revocation races,
boarding, passed pickup stops and live-store expiry. No live bookings were used.

The published service was checked read-only: the vehicle was off duty with no
GPS position or active run, explaining the absent passenger map. Physical-device
GPS, real pickup journeys and Android 16 rotation remain to be tested. Native
artifact signing and publication are tracked separately after the builds finish.
The privacy notice describes optional photos and pickup sharing. Google Play
Data safety must include optional photo collection before publishing this feature.

Final source checks also passed `pnpm run release:check` and the native release
hook test. The isolated Android release bundle/manifest tasks completed
successfully. Inspection of the merged manifest confirmed an unrestricted,
resizable MainActivity and absence of the development launcher, ML Kit barcode
scanning activity and broad gallery/storage permissions. EAS uses a release-only
post-install hook to configure package-level autolinking exclusions; the image
picker and image manipulator remain linked for the requested profile-photo flow.

## Driver wellness (Part 13): rollout notes and end-to-end check

Status on December 18, 2026: built, **not switched on anywhere** and **not
validated end to end**. All server unit and database tests (including every
wellness and statistics database test) pass on a disposable PostGIS database;
the apps have not been run on a device with this feature, and the watch app in
`artifacts/wellness-watch` has never been compiled (no Connect IQ SDK on the
development PC). The design is in
`docs/superpowers/specs/2026-12-14-driver-wellness-design.md`; the deploy order
is in `docs/superpowers/2026-12-17-driver-app-split-rulings.md`.

Opted-in e-jeep drivers share a heart-rate summary (average, lowest, highest,
number of readings) about every 5 minutes from a Garmin Forerunner 55, through
the phone. Summaries are stored only while the driver is online. Superadmins,
and admins a superadmin has given wellness access, see them on the dashboard.
It is monitoring only: nothing sends alerts or changes runs.

### What ships

- Migration `lib/db/drizzle/0023_driver_wellness.sql` (applied with the other
  migrations, HOSTING_GUIDE.md section 6). It inserts **no**
  `system_settings` row, and a missing `wellness_monitoring_enabled` row means
  off, so the feature ships off. `users.can_view_wellness` defaults to false.
- Migrations `0028_wellness_workday_hour.sql` (working-day start and hour,
  nullable, safe on existing rows), `0029_wellness_statistics.sql` (the two
  anonymous statistics tables) and `0030_wellness_stats_drop_updated_at.sql`.
  Apply them in order with the others; none of them switches anything on.
- Dashboard, Files for DOST: "Wellness statistics (anonymous)", shown only to
  superadmins and admins with wellness access (see "Anonymous statistics").
- Trike Driver app: a driver moved off e-jeep who still has wellness data sees
  Profile -> "Driver wellness" and can delete it (see "Driver moved to trike").
  This needs a new Trike Driver build as well as the E-Jeep Driver build.
- API routes in `artifacts/api-server/src/routes/wellness.ts`, all
  `Cache-Control: no-store`. A daily retention pass
  (`startWellnessRetentionSweeper`, started from
  `artifacts/api-server/src/index.ts`) deletes summaries received more than 30
  days ago and expired pairing codes. It runs whether the feature is on or off.
- Dashboard: "Driver wellness" page at `/wellness` (under More), the superadmin
  on/off switch on that page, and a "Wellness access" column on the page People,
  tab All accounts.
- E-Jeep Driver app: Profile -> "Driver wellness" (`artifacts/driver/app/wellness.tsx`).
  The row appears for e-jeep drivers while the feature is on. While it is off,
  the row still appears, with the status "Paused", for a driver who has a
  consent, a linked watch or a pending code, so they can still delete.
- Watch app `artifacts/wellness-watch` (sideloaded, no store listing). Its API
  base URL is set at build time in `resources/properties/properties.xml`; see
  the watch README, section 1. A watch must be linked again after installing a
  build that points at a different server.

### Before switching it on

1. The project team signs off the consent wording (rulings Q21 and "Before you
   deploy" item 7). The version is `2026-12-18` (it adds the anonymous
   statistics line, see "Anonymous statistics" below): `WELLNESS_CONSENT_VERSION` in
   `artifacts/api-server/src/lib/wellness.ts` and in
   `artifacts/driver/lib/wellness-view.ts` must be equal. If the wording
   changes, change the note, bump both, update the privacy notice
   (`lib/legal-content/src/privacy.ts`, "Driver wellness") if it is affected,
   and ship a new E-Jeep Driver build. Drivers then consent again; an older app
   shows "Update the app to continue". Stored summaries stop until they do.
2. Back up the database, then apply the migrations
   (`docker compose --env-file deploy/.env.production -f compose.production.yml --profile tools run --rm migrate`).
   Confirm the feature is still off:
   `select value from system_settings where key = 'wellness_monitoring_enabled'`
   returns no row (or `false`).
3. Run `artifacts/api-server/src/lib/wellness.db.test.ts` once with
   `TEST_DATABASE_URL` set to a disposable database (rulings item 2).
4. Build and sideload the watch app and run its first-device procedures
   (`artifacts/wellness-watch/README.md`, "Things to check on the first real
   device test"). Then run the checks below on staging or a local stack.

### Granting access

- Only a superadmin can grant or remove access. Dashboard -> People -> All
  accounts, "Wellness access" column (shown to superadmins only). Each admin has
  a switch behind a confirm dialog ("Give access" / "Remove access"). Superadmins
  show "Always (superadmin)" and need no grant. Every other role shows "-"; the
  server refuses a grant to anything but an admin or superadmin account (409).
- API: `PATCH /api/admin/users/:id/wellness-access` with
  `{ "canViewWellness": true | false }`, superadmin only, audited
  `user.wellness_access_changed`. It shares the 10-a-minute sensitive-action
  limit with the switch.
- Municipal admins and developers can never see wellness data, whatever the
  column says.
- A newly granted admin whose dashboard is already open sees "Driver wellness"
  in the nav the next time they return to the tab (the profile is re-read at
  most once a minute) or after a reload. A removal takes effect on the server
  at their next request.
- `pnpm staff:set-role` clears the grant (audited, reason `role_changed`) when
  the new role is not `admin`, superadmin included. A later change back to
  admin needs a fresh grant.

### Switching on and off (kill switch)

- A superadmin opens Driver wellness and uses the "Driver wellness monitoring"
  switch, behind a "Turn on" / "Turn off" confirm. API:
  `PUT /api/admin/settings/wellness` with `{ "enabled": true | false }`,
  superadmin only, audited `settings.wellness_toggled` (only when the value
  changes).
- Off means: new summaries are answered 202 `disabled` and not stored; new
  pairing codes, consent and linking are refused (409 `WELLNESS_DISABLED`); the
  dashboard shows "Driver wellness monitoring is turned off."; the driver app
  shows "Driver wellness is paused" and no summaries. Consents and watch links
  are kept, withdrawal still works, and the 30-day deletion keeps running.
  Linked watches back off to one request every 15 minutes.
- Switching back on needs no re-consent or re-linking: sharing resumes within
  about 15 minutes (the next stored summary returns the watch to every 5
  minutes).
- If the dashboard is unreachable, the same switch is the database row:
  `update system_settings set value = 'false'::jsonb where key = 'wellness_monitoring_enabled'`
  takes effect on the next request. It writes no audit row, so record who did
  it and when.

### What is audited

- Each dashboard list read writes `wellness.viewed_list` with the IDs of the
  drivers shown (a repeat read of the same drivers by the same admin within
  60 seconds is not written again). Each history read writes
  `wellness.viewed_driver` with the driver. This is why the page refreshes only
  by hand, at most once a minute.
- Driver actions: `wellness.consented`, `wellness.watch_linked`,
  `wellness.device_issued`, `wellness.withdrawn` (with the number of summaries
  deleted).
- The page and the history dialog are excluded from printing; nothing exports
  wellness data.

### Dashboard access checks

Pass criteria, on the dashboard and with direct API calls:

- A superadmin sees "Driver wellness" in the nav, the switch card, and the list.
- An admin **with** the grant sees the nav item and the list, but no switch.
- An admin **without** the grant: no nav item; opening `/wellness` directly
  shows "Not available for your role"; `GET /api/admin/wellness/drivers` and
  `GET /api/admin/settings/wellness` return 403.
- A municipal admin: no nav item; opening `/wellness` shows "Not available for
  your role"; both GETs above return 403.
- A developer: opening `/wellness` redirects to GIS Intelligence (the only page
  a developer gets); both GETs above return 403.
- `PUT /api/admin/settings/wellness` and
  `PATCH /api/admin/users/:id/wellness-access` return 403 for an admin, granted
  or not.
- Print preview of the page, and of an open history dialog, shows no health
  data.
- Reads are audited (check `audit_logs`): opening the list as a granted admin
  writes one `wellness.viewed_list` row whose `metadata.driverIds` holds the
  on-shift drivers; a second Refresh within 60 seconds with the same drivers
  writes no new row; opening a driver's history writes `wellness.viewed_driver`
  with `target_user_id` set to that driver; a refused (403) read by an admin
  without the grant writes nothing.
- Removing an admin's grant while their Driver wellness page is open: their
  next Refresh shows "You don't have access to driver wellness. Ask a
  superadmin to grant it to your account." and no earlier data.

### End-to-end check (not yet run)

Run on staging or a local stack (never production data) with a Forerunner 55
paired to a phone running the E-Jeep Driver app. Use an e-jeep driver account,
a superadmin, and an admin with wellness access. Watch the API log for
`/api/wellness/summaries` requests.

1. **Switch on.** Superadmin, Driver wellness page, "Turn on".
   Pass: the switch card says "On, changed ..."; an audit row
   `settings.wellness_toggled` exists.
2. **Consent.** Driver app: Profile -> Driver wellness -> read the note ->
   "Turn on wellness sharing". Pass: the screen moves to "Link your Garmin
   watch"; `wellness_consents` has the driver's row with
   `consent_version = '2026-12-18'` and no `withdrawn_at`; audit
   `wellness.consented`.
3. **Link the watch.** Open MOVE Wellness on the watch, type its 6-character
   code in the driver app within 10 minutes. Pass: the watch shows **Sharing**
   within a few seconds and the driver app shows "Sharing". The same code typed
   from another driver account, or an expired code, is refused ("That code
   didn't work..."). Then close the watch app with Back.
4. **First summary.** Go online in the driver app. Pass: within about 10
   minutes the driver appears under "On shift now" on the dashboard with a last
   summary and plausible average, lowest and highest values, and the driver's
   own screen shows that hour under "Last 24 hours".
5. **Next summary.** Wait 5 more minutes. Pass: a second summary appears; the
   driver's history dialog shows no duplicate or overlapping window.
6. **Offline.** Go offline in the driver app and wait at least 30 minutes.
   Pass: no new rows in `wellness_summaries` for the driver; the API answers 202
   `offline`; after the first such answer the watch's requests drop to one every
   15 minutes; the watch shows no error. Go online again. Pass: summaries are
   stored again within about 20 minutes, then every 5 minutes.
7. **Kill switch.** Superadmin turns the feature off. Pass: the dashboard shows
   "Driver wellness monitoring is turned off."; the driver's row says "Paused"
   and the screen says "Driver wellness is paused"; the API answers 202
   `disabled` and stores nothing. Turn it on again. Pass: without re-consenting
   or re-linking, summaries are stored again within about 15 minutes.
8. **Withdraw.** Driver app: "Turn off and delete my wellness data" -> "Turn off
   and delete". Pass: the screen shows "Wellness sharing is off" and what was
   deleted; the driver's `wellness_summaries` rows are gone, `withdrawn_at` is
   set and the watch's `wellness_devices` row is revoked; audit
   `wellness.withdrawn`; the driver leaves the dashboard list; the watch's next
   send gets 401 and the watch shows **Not linked**. Then repeat the withdrawal
   with the feature off: with the feature on, consent again (step 2); have the
   superadmin turn it off; pass: the driver's Profile shows the "Paused" row,
   and "Turn off and delete" from there works as above. Turn the feature on
   again before step 10. (With nothing consented or linked, the row is hidden
   while the feature is off, so the order matters.)
9. **Access.** Run the dashboard access checks above.
10. **Relink.** Consent and link again, then choose "Link a different watch" and
    enter a code from a second watch (or after reinstalling the app). Pass: the
    new watch shows **Sharing**; the previous watch gets 401 on its next send
    and shows **Not linked**; audit `wellness.watch_linked` and
    `wellness.device_issued`.
11. **Retention.** On a disposable database only: set one summary's
    `received_at` to 31 days ago, delete the `sweeper_runs` row named
    `wellness-retention`, restart the API. Pass: that row is gone and the log
    shows "Wellness retention removed old data"; newer rows remain.

The watch's clock does not need to be exact: the API corrects a skew of more
than 60 seconds using the summary's `sentAt` and logs "Wellness summary window
corrected for watch clock skew".

Record the date, server (staging or local), watch firmware, phone model and OS,
app build and the result of each step here when the run is done. Keep the
feature switched off in production until every step passes.

### Driver moved to trike (not yet run)

A driver moved from e-jeep to trike keeps their wellness data until they
delete it in the Trike app (no auto-delete on reclass). Give a test e-jeep
driver consent and a summary (steps 2-4), set their
`driver_profiles.service_class` to `'etrike'` and sign in to the Trike build.
Pass: Profile shows "Driver wellness", "Data from e-jeep driving — tap to
delete" (switch on or off). Open it -> "Delete my wellness data" -> "Delete".
Pass: "Deleted"; the driver's `wellness_summaries` rows are gone; the Profile
row is gone and `GET /api/drivers/me/wellness/leftover` says `hasData: false`.

### Anonymous statistics

Added on December 18, 2026, **not yet validated end to end**. The design is in
`docs/superpowers/specs/2026-12-18-wellness-statistics-design.md`. For the
project's DOST reporting the API keeps anonymous, grouped monthly heart-rate
statistics that outlive the 30-day deletion of the raw summaries. Migrations
`0028_wellness_workday_hour.sql`, `0029_wellness_statistics.sql` and
`0030_wellness_stats_drop_updated_at.sql`.

- **How they are made.** The first going-online of a Manila day sets the
  driver's working-day start (`driver_profiles.workday_started_at`, kept
  through breaks and offline toggles), and each summary stores its hour of the
  working day (`wellness_summaries.workday_hour`, 1 to 6, 6 meaning "6th and
  later"). The daily retention pass first aggregates every finished Manila day
  from 2 to 27 days back that is not yet in `wellness_stats_days`, **then**
  runs the 30-day deletion. Each day is split into day-cells: the five
  time-of-day bands and the six working-day hours. A day-cell is kept only if
  at least **3 drivers each have 30 minutes** of summaries in it; its sums
  (window count, covered seconds, sum and sum of squares of average bpm,
  windows whose highest reading was 120 bpm or more, a 10-bpm histogram) are
  then added to its month's row in `wellness_stats_monthly`. Every other
  day-cell is discarded and stored nowhere. Summaries with no working-day
  hour (stored before the working-day start existed) count in neither
  dimension. Neither table holds a driver, device, reading timestamp or
  per-day figure (`wellness_stats_days` only lists the processed dates, and
  the month rows carry no write time), and retention never deletes them. The
  day is marked in `wellness_stats_days` in the same transaction, so a rerun
  or a second instance never counts a day twice, and days missed while the API
  was down are caught up on the next run while their raw data remains. If the
  statistics step fails, the log says "Wellness statistics failed; the
  retention purge goes ahead" and the deletion still runs.
- **Consent.** Only summaries from drivers whose consent is version
  `2026-12-18` (or later), not withdrawn, and recorded after they agreed,
  count. Existing drivers must agree to the new consent in the E-Jeep Driver
  app first: their sharing pauses until they do, and nothing they shared
  before counts. Ship the new driver build with the API.
- **Report.** Page Files for DOST, "Wellness statistics (anonymous)", Excel and
  PDF, for superadmins and admins with wellness access only (province-wide).
  Municipal admins, developers and admins without the grant see no card, and
  `GET /api/admin/reports/wellness-stats` returns 403 for them. The report
  shows only whole Manila months inside the chosen range that ended at least 3
  days ago: **the current month is never shown** (December 2026 first appears
  on January 3, 2027). A finished month is also held back while any of its
  days that the nightly step can still process (27 days back, plus one day of
  margin) is missing from `wellness_stats_days`, for example after the API was
  down on the day after the month ended; it appears once that day is
  processed, so a month's figures never change after they first appear. The
  notes name the months left out, and the ones held back; a range with no
  finished month still downloads, with a note saying so. A group with no kept
  day shows "Too few drivers". Hours covered are whole hours. Downloads are
  audited `report.downloaded`. The page opens on "This month", which never
  has a finished month: choose "Last month" or a custom range.
- **For the DPO: residual risk from differencing.** Every published figure
  comes from 3 or more drivers, but a month's time-of-day groups and its
  working-day-hour groups are kept or discarded day by day on their own, so
  they can hold slightly different sets of summaries. Subtracting one set of
  totals from the other (average times hours covered) could in principle
  leave the figures of a small group, at worst one driver on one day. Both
  dimensions start from the same summaries, and hours covered are shown in
  whole hours only, which keeps such a subtraction rough; the risk is not
  zero. The DPO may decide to publish only one of the two groupings.

**Check on a disposable database only.** Statistics rows hold no IDs, so test
rows can never be told apart from real ones or removed later. Never run this
against production or staging data that will feed DOST reporting.

1. Pick three e-jeep driver accounts and give them a new-version consent from
   five days ago (replace `<d1>`, `<d2>`, `<d3>` with their user IDs):

   ```sql
   insert into wellness_consents (driver_id, consented_at, consent_version)
   select id, now() - interval '5 days', '2026-12-18' from users
   where id in ('<d1>', '<d2>', '<d3>')
   on conflict (driver_id) do update set consented_at = excluded.consented_at,
     consent_version = excluded.consent_version, withdrawn_at = null;
   ```

2. Seed 40 minutes of summaries for each of them two days back, 07:00 to
   07:40 Manila, in the first hour of their working day:

   ```sql
   insert into wellness_summaries
     (driver_id, window_start, window_end, avg_bpm, min_bpm, max_bpm, sample_count, workday_hour)
   select c.driver_id, w, w + interval '5 minutes', 85, 70, 100, 60, 1
   from wellness_consents c,
     generate_series(
       ((now() at time zone 'Asia/Manila')::date - 2 + time '07:00') at time zone 'Asia/Manila',
       ((now() at time zone 'Asia/Manila')::date - 2 + time '07:35') at time zone 'Asia/Manila',
       interval '5 minutes') as w
   where c.driver_id in ('<d1>', '<d2>', '<d3>');
   ```

3. If the API has already run today, that day is already marked: run
   `delete from wellness_stats_days where manila_date = (now() at time zone 'Asia/Manila')::date - 2`.
   Then delete the `sweeper_runs` row named `wellness-retention` and restart
   the API. Pass: the log shows "Wellness statistics aggregated" with
   `keptCells: 2`; `wellness_stats_days` has that date; `wellness_stats_monthly`
   has, for that month, a row (`time_of_day`, `morning`) and a row
   (`workday_hour`, `1`), each with `kept_days = 1`, `window_count = 24`,
   `covered_seconds = 7200` and `high_count = 0`. The log lines carry counts
   only, no driver.
4. Delete the `sweeper_runs` row again and restart. Pass: the two month rows
   are unchanged (the day is not counted twice).
5. Repeat steps 2 and 3 for three days back (`- 3` in place of `- 2`, in both
   the seed and the `delete from wellness_stats_days`, since the run in step 3
   marked that day too) with only two of the drivers. Pass: that date is back
   in `wellness_stats_days`, and no month row changed (too few drivers,
   nothing stored).
6. Download the report as a superadmin for a range covering that month. Pass:
   the file downloads, shows no figures for the month (it has not ended 3 days
   ago yet) and its notes list the month as left out. As an admin without
   wellness access, the same download returns 403.
