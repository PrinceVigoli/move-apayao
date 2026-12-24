# Design: MOVE C-trike Driver (D1, D2, D4, D5, D9, D10) and the shared driver-app parts

Paths are relative to `artifacts/driver/` unless they start with `api-server/`, `lib/api-spec/` or `lib/db/`.
Read at commit fbc4daf. Nothing was run: no build, no typecheck, no test, no phone check. Points marked **[phone]** rest on library
source or Android behaviour and need a check on a real phone.
No other area's design file existed when this was written. Every field that another area owns is marked **PROPOSED**.

---

## 1. How it works today

**Offers**
- Trip status `matched` is an offer to this driver. `components/RideOfferWatcher.tsx` polls every 3 s and opens `/trip/<id>` once per trip (`lib/ride-offer.ts` `OfferAutoOpen`).
- Both offer modes last 30 s (`api-server/src/lib/dispatch.ts` `OFFER_TTL_MS`, `TERMINAL_OFFER_TTL_MS`). The countdown uses `offerExpiresAt − matchedAt`, so the length is the server's.
- The offer screen only vibrates (`app/trip/[id].tsx:252-257`). The offer push shows no banner and no sound in the foreground (`hooks/usePushNotifications.ts` handler).
- The offer push carries **no `channelId`** (`api-server/src/lib/dispatch.ts`, `offerToTargets`), while chat and SOS pushes send `"rides"`. expo-notifications puts a push without a channel on its fallback channel (`BaseNotificationBuilder.kt:54-75`), so a background offer does not use the app's own "Ride offers" channel.
- Decline is a native Alert with three reasons and no way back (`[id].tsx:459-492`).
- Tiles on the offer: Distance (`distanceKm`), "Est. fare" (`fareAmount`), Payment (`[id].tsx:800-823`).

**PIN**
- App: `pickupCode` state `[id].tsx:137`, 4-digit check `:506`, body `:510`, card `:940-957`. The navigation banner also names it (`navigate.tsx:684`).
- Server: `POST /trips/:id/start` needs `{pickupCode: /^\d{4}$/}` and locks after 5 wrong tries (`api-server/src/routes/trips.ts`).

**Google Maps** (`lib/external-maps.ts`)
- C-trike trip panel button `[id].tsx:908-930`; navigation fallback card `navigate.tsx:861-878` (`openGoogleMaps` :722); chat: a passenger's shared location, "Tap to navigate here" (`chat.tsx:109`, `:502`).
- The LGU stop rows `[id].tsx:754-797` are behind `!IN_APP_NAVIGATION` and stay.
- `components/OfflineMapSetupSheet.tsx` tells drivers to save a map in the Google Maps app. It opens by itself on Home and from Profile.

**Chat**
- `app/trip/[id]/chat.tsx`, outbox `lib/chat-outbox-engine.ts` + `lib/chat-core.ts` (copied from the passenger app). One send at a time across all trips (`inFlight`). `movingLocked` comes from `hooks/useTypingLock.ts`: locked above 10 km/h, only in `accepted` / `in_progress`.
- For an unknown `kind`, `messageText` returns `body ?? ""` (`lib/chat-copy.ts:53`).
- The LGU build has no chat (`usePushNotifications.ts` `openChat`; `chatPushTarget` returns `ignore`).

**Home**
- `app/(tabs)/index.tsx` `OnDemandDriveScreen`: a ScrollView with stat tiles, online switch, `TrikeTerminalPanel`, a 240 dp map card and a vehicle card. Earnings show ₱0 while unknown (`:316`).
- `DriverStatusContext.location` is null until the driver is online or has active work.

**Map**: `components/RouteMap.tsx:205` `mapType="hybrid"`, 4 px green line (:273), green drop-off pin (:303), white vehicle icon on lime (:320).

**SOS**: a tap does nothing; an early release only speaks to screen readers (`SosButton.tsx` `dispatch`). `SosScreen.tsx` has a pale background but uses the dark theme's `outline` and `ghost` buttons, so their text is nearly invisible.

**Tests**: 41 `lib/*.test.ts` files exist, but `package.json` has no `test` script, so `pnpm -r --if-present run test` (CI) skips them all.

---

## 2. Final design

### 2.1 API fields this app reads

Added to `Trip` in `GET /trips/:id`, `GET /trips` and the action responses. All nullable. **PROPOSED; owned by the fare/dispatch area.**

