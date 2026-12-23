# Release 2 design: SERVER, c-trike trips (D1, D2, D3, D5)

Paths are under `artifacts/api-server/src` unless written in full. "Old app" = Passenger vc14 and older, C-trike Driver vc8 and older.
Nothing here was run. Line numbers are from branch `feat/release-2` at fbc4daf.

---

## 1. How it works today

**PIN.** `POST /trips` stores a random `pickup_code` (`routes/trips.ts:311`). `POST /trips/:id/start` needs `{pickupCode: ^\d{4}$}`, checks it, and locks after 5 wrong tries (692-759, helpers in `lib/trip-safety.ts`). The arrive push tells the passenger to share the PIN (685). The old driver app refuses to send without 4 digits (`artifacts/driver/app/trip/[id].tsx:506-512`). The passenger card shows only when `trip.pickupCode` is set (`artifacts/mobile/app/trip/[id].tsx:493`).

**Fare.** `fare-estimate` (163-207) and `POST /trips` (212-379) price the Google road route pickup → drop-off only, with `estimateFare(km, passengers, policy)` (`lib/fare.ts`). The result is stored in `trips.fare_amount` / `trips.distance_km` and never changes. Both return 503 when Google has no route. That stays.

**Offer.** `offerTrip` (`lib/dispatch.ts:365`) walks targets in `offerToTargets` (324-357): Redis claim → vehicle → `commitOffer` (251-313, driver lock + `requested → matched`, inserts `trip_offer_attempts`) → push. Offers last 30 s. `rematchTrip` (488-550) puts the trip back to `requested`. The sweeper retries every 5 s.

**Accept.** One conditional UPDATE under the driver lock, which also closes the terminal queue entry (510-587).

**What the passenger sees while `matched`.** Everything: `GET /trips/:id` returns the driver object (only the phone is hidden, `getTripParticipants` 78-121), `GET /trips` and `POST /trips` return `driverId`/`vehicleId`, and the tracking stream sends the driver's position (`routes/tracking.ts:237-247`, poll 361-405). The old app then shows the driver card and "Track driver" (`mobile/app/trip/[id].tsx:276-278, 427`).
Share links are already safe: creation needs `accepted` or later (`lib/trip-share-db.ts`), and `publicTripView` maps `matched` to "Finding a driver" with no driver or vehicle (`lib/trip-share.ts:167-168, 215-216`). No trip goes back to `matched` after an accept.

**Fare readers.** `fareBreakdownCentavos` (`lib/earnings.ts:112`) rebuilds the parts from `distance_km` × policy. Anything it cannot explain becomes "Other". Used by earnings, receipts (`lib/receipt.ts:184`) and the trip export (`lib/trip-export.ts:191`).

**Chat.** Kinds `text | quick_reply | location | deleted` with DB CHECKs (`lib/db/src/schema/trip-chat.ts`). Send = one transaction with trip lock, replay, window, limits (`lib/chat-db.ts:212-310`). Erase: `eraseAccountChat` 665, `blankPendingChatMessages` 692. 90-day purge: `purgeExpiredTripChats` 714. Admin transcript 579, audited as `trip_chat.viewed`, province admins only. Typing lock while moving is in the driver app only; the server has none.
Old apps show an unknown kind as `body ?? ""` (`artifacts/driver/lib/chat-copy.ts:52-63`, same in mobile), so an unknown kind would be an empty bubble.

**Files.** The API container has no volume (`compose.production.yml`). `express.json` limit is 256 kb (`app.ts:85`). The central error handler turns every error, including "body too large", into 500 (`app.ts:96-111`). Installed for images: `image-size` 1.2.1 only.

---

## 2. Final design

### 2.1 One place that shapes a trip for a viewer: `lib/trip-view.ts` (new)

```ts
type TripViewer = "passenger" | "driver" | "admin";
tripView(trip: Trip, viewer: TripViewer, now?: Date): TripView
offerHidden(trip: Pick<Trip, "status" | "acceptedAt">): boolean
  // status "matched", or "cancelled" with acceptedAt null
passengerAssignment(trip): { status, driverId, vehicleId }   // for the tracking stream
```

