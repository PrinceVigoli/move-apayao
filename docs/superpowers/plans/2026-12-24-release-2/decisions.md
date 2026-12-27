# Release 2 — controller decisions (binding unless the code proves one impossible)

Sources of truth, in order: owner words in `app-requirements` (quoted below), the approved mockups
`C:/mva/.superpowers/mockups-2026-12-24.html` (all 8 sections approved AS DRAWN, with every "Your calls" suggestion),
then this file. Findings list: `C:/mva/.superpowers/FINDINGS.md`.
Code: `C:/mva` (branch feat/release-2 = production main + unpushed driver, passenger, offer-timer and walk-up work).

General: old apps stay in the field (LGU vc11, C-trike vc8, Passenger vc14 and older). Every server change is
additive and must keep old apps working. No new npm package unless unavoidable; name it and say why.
Migrations are additive only. Screens are for non-technical drivers: few words, big targets, no jargon, never "pilot".
Buttons must clear the phone's navigation bar. English copy. Never "expected/estimated" fare on a finished trip.

## D1 PIN (section 2)
/trips/:id/start no longer needs or checks pickupCode; it ignores one if sent. New trips get no code. Driver: one button
"Passenger on board · Start trip" with a single "Start the trip?" confirm. Passenger: PIN card gone, big plate + colour.
No-show cancel unchanged.

## D2 Fare = driver → pickup → destination (section 5)
Same formula and policy, km = pickup leg + trip leg. Walk-ups unchanged.
- Estimate: road km (OSRM) from the nearest eligible ONLINE c-trike to the pickup. None online: trip leg only, and the
  screen says the driver's distance to the pickup is added when one accepts.
- At OFFER time the server works out the offered driver's road km to the pickup and the resulting fare, stores both, and the
  driver sees exactly those (TO PICKUP km, TRIP km, FARE). Accept fixes that same fare; it is never recomputed after.
- OSRM down/slow (short timeout, outside any DB lock/transaction): straight line × 1.3, flagged as approximate.
- Fixed fare > estimate + ₱10: passenger is asked "Keep ride · ₱X" / "Cancel, no charge"; 30 s, no answer = kept.
  The driver sees "Waiting for the passenger to OK the new fare" and cannot start meanwhile. Old passenger apps cannot answer, so = kept.
  Else fixed silently. A cancel here is free and does not count against either side.
- c-trike pop-up: "About ₱X to your pickup and trip" once a destination is set.

## D3 Waiting stage (section 5)
While an offer is out (status matched) the passenger sees "Waiting for a driver to accept…", never the driver's name, plate, photo,
position or a Track button. Enforce on the SERVER too (API + tracking stream + share links), without breaking old apps.

## D4 No Google Maps button (section 3)
C-trike Driver trip panel, navigation screen and "Navigation unavailable" card: removed for pickup and drop-off. Route failure: ONE card
"Route not loading", distance + compass direction, dotted straight line, "Try again". LGU stop rows, Charging tab and the passenger
"Open in Maps" stay.

## D5 Chat photos (section 4)
Both apps: camera and gallery buttons, preview "Send this photo?" (Send photo / Retake or Choose another / Cancel), full-screen view.
Images only, shrunk to about 300 KB on the phone; server checks real file type and size, strips location metadata, stores privately,
serves only to the two riders and to staff in scope (every staff view audited), deletes with the chat (90 days; kept while an incident is open),
and with account erasure. Driver camera/gallery lock while moving exactly as typing does ("Pull over to send a photo").
Old apps must show something sensible for a photo message.

## D6 E-jeep hop on / off anywhere (section 6)
- Driver big buttons "+ 1 hopped on" / "− 1 got off", one tap each, anywhere on a running trip, few-second "Undo"; server gives the first free
  seat, then standing; idempotent per tap (weak signal, double taps); "Full" at 29. Never refused because of GPS.
- Booked passenger card opens by itself near them: "Hopped on" / "Not here" / "Later". Boarding works at any place in the run, before or
  after the booked stop. An unanswered booking no longer blocks moving to the next stop. Seat stays held until boarded, "Not here", or run end.
- Passenger: "Pick me up here" (own position or a tapped point) and the same for getting off, or "Choose a stop instead", or "I'll tell the driver".
  On the route = within 100 m of the road line; farther → nearest point + walking distance.
- Old stop-based booking keeps working. Seat segments still use stop indexes: a point between stop i and i+1 occupies from i.
- Road line: stored per direction on the e-jeep service, built from the stop coordinates through OSRM when an admin saves the stops (dashboard
  e-jeep stops editor shows it on the map). 4 stops have no coordinates in production today, so with no line the app must still work
  stop-based and hide "Pick me up here" with a short reason. UPDATE (owner, 2026-12-24, after this file was first written): the e-jeep road IS the older saved loop, loop_routes id 1 ("Pudtol-Payanan Loop", 28.4 km, encoded polyline, one full loop Pudtol → Payanan → Capitol → ASC → Tumog → Pudtol). Use it as the e-jeep service line: copy it per direction (split at ASC) through an explicit, repeatable admin step or data migration that finds it by content, never by assuming id 1. An admin rebuild from stops through OSRM stays possible. 4 stop coordinates are still coming.
- E-trike gets the same "Pick me up here" for "I'm waiting" (wait at a point on the route; driver sees it on the map).

## D7 Passenger live map home (section 7)
Home = full map with online e-jeeps, e-trikes, c-trikes (own icon + colour each), loop lines, three service buttons with online counts that
filter, bottom sheet "Where to?", per-vehicle pop-ups, empty state with the next e-jeep departure, "Can't update live rides" when offline with
stale vehicles removed. An active ride/ticket/wait must show on Home (review finding). Map always light. Static routes and live vehicles are separate
calls: routes can be saved on the phone, positions never. Only first names; same privacy as the existing pop-up.

## D8 FAQ (section 8)
Passenger Profile → "Common questions (FAQ)": grouped, search, accordions, offline (text inside the app), contact support link. "Help & safety"
group moves above Account. Short FAQ in both driver apps too. English only now. Text must match the NEW rules (no PIN, hop on anywhere, fare parts).

## D9 Driver home map-first (section 1)
As drawn, both driver apps, incl. LGU e-trike and e-jeep panels as small overlays with details in a pull-up sheet.

## D10 Serious fixes, same release
SOS tap feedback + readable SOS buttons (both driver apps); loud repeating sound for a ride offer while the app is open; typed place must drop the old
pin/fare; offline start keeps the passenger signed in; cancelled state on live tracking (and working Message button there, reconnect that keeps trying);
LGU no-signal: never "nothing here", e-trike route saved on the phone. Also do, where the screen is being rebuilt anyway: plus-codes stripped from addresses,
"Pay ₱X cash" copy, "Collect ₱X cash" at finish, ₱0-while-unknown earnings, "No signal" vs "offline" wording, "1 trip" plural, "0.0" rating, decline has a way back,
readable vehicle marker (dark icon on lime), driver map normal style instead of satellite, e-jeep icon instead of truck.

## Out of scope
Pushing, deploying, publishing, legal text approval (draft notes only), iOS.

## PACKAGES (owner, 2026-12-24)
Approved for artifacts/driver: expo-image-picker (~17.0.11) and expo-image-manipulator (~14.0.8), the same versions as artifacts/mobile. No other new package is approved (expo-audio is NOT approved; ask first).