| Field | Type | Meaning for this app |
|---|---|---|
| `pickupKm` | number \| null | Offered driver's road km to the pickup, stored at offer time |
| `tripKm` | number \| null | Pickup to drop-off km |
| `pickupKmApprox` | boolean \| null | True when straight line × 1.3 was used |
| `fareAmount` | number \| null (exists) | While `matched`: this driver's offer fare. From accept on: the fixed fare |
| `fareCheck` | `{status: "waiting" \| "kept", expiresAt: string} \| null` | Worked out by the server at read time with DB time. Never `waiting` past `expiresAt` |

- `trip.status` stays `accepted` while the passenger decides. **No new trip status**, because old apps switch on it.
- New `cancelReasonCode` value `fare_not_accepted` (cancelled by the passenger, free). `cancelReasonLabel` for the driver: "The passenger did not OK the new fare."

**Endpoints as this app uses them**

| Call | Change |
|---|---|
| `POST /trips/:id/accept` | Body unchanged. 200 `{trip}`, `trip.fareCheck` may be `waiting`. 400 "Trip not available to accept" unchanged |
| `POST /trips/:id/start` | Body optional; `pickupCode` ignored. 200 `{trip}`. **409** `{error: "Waiting for the passenger to OK the new fare. Try again in a few seconds.", code: "FARE_CHECK_PENDING"}`. 400 `{error: "Mark that you have arrived first."}` when the trip is not `arrived` (today this says "Pickup PIN is incorrect") |
| `POST /trips/:id/arrive` | Unchanged; allowed during the wait |
| `POST /trips/:id/complete` | Unchanged |
| `POST /trips/:id/messages/photo` | New, see 2.6 |
| `GET /trips/:id/messages/:messageId/photo` | New, see 2.6 |

`StartTripBody` in `lib/api-spec/openapi.yaml`: `pickupCode` becomes optional and deprecated, and `requestBody.required: false`. This app sends `data: {}`.

### 2.2 Offer screen (D2, D10)

`app/trip/[id].tsx` gets too large, so the matched stage moves to `components/RideOfferPanel.tsx`. The effects (`wasOffer`, `offerEnded`, accept/decline refs) stay in the screen.

```ts
interface RideOfferPanelProps {
  trip: Trip;
  secondsLeft: number;
  canAccept: boolean;          // offerFresh
  accepting: boolean;
  declining: boolean;
  onAccept: () => void;
  onDecline: (reason: "too_far" | "vehicle_issue" | "other") => void;
}
```

Copy, top to bottom: "New ride request" + timer. Card PICKUP / DROP-OFF (addresses through `cleanAddress`). Three tiles. "Cash · 1 passenger". "Accept ride". "Decline".

Pure rules in new `lib/offer-view.ts`:

```ts
offerTiles(trip): { toPickup: string; trip: string; fare: string; a11y: string }
//  pickupKm 1.4 -> "1.4 km"; approx -> "about 1.4 km"; null -> "--"
//  trip: tripKm ?? distanceKm;  fare: "₱67", or "₱67.50" when not whole; null -> "--"
fareCheckState(trip): "none" | "waiting"
fareCheckPollMs(trip): 2000 | 5000     // 2 s while waiting
```

- The app never works out a fare or a distance itself.
- **Decline** is a `BottomSheet` titled "Why are you declining?": "Too far", "Vehicle issue", "Other", and "Keep this request". Tapping outside or Back also keeps it. The countdown stays visible in the sheet; the ring keeps going until a reason is chosen.
- The Home offer card uses `offerTiles` too, so both places show the same numbers.

### 2.3 Waiting for the passenger's OK (D2)

Shown when `sessionTrip.fareCheck?.status === "waiting"` (rule 16):

> **Waiting for the passenger to OK the new fare**
> ₱82 · This takes up to 30 seconds.

- A spinner, with no second countdown (the phone clock may be wrong).
- "Navigate to pickup", "I've arrived at pickup" and "Passenger on board · Start trip" are hidden. Chat, phone, Cancel trip and SOS stay.
- The trip query polls every 2 s. The card goes away when the server stops saying `waiting`; the app never ends the wait by itself.
- Passenger cancelled: Alert "Ride cancelled" / "The passenger did not OK the new fare. This does not count against you.", then Home. The driver is available again.
- `/navigate` opened by a resume marker during the wait shows the same text in its banner and offers no arrive or start action.

### 2.4 Trip panel, start and finish (D1, D4, D10)

One pinned main button per stage (above the navigation bar), everything else in the scroll area. New pure `lib/trip-stage.ts`:

