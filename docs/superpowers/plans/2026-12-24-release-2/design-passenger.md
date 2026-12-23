# Release 2 design: PASSENGER APP

Covers D1, D2 (passenger), D3 (screens), D5 (passenger chat), D6 (passenger), D7, D8, D10 (passenger).
App root `artifacts/mobile` = **M/**. API root `artifacts/api-server/src` = **S/**. Read at commit fbc4daf.
Marks: **[OWN]** = this design defines it. **[SERVER]** = defined in `design-server-trips.md` or `design-server-lgu.md`. Those two files win on names; this file repeats only what the app reads.
Tests are `tsx --test "lib/**/*.test.ts"` (pure functions, plus "wiring" tests that read source files). No React Native can load there, so rules go in `lib/*.ts`.

---

## 1. How it works today

**Home, tabs, profile**
- `M/app/(tabs)/index.tsx`: three tiles from `M/lib/home-cards.ts`, no map, no active ride. `M/app/(tabs)/rides.tsx`: two links.
- `M/app/(tabs)/profile.tsx`: order is Account (:88), Legal (:105), Help & safety (:120). `openSupportEmail()` failure is unhandled (:133). Sign out has no confirm (:148). No FAQ.
- `M/lib/tabs.test.ts` allows only `index, profile, rides, _layout` in `app/(tabs)`.

**Maps** (`M/components/RouteMap.tsx`, the only map component)
- `PROVIDER_GOOGLE` (:295), no `customMapStyle`, no `mapPadding`. Frames with `animateToRegion(regionFor())` (:266), so a sheet covers half the route.
- Route line 4 px, no outline (:326, :335). Tracked vehicle is a white icon on lime, 34 dp (:408-413). Terminal flag the same (:446-448). Stops are unnumbered dots. All vehicle kinds share one green.

**C-trike booking** (`M/components/OnDemandBookingScreen.tsx`)
- `labelForCoord` (:91) puts geocoder `name` first, which is often a plus code, then cuts to 3 parts and loses the town.
- `runSearch` (:527) changes only the label. The old coordinate and fare stay and can be booked (U2).
- `clearPoint("pickup")` (:760) sets origin `null`; the GPS effect (:270-306) re-seeds it at once because `shouldFollowGpsFix` returns true for `null` (`M/lib/pickup-precision.ts`).
- Empty search results show nothing. Pins vanish once both points are set (:786), and so does the pop-up (:904).
- Fare = `POST /trips/fare-estimate` (`S/routes/trips.ts:163`), trip leg only. 503 when road routing is down.

**Trip** (`M/app/trip/[id].tsx`)
- `canTrack` includes `matched` (:276). Driver card shows whenever the API sends `driver` (:431-451). PIN card at :493. "Estimated fare" at every status, including completed (:588). Book again only for a no-driver cancel (:405).
- `GET /trips/:id` sends the full driver even in `matched` (`S/routes/trips.ts:78-121, 442`).

**Live tracking** (`M/app/trip/[id]/track.tsx`, `M/hooks/useTripTracking.ts`)
- Trip query never polls (:32). A cancelled trip is titled "Finding your driver" (:82). Message shows "available in a future update" (:266).
- `connect()` returns without retry on `!ok`, and an exception from `fetch` is not caught. Only `onEnd` retries, once, after 3 s. This is the cause of U20.

**Chat** (`M/app/trip/[id]/chat.tsx`, `M/lib/chat-outbox-engine.ts`, `M/lib/chat-core.ts:168`)
- Kinds `text | quick_reply | location`. Saved outbox drops kinds it does not know (`chat-core.ts:390`).
- `messageText()` default branch returns `message.body ?? ""` (`M/lib/chat-copy.ts`), so an old app shows the `body` of an unknown kind.

**E-jeep** (`M/components/FixedLoopBookingScreen.tsx`, `FixedLoopVehicleCard.tsx`, `M/app/reservation/[id].tsx`)
- Booking sends stop indexes and stop keys. `bookingOpen` is false from the departure time on (`S/lib/fixed-loop.ts` `runResponse`), and `allocate` refuses app bookings after that.
- "truck" icon at FixedLoopBookingScreen:245, :253 and FixedLoopVehicleCard:64.

**E-trike** (`M/app/etrike/[id].tsx`): 300 dp map, stop list, "I'm waiting" at the very bottom, 10 s poll. A wait needs a `stopId`. It is served when an e-trike reaches that stop (`S/lib/etrike-waits-db.ts` `serveWaitsAtStop`).

**Session and saved data**
- `M/contexts/AuthContext.tsx:69-70`: `setAuthed(!!token)`. Offline, `getAccessToken()` returns null while the refresh token is still valid (`M/lib/session.ts:119-123`), so the login screen opens.
- `M/lib/query-persist-rules.ts` saves `/api/fixed-loop/service`, which contains the live `location`. `useFixedLoopLive` also writes positions into it. **So an e-jeep position is already saved on the phone.** That breaks D7 "positions never".

**Dark map.** What the code shows:
- Expo already forces the app light natively (`expo-system-ui` calls `setDefaultNightMode(MODE_NIGHT_NO)`), and the map is still dark on the owner's phone.
- react-native-maps 1.20.1 on Android offers `mapId`, `liteMode`, camera and renderer only (`MapManager.java:85-86`). `userInterfaceStyle` does nothing there.
- The bundled `play-services-maps` 18.2.0 has no colour-scheme setting at all (checked in the .aar: no `MapColorScheme` class; `GoogleMapOptions` has only `backgroundColor` and `mapId`).
- `customMapStyle` works on Android (`MapManager.java:164`, `MapView.java:643`, re-applied when the map is ready at :566).
- The exact cause of the dark map is **not proven**. Only a phone test can prove the fix.

---

## 2. Final design

### 2.1 Shared map (used by Home, booking, trip, tracking, e-jeep, e-trike, point picker)

`M/components/map/AppMap.tsx` **[OWN]** becomes the only file that imports `react-native-maps`. `RouteMap.tsx` keeps its props and is rebuilt on top, so booking, trip and tracking keep working while they change.

```ts
type LatLng = { latitude: number; longitude: number };
type MapInsets = { top: number; right: number; bottom: number; left: number };
type MapLineSpec = { id: string; coords: LatLng[]; kind: "ejeep"|"etrike"|"trip"|"walk"; arrows?: boolean; dimmed?: boolean };
type MapFocus =
  | { key: string; type: "fit"; points: LatLng[]; maxZoom?: number }   // runs once per key
  | { key: string; type: "center"; point: LatLng; delta?: number }
  | { key: string; type: "follow"; point: LatLng };                    // until the user pans
interface AppMapProps {
  insets: MapInsets;                 // measured top bar and sheet
  initialRegion: Region;
  focus?: MapFocus | null;
  lines?: MapLineSpec[]; stops?: MapStopPin[]; vehicles?: MapVehiclePin[];
  assignedVehicle?: MapVehiclePin | null;
  points?: MapPointPin[];            // pickup | dropoff | me | board | alight | snap
  userLocation?: LatLng | null; userAccuracyM?: number | null;
  onPressMap?(p: LatLng, poiName?: string): void;
  onPressVehicle?(id: string): void; onPressStop?(id: string): void;
  onPointDragEnd?(id: "pickup"|"dropoff", p: LatLng): void;
  onRecenter?(): void; interactive?: boolean; accessibilityLabel: string; style?: StyleProp<ViewStyle>;
}
```

**Always light.** `M/lib/map-style.ts` exports `LIGHT_MAP_STYLE`, a complete JSON style with explicit colours. It must not be `[]` or a partial style, because anything left out would keep the dark base colour.

