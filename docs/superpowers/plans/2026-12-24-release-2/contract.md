# Release 2: THE CONTRACT

Binding for the server, driver, passenger and dashboard builders. If a design file disagrees with this file, **this file wins**. Order: owner words, `decisions.md` (as updated 2026-12-24), this file, design files.
Written from code at `fbc4daf` (branch `feat/release-2`). No build, test or phone check was run. **[PHONE]** = only a phone can prove it.

Short names: `api/` = `artifacts/api-server/src/`, `drv/` = `artifacts/driver/`, `mob/` = `artifacts/mobile/`, `dash/` = `artifacts/dashboard/src/`.
Design files: **ST** = design-server-trips, **SL** = design-server-lgu, **DC** = design-driver-ctrike, **DL** = design-driver-lgu, **PA** = design-passenger.

---

## 0. Ten rules for every builder

1. **Additive only.** No column, field, enum value, endpoint or CHECK is removed or renamed.
2. **Every new response field is OPTIONAL in OpenAPI**, even though the new server always sends it. `undefined` = old server. `null` = the server knows there is none. Never treat them the same.
3. New request fields are optional too. The old server strips unknown fields (plain `z.object`), so apps may always send them.
4. Test an error by HTTP status + `code`, never by its text. Every new error is `{ error: string, code: string, ... }`.
5. The app never works out a fare, a pickup distance or who may board. It shows what the server says.
6. All stored and sent road lines are Google encoding, **precision 5**. OSRM `polyline6` answers are re-encoded first (`encodePolyline(vertices, 5)`, `api/lib/road-match.ts:303`).
7. No outside call (OSRM, Google) inside a DB transaction or lock.
8. Never saved on a phone: live positions, waiting counts, offers, received photos.
9. Copy in section 7 is used word for word. No "pilot", "PIN", "expected fare", or "estimated" on a finished trip.
10. One owner per file (section 9). If you need a change in another lane's file, report it. Do not make it.

---

## 1. Rulings (what was in conflict, what is decided, why)

| # | Ruling | Reason |
|---|---|---|
| R1 | Trip names: `pickupLegKm`, `pickupLegApproximate`, `pickupLegSource`; `distanceKm` stays the trip leg. Not `pickupKm`, `tripKm`, `pickupKmApprox` (DC). `tripKm` exists only in the fare-estimate answer and the nearby query. | Old apps read `distanceKm`; one name per thing. |
| R2 | `fareConfirm`, `FARE_CONFIRM_PENDING`, `fare_change_declined`. Not `fareCheck`, `FARE_CHECK_PENDING`, `fare_not_accepted`. | ST and PA already agree. |
| R3 | `/start` before Arrived = 409 `NOT_ARRIVED`. The new server's `/start` answers 400 only for a bad id. | An app can then tell an old server (400 "Enter the … PIN") from a new one. |
| R4 | A photo is `kind:"text"` + `photo:{width,height}`. No new server kind. Type error = `PHOTO_TYPE_UNSUPPORTED`; removed = 404 `PHOTO_NOT_FOUND` (no 410). | Old apps then show the text, and no CHECK changes. |
| R5 | New `photosAllowed: true` on `GET /trips/:id/messages`. | Without it a new app cannot know that an old server has no photo route. |
| R6 | Offer push: `channelId:"ride-offers-v1"` + Expo `ttl` = seconds of the offer. `ttl` is a new field in `api/lib/push.ts`. | A late push must not ring. A phone without the channel uses the fallback channel, as offers do today (`BaseNotificationBuilder.kt:54-75`). |
| R7 | Offers last 30 s everywhere. | Commit fbc4daf; the 20 s in one drawing is older. |
| R8 | Hop body `{tapId, kind, reservationId?}`; answer = small object with `load`, not the manifest. Full = `FULL`, not `RUN_FULL`. | Weak signal: a small answer. One word for "no place" in all e-jeep calls. |
| R9 | **Undo lives on the phone only** (tap waits 5 s before it is sent). No hop-undo endpoint, no check-in `undo`, no undo columns. | Works with no signal, and removes the hardest race of SL 2.4. |
| R10 | "− 1 got off" is always one tap; the server picks who (4.6). DL's "Who got off?" question is dropped. A row in Details can name the person. | Approved drawing: one tap each. |
| R11 | `load: RunLoad` in manifest and hop answers, plus `carried`. | Phone and server must count the same way; "Trip finished · 23 passengers" needs a total. |
| R12 | New LGU app sends `keepBoarded:true`. "Arrived at …" stays as one slim button; `finish` is behind "End this trip" in Details. | Without `keepBoarded`, a booked rider would be taken off twice (arrival, then "− 1"). |
| R13 | Bookings are open on running trips through `/pickups` only. DL's line "booking closes at departure" is void; the old endpoint still closes then. | Approved drawing: "Pick me up here" on a running e-jeep. |
| R14 | Reservation fields are `pickup` / `dropoff` objects, `canCancel`, `boardedAt`, `noShowSource`. Not `pickupPoint`, `dropoffPoint`, `pickupLabel` (DL). | PA already reads these. |
| R15 | **One source for road lines: `GET /map/routes`, open to passenger AND driver.** Not in `operator/runs`, `/drivers/me/etrike-route` or `/public/service-map`. | Three copies of one line would drift. `/public/service-map` stays for the website and old apps. |
| R16 | **The e-jeep line is copied from the saved loop** by an admin button (4.8). Saving stops never calls OSRM and never replaces the line. OSRM rebuild is a second button. | `decisions.md` D6 update: the owner confirmed the road is the old saved loop. OSRM would pick its own fastest road. This replaces SL 2.2 "built on save". |
| R17 | A line works with stops that have no pin. Their place on the line is interpolated and marked `stopPinned:false`. | 4 stops have no pin; waiting for them would hide the feature for no reason. |
| R18 | The admin still taps "Yes, this is the road" once per direction. | The split at ASC is automatic and must be looked at once. |
| R19 | E-trike: `spotWaits` with `nextStopId`; `waitingCount` includes them, `spotWaitingCount` says how many. Not `waitingPoints` / `afterStopId`. | Old driver apps must still see the person at the next stop. |
| R20 | A shared passenger pin stays while the booking is `confirmed`, also after its stop was passed. | A booking can now be boarded after its stop. |
| R21 | `fareAmount` added to the pending-rating item. Default label in `api/lib/service-area.ts:34` → "Pudtol–Luna service area". | Passenger needs both; neither server design had them. |
| R22 | `FixedLoopError` gets an `extra` object, as `EtrikeError` has. | `nearest` must reach the app. |
| R23 | `OfflineMapSetupSheet` is removed in **both** driver builds. | It saves a map inside Google Maps, which MOVE's maps do not use. |
| R24 | `DriverMapHome` is built once, with LGU's four additions included. FAQ function is `driverFaq(variant, mode)`. | Avoids building the same file twice. |
| R25 | One migration, `0032_release2`. ST's 0033 is folded in. | One owner, one deploy step. |
| R26 | Offline map: this release saves route, stops and line only. No text may say a map was downloaded. | DL 7: Google's map cannot be downloaded. **The owner's standing wish is therefore only partly met; see 10.** |
| R27 | All driver work is ONE lane. | C-trike and LGU both edit `index.tsx`, `profile.tsx`, `_layout.tsx`, `usePushNotifications.ts`. |
| R28 | The LGU driver app must keep working on an old server, but hop counts then stay on the phone (6.1). | An old server has nowhere to store them. |
| R29 | Normal passenger cancel while the fare question is open is free too. | ST 2.4; a safety reason must still file its report. |
| R30 | Website FAQ (`artifacts/landing`) is not built here. | Not in the approved list; needs the owner's OK. |

---

## 2. Database: one migration, `0032_release2`

Made with `pnpm --filter @workspace/db generate`, then the trigger is added by hand. Journal `idx` 32; `when` must be greater than `1797945285438`. No backfill, no data change.

**`trips`**
| column | type |
|---|---|
| `pickup_leg_km`, `estimated_fare_amount`, `estimated_pickup_leg_km` | double precision null, each ≥ 0 |
| `pickup_leg_source` | text null, in (`osrm`,`straight_line`) |
| `fare_confirm_supported` | boolean not null default false |
| `fare_confirm_status` | text null, in (`pending`,`kept`,`declined`) |
| `fare_confirm_expires_at` | timestamptz null; CHECK: status and expiry both null or both set |