```ts
tripMainAction(i: { status: TripStatus; fareWaiting: boolean; nearPickup: boolean; nearDropoff: boolean }):
  "accept" | "wait_fare" | "navigate_pickup" | "arrive" | "start" | "navigate_dropoff" | "complete" | "none"
```

| Stage | Main button | Second button |
|---|---|---|
| accepted, far | Navigate to pickup | I've arrived at pickup |
| accepted, within the existing nudge distance | I've arrived at pickup | Navigate to pickup |
| arrived | Passenger on board · Start trip | Passenger not here? Cancel – no-show |
| in_progress, far | Navigate to drop-off | Finish trip |
| in_progress, near | Finish trip | Navigate to drop-off |

- **Start**: Alert "Start the trip?" / "Only start when your passenger is on board." / "Not yet" · "Start trip". Single flight. On success the drop-off navigation opens as today (`wasNavigationUsed`).
- `FARE_CHECK_PENDING` from start: refetch and show the waiting card, no error alert.
- Banner when arrived: "You're at the pickup / Wait for your passenger". `navigate.tsx:684` becomes "You're at the pickup. Wait for your passenger."
- No-show rules are unchanged (5 min, 150 m, server decides).
- **Finish**, the same step on the trip and navigation screens. New `components/FinishTripSheet.tsx`:

```ts
interface FinishTripSheetProps { visible: boolean; fareAmount: number | null; busy: boolean;
  error: string | null; onConfirm: () => void; onClose: () => void }
```

  "Collect ₱67 cash" / "Take the cash, then tap below." / **"Cash received, finish trip"** / "Not yet". Null fare: "Collect the cash fare".
  On success both screens go through one helper, `hooks/useFinishTrip.ts`, which invalidates the trip, the trips list, `getGetEarningsQueryKey()` and `getGetMyEarningsQueryKey()`; the rating sheet follows. The "expected cash fare … pilot" alert goes.
- The fare tile says "Fare", never "Est. fare".
- The large "Emergency" button goes from the sheet; the SOS button on the map stays (one SOS per screen).

### 2.5 Navigation (D4)

- Remove `openGoogleMaps`, the `external-maps` import and the fallback card. `lib/external-maps.ts` stays for the LGU stop rows.
- New `components/RouteNotLoadingCard.tsx`:

```ts
interface RouteNotLoadingCardProps {
  place: "pickup" | "dropoff"; straight: { distanceM: number; compass: Compass } | null;
  offline: boolean; retrying: boolean; onRetry: () => void }
```

| Case | Title | Line |
|---|---|---|
| Server cannot route | Route not loading | Pickup is 1.2 km north-west |
| No signal | No signal | Pickup is 1.2 km north-west. The route loads when signal is back. |
| No GPS yet | Route not loading | Waiting for your location… |

  Button "Try again" (disabled with no signal; it retries by itself on reconnect). It is the only failure message on screen: the top banner's "Couldn't get the route", "Navigation unavailable." and offline texts go.
- `lib/navigation.ts` `COMPASS` has "northwest"; the screen text uses new `compassText(c)` → "north-west". The constant is unchanged, so voice phrases and tests stay valid.
- The map draws a dotted straight line from driver to destination, bottom bar "1.2 km / straight line to pickup".
- Auto retry: after `offerFallback`, retry every 30 s while the screen is visible and online (today it stops for good, `navigate.tsx:405`). 429 still follows `Retry-After`. `offerFallback` is renamed `showFailure`.
- Bottom bar on one line: "1.4 km · 4 min" / "Pickup at 6:37 AM". The arrival card moves to just above the bottom bar.
- **Chat location**: "Tap to see on the map" opens a full-screen in-app `RouteMap` (new `components/SharedLocationMap.tsx`, props `{ visible, point, driver, driverIcon, onClose }`) with the pin, the driver, and distance + direction. No outside app.

### 2.6 Chat photo (D5)

**API (PROPOSED; owned by the chat/server area)**

`POST /api/trips/:id/messages/photo?clientMessageId=<uuid>`, body = raw JPEG bytes, `Content-Type: image/jpeg`. The JSON parser limit is 256 KB (`api-server/src/app.ts:85`), so base64 JSON would not fit.

| Status | Body |
|---|---|
| 201 / 200 replay | `{message, idempotentReplay}` (same shape as today) |
| 400 | `PHOTO_INVALID` |
| 409 | `CHAT_CLOSED` + `reason` |
| 413 | `PHOTO_TOO_LARGE` |
| 415 | `PHOTO_TYPE` |
| 429 | `CHAT_RATE_LIMITED` / `CHAT_TRIP_LIMIT` |