| Feature | Colour |
|---|---|
| base geometry / landscape | `#F3F1EA` / `#EEF0E6` |
| natural terrain, park | `#DDE8D3` |
| water / water label | `#BBD9EA` / `#2F5F7A` |
| local road fill / edge | `#FFFFFF` / `#D3D6CF` |
| main road, highway fill / edge | `#FFF3CF` / `#D9C48A` |
| buildings (man-made) | `#E6E4DC` |
| label text / label outline | `#33413B` / `#FFFFFF` |
| business and transit icons | hidden, except school, medical, government, worship |

- `MapView` also gets `userInterfaceStyle="light"` (harmless on Android, right on iOS) and `loadingBackgroundColor="#F3F1EA"`.
- Never pass `undefined` after a style was set: Android does not reset it.
- **Acceptance is on the owner's phone in dark mode, before other map work is built on it (task P1).** If it is still dark: a small native change, newer `play-services-maps` plus `mapColorScheme(LIGHT)` in a config plugin. Do not do it unless the test fails.
- Status bar: dark icons (`expo-status-bar` style `dark`) on every map screen, with a 60% white strip behind the clock.

**Readable in the sun.** Exported from `M/lib/map-tokens.ts` and tested for contrast:

| Item | Drawing |
|---|---|
| Trip route | white 10 px under `mapRoute` 6 px |
| E-jeep loop | `warningStrong #8A5A00` 9 px under `warning #FFB020` 6 px (amber alone is too faint on a light map) |
| E-trike loop | white 10 px under `tones.info.fg #1D4F8C` 6 px |
| Walk line | `#33413B` dotted |
| E-jeep pin | 40 dp amber, navy `jeepney` |
| E-trike pin | 40 dp blue, white `rickshaw-electric` |
| C-trike pin | 40 dp green `primary`, white `rickshaw` |
| My driver's vehicle | 48 dp lime `accent`, navy `accentForeground` icon |
| Terminal flag | navy on lime |
| Stop | 30 dp white disc, navy number, line-coloured ring; selected = 38 dp filled |

- Vehicle pins have a white ring. A full e-trike or e-jeep also gets the text "Full" (never colour alone).
- Pins with a custom view set `tracksViewChanges` true for 500 ms after mount or a visual change, then false. Otherwise Android redraws every pin every frame.
- Arrows: one 14 dp chevron every 600 m of line, at most 24 per line. Computed by `arrowPoints(coords, everyM, max)`.
- Position moves are drawn at once. No animation library.

**Framing.** `insets` goes to `mapPadding`. `fit` uses `fitToCoordinates(points, { edgePadding: 32 each side })`; on Android the two add up (`MapView.java:1087-1096`), so the route fits in the *visible* part and the Google logo stays visible. A single point uses delta `STREET_ZOOM_DELTA`. A `focus` key runs once, after `onMapReady` **and** the first non-zero layout. A pan stops `follow`; the recenter button (48 dp, bottom = `insets.bottom + 16`) starts it again.

### 2.2 Route geometry: `M/lib/route-point.ts` **[OWN]**, pure

```ts
type LatLon = { lat: number; lon: number };
type RouteLine = { coords: LatLon[]; closed: boolean; stops: { id: string; alongM: number }[]; lengthM: number };
buildRouteLine(line: { polyline: string; lengthM: number; stopMeasuresM: number[] } | null, stopIds: string[], closed: boolean): RouteLine | null;
snapToRoute(line: RouteLine, p: LatLon): RoutePoint[];      // best match per separate pass of the road, nearest first
type RoutePoint = { lat: number; lon: number; distanceM: number; alongM: number; afterStop: number }; // between afterStop and afterStop+1
pickRoutePoint(c: RoutePoint[]): { kind: "one"; point: RoutePoint } | { kind: "ask"; points: RoutePoint[] };
classifyPoint(distanceM: number): "on_route" | "walk" | "far";  // ≤100 m | ≤2000 m | >2000 m
walkText(distanceM: number): string;                         // straight metres × 1.3, nearest 50 m: "350 m", "1.2 km"
```

- Lines are Google encoded, **precision 5** (`decodeRoutePolyline` divides by 1e5), as `design-server-lgu.md` 2.2 defines.
- The server sends where each stop lies along the line (`stopMeasuresM`), so the app does not guess it. `buildRouteLine` returns `null` when the line is null, has fewer than 2 points, or the measures do not match the stops. `null` means "no line".
- **The app always sends the snapped point, never the raw position.** The server refuses anything over 100 m from the line, and a person 350 m away has chosen the green dot, not where they stand.
- `ask`: two passes within 30 m of each other in distance from the person, and more than 200 m apart along the line (out and back on the same road). E-trike only, since an e-jeep direction is already chosen.
- The server does the same check again and its answer wins (see 2.7).

### 2.3 Live map Home (D7)

**Server [SERVER: LGU, 2.7]**. The app reads:
- `GET /api/map/routes` (static, may be saved): `version`, `attribution`, `ejeep.directions[] { direction, stops[], line: MapLine|null, noLineReason: "stops_missing"|"not_ready"|null }`, `etrikeRoutes[] { id, name, fare, stops[], line: MapLine|null }`. `MapLine = { polyline, lengthM, stopMeasuresM }`.
- `GET /api/map/live` (never saved): `generatedAt`, `ejeep | etrikes | ctrikes { online, vehicles[] }`, `nextEjeepDeparture`, `unavailable[]`. It carries no passenger position; the app works out distances.
- `GET /api/map/live/c-trikes/{driverId}` only when a c-trike is tapped, for the photo. 404 → "This ride is no longer online."
- The e-jeep line is null until an admin has pinned all stops **and** confirmed the road.
- `attribution` ("© OpenStreetMap contributors") is shown as small text at the bottom left of every map that draws our own line.

**App.** `M/lib/live-map.ts` (pure):
```ts
type HomeFilter = "all" | "ejeep" | "etrike" | "ctrike";
liveState(i: { offline: boolean; data?: LiveMap; dataUpdatedAt: number; isError: boolean; nowMs: number }): "loading"|"live"|"stale";
homeVehicles(live: LiveMap | undefined, filter: HomeFilter, routeId: number | null): MapVehiclePin[];
homeLines(routes: MapRoutes | undefined, filter: HomeFilter, routeId: number | null): MapLineSpec[];
serviceCount(live: LiveMap | undefined, s: ServiceKind, state: LiveState): string;
toggleFilter(current: HomeFilter, tapped: ServiceKind): HomeFilter;
```
- `stale` = offline, or no successful answer for 30 s. Then **every vehicle is removed**; lines and stops stay.
- Single positions older than `staleAfterSeconds` on the server clock (`generatedAt − capturedAt`) are dropped.
- Poll: 10 s, only while Home is focused and the app is in front. Copy the focus-effect pattern of OnDemandBookingScreen:390-413 (stale `AppState` bug, wiring tests P3).
- `useFixedLoopLive` `location` events also move the e-jeep pin, if newer.

**Layout** (`M/app/(tabs)/index.tsx`): full-screen `AppMap`. Top card: "MOVE Apayao" + avatar (opens Profile). Under it, three equal buttons, at least 56 dp. Bottom sheet above the tab bar (tab bar height + inset).

| State | Copy |
|---|---|
| Counts | "E-jeep" / "1 online"; "none now" at zero; "—" while loading; "no update" when stale or `unavailable` |
| Sheet | "Where to?" / "Search a place or tap the map" |
| Sheet tap | opens `/ctrike?focus=dropoff` with the keyboard up |
| Map tap (filter all or c-trike) | pin + "Go here by c-trike" → `/ctrike` with the point as destination |
| Map tap (filter e-jeep or e-trike) | pin + "Pick me up here" → the picker (2.7) with that point |
| Nothing online | "No rides online right now" / "Next e-jeep leaves Pudtol at 7:30 AM. The lines show where the e-jeep and e-trikes pass." / button "See the e-jeep timetable" |
| No next e-jeep today | "No more e-jeep trips today. The lines show where the e-jeep and e-trikes pass." Use `nextEjeepDeparture`; if it is tomorrow: "Next e-jeep leaves Pudtol tomorrow at 6:30 AM." |
| Offline or stale | banner "Can't update live rides" / "The lines still show the routes." |
| No location | small pill "Turn on location to see where you are". No permission prompt when Home opens. |

