# Race-condition and logic review — driver app split plan (Parts 1–21)

Date: 2026-12-15. Branch `feat/passenger-trikes-ejeep-km`. Read-only review of
`docs/superpowers/plans/2026-12-15-driver-app-split.md`, the ledger
`.superpowers/sdd/2026-12-15-driver-app-split/progress.md` and the code it touches.
Built: Tasks 1–10, 13, 14 (Task 15 in the working tree). Not built: Parts 5, 8–21.

Line references are to the current branch. Deployment assumptions: a handful of e-jeeps, dozens
of trikes, one API instance today but it may scale, and weak rural signal. Weak signal makes
"the response was lost and the client retried" the normal case, not a rare one.

**Severity** combines impact and likelihood. **Likelihood** is for this deployment.

**Tests:**
- "pure" means a plain `node:test` with no database, in the style of the existing `*.test.ts`.
- "DB" means it needs a database integration test. Proposal: add `*.db.test.ts` files that skip themselves unless `TEST_DATABASE_URL` is set. The existing `tsx --test src/**/*.test.ts` glob already picks them up.

## Totals

| Section | High | Med | Low | Total |
|---|---|---|---|---|
| A. Server concurrency | 4 | 8 | 7 | 19 |
| B. Client races | 4 | 4 | 2 | 10 |
| C. Logic / state machine / cross-Part | 2 | 12 | 6 | 20 |
| D. Existing code, racy today | 1 | 2 | 5 | 8 |
| **All** | **11** | **26** | **20** | **57** |

Items in section D are already live. B3, B4, B5 and B8 are also existing behaviour. They are
listed in B because the planned Parts make them worse, and they are not counted again in D.

---

## A. Server concurrency

### A1 — Double claim of one driver. Severity Low. Parts 4/11. Mostly fine today.
- **Interleaving:**
  1. Matcher M1 runs `claimDriver` (ZREM), at `lib/redis.ts:130-134`.
  2. A location `PUT` read `isAvailable=true` before M1's `markDriverUnavailable`. Its `applyDispatchGeo` runs GEOADD (`routes/drivers.ts:192-204`, `217-229`), which re-adds the driver.
  3. Matcher M2 sees the driver in geo. `getEligibleDriverProfiles` passes, because M1's trip has not committed. M2 claims the driver too.
- **Consequence:** the second INSERT/UPDATE hits `trips_active_driver_unique_idx` (`lib/db/drizzle/0000_bitter_green_goblin.sql:356`).
  - `POST /trips` falls back to `requested` (`routes/trips.ts:372-401`).
  - The sweeper releases the driver (`lib/trip-sweeper.ts:126-129`).
  - The passenger waits one more sweep (5 s).
- **Likelihood:** Low.
- **Rule:**
  - The partial unique index stays the only authority for "a driver has one active trip".
  - Part 11's `pickFromQueue` claim and any new "assign driver" write must go through the same claim, then the conditional write, then 23505 handling. No new path may assign a driver without the index protecting it.
  - Walk-ups live in a different table, so they need their own guard (see A5).
- **Test:**
  - DB: `two concurrent matches for one driver → exactly one trip in matched, other requested`.
  - Pure: `pickFromQueue` never returns a driver who is in `excluded` or ineligible.
- **Owner:** Task 24.

### A2 — Terminal offer expiry goes through the non-terminal rematch. Severity High. Part 11.
- **Interleaving:**
  1. A terminal trip is offered to queue #1 with a 20 s TTL.
  2. #1 ignores it.
  3. Sweeper step 0 releases the offer (`lib/trip-sweeper.ts:74-91`, conditional — fine). It then calls `matchDriverForTrip` (nearest-driver matching) and sets `OFFER_TTL_MS = 30_000` (`lib/trip-sweeper.ts:95-123`, constant at `:37`).
- **Consequence:**
  - Queue #2 is skipped and terminal mode is lost on the first expiry.
  - The rematch TTL becomes 30 s, while the driver UI counts down 20 s.
  - The plan says "using the existing decline and rematch path", but there are two such paths. The decline route (`routes/trips.ts:641-672`) and the sweeper each have their own copy.
- **Likelihood:** High. Unanswered offers are common.
- **Rule:**
  - Write one `rematchTrip(trx, trip, reason)` in `lib/dispatch.ts`, called by both decline and sweeper step 0.
  - It picks the next un-attempted queued driver while `trips.terminal_id` is set and the queue is not exhausted. Otherwise it uses nearest-driver matching.
  - It sets `offerExpiresAt` from `ttlFor(trip)`: `TERMINAL_OFFER_TTL_MS` in terminal mode, else `OFFER_TTL_MS`.
  - `OFFER_TTL_MS` is defined once (it is duplicated today at `routes/trips.ts:48` and `lib/trip-sweeper.ts:37`).
- **Test:** pure `nextOfferTarget({terminalId, queue, attempted, nearest}) → {driverId, ttlMs, mode}`:
  - "expiry of a terminal offer goes to queue #2 with 20 s";
  - "queue exhausted falls back to nearest with 30 s".
- **Owner:** Task 24.

### A3 — Decline/expiry ping-pong. Severity High. Part 11; also existing as D2.
- **Interleaving:**
  1. Queue [A, B]. A declines, so B is offered.
  2. B declines. The rematch excludes only `excludeDriverId = B` (`routes/trips.ts:641-648`; sweeper `:95-102`), so A is offered again.
  3. This repeats until the 5-minute request TTL runs out.
- **Consequence:** A and B are spammed. The trip never falls back to drivers outside the queue. "Queue exhausted" can never be detected.
- **Likelihood:** High at terminals, where queues are small.
- **Rule:**
  - New table `trip_offer_attempts(trip_id, driver_id, offered_at, outcome)` with a unique `(trip_id, driver_id)`. Write it in the same statement or transaction as the transition to `matched`.
  - Every rematch excludes all attempted drivers.
  - "Queue exhausted" means every open queue entry has been attempted.
- **Test:**
  - pure `pickFromQueue(queue, profiles, n, allowed, excluded:Set)`: excluded drivers are never returned, and an empty result means exhausted;
  - pure `nextOfferTarget`: "A,B both attempted → nearest, excluding A and B".
- **Owner:** Task 24. This also fixes D2.

### A4 — Terminal queue join, leave, place, sweeper and accept. Severity Med. Part 11.
- **Interleavings:**
  - (a) Join checks "terminal open", then an admin closes the terminal and empties the queue, then join inserts. The driver is now queued at a closed terminal.
  - (b) Accept succeeds, then the separate "close queue entry with `accepted`" write fails or runs late. A ghost entry stays and inflates `waitingCount` and other drivers' place numbers.
  - (c) A queued driver uploads an offline batch of old points. If the out-of-radius rule reads batch points, `queue:out:<id>` is set from stale positions and the driver is dropped.
  - (d) Two entries have the same `joined_at`, so their order is unstable and the shown place flips between polls.
  - (e) `queue:out:<id>` has no TTL, so the key leaks after the entry closes.
  - (f) With Redis absent, `lib/redis.ts:14-16` returns null for everything. Out-of-radius detection silently never fires.
- **Rule:**
  - Join is `INSERT … SELECT … FROM trike_terminals WHERE id=$1 AND status='open' FOR SHARE`. Close does `SELECT … FOR UPDATE` on the terminal, then closes its entries.
  - The queue-close-on-accept runs inside the accept transaction: `UPDATE trike_terminal_queue SET left_at=now(), leave_reason='accepted' WHERE driver_id=$1 AND left_at IS NULL`.
  - Only the live `PUT /drivers/location` with a corrected `capturedAt` under 2 min old drives the radius logic, never the batch route.
  - Order the queue by `(joined_at, id)`.
  - Set the Redis key with `SET … NX EX 3600`, and `DEL` it on any close.
  - Log a startup warning when Redis is absent and fall back to the stale rule only.
- **Test:**
  - pure `placeInQueue` with tied `joined_at`;
  - pure `shouldDropForRadius` uses server time;
  - DB: `join racing terminal close leaves no open entry at a closed terminal`.
- **Owner:** Task 23.