`GET /api/trips/:id/messages/:messageId/photo` → 200 `image/jpeg`, `Cache-Control: private, no-store`; 403, 404, 410 (`PHOTO_REMOVED`).

`TripChatMessage`: `kind` gains `"photo"`; new nullable `photoWidth`, `photoHeight`. For a photo, `body` = `"Sent a photo. Update the app to see it."`. DB: `trip_messages_kind_check` must allow `photo`.

**App**

`lib/chat-photo-core.ts` (pure):

```ts
PHOTO_TARGET_BYTES = 300_000;  PHOTO_MAX_BYTES = 600_000;
shrinkSteps(w, h): { width: number; height: number; compress: number }[]   // longest side 1600/.7, 1280/.6, 1024/.5, 800/.5; never enlarges
pickShrunk(sizes: number[]): number | "too_large"                          // first at or under the target, else the last if under the max
photoButtonsState({ composer, movingLocked, offline }): { enabled: boolean; hint: string | null }
```

`lib/chat-photo.ts` (native): `takePhoto()`, `choosePhoto()`, `shrinkPhoto(uri)`, `storeForOutbox(uri, clientMessageId)`, `deleteStored(uri)`, `sweepStored(keep)`, `sendPhoto(tripId, item)` (legacy `uploadAsync`, `BINARY_CONTENT`, bearer token + `appHeaders()`, as `lib/trip-export-download.ts` does), 60 s limit.

Components (`components/chat/`), shared:

```ts
PhotoButtons   { enabled: boolean; hint: string | null; onCamera(): void; onGallery(): void }
PhotoPreview   { uri: string | null; source: "camera" | "gallery"; locked: boolean; preparing: boolean;
                 onSend(): void; onAgain(): void; onCancel(): void }
PhotoBubble    { source: { uri: string; headers?: Record<string,string> }; width: number | null; height: number | null;
                 state: "sent" | "sending" | "failed" | "removed"; onOpen(): void; onRetry(): void }
PhotoViewer    { visible: boolean; source: PhotoBubbleSource | null; onClose(): void }
```

- Preview: "Send this photo?" · "Send photo" · "Retake" (camera) / "Choose another" (gallery) · "Cancel".
- **Lock**: the same `movingLocked`. Buttons grey, hint "Pull over to send a photo". The preview also checks it: Send is disabled with the same hint until the vehicle stops. The photo is kept.
- **Outbox**: `OutboxKind` gains `"photo"`; `OutboxItem` gains `fileUri: string | null` (missing in saved data reads as null, so `OUTBOX_STORAGE_VERSION` stays 1). The file lives in `documentDirectory/chat-photos/`, and is deleted when sent, removed, dropped by age or owner change, or on sign-out. `sweepStored` at start removes orphans.
- **Two send lanes**: at most one photo and one other message in flight. A slow photo must not hold back "I've arrived". Server ids still give the order.
- At most 3 photos waiting per trip: "Wait for your photos to send first."
- Display: expo-image with an auth header, `cachePolicy="memory"` so nothing private is written to disk. On a 401, refresh the token once and reload.
- `messageText` photo case: "Photo". `arrivalNotice`: "Passenger sent a photo" for the banner and screen reader, and the same words spoken. `isSpeakable` stays false for the body.
- Permission refused: "MOVE needs the camera to take a photo." + "Open settings". The Android photo picker needs no permission.

### 2.7 Offer sound (D10)

No package that plays sound files is installed in this app; `expo-audio` and `expo-av` are not in the lockfile's installed set.

| Option | New package | Repeats | Stops at once | App in background | Weak point |
|---|---|---|---|---|---|
| **A. expo-notifications, own channel with a bundled 30 s ring** | none | yes, inside the file | by dismissing the notification **[phone]** | yes, if the server names the channel | Silent if notifications are off |
| B. expo-audio | native package | yes | yes | no | Uses media volume, often low |
| C. expo-av | deprecated package | yes | yes | no | Deprecated |
| D. expo-speech, repeated | none | yes | yes | no | Clashes with navigation voice, needs a voice |

**Choice: A.** It needs no package, which the decisions ask for, and also makes a closed app ring. **If the phone check shows the sound does not stop on Accept, switch to B (`expo-audio`, SDK 54 version).** The rest of the design does not change, because the screen only calls the two functions below.