`tripView` wraps `cancelFieldsForViewer`, always sets `pickupCode: null`, removes the raw `fareConfirm*` columns, and adds `fareConfirm`, `offerPending`, `pickupLegApproximate`. For viewer `passenger` with `offerHidden`:

| Field | Value sent |
|---|---|
| `status` | `requested` when `matched`; `cancelled` stays |
| `offerPending` | `true` only while `matched`; `false` in every other case |
| `driverId`, `vehicleId`, `vehicleClass`, `matchedAt`, `offerExpiresAt` | `null` |
| `pickupLegKm`, `pickupLegSource` | `null` |
| `fareAmount` | `estimatedFareAmount ?? fareAmount` |

Every handler that returns a trip uses it: create (201 and both replays, lines 232 and 344), list, detail, accept, decline, arrive, start, complete, cancel, force-close. In detail, `getTripParticipants` returns `driver: null` when viewer is passenger and `offerHidden`. This also closes an existing leak: accept, arrive and start return the raw row, including the PIN, to the driver today.

### 2.2 D1: no PIN

- `POST /trips/:id/start`: body optional, any content ignored (`pickupCode` or nothing). One UPDATE `arrived → in_progress` where `driver_id = me` and the fare question is not open (2.4).
- Responses: `200 {trip}`; `200 {trip, idempotentReplay: true}` when this driver's trip is already `in_progress`; `409 {error:"Waiting for the passenger to OK the new fare", code:"FARE_CONFIRM_PENDING", remainingSeconds}`; `409 {error:"This trip already changed — refresh", code:"TRIP_CHANGED"}`; `400` bad id. `PICKUP_PIN_*` codes are never sent again.
- `POST /trips` stores `pickup_code = null`. The column and the response field stay (always null), so a PIN card on an old passenger app disappears at once, also for rides already booked.
- Delete the three PIN helpers in `lib/trip-safety.ts` and `randomInt` in trips.ts. Keep `verifyDriverProximity`.
- Arrive push: title "Your driver has arrived", body "Check the plate and colour, then get in." With a known plate: "Look for {colour} {plate}, then get in."
- No-show cancel: unchanged.

### 2.3 D2: quoting the pickup leg, `lib/pickup-leg.ts` (new)

```ts
PICKUP_LEG_TIMEOUT_MS = 1_500; STRAIGHT_LINE_FACTOR = 1.3
type PickupLeg = { km: number; source: "osrm" | "straight_line" }     // km rounded to 3 decimals
quotePickupLegs(pickup: LatLon, from: {driverId, lat, lon}[], opts?: {osrmUrl?, fetchImpl?, skipOsrm?}): Promise<Map<string, PickupLeg>>
quoteNearestPickupLeg(pickup: LatLon, passengerCount: number, requested: RequestedClass): Promise<PickupLeg | null>
```

- One OSRM call for up to 20 drivers: `/table/v1/driving/{d1};…;{pickup}?sources=0;…&destinations=n&annotations=distance` through `fetchOsrmJson`. OSRM is v6.0.0 with MLD (`infra/osrm/compose.yml`).
- Straight line × 1.3 for a driver when: `OSRM_URL` unset, timeout, HTTP error, `code != "Ok"`, or a null distance. Never throws.
- `quoteNearestPickupLeg` = first of `findNearestCandidates(…, MATCH_RADIUS_KM, ∅, requested)`, position from `getBestDriverLocations`. This is the same order dispatch uses. No candidate, or a Redis error → `null` = "nobody online".
- Never called inside a transaction or lock.

`lib/fare.ts` additions: `chargedKm(trip: {distanceKm, pickupLegKm}) = (distanceKm ?? 0) + (pickupLegKm ?? 0)` and `FARE_ASK_OVER_PESOS = 10`. All fares and all breakdowns go through `chargedKm`, so the stored fare and the breakdown always match.

### 2.4 D2: endpoints