### A5 — Walk-up start races an incoming offer. Severity High. Part 11.
- **Interleaving:**
  1. The driver is at the head of the queue.
  2. The matcher runs the eligibility read (no walk-up yet), then the claim, then INSERT/UPDATE of the trip to `matched`.
  3. At the same moment the driver taps "Walk-up trip". The handler checks "no active trip" (sees nothing uncommitted) and inserts the walk-up.
  4. Both commit.
- **Also:**
  - `hasNoActiveTrip` (`lib/driver-eligibility.ts:25-30`) does not know about walk-ups. So any later `markDriverAvailable` (`lib/driver-availability.ts:34-65`, for example from go-online) re-adds a driver who is carrying walk-up passengers.
  - A double tap or a retry starts two walk-ups.
- **Consequence:**
  - The driver gets a ride offer while carrying passengers.
  - Two open walk-ups double-count earnings, reports and km.
- **Likelihood:** High. This is exactly the terminal scenario.
- **Rule:**
  - `withDriverLock(trx, driverId)` (`pg_advisory_xact_lock(hashtext('driver:'||id))`) is taken by the trip match commit, accept, walk-up start and complete, queue join, shift start and end, and SOS create.
  - Walk-up start runs under the lock:
    - if a trip is `matched` to the driver, release it through `rematchTrip` (outcome `walk_up`) in the same transaction;
    - if a trip is `accepted` or later, return 409;
    - otherwise insert.
  - Add a partial unique index `walk_up_trips_one_open_per_driver ON (driver_id) WHERE status='in_progress'`.
  - Body `clientRequestId` with a unique `(driver_id, client_request_id)`.
  - Add open walk-ups to `hasNoActiveTrip`.
  - Complete and cancel are `UPDATE … WHERE status='in_progress' RETURNING`. A replay returns the stored row with 200.
- **Test:**
  - pure `walkUpStartDecision({tripStatus, openWalkUp}) → 'start' | 'release_offer_then_start' | 'reject'`;
  - pure "complete twice → second returns the same row";
  - DB: `concurrent match and walk-up start never both active`.
- **Owner:** Task 24.

### A6 — E-jeep reservation capacity vs check-in vs walk-ins vs run end. Severity Low. Fine, apart from one replay detail.
- **What is fine:**
  - Every mutation locks the run row (`lib/fixed-loop.ts:91-95`).
  - Places are protected by `fixed_loop_place_segment_unique_idx`.
  - Bookings and walk-ins are idempotent on `requestId` (`lib/fixed-loop.ts:112`).
  - Run control locks the service and then the run (`routes/fixed-loop.ts:207-208`). Lock order is consistent; `allocate` reads the service without a lock.
  - `next_stop` is guarded by `expectedStopIndex` (`:238`).
- **Gap:** a check-in replay after a lost response returns 409 ("not awaiting boarding", `:183`), not 200.
- **Rule:** if the reservation is already in the requested target status (`boarded` for board, `no_show` for no-show), return 200 with the ticket.
- **Test:** pure `checkInOutcome(status, action)`.
- **Owner:** final fix wave. The client side is covered by C18.

### A7 — Rating double-post (both kinds). Severity Low. Fine.
- Trip ratings use the unique index `trip_ratings_trip_rater_unique_idx` plus `onConflictDoNothing` (`routes/trips.ts:1153-1171`).
- Reservation ratings use the unique `reservation_id` (`routes/fixed-loop.ts:126-130`).
- The prompt treats a 409 as done.
- No action needed. The known gap that e-jeep ratings are missing from `driverProfiles.rating` stays deferred, as the ledger says.

### A8 — SOS dedupe is check-then-insert with no idempotency key. Severity High. Part 17.
- **Interleaving:**
  1. The hold completes and POST #1 is sent.
  2. Weak signal: the server commits, but the response is lost.
  3. The 15 s retry sends POST #2 while #1 may still be in flight. Both run "open SOS in the last 10 min?", both see none, and both insert. Two incidents and two push waves go out.
  4. Variant: no signal for more than 10 min. The retry falls outside the window, so a second open SOS is created.
  5. The driver presses "I'm safe" on the incident id their screen holds. The other incident stays open, and the office responds to a driver who is safe.
- **Likelihood:** High, given weak signal and the retry loop the plan specifies.
- **Rule:**
  - The client creates `sosRequestId` (UUID) when the trigger fires, persists it, and resends it on every retry.
  - Add a unique `(reporter_id, client_request_id)` for type `sos`.
  - Add a partial unique index `incident_reports_one_open_sos ON (reporter_id) WHERE type='sos' AND status IN ('open','reviewing')`.
  - Create is `INSERT … ON CONFLICT DO NOTHING RETURNING`. If no row comes back, return the open SOS with 200 and append a location update.
  - Only the inserting request sends push, after commit.
  - Cancel and location by a stale id resolve to the driver's current open SOS.
  - **Ruling change needed:** "an open SOS is always reused, at any age". The 10-minute window then covers only re-raising after a resolve.
- **Test:**
  - pure `sosCreateOutcome({openSos, sameRequestIdSeen}) → 'create' | 'reuse'`;
  - DB: `two concurrent POST /drivers/me/sos → one incident, one push`.
- **Owner:** Tasks 43 and 44.

### A9 — SOS acknowledge vs cancel vs resolve vs late location. Severity Med. Part 17.
- **Interleaving:**
  1. An admin acknowledges (`open` → `reviewing`) while the driver cancels (→ `resolved`).
  2. The incident PATCH resolves it.
  3. Offline-queued SOS location posts arrive after resolution, and out of order.
- **Rule:**
  - Acknowledge is `UPDATE … WHERE status='open'`.
  - Cancel and resolve are `WHERE status IN ('open','reviewing')`.
  - Location appends only while open or reviewing. Otherwise it returns 409 `SOS_CLOSED`, and the client stops sending on 409 or 404.
  - The incident's lat/lon and `last_location_at` update only `WHERE last_location_at IS NULL OR last_location_at < $capturedAt` (after skew correction, see C5).
  - The audit throttle is keyed per incident with Redis `SET NX EX 60`, falling back to "always write".
- **Test:**
  - pure `applySosLocation(current, point)`, where an out-of-order point does not move the latest position;
  - pure audit throttle.
- **Owner:** Task 43.

### A10 — Share-link rotation and concurrent viewers. Severity Med. Part 21.
- **Interleaving:**
  1. The passenger double-taps Share, so two creates run. Each revokes the live link and inserts a new one. Depending on timing there are two live links, or the second revokes the link the share sheet already sent to family, so the family sees "This trip link has ended".
  2. Viewers poll every 10 s. The `view_count` update must not become a write hotspot or a lost update.
- **Rule:**
  - Create runs in a transaction:
    1. `SELECT … FROM trips WHERE id=$1 FOR UPDATE`
    2. revoke the live link
    3. insert the new one
  - Add a partial unique index `trip_share_links_one_live ON (trip_id) WHERE revoked_at IS NULL`.
  - The client is single-flight: the button is disabled while pending.
  - Viewer counting is `UPDATE … SET view_count=view_count+1, last_viewed_at=now() WHERE id=$1 AND (last_viewed_at IS NULL OR last_viewed_at < now()-interval '1 minute')`. Document that it counts viewer-minutes, not views.
  - Expiry is computed at read time from the trip row: `shareExpiry(trip, createdAt) = min(createdAt+6h, (completedAt ?? cancelledAt)+30min)`. Never rely on a write at trip end.
- **Test:**
  - pure `shareExpiry` (cancelled before accept, completed, 6 h cap);
  - DB: `two concurrent creates → exactly one live link`.
- **Owner:** Tasks 53 and 55.

### A11 — Shift-check pass vs go-online. Severity Low. Part 15.
- **Interleaving:** the client fires `POST shift-check` and `PUT availability` in parallel. Go-online reads before the check commits, returns 409, and the check screen reopens even though the driver passed.
- **Rule:**
  - The client awaits the 201 before going online.
  - The server's `hasPassedToday` is an `EXISTS` on `passed AND manila_date = manilaDate(serverNow)`, read inside the go-online request.
  - `manila_date` is always computed on the server, never sent by the client.