**`trip_offer_attempts`**: `pickup_leg_km`, `fare_amount` double precision null; `pickup_leg_source` text null; `closed_queue_entry_id` integer null → `trike_terminal_queue(id)` **ON DELETE SET NULL** (queue rows must stay deletable; four existing DB tests delete them without touching the attempts).

**`trip_messages`**: `photo_width`, `photo_height` integer null; CHECK both null or both 1..2048.
**`trip_message_photos`** (new): `message_id` bigint PK → `trip_messages(id)` ON DELETE CASCADE; `mime_type` text not null CHECK = `image/jpeg`; `bytes` bytea not null CHECK `octet_length` 1..614400; `created_at` timestamptz not null default now().

**`fixed_loop_services`**: `outbound_line`, `return_line` jsonb null:
```ts
type FixedLoopRoadLine = { polyline: string; lengthM: number; source: "saved_loop" | "osrm";
  sourceRouteId: number | null; builtAt: string; confirmedAt: string | null };
```
Stop positions along the line are **not** stored. They are worked out from the stop list each time (4.8), so a new pin needs no rebuild.

**`fixed_loop_reservations`**
| column | type |
|---|---|
| `pickup_kind` | text not null default `'stop'`, in (`stop`,`spot`) |
| `dropoff_kind` | text not null default `'stop'`, in (`stop`,`spot`,`tell_driver`) |
| `pickup_lat/lon`, `dropoff_lat/lon` | double precision null; set exactly when that kind is `spot`; always the point **on the line**, never the raw phone position |
| `pickup_measure_m` | double precision null |
| `boarded_at` | timestamptz null |
| `boarded_stop_index` | integer null |
| `no_show_source` | text null, in (`driver`,`run_end`) |

**`fixed_loop_taps`** (new): `id` serial PK; `run_id` → `fixed_loop_runs`; `tap_id` text, **unique (`run_id`,`tap_id`)**; `kind` in (`on`,`off`); `actor_id` uuid → `users`; `reservation_id` integer null; `place_type` text null; `place_number` integer null; `stop_index` integer not null; `created_at`. Plus a `guard_deleted_account_write('actor_id')` BEFORE INSERT trigger, as in 0031.

**`etrike_waits`**: `spot_lat`, `spot_lon` double precision null (both or neither); `spot_measure_m` double precision null.

Checked in code: no existing CHECK blocks `fare_change_declined` (`trips.cancel_reason_code` has none), and stages `accepted`/`arrived` are already allowed.

---

## 3. Trips API

### 3.1 Trip object (every answer with a trip; built only by `tripView`)
Existing fields stay. Added:
```
pickupLegKm: number|null           pickupLegSource: "osrm"|"straight_line"|null
pickupLegApproximate: boolean      estimatedFareAmount: number|null
estimatedPickupLegKm: number|null  // null = the estimate was for the trip only
offerPending: boolean
fareConfirm: null | { status: "pending"|"kept"|"declined", estimateFareAmount: number,
                      newFareAmount: number, expiresAt: string, secondsLeft: number }
pickupCode: null                   // always
```
`fare_confirm_supported`, `_status`, `_expires_at` are never sent raw. A stored `pending` whose time is over is shown as `kept`. No sweeper.

### 3.2 Who sees what

| Stored status | Passenger | Offered / assigned driver, admin | Share link |
|---|---|---|---|
| `requested` | `requested`, `offerPending:false`, estimate fare | – / admin: all | "Finding a driver" |
| `matched` | **`requested`, `offerPending:true`**; `driver`, `driverId`, `vehicleId`, `vehicleClass`, `matchedAt`, `offerExpiresAt`, `pickupLegKm`, `pickupLegSource` = null; `pickupLegApproximate:false`; `fareAmount` = estimate; **no position in the stream** | everything; `fareAmount` = this driver's offer fare | "Finding a driver", no driver |
| `accepted`, question open | driver, plate, position; `fareConfirm.pending` | same `fareConfirm`; cannot start | as today |
| `accepted`, `arrived`, `in_progress` | everything as today; fixed fare | everything | as today |
| `completed` | everything | everything | as today |
| `cancelled`, never accepted | driver fields null, **also in history** | everything | ended |
| `cancelled`, after accept | as today | as today | ended |

Accept, arrive and start answers go through `tripView` too: today they return the raw row, PIN included.

### 3.3 Endpoints

**`POST /trips/fare-estimate`**: request unchanged.
200 `{ route, fareAmount, tripKm: number, pickupLegKm: number|null, pickupLegApproximate: boolean, tripOnlyFareAmount: number }`. `fareAmount` covers both legs when a c-trike is online; `pickupLegKm:null` = nobody online. 503 as today when Google has no route.