**`POST /trips/fare-estimate`** (request unchanged). `route` stays the trip route. Response:

```
{ route, fareAmount,            // now includes the pickup leg when known
  tripKm: number,               // = route.distanceKm
  pickupLegKm: number | null,   // null = no c-trike online
  pickupLegApproximate: boolean,
  tripOnlyFareAmount: number }  // fare without the pickup leg
```
The Google route and the pickup quote run in parallel.

**`POST /trips`**: two optional fields.
- `shownFareAmount: number (0..10000)`: the fare on the screen when the passenger tapped Book.
- `canConfirmFare: boolean` (default false): this app can answer the fare question.

The server quotes again and stores `estimated_fare_amount` = `shownFareAmount` when it is ≥ `tripOnlyFareAmount`, else its own estimate. So the +₱10 test compares with what the passenger really saw. `fare_amount` starts equal to the estimate. No extra error codes.

**Offer** (`offerToTargets`). Order becomes: claim → vehicle + position → `quotePickupLegs` (1 driver) → `commitOffer(tripId, target, vehicleId, quote)`. `commitOffer` writes `pickup_leg_km`, `pickup_leg_source`, `fare_amount` in the same UPDATE, and the same three values on the `trip_offer_attempts` row. Fare = `estimateFare(chargedKm, passengerCount, policy of trips.fare_policy_id, or LEGACY_DEFAULT_FARE_POLICY when null)`.
After the first OSRM failure in one `offerTrip` run, the rest of that run uses `skipOsrm`. A driver with no known position is treated as `driver_busy` (handed back, next one tried).
Offer push body: "To pickup 1.4 km · Trip 2.0 km · ₱67" + newline + today's address line.

**Release** (`rematchTrip`): also sets `pickup_leg_km = null`, `pickup_leg_source = null`, `fare_amount = coalesce(estimated_fare_amount, fare_amount)`.

**Accept**: the same UPDATE also sets, in SQL,
`fare_confirm_status = 'pending'`, `fare_confirm_expires_at = now() + 30 s` when `fare_confirm_supported and fare_amount > estimated_fare_amount + 10`. The fare itself is not touched. It also stores the closed queue entry id on the attempt (`closed_queue_entry_id`).
Passenger push: normal → "Your driver accepted" / "Your driver is on the way. Fare ₱67." Asked → "New fare ₱82" / "Your driver is farther away. Keep the ride or cancel for free within 30 seconds." Data stays `{type:"trip_status", tripId, status:"accepted"}`.

**`fareConfirm` on every trip view** (null when never asked):
```
{ status: "pending" | "kept" | "declined", estimateFareAmount, newFareAmount, expiresAt, secondsLeft }
```
Read-time rule: stored `pending` with `fare_confirm_expires_at <= now` is shown as `kept`. No sweeper.

**`POST /trips/:id/fare-confirm`** (passenger, new). Body `{decision: "keep" | "cancel"}`.

| Case | Answer |
|---|---|
| keep, pending | `200 {trip, result:"kept"}` |
| keep, already kept or time over | `200 {trip, result:"kept", idempotentReplay:true}` |
| cancel, pending | `200 {trip, result:"cancelled"}` |
| cancel, already declined by this passenger | `200 {trip, result:"cancelled", idempotentReplay:true}` |
| cancel, already kept or time over | `409 {code:"FARE_CONFIRM_CLOSED", error:"Time ran out, so the ride was kept."}` |
| never asked, or the trip ended or changed | `409 {code:"TRIP_CHANGED"}` |
| bad body or id / not the passenger / no trip | `400` / `403` / `404` |

`lib/fare-confirm.ts` (new): `confirmFare(tripId, userId, decision)`. Driver lock first, then one conditional UPDATE pinned to `fare_confirm_status='pending'`, `fare_confirm_expires_at > now()`, status in (`accepted`,`arrived`). Cancel writes `status=cancelled`, `cancelled_by_role='passenger'`, `cancel_reason_code='fare_change_declined'`, `cancel_stage` = old status, `fare_confirm_status='declined'`, then runs the exported `afterTripCancelled`. Driver notice: "The passenger did not take the new fare. This does not count against you."