- **Test:** pure `hasPassedToday` across the Manila midnight boundary (`15:59:59.999Z` / `16:00:00Z`).
- **Owner:** Tasks 38 and 39. The bigger problem is C2.

### A12 — Municipality set-once with concurrent PATCH. Severity Low. Part 14.
- **Interleaving:** the driver double-taps Save, or the driver's PATCH races an admin change.
- **Rule:**
  - `UPDATE driver_profiles SET municipality=$m WHERE user_id=$id AND municipality IS NULL RETURNING`.
  - With 0 rows: if the current value equals `$m`, return 200 (idempotent); otherwise return 409 with the office message.
  - The admin change locks the row `FOR UPDATE` and audits the before and after values read under the lock.
- **Test:** pure `municipalitySetOutcome(current, requested)`.
- **Owner:** Task 34.

### A13 — Approval vs revoke vs municipal admin vs municipality change. Severity Med. Part 14.
- **Today:** approval locks the profile `FOR UPDATE` (`routes/drivers.ts:612-617`). Concurrent approve and revoke serialise, and the loser gets "already X" (409). This is fine.
- **New risk (Task 34):** a scope check done before that transaction, on a pre-read row.
  - A provincial admin moves a driver from Luna to Pudtol at the same moment the Luna municipal admin approves.
  - The approval lands out of scope.
- **Also:** the revoke active-work check (`:635-651`) knows only about trips. It must also refuse while a walk-up is open, and must end the shift through `endDriverShift`, which closes the queue entry (C3).
- **Rule:**
  - `canActOnDriver(scope, lockedRow.municipality)` runs inside the transaction, after `FOR UPDATE`. A failure returns 404 from inside the transaction.
  - The municipality change uses the same row lock.
- **Test:**
  - pure `canActOnDriver` (null municipality, other town, province);
  - DB: `municipality change racing municipal approval never approves out of scope`.
- **Owner:** Task 34.

### A14 — Tracker alert sweeper vs incoming positions: flapping, stale reads, out-of-order. Severity Med. Part 8.
- **Interleavings:**
  - (a) The sweeper reads a device last seen 31 min ago. Ingestion then updates `last_seen_at` and closes `silent`, but none is open yet. The sweeper then opens `silent`, which stays open until the next position (up to 10 min while parked). This is a false alert.
  - (b) Traccar delivers buffered positions late and out of order. An old position's `power` reopens or closes `power_cut`.
  - (c) Voltage hovering at 8.9–9.1 V opens and closes an alert on every position.
  - (d) On two instances, duplicate opens are already prevented by the partial unique index. That part is fine.
- **Rule:**
  - The sweeper opens alerts with one statement, so the condition is evaluated at write time with DB time: `INSERT INTO tracker_alerts (...) SELECT … FROM gps_devices d WHERE d.is_active AND d.last_seen_at < now() - interval '30 minutes' … ON CONFLICT DO NOTHING`.
  - Health columns are updated only from a position whose `fixTime >= last_power_at` (conditional UPDATE).
  - Hysteresis: open `power_cut` below 9.0 V and close at or above 9.5 V. Both are constants in `lib/tracker-health.ts`.
  - The sweeper runs under `runExclusive('tracker-sweeper')` (see A18).
- **Test:**
  - pure `nextPowerState(open, voltage)` for 8.9, 9.2 (stays open) and 9.5 (closes);
  - pure `evaluateTrackerHealth(device, dbNow)`;
  - pure `shouldApplyHealth(lastPowerAt, fixTime)`.
- **Owner:** Task 16.

### A15 — Reports read while writes happen. Severity Med. Parts 9, 12, 14, 19.
- **Interleaving:**
  1. A report runs separate queries for details, KPIs, ratings and alerts.
  2. Between them a trip completes, or the batch re-measure (`routes/drivers.ts:357-387`) rewrites `travelled_km`.
  3. The Summary KPIs no longer equal the sum of the detail rows in the same file.
- **Rule:**
  - Each report or export data module runs inside `db.transaction(fn, { isolationLevel: "repeatable read", accessMode: "read only" })`.
  - KPIs are computed by pure aggregation over the same detail rows wherever the 50k cap allows. Where the cap is hit, they come from SQL aggregates in the same transaction.
- **Test:** pure, for each `lib/reports/<report>.ts` KPI helper: "Summary totals equal the sum of the fixture detail rows".
- **Owner:** Tasks 18, 28, 35 and 49.

### A16 — Wellness pairing claim, one-time token, and withdraw vs ingest. Severity Med (privacy). Part 13.
- **Interleavings:**
  - (a) Two link calls with the same code.
  - (b) The watch polls, receives `deviceToken`, the response is lost, and it retries. Under "exactly once" the watch is stuck.
  - (c) `DELETE /drivers/me/wellness` deletes the summaries while an ingest that already passed the consent check inserts afterwards. Data then exists after the driver withdrew.
  - (d) Issuing a new device while the old one is still active leaves two active devices.
- **Rule:**
  - Link is `UPDATE wellness_pairings SET driver_id=$me WHERE code=$c AND driver_id IS NULL AND expires_at > now() RETURNING`.
  - Token issue happens at poll time in a transaction:
    1. lock the pairing `FOR UPDATE`
    2. if linked and `device_id IS NULL`: revoke the old device, insert the new one, set `device_id`, and return the raw token
    3. otherwise return `{ status: "linked_elsewhere_or_used" }`, and the watch restarts pairing. Document the lost-response re-pair.
  - Add a partial unique index `wellness_devices_one_active ON (driver_id) WHERE revoked_at IS NULL`.
  - Ingest is a single `INSERT … SELECT … WHERE EXISTS (consent with withdrawn_at IS NULL) AND device.revoked_at IS NULL AND setting on`.
  - Withdraw runs in one transaction: lock the consent row `FOR UPDATE`, set `withdrawn_at`, revoke devices, then delete summaries.
  - On a unique-index collision, generate a new code.
- **Test:**
  - pure `isPlausibleSummary`, plus the code alphabet and format;
  - DB: `withdraw then late ingest → zero summaries`.
- **Owner:** Task 30.

### A17 — Earnings and receipts when the fare policy changes mid-period. Severity Low. Fine.
- Policies are versioned: insert a new one and deactivate the old (`routes/fare-policy.ts:61-66`), with a unique active index (`0000…sql:368`).
- Each trip snapshots `fare_policy_id` (`routes/trips.ts:322`).
- The real problem is rounding (C7).

### A18 — Multiple API instances and sweepers. Severity Med. Parts 8, 11, 13, plus existing.
- **Today:**
  - The trip sweeper has only an in-process `running` flag (`lib/trip-sweeper.ts:41-45`).
  - The push-receipt sweeper and token purge are also per process.
  - These are safe because their writes are conditional. On two instances they duplicate work, and each claims (ZREM) a different driver for the same trip, then releases one.
- **Planned:**
  - the tracker sweeper (5 min);
  - the queue sweeper (30 s), whose drop pushes would duplicate;
  - wellness cleanup (daily, interval restarts on every deploy);
  - the shift-end rule (C2).
- **Rule:**
  - Add `runExclusive(name, fn)` in a new `lib/sweeper-lock.ts`. It opens a transaction and runs `SELECT pg_try_advisory_xact_lock(hashtext($name))`. If that returns false, it skips this pass.
  - Do not use session-level advisory locks with the pooled client.
  - Do not use Redis locks: the no-op proxy (`lib/redis.ts:14-16`) makes any Redis lock fail open or fail closed silently.
  - Every sweep must still be idempotent on its own.
  - Daily jobs check a `system_settings`/`job_runs` "last run date" row rather than relying on `setInterval(24h)` from boot.
- **Test:**
  - pure `lockKey(name)` is stable;
  - DB: `two concurrent runExclusive → one runs`.
- **Owner:** a new step at the start of Task 16, the first new sweeper. Tasks 23 and 30 reuse it.

### A19 — Receipt email double send. Severity Low. Part 20.
- **Interleaving:** a retry or double tap sends two emails.
- **Rule:**
  - Redis `SET receipt-email:<userId>:<kind>:<id> 1 NX EX 120` before sending. A hit returns 202 "already sent".
  - Without Redis, it is allowed to send.