- Channel `ride-offers-v1`: "Ride requests", importance MAX, sound `offer_ring.wav`, `audioAttributes.usage = NOTIFICATION_RINGTONE` (follows the ring volume and silent mode, like a phone call). A channel's sound cannot be changed later, hence the version in the id.
- File `assets/sounds/offer_ring.wav`: 30 s, 16 kHz mono, about 1 MB, made by a small script in the repo (`scripts/make-offer-ring.mjs`), so there is no licence question. Added through the existing `expo-notifications` plugin's `sounds` option, trike build only, in `app.config.js`.

```ts
// lib/offer-ring-core.ts (pure)
RING_CHANNEL_ID = "ride-offers-v1";
ringId(tripId): string                                     // "offer-ring-<id>"
isRing(data): boolean                                      // data.type === "trip_offer_ring"
foregroundBehaviour({ variant, data, chatOnScreen }): { banner; list; sound }
// lib/offer-ring.ts (native)
ensureRingChannel(): Promise<void>
startOfferRing(trip): Promise<void>                        // idempotent per trip
stopOfferRing(tripId): Promise<void>                       // dismisses the ring and the offer push for that trip
ringAllowed(): Promise<boolean>
```

- Started and stopped by the existing `buzzing` effect. It stops on accept tap, decline, expiry, trip gone, the screen being covered, and leaving the app.
- A late start is a race: `stop` marks the trip stopped, and a `start` that finishes afterwards dismisses itself.
- Tapping the ring notification does nothing when the offer is on screen (`tripPushTap` treats it as an offer push).
- Notifications off: vibration still runs, and Home shows "Turn on notifications to hear ride requests" with "Open settings" while online.
- The LGU build never rings.

### 2.8 Shared: map-first Home (D9)

`components/home/DriverMapHome.tsx`, used by all three home modes:

```ts
interface DriverMapHomeProps {
  map: React.ReactNode;                        // fills the screen
  avatarInitials: string; onAvatar: () => void; avatarA11y: string;
  pill: { dot: "on" | "off"; text: string; a11y: string; onPress: () => void };
  notices?: React.ReactNode;                   // under the top bar; at most one shown
  strips?: { key: string; label: string; value: string; onPress?: () => void }[];   // at most 2
  primary: React.ReactNode;                    // big button or toggle
  secondary?: React.ReactNode;                 // beside primary, e.g. "＋ Walk-up"
  detailsTitle: string; details: React.ReactNode;   // pull-up sheet
}
```

- It places the SOS button itself (top right). Callers must not add another.
- Bottom block sits at `driverTabBarHeight(insets.bottom, isWeb) + space.sm`. The map gets matching `mapPadding`, so the vehicle is not hidden behind it.
- The details sheet is part of the page, not a Modal, so SOS stays reachable. Two positions: closed (a handle labelled "Details") and open (its top stops below the top bar). Tap or drag the handle; Back closes it. Built with the installed react-native-gesture-handler and reanimated.
- `components/home/OnlineButton.tsx`: `{ kind: "go" | "on"; title; subtitle?; busy; disabled; onPress; a11yLabel }`.

**C-trike content**

| Part | Offline | Online |
|---|---|---|
| Pill | "₱42 today · 1 trip" | "● Online · ₱42 today" |
| Strip | none | NEAREST TERMINAL "Pudtol Market · 0.6 km", or IN QUEUE "Pudtol Market · #2 of 5" |
| Main | "Go online / Start receiving ride requests" | "Online" toggle |
| Beside | none | "＋ Walk-up" |
| Details | vehicle, today's numbers | Join / Leave queue, terminal hint, vehicle |

- With an active trip or walk-up the main button is "Continue active trip" / "Finish walk-up", and the reason going offline is blocked shows as the notice.
- `TrikeTerminalPanel` splits into `hooks/useTrikeTerminal.ts` (queries, keys, single flight, unchanged) and three views: strip, walk-up button, details. Its sheets stay as they are.
- `lib/home-pill.ts` (pure): `earningsPill({ state: "loading" | "error" | "ready", pesos, trips, online })`. Loading "-- today"; error "Couldn't load. Tap to retry" (the tap refetches); loaded with no row is a true "₱0 today · 0 trips"; "1 trip" / "2 trips".
- **Position while offline**: `hooks/useHomePosition.ts` returns `{ point, source: "live" | "last" | "none" }`: `DriverStatusContext.location`, else (only if permission is already granted) last known position up to 10 min old, else one balanced fix. It never asks for permission, never starts the background task and sends nothing. With `none` the map opens on Apayao with "Go online to show your position".
- The offer card on Home is not needed over the map, but a driver who backs out of a live offer sees the notice "New ride request · 18 s" + "View".