**Normal cancel while the question is open.** `POST /trips/:id/cancel` by the passenger keeps its chosen reason (a safety concern must still file its report) and also sets `fare_confirm_status='declined'`, so it is free too.

**Counts against neither side.** `CancelStatsRow` gains `fareConfirmStatus`. Rows with `declined` are left out of accepted, passenger and driver counts in `lib/cancel-stats.ts` and in `lib/reports/drivers.ts:447-452`. `fare_change_declined` is a server-only code: new `FARE_CANCEL_REASON` in `lib/cancel-reasons.ts`, not in any request enum. Dashboard label: "New fare not accepted".

**Queue place.** `restoreQueueEntry(trx, tripId, driverId)` in `lib/terminal-queue-db.ts` reopens the entry closed at accept (same `joined_at`, so same place) when the driver has no open entry, is on shift, and the terminal is open. Otherwise it does nothing.

**`GET /drivers/nearby`** (pop-up). Two optional query fields: `tripKm` (0..200), `passengerCount` (1..15, default 1). With `tripKm`, each driver gets `fareEstimate: { fareAmount, pickupLegKm, approximate }`; without it `fareEstimate: null`. One OSRM table call for all listed drivers. Copy: "About ₱X to your pickup and trip".

**Receipts, earnings, export.** `BreakdownTrip` gains `pickupLegKm`. `distance` stays the peso amount for **both** legs, because old driver apps add up a fixed list of lines (`artifacts/driver/lib/earnings-view.ts:249`). New additive part `pickupDistance` = how much of `distance` is the pickup leg. New apps show "Driver to pickup" = `pickupDistance` and "Trip distance" = `distance - pickupDistance`. Trip rows gain `pickupKm`. The trip receipt gains `pickupKm`, and its lines become "Base fare", "Driver to pickup", "Trip distance", … (labels are free text, so old apps just print them). `trips.distance_km` stays the trip leg, so analytics, environment and reports do not change.

### 2.5 D3: tracking stream

In `routes/tracking.ts`, when the viewer is the trip's passenger, use `passengerAssignment()` at open and on each poll: while `matched`, driver and vehicle are null and status is `requested`. So no `location` event and no Redis subscription to the driver exist before accept. The poll select adds `acceptedAt`. After any driver change from null, send `getBestTripLocation` once right after `switchRedisSources`, so the map is not empty after accept. Admin and driver viewers: unchanged. Share links: no code change, tests only.

### 2.6 D5: chat photos

**Where they live.** In Postgres, own table, `bytea`. Reasons: the API has no disk volume; deletion is in the same transaction as the message; nothing is reachable by URL without the API. At 300 KB each, 1,000 photos a month is about 0.9 GB at the 90-day steady state.

**Message shape.** A photo is a `kind: "text"` message whose `body` is "Sent a photo. Update the app to see it." plus photo columns. No new kind and no changed CHECK, so old apps, an old dashboard and an old server after a rollback all still work. API views gain `photo: { width, height } | null`. **New apps must test `photo` before `kind`.** Erased or erase-pending for a participant → `kind:"deleted"`, `photo: null`.

**`POST /trips/:id/messages/photo?clientMessageId=<uuid>`**, raw body, `Content-Type: image/jpeg`.
- Order: `requireAuth` → `chatPhotoLimiter` (20 a minute per user) → participant check → `express.raw({type:"image/jpeg", limit:"1mb"})` in a wrapper that maps its own errors → clean → the same transaction as a text send.
- `201 {message, idempotentReplay:false}`, `200 {message, idempotentReplay:true}`.
- `400 PHOTO_INVALID` "This photo could not be read. Choose another photo." · `413 PHOTO_TOO_LARGE` "This photo is too big. Choose another photo." · `415 PHOTO_TYPE_UNSUPPORTED` "Only photos can be sent." · `409 CHAT_CLOSED` · `429 CHAT_PHOTO_LIMIT` "You have sent the most photos for this trip." · `429` existing chat rate codes · `400/403/404` as text send.
- Limits: 1 MB received, 600 KB stored, longest side 2048 px, 20 photos per sender per trip. Photos also count in the existing 20 a minute / 300 per trip.