- Filter: tap = only that service and its lines, with arrows and stops. Tap again = all. E-jeep filter shows the direction of travel; both directions with a "Going to: Luna / Pudtol" switch when no e-jeep is running. E-trike filter with more than one route shows "Which route?" chips first; with one, picks it.
- First frame: person inside the area → 1.5 km around them. Else fit all lines. Else Pudtol–Luna centre `18.283, 121.372`.
- 2 or more pins closer than 24 dp on screen: tapping opens a short list "Which one?" of those vehicles.

**Pop-ups** (sheet content changes; Android Back closes it first):
- E-jeep: "Pudtol–Luna loop" / "Now heading to Luna NHS · 17 of 29 places free". The stop is `nextStopName`, the numbers `placesFree` and `capacity`. Buttons "Pick me up here" (primary) and "Reserve a seat" (→ `/ejeep`). Full: "Full right now". `between_trips`: "Next trip leaves Pudtol at 7:30 AM" from `nextEjeepDeparture`, and "Pick me up here" books that trip.
- "Pick me up here" shows only when the direction has a line, there is a `runId` to book, and `placesFree` is not 0. No line: "Pick a stop to get on. Pick-up along the road is not ready yet." and the button is "Choose a stop".
- E-trike: "<route>" / "₱15, pay on board · towards Luna" / plate. Buttons "Pick me up here" → picker, "See the stops" → `/etrike/[id]`.
- C-trike: "Ramon · ★ 4.9" ("New driver" instead of 0.0) / "Blue c-trike · ABC 123 · 0.6 km away" / "The first available driver will take your ride. It may not be this one." Button "Book a c-trike". No distance line without a real fix.
- The vehicle disappears while open: the pop-up stays 1 poll, then "This ride is no longer online." and closes on the next tap.

**Active ride card** (above the sheet; also on My rides and the booking screen). `M/lib/active-ride.ts` + `M/hooks/useActiveRide.ts`:
```ts
type ActiveRideCard =
 | { kind: "trip"; id: number; title: string; detail: string; href: string }
 | { kind: "wait"; id: number; routeId: number; title: string; detail: string; href: string }
 | { kind: "ticket"; id: number; title: string; detail: string; href: string };
activeRideCards(i: { trips?: Trip[]; wait?: EtrikeWait|null; reservations?: Ticket[]; nowMs: number }): ActiveRideCard[];
```
- Order: trip, wait, boarded ticket, then confirmed tickets by departure (soonest). Home shows the first, plus "+1 more" → My rides.
- Trip = `requested, matched, accepted, arrived, in_progress`. The server sends `requested` with `offerPending: true` while a driver is being asked; the app also treats a stray `matched` the same way. Titles: "Finding a c-trike…", "Waiting for a driver to accept…", "Ramon is on the way", "Your c-trike is here", "On the way to <drop-off>".
- Ticket shows from now until `completed | cancelled | no_show`; heading "Right now" within 60 min of departure or once running, else "Coming up".
- Queries: `/trips?limit=5`, `/etrike/waits/current`, `/fixed-loop/reservations?active=true`; every 15 s while visible. Offline: saved data, labelled "Saved · no signal".

`M/lib/home-cards.ts` and `useServiceChoice` are removed. "Help us improve your ride" moves to Profile → Send feedback.

### 2.4 Saved data on the phone

- New allowlist entry `^/api/map/routes$`. `/api/map/live` (and everything under it), `/api/drivers/nearby`, `/api/etrike/routes/:id` stay out. A test names each one.
- `stripLivePositions(client: PersistedClient): PersistedClient` in `query-persist-rules.ts`, called from the persister's `serialize`: sets `service.location` to null in `/api/fixed-loop/service`. The in-memory cache is untouched.
- Storage key becomes `moveapayao.queryCache.v2`; `v1` is deleted at start, so an already saved position is removed. `CACHE_BUSTER` is `expoConfig.version`, which has stayed "1.0.1" across builds, so do not rely on it alone. Also bump the version to 1.1.0.

### 2.5 Booking a c-trike (D2, D10)

**Fare estimate [SERVER: trips, 2.4]**
- `POST /api/trips/fare-estimate`: request unchanged. The app reads `fareAmount` (both legs), `tripKm`, `pickupLegKm` (null = nobody online), `pickupLegApproximate`, `tripOnlyFareAmount`.
- `POST /api/trips`: the app sends `shownFareAmount` (the pesos on the button) and `canConfirmFare: true`. The +₱10 rule compares with **the price the passenger saw**. Send `canConfirmFare` only from the build that has the fare question screen (P11 and P13 ship together).
- `GET /api/drivers/nearby?...&tripKm=2.0&passengerCount=1`: each driver gets `fareEstimate { fareAmount, pickupLegKm, approximate }`. This feeds the pop-up. `tripKm` comes from the fare estimate and is part of the query key.

Screen (`OnDemandBookingScreen.tsx`):

| Case | Copy |
|---|---|
| Header row | "C-trike · first available driver" |
| Rows | "Nearby c-trike to you" "1.5 km" · "Your trip" "2.0 km" · "Fare estimate" "₱68" |
| `pickupLegApproximate` | "about 1.5 km" |
| Note | "Fixed when a driver accepts. It can change a little if a different driver takes the ride." |
| `pickupLegKm: null` | first row "Driver to you" "added later"; note "No c-trike is online near you now. This is for your trip only. The driver's distance to you is added when one accepts." |
| Button | "Book a ride · ₱68", "Choose where to go", "Getting the fare…" |
| Under button | "Pay the driver in cash." |

- The estimate refreshes every 60 s while the screen is in front and nothing is being typed, and always on return to the screen. If it changed when Book is tapped (fare older than 60 s), fetch first; if the new fare is higher, update the button and say "The fare changed to ₱74. Tap Book again." No booking is sent at a price that was not on the button.
- **Pop-up with a destination.** Pins and pop-up stay after both points are set (change :786 and :904). Copy: "About ₱68 to your pickup and trip" from that driver's `fareEstimate`. Loading "Getting the fare…"; failed or no destination: "from ₱40" as today. Keep the "may not be this one" line.
- The tapped driver is **not** targeted by Book. The main button keeps the nearest-driver estimate.

**Typing drops the old point (U2).** `M/lib/pickup-precision.ts`:
- `PickupOrigin` gains `"cleared"`. `shouldFollowGpsFix` returns false for it. `pickupSourceFor("cleared")` = null. `null` still means "never set", so the first GPS fix still seeds.
- `runSearch(field)` with text different from the current label: coordinate → null, fare → null, booking id → null; pickup origin → `cleared`. Focus alone changes nothing.
- X does the same and empties the text. New button in the pickup row, "Use my current location": sets the point from the latest fix, origin `gps`.
- Leaving the field without choosing: keep the text, show "Choose a place from the list, or tap the map." Book stays disabled.
- 2+ letters, search finished, 0 results: "No place found. Tap the map instead." Search down: "Search is not working right now. Tap the map instead."
- Late answers: each search and each place lookup carries a per-field sequence number. A result for an older number is dropped. This covers "pick a result, then type again before it loads".