- **Test:** pure `emailDedupeKey`.
- **Owner:** Task 51.

---

## B. Client races (driver and passenger apps)

### B1 — Gates suspend drivers who are mid-trip, mid-run or on an SOS. There is no single gate order. Severity High. Parts 5, 14, 16, 17, 10.
- **Interleaving:**
  1. Task 21 bumps `TERMS_VERSION`.
  2. On its next profile load, every signed-in driver gets the re-consent gate.
  3. The plan reuses the Task 3 `suspended` mechanism. In `DriverStatusContext.tsx:239-249` that means `stopBroadcasting()` and availability false, including for drivers with an `in_progress` trike trip, an `on_route` e-jeep run or an open SOS.
- The location gate (Part 16) and the municipality gate (Part 14) do the same.
- **Second issue:** the class change blocks only on active trips (`routes/drivers.ts:828-838`), not on active runs, so the wrong-app gate can appear mid-run.
- **Consequence:**
  - The passenger's live map and the Part 21 share page freeze.
  - Trip and run km undercount.
  - The SOS trail stops.
  - Every driver in a terminal queue is dropped at deploy.
- **Likelihood:** certain at the Task 21 rollout.
- **Rule:**
  - One pure `resolveDriverGate(state)` in `artifacts/driver/lib/driver-gates.ts`, with a fixed order: `wrong_app` → `reconsent` → `municipality` → `location`. Pre-shift is an action precondition, not a gate.
  - It returns `{ gate, blocksNewWork, stopsBroadcasting }`.
  - While there is active work (a trip from `accepted` to `in_progress`, a run `boarding` or `on_route`, an open walk-up, or an open SOS), every gate except `wrong_app` is deferred. It shows as a non-blocking banner, broadcasting continues, and the trip, run and SOS screens stay usable. The gate applies once the work ends.
  - Server availability false is still allowed, because it doesn't affect active trips.
  - Add active-run blocking to the class change.
- **Test:** pure table test of `resolveDriverGate`, including "re-consent + in_progress → banner, keep broadcasting" and "location lost + SOS open → banner".
- **Owner:**
  - Task 12 creates `driver-gates.ts`. It is the first gate after wrong-app.
  - Tasks 36 and 41 add their gates to it.
  - Task 44 adds the SOS input.

### B2 — Location lost mid-trip (Part 16). Severity High.
- **Interleaving:** location is lost mid-trip. The plan then says: take the driver offline, clear the shift state and show the full-screen gate.
- **Consequence:**
  - The trip screen is hidden, so the driver can't complete, call or SOS.
  - With `TRIP_PROXIMITY_ENFORCEMENT=true`, completion needs a fresh fix (`lib/trip-safety.ts:31-49`), so the trip is stuck even after the gate is dismissed.
  - Part 16 doesn't say what happens to the trip.
- **Rule:**
  - Never cancel or alter an active trip, run or walk-up because of a gate or going offline. This holds on the server too.
  - The location gate overlays Home and offers only. The trip and run screens show a banner, "Location is off — turn it on to finish this trip", with the settings button.
  - SOS stays reachable.
  - Shift state is cleared only once active work ends (B1).
- **Test:** covered by the `resolveDriverGate` cases in B1.
- **Owner:** Task 41.

### B3 — Shift restore after an app restart skips the server. Severity High (with Part 15). Existing behaviour.
- **Where:** `DriverStatusContext.tsx:207-235` restores "online" and broadcasting from AsyncStorage `moveapayao.driverShiftOnline`, without `PUT /drivers/availability`.
- **Interleavings:**
  - (a) The driver went online yesterday and the phone restarts today. The client is online, and the server's `isOnShift` is still true, so the driver is dispatched today with no passed pre-shift check. Part 15 enforces the check only at go-online.
  - (b) The server took the driver off shift: approval change (`routes/drivers.ts:671`), refresh replay (`routes/auth.ts:355`) or logout. The client shows "Online" and broadcasts, but is never dispatched.
- **Rule:** restore re-runs go-online against the server and adopts the result:
  - 409 `SHIFT_CHECK_REQUIRED` opens the check;
  - 403 opens the gate;
  - a network error keeps local broadcasting only while there is active work.
- **Test:** pure `restoreDecision({saved, serverResult, activeWork})`.
- **Owner:** Task 39 for the client, plus C2 on the server.

### B4 — Go-offline is blocked without signal. Severity Med. Existing; contradicts Part 15's "Going offline is never blocked".
- **Where:** `goOffline` (`DriverStatusContext.tsx:179-202`) awaits the availability mutation first.
- **Consequence:** on a network error the driver stays "online" and keeps broadcasting.
- **Rule:**
  - Offline is local-first: stop broadcasting (unless there is active work, see B1) and clear the saved shift at once.
  - Persist `pendingAvailability=false` and send it, with retries, when NetInfo reconnects.
  - Flush the location queue best-effort.
  - The server self-heals: a stale location drops the driver from dispatch after 3 min (`lib/driver-eligibility.ts:14`).
- **Test:** pure `offlineSteps({networkOk, activeWork})`.
- **Owner:** Task 15, which is touching go-online and offline errors now, or Task 39.

### B5 — Background and foreground both sending. Severity Low. Mostly fine.
- **What is fine:**
  - The foreground watcher sends only when background permission is denied (`DriverStatusContext.tsx:98-111`).
  - The background task enqueues, then PUTs, then flushes (`lib/location-task.ts:44-73`).
  - Flush is single-flight per JS runtime (`lib/location-queue.ts:31-48`), and the server dedupes on `devicePointId`.
- **Gap:** foreground-only drivers never enqueue, so points taken offline are lost.
- **Rule:** the foreground path calls `enqueuePoints` and `flushLocationQueue` too.
- **Test:** none needed (one-line change).
- **Owner:** final fix wave.

### B6 — SOS while offline and the app killed. Severity High. Part 17.
- **Interleaving:** the plan's 15 s retry runs in the SOS screen's JS. If the OS kills the app, retries stop. The headless location task keeps running but knows nothing about the SOS.
- **Also:** the `suspended` path or go-offline call `stopBackgroundLocation`, which kills the SOS trail.
- **Rule:**
  - An SOS outbox in AsyncStorage, `moveapayao.sosOutbox` (`{ sosRequestId, createdAt, lat, lon, note }`), is drained by:
    - the SOS screen timer;
    - every background location task tick;
    - app start.
  - All of these use the A8 idempotency key.
  - The location task is ref-counted: "run while any reason holds" (`shift | activeWork | sos`). Features never call `stopBackgroundLocation` directly.
  - The SMS fallback shows immediately when NetInfo reports offline.
  - Involuntary sign-out never clears the outbox (see D1).
- **Test:**
  - pure `sosOutboxNext(outbox, now)`;
  - pure `locationTaskShouldRun({ shift, activeWork, sosOpen })`.
- **Owner:** Task 44 (and `location-task.ts`).

### B7 — The persisted cache shows stale actionable state. Severity Med. Part 7 / Task 15.
- **What is fine:** the Task 15 rules (`artifacts/driver/lib/query-persist-rules.ts`, uncommitted) correctly exclude `matched` offers and the profile.
- **Gap:** they persist `/api/trips/:id` in `accepted` through `in_progress`, and run manifests.
- **Consequence:**
  - After a restart while offline, the driver sees "In progress" for a trip the passenger cancelled, and taps Complete.
  - The server rejects it safely (conditional update), but the message is misleading.
- **Rule:**
  - Action buttons (accept, arrive, start, complete, check-in, run control, join queue, walk-up, SOS cancel) are enabled only when the query has been fetched during this app session (`isFetchedAfterMount`). Restored-only data shows "Saved — reconnect to act".
  - Never persist `/drivers/me/queue`, `/drivers/me/sos/active`, `/drivers/me/shift-check`, open walk-ups, or `/drivers/me/earnings` periods that include today. The last one is optional.
- **Test:** extend `query-persist-rules.test`:
  - the queue, SOS, shift-check and walk-up paths are not persisted;
  - pure `canAct(query)`.
- **Owner:** Task 15 now, then Tasks 26, 39, 44 and 47.