### 2.9 Shared: map look (D10)

`components/RouteMap.tsx`:
- `mapType="standard"`, `userInterfaceStyle="light"`.
- Route: 10 px `#14532D` under 6 px `colors.mapRoute`.
- Drop-off pin `colors.destructive`, white icon. Vehicle pin: lime with a **dark** icon (`accentForeground`) and dark edge.
- New props: `straightLine?: [LatLng, LatLng]` (dotted), `mapPadding?: EdgePadding`, `fill?: boolean` (Home).
- `navigate.tsx` uses the same colours through exported `mapStyle` constants in `lib/map-style.ts`.

### 2.10 Shared: SOS (D10)

- A tap or early release calls `sos.open()`: the SOS screen opens with the big button and "Hold the SOS button for 3 seconds…". It **never sends**. Screen readers keep the "activate" path.
- Pure `holdOutcome(prev, next, active)` in `lib/sos-core.ts` → `"fired" | "open_screen" | "none"`.
- `components/SosActionButton.tsx` replaces `Button` on the SOS screen: `{ title; tone: "solid" | "outline" | "plain"; icon?; onPress; loading?; disabled?; a11yHint? }`. Solid: white on `#C81E1E`. Outline: `#7F1D1D` text and edge on white. Plain: `#1F2937`. At least 56 dp high, text 18 px bold.
- "Call the MOVE office" and SMS show only when the phone knows the office number (`lib/office-phone.ts`); SMS only for a mobile number.

### 2.11 Shared: FAQ (D8)

- Route `app/faq.tsx` (register beside `account` in `app/_layout.tsx:209`), Profile → Legal & support → first row "Common questions".
- `components/FaqList.tsx` `{ items: readonly FaqItem[] }`, `FaqItem = { id: string; q: string; a: string }`. Text in `lib/faq-content.ts`: `driverFaq(variant)`. One answer open at a time, works with no signal. `sosOverlayPlacement(["faq"])` already gives `"side"`.

C-trike text (the LGU area writes its own list):

1. **How do I get ride requests?** Tap "Go online" and keep the app open. A request rings and fills the screen. You have 30 seconds to accept.
2. **How is the fare worked out?** It covers your way to the pickup plus the trip. You see both distances and the fare before you accept. It does not change after that.
3. **Why does it say "Waiting for the passenger to OK the new fare"?** The fare is more than ₱10 above what the passenger was shown. They have 30 seconds. No answer means the ride goes on.
4. **How do I start a trip?** When your passenger is on board, tap "Passenger on board · Start trip". No code is needed.
5. **The passenger is not there.** Tap "I've arrived", wait 5 minutes, then tap "Cancel – no-show".
6. **How am I paid?** The passenger pays you in cash. The app shows how much to collect.
7. **The route is not loading.** Follow the distance and direction on the screen and tap "Try again".
8. **What is a walk-up?** A passenger who gets on without booking. Tap "＋ Walk-up", then enter the cash you collected.
9. **How do I use SOS?** Hold the SOS button for 3 seconds. The MOVE office gets your location. You can also call 911.

### 2.12 Small fixes (D10)

- `lib/clean-address.ts` `cleanAddress(text)`: removes plus codes (`/\b[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\b,?\s*/gi`) and leftover commas; if nothing is left, "Pinned location". Used wherever a pickup or drop-off is shown, so old bookings are fixed too.
- `rating` 0 or no ratings → "No ratings yet" (Profile).
- Wording: phone has no connection → "No signal"; "offline" only for the driver's shift. Changes `OFFLINE_ACTION_MESSAGE`, `OfflineBanner`, `OFFLINE_TEXT`, `OFFLINE_NOTICE`.
- "Offline map" sheet: remove the automatic pop-up and the Profile row in the **C-trike** build. It only helps the Google Maps app, which this build no longer opens. The LGU build keeps it.

---

## 3. Old apps