**Addresses (U25).** `M/lib/place-label.ts`: `placeLabel(r: GeocodeParts | null, coord): string` and `cleanAddress(text: string): string`.
- Drop parts that are a plus code: `/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}$/i`, also as the first word of a part ("8F5G+2X Pudtol" → "Pudtol").
- Order: name, street, district, city (or subregion). No repeats. At most 3, and the town is always the last one kept.
- Only a town left → "Pinned spot in Pudtol". Nothing → "Pinned spot". Never raw numbers.
- `cleanAddress` is used wherever a stored address is shown (trip, history, receipt, Home card), so old trips read well too. Inputs show the start of the text when not focused.

**Other.** Remove the "Your safety matters" card (makes room for the fare rows). `apply 409 activeTripId` stays. Rebook with `wrong_pickup` opens in pickup mode with the pickup empty. New params `focus`, `destLat`, `destLon`, `destLabel`, `key` parsed by `parseBookingStart()` in `M/lib/rebook.ts`, applied once per key like `rebook`.

### 2.6 The ride: waiting, fare change, arrived, finished (D1, D2, D3)

**[SERVER: trips, 2.1 and 2.4]** The app reads on every trip:

| Field | Meaning |
|---|---|
| `offerPending` | true while a driver is being asked. `status` is then `requested`, and driver, vehicle and km are null |
| `estimatedFareAmount` | what the passenger was shown |
| `fareAmount` | the estimate until accepted, the fixed fare after |
| `distanceKm` | trip leg only |
| `pickupLegKm`, `pickupLegApproximate` | driver's road distance to the pickup, after accept |
| `fareConfirm` | null, or `{ status: "pending"|"kept"|"declined", estimateFareAmount, newFareAmount, expiresAt, secondsLeft }` |

`POST /api/trips/:id/fare-confirm` `{ "decision": "keep" | "cancel" }` → 200 `{ trip, result: "kept"|"cancelled" }` (repeats are 200); 409 `FARE_CONFIRM_CLOSED` = time ran out, kept; 409 `TRIP_CHANGED` = refetch. The driver's distance in the copy is `pickupLegKm`. A declined fare gives `cancelReasonCode: "fare_change_declined"`; the app words it "You did not take the new fare."
Push stays `{ type: "trip_status", tripId, status: "accepted" }`, which already opens `/trip/:id`.

**Trip screen** (`M/lib/trip-view.ts`, pure: `tripView(trip, driver, nowMs)`). Never shows driver data in `matched`, even if an older server or a saved copy has it.

| Status | Title and text | Buttons |
|---|---|---|
| requested | "Finding a c-trike…" "Fare estimate ₱68" | Cancel request |
| requested + `offerPending` (or `matched`) | "Waiting for a driver to accept…" "We've sent your ride to a nearby c-trike." "Fare estimate ₱68" | Cancel request |
| accepted | "Ramon is on the way" "4 min away" · plate, colour · "Fare, pay cash to the driver ₱68" | Track on the map, Message, Call, Cancel ride |
| arrived | "Your c-trike is here" "Ramon · ★ 5.0" · PLATE big · COLOUR big · "Fare (cash) ₱68" · "Check the plate before you get in." | Message, Call, Track, Cancel ride |
| in_progress | "On the way to <place>" "Fare, pay cash to the driver ₱68" | Track, Message, Call |
| completed | "Ride finished" "Total fare, paid in cash ₱68" | View receipt, Book again |
| cancelled | "Ride cancelled" + reason · "No charge" | Book again, Close |

- PIN card (:493-506) deleted, no fallback. Old trips that still have a code: hidden.
- Plate: 40 px bold on white with a navy border, letters spaced for reading aloud. Colour: word first, plus a swatch when the word is known. Missing: "Plate not set. Ask the driver's name first."
- `fareText(trip)`: pesos without ".00"; "—" when null. The words "estimate/estimated" are only possible in `requested` and `matched`.
- Rating: "New driver" when `totalTrips === 0` or rating 0. "1 trip" / "2 trips".
- Distances: "Driver to you 1.5 km" (when known) and "Your trip 2.0 km".
- Map press opens Track only when `canTrack` = driver known and status `accepted | arrived | in_progress`. Otherwise "Open in Maps" stays (allowed by D4).
- Book again on every cancelled or completed c-trike ride, using today's `rebookParams`. After `safety_concern` it is not the main button. The no-driver message stays.
- Poll: 3 s in `requested | matched` and while `fareConfirm` is `pending`; 5 s in `accepted | arrived | in_progress`.
- Receipt lines come from the server ("Driver to pickup", "Trip distance"); the app prints them as sent and shows `pickupKm` when present.
- Rating prompt gets the fare: **[NEED]** `fareAmount: number|null` on the pending-rating item (in neither server design yet). Copy "You paid ₱68 in cash".

**Fare went up.** `M/components/FareConfirmPrompt.tsx`, shown while `fareConfirm.status` is `pending`, mounted once in `M/app/_layout.tsx`, full screen, so it is seen from any screen. It reads the active trip (3 s poll while the active trip is `requested | matched | accepted`).
- "A driver accepted, but from farther away" / "The nearby c-trike was busy, so a driver 3.2 km away took your ride." / "Estimate ₱68" / "New fare ₱82" / "Keep ride · ₱82" / "Cancel, no charge" / "If you do nothing, your ride is kept. 24 s".
- When the estimate was trip-only: second line is "Your estimate did not include the driver's distance to you. This driver is 3.2 km away."
- Countdown from `secondsLeft` on the device's own running clock, never from the phone's date. Vibrates once when it opens. Android Back does nothing.
- Keep → closes at once on 200. Cancel → no reasons sheet; then the cancelled view "Ride cancelled. No charge." 409 → refetch, toast "Your ride was kept at ₱82."
- No signal: "No signal. Your ride is kept unless you cancel in time." Buttons stay; retry on tap.
- `M/lib/passenger-gates.ts`: order becomes `fare_confirm`, `reconsent`, `rating`. Only one full-screen modal at a time.

**Live tracking** (`track.tsx`):
- `M/lib/tracking-retry.ts`: `trackingRetryMs(n)` = 3, 6, 12, 15, 15… s. `useTripTracking` is rewritten on the pattern of `useTripChatStream` (`M/hooks/useTripChat.ts:140-290`): catches a failed ticket, a thrown fetch, a non-200 open and a closed stream. Reconnects at once on `onlineManager` online and on app foreground. Stops on 403, 404 and on `end` with completed or cancelled. Returns `{ location, tripStatus, connected, lastFixAt, state: "live"|"reconnecting"|"stopped" }`.
- `enabled` no longer includes `matched`. The trip query polls every 10 s, or 5 s while the stream is down. Newest wins: once `completed` or `cancelled` is seen from either source, it stays.
- Lost: "Reconnecting… last seen 2 min ago". Vehicle turns grey after 60 s and is removed after 5 min: "We can't see the c-trike right now. You can still call the driver."
- Cancelled: "Ride cancelled" + reason, driver hidden, stream stopped, "Book again" and "Close". The share row stays while a link is active, so "Stop sharing" still works.
- Message opens `/trip/:id/chat`, with the unread badge (`chatEntryVisible`, `unreadCount`). Emergency button unchanged.
- "4 min away" from `pickupEtaSeconds`. Progress bar: accepted 10 %, arrived 45 %, in progress 60 %, finished 100 %.

### 2.7 "Pick me up here" (D6)

One full-screen component, `M/components/RoutePointPicker.tsx`, for e-jeep and e-trike, getting on and getting off:
```ts
interface RoutePointPickerProps {
  service: "ejeep" | "etrike"; purpose: "on" | "off";     // attribution text included
  line: RouteLine | null; stops: MapStopPin[]; initialPoint?: LatLng | null;
  vehicles: MapVehiclePin[];
  minAlongM?: number;                       // getting off: after the pickup
  onPoint(p: RoutePoint): void; onChooseStop(): void; onTellDriver?(): void; onClose(): void;
}
```