### B8 — Offline cold start never restores tracking. Severity Med. Existing.
- **Where:** restore waits for `decided` from the live profile (`DriverStatusContext.tsx:209`). The profile is deliberately not persisted (`query-persist-rules.ts`).
- **Consequence:** a driver mid-trip who reopens the app in a dead zone gets no foreground watcher, and if the background task was stopped, no queueing, until signal returns.
- **Rule:**
  - Persist the last gate decision as `{ userId, serviceClass, gate: null, at }`.
  - Allow an offline restore if that decision is 24 h old or less and is for the same user.
  - Re-verify when the profile loads.
- **Test:** pure `canRestoreOffline(saved, now, userId)`.
- **Owner:** Task 15.

### B9 — Passenger: rating prompt vs re-consent order. Severity Low. Parts 3 and 5.
- **Problem:** both are full-screen. An RN `Modal` (the rating prompt) renders above a View-based gate whatever the mount order, so "re-consent before rating" isn't guaranteed.
- **Rule:**
  - One `resolvePassengerGate` with the order: `reconsent` → `rating`. The trike-booking location gate is screen-local.
  - The rating prompt mounts only when the resolver returns `rating`.
- **Test:** pure resolver table test.
- **Owner:** Task 12.

### B10 — Double submit with `networkMode: "always"`. Severity Med. All client tasks.
- **Interleaving:**
  1. A slow response.
  2. The user taps again, so a second POST goes out.
  3. The POSTs without idempotency are: shift check, walk-up start, queue join, SOS, share create, consent, municipality and receipt email. Each creates duplicates or confusing 409s.
- **Rule:**
  - Every action button is disabled while its mutation is pending (single-flight per action key).
  - Every non-idempotent POST carries a `clientRequestId`, made when the user acts and kept until the request succeeds (see C18).
- **Test:** none on the client (no test runner in the driver app, per the ledger). Server idempotency is covered by the tests in C18.
- **Owner:** every remaining client task.

---

## C. Logic, state-machine and cross-Part contradictions

### C1 — Trip status sets are scattered; Part 21 allows sharing while `matched`. Severity Med.
- **Where the sets differ today:**
  - eligibility `[matched..in_progress]` (`lib/driver-eligibility.ts:25-30`);
  - the passenger-active index `[requested..in_progress]` (`0000…sql:357`);
  - cancel `[requested..arrived]` (`routes/trips.ts:1055`);
  - capture `[accepted, arrived, in_progress, completed]` (`routes/drivers.ts:116`);
  - Part 21 share `[matched..in_progress]`;
  - Part 21 position `[accepted..in_progress]`.
- **Problem with sharing at `matched`:** `matched` is an unaccepted offer. The driver may decline, and the trip returns to `requested` or goes to another driver. The public page would show the name of a driver who never accepted. `requested` has no public label, and Part 21's own 409 text says "once a driver is on the way".
- **Rule:**
  - Add `lib/trip-status.ts` with:
    - `DRIVER_ACTIVE`
    - `PASSENGER_ACTIVE`
    - `CANCELLABLE`
    - `SHAREABLE = [accepted, arrived, in_progress]`
    - `POSITION_VISIBLE`
    - `TERMINAL = [completed, cancelled]`
  - `completing` is transient and never committed: the complete transaction sets it and then `completed` in the same transaction, `routes/trips.ts:937-974`. It is never in any set.
  - `publicTripView` maps every status.
- **Test:** pure — read `lib/db/drizzle/0000_bitter_green_goblin.sql` as text and assert that the predicate of `trips_active_driver_unique_idx` equals `DRIVER_ACTIVE`, and that of `trips_active_passenger_unique_idx` equals `PASSENGER_ACTIVE`.
- **Owner:** Task 24 creates the file (it is the first new user). Task 53 uses `SHAREABLE`.

### C2 — The pre-shift check is bypassed across Manila midnight. Severity High. Parts 15 and 13.
- **Problem:**
  - `is_on_shift` never expires.
  - Part 15 checks only at the go-online transition.
  - A driver online since yesterday (B3, or simply never going offline) keeps getting offers today with no check.
  - Part 13's `shift_started_at` also stays from yesterday, so "on shift" shows 30 hours.
- **Rule:**
  - Add `driver_profiles.shift_check_date date null`. A header-bearing go-online with a passed check sets it to `manilaDate()`. An old-app go-online leaves it null, so old builds are unaffected, as in Task 1.
  - Eligibility (`getEligibleDriverProfiles`) gains `(shift_check_date IS NULL OR shift_check_date = (now() AT TIME ZONE 'Asia/Manila')::date)`.
  - Active trips are unaffected; only new offers stop.
  - The queue sweeper drops such drivers with reason `offline`.
  - The client's restore (B3) gets 409 and opens the check.
  - E-jeep run control has the same rule (C19).
- **Test:** pure `shiftValidFor(shiftCheckDate, now)` at the midnight boundary.
- **Owner:** Task 38.

### C3 — "Online" means different things, and there is no single shift lifecycle. Severity Med. Parts 11, 13, 15, 16, 17.

| Concept | Where | Who sets it |
|---|---|---|
| `is_on_shift` | `driver_profiles` | `setDriverShift` (`lib/driver-availability.ts:68-86`), plus direct writes at `routes/auth.ts:60-66` and `:681`, `routes/drivers.ts:671`, and `routes/account-deletion.ts:107` |
| `is_available` (can be dispatched) | `driver_profiles` | `markDriverAvailable` / `markDriverUnavailable` |
| In Redis geo | `driver:geo` | `applyDispatchGeo` and `markDriverAvailable` |
| Queued | `trike_terminal_queue` (Part 11) | join, leave and sweeper |
| `shift_started_at` | `driver_profiles` (Part 13) | availability endpoint only |
| Client online | AsyncStorage `driverShiftOnline` | `goOnline` and restore |
| Shift-check valid | Part 15 / C2 | go-online |

- **Problem:** the direct writes listed above don't close queue entries or clear `shift_started_at`. That leaves ghost queue places for up to 5 min and a wrong shift duration.
- **Rule:**
  - `startDriverShift(trx, driverId, { app, checkDate })` sets `shift_started_at = COALESCE(shift_started_at, now())`, so a restore or double tap doesn't reset it.
  - `endDriverShift(trx, driverId, reason)` closes any open queue entry (reason `offline`), clears `shift_started_at`, sets `is_on_shift` and `is_available` to false, and removes the driver from geo after commit.
  - These two are the only writers. Replace `takeAccountOutOfDriverPool` and the approval, deactivation and deletion writes with `endDriverShift`.
- **Test:**
  - pure `shiftTransition(state, event)`;
  - pure static test: scan `src/**/*.ts` and assert that no file except `lib/driver-availability.ts` contains `isOnShift:` in a `.set(`.
- **Owner:** Task 23 (it introduces the queue). Task 30 adds `shift_started_at`.

### C4 — Freshness thresholds don't line up. Severity Low. Part 11 and others.
- **The thresholds:**
  - dispatch: 3 min (`lib/driver-eligibility.ts:14`);
  - queue join: 2 min;
  - queue stale drop: 5 min;
  - batch live position: 2 min (`routes/drivers.ts:239`);
  - proximity: 3 min, from env (`lib/trip-safety.ts:42`);
  - share "delayed" label: 2 min.
- **Problem:** between 3 and 5 min a queued driver can't be dispatched but holds the head place. They are silently skipped and the passenger waits.
- **Rule:**
  - Put all the constants in `lib/freshness.ts`.
  - The queue stale drop uses the dispatch threshold.
  - `pickFromQueue` logs any skipped head.
- **Test:** pure — the constants are ordered `join ≤ dispatch == queueDrop`.
- **Owner:** Task 23.

### C5 — Device clock skew. Severity Med. Parts 4, 13 and 17.
- **Problem:**
  - `classifyPoint` compares the device's `capturedAt` with server time.
  - A phone set 6 min fast gets every point "discarded". The client still treats the 200 as sent and deletes the chunk (`lib/location-queue.ts:82-87`), so the loss is silent and permanent.
  - Capture-time trip linking picks the wrong trip.
  - The same applies to SOS `capturedAt` and the watch's `windowStart`/`windowEnd`.