**Cleaning**, `lib/jpeg-clean.ts` (new, no package): `cleanJpeg(input: Buffer): { ok: true, bytes, width, height } | { ok: false, code: "PHOTO_INVALID" | "PHOTO_TOO_LARGE" | "PHOTO_TYPE_UNSUPPORTED" }`.
Checks the real start bytes `FF D8 FF`, walks the segments, and copies only what a picture needs. Dropped: every APP0–APP15 except the ICC colour profile (APP2 `ICC_PROFILE`) and Adobe (APP14), all comments, and everything after the end marker. That removes EXIF, GPS, XMP, maker notes, thumbnails and hidden second images. It must handle progressive files (several scans, `FF 00`, `FF D0–D7`). No start-of-frame, no scan or no end marker → `PHOTO_INVALID`. Width and height are read again with `image-size` from the cleaned bytes. The turn-the-picture tag (EXIF orientation) goes too, so the phone must save the photo upright first.

**`GET /trips/:id/messages/:messageId/photo`** (participants). Same visibility as messages (`visibleTo`: a driver only their own assignment). `200 image/jpeg` with `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Disposition: inline`. `404 {code:"PHOTO_NOT_FOUND"}` when missing, erased or erase-pending.

**`GET /admin/trips/:id/messages/:messageId/photo`** (`requireRole("admin")` + `accessFor` = province scope, as the transcript). The audit row `trip_chat.photo_viewed {tripId, messageId}` commits before the bytes are sent. Works for erase-pending evidence. The transcript gains `photo: {width, height} | null` and never the bytes.

**Push**: "Sent a photo" (`chatPushContent`). Reporting a photo uses the existing report endpoint.

**Deletion.**
- 90-day purge: FK cascade from `trip_messages`.
- `eraseAccountChat` and `blankPendingChatMessages`: null `photo_width/height` where they set `kind='deleted'`, and delete the photo rows of those ids in the same statement (CTE). While an incident is open, the photo stays with the message.
- Daily run also deletes any photo whose message is `deleted` (safety net after a rollback).

### 2.7 Database (two additive migrations)

`0032_ctrike_fare_legs`
- `trips`: `pickup_leg_km double precision`, `pickup_leg_source text` CHECK in (`osrm`,`straight_line`), `estimated_fare_amount double precision`, `estimated_pickup_leg_km double precision`, `fare_confirm_supported boolean not null default false`, `fare_confirm_status text` CHECK in (`pending`,`kept`,`declined`), `fare_confirm_expires_at timestamptz`. CHECKs: numbers ≥ 0; status and expiry both null or both set.
- `trip_offer_attempts`: `pickup_leg_km double precision`, `pickup_leg_source text`, `fare_amount double precision`, `closed_queue_entry_id integer` → `trike_terminal_queue(id)`.

`0033_trip_chat_photos`
- `trip_messages`: `photo_width integer`, `photo_height integer`, CHECK both null or both 1..2048.
- `trip_message_photos`: `message_id bigint primary key` → `trip_messages(id) ON DELETE CASCADE`, `mime_type text not null` CHECK = `image/jpeg`, `bytes bytea not null` CHECK `octet_length(bytes) between 1 and 614400`, `created_at timestamptz not null default now()`.

Numbers 0032/0033 must be agreed with the other areas. No existing column or CHECK changes.

### 2.8 Screen copy that depends on this API