| Case | Copy |
|---|---|
| Title | "Where will you get on?" / "Where will you get off?" |
| On the route | "Pick me up here" / "On the route, between stops 3 and 4" |
| Walk | "Walk 350 m to the route" / "The e-jeep doesn't pass where you are. Wait at the green dot and it will pick you up there." / "Pick me up at the green dot" |
| Far (over 2 km) | "You are 5.2 km from this route" / "Tap a spot on the route, or choose a stop." No main button until they tap. |
| Off | "Drop me off here" / "On the route, between stops 5 and 6" |
| Always | "Choose a stop instead ›"; for off also "I'll tell the driver" |
| Step hint | "Next: where to get off" |
| No location | "Tap the map where you will wait." |
| Fix worse than 50 m | "Your location is not exact. Check the dot, or tap the right spot." |
| Two directions (e-trike) | "Which way are you going?" with the two `directionLabel`s |

- Tap anywhere moves the dot. The dot is snapped to the line; the tapped place stays as a small grey mark with a dotted walk line. No dragging.
- No line: the picker never opens. The stop list opens with "Pick-up along the road is not ready yet. Choose a stop."

**E-jeep [SERVER: LGU, 2.3]** `POST /api/fixed-loop/pickups`:
`{ runId, requestId, people, pickup, dropoff }`, where each point is `{kind:"spot", lat, lon}` or `{kind:"stop", index, key}`, and drop-off may be `{kind:"tell_driver"}`. 201 new, 200 replay. The server works out the held stops and gives the places, so this path has **no seat picker**: "How many people?" 1 to 10, then the ticket shows "Seat 04" or "Standing".

The old `POST /fixed-loop/reservations` stays for "Reserve a seat" with stops and a chosen seat.

| Answer | Screen |
|---|---|
| `NO_ROAD_LINE` | "Pick-up along the road is not ready yet. Choose a stop." → stop list |
| `TOO_FAR_FROM_ROUTE` + `nearest` | dot moves to `nearest`; "We moved the dot onto the route. Check it." |
| `ALREADY_PASSED` | "The e-jeep has already passed there. Choose a spot ahead, or the next trip." |
| `WRONG_WAY` | "This trip goes the other way." + button "See trips going there" |
| `FULL` | "The e-jeep is full." + the next departure |
| `STOPS_CHANGED` | refetch routes, clear the points: "The route changed. Check your spot again." |
| `PICKUP_CLOSED` | "This trip is closed. Choose another." |
| `ALREADY_BOOKED` | opens the ticket they already have |

- **Which trip is booked:** the tapped e-jeep's `runId`. From a map tap: the running e-jeep that still has the spot ahead, else the next departure going that way. If both directions fit: "Going to: Luna / Pudtol".
- "I'll tell the driver" holds the place to the last stop. The screen says "Your place is kept until the last stop."
- Drop-off must be at least 50 m after pickup; the picker does not offer less.
- Ticket: `pickup` and `dropoff { kind, lat, lon, label, segment }`, `canCancel`, `boardedAt`, `noShowSource`. Run: `pickupOpen`, `hasRoadLine`.

"Reserve a seat" flow (`FixedLoopBookingScreen.tsx`; a spot in step 3 or 4 sends `/pickups` and skips step 5): 1 "Where are you heading?", 2 "Date and time", 3 "Where will you get on?", 4 "Where will you get off?", 5 "Your seat", then review. For later departures, own position is not offered first when the trip is more than 60 min away; the text is "Tap where you will wait". Review: "Get on: between Payanan Road and Luna NHS". Money: "Pay the operator in cash on the e-jeep." Truck icon → `jeepney`.

**Ticket** (`reservation/[id].tsx`):
- "Track the e-jeep" → new `M/app/reservation/[id]/track.tsx`: `AppMap` with the direction line, stops, my get-on and get-off points, the e-jeep, "Now at Dagupan Gym · 2 stops before you". It only shows the vehicle when *my* run is the active one; else "Your e-jeep leaves at 5:30 PM. It will show here when the trip starts."
- Sharing outside the allowed hour: button off, "You can share your location from 4:30 PM".
- Cancel shows when `canCancel ?? run.bookingOpen`. Under it: "You can cancel until you are on board." This replaces the "Cancelling closed at 5:30 PM" text from the review, because cancelling no longer closes at departure.
- `no_show` with `noShowSource: "run_end"`: "The trip ended before the driver marked you on board." Not the word "no-show".

**E-trike [SERVER: LGU, 2.6]** `POST /api/etrike/waits` `{ routeId, clientRequestId, spot: { lat, lon, nextStopId } }`, or `stopId` as today. Never both.
- `nextStopId` = the stop **after** the point (`afterStop + 1`, wrapping to the first). The app sends it whenever it knows the direction. With the stop before, the wait would end before the e-trike got to the person.
- 409 `DIRECTION_NEEDED` + `options` → "Which way are you going?" with the two labels, then send again with a new `clientRequestId`. `TOO_FAR_FROM_ROUTE` and `NO_ROAD_LINE` as for the e-jeep. `ACTIVE_TRIP` and `ALREADY_WAITING` as today.
- `EtrikeWait.spot { lat, lon, label }` is shown on the map and in the panel. `etaToMySpotSeconds` gives "3 min to you".
- Old driver app: the server counts the person at the next stop. No change needed.

E-trike route screen: map fills the screen, sheet with the ETA line, stop list in the sheet, and a **pinned bottom bar** with "I'm waiting here" (or the live wait) above the navigation bar.
- Waiting: "The driver can see you're waiting" / "Between Stop 3 and Stop 4 · 18 min left" / "Cancel".
- Another spot chosen while waiting: "Move my wait here?" → cancel, then create. If the create fails: "Your old wait ended. Tap I'm waiting to try again."
- Waiting on another route: "You are waiting on <route name>." "Open that route" / "Cancel that wait".
- Far (over 2 km): "You are 5.2 km from this route. Tell the driver you're waiting there anyway?" "Yes, I'm going there" / "Not now".
- Static data from the saved `/map/routes`, so the route opens with no signal: "No signal. Last updated 4:43 PM." Vehicles, ETAs and waiting numbers are hidden, not old. "I'm waiting" is off with "You need signal to tell the driver."
- Route with no polyline: stops joined by a dotted line, "The road line is not ready. Stops are correct." and stop-based waiting only.

### 2.8 Chat photos (D5)

**[SERVER: trips, 2.6]**
- `POST /api/trips/:id/messages/photo?clientMessageId=<uuid>`, raw JPEG bytes, `Content-Type: image/jpeg`. 201 or 200 `{ message, idempotentReplay }`. 400 `PHOTO_INVALID`, 413 `PHOTO_TOO_LARGE`, 415 `PHOTO_TYPE_UNSUPPORTED`, 409 `CHAT_CLOSED`, 429 `CHAT_PHOTO_LIMIT` (20 photos a trip).
- A photo arrives as `kind: "text"` with `photo: { width, height }` and the body "Sent a photo. Update the app to see it.". **The app must look at `photo` before `kind`**, in the bubble, the unread preview, the screen-reader text and `isChatMessage`; otherwise it shows the fallback sentence to itself.
- `GET /api/trips/:id/messages/:messageId/photo` with the normal Authorization header. 404 `PHOTO_NOT_FOUND` → "Photo removed".