| Case | Behaviour |
|---|---|
| C-trike vc8, new trip without a code | It still demands 4 digits before sending (`[id].tsx:506`). Any 4 digits work, because the server ignores them. The passenger has no PIN to give, so **tell drivers to type 0000 until they update** |
| vc8 while the passenger decides | Navigation and arrive work. Start gets the 409 and shows its text as is |
| vc8 offer | Shows `distanceKm` and `fareAmount`. `fareAmount` must already be the offer fare |
| vc8 receives a photo | Shows "Sent a photo. Update the app to see it." |
| vc8 push with the new channel id | The channel is missing, so Android uses the fallback channel, exactly as today |
| New app, old server | Start fails with the PIN message; tiles show "--"; photo gets 404 → "Photos can't be sent yet." **Release the server first** |
| Old passenger app, fare more than ₱10 higher | It cannot answer; kept after 30 s. The driver waits the full 30 s unless the server knows the app is old |
| Trips in progress during the release | `pickupKm`, `tripKm`, `fareCheck` are null → "--", trip km from `distanceKm`, no waiting card |
| LGU vc11 | Not affected; it has no offers and no chat |

---

## 4. Edge cases and races

| Case | Behaviour |
|---|---|
| Accept tapped as the offer expires | Server decides; "Ride request ended", Home, ring stops |
| Accept answer lost | Refetch: `accepted` and mine → continue; else ended message. The ring stopped at the tap |
| Offer re-made to the same driver | Not possible (attempts are unique) |
| Second offer while one rings | Not possible (one active trip per driver) |
| Fare changes between list poll and trip read | Both come from the stored offer, so they match |
| Passenger cancels just as the driver taps Start | Start refused; refetch shows the cancel |
| Signal lost during the wait | Card stays with "No signal"; on reconnect the server's answer decides |
| App killed during the wait | Reopening reads `fareCheck` again |
| Double tap on Start / Finish / Go online / photo | Single flight per action |
| Start answer lost | Refetch: `in_progress` counts as success |
| Finish too early or too far (409) | Server text inside the finish sheet; it stays open |
| Vehicle starts moving with the camera open | The photo returns to the preview, Send locked |
| Photo bigger than the limit after every step | "This photo is too large. Try another." |
| Same photo sent twice after a retry | Same `clientMessageId` → 200 replay |
| Chat closes with a photo waiting | Marked failed "Chat has ended", file deleted when removed |
| Phone storage full | "Couldn't save the photo. Free some space and try again." |
| Account changes with photos waiting | Items and files of the other user are deleted |
| Android kills the app while the picker is open | `getPendingResultAsync` on return; shown only if the same trip's chat is open |
| Ring on, phone call comes in | Android handles priority; vibration and the screen stay |
| Route fails again and again | Every 30 s and on reconnect; the card never stacks |
| No GPS and no route | Card says "Waiting for your location…"; map on the destination |
| SOS tapped by accident | Screen opens, nothing is sent, "Close" returns |
| SOS already active | Tap opens its screen, as today |

---

## 5. Build tasks

Tests are `node:test` files run with tsx. "Source test" means a test that reads the file text, as `lib/no-shift-check.test.ts` does.

**T0. Run the driver tests.** `package.json`: `"test": "tsx --test \"lib/**/*.test.ts\""`, dev dependency `tsx: "catalog:"` (already in the workspace). Proves: all present tests run; any that already fail are listed before other work starts.

**T1. Map look.** `lib/map-style.ts`, `components/RouteMap.tsx`, `navigate.tsx` map part. Tests `map-style.test.ts`: dark-on-lime contrast at least 4.5; source test: no `"hybrid"`. Produces `straightLine`, `mapPadding`, `fill`.

**T2. SOS.** `lib/sos-core.ts`, `SosButton.tsx`, `SosActionButton.tsx`, `SosScreen.tsx`. Tests in `sos-core.test.ts`: early release → `open_screen`; full hold → `fired` once; active + tap → `open_screen`; contrast of each tone at least 4.5. Both variants.

**T3. Words and small fixes.** `lib/clean-address.ts`, `lib/home-pill.ts`, offline wording, rating text. Tests: `"7Q2X+3F, Pudtol"` → `"Pudtol"`; only a code → "Pinned location"; normal address untouched; pill for loading, error, zero, 1 and 2 trips; update `offline.test.ts`.

**T4. Offer view and decline.** `lib/offer-view.ts`, `RideOfferPanel.tsx`, `[id].tsx`. Tests: tiles for exact, approximate, null, old server; no "Est." in source; decline sheet has "Keep this request". Consumes 2.1 fields.