**`POST /trips`**: + `shownFareAmount?: number 0..10000`, `shownPickupLegKm?: number 0..200 | null`, `canConfirmFare?: boolean`. Stored estimate = `shownFareAmount` when it is at least the trip-only fare, else the server's own. No new errors.
`estimated_pickup_leg_km` always belongs to the stored estimate: the shown fare was used → store `shownPickupLegKm` (`null` = the screen showed a trip-only fare; field missing → the server's own leg); the server's fare was used → the server's leg. Without this, a driver going on or off duty between the estimate and Book makes the fare question say a false sentence.

**`GET /drivers/nearby`**: + query `tripKm? 0..200`, `passengerCount? 1..15`. Each driver + `fareEstimate: null | { fareAmount, pickupLegKm, approximate }`.

**Offer** (server work): claim → position → OSRM quote (1.5 s limit; else straight line × 1.3, approximate) → `commitOffer` writes leg and fare on trip and attempt. No known position, or one older than 3 minutes (`DISPATCH_LOCATION_FRESH_MS`), = treated as busy: `getBestDriverLocations` returns a phone position of any age, and an old one would set a wrong fare. Decline or time-out puts the fare back to the estimate. Trips with `estimated_fare_amount` null (booked before the update) keep their fare and get no leg.

**`POST /trips/:id/accept`**: body unchanged, 200 `{trip}`. Opens the question when `canConfirmFare` was sent **and** `fareAmount > estimatedFareAmount + 10` (exactly +10 = no question). 30 s, database time. The fare never changes after this.

**`POST /trips/:id/fare-confirm`** (new, passenger): `{ decision: "keep"|"cancel" }`
| Case | Answer |
|---|---|
| keep, open | 200 `{trip, result:"kept"}` |
| keep, already kept or time over | 200, + `idempotentReplay:true` |
| cancel, open | 200 `{trip, result:"cancelled"}` |
| cancel, already declined | 200, + `idempotentReplay:true` |
| cancel, kept or time over | 409 `FARE_CONFIRM_CLOSED` |
| never asked, or trip changed | 409 `TRIP_CHANGED` |
| bad body / not the passenger / none | 400 / 403 / 404 |

Not behind `sensitiveActionLimiter` (one shared 10/min counter per user): a 429 here would cost the passenger the free cancel.

Cancel: `cancelReasonCode:"fare_change_declined"`, role passenger, counts against nobody, and the driver's terminal place is restored when possible (ST 2.4). The code is never accepted in a request body.

**`POST /trips/:id/start`** (driver): body optional, content ignored.
| Case | Answer |
|---|---|
| `arrived`, no open question | 200 `{trip}` |
| already `in_progress`, mine | 200 `{trip, idempotentReplay:true}` |
| question open (`accepted` or `arrived`) | 409 `FARE_CONFIRM_PENDING` + `remainingSeconds` |
| `accepted`, no open question | 409 `NOT_ARRIVED` |
| anything else | 409 `TRIP_CHANGED` |

OpenAPI: `requestBody.required:false`, `pickupCode` optional and deprecated. `PICKUP_PIN_*` is never sent again. The route keeps `sensitiveActionLimiter`, whose 429 has **no code**: the app shows "Try again in a minute." and never treats it as a locked code. The generated function still takes a `data` argument: apps pass `{}`.

**`POST /trips/:id/arrive`**: allowed while the question is open. Push: "Your driver has arrived" / "Look for {colour} {plate}, then get in." (no plate: "Check the plate and colour, then get in.").

**Receipts, earnings**: fare parts + `pickupDistance` (pesos, **part of** `distance`); trip rows and trip receipt + `pickupKm: number|null`. Receipt lines: "Base fare", "Driver to pickup", "Trip distance", ….
**Pending rating item**: + `fareAmount: number|null` (c-trike trips only).

**Tracking stream**: same events. While `matched` the passenger's stream has `status:"requested"` and no `location`. The first position comes right after accept is seen (up to 4 s).

### 3.4 Pushes
| Event | Title / body | Data |
|---|---|---|
| Offer (driver) | "New ride request" / "To pickup 1.4 km · Trip 2.0 km · ₱67" + new line + addresses. Approximate: "To pickup about 1.4 km" | `{type:"trip_offer", tripId, ttlMs}` + channel and ttl (R6) |
| Accepted | "Your driver accepted" / "Your driver is on the way. Fare ₱67." | `{type:"trip_status", tripId, status:"accepted"}` |
| Accepted, asked | "New fare ₱82" / "Your driver is farther away. Keep the ride or cancel for free within 30 seconds." | same data |
| Fare declined (driver) | "Ride cancelled" / "The passenger did not OK the new fare. This does not count against you." | as the cancel push today |
| Photo | chat title as today / "Sent a photo" | as chat today |

### 3.5 Chat photos
- `GET /trips/:id/messages` answer: + `photosAllowed: true`. Each message: + `photo: {width,height}|null`. A photo is `kind:"text"`, `body:"Sent a photo. Update the app to see it."`. **Apps test `photo` before `kind`** (bubble, preview, screen reader, unread text). Erased = `kind:"deleted"`, `photo:null`. Admin transcript: same `photo` field, never the bytes.
- `POST /trips/:id/messages/photo?clientMessageId=<uuid>`: raw JPEG, `Content-Type: image/jpeg`. 201 / 200 replay `{message, idempotentReplay}`.
  400 `PHOTO_INVALID` · 413 `PHOTO_TOO_LARGE` · 415 `PHOTO_TYPE_UNSUPPORTED` · 409 `CHAT_CLOSED` + `reason` · 429 `CHAT_PHOTO_LIMIT` (20 per sender per trip) · 429 `CHAT_RATE_LIMITED` / `CHAT_TRIP_LIMIT` · 400/403/404 as text.
  Server limits: 1 MB received, 600 KB stored after cleaning, longest side 2048.
- `GET /trips/:id/messages/:messageId/photo`: 200 `image/jpeg`, `private, no-store`; 404 `PHOTO_NOT_FOUND`.
- `GET /admin/trips/:id/messages/:messageId/photo`: province admins; one audit row `trip_chat.photo_viewed` per call, saved before the bytes go out.
- Phone (same in both apps): longest side/quality 1600/.7 → 1280/.6 → 1024/.5 → 800/.5; first at or under 300,000 bytes, else the last if at most 600,000, else refuse. Saved upright. At most 3 waiting per trip; one photo and one other message in flight; 60 s limit; shown with `cachePolicy="memory"`; own unsent file deleted on sent, discard, sign-out and after 24 h. `"photo"` is an outbox kind on the phone only; storage version stays 1. Upload with expo-file-system `uploadAsync`, not the generated function.

---

## 4. LGU API

### 4.1 Shapes
```
RunLoad     = { onBoard, seated, standing, booked, capacity: 29, placesFree, full: boolean, carried }
RoutePlace  = { kind: "stop"|"spot"|"tell_driver", lat|null, lon|null, label: string, segment|null }
FixedLoopReservation + pickup: RoutePlace, dropoff: RoutePlace, canCancel: boolean,
                       boardedAt: string|null, noShowSource: "driver"|"run_end"|null
FixedLoopRun         + pickupOpen: boolean, hasRoadLine: boolean
MapLine     = { polyline, lengthM, stopMeasuresM: number[], stopPinned: boolean[] }   // arrays match stops
```
- `onBoard` = places of boarded riders not yet off, counted as distinct **(reservation, type, number)** with an unreleased row in **any** segment. Not by number alone: with `keepBoarded` a rider past their drop-off holds no row for the later segments, so the same number can be given out again and one person would vanish from the count. `booked` = places of `confirmed` bookings. `placesFree` = max 0 of 29 − onBoard − the places that `confirmed` bookings hold in the current segment (the phone counts the same). `full` = `placesFree === 0`. `carried` = everyone who has been on board this run.
- `pickupName` / `dropoffName` (old apps) = `label`: stop name, "Between A and B", or "Anywhere (passenger tells the driver)".
- **Labels use pinned stops only**: the nearest pinned stop before and after. None before: "Before B". None after: "After A".

### 4.2 `GET /map/routes` (passenger, driver)
`private, max-age=300`, `ETag`, 304. Apps do not send `If-None-Match` themselves. May be saved on the phone.
```
{ version, hopRadiusM: 100, attribution: "© OpenStreetMap contributors",
  ejeep: null | { serviceId, name, unitLabel, directions: [{ direction: "to_asc"|"to_pudtol",
      stops: [{ key, name, lat|null, lon|null }], line: MapLine|null, noLineReason: "not_ready"|null }] },
  etrikeRoutes: [{ id, name, fare, municipality, stopsVersion,
      stops: [{ id, name, sequence, lat, lon, isEnd, directionLabel }], line: MapLine|null }] }
```
E-jeep lines only when confirmed. Never a vehicle, driver, plate or position. Admin roles use the admin endpoints.

### 4.3 `GET /map/live` (passenger only)
`no-store`, `readIntensiveLimiter` (60/min), built at most every 3 s. Shape as SL 2.7: `generatedAt`, `staleAfterSeconds: 180`, `ejeep`, `etrikes`, `ctrikes` (`{online, vehicles[]}`), `nextEjeepDeparture`, `unavailable[]`. `online === vehicles.length`. First name only; no photo, no full name.
`GET /map/live/c-trikes/{driverId}`: one c-trike with photo; 404 when no longer online.

### 4.4 `POST /fixed-loop/pickups` (passenger, 10/min)
```
{ runId, requestId 10..100, people: 1..10 = 1,
  pickup:  {kind:"spot",lat,lon} | {kind:"stop",index,key?},
  dropoff: {kind:"spot",lat,lon} | {kind:"stop",index,key?} | {kind:"tell_driver"} }
```
201 / 200 replay `{ reservation }`. The server picks the places. 409: `NO_ROAD_LINE`, `TOO_FAR_FROM_ROUTE` (+ `nearest {lat,lon,distanceM}`), `ALREADY_PASSED`, `WRONG_WAY`, `FULL`, `STOPS_CHANGED`, `PICKUP_CLOSED`, `ALREADY_BOOKED` (new code on the existing 409, which has none today).
- Open for runs `scheduled` (7 days), `boarding`, `on_route`.
- Spot in segment i → `pickup_index = i`; drop-off spot in segment j → `dropoff_index = j+1`; `tell_driver` → last. Drop-off at least 50 m after pickup.
- **On a running trip with unpinned stops** (R17): with a fix under 60 s old and within 100 m of the line, "passed" = more than 100 m behind the e-jeep, and nothing else. Without a fix: passed = before the last *pinned* stop at or before `currentStopIndex`. The saved `pickup_index` is never below `currentStopIndex`; when it is raised, `dropoff_index = max(j+1, pickup_index+1)`, because the table refuses a drop-off that is not after the pickup (a 500 otherwise). This stops an interpolated stop from refusing a good spot.
- **Pickup at a stop on a running trip**: `index > currentStopIndex`, else `ALREADY_PASSED`. With a fresh fix as above, a pinned stop more than 100 m behind the e-jeep is `ALREADY_PASSED` too. A drop-off stop at or before the pickup = `WRONG_WAY`.
- Apps send the point on the line, never the raw phone position.

`POST /fixed-loop/reservations` (old): unchanged, still closes at departure.
Cancel: allowed while `confirmed` on a scheduled, boarding or running trip.
`GET /fixed-loop/reservations?active=true`: `confirmed`/`boarded` on unfinished runs, soonest first. The old server ignores the parameter, so **the app also filters**.

### 4.5 Driver: check-in, control, manifest
- `POST /fixed-loop/reservations/{id}/check-in`: actions stay `board | no_show`. `board`: boarding or on route, from `confirmed` or `no_show`, any stop, same place number (SL 2.5). `no_show`: on route, any stop. A repeat = 200 with the ticket. No free place after a no-show: 409 `FULL`. From `no_show` when the passenger has another `confirmed`/`boarded` booking on this run: 409 `ALREADY_BOOKED` (the unique index would give a 500). Segments needed = from `currentStopIndex` to `max(dropoff_index, currentStopIndex+1)`, so someone boarded after their own drop-off still takes a place.
- `POST /fixed-loop/runs/{id}/control`: `next_stop` with `keepBoarded:true` is never blocked by unanswered bookings; without it (LGU vc11) it is a 409 "Confirm boarding or no-show for passengers at this stop before advancing." until every booking up to this stop is answered; + `keepBoarded?: boolean`; + `action:"finish"` (on route, from any stop; people aboard need `confirmAlighted:true`, else 409; repeat = 200). At the end `boarded` → `completed`, `confirmed` → `no_show` with `run_end`.
- `GET /fixed-loop/runs/{id}/manifest`: + `load`. `?view=driver` leaves out completed walk-ins.
- `GET …/passenger-locations`: pin rule R20.

### 4.6 `POST /fixed-loop/runs/{id}/hops` (the run's LGU driver, or admin; 120/min per user)
`{ tapId 10..100, kind:"on"|"off", reservationId? }` → 200 `{ tapId, kind, replayed, place:{type,number}|null, reservationId:int|null, load }`.
409 `RUN_NOT_ACTIVE`, `FULL`, `NOBODY_ON_BOARD`; 404 `RUN_NOT_FOUND`. Same `tapId` on the same run = same answer, fresh `load`. GPS is never looked at.
- On: first free seat to the end, then standing, then the longest free stretch (SL 2.4). A number still held by anyone aboard is never given, even when its rows have run out. The hop's reservation `request_id` is `hop:{runId}:{tapId}`, not `hop:{tapId}` (SL 2.4): (`booked_by_id`,`request_id`) is unique across all runs, `tapId` only within one.
- Off without `reservationId`: booked riders due (`dropoff_index <= current+1`), then hop-ons (standing first, then highest seat), then the rider with the nearest drop-off.

### 4.7 E-trike
- `POST /etrike/waits`: `{ routeId, clientRequestId, stopId }` **or** `{ routeId, clientRequestId, spot:{lat,lon,nextStopId?} }`; both or neither = 400. OpenAPI: only `routeId` and `clientRequestId` stay required. 409 `NO_ROAD_LINE`, `TOO_FAR_FROM_ROUTE` + `nearest`, `DIRECTION_NEEDED` + `options:[{nextStopId,directionLabel}]`, and today's codes.
- `EtrikeWait` + `spot:{lat,lon,label}|null`. Route-detail vehicle + `etaToMySpotSeconds:int|null`.
- `GET /drivers/me/etrike-route` assignment: + `stopsVersion:int`, `spotWaits:[{id,lat,lon,nextStopId,label}]`; each stop + `spotWaitingCount:int`. `waitingCount` still includes them. New app: people at the stop = `waitingCount − spotWaitingCount`. No name or photo.
- E-trike lines: Google, then OSRM, then none. A straight-line fallback is never sent as `line`.

### 4.8 E-jeep road line (admin; `requireRole("admin")`, `no-store`)
`GET /admin/fixed-loop/service` and the stops `PUT`: `service.roadLines: { outbound, return }`:
```
RoadLineView = { status: "none"|"needs_check"|"confirmed"|"does_not_fit", polyline|null, lengthM|null,
  source: "saved_loop"|"osrm"|null, builtAt|null, confirmedAt|null,
  missingStops: string[], farStops: [{name, distanceM}], stopsReady: boolean }   // stopsReady: OSRM rebuild possible
```
| Endpoint | Body | Answers |
|---|---|---|
| `POST …/service/road-line/from-saved-loop` | `{}` | 200 `{service}`; 409 `SAVED_LOOP_NOT_FOUND`; 409 `SAVED_LOOP_UNCLEAR` |
| `POST …/service/road-line/rebuild` | `{}` | 200 `{service}`; 409 `STOPS_NEED_PINS` (no direction has all pins); 503 `ROAD_SERVICE_UNAVAILABLE` |
| `POST …/service/road-line/confirm` | `{direction:"outbound"\|"return", builtAt}` | 200 `{service}`; 409 `LINE_CHANGED` |

**Finding the saved loop by content, never by id.**
1. A candidate is a `loop_routes` row with `service is null`, a polyline, and `distance_source IS DISTINCT FROM 'haversine_fallback'` (the column is null on old rows; a plain `<>` would silently skip them), whose ends are within 500 m of each other and which passes within 500 m of every pinned e-jeep stop.
2. The service's own link wins if it is a candidate: `fixed_loop_services.vehicle_id` → `loop_vehicles.route_id`.
3. Else exactly one candidate is used. None = `NOT_FOUND`; more than one = `UNCLEAR`.

**Splitting.** Find ASC (last outbound stop = first return stop; must have a pin, else `UNCLEAR`). Start = the point nearest the first outbound stop, or the loop's own start when that stop has no pin. Outbound = start → ASC; return = ASC → start. The pinned stops must come in order on their half. If not, reverse the loop once and try again; still not = `UNCLEAR`. Running it again gives the same polylines and then keeps `confirmedAt`.

**`lineForStops(line, stops)`** (pure): pins projected in order; an unpinned first stop = 0, an unpinned last stop = the end, others evenly between pinned neighbours. Returns null (`does_not_fit`) when a pin is over 500 m from the line or out of order. `farStops` warns over 100 m. A run uses the confirmed line of its direction with **its own** stops.

Audit: `fixed_loop.road_line_built` (source, route id, lengths), `fixed_loop.road_line_confirmed`. After build or confirm: `publishFixedLoopChange(serviceId, 0)`.

---

## 5. Polling and time limits

| Where | Interval |
|---|---|
| Driver: offers | 3 s (as today) |
| Driver: trip screen | 2 s while `fareConfirm` is pending, else 5 s |
| Driver: e-jeep manifest / runs | 5 s, 60 s with the live stream / 15 s |
| Driver: e-trike route | 10 s |
| Driver: `/map/routes` | at start, on signal back, every 6 h |
| Passenger: trip | 3 s in `requested`, `matched`, or question pending; 5 s in `accepted`, `arrived`, `in_progress` |
| Passenger: `/map/live` | 10 s, only while Home is in front; stale after 30 s without an answer → all vehicles removed |
| Passenger: active ride card | 15 s while visible |
| Passenger: fare estimate | 60 s while the screen is in front and nobody is typing |
| Passenger: tracking stream retry | 3, 6, 12, 15, 15… s; trip poll 10 s, or 5 s while the stream is down |
| Passenger: e-trike detail | 10 s (as today) |
| Tap list | 5 s undo; retry 2, 5, 10, then every 30 s; request limit 12 s |
| Navigation route retry | 30 s while visible and online; `Retry-After` wins |

Countdowns run on the device's own running clock from `secondsLeft` or the offer length, never from the phone's date.

---

## 6. Old and new together

### 6.1 New apps on an OLD server
Detection is per feature, from the answer itself. `/healthz` has no version, and one is not added. Each app keeps its fallbacks in **one file**: `drv/lib/old-server.ts` and `mob/lib/old-server.ts`, so they can be deleted later.

| Sign of an old server | App does |
|---|---|
| `POST /start` → **400** | C-trike driver opens a small sheet "Ask the passenger for the 4-digit code" and sends `{pickupCode}`. Handles `PICKUP_PIN_INCORRECT` (400, with `attemptsRemaining`) and `PICKUP_PIN_LOCKED` (429 **with that code**; a 429 without a code is the ordinary limiter). A 400 without a code after a code was sent = refetch the trip: the old server also says this when the trip is not `arrived`. Never shown on a new server (R3). |
| `trip.pickupCode` is not null | Passenger shows one small row "Code for your driver: 1234". The new server always sends null. |
| status `matched` reaches the passenger | Treated as `requested` + `offerPending`. Driver fields ignored. |
| `pickupLegKm === undefined` | Passenger: hide "Nearby c-trike to you" and its notes. Driver tiles: TO PICKUP "--", TRIP from `distanceKm`. |
| `fareConfirm === undefined` | No question, no wait. |
| `photosAllowed` not true | No camera or gallery buttons. |
| `/map/live` → 404 | Home: "none now" is NOT shown. No counts, no error banner; the three buttons open their screens. Not asked again for 10 min. |
| `/map/routes` → 404 | Lines and stops from `/public/service-map` (e-trike lines, stops without measures). No picking on the road. |
| `run.pickupOpen === undefined` | Hide "Pick me up here"; "Reserve a seat" works as today. |
| `canCancel === undefined` | Use `run.bookingOpen`. |
| `manifest.load === undefined` | LGU driver: count from the manifest. Hop taps stay on the phone, are **not posted**, are skipped so they do not hold back other taps, and go when the run ends. "Hopped on" for a booking only at its own stop. "Arrived" first opens an unanswered booking. "End this trip" hidden. A 409 on a repeated check-in → refetch; already boarded = done. |
| `spotWaits === undefined` | Empty list; `spotWaitingCount` = 0. |

**Known gap:** hop counts made on an old server never reach the reports. Deploy the server before, or on the day of, the LGU app.
Apps re-check on every answer, so features turn on by themselves after the deploy.

### 6.2 OLD apps on the new server
| Old app | Result |
|---|---|
| C-trike vc8, Start | Still asks for 4 digits; any 4 work. Tell drivers "type 0000 until you update". |
| vc8, question open | Start → 409, the server's sentence is shown. |
| vc8, offer / earnings | `fareAmount` is already the offer fare. `distance` pesos cover both legs, so lines still add up. |
| vc8, vc14, photo | Text: "Sent a photo. Update the app to see it." |
| Passenger vc14 | Sees "searching" while an offer is out; no PIN card; never asked about the fare, so the driver never waits; books e-jeep by stop as before; e-trike wait by stop. |
| LGU vc11 | Boards at the stop as before; `next_stop` is a 409 until every booking up to this stop is answered, as today, and then completes due riders; hop-ons look like walk-ins; e-trike spot waits count at the next stop. |
| Trip or run in progress at deploy | New fields null; nothing changes for it. |
| Old dashboard tab, website | Unchanged calls. |

**Release order: server → dashboard → apps.** Any other order still works, with the gap above.

---

## 7. Shared copy

"₱67" with no decimals when whole, else "₱67.50". Unknown = "--" on driver tiles, "—" for passengers.

| Moment | Words |
|---|---|
| Phone has no connection | "No signal". Action refused: "No signal. Try again when it's back." Banner: "No signal. Showing saved information." |
| Driver, question open | "Waiting for the passenger to OK the new fare" / "₱82 · This takes up to 30 seconds." |
| 409 `FARE_CONFIRM_PENDING` | "Waiting for the passenger to OK the new fare. Try again in a few seconds." |
| 409 `NOT_ARRIVED` | "Mark that you have arrived first." |
| 409 `TRIP_CHANGED` | "This trip already changed. Refresh and try again." |
| 409 `FARE_CONFIRM_CLOSED` | "Time ran out, so the ride was kept." |
| Fare declined, driver (push and app) | "The passenger did not OK the new fare. This does not count against you." |
| Fare declined, passenger | "You did not take the new fare." + "No charge" |
| Fare declined, dashboard | "New fare not accepted" |
| Start | "Passenger on board · Start trip" → "Start the trip?" / "Only start when your passenger is on board." / "Not yet" · "Start trip" |
| Finish | "Collect ₱67 cash" / "Take the cash, then tap below." / "Cash received, finish trip" / "Not yet" |
| Waiting (passenger) | "Waiting for a driver to accept…" / "We've sent your ride to a nearby c-trike." / "Cancel request" |
| Fare question (passenger) | "A driver accepted, but from farther away" / "Estimate ₱68" / "New fare ₱82" / "Keep ride · ₱82" / "Cancel, no charge" / "If you do nothing, your ride is kept. 24 s" |
| Same, when `estimatedPickupLegKm` is null | "Your estimate did not include the driver's distance to you. This driver is 3.2 km away." |
| Photo | "Send this photo?" / "Send photo" / "Retake" or "Choose another" / "Cancel". Moving: "Pull over to send a photo". |
| `PHOTO_INVALID` / `PHOTO_TOO_LARGE` / `PHOTO_TYPE_UNSUPPORTED` / `CHAT_PHOTO_LIMIT` | "This photo could not be read. Choose another photo." / "This photo is too big. Choose another photo." / "Only photos can be sent." / "You have sent the most photos for this trip." |
| `ALREADY_BOOKED` | Passenger: "You already have a place on this trip." Driver: "This passenger already has another place on this trip." |
| `NO_ROAD_LINE` | "Pick-up along the road is not ready yet. Choose a stop." |
| `TOO_FAR_FROM_ROUTE` | "We moved the dot onto the route. Check it." |
| `ALREADY_PASSED` | "The e-jeep has already passed there. Choose a spot ahead, or the next trip." |
| `WRONG_WAY` / `PICKUP_CLOSED` | "This trip goes the other way." / "This trip is closed. Choose another." |
| `FULL` | Passenger: "The e-jeep is full." + next departure. Driver: "No place left. 1 person was not counted." |
| `noShowSource:"run_end"` | "The trip ended before the driver marked you on board." |
| On the route | "On the route, between stops 3 and 4" only when both stops have pins; else "On the route". |
| LGU shift | "On duty / Off duty / Start duty / End duty". C-trike keeps "Online / Go online". |
| Hop buttons | "＋ 1 hopped on", "− 1 got off", "Undo", "Full" |
| Map credit | "© OpenStreetMap contributors", wherever our own line is drawn |

Screen-only copy: PA 2.3-2.10, DC 2.2-2.11, DL 2.1-2.9. FAQ answers must match: no PIN, hop on anywhere on the route, fare = driver → you → destination, 30 s = kept. "Choose a stop" is offered when the road button is not showing.

---

## 8. Races with one agreed answer
ST 4, SL 4 (minus every "undo" row), DC 4, DL 4 and PA 4 hold, with these on top:

| Case | Answer |
|---|---|
| Cancel at second 30, driver taps Start | Database time decides once. Never both. |
| Ring after the answer | Stops at the tap; a late start of the sound dismisses itself. |
| Offer push already ringing when the app opens | The app dismisses that push first, then starts its own ring for the time left. One ring, never two. Accept, decline and time-out stop both. |
| Driver goes on or off duty between estimate and Book | The stored estimate and its leg are the ones on the screen (3.3). |
| Tap killed inside 5 s | Already saved; it is sent on next open. |
| "Not here" by mistake | Undo within 5 s; later "Hopped on" from the Done list (server allows `no_show` → `board`). |
| Poll arrives while a tap is being sent | Show the manifest from send start + waiting taps, never count twice. |
| Admin sets a missing pin while trips run | Same line, new measures; booked trips keep their own stops. |
| Admin rebuilds by OSRM while passengers book | The new line is unconfirmed, so booking by road stops until "Yes". The card warns first. |
| Offer to a c-trike with no position | Skipped as busy; next one. |
| Account deleted | Photos go with the messages (kept while an incident is open); spot coordinates rounded to 2 decimals. |

---

## 9. Build plan

### 9.1 Lanes and files
| Lane | Owns | Never touches |
|---|---|---|
| server (S) | `lib/**`, `artifacts/api-server/**`, `scripts/**` | apps, dashboard |
| driver (D) | `artifacts/driver/**`, `pnpm-lock.yaml` | `lib/**`, mobile |
| passenger (P) | `artifacts/mobile/**` except `scripts/` and `plugins/` (shared with the driver build; nobody edits them) | `lib/**`, driver |
| dashboard (B) | `artifacts/dashboard/**` | all else |

- **Gate:** S01 → S02 → S03 (schema, spec, generated client) land first. Then S, D, P and B run side by side.
- **D01 runs alone**, right after the gate: it is the only task that runs `pnpm install`.
- Inside a lane tasks run strictly in order. If lanes share one working tree, commit with explicit paths, never `git add -A`.
- The chat outbox exists as a copy in each app. Each lane changes its own copy to 3.5; they are not merged.
- Every task: tests first, then the package's `test` and `typecheck`. DB tests need `TEST_DATABASE_URL` and skip without it: **a skipped DB test is not a pass; say so.**
- `api/lib/admin-scope.test.ts` runs every guard chain without a database: new routes do their DB checks in the handler.
- Tests named in the designs for removed things (undo endpoint, tap columns, line built on save, `coordsKey`, `lines` in `operator/runs`) are not written.

### 9.2 Server (in order)
| Id | Task | Files | Follow | Key checks | Gives |
|---|---|---|---|---|---|
| S01 | Schema and migration 0032 | `lib/db/src/schema/{trips,trip-chat,fixed-loop,etrike}.ts`, `lib/db/drizzle/0032_release2.sql` + meta, `api/lib/release2-schema.db.test.ts` | §2 | old-style inserts still work; photo dies with its message; same tap id twice refused; one half of a spot refused; deleted account cannot tap | columns |
| S02 | OpenAPI: trips and chat | `lib/api-spec/openapi.yaml`, `api/lib/release2-openapi.test.ts` | §3 | every new field optional; start body optional; `fare_change_declined` in no request enum; `shownPickupLegKm` present | |
| S03 | OpenAPI: LGU and map; codegen; shared helpers. **GATE** | same, `lib/api-zod/src/generated/**`, `lib/api-client-react/src/generated/**`, `lib/api-client-react/src/fixed-loop.ts` (+ `directionTown(direction)`: "Luna"/"Pudtol", `directionShort`: "Pudtol → ASC") | §4 | all packages typecheck unchanged; raw-JPEG body generates without DOM-type errors | types, hooks |
| S04 | `tripView` and D3 privacy | `api/lib/trip-view.ts`, `api/routes/trips.ts` | §3.1-3.2, ST T2 | body text of create, replay, list, detail, cancel at `matched` has no driver id, name or plate; code always null | `tripView`, `passengerAssignment` |
| S05 | Tracking stream | `api/routes/tracking.ts`, `api/lib/trip-share.test.ts` | ST 2.5, T3 | no location before accept; first position after it; admin unchanged | |
| S06 | Start without PIN; arrive push | `api/routes/trips.ts`, `api/lib/trip-safety.ts` | §3.3, ST T4 | every row of the start table; new server never answers 400 to a good id | |
| S07 | Pickup-leg quote and fare maths | `api/lib/pickup-leg.ts`, `api/lib/fare.ts` | ST 2.3, T5 | time-out → ×1.3; 1.5+2.0 km → ₱68 | `quotePickupLegs`, `chargedKm` |
| S08 | Estimate, booking, nearby, area label | `api/routes/trips.ts`, `api/routes/drivers.ts`, `api/lib/nearby-driver.ts`, `api/lib/service-area.ts` | §3.3, ST T6 | nobody online → null leg; shown fare stored **with the shown leg**, `null` kept as null; low shown fare ignored, then the server's leg | |
| S09 | Offer, release, accept, push | `api/lib/dispatch.ts`, `api/lib/push.ts`, `api/routes/trips.ts` | §3.3-3.4, ST T7 | second driver new fare; accept keeps it; exactly +10 not asked; old booking untouched; OSRM outside the lock; push has channel and ttl; a position over 3 min old = busy | |
| S10 | Fare question | `api/lib/{fare-confirm,trip-cancel,cancel-reasons,cancel-stats,terminal-queue-db}.ts`, `api/lib/reports/drivers.ts`, `api/routes/trips.ts` | §3.3, ST T8 | every table row; cancel vs start has one winner; counts for nobody | |
| S11 | Receipts, earnings, export, rating fare | `api/lib/{earnings,earnings-db,receipt,receipt-db,trip-export,trip-export-db}.ts`, `api/routes/passenger-ratings.ts` | ST T9, R21 | nothing in "Other"; old trips unchanged | |
| S12 | JPEG cleaning | `api/lib/jpeg-clean.ts` | ST 2.6, T10 | GPS gone from the bytes; progressive kept; renamed PNG refused | `cleanJpeg` |
| S13 | Photo send, read, delete | `api/lib/{chat-photo-db,chat-db,chat,rate-limit}.ts`, `api/routes/trip-chat.ts` | §3.5, ST T11 | too big = 413 not 500; one audit row per admin view; erase, 90 days, incident | |
| S14a | Saved loop, line maths, confirm, admin view | `api/lib/{road-line,fixed-loop-line-db,fixed-loop-stops-db,fixed-loop}.ts`, `api/routes/fixed-loop.ts` | **§4.8**; SL 2.2 only for `snapAhead`, `passesNear` | found with id 7 as well as 1; `distance_source` null accepted, straight-line loop refused; reversed loop fixed; two candidates → UNCLEAR; 4 unpinned stops still give a line; new pin keeps `confirmedAt`; saving stops makes no outside call; second run same result | `lineForRun` |
| S14b | OSRM rebuild | `api/lib/{osrm-line,fixed-loop-line-db}.ts`, `api/routes/fixed-loop.ts` | §4.8; SL 2.2 for `osrm-line` | no pins → 409; OSRM down → 503 and nothing changed; call is outside the transaction; result is unconfirmed, precision 5 | |
| S15 | Bookings by point | `api/lib/fixed-loop-pickups.ts`, `api/lib/fixed-loop.ts`, `api/routes/fixed-loop.ts` | §4.4, SL T4 | 99 m yes, 101 m no; unpinned-stop rule with and without a fix; labels skip unpinned stops; old endpoint still closes; raised pickup index never gives a 500; stop pickup at the current stop refused | |
| S16 | Boarding, control, finish, pin sharing | `api/lib/fixed-loop-boarding.ts`, `api/routes/fixed-loop.ts`, `api/lib/passenger-sharing.ts`, `scripts/fixed-loop-integration.mjs` | §4.5, SL T5 without undo | early and late boarding keep one number; `keepBoarded` on and off; finish from stop 2; board from `no_show`, also with a second booking (409) and after the drop-off stop | |
| S17 | Hops, load, driver view | `api/lib/fixed-loop-hops.ts`, `api/routes/fixed-loop.ts`, `api/lib/rate-limit.ts` | §4.6, SL T6 without undo | 30th = FULL; 10 at once = 10 places; replay; off order; `carried` = riders carried; same `tapId` on two runs = two riders; a rider past their drop-off plus a hop-on counts as 2 | `runLoad` |
| S18 | E-trike spots | `api/lib/{etrike,etrike-waits-db,etrike-position,etrike-routes-db,etrike-live}.ts`, `api/routes/etrike.ts` | §4.7, SL T7 | next stop, wrap, two directions; counts include spots | |
| S19 | `/map/routes` | `api/routes/map.ts`, `api/lib/map-routes.ts`, `api/routes/index.ts` | §4.2, SL T8 | driver 200, admin 403; unconfirmed hidden; no straight-line `line`; ETag changes on confirm | |
| S20 | `/map/live` | `api/lib/map-live.ts`, `api/lib/driver-eligibility.ts`, `api/routes/map.ts` | §4.3, SL T9 | counts = pins; no full name; one part down ≠ 500; driver 403 | |
| S21 | LGU receipts, reports, deletion | `api/lib/receipt-db.ts`, `api/routes/passenger-ratings.ts`, `api/lib/reports/ejeep-runs.ts`, `api/lib/account-deletion-erase.ts`, `api/routes/account-deletion.ts` | SL 2.9, T10 | "Between A and B"; 2 decimals after deletion | |

### 9.3 Driver (one lane, in order)
| Id | Task | Files (under `drv/`) | Follow | Key checks |
|---|---|---|---|---|
| D01 | Test script and packages (runs alone) | `package.json`, `pnpm-lock.yaml` | DC T0. Packages: `expo-image-picker ~17.0.11`, `expo-image-manipulator ~14.0.8` (same versions as `mob/`; photos are impossible without them), dev `tsx catalog:` | all 41 present tests run; failing ones listed before other work |
| D02 | Map look | `lib/map-style.ts`, `components/RouteMap.tsx`, `app/trip/[id]/navigate.tsx` | DC 2.9 | no "hybrid"; contrast |
| D03 | SOS | `lib/sos-core.ts`, `components/{SosButton,SosActionButton,SosScreen}.tsx` | DC 2.10 | a tap opens, never sends |
| D04 | Shared words, addresses, pill | `lib/{clean-address,home-pill,offline-errors}.ts`, `components/OfflineBanner.tsx`, `lib/chat-copy.ts`, `app/(tabs)/profile.tsx` | DC 2.12, §7 | plus codes gone; loading is not ₱0 |
| D05 | Map-first shell with LGU's four additions | `components/home/{DriverMapHome,OnlineButton}.tsx`, `hooks/useHomePosition.ts`, `lib/{home-position,home-layout}.ts` | DC 2.8 + DL 2.2 | no `Modal`; never asks permission; top offset for each banner |
| D06 | Old-server fallbacks | `lib/old-server.ts`, `components/trip/PickupCodeSheet.tsx` | §6.1 | each row of 6.1 for the driver; 400 → sheet, 409 → never; 429 without a code → never "locked" |
| D07 | Offer panel and decline | `lib/offer-view.ts`, `components/RideOfferPanel.tsx`, `app/trip/[id].tsx` | DC 2.2, names R1 | "about" when approximate; "--" on old server; "Keep this request" |
| D08 | Offer ring | `lib/{offer-ring-core,offer-ring}.ts`, `scripts/make-offer-ring.mjs`, `assets/sounds/offer_ring.wav`, `app.config.js`, `hooks/usePushNotifications.ts`, `app/trip/[id].tsx` | DC 2.7 | LGU never rings; stop before start leaves silence; a push already ringing is dismissed first (§8). **[PHONE]** if the sound does not stop on Accept, report it: the fallback `expo-audio` is a new package |
| D09 | Start, waiting card | `lib/trip-stage.ts`, `app/trip/[id].tsx`, `app/trip/[id]/navigate.tsx` | DC 2.3-2.4, names R2, §3.3 | pending hides navigate, arrive, start; `pickupCode` only in D06's files |
| D10 | Finish step | `components/FinishTripSheet.tsx`, `hooks/useFinishTrip.ts`, both trip screens | DC 2.4 | no "pilot", no "expected" |
| D11 | No Google Maps on trips | `components/{RouteNotLoadingCard,SharedLocationMap}.tsx`, `lib/navigation.ts`, `app/trip/[id].tsx`, `app/trip/[id]/{navigate,chat}.tsx` | DC 2.5 | `external-maps` only for LGU stop rows |
| D12 | C-trike Home | `hooks/useTrikeTerminal.ts`, `components/TrikeTerminalPanel.tsx`, `app/(tabs)/index.tsx` | DC 2.8 | `trike-home.test.ts` unchanged and green |
| D13 | Photo rules and outbox | `lib/{chat-photo-core,chat-core,chat-outbox-engine,chat-outbox,chat-copy,chat-driving}.ts` | §3.5, DC 2.6 | `photo` before `kind`; text passes a slow photo; old saved items load |
| D14 | Photo screens | `lib/chat-photo.ts`, `components/chat/*`, `app/trip/[id]/chat.tsx`, `app.config.js`, `app.json` | §3.5, DC 2.6 | no buttons unless `photosAllowed`; camera permission only in the trike build; READ_MEDIA_* blocked as in `mob/app.json` |
| D15 | Earnings lines | `lib/earnings-view.ts`, `components/EarningsParts.tsx` | §3.3 | "Driver to pickup" + "Trip distance" = `distance`; missing `pickupDistance` → one "Distance" line |
| D16 | FAQ, both lists | `lib/faq-content.ts`, `components/FaqList.tsx`, `app/faq.tsx`, `app/_layout.tsx`, `app/(tabs)/profile.tsx` | DC 2.11, DL 2.9 | no "PIN", "pilot", "Google Maps", "map downloaded" |
| D17 | LGU signal and duty words | `lib/{lgu-signal,shift-words}.ts`, `contexts/DriverStatusContext.tsx` | DL 2.1, 2.7 | paused is never "loading" or "nothing here" |
| D18 | Charging, not assigned, sheet removal | `app/(tabs)/{charging,profile,index}.tsx`, `lib/charging-view.ts`, `components/NotAssignedView.tsx`, delete `components/OfflineMapSetupSheet.tsx` | DL 2.7-2.9, R23 | saved list shows with no signal |
| D19 | Saved routes | `lib/{etrike-saved-route,driver-mode,query-persist-rules,map-routes}.ts`, `hooks/{useSavedEtrikeRoute,useMapRoutes}.ts`, `contexts/AuthContext.tsx`, `components/EtrikeRoutePanel.tsx`, `app/(tabs)/index.tsx` | DL 2.7; lines from `/map/routes` (R15), matched by route id + `stopsVersion`; persist `^/api/map/routes$` and `^/api/public/service-map$` | no counts saved; `/drivers/me/etrike-route` still not persisted |
| D20 | LGU map | `components/LguRouteMap.tsx`, `lib/{lgu-map,etrike-route-map}.ts` | DL 2.3 | unpinned stop breaks a dashed join, but a real line stays whole |
| D21 | E-trike home | `components/EtrikeRoutePanel.tsx`, `lib/etrike-route-view.ts`, `components/RouteMap.tsx` (stops mode out) | DL 2.6, names R19 | at-stop count = total − spots |
| D22 | Tap list core | `lib/run-taps-core.ts` | DL 2.4 with R8, R9, R11; projection from `load`, else from the manifest | every outcome row; old-server skip rule |
| D23 | Tap list storage and sender | `lib/run-taps.ts`, `hooks/useRunTaps.ts`, `contexts/AuthContext.tsx`, `lib/network.ts` | DL 2.4 | saved before shown; same id on retry; one sender |
| D24a | E-jeep home: bar and states | `components/FixedLoopOperatorPanel.tsx`, `components/ejeep/{EjeepBottomBar,UndoBar}.tsx`, `lib/ejeep-home.ts`, `app/(tabs)/index.tsx` | DL 2.5 with R10, R12, R13 | `keepBoarded` sent; one button per state; no `Alert` for refusals; the old details stay reachable until D24b |
| D24b | E-jeep details sheet and End this trip | `components/ejeep/EjeepSheet.tsx`, `components/FixedLoopOperatorPanel.tsx`, delete `components/FixedLoopPlacePicker.tsx` | DL 2.5 with R10, R12 | "End this trip" asks and flushes first; a row can say who got off |
| D25 | Booked passenger card | `components/ejeep/BookedPassengerCard.tsx`, `lib/booked-near.ts`, `components/FixedLoopOperatorPanel.tsx`, delete `components/PassengerPickupMap.tsx` | DL 2.5, fields R14 | 80 m; Later; 600 ms guard; "is here" only with a live pin |
| D26 | Phone pass, both builds **[PHONE]** | none | DC and DL phone notes | ring stops, silent mode, aeroplane mode, buttons above the bar, photo round trip; screenshots for the owner |

### 9.4 Passenger (in order)
| Id | Task | Files (under `mob/`) | Follow | Key checks |
|---|---|---|---|---|
| P01 | Light map base. **Stop: owner's phone, dark mode [PHONE]** | `components/map/AppMap.tsx`, `lib/{map-style,map-tokens}.ts` | PA 2.1, P1 | full style, contrast. Other tasks may go on; map screens are not called done before this passes |
| P02 | RouteMap on AppMap | `components/RouteMap.tsx`, `lib/{map-pins,map-arrows}.ts` | PA P2 | only AppMap imports react-native-maps |
| P03 | Route geometry | `lib/route-point.ts` | PA 2.2 with `stopPinned` | a stop without a pin no longer means "no line"; 99/101 m; out-and-back asks |
| P04 | Signed in offline; signal words | `contexts/AuthContext.tsx`, `lib/{session,offline-errors,chat-copy}.ts`, `components/OfflineBanner.tsx`, `app/(auth)/*` | PA 2.9 | network error keeps the session, 401 clears it |
| P05 | Positions never saved | `lib/{query-persist-rules,query-persist}.ts`, `app.json` (version 1.1.0) | PA 2.4 | key v2, v1 deleted; `/map/live` out, `/map/routes` in |
| P06 | Active ride card | `lib/active-ride.ts`, `hooks/useActiveRide.ts`, `components/ActiveRideCard.tsx`, `app/(tabs)/rides.tsx` | PA 2.3 | also filters on the phone (4.4) |
| P07a | Live map data and old-server fallbacks | `lib/{live-map,old-server}.ts`, `hooks/useLiveMap.ts` | PA 2.3, §5, §6.1 | stale → no vehicles, lines stay; 404 → no false "none now", not asked again for 10 min |
| P07b | Home map screen | `app/(tabs)/index.tsx`, delete `lib/{home-cards,service-choice}.ts` and `hooks/useServiceChoice.ts` with their tests | PA 2.3 | filters, counts, sheet, empty state with the next departure; active ride card shown |
| P08 | Home pop-ups | `components/home/*`, `lib/home-popup.ts` | PA 2.3 | no line → "Choose a stop"; "New driver" |
| P09 | FAQ and Profile order | `lib/faq.ts`, `app/faq.tsx`, `app/(tabs)/profile.tsx`, `app/_layout.tsx` | PA 2.10 | no "PIN"; search finds keywords |
| P10 | Place labels, typed place | `lib/{place-label,pickup-precision,rebook}.ts`, `components/OnDemandBookingScreen.tsx` | PA 2.5 | typing drops point and fare |
| P11 | Two-part estimate, pop-up price | `components/{OnDemandBookingScreen,CtrikeDriverPopup}.tsx`, `lib/{ctrike-view,fare-view}.ts` | PA 2.5, §3.3 | `shownFareAmount` and `shownPickupLegKm` = what the button shows. **Does not send `canConfirmFare`** (P13 does) |
| P12 | Trip screen | `app/trip/[id].tsx`, `lib/trip-view.ts`, `app/history.tsx`, `components/{RequiredRatingPrompt,ReceiptScreen}.tsx`, `lib/{old-server,cancel-reasons}.ts` | PA 2.6, §3.2 | no driver data while an offer is out; code row only from `old-server.ts` |
| P13 | Fare question | `components/{FareConfirmPrompt,OnDemandBookingScreen}.tsx`, `lib/{fare-confirm,passenger-gates}.ts`, `app/_layout.tsx` | PA 2.6, §3.3 | 409 `FARE_CONFIRM_CLOSED` = kept, 409 `TRIP_CHANGED` = refetch; trip-only sentence only when `estimatedPickupLegKm === null`; **turns on `canConfirmFare: true` in the booking call, last step of this task** |
| P14 | Tracking that recovers | `hooks/useTripTracking.ts`, `lib/tracking-retry.ts`, `app/trip/[id]/track.tsx` | PA 2.6 | retries after a thrown fetch; ended is final |
| P15 | Photo engine | `lib/{chat-core,chat-outbox-engine,chat-outbox,chat-copy,photo-shrink,chat-photo}.ts` | §3.5, PA 2.8 | as D13 |
| P16 | Photo screens | `app/trip/[id]/chat.tsx`, `components/ChatPhoto*.tsx`, `app.json` | §3.5, PA 2.8 | no buttons unless `photosAllowed`; new APK |
| P17 | Point picker | `components/RoutePointPicker.tsx`, `lib/route-point-copy.ts` | PA 2.7 | stop numbers only between pinned stops |
| P18 | E-jeep by point, running trip | `components/{FixedLoopBookingScreen,FixedLoopVehicleCard}.tsx`, `lib/ejeep-booking.ts` | PA 2.7, §4.4 | sends the point on the line; copy for each code; `directionTown` from S03 |
| P19 | Ticket and its map | `app/reservation/[id].tsx`, `app/reservation/[id]/track.tsx`, `components/PassengerLocationSharing.tsx`, `app/_layout.tsx` | PA 2.7 | `canCancel ?? bookingOpen`; `run_end` words; "Share my pickup location" is a button only from one hour before departure (U37; the server refuses it earlier, `api/lib/passenger-sharing.ts:31`) |
| P20 | E-trike screen | `app/etrike/[id].tsx`, `components/EtrikeWaitPanel.tsx`, `lib/{etrike-wait,etrike-route}.ts` | PA 2.7, §4.7 | `spot` or `stopId`, never both |
| P21 | Remaining words | `app/{report,account}.tsx`, small files | PA P21 | words test over the whole app |
| P22 | Phone pass **[PHONE]** | none | PA P22 | dark mode, no signal, tracking, photos, large text; screenshots for the owner |

### 9.5 Dashboard (in order)
| Id | Task | Files (under `dash/`) | Follow | Key checks |
|---|---|---|---|---|
| B01 | "Road line" card | `components/{ejeep-road-line-card,ejeep-stops-editor,route-map-picker}.tsx`, `lib/ejeep-road-line.ts` | 9.6 | each state; disabled with unsaved stops; no straight line when there is no polyline |
| B02 | Photo in transcript, labels, earnings | `components/{trip-chat-panel,driver-earnings-tab}.tsx`, `lib/{trip-chat,cancellation,driver-earnings}.ts` | ST 6, §3 | one click = one request, no auto-load or refetch; "New fare not accepted"; "Driver to pickup" |

### 9.6 Road line card (replaces SL 2.8 texts)
| State | Text | Buttons |
|---|---|---|
| `none` | "No road line yet. Passengers can still choose a stop." | **Use the saved loop road** · Build from stops (only when `stopsReady`) |
| `needs_check` | "Is this the road the e-jeep takes? Passengers can't pick a spot on the road until you confirm." | **Yes, this is the road** · Use the saved loop road |
| `confirmed` | "Confirmed {date}. {km} km. Passengers can be picked up anywhere on this line." | Build from stops (asks: "Passengers can't pick a spot until you check the new line. Build it?") |
| `does_not_fit` | "The stops no longer match this road. Check the pins, or make the line again." | Use the saved loop road |
| missing pins (note) | "No map pin yet: {names}. The line still works." | |
| far pins (note) | "{name}'s pin is {m} m from the road. Check the pin." | |
| `SAVED_LOOP_NOT_FOUND` / `SAVED_LOOP_UNCLEAR` | "The saved loop was not found." / one code, two reasons: "More than one saved loop passes the stops." or "The saved loop does not match the stops. Check the ASC pin." | |
| 503 | "The road service did not answer. Nothing was changed. Try again in a minute." | |

---

## 10. For the owner and the release (not build tasks)

1. **Before passengers see "Pick me up here":** after the deploy an admin opens E-jeep stops → "Use the saved loop road" → checks the map → "Yes, this is the road", for both directions. I did not look at the production loop, so its split is unproven until then.
2. **4 stop pins** (Pudtol Public Market, Dagupan Gym, Luna NHS, Tumog NHS). The owner asked us to find them first and save nothing until they agree. Until then labels skip those stops, and seats between them are shared out by an even guess.
3. **Offline map.** The standing wish "maps download automatically" is only partly met: route, stops and line work offline, streets do not. DL 7 option B (saved roads, no new package) needs a yes or no.
4. **"No answer = kept"** means a passenger with the app closed can pay the higher fare after one push and 30 s. A passenger on the **old app** is never asked at all: the fare can end above the estimate they saw, with only the "Fare ₱82" push. Get passengers onto the new app soon after the deploy.
5. **Small additions not in the drawings:** "Arrived at …" (e-jeep), "Full" (e-trike), "End this trip" in Details. Show them in the phone screenshots.
6. Office phone number for "Call the MOVE office": admins type it in the dashboard (Administration, Office phone) after the deploy. It is no longer a build setting.
7. The ring follows the phone's ring volume; a silent phone only vibrates.
8. Google down = nobody can book a c-trike, as today.
9. Check the production service-area label for the word "pilot".
10. Draft notes for the privacy text and store forms: chat photos (90 days, longer in backups), camera, live c-trike positions shown to passengers, pickup points. Approval is the owner's.
11. Website FAQ still has the old rules.
12. Tell C-trike drivers on the old app: "type 0000 at Start until you update".
13. Pushing, deploying and publishing each need the owner's OK.
14. **Own launcher icon per app** (finding D8) is not in the approved drawings and no task builds it.
15. **"− 1 got off" can end the wrong ticket.** The total is always right, but a booked rider who is due can be marked done while someone else stepped off. The driver can name the person in Details.

---

## 11. Review fixes (2026-12-24)

Checked against the code by reading only. No build, test, database or phone run.

1. **Estimate and its leg stay together** (3.3, S02, S08, P11): new optional `shownPickupLegKm`.
2. **`canConfirmFare` is switched on by P13**, which now owns the booking file for that step. P11 no longer sends it.
3. **Pickup position for the fare must be at most 3 minutes old** (3.3, S09).
4. **`/fare-confirm` is not behind the shared 10/min limiter** (3.3).
5. **`/start` 429 without a code is the ordinary limiter**, not a locked PIN; an old server's 400 without a code after a code was sent means refetch (3.3, 6.1, D06).
6. **`closed_queue_entry_id` ON DELETE SET NULL** (2).
7. **A raised pickup index also raises the drop-off index** (4.4, S15). It broke a table CHECK before.
8. **Rule for a pickup at a stop on a running trip** written down (4.4, S15).
9. **`onBoard` counts per reservation**, and a number held by someone aboard is never given again (4.1, 4.6, S17).
10. **Hop `request_id` includes the run id** (4.6, S17).
11. **Boarding from "Not here"**: second booking = 409 `ALREADY_BOOKED`, late boarding still takes a place (4.5, 7, S16).
12. **Saved loop search accepts a null `distance_source`** (4.8, S14a).
13. **One ring only** when a push is already ringing (8, D08).
14. **Tasks split:** S14 → S14a + S14b, D24 → D24a + D24b, P07 → P07a + P07b. Other ids are unchanged.
15. **Share-pickup button only when the server allows it** (P19, finding U37).
16. **Owner list:** old passenger app is never asked about the fare; launcher icons; wrong ticket ended by "− 1".