- **Rule:**
  - Batch, SOS-location and wellness bodies carry `sentAt` (the device's time at send).
  - The server computes `skew = serverNow − sentAt`. When `|skew| > 60 s` it shifts every `capturedAt` by `skew` before classifying and linking, and logs the skew.
  - Old clients without `sentAt` keep today's behaviour.
- **Test:** pure `correctCapture(capturedAt, sentAt, serverNow)`, including a 6-minute-fast phone that is no longer discarded.
- **Owner:** final fix wave (for Task 9), then Tasks 43 and 30.

### C6 — Manila dates are computed in two places. Severity Low. Parts 9, 12, 15, 18 and 19.
- **Where:** `manilaDate()` in `lib/fixed-loop-schedule.ts:6`, and `REPORTING_TIME_ZONE` from env in `routes/analytics.ts:12`. These can drift.
- **Rule:**
  - One `lib/manila-time.ts` with:
    - `manilaDate(now)`
    - `manilaDayRange(date) → [startUtc, endUtc)`
    - `manilaWeekRange` (Monday start)
    - `manilaMonthRange`
    - `parseManilaRange(from, to, { maxDays, allowFuture })`
  - In SQL, always use `(ts AT TIME ZONE 'Asia/Manila')::date`.
  - The client never sends a date that the server trusts as "today".
- **Test:** pure — `15:59:59.999Z` and `16:00:00Z`, a week containing a Sunday, month ends, and 366 days including Feb 29.
- **Owner:** Task 23, the first task that needs "today" (walk-ups today). Tasks 18, 38 and 46 reuse it.

### C7 — Fare breakdown ignores rounding, so "Other" appears on almost every trip. Severity High. Parts 18, 19 and 20.
- **Problem:**
  - `estimateFare` computes `max(minimum, round(base + km×perKm + extra×fee))` (`routes/trips.ts:56-62`).
  - The unrounded parts differ from `fare_amount` by up to ₱0.50.
  - The plan's rule is "> ₱0.01 → unexplained". Most receipts, earnings rows and exports would show a spurious "Other ₱0.24".
- **Rule:**
  - Move `estimateFare` to `lib/fare.ts`. Booking, `fareBreakdown`, receipts and exports all import it.
  - `fareBreakdown` mirrors it exactly:
    - `raw = base + distance + extra`
    - `rounding = round(raw) − raw`, shown as its own line or folded into Distance (a copy decision)
    - `minimumTopUp = max(0, minimum − round(raw))`
    - `unexplained` covers only what is left after that.
  - The distance part uses `trips.distance_km`, which is the route km the fare was based on (`routes/trips.ts:320`).
- **Test:**
  - pure: 3.27 km × ₱12 + base gives parts that sum exactly to `estimateFare`;
  - pure: a randomized loop over 1,000 inputs asserts `sum(parts) === estimateFare` and `unexplained === 0`.
- **Owner:** Task 46.

### C8 — Km meaning conflicts between Parts. Severity Med. Parts 9, 12, 18 and 20.
- **The two columns:**
  - `trips.distance_km` is the planned route km and the fare basis.
  - `trips.travelled_km` is the GPS-measured km (`lib/trail-distance-db.ts:124-127`).
- **The conflicts:**
  - Part 20 says "the measured `distance_km`".
  - Parts 12 and 18 say "stored distance".
- **Rule:**
  - Receipts and the fare lines use `distance_km`, labelled "Route distance".
  - Everything that means "km driven" uses `travelled_km`, with null counted as unmeasured. That covers environment, work summary, report km columns and the earnings km stat.
  - E-jeep runs use `runs.distance_km`, which is measured.
- **Test:** pure report or earnings row builders assert which column each figure comes from (using fixtures with different values).
- **Owner:** Tasks 18, 28, 46 and 51.

### C9 — Walk-ups are undefined in earnings, export and receipts. Severity Med. Parts 11, 18 and 19.
- **Problem:**
  - Part 11 says walk-ups count in earnings, and Parts 9 and 12 include them.
  - Part 18's response shape and `fareBreakdown` don't define them. With no policy, the plan's rule would put the whole driver-entered fare into `unexplained`.
  - Part 19 is silent.
- **Rule:**
  - Earnings rows carry `source: "app" | "walk_up"`.
  - Walk-ups have `breakdown: null` and the label "Walk-up fare (entered by you)".
  - Totals report `walkUpFare` separately.
  - The export includes walk-ups, flagged.
  - Receipts don't apply (no passenger account).
- **Test:** pure earnings aggregation with a walk-up fixture gives `unexplained === 0`.
- **Owner:** Tasks 46 and 49.

### C10 — E-jeep passenger counts. Severity Med. Parts 9, 18 and 19.
- **Problem:**
  - Part 18 says "completed reservations + walk-on counts". Walk-ins already are reservations (`source='walk_in'`, `lib/fixed-loop.ts:139`), so that double-counts.
  - One reservation can hold several seats and standing places, so "completed reservations" undercounts groups.
- **Rule:**
  - Passengers = seats + standing places per reservation, counted once each (distinct `placeType`, `placeNumber` per reservation, not per segment).
  - Use the same helper in reports, the work summary and the export.
- **Test:** pure `passengersForReservations(rows)` with a 3-seat reservation spanning 2 segments plus a walk-in gives 4.
- **Owner:** Tasks 18, 46 and 49.

### C11 — Does a decline or expiry keep the queue place? Severity Low. Part 11.
- **Problem:** this is unspecified.
- **Recommended:**
  - Keep the place, but the driver is excluded for that trip (A3).
  - After 3 consecutive expired offers, remove the driver with a new `leave_reason` `offer_timeout`, which is a new enum value. This stops a phone left in a pocket from blocking the head of the queue.
- **Test:** pure `queueAfterOfferOutcome`.
- **Owner:** Task 24, after a controller ruling.

### C12 — Queued drivers and ordinary matching. Severity Low. Part 11.
- **Problem:** it is unspecified whether nearest-driver matching for a booking away from the terminal may claim a queued driver.
- **Recommended:** yes, but only when no non-queued driver fits (a second pass). Write it down.
- **Owner:** Task 24, after a ruling.

### C13 — Re-consent version compare can ping-pong. Severity Med. Parts 5 and 10.
- **Problem:**
  - "differs from" in `needsReconsent` causes a loop. An older build (bundled `2026-11-04`) prompts a user who agreed to `2026-12-15` on a newer build. Agreeing there writes the older version back, and the newer build prompts again.
  - This happens to drivers using two phones and during staged rollouts.
- **Rule:**
  - Compare with `stored < bundled`. ISO dates sort correctly as strings.
  - The server stores `GREATEST(existing, submitted)` and rejects versions newer than its own `@workspace/legal-content` constants.
- **Test:** pure `needsReconsent`, including "stored newer than bundled → false".
- **Owner:** Task 11 (not built yet) and Task 21.

### C14 — Backdated environmental factor sets rewrite past reports. Severity Med. Part 12.
- **Problem:** `effective_from` can be any date. A set added today with a past date silently changes earlier periods. This contradicts "a past period is always calculated with the factors that applied then".
- **Rule:**
  - `effective_from >= manilaDate(today)`, unless the body has `correction: true` together with the required `source_note`.
  - Audit `correction` in the metadata.
  - The unique `effective_from` handles concurrent creates (returns 409).
- **Test:** pure `validateFactorSet(effectiveFrom, today, correction)`.
- **Owner:** Task 28.

### C15 — Municipal scope uses the current municipality. Severity Low. Parts 14, 15, 17, 18 and 19.
- **Problem:**
  - Drivers with a null municipality are invisible to every municipal admin. That is by design, but the municipal totals then don't add up to the provincial ones.
  - Moving a driver rewrites which town their history belongs to.
- **Rule:**
  - Document "scope = the driver's current municipality" on the Summary sheet and in the plan.
  - All scoped endpoints use `driverScopeCondition` only.
- **Test:** pure `driverScopeCondition`, including a null municipality.
- **Owner:** Task 35.

### C16 — SOS during suspension, a failed check or a gate. Severity Med. Parts 16 and 17.
- **Problem:**
  - The plan puts the SOS button on the location-gate and pre-shift screens only, not on the re-consent, municipality or wrong-app gates.
  - Server-side, nothing says the SOS endpoint must not require shift, consent, municipality, location or the app header.
  - A revoked driver becomes `driver_applicant` (`routes/drivers.ts:659`) and loses `requireRole("driver")` endpoints.
- **Rule:**
  - The SOS button is on every signed-in driver screen and gate.
  - `/drivers/me/sos*` uses `requireAuth` plus a driver profile, and the role `driver` or `driver_applicant`. It has no `requireDriverApp` and no shift, consent or municipality checks.
  - SOS location goes to the SOS endpoint, not `PUT /drivers/location`.
- **Test:** pure `canRaiseSos(user, profile)`.
- **Owner:** Tasks 43 and 44.

### C17 — Account deletion doesn't know the new tables, and retention conflicts. Severity Med. Parts 5, 11, 13, 15, 17 and 21.
- **Where:** `routes/account-deletion.ts:99-112`.
- **Problems:**
  - It deletes `driver_location_points`. Any later `recordTripDistance` would then null `travelled_km` and silently change past environment and report figures.
  - It clears `termsVersion` but not the new `privacy_version` or `age_confirmed_at`.
  - It doesn't close a queue entry, an open walk-up, an open SOS or live share links, or delete wellness data.
  - A planned FK `driver_shift_checks.driver_id … ON DELETE CASCADE` contradicts "every attempt is kept". Users are soft-deleted today, but a future hard delete would erase the safety history.
- **Rule:**
  - Each new table's task states its deletion behaviour and adds it to `account-deletion.ts`. Use `endDriverShift`.
  - Deletion is refused while a walk-up is open (the existing active-trip refusal pattern).
  - Close the SOS as "resolved (account deleted)".
  - Revoke share links and delete wellness data.
  - Audit-like tables (`driver_shift_checks`, `incident_location_updates`, `tracker_alerts`, `trip_offer_attempts`) use `ON DELETE RESTRICT` or no FK action, not cascade.
  - `recordTripDistance` never overwrites a non-null `travelled_km` with null for a deleted user.
- **Test:** pure — a static test lists every table with a `user`-referencing FK and asserts it appears in `account-deletion.ts` or an explicit allowlist.
- **Owner:** Tasks 11, 23/24, 30, 38, 43 and 53. Each adds its table.

### C18 — Idempotency for every POST a mobile client may retry. Severity Med.

| Endpoint | Today / plan | Rule |
|---|---|---|
| `POST /trips` | `clientRequestId` ✓ (`routes/trips.ts:229-242`) | fine (see D8) |
| `POST /fixed-loop/reservations`, walk-ins | `requestId` ✓ | fine |
| check-in | 409 on replay | 200 if already in the target status (A6) |
| run control | `expectedStopIndex` ✓ for `next_stop`; boarding and start are idempotent by state | fine |
| accept, arrive, start, complete | 400 on replay | if the trip is already in the target status or later with the same driver, return 200 with the trip |
| cancel | 400 on replay | already `cancelled` by the same actor → 200 |
| rate (both kinds) | 409 = done ✓ | fine |
| `POST /auth/consent` | idempotent by value | fine (an extra audit row is acceptable) |
| `POST /drivers/me/shift-check` | every attempt kept, so a retry duplicates | `clientRequestId`, unique `(driver_id, client_request_id)` |
| `POST /terminals/:id/queue/join` | 409 when already queued | 200 if already queued at the same terminal |
| `POST /drivers/walk-up-trips` (and complete/cancel) | none | A5 |
| `POST /drivers/me/sos` | 10-min window | A8 |
| SOS location | none | unique `(incident_id, captured_at)`, `ON CONFLICT DO NOTHING` |
| `POST /trips/:id/share` | rotation | A10, plus client single-flight |
| receipt email | none | A19 |
| `PATCH /drivers/me/municipality` | 409 when set | A12 |
| `POST /drivers/me/wellness/link` | — | A16 |

- **Test:** pure transition helpers in `lib/trip-transitions.ts`: `transitionOutcome(current, target, actorMatches) → 'apply' | 'replay' | 'conflict'`.
- **Owner:** each listed task. The trip transitions go to the final fix wave.

### C19 — E-jeep run control skips the pre-shift check. Severity Med. Part 15.
- **Problem:** an e-jeep operator can open boarding or start a run without going online (`routes/fixed-loop.ts:199-237` has no shift or check condition). Part 15's server rule covers only availability.
- **Rule:** with `X-Move-App` present, the `boarding` and `start` actions need a passed check today, otherwise 409 `SHIFT_CHECK_REQUIRED`. `next_stop` and `cancel` are never blocked.
- **Test:** pure `runActionNeedsCheck(action, hasHeader, passedToday)`.
- **Owner:** Task 38.

### C20 — Class change during an active e-jeep run. Severity Low.
- **Problem:** `routes/drivers.ts:828-838` checks trips only.
- **Rule:** also refuse while the driver's vehicle has a run in `boarding` or `on_route`.
- **Test:** none needed.
- **Owner:** final fix wave or Task 34.

---

## D. Existing code that is racy today

### D1 — A lost refresh response signs the driver out, ends the shift and wipes queued GPS. Severity High.
- **Where:** `lib/tokens.ts:183-191`; `routes/auth.ts:355`; `artifacts/driver/lib/session.ts:153-155`, `:121-130`.
- **Interleaving:**
  1. The app calls `/auth/refresh` in a dead zone.
  2. The server rotates the token and commits, but the response is lost.
  3. The next attempt presents the old token. It is treated as a replay, so every session is revoked and `takeAccountOutOfDriverPool` takes the driver off shift (`routes/auth.ts:355`).
  4. The client gets 401 and runs `clearSession()`, which runs `clearLocationQueue()` (`session.ts:129-130`) and wipes up to 6,000 points of trip evidence.
- **Another trigger:** two JS runtimes, the headless Android task and the app after a cold start, each with its own in-memory `refreshPromise` (`session.ts:56`, `182-187`), present the same token.
- **Also:** an admin approval change runs `revokeAllUserSessions` (`routes/drivers.ts:753`), which wipes the queue the same way.
- **Consequence:** the driver is signed out mid-trip and their trip km is lost.
- **Likelihood:** High in rural Apayao.
- **Rule:**
  - Add a grace window. If the presented token is revoked, has `replacedBy` set, and was revoked within 60 s, treat it as a benign retry: revoke the successor and issue a fresh pair. Log it. Don't revoke all sessions and don't take the driver off shift.
  - Real replays outside the window keep today's behaviour.
  - On the client, an involuntary sign-out (refresh 401) does not clear the owner-tagged location queue or the SOS outbox. `peek` already discards other owners' points (`location-queue.ts`).
- **Test:** pure `classifyRefresh({ revokedAt, replacedBy }, now, graceMs) → 'rotate' | 'grace_reissue' | 'replay'`.
- **Owner:** a new fix task before Task 16. It affects all drivers now.

### D2 — Decline/expiry ping-pong between two drivers. Severity Med.
- **Where:** `routes/trips.ts:641-648`; `lib/trip-sweeper.ts:95-102`.
- **Problem:** only the last driver is excluded, so with two drivers in range at night the offer alternates between them for 5 min.
- **Rule and test:** as in A3.
- **Owner:** Task 24, or the final fix wave if Part 11 slips.

### D3 — A stuck trip blocks both parties forever. Severity Med.
- **Where:** cancel excludes `in_progress` even for admins (`routes/trips.ts:1052-1056`), and no sweeper ages out `accepted`, `arrived` or `in_progress`.
- **Interleaving:** the driver's phone dies mid-trip. The driver is blocked by `trips_active_driver_unique_idx` and the passenger by `trips_active_passenger_unique_idx`. Only a manual DB fix clears it.
- **Rule:**
  - Add `POST /admin/trips/:id/force-close { outcome: "completed" | "cancelled", reason }`. It is a conditional update on the active statuses, audited, and calls `markDriverAvailable`.
  - Add a dashboard list of trips that have been active for more than 3 hours.
  - Walk-ups get the same force-close.
- **Test:** pure `forceCloseAllowed(status)`.
- **Owner:** final fix wave, or Task 24 alongside walk-ups.

### D4 — The batch live-position update is check-then-write and mixes clocks. Severity Low.
- **Where:** the batch reads `lastLocationAt`, then writes without a condition (`routes/drivers.ts:335-346`), stamping it with the device's `capturedAt`. The PUT stamps server `now()` (`:194`).
- **Consequence:** a concurrent PUT can be overwritten by an older batch position. A fast phone clock puts `lastLocationAt` in the future, so a silent phone stays "fresh".
- **Rule:**
  - `UPDATE … WHERE last_location_at IS NULL OR last_location_at < $newest`.
  - Clamp `$newest` to at most the server's now (after C5's correction).