**App**
- `M/lib/photo-shrink.ts`: `shrinkSteps(w, h)`, same steps as the driver app: long side 1600 at 0.7, 1280 at 0.6, 1024 at 0.5, 800 at 0.5. Take the first at or under 300 KB, else the last if under 600 KB, else "This photo is too big. Choose another." Re-encoding removes location data and must leave the picture upright, because the server drops the turn tag (check on the phone). Refuse over 32 megapixels or 15 MB, as `ProfilePhotoEditor.tsx` does.
- `M/lib/chat-photo.ts`: pick, shrink, copy to `chat-photos/<clientMessageId>.jpg` in the app's document folder, upload the raw file (expo-file-system legacy `uploadAsync`, `BINARY_CONTENT`), delete.
- Outbox: `OutboxKind` adds `"photo"`; `OutboxItem` adds `fileUri`, `photoWidth`, `photoHeight` (all nullable; storage version stays 1). `"photo"` is a kind on the phone only. Backoff, replay and close rules are unchanged. Two lanes, as in the driver app: one photo and one other message may be in flight, so a slow photo never holds back a text. At most 3 photos wait per trip. Upload time limit 60 s. The file is deleted on sent, discard, close, sign-out and after 24 h; files with no outbox item are swept at start.
- Composer: camera and gallery buttons, 48 dp, left of the box; off when `composerState().canSendPhoto` is false (same rule as quick replies). Labels "Take a photo", "Choose a photo".
- Preview: "Send this photo?" / "Send photo" / "Retake" or "Choose another" / "Cancel".
- Bubble: 200 dp thumbnail, "Sending…", "Not sent — tap to retry". Tap = full screen, pinch to zoom, Close. Screen reader: "Photo from Ramon, 4:43 PM".
- Loading: `expo-image` with an Authorization header and `cachePolicy="memory"`, so received photos are never kept on the phone. The only photo file on disk is the person's own unsent one, until it is sent. No signal: "Photo · needs signal to open". 401: get a new token once, retry.
- Camera permission is asked on the first camera tap only. Refused: "Turn on the camera in your phone settings, or choose a photo instead." with "Open settings".
- Android may close the app while the camera is open: on chat open, read `ImagePicker.getPendingResultAsync()` and show the preview if it was for this trip (trip id saved before launch).
- `app.json`: `cameraPermission: "Take a photo to send to your driver."`, `photosPermission: "Choose a photo for your profile or to send to your driver."` This is a native change, so it needs a new APK. READ_MEDIA_* stay blocked (the system picker needs none).

### 2.9 Session, signal, wording (D10)

- `AuthContext.tsx:69-70`: `await getAccessToken(); setAuthed(hasSession());`. A 401 still clears the session and opens login. Start-up waits at most 5 s for the token, then opens with saved data.
- Offline with no saved profile: name area shows "Passenger"; nothing forces a sign-out. Re-consent and rating gates already wait for fresh data.
- Sign in, sign up, forgot password: `offlineAwareErrorMessage`. Forgot password: say sent only on 200.
- Words: the phone has **"No signal"**; drivers and vehicles are **"offline/online"**. `OFFLINE_ACTION_MESSAGE` = "No signal. Try again when you have signal." Banner = "No signal. Showing saved information." Chat `OFFLINE_TEXT` = "No signal. Messages will send when you have signal."
- Sign out asks "Sign out?" "You need signal to sign in again." "Sign out" / "Stay".
- Banner height counts in the map's top inset (U47).
- "pilot" never reaches a passenger: **[NEED]** default label in `S/lib/service-area.ts:34` → "Pudtol–Luna service area". The env value in production may also say pilot; the owner should check it.

### 2.10 Profile and FAQ (D8)

Profile order: photo and name; **HELP & SAFETY**: "Common questions (FAQ)" / "How to ride, fares, booking, account" → `/faq`; "Contact support" / "Email the MOVE Apayao team"; "Report a ride issue"; "Send feedback" / "App bugs and suggestions". **ACCOUNT**: "Edit profile", "Privacy & security". **LEGAL**. Sign out.
No email app on the phone: alert "Email us at support@moveapayao.com". The same address is shown as selectable text at the foot of the FAQ.

`M/app/faq.tsx` (registered in `_layout.tsx`), `M/lib/faq.ts`:
```ts
type FaqGroupId = "ejeep" | "etrike" | "ctrike" | "account";
type FaqItem = { id: string; q: string; a: string; keywords?: string[] };
export const FAQ_GROUPS: { id: FaqGroupId; title: string; items: FaqItem[] }[];
searchFaq(query: string, group: FaqGroupId | null): { group: FaqGroupId; items: FaqItem[] }[]; // every word must match q, a or keywords; ignores case, accents, hyphens
```
Title "Common questions"; box "Search questions"; chips E-jeep / E-trike / C-trike / Account (tap again = all); one answer open at a time; typing searches all groups. No match: "No answer found. Try another word, or contact support." Foot: "Didn't find your answer? Contact support".

**The text**

E-jeep
1. **Do I have to wait at a stop?** No. You can get on anywhere along the e-jeep's route, as long as there's room. Tap "Pick me up here" so the driver can see you. If that button is not showing yet, choose a stop.
2. **Can I get off anywhere?** Yes, anywhere along the route. Choose the spot when you reserve, or just tell the driver.
3. **How do I pay?** Pay the operator in cash on the e-jeep. The app does not take payments.
4. **How do I know when it's coming?** Open Home and tap E-jeep. When it is running you see it move on the map. When it is not, you see the time of the next trip.
5. **How do I reserve or cancel a seat?** Tap E-jeep, choose the date, time and where you get on and off, then choose a seat. There are 19 seats and 10 standing places. To cancel, open My rides and your reservation. You can cancel until you are on board.
6. **What if I'm not there when it comes?** The driver can mark you as not there and give your place to someone else. If you will be late, cancel so another person can ride.

E-trike
1. **What is the e-trike?** An electric tricycle run by the LGU on fixed routes. No booking is needed. You get on along the route.
2. **Where does it go and how much is it?** Tap E-trike on Home and choose a route. You see the road it follows, its stops and the fare. Each route has one fare. Pay on board.
3. **What does "I'm waiting" do?** It shows the drivers on that route where you are waiting. It is not a booking and does not hold a seat. It ends when an e-trike reaches you, when you cancel, or after 20 minutes.
4. **Do students, seniors and PWDs get a discount?** Yes. The discount is given on board, when you pay.

C-trike
1. **How do I book?** Tap "Where to?" on Home and choose where you're going. Check your pickup and the fare, then tap Book a ride. The first available driver takes it.
2. **How is the fare counted?** From where the driver is, to your pickup, then to where you're going. You see an estimate before you book. The fare is fixed when a driver accepts. You pay it in cash at the end.
3. **Why did the fare change?** The nearby driver was busy and one from farther away accepted. If the new fare is more than ₱10 above your estimate, the app asks you first. You can keep the ride or cancel with no charge. If you don't answer in 30 seconds, the ride is kept.
4. **How do I know it's my driver?** When the driver arrives, the app shows the plate number and colour in big letters. Check the plate before you get in. There is no code to give.
5. **Can I cancel?** Yes, any time before the ride starts. There is no charge. Please cancel early so the driver doesn't come for nothing.
6. **Where can I use it?** In the Pudtol and Luna area. Your pickup and destination must both be inside it. Your phone's location must be on.

Account and safety
1. **How do I report a problem?** For something that happened on a ride, open Profile and tap "Report a ride issue". For a problem with the app, tap "Send feedback". In an emergency, call 911.
2. **Who can see my location?** Your c-trike driver sees your pickup point. E-jeep and e-trike drivers see the spot where you asked to be picked up. Your moving location is only shared if you turn it on, or send it in chat. If you share a trip link, the people who have it see the ride until the link ends.
3. **Can I send a photo to my driver?** Yes, once a driver accepts. Open Message and tap the camera or gallery. Only you, your driver and authorised staff can see it. It is deleted after 90 days, unless it is part of a report.
4. **How do I delete my account?** Open Profile, then "Privacy & security", then "Delete account and personal data".
5. **Do I need mobile data?** Yes, to book, cancel, chat and see live rides. With no signal you can still read these answers, your saved rides and the routes.

Driver apps use their own short list. The website FAQ still has the old rules (stops only, estimate) and must be changed at the same time as the release, by whoever owns the website.