**T5. Offer ring.** `offer-ring-core.ts`, `offer-ring.ts`, sound script and file, `app.config.js`, `usePushNotifications.ts`, `[id].tsx` effect. Tests: behaviour table (LGU never rings; ring shows; server push stays quiet in front); stop before start finishes leaves nothing ringing (injected fake); `app-config.test.ts`: sound only in the trike build. **[phone]**: stops within a second on accept, decline, expiry; screen locked; silent mode; notifications off.

**T6. Start without PIN and waiting card.** `lib/trip-stage.ts`, `[id].tsx`, `navigate.tsx` banner. Tests: main action for every stage; `waiting` hides navigate, arrive and start; source test: no `pickupCode`, no "PIN" in `app/` or `components/`. Consumes the new start contract. Needs T4.

**T7. Finish step.** `FinishTripSheet.tsx`, `useFinishTrip.ts`, both screens. Tests: title for ₱67, ₱67.50, null; source test: no "pilot", no "expected". Needs T6.

**T8. No Google Maps.** `RouteNotLoadingCard.tsx`, `SharedLocationMap.tsx`, `navigation.ts`, `navigate.tsx`, `[id].tsx`, `chat.tsx`, offline-map removal for trike. Tests: card text for each case; `compassText`; retry every 30 s only when visible and online; source test: `external-maps` imported only by `[id].tsx`, and only used behind `!IN_APP_NAVIGATION`. Needs T1.

**T9. Map-first scaffold.** `DriverMapHome.tsx`, `OnlineButton.tsx`, `useHomePosition.ts` + pure `lib/home-position.ts`. Tests: source choice (live, last, too old, no permission → none); source test: never requests permission. Produces the props in 2.8 for the LGU area. **Do this early: LGU waits for it.** Needs T1.

**T10. C-trike Home.** `useTrikeTerminal.ts`, `TrikeTerminalPanel.tsx` split, `(tabs)/index.tsx`. Tests: strip text for each `queueCardState` kind; going offline blocked with a trip or walk-up; existing `trike-home.test.ts` passes unchanged. Needs T3, T9.

**T11. Photo rules and outbox.** `chat-photo-core.ts`, `chat-core.ts`, `chat-outbox-engine.ts`, `chat-copy.ts`, `chat-driving.ts`; the same change in the passenger copies. Tests: shrink steps never enlarge; text is sent while a photo is in flight; saved items without `fileUri` still load; file deleted on sent, removed, sign-out; arrival notice for a photo.

**T12. Photo screens.** `chat-photo.ts`, `components/chat/*`, `chat.tsx`, `app.json` / `app.config.js`, packages. Tests: `photoButtonsState` for moving, no signal, closed; config test: camera permission only in the trike build. **[phone]**: camera, gallery, HEIC, 3 photos on weak signal. Needs T11 and the photo endpoints.

**T13. FAQ.** `faq-content.ts`, `FaqList.tsx`, `app/faq.tsx`, Profile, `_layout.tsx`. Tests: no "PIN", "pilot" or "Google Maps" in the text; ids unique; both variants have a list.

Order: T0 → T1, T2, T3, T9 → T4 → T5, T6 → T7, T8 → T10 → T11 → T12, T13.

---

## 6. Open conflicts and needs

**Needs from the server areas**
1. Fare/dispatch: the fields in 2.1, `fareAmount` = the offer fare while `matched`, `fareCheck` worked out at read time, `FARE_CHECK_PENDING`, `fare_not_accepted`.
2. Fare: `api-server/src/lib/earnings.ts:116` rebuilds the fare breakdown from `distanceKm`. If `distanceKm` stays trip-only, breakdowns will not add up to the fare. Use both legs there.
3. Dispatch: offer push with `channelId: "ride-offers-v1"`, and an expiry of the offer's length so a late push does not ring.
4. Trips: `/arrive` push text says "share the pickup PIN" (`routes/trips.ts`). Change it.
5. Chat: the endpoints in 2.6, the push text "Sent a photo", `erase_pending` and 90-day deletion covering the file.

**Needs from the passenger area**: plus codes removed in `labelForCoord` (`artifacts/mobile/components/OnDemandBookingScreen.tsx:91`); the same outbox change (T11); one agreed photo contract.

**Needs from the LGU area**: use `DriverMapHome` without its own SOS button; its FAQ list; whether to keep the offline-map sheet.

**Points for the owner**
- Office phone number for "Call the MOVE office" (hidden until set).
- The ring follows the phone's ring volume, so a phone on silent only vibrates. Say so if it should ring anyway.
- Drivers on the old app must type 0000 until they update.