- **Test:** pure `livePositionUpdate(current, newest, now)`.
- **Owner:** final fix wave.

### D5 — The location PUT ignores `capturedAt` when setting freshness. Severity Low.
- **Where:** `routes/drivers.ts:194` sets `lastLocationAt = now` even when the point is old (a deferred OS delivery or a cached fix).
- **Consequence:** dispatch, proximity and the Part 11 radius checks act on stale coordinates marked fresh.
- **Rule:** use `lastLocationAt = min(serverNow, correctedCapturedAt)`, and skip the update if that is older than the current value.
- **Test:** pure, using the same helper as D4.
- **Owner:** final fix wave.

### D6 — `markDriverAvailable` is check-then-write. Severity Low.
- **Where:** eligibility read, then an unconditional `is_available = true` and GEOADD (`lib/driver-availability.ts:34-65`).
- **Interleaving:** a concurrent go-offline leaves `is_on_shift = false`, `is_available = true`, and the driver in geo.
- **Why it is Low:** it self-heals, because matching and pings re-check eligibility.
- **Rule:** `UPDATE … SET is_available = true WHERE user_id = $1 AND is_on_shift = true RETURNING`, and GEOADD only if a row comes back.
- **Test:** DB.
- **Owner:** final fix wave.

### D7 — Sweepers are per-process only. Severity Low.
- **Where:** `lib/trip-sweeper.ts:41-45`, `index.ts:34`.
- **Why it is Low:** it is safe today because writes are conditional; a second instance only doubles claim churn.
- **Rule:** `runExclusive` (A18).
- **Owner:** Task 16, step 0.