---

## 3. Old apps and old servers

| Case | What happens |
|---|---|
| Passenger vc14, new server, driver being asked | Gets `requested` and no driver: the normal searching card, no driver card, no Track button (:276, :431). |
| vc14, no pickup code | `trip.pickupCode &&` hides the card (:493). |
| vc14, fare above +₱10 | No `canConfirmFare` → never asked, kept. It shows the new `fareAmount` as "Estimated fare". |
| vc14 receives a photo | A normal text bubble: "Sent a photo. Update the app to see it." |
| vc14 fare estimate | `fareAmount` includes both legs; it just shows a number. |
| vc14 e-jeep booking and ticket | Unchanged. `pickupName` may read "Between A and B". |
| vc14 e-trike wait | No lat/lon → stop-based, as today. |
| New app, **old server** | Should not happen: the server is deployed first. If it does: `/map/*` 404 → "Can't update live rides" and the three buttons open their screens; missing trip fields read as null or false; missing `canCancel` → `bookingOpen`. |
| Old LGU driver app and a point pickup | Boards at `pickupIndex` (stop before), as today. |
| Old C-trike driver app, new passenger | No PIN needed; its PIN box is ignored by the server (D1). |
| App downgraded | Unknown outbox kinds are dropped (`chat-core.ts:390`); the photo is lost, text is kept. |
| Existing saved cache | `v1` removed on first start. First start after the update therefore needs signal once to show history. |

---

## 4. Edge cases and races

1. **Fare question ends while Keep or Cancel is travelling.** Server decides. Cancel too late → 409, ride kept, toast. Never show "cancelled" before a 200.
2. **App closed during the 30 s.** Push opens the trip; if time ran out the trip shows the kept fare and "The fare is ₱82. A driver came from farther away."
3. **Two phones, same account.** Same answer twice is fine; different answers: first wins, second gets 409.
4. **Driver cancels while the question is open.** `fareConfirm` is no longer `pending`; the prompt closes.
5. **Estimate shown, then the near driver leaves.** `shownFareAmount` keeps the promise to the passenger: anything over +₱10 asks.
6. **No driver online at estimate time.** Nearly every accept will be more than ₱10 above (₱8 a km, so past 1.25 km). The question will be common then. That is right, because the first price was for the trip only; the special second line explains it.
7. **Terminal queue goes first, not the nearest driver** (terminal mode in dispatch). The server estimates from the nearest one, so inside a terminal the fare can differ by up to the terminal's size. Accepted; see conflicts.
8. **Tapped c-trike goes offline.** Estimate falls back to `nearest`; the pop-up shows "from ₱40", then "This ride is no longer online."
9. **Typing during a place lookup; two searches out of order; fix arrives after X.** Sequence numbers and origin `cleared` (2.5).
10. **Book double-tapped or retried.** Single flight and the same `clientRequestId`, as today; the id changes when point, count or shown fare changes.
11. **Live poll answers out of order.** Older `generatedAt` is dropped. An SSE point older than the shown one is dropped.
12. **Phone clock wrong.** Freshness uses server times only; the 30 s stale rule and countdowns use elapsed device time.
13. **Signal drops with a pop-up open.** Vehicle removed, pop-up becomes "Can't update live rides"; "Reserve a seat" still opens the timetable.
14. **Loop changed by an admin** after the routes were saved. Booking gets 409 `STOPS_CHANGED`, `NO_ROAD_LINE` or `TOO_FAR_FROM_ROUTE` → refetch routes, "The route changed. Check your spot again.", points cleared.
15. **E-jeep passes while the person is choosing.** 409 `ALREADY_PASSED` → "The e-jeep has already passed there. Choose a spot ahead, or the next trip."
16. **E-jeep fills up while choosing.** 409 `FULL` → "The e-jeep just filled up. Next trip leaves at 8:30 AM."
17. **Trip that kept its old stops after an admin edit.** `hasRoadLine` false on that trip although the direction has a line → stop list for that trip only.
18. **Same road out and back (e-trike).** Ask the direction. Never guess.
19. **Point next to the first or last stop.** Before the first stop clamps to it; after the last stop is not offered for getting on.
20. **Moving a wait: cancel worked, create failed.** Say so (2.7). Never show the old wait as active.
21. **Wait ends when a c-trike is booked** (server rule today). Home card disappears at the next poll; booking success also refetches it.
22. **Ticket for tomorrow and a c-trike now.** Trip first, "+1 more".
23. **Trip cancelled while on the tracking screen, stream down.** The 5 s poll finds it. A late `accepted` event cannot bring it back.
24. **401 on the tracking ticket.** `getAccessToken` refreshes; if the session is really dead, `onSessionChange` opens login.
25. **Photo taken, chat closes before it is sent.** Item fails "Not sent — chat closed", file deleted on discard.
26. **Phone storage full.** Copy fails → "Your phone is out of space. The photo was not sent."
27. **Photo from another account's session.** Outbox owner rule already blocks it; sign-out deletes the files.
28. **Very large text.** Service buttons stack to one column at font scale over 1.3; sheets scroll; main buttons stay pinned.
29. **Small phones (640 dp high).** Sheet never over 60 % of the height while the map is needed.
30. **Offline start with a dead token.** Opens signed in with saved data; at the first request with signal the 401 signs out and clears saved data.
31. **Map key or Play services missing.** `AppMap` shows a plain background after 8 s without `onMapReady`: "The map did not load." Everything in the sheet still works.
32. **Rating prompt while the fare question opens.** The gate order shows the fare question; the rating returns after.

---

## 5. Build tasks, in order

Each: tests first, then `pnpm --filter @workspace/mobile test` and `typecheck` (server tasks: the API test run). Screens also get phone screenshots.