| Screen | Copy |
|---|---|
| Booking | "Nearby c-trike to you 1.5 km" / "Your trip 2.0 km" / "Fare estimate ₱68" / "Fixed when a driver accepts. It can change a little if a different driver takes the ride." |
| Booking, `pickupLegKm` null | "No c-trike is online now. The driver's distance to you is added when one accepts." |
| Any `…Approximate` true | "about" before the km |
| `requested`, `offerPending` true | "Waiting for a driver to accept…" / "We've sent your ride to a nearby c-trike." / "Cancel request" |
| `requested`, `offerPending` false | today's searching card |
| `fareConfirm` pending, passenger | "A driver accepted, but from farther away." / "Estimate ₱68" / "New fare ₱82" / "Keep ride · ₱82" / "Cancel, no charge" |
| `fareConfirm` pending, driver | "Waiting for the passenger to OK the new fare"; Start button off |
| Driver, arrived | "Passenger on board · Start trip" → "Start the trip?" |

---

## 3. Old apps, case by case

| Case | Result |
|---|---|
| Old driver app, start | Needs 4 digits typed in the app; any 4 digits work. See decision problem 1. |
| New driver app, old passenger app | Works. PIN card hidden because `pickupCode` is null. |
| Old passenger app, booking | `fareAmount` from the estimate already includes the pickup leg, so the price shown is the new kind of price. |
| Old passenger app, fare more than ₱10 up | `canConfirmFare` missing → never asked, driver never waits, fare fixed. The trip screen and the accept push show the new fare. |
| Old driver app, offer | `fareAmount` = fixed fare; `distanceKm` = trip km. The km to pickup shows only in the push. |
| Old driver app, passenger is being asked | Start gives 409 and the app shows "Waiting for the passenger to OK the new fare" (it shows the server's error text). |
| Old passenger app at `matched` | Gets `requested` and no driver: normal searching card, no driver card, no Track button (`canTrack` needs `driverId`). Cancel works: both stages share one reason list (`lib/cancel-reasons.ts:28`). |
| Old apps, photo message | Text bubble "Sent a photo. Update the app to see it." |
| Old driver app, earnings | Lines still add up; "Distance" covers both legs. |
| Trips booked before the update | `estimated_fare_amount` is null → `commitOffer` leaves the fare alone and stores no pickup leg. The passenger pays what they agreed to. |
| Old finished trips | `pickup_leg_km` null = 0, so breakdowns and receipts do not change. |

---

## 4. Edge cases and races

| Case | Behaviour |
|---|---|
| Passenger cancels while OSRM is being asked | `commitOffer` finds the trip changed; driver handed back. |
| OSRM slow for many drivers | Only the first call waits 1.5 s; the rest of that run uses the straight line. |
| OSRM fails between estimate and offer | Offer flagged approximate; the +₱10 question still protects the passenger. |
| Admin changes the fare policy mid-ride | The booked policy (`fare_policy_id`) is used for every offer. |
| Driver declines or time runs out | Fare returns to the estimate; next driver gets a new quote. The passenger sees no price move. |
| Fare is lower than the estimate | Fixed silently at the lower fare. |
| Exactly +₱10 | Not asked (must be more than 10). |
| Shown fare lower than the trip alone | Ignored; the server's own estimate is used. |
| Nobody online at booking, then a far driver accepts | Asked, if more than ₱10 above the trip-only fare. |
| Keep and time-out together | Both mean kept. |
| Cancel arrives after 30 s | 409 `FARE_CONFIRM_CLOSED`; the normal cancel is still there and counts as normal. |
| Cancel and Start together | Start is refused while pending; after 30 s the cancel is refused. Never both. |
| Driver taps Arrived while pending | Allowed; the question stays open. |
| Driver cancels while pending | Normal driver cancel, and it counts as today. |
| Admin cancels or force-closes while pending | Allowed; the question disappears with the trip. |
| Passenger double-taps Keep or Cancel | Same-answer replay, 200. |
| Driver double-taps Start, or the reply is lost | 200 `idempotentReplay`. |
| Queue: driver joined another line in the 30 s | The old place is not restored. |
| Trip cancelled while an offer was out | The passenger never learns who was offered it, also in history. Admin still does. |
| Stream open during accept | Next poll (4 s) sends status `accepted` and the first position. |
| Same photo sent twice (weak signal) | Same `clientMessageId` → one message. |
| Photo upload while the trip is being cancelled | Trip row lock decides: stored before, or 409 `CHAT_CLOSED`. |
| Photo sent, then the driver is replaced | Cannot happen: chat opens at accept and accepted trips are never re-offered. `visibleTo` still guards it. |
| Broken picture data inside a valid JPEG | Stored, shows as a broken picture. No decoder is installed; the app shows "Photo could not be loaded". |
| Database backups | Hold photos after the 90 days until the backup itself expires. For the privacy note. |

---

## 5. Build tasks, in order

DB tests need `TEST_DATABASE_URL`. OSRM in tests = a small local HTTP server with `process.env.OSRM_URL` pointed at it (read at call time).

**T1. Schema and API contract.**
Files: `lib/db/src/schema/trips.ts`, `trip-chat.ts`, migrations 0032 and 0033, `lib/api-spec/openapi.yaml`, codegen.
Tests: existing schema and OpenAPI tests still pass; new `lib/release2-schema.db.test.ts`: "photo row goes with its message", "fare_confirm status and expiry are set together", "old rows read with null legs".
Consumes: migration numbers. Produces: types for everyone.

**T2. `tripView`, D3 in the API.**
Files: `lib/trip-view.ts`, `routes/trips.ts` (all trip responses, `getTripParticipants`).
Tests: `lib/trip-view.test.ts`: "matched looks requested to the passenger" (no driver, vehicle, leg; estimate fare; `offerPending` true), "cancelled before accept hides the driver", "accepted shows everything", "driver and admin see the offer", "pickupCode is always null". `routes/trips-offer-privacy.db.test.ts`: body text of create, replay, list, detail and cancel for a matched trip never contains the driver's id, name or plate.
Consumes: T1. Produces: `tripView`, `passengerAssignment`.

**T3. D3 in the tracking stream.**
Files: `routes/tracking.ts`; tests in new `routes/tracking.db.test.ts`, plus cases in `lib/trip-share.test.ts`.
Tests: "no location before accept", "status is requested while matched", "first position arrives after accept", "admin still sees the offered driver", "share view at matched has no driver or vehicle".
Consumes: T2.

**T4. D1 start without a PIN.**
Files: `routes/trips.ts`, `lib/trip-safety.ts`.
Tests: `routes/trip-start.db.test.ts`: "starts with no body", "ignores a wrong pickupCode", "second tap is a replay", "another driver gets 409", "new trips have no code", "no-show still works" (existing `trip-cancel.db.test.ts` unchanged).
Consumes: T2.

**T5. Pickup-leg quotes and fare maths.**
Files: `lib/pickup-leg.ts`, `lib/fare.ts`.
Tests: `lib/pickup-leg.test.ts`: "uses OSRM table distance", "timeout falls back to 1.3 × straight line", "null cell falls back for that driver only", "no OSRM_URL makes no request". `lib/fare.test.ts`: 1.5 + 2.0 → 68; 0.3 + 0.3 → 45; 3.0 + 5.0 → 104.
Produces: `quotePickupLegs`, `quoteNearestPickupLeg`, `chargedKm` (also for the live-map area).

**T6. Estimate, booking, nearby.**
Files: `routes/trips.ts`, `routes/drivers.ts`, `lib/nearby-driver.ts`.
Tests: `routes/fare-estimate.db.test.ts`: "adds the nearest c-trike", "nobody online gives null and trip-only fare", "books with the shown fare", "ignores a shown fare below the trip fare", "nearby gives a fare only with tripKm".
Consumes: T5.

**T7. Offer, release, accept with a stored fare.**
Files: `lib/dispatch.ts`, `routes/trips.ts` accept, push copy.
Tests in `lib/dispatch.db.test.ts`: "offer stores leg and fare on trip and attempt", "second driver gets a new fare", "release restores the estimate", "accept keeps the offered fare", "trip booked before the update keeps its fare", "OSRM is never called inside a transaction" (the fake server checks that the trip row can be locked during the call), "more than 10 up asks, exactly 10 does not", "old passenger app is never asked".
Consumes: T5, T6.

**T8. Fare question.**
Files: `lib/fare-confirm.ts`, `lib/trip-cancel.ts`, `lib/cancel-reasons.ts`, `lib/cancel-stats.ts`, `lib/reports/drivers.ts`, `lib/terminal-queue-db.ts`, `routes/trips.ts`.
Tests: `lib/fare-confirm.db.test.ts`: every row of the table in 2.4, "start is refused while pending and works after 30 s", "cancel vs start race has one winner", "queue place comes back", "safety concern while pending files its report and is free". `cancel-stats.test.ts` and `reports` tests: "declined fare counts for nobody".
Consumes: T7.

**T9. Receipts, earnings, export.**
Files: `lib/earnings.ts`, `earnings-db.ts`, `receipt.ts`, `receipt-db.ts`, `trip-export.ts`, `trip-export-db.ts`.
Tests: "parts add up with a pickup leg and nothing in Other", "distance includes pickupDistance", "old trips unchanged", "receipt shows Driver to pickup".
Consumes: T5.

**T10. JPEG cleaning.**
Files: `lib/jpeg-clean.ts`. Test images are built in the test.
Tests: "GPS EXIF, XMP and comments are gone" (search the output bytes), "colour profile is kept", "progressive file survives", "bytes after the end are dropped", "PNG, HEIC and a renamed file are refused", "cut-off file is refused", "over 2048 px is refused".

**T11. Photo send, read, delete.**
Files: `lib/chat-photo-db.ts` (new), `lib/chat-db.ts` (share the send transaction, view, erase, blank, daily run), `lib/chat.ts` (push text), `routes/trip-chat.ts`, `lib/rate-limit.ts`.
Tests: `lib/chat-photo.db.test.ts`: "stranger and other driver get 403", "retry stores one photo", "too big is 413, not 500", "wrong type is 415", "21st photo is 429", "closed chat is 409", "every admin view writes one audit row", "municipal admin is refused", "account deletion removes the photo", "open incident keeps it, then resolving deletes it", "90-day purge removes it", "view for old apps is text".
Consumes: T1, T10.

---

## 6. Open conflicts with other areas

**Decision problems**
1. *No PIN + old driver app.* vc8 will not send Start without 4 digits, and the passenger no longer has any. Smallest change: install the new C-trike Driver app before or on the day the server goes live. Until then tell drivers "type any 4 numbers".
2. *"No answer = kept" and a passenger with the app closed.* They get one push and 30 seconds, then pay the higher fare. Built as decided; the owner should know.
3. *Google outage.* The trip leg still needs Google, so booking still stops with 503 when Google is down. OSRM only covers the pickup leg. Not changed, because D2 does not ask for it.
4. *Nearest is not always first.* Inside a terminal the first offer goes to the head of the queue, not the nearest driver. The estimate uses the nearest, as decided. The gap is at most the terminal radius.

**Needed from others**
- Migrations: agree on 0032 and 0033. One owner for `openapi.yaml` and codegen; T1 lands first.
- Passenger app: send `shownFareAmount` and `canConfirmFare: true` only once the fare question screen exists; read `offerPending`; handle `photo` before `kind`; poll every 2–3 s while `offerPending` or `fareConfirm` is pending.
- Driver app: read `pickupLegKm` and `fareConfirm`; start with no body; poll every 2–3 s while pending. Needs `expo-image-picker` and `expo-image-manipulator` (already in the passenger app, not in the driver app).
- Both apps: photo saved upright, JPEG, longest side about 1280 px, about 300 KB; upload raw bytes; never keep photos on the phone disk (memory cache only); send the token as a header.
- Live map (D7): reuse `quotePickupLegs`; if it replaces `/drivers/nearby`, carry `fareEstimate` over.
- Dashboard: "View photo" per message, one click = one fetch = one audit row, no auto-load or refetch; label for `fare_change_declined`; earnings line "Driver to pickup".
- FAQ and legal draft: new fare rule, no PIN, photos kept 90 days, seen by MOVE staff when needed, may stay longer in backups.