### D8 — The `POST /trips` conflict lookup ignores the passenger. Severity Low.
- **Where:** `routes/trips.ts:346-350` looks up by `clientRequestId` only, but the unique index is `(passenger_id, client_request_id)` (`0000…sql:355`).
- **Consequence:** a cross-passenger id collision returns 500 instead of a replay.
- **Rule:** add `eq(passengerId, me)`.
- **Test:** none needed.
- **Owner:** final fix wave.

---

## Cross-cutting rules (binding on every remaining task)

1. **Conditional transitions.** Every state change is one `UPDATE … WHERE <expected state> RETURNING`, checked by the row returned. That is the pattern of `routes/trips.ts:568-590`. If zero rows come back, re-read: return 200 (replay) when the row is already in the target state for the same actor, otherwise 409.
2. **Status sets.** Status sets come only from `lib/trip-status.ts` (C1) and its equivalents for runs, reservations, walk-ups and SOS. Inline status arrays are not allowed. A pure test ties them to the DB index predicates.
3. **Invariants live in partial unique indexes.** One open queue entry per driver, one open walk-up per driver, one open SOS per driver, one live share link per trip, one active wellness device per driver, one open alert per (device, kind), one offer attempt per (trip, driver). The existing `trips_active_*` indexes stay as they are. A 23505 means "another request won", handled as in `routes/trips.ts:113-126`.
4. **Per-driver serialisation.** `withDriverLock(trx, driverId)` (`pg_advisory_xact_lock`) wraps the match commit, accept, walk-up start and complete, queue join and leave, shift start and end, and SOS create.
5. **E-jeep locks.** Fixed-loop changes keep `lockRun` (`lib/fixed-loop.ts:91-95`) and the lock order service → run → reservation.
6. **Idempotency keys.** Every client-retried POST has a `clientRequestId` (UUID made when the user acts, persisted until success) with a unique `(actor, clientRequestId)`. The table in C18 is the checklist.
7. **Client single-flight.** An action button is disabled while its mutation is pending. There is one in-flight request per action key.
8. **Sweepers.** Every sweeper and timer runs inside `runExclusive(name)` (`pg_try_advisory_xact_lock`, `lib/sweeper-lock.ts`). It stays idempotent on its own and uses DB `now()` in SQL. Daily jobs record their last run date. Never use Redis locks.
9. **Server time decides.** Server time decides state: offer TTL, shift date, alert windows, expiries. Device time is used only for `capturedAt`, and only after skew correction with `sentAt` (C5).
10. **Manila time.** There is one Manila time module, `lib/manila-time.ts` (C6). SQL uses `AT TIME ZONE 'Asia/Manila'`. Nothing trusts a date sent by the client.
11. **Freshness.** Freshness thresholds live only in `lib/freshness.ts` (C4).
12. **Shift lifecycle.** It goes only through `startDriverShift` and `endDriverShift` in `lib/driver-availability.ts` (C3). No other code writes `is_on_shift`, `is_available` or `shift_started_at`. `endDriverShift` closes the queue entry.
13. **No auto-cancel.** No gate, going offline, suspension or sweeper ever cancels or changes an active trip, run or walk-up. Only explicit actions by the driver, passenger or an admin do (B2, D3).
14. **Gates.** Driver gates come only from `resolveDriverGate` (B1), in the order wrong-app → re-consent → municipality → location. While there is active work, gates are deferred and broadcasting continues. The SOS button is on every gate. Passenger gates come only from `resolvePassengerGate` (B9).
15. **Background location.** The location task runs while any reason holds (shift, active work, open SOS), ref-counted. Features never call `stopBackgroundLocation` directly.
16. **Persisted cache.** Persisted data is for display only. Actions need data fetched this session. Queue, SOS, shift-check, walk-up, offer and profile queries are never persisted (B7).
17. **Going offline.** Going offline is local-first, and the server call is retried later (B4). The server never blocks going offline.
18. **Sign-out.** An involuntary sign-out (refresh 401) never clears owner-tagged device data (the location queue, the SOS outbox). Owner tagging already prevents uploads under another account.
19. **Reports and exports.** Each one reads inside a single repeatable-read, read-only transaction, and its KPIs come from the same rows (A15).
20. **Money and km.** Fares come from `lib/fare.ts` (C7), shared by booking, breakdown, receipts and exports. `distance_km` is the route distance the fare is based on; `travelled_km` is the measured distance (C8). Walk-ups have no breakdown (C9). E-jeep passengers are counted as places (C10).
21. **Scope checks.** Scope (municipal admin) is checked inside the transaction that locks the target row. Out of scope gives 404.
22. **Side effects after commit.** Push, SMS and email are sent only after commit, and only by the request that won the insert or transition.
23. **Account deletion.** Every new table that references a user states what account deletion does to it and is added to `account-deletion.ts`. Audit-like tables never use `ON DELETE CASCADE` (C17).
24. **Tests.** Each remaining task's Step 1 includes the pure tests named here for that task. Items marked "DB" go into `*.db.test.ts` files that skip themselves without `TEST_DATABASE_URL`.
25. **Legal versions.** Legal version checks use `stored < bundled`, and the server stores the greater of the two values (C13).

## Suggested plan wiring (for the controller)

- **New fix task before Task 16:** D1 (refresh grace and keeping the queue on forced sign-out), A18 (`runExclusive`), and C6 (`lib/manila-time.ts`, if it is wanted before Task 23).
- **Task 15 (in progress):** B4, B7 and B8.
- **Task 12:** create `driver-gates.ts` and `resolvePassengerGate` (B1, B9).
- **Task 24 is the heaviest:** A2, A3, A5, C1, C11, C12 and D2. It needs a ruling on C11 and C12.
- **Rulings needed:**
  - A8: an open SOS is reused at any age.
  - C1: sharing only from `accepted`.
  - C7: a rounding line, or folding rounding into Distance.
  - C11 and C12: queue behaviour.
  - C14: backdating factor sets only as a correction.