| # | Task | Files | Tests and key assertions | Uses → gives |
|---|---|---|---|---|
| P1 | Light map base. **Stop and check on the owner's phone in dark mode.** | `components/map/AppMap.tsx`, `lib/map-style.ts`, `lib/map-tokens.ts` | `map-style.test`: every feature in 2.1 has an explicit colour, no empty style. `map-tokens.test`: icon on pin ≥ 4.5:1, line edge on `#F3F1EA` ≥ 3:1. `map-wiring.test`: only AppMap imports `react-native-maps` (starts with RouteMap allowed, removed in P2) | → AppMap |
| P2 | RouteMap on AppMap; insets, numbered stops, navy tracked icon, arrows | `components/RouteMap.tsx`, `lib/map-pins.ts`, `lib/map-arrows.ts` | `map-pins.test`: ordinals, kind colours, "Full" text. `map-arrows.test`: spacing, max 24. Wiring: no `color="#fff"` on `accent` | P1 → all maps fixed |
| P3 | Route geometry | `lib/route-point.ts` | on line; 99 m / 101 m; between i and i+1; out-and-back asks; stop without pin → null; closed loop wraps; walk text rounding | → snapping |
| P4 | Stay signed in offline; signal words; sign-out confirm | `AuthContext.tsx`, `lib/session.ts`, `lib/offline-errors.ts`, `OfflineBanner.tsx`, `lib/chat-copy.ts`, `(auth)/*` | `auth-cache-wiring`: start uses `hasSession()`, no `setAuthed(!!token)`. `session-start.test` with fake fetch: throw → kept, 500 → kept, 401 → cleared. Update `offline.test` strings | — |
| P5 | Positions never saved | `lib/query-persist-rules.ts`, `lib/query-persist.ts`, `app.json` version | `stripLivePositions` nulls location and leaves the input object unchanged; `/api/map/live`, `/api/map/live/c-trikes/x`, nearby and etrike detail not persisted; `/api/map/routes` persisted; key is v2 | — |
| P6 | Active ride card | `lib/active-ride.ts`, `hooks/useActiveRide.ts`, `components/ActiveRideCard.tsx`, `(tabs)/rides.tsx` | order; matched shows no name; ended rides absent; "Right now" at 60 min | — |
| P7 | Home map, counts, filter, empty and offline states | `(tabs)/index.tsx`, `lib/live-map.ts`, `hooks/useLiveMap.ts`; delete `home-cards.ts`, service-choice use | `live-map.test`: stale → no vehicles but lines stay; counts text; toggle; older answer dropped. Wiring: poll is a focus effect with no `AppState.currentState`. Replace the home-cards test | P1–P3, P5, P6; LGU server T8, T9 |
| P8 | Home pop-ups and map-tap actions | `components/home/*`, `lib/home-popup.ts` | copy for each kind; no line → "Choose a stop"; no `runId` or 0 places hides pick-up; "New driver" | P7 |
| P9 | FAQ and Profile order | `lib/faq.ts`, `app/faq.tsx`, `(tabs)/profile.tsx`, `_layout.tsx` | no "PIN" or "pilot" in the text; ids unique; "e jeep" finds "e-jeep"; a keyword finds its answer; no match gives an empty list; Help above Account in source | — |
| P10 | Place labels and typed place | `lib/place-label.ts`, `lib/pickup-precision.ts`, `OnDemandBookingScreen.tsx`, `lib/rebook.ts` | plus codes removed; town kept; "Pinned spot in Pudtol"; `cleared` does not follow GPS; wiring: `runSearch` clears coord; old lookups dropped | — |
| P11 | Two-leg estimate, rows, pop-up estimate | `OnDemandBookingScreen.tsx`, `CtrikeDriverPopup.tsx`, `lib/ctrike-view.ts`, `lib/fare-view.ts` | rows for near / none / approximate; missing new fields → trip only; higher refreshed fare blocks the send; booking body has `shownFareAmount` = the pesos on the button and `canConfirmFare: true`. **Update `final-review-wiring` "setting a point closes the pop-up"** (it pins `popupDriver && !bothSet`) and the C-trike card test | trips server T6. Ship with P13 |
| P12 | Trip screen: no PIN, waiting, big plate, cash words, Book again | `app/trip/[id].tsx`, `lib/trip-view.ts`, `history.tsx`, `RequiredRatingPrompt.tsx`, receipts | `offerPending` and `matched` never yield driver data even when given it; no "estimate" from accepted on; cancelled = "No charge"; no `pickupCode` in source; Book again rules (update the P4 wiring test) | trips server T2, T9 |
| P13 | Fare went up | `components/FareConfirmPrompt.tsx`, `lib/fare-confirm.ts`, `lib/passenger-gates.ts`, `_layout.tsx` | countdown from elapsed time; 409 = kept; trip-only sentence; gate order | trips server T8 |
| P14 | Tracking that recovers | `hooks/useTripTracking.ts`, `lib/tracking-retry.ts`, `app/trip/[id]/track.tsx` | 3, 6, 12, 15, 15; ended state is final; thrown fetch schedules a retry (fake); not enabled in matched; wiring: no "future update" | P2 |
| P15 | Chat photo engine | `lib/chat-core.ts`, `chat-outbox-engine.ts`, `chat-outbox.ts`, `lib/photo-shrink.ts`, `lib/chat-photo.ts` | photo survives save and load; same id on retry; file removed on sent, discard, sign-out; old items still parse; steps stop at 300 KB; a text is sent while a photo uploads; `photo` wins over `kind: "text"` | trips server T11 |
| P16 | Chat photo screens | `app/trip/[id]/chat.tsx`, `components/ChatPhoto*.tsx`, `app.json` | `composerState` closed → no photo; preview words; memory cache only (wiring) | P15. **New APK** |
| P17 | Point picker | `components/RoutePointPicker.tsx`, `lib/route-point-copy.ts` | all rows of the 2.7 table; far has no main button; off must be after on | P1, P3 |
| P18 | E-jeep booking by point and on a running trip | `FixedLoopBookingScreen.tsx`, `FixedLoopVehicleCard.tsx`, `lib/ejeep-booking.ts`, `lib/api-client-react/src/fixed-loop.ts` | spot → `/pickups`, stop + seat → `/reservations`; body holds the snapped point; which trip is chosen; no line → stops; each 409 has its copy; no `truck` in source | P17; LGU server T4 |
| P19 | Ticket tracking, share hour, cancel text | `app/reservation/[id].tsx`, `app/reservation/[id]/track.tsx`, `PassengerLocationSharing.tsx`, `_layout.tsx` | other run's vehicle never shown; share time text; `canCancel` fallback; `run_end` wording. **Update the "Track the E-jeep opens /ejeep" wiring test** | P2 |
| P20 | E-trike screen | `app/etrike/[id].tsx`, `EtrikeWaitPanel.tsx`, `lib/etrike-wait.ts`, `lib/etrike-route.ts` | point → next stop id; request id changes with the point; other-route text names it; offline hides ETAs; keep the preselect wiring test | P17; LGU server T7 |
| P21 | Remaining words: report page, plural, "0.0", 911 row, account errors | `report.tsx`, `account.tsx`, small files | `words-wiring.test`: no "pilot", "available in a future update", "You're offline" in passenger source | all |
| P22 | Whole-app check on the phone | none | light map in dark mode; airplane-mode start; lost signal on tracking; photo round trip with an old driver app; large text; 3-button navigation bar | all |

---

## 6. Conflicts and decisions that need care

1. **Running e-jeep and "Pick me up here".** The approved drawing allows it, but booking and cancelling close at departure today. The LGU server design opens both through `/pickups`. The LGU *driver* design still says booking closes at departure (its edge case "Passenger books the last place"): it must expect new bookings while on the road, and a hop can then get "full".
2. **Stop before or after a point.** D6 says "occupies from i". True for getting on an e-jeep. Getting off holds through the stop after, and an e-trike wait is stored under the next stop. The server design agrees; the LGU driver design asks for `afterStopId`, which the server does not send (`nextStopId`).
3. **Pop-up estimate.** Pins and pop-up are hidden today once both points are set. D2 needs them kept.
4. **What +₱10 is compared with.** Must be the price shown (`shownFareAmount`), not a new one. Agreed in the trips server design.
5. **OSRM or Google for the trip leg.** `/fare-estimate` uses Google Routes and returns 503 when it fails. D2's "× 1.3" fallback covers **the pickup leg only**. With Google down nobody can book: "We can't get the fare right now. Try again in a minute."
6. **Terminal queue.** Estimate = nearest driver, but a pickup inside a terminal goes to the queue first. Small difference; left as decided.
7. **Names differ between designs.** The C-trike driver design uses `pickupKm`, `pickupKmApprox`, `fareCheck`, `FARE_CHECK_PENDING`, `fare_not_accepted` and a message kind `photo`. The trips server design uses `pickupLegKm`, `pickupLegApproximate`, `fareConfirm`, `FARE_CONFIRM_PENDING`, `fare_change_declined` and `kind: "text"` with `photo`. This file follows the server. The driver app must too. The LGU driver design also expects `/public/service-map` lines and `waitingPoints`, where the server has `lines` on the operator call and `spotWaits`.
8. **E-jeep lines do not exist in production** (4 stops have no coordinates, and an admin must then confirm the road). "Pick me up here" for the e-jeep stays hidden until an admin sets the stops. Home then shows no e-jeep line, only the stops that have a pin.
9. **Light map is not proven** until P1 is checked on the phone.
10. **Privacy notice and data-safety form** must mention chat photos, camera, and live c-trike positions on Home for every signed-in passenger. Draft note only; approval is the owner's.
11. **Shared files.** Chat outbox and copy exist in both apps as separate copies. Passenger edits only `artifacts/mobile`. `lib/api-spec` and the generated client are touched by every area: merge the spec first, generate once.
