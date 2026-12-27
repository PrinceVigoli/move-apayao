import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MIN_TARGET, radius, spacing, type, type TypeVariant } from "../constants/theme";
import { tripSheetMaxHeight } from "./home-view";

// Phone test fixes, 2026-12-23. Source checks: these screens need React
// Native, which these node tests cannot load.
const read = (path: string) =>
  readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const booking = () => read("../components/OnDemandBookingScreen.tsx");

test("P2: the booking sheet has no pilot banner", () => {
  assert.doesNotMatch(booking(), /Pilot:/);
  assert.doesNotMatch(booking(), /pilotNotice/);
});

test("P6: the c-trike card has its name in words only: no truck, and no sign that takes room", () => {
  const card = booking().match(/<Card\b[\s\S]*?<\/Card>/)?.[0] ?? "";
  assert.match(card, /<AppText variant="bodyStrong">C-trike · first available driver<\/AppText>/);
  assert.doesNotMatch(card, /truck|ListRow|MaterialCommunityIcons|vehicleIconWrap/);
});

test("P1: a failed fare preview shows why (too close, outside the area...)", () => {
  const screen = booking();
  assert.match(screen, /setFarePreviewError\(farePreviewErrorMessage\(error\)\)/);
  assert.match(screen, /\{farePreviewError\}\s*<\/InlineNotice>/);
  // Book failures use the same wording, and a 409 opens the active trip
  // from the ApiError body (not the old `response.data`).
  assert.match(screen, /Alert\.alert\("Booking failed", bookErrorMessage\(error\)\)/);
  assert.match(screen, /const activeTripId = activeTripIdOf\(error\)/);
  assert.doesNotMatch(screen, /error\?\.response\?\.data\?\.activeTripId/);
});

test("P3: the nearby count refreshes on a focus-scoped 15 s timer", () => {
  const screen = booking();
  // One focus effect owns the poll: start on focus, stop on blur.
  const poll =
    screen.match(/useFocusEffect\(\s*useCallback\(\(\) => \{\s*\/\/ Joins a fetch[\s\S]*?\}, \[\]\),\s*\);/)?.[0] ?? "";
  assert.ok(poll, "the nearby poll is a focus effect");
  assert.match(poll, /setInterval\(\(\) => \{\s*if \(inFront\) refresh\(\);\s*\}, CTRIKE_POLL_MS\)/);
  assert.match(poll, /clearInterval\(timer\)/);
  // "In front" starts true on focus and then follows the change events only:
  // a stale AppState.currentState (stuck at "background" on some Android
  // starts) must not stop the poll, and the first refresh is unconditional.
  assert.match(poll, /let inFront = true;\s*refresh\(\);/);
  assert.match(poll, /inFront = isForegroundAppState\(state\);\s*if \(state === "active"\) refresh\(\);/);
  assert.doesNotMatch(poll, /AppState\.currentState/);
  assert.match(poll, /refetchNearbyRef\.current\(\{ cancelRefetch: false \}\)/);
  // No second, React Query-driven poll on the same query.
  const query = screen.match(/useGetNearbyDrivers\([\s\S]*?\n {2}\);/)?.[0] ?? "";
  assert.doesNotMatch(query, /refetchInterval/);
});

test("P3: the location re-check and useScreenVisible ignore a stale AppState.currentState", () => {
  const recheck =
    booking().match(/useFocusEffect\(\s*useCallback\(\(\) => \{[\s\S]*?LOCATION_RECHECK_MS\);/)?.[0] ?? "";
  assert.ok(recheck, "the location re-check is a focus effect");
  assert.match(recheck, /let inFront = true;/);
  assert.match(recheck, /inFront = isForegroundAppState\(state\);/);
  assert.match(recheck, /if \(inFront\) void recheck\(\);/);
  assert.doesNotMatch(recheck, /AppState\.currentState/);
  const hook =
    read("../hooks/useTripChat.ts").match(/export function useScreenVisible\(\)[\s\S]*?\n\}/)?.[0] ?? "";
  assert.ok(hook, "useScreenVisible is found");
  // Gaining focus marks the app as on screen; change events keep it current.
  assert.match(hook, /setFocused\(true\);[\s\S]*?setActive\(true\);[\s\S]*?return \(\) => setFocused\(false\);/);
});

const tripScreen = () => read("../app/trip/[id].tsx");

test("P4: a trip that found no c-trike offers Book again with the same points", () => {
  const screen = tripScreen();
  // P12: on every ride that is over (lib/trip-view.ts says when).
  const button = screen.match(/\{view\.bookAgain && \(\s*<Button\s+title="Book again"[\s\S]*?onPress=\{bookAgain\}/)?.[0];
  assert.ok(button, "Book again is shown");
  assert.match(
    screen,
    /router\.dismissTo\(\{ pathname: "\/ctrike", params: \{ \.\.\.rebookParams\(trip, Date\.now\(\)\) \} \}\)/,
  );
  // The booking screen fills them in.
  assert.match(booking(), /const rebook = parseRebookParams\(useLocalSearchParams\(\)\);/);
});

test("P4 copy: the no-driver notice names the booked class, never plain 'trike'", () => {
  const screen = tripScreen();
  assert.match(screen, /\{tripNoDriverMessage\(trip\.requestedClass\)\}/);
  assert.doesNotMatch(screen, /: "trike"/);
  assert.match(screen, /subtitle=\{trip \? tripClassLabel\(trip\) : undefined\}/);
});

test("P5: the close chevron always leaves the trip screen", () => {
  const screen = tripScreen();
  assert.match(screen, /onBack=\{closeTrip\}/);
  const close = screen.match(/const closeTrip = \(\) => \{([\s\S]*?)\};/)?.[1] ?? "";
  assert.match(close, /if \(router\.canGoBack\(\)\) router\.back\(\);/);
  assert.match(close, /else router\.replace\("\/"\);/);
  // A push for the trip already in front refreshes it instead of stacking a
  // second copy under the chevron.
  const push = read("../hooks/usePushNotifications.ts");
  assert.match(push, /if \(isRouteOnScreen\(route, pathnameRef\.current\)\) \{/);
});

// P10: a typed place never books the point that was there before.
const block = (source: string, pattern: RegExp, what: string) => {
  const found = source.match(pattern)?.[0] ?? "";
  assert.ok(found, what);
  return found;
};

test("typing drops the old point and the fare at once", () => {
  const screen = booking();
  const type = block(screen, /const runSearch = [\s\S]*?\n  \};/, "runSearch");
  // The same text (a focus, an echo) changes nothing.
  assert.match(type, /if \(text === \(field === "pickup" \? pickupLabel : dropoffLabel\)\) return;/);
  assert.match(type, /dropPoint\(field, text\)/);
  const drop = block(screen, /const dropPoint = [\s\S]*?\n  \);/, "dropPoint");
  for (const step of [
    'setPickupOrigin("cleared")',
    "setPickupCoord(null)",
    "setDropoffCoord(null)",
    "setFarePreview(null)",
    "bookingRequestIdRef.current = null",
    "lookups.start(field)",
  ]) {
    assert.ok(drop.includes(step), step);
  }
  // X does the same with an empty text.
  assert.match(block(screen, /const clearPoint = [\s\S]*?\n  \};/, "clearPoint"), /dropPoint\(mode, ""\)/);
  assert.match(screen, /disabled=\{!bothSet /);
});

test("a late place, name or search answer is dropped", () => {
  const screen = booking();
  const pick = block(screen, /const pickPrediction = [\s\S]*?\n  \);/, "pickPrediction");
  assert.match(pick, /const isLatest = lookups\.start\(field\);[\s\S]*getPlaceDetails\([\s\S]*if \(!isLatest\(\)\) return;[\s\S]*applyPoint/);
  const apply = block(screen, /const applyPoint = [\s\S]*?\n  \);/, "applyPoint");
  assert.match(apply, /const isLatest = lookups\.start\(mode\);[\s\S]*await labelForCoord[\s\S]*if \(isLatest\(\)\) setLabel\(label\);/);
  assert.match(screen, /if \(latest\) setSearchResult\(/);
  assert.match(screen, /latest = false;\s*clearTimeout\(handle\);/);
});

test("text without a chosen place says what to do, and the own position is one tap", () => {
  const screen = booking();
  assert.match(screen, /Choose a place from the list, or tap the map\./);
  assert.match(screen, /Use my current location/);
  const mine = block(screen, /const useMyLocation = [\s\S]*?\n  \};/, "useMyLocation");
  assert.match(mine, /setPickupOrigin\(null\)/);
  assert.match(mine, /void refresh\(\)/);
});

test("Home's destination is filled in once per tap, and 'Where to?' opens the field", () => {
  const screen = booking();
  assert.match(screen, /const start = parseBookingStart\(useLocalSearchParams\(\)\);/);
  assert.match(screen, /if \(!start\?\.destination \|\| appliedStartRef\.current === start\.key\) return;/);
  assert.match(screen, /dropoffInputRef\.current\?\.focus\(\)/);
  // The names Home sends are the names read here.
  const home = read("../lib/home-popup.ts") + read("../app/(tabs)/index.tsx");
  for (const name of ["destLat", "destLon", "destLabel", "key", "focus"]) {
    assert.match(home, new RegExp(`\\b${name}: `), name);
    assert.match(read("../lib/rebook.ts"), new RegExp(`"${name}"`), name);
  }
});

test("no plus code and no numbers as an address, new or stored", () => {
  assert.match(booking(), /placeLabel\(places\[0\] \?\? null\)/);
  assert.match(booking(), /pickupAddress: bookedAddress\(pickupLabel\)/);
  for (const path of ["../app/trip/[id].tsx", "../app/trip/[id]/track.tsx", "../app/history.tsx"]) {
    assert.doesNotMatch(read(path), /trip\.(pickup|dropoff)Address \|\|/, path);
  }
});

test("the terminal's label, its spoken words and the line in the sheet come from the tested rules", () => {
  const screen = booking();
  assert.match(screen, /waitingLabel: terminalBadge\(t, "ctrike"\),\s*accessibilityLabel: terminalAccessibilityLabel\(t, "ctrike"\),/);
  assert.match(screen, /\{terminalPickupNote\(defaultedLive, "ctrike"\)\}/);
  // Without a label the map draws none, and the flag stays on its place.
  const map = read("../components/map/AppMap.tsx");
  assert.match(map, /anchor=\{\{ x: 0\.5, y: pinAnchorY\(TERMINAL_PIN\.size, pin\.waitingLabel !== ""\) \}\}/);
  assert.match(map, /function PinBadge\(\{ text \}: \{ text: string \}\) \{\s*if \(text === ""\) return null;/);
});

test("a ride that is on now shows on the booking screen too", () => {
  assert.match(booking(), /<ActiveRideCards limit=\{1\} \/>/);
});

// P11: the fare on the button is the fare that is booked.
test("a booking sends the fare and driver distance shown on the button", () => {
  const screen = booking();
  assert.match(screen, /title=\{bookButtonTitle\(farePreview, farePreviewing\)\}/);
  assert.match(screen, /submitBooking\(pickupCoord, dropoffCoord, farePreview\)/);
  const send = block(screen, /const sendBooking = [\s\S]*?\n  \};/, "sendBooking");
  assert.match(send, /\.\.\.shownFare\(shown\)/);
  // P13: this app can show the question about a higher fare.
  assert.match(send, /canConfirmFare: true,/);
  // A new price or distance is a new booking, not a repeat of the last one.
  assert.match(
    screen,
    /bookingRequestIdRef\.current = null;\s*\}, \[routeKey, farePreview\?\.fareAmount, farePreview\?\.pickupLegKm\]\);/,
  );
});

test("an old fare is asked again before booking, and a higher one is never booked unseen", () => {
  const submit = block(booking(), /const submitBooking = [\s\S]*?\n  \};/, "submitBooking");
  assert.match(submit, /Date\.now\(\) - fareAtRef\.current > FARE_MAX_AGE_MS/);
  assert.match(
    submit,
    /await requestFare\(pickupAt, dropoffAt\)[\s\S]*if \(check !== bookCheckRef\.current\) return;[\s\S]*if \(fareWentUp\(shown, fresh\)\) \{[^}]*setFarePreview\(fresh\);[^}]*return;\s*\}/,
  );
  // A failed check books nothing.
  assert.match(submit, /catch \(error: unknown\) \{[\s\S]*?Alert\.alert\([\s\S]*?return;/);
  assert.ok(submit.lastIndexOf("sendBooking(") > submit.lastIndexOf("fareWentUp("));
});

test("a fare that rose behind the pickup question is shown first, not booked", () => {
  const submit = block(booking(), /const submitBooking = [\s\S]*?\n  \};/, "submitBooking");
  assert.match(
    submit,
    /const onButton = farePreviewRef\.current;\s*if \(onButton && fareWentUp\(shown, onButton\)\) \{\s*setFareChangedTo\(onButton\.fareAmount\);[^}]*return;\s*\}/,
  );
  assert.ok(submit.indexOf("farePreviewRef.current") < submit.indexOf("requestFare("));
});

test("a dead connection never leaves the fare, a search or Book waiting forever", () => {
  const screen = booking();
  assert.match(block(screen, /const requestFare = [\s\S]*?\n    \);/, "requestFare"), /answerWithin\(\s*previewTripFare\([\s\S]*ANSWER_TIMEOUT_MS,\s*\)/);
  assert.match(screen, /await within\(\s*searchPlaces\(/);
  assert.match(screen, /await within\(\s*getPlaceDetails\(/);
  // Another place, or leaving, ends a check of the fare at once: button too.
  const drop = block(screen, /const dropBookCheck = [\s\S]*?\}, \[\]\);/, "dropBookCheck");
  assert.match(drop, /bookCheckRef\.current\+\+;\s*setCheckingFare\(false\);/);
  assert.equal(screen.split("dropBookCheck();").length - 1, 2);
  assert.match(screen, /if \(check === bookCheckRef\.current\) setCheckingFare\(false\);/);
});

test("both places set and priced: the places, the note and the whole card are in view above the button on the owner's phone", () => {
  const screen = booking();
  // The page's own styles, for 411 x 891 dp, text size 1.1 and the phone's three buttons (48 dp).
  const stylesOf = (source: string) =>
    new Function(
      "spacing",
      "radius",
      "MIN_TARGET",
      "type",
      block(source, /const styles = StyleSheet\.create\(\{[\s\S]*\}\);\s*$/, "styles")
        .replace("const styles = StyleSheet.create(", "return ("),
    )(spacing, radius, MIN_TARGET, type);
  const s = stylesOf(screen);
  const line = (variant: TypeVariant, lines = 1) => type[variant].lineHeight * 1.1 * lines;
  const noteField = read("../components/DriverNoteField.tsx");
  const n = stylesOf(noteField);
  assert.equal(n.input.padding, 0);
  // The label and the line under it, with the thick edge of a field that has the cursor.
  const note = 2 * (2 + n.box.paddingVertical) + line("caption") + line("body");
  const card =
    2 * (s.vehicleCard.borderWidth + s.vehicleCard.paddingVertical) +
    4 * s.vehicleCard.gap +
    line("bodyStrong", 3) +
    s.fareTotal.borderTopWidth +
    s.fareTotal.paddingTop +
    line("headline") +
    line("bodySm", 2);
  const around = s.sheet.paddingTop + s.slimHit.minHeight + s.bookButton.marginTop + 48 + 48 + spacing.sm;
  // The second field has the thick edge of the place that a tap sets.
  const fields = 48 + 10 + 50;
  const seats = 48;
  const inList = fields + s.list.gap + seats + s.list.gap + note + s.list.gap + card;
  assert.ok(around + inList <= tripSheetMaxHeight(891, 163), `${around + inList}`);
  // From the moment both places are set, so also while the price is asked. Not while
  // typing, and not under the card of a c-trike, which stands on the panel.
  assert.match(
    screen,
    /const maxHeight = typingIn\s*\? sheetMaxHeight\(windowHeight, insets\.top \+ TOP_BARS_HEIGHT, keyboardHeight\)\s*: bothSet && !popupDriver\s*\? tripSheetMaxHeight\(windowHeight, topBarsBottom\)\s*: sheetMaxHeight\(windowHeight, topBarsBottom, 0\);/,
  );
  // The parts that this sum is made of. One gap for the whole list, and no margins beside it.
  assert.match(screen, /contentContainerStyle=\{styles\.list\}/);
  for (const part of ["inputWrapper", "terminalNote", "approxCard", "predictions", "noMatch", "seatRow", "vehicleCard"]) {
    assert.equal(s[part]?.marginTop, undefined, part);
  }
  assert.match(screen, /paddingBottom: \(typingIn \? 0 : insets\.bottom\) \+ spacing\.sm,/);
  assert.match(screen, /<AppText variant=\{i === length - 1 \? "subtitle" : "body"\} style=\{styles\.fareLabel\}>/);
  assert.match(screen, /variant=\{i === length - 1 \? "headline" : "bodyStrong"\}/);
  assert.match(screen, /<AppText key=\{note\} variant="bodySm" tone="muted">/);
  assert.equal(screen.match(/style=\{styles\.bookButton\}/g)?.length, 2);
});

test("the price card with large text: a value that does not fit goes under its label, right as before", () => {
  const screen = booking();
  // With `flex: 1` the label counts as 0 dp wide: the row never breaks, and "5.6 km · about 17 min" leaves it no room.
  assert.match(screen, /fareLabel: \{ flexShrink: 1 \},/);
  assert.match(screen, /fareRow: \{[^}]*flexWrap: "wrap",[^}]*columnGap: spacing\.sm,\s*\},/);
  assert.match(screen, /fareValue: \{ flexShrink: 1, marginLeft: "auto", textAlign: "right" \},/);
});

test("with both places set the handle and the arrow stand in one low row, still 48 dp to touch", () => {
  const screen = booking();
  assert.match(screen, /const slim = bothSet && !sheetCollapsed;/);
  const head = block(screen, /style=\{\[styles\.grabberHit, slim && styles\.slimHit\]\}[\s\S]*?<\/Pressable>/, "the head of the panel");
  // From the edge of the panel to the first field; nothing else stands there.
  assert.match(head, /hitSlop=\{10\}/);
  assert.match(screen, /sheet: \{[^}]*paddingTop: 10,/);
  assert.match(screen, /slimHit: \{ minHeight: 38 \},/);
  // No title then; folded it says where to.
  assert.match(head, /\{!slim && \(\s*<AppText variant="headline"/);
  assert.match(head, /`To: \$\{dropoffLabel\}`/);
});

test("a price that is under the edge of the list comes into view by itself, once for two places", () => {
  const screen = booking();
  assert.match(screen, /const routeKey = `\$\{placesKey\}\|\$\{passengerCount\}`;/);
  assert.match(screen, /if \(controller\.signal\.aborted\) return;\s*setFarePreviewing\(false\);\s*setAnsweredFor\(placesKey\);/);
  assert.match(screen, /const priceFor = bothSet && !typingIn && answeredFor === placesKey \? placesKey : null;/);
  // The first price after an answer without one counts too. Only a drag with the card in the list does:
  // search results are in the same list, before both places are set.
  assert.match(screen, /<PanelList card=\{bothSet\} priceFor=\{priceFor\} fare=\{!!farePreview\}>/);
  const list = block(screen, /function PanelList\([\s\S]*?\n\}\n/, "PanelList");
  assert.match(list, /showPriceEnd\(\(\) => ref\.current\?\.scrollToEnd\(\{ animated: true \}\)\)/);
  assert.match(list, /useEffect\(\(\) => end\.price\(priceFor, fare\), \[end, priceFor, fare\]\);/);
  assert.match(list, /onScrollBeginDrag=\{card \? end\.moved : undefined\}/);
  assert.match(list, /onScrollEndDrag=\{end\.letGo\}/);
  assert.match(list, /onMomentumScrollEnd=\{end\.still\}/);
  assert.match(list, /onContentSizeChange=\{end\.resized\}/);
  assert.match(list, /onLayout=\{end\.resized\}/);
});

test("while an address is typed the panel stands right above the keyboard", () => {
  const screen = booking();
  // The keyboard is measured from the lower edge of the screen, with the phone's bar
  // in it (lib/keyboard-room.test.ts), and the panel begins at that edge. So it
  // leaves its own room for the bar out, and the library gets no offset as in the chats.
  assert.match(screen, /<KeyboardAvoidingView\s+behavior="padding"\s+style=\{styles\.sheetWrap\}\s+keyboardVerticalOffset=\{0\}\s*>/);
  assert.match(screen, /sheetWrap: \{ position: "absolute", left: 0, right: 0, bottom: 0 \},/);
  assert.match(screen, /paddingBottom: \(typingIn \? 0 : insets\.bottom\) \+ spacing\.sm,/);
  // A field that is typed in is always the one that is searched for.
  for (const field of ["pickup", "dropoff"]) {
    assert.match(screen, new RegExp(`setFocusedField\\("${field}"\\);\\s*setSearchField\\("${field}"\\);`));
  }
  for (const end of ["applyPoint", "pickPrediction", "useMyLocation"]) {
    const body = block(screen, new RegExp(`const ${end} = [\\s\\S]*?setSearchField\\(null\\);[\\s\\S]*?set\\w+Label`), end);
    assert.match(body, /Keyboard\.dismiss\(\);/, end);
  }
});

test("while the fare loads the card has its lines already, also in the first moment", () => {
  const screen = booking();
  assert.match(
    screen,
    /const card = farePreview\s*\? fareView\(farePreview\)\s*: farePreviewing \|\| answeredFor !== placesKey\s*\? loadingFareView\(countKnown \? availableCount : null\)\s*: null;/,
  );
  // An old answer of the same question is not kept: it would say for a moment how many were online then.
  assert.match(screen, /placeholderData: keepPreviousData,\s*(\/\/[^\n]*\s*)?gcTime: 0,/);
  // The list of this pickup that came, not the one of the place before, nor one that failed or is not asked
  // any more: only that can say that nobody is online.
  assert.match(screen, /const nearbyKnown = !!nearbyData && !nearbyIsOld && !nearbyLate && !nearbyError && !isDeviceOffline\(\);/);
  // Also when the same two places come back: their old answer is gone.
  assert.match(screen, /useEffect\(\(\) => setAnsweredFor\(null\), \[placesKey\]\);/);
});

test("the number of c-trikes and 'No c-trike nearby right now' wait for a list of the passenger's place", () => {
  const screen = booking();
  assert.match(
    screen,
    /useEffect\(\(\) => \{\s*if \(nearbyKnown\) setCountedAt\(\{ lat: nearLat, lon: nearLon, ms: nearbyUpdatedAt \}\);\s*\}, \[nearbyKnown, nearLat, nearLon, nearbyUpdatedAt\]\);/,
  );
  // Before the phone has a position the list is of the middle of the province.
  assert.match(
    screen,
    /const countKnown = nearbyCountKnown\(\{\s*place: pickupCoord \|\| !isFallback \? \{ lat: nearLat, lon: nearLon \} : null,\s*known: nearbyKnown,\s*asking: nearbyIsOld && !nearbyLate && !isDeviceOffline\(\),\s*countedAt,\s*\}\);/,
  );
  assert.match(screen, /const noMatch = \(countKnown && availableCount === 0\) \|\| unmatched;/);
  assert.match(screen, /<View style=\{\[styles\.countPill,[^\n]*\n\s*\{!countKnown \? \(\s*<ActivityIndicator\b/);
});

test("a list of c-trikes older than 30 seconds says nothing about now, as on Home", () => {
  const screen = booking();
  // While the list of a new pickup loads, the last one that came counts.
  assert.match(
    screen,
    /const nearbyListMs = nearbyIsOld \? \(countedAt\?\.ms \?\? 0\) : nearbyUpdatedAt;\s*const nearbyLate = nearbyNowMs - nearbyListMs >= LIVE_STALE_MS;/,
  );
  // They leave on time, not at the next poll.
  assert.match(
    screen,
    /useEffect\(\(\) => \{\s*if \(!nearbyListMs\) return;\s*const timer = setTimeout\(\s*\(\) => setNearbyNowMs\(Date\.now\(\)\),\s*Math\.max\(0, nearbyListMs \+ LIVE_STALE_MS - Date\.now\(\)\),\s*\);\s*return \(\) => clearTimeout\(timer\);\s*\}, \[nearbyListMs\]\);/,
  );
  // One lost request must not hide them for long: it is given up at the next poll.
  assert.match(
    screen,
    /queryFn: \(\{ signal \}\) =>\s*limited\(\(s\) => getNearbyDrivers\(nearbyAsk, \{ signal: s \}\), LIVE_TIMEOUT_MS, signal\),/,
  );
  // The clock goes on with every poll, also the one at the return to the app.
  assert.match(
    screen,
    /const refresh = \(\) => \{\s*setNearbyNowMs\(Date\.now\(\)\);\s*void refetchNearbyRef\.current\(\{ cancelRefetch: false \}\);\s*\};/,
  );
  assert.match(screen, /ctrikeVehiclePins\(nearbyLate \? \[\] : \(nearbyData\?\.drivers \?\? \[\]\)\)/);
});

test("when the fare did not come, the main button asks again", () => {
  const screen = booking();
  assert.match(screen, /\{canRetryFare \? \(\s*<Button title="Try again" onPress=\{retryFare\}/);
  assert.match(screen, /const canRetryFare = bothSet && !farePreview && !farePreviewing && fareMayRetry;/);
});

test("'Use my current location' never uses an old position, and can be tapped again", () => {
  const screen = booking();
  const mine = block(screen, /const useMyLocation = [\s\S]*?\n  \};/, "useMyLocation");
  // Also while another request is running: the old position is not taken.
  assert.match(
    mine,
    /return;\s*tooOldFixRef\.current = fixedAtMs \?\? 0;\s*if \(!locLoading\) void refresh\(\);\s*\};/,
  );
  // A fresh position that is held back (after a booking, then "Book again")
  // never becomes the pickup: a new one is taken, or the tap would do nothing.
  assert.match(
    mine,
    /if \(!isOldFix\(fixedAtMs, Date\.now\(\)\) && \(fixedAtMs \?\? Infinity\) > tooOldFixRef\.current\) return;/,
  );
  assert.match(screen, /const noNewFix =\s*pickupOrigin === null &&\s*!locLoading &&\s*!isFallback &&\s*\(fixedAtMs \?\? Infinity\) <= tooOldFixRef\.current;/);
  // Also for a pickup from the phone's position, once that is old.
  assert.match(
    screen,
    /const canUseMyLocation =\s*noNewFix \|\|\s*\(pickupOrigin === "gps" \? !locLoading && isOldFix\(fixedAtMs, Date\.now\(\)\) : pickupOrigin !== null\);/,
  );
  assert.match(screen, /\{canUseMyLocation && \(selectMode === "pickup" \|\| !pickupCoord\) && \(/);
});

test("book, ride, back: the next booking starts without the old pickup and takes a new position", () => {
  const screen = booking();
  const send = block(screen, /const sendBooking = [\s\S]*?\n  \};/, "sendBooking");
  assert.match(send, /onSuccess: [\s\S]*?dropPoint\("dropoff", ""\);\s*forgetPickup\(\);[\s\S]*?router\.push/);
  const forget = block(screen, /const forgetPickup = [\s\S]*?\n  \};/, "forgetPickup");
  for (const step of [
    'lookups.start("pickup")',
    "bookingStartedRef.current = false",
    "destinationChosenRef.current = false",
    "settlePickupRef.current = false",
    "terminalDefaultDoneRef.current = false",
    "pinTouchedRef.current = false",
    // Nothing becomes the pickup under the ride: only what comes after they are back.
    "tooOldFixRef.current = Infinity",
    "setPickupCoord(null)",
    'setPickupLabel("")',
    "setPickupFixAccuracyM(null)",
    "setConfirmedPinKey(null)",
    "setPickupOrigin(null)",
  ]) {
    assert.ok(forget.includes(step), step);
  }
  // A pickup placed by hand goes too: no question about where it came from.
  assert.doesNotMatch(forget, /if \(/);
  // The terminal default does not come from an old position either.
  assert.equal(screen.split("(fixedAtMs ?? Infinity) <= tooOldFixRef.current) return;").length - 1, 2);
});

test("back on the screen or in the app, an old pickup is taken again; until then Book asks", () => {
  const screen = booking();
  const back = block(screen, /backRef\.current = \(awayMs\) => \{[\s\S]*?\n  \};/, "the return");
  assert.match(back, /pickupIsOld\(\{/);
  assert.match(back, /confirmed: pinTouchedRef\.current,/);
  assert.match(back, /fixAtMs: pickupFixAtRef\.current,/);
  // The pin stays until the new position is there, but is not booked unseen.
  assert.match(back, /setPickupFixAccuracyM\(null\);\s*setConfirmedPinKey\(null\);/);
  assert.doesNotMatch(back, /setPickupCoord|setPickupLabel/);
  assert.match(back, /tooOldFixRef\.current = fixedAtMs \?\? 0;/);
  // No permission question or new try from here when location is off or not found.
  assert.match(back, /if \(locationView === "ok" && !locLoading\) void refresh\(\);/);
  // While a booking is on its way the pickup stays; it is looked at after a failure.
  assert.match(back, /if \(createTrip\.isPending \|\| checkingFare\) \{\s*missedBackRef\.current = awayMs;\s*return;\s*\}/);
  assert.match(screen, /if \(createTrip\.isPending \|\| checkingFare \|\| missedBackRef\.current === null\) return;\s*backRef\.current\(missedBackRef\.current\);/);
  const focus = screen.match(/useFocusEffect\(\s*useCallback\(\(\) => \{\s*backRef\.current\([\s\S]*?\}, \[\]\),\s*\);/)?.[0] ?? "";
  assert.ok(focus, "it runs on focus");
  assert.match(focus, /if \(state === "active"\) \{[\s\S]*?backRef\.current\(/);
  assert.doesNotMatch(focus, /AppState\.currentState/);
  // "Pickup spot is correct" on a question from before they left books nothing.
  const book = block(screen, /const handleBook = [\s\S]*?\n  \};/, "handleBook");
  assert.match(book, /if \(!pinTouchedRef\.current\) return;\s*setConfirmedPinKey\(key\);/);
  // The new position does not go under the old name, and the question waits for it.
  assert.match(screen, /const firstOfNew = gpsPickupKeyRef\.current === "";/);
  assert.match(screen, /setPickupLabel\(\(label\) => \(firstOfNew \? LOCATING : label \|\| LOCATING\)\);/);
  assert.match(screen, /\{!typingIn && !locLoading && pinConfirmNeeded && pinKey && \(/);
  assert.match(screen, /disabled=\{!bothSet \|\| estimatedFare == null \|\| \(locLoading && pickupOrigin !== "manual"\)\}/);
});

test("a pickup that was set by hand is booked while the phone still looks for its position", () => {
  const screen = booking();
  // The button is on then (above). Nothing after the tap waits for the position, and the pin is not asked about (lib/pickup-precision.test.ts).
  for (const step of ["handleBook", "submitBooking", "sendBooking"]) {
    const body = block(screen, new RegExp(`const ${step} = [\\s\\S]*?\\n  \\};`), step);
    assert.doesNotMatch(body, /locLoading|locationView|fixedAtMs/, step);
  }
  const send = block(screen, /const sendBooking = [\s\S]*?\n  \};/, "sendBooking");
  assert.match(send, /pickupLat: pickupAt\.latitude,\s*pickupLon: pickupAt\.longitude,/);
  // No position yet: how good it is goes along as unknown.
  assert.match(send, /pickupAccuracyForRequest\(\s*isFallback\s*\? null/);
});

test("back at another place, the map is told that the pickup taken again there is a new one", () => {
  const screen = booking();
  const back = block(screen, /backRef\.current = \(awayMs\) => \{[\s\S]*?\n  \};/, "the return");
  // Only a pickup that is taken again. Its accuracy goes along: next to a rough one, an exact one is no other place.
  assert.match(
    back,
    /if \(origin !== null\) \{[\s\S]*?const last = \{ pickup: pickupCoord, accuracyM: pickupFixAccuracyM, confirmed: pinConfirmed \};\s*setPickupPlace\(\(place\) => pickupTakenAgain\(place, last\)\);\s*\}\s*tooOldFixRef/,
  );
  // Said by the passenger: Book holds the pin before they answered.
  assert.match(screen, /const pinConfirmed = pinKey !== null && confirmedPinKey === pinKey;/);
  assert.match(screen, /needsPinConfirm\(\{\s*origin: pickupOrigin,\s*accuracyM: pickupFixAccuracyM,\s*confirmed: pinConfirmed,\s*\}\)/);
  // The pin as it is drawn: a terminal that is set again at the same moment is no other place.
  assert.match(
    screen,
    /useEffect\(\s*\(\) => setPickupPlace\(\(place\) => nextPickupPlace\(place, pickupCoord, pickupFixAccuracyM\)\),\s*\[pickupCoord, pickupFixAccuracyM\],\s*\);/,
  );
  assert.match(screen, /<RouteMap[^>]*?pickupPlaceNo=\{pickupPlace\.no\}/);
  const map = read("../components/RouteMap.tsx");
  assert.match(map, /focus=\{routeMapFocus\(\{[^}]*\n\s*pickupMovesByItself,\n\s*pickupPlaceNo,\n/);
  // Who moves the map after the first new position looks at something there: it is not taken away when a better one comes.
  assert.match(
    screen,
    /const onMapTouch = \(\) => \{\s*if \(pickupFixAccuracyM !== null\) setPickupPlace\(\(place\) => \(place\.before \? \{ \.\.\.place, before: null \} : place\)\);\s*\};/,
  );
  assert.match(screen, /<RouteMap[^>]*?onMapTouch=\{onMapTouch\}/);
  assert.match(map, /onTouch=\{onMapTouch\}/);
});

test("the green bar says what a tap on the map does, only while that helps", () => {
  const screen = booking();
  // An empty pickup is missing, also while the phone still looks for its position.
  assert.match(
    screen,
    /const \{ sets: selectMode, hint: tapHint \} = mapTap\(\{\s*chosen: chosenMode,\s*typed: searchField,\s*pickup: !!pickupCoord,\s*dropoff: !!dropoffCoord,\s*\}\);/,
  );
  assert.match(screen, /void applyPoint\(selectMode, coord, label\)/);
  // That position then leaves the pickup alone (shouldFollowGpsFix, mayApplyTerminalDefault).
  assert.match(
    screen,
    /if \(mode === "pickup"\) \{[^}]*?pinTouchedRef\.current = true;\s*setPickupOrigin\("manual"\);\s*setPickupCoord\(coord\);\s*\} else/,
  );
  const bar = block(screen, /<View\s+pointerEvents=\{tapHint[\s\S]*?place name to set your/, "the green bar");
  // Gone for the eye, the finger and the screen reader.
  assert.match(bar, /pointerEvents=\{tapHint \? "auto" : "none"\}/);
  assert.match(bar, /accessibilityElementsHidden=\{!tapHint\}/);
  assert.match(bar, /importantForAccessibility=\{tapHint \? "auto" : "no-hide-descendants"\}/);
  assert.match(bar, /opacity: tapHint \? 1 : 0/);
  // Its room stays: a map that is framed again only because the bar went would jump.
  assert.doesNotMatch(screen, /\{tapHint &&/);
  // "Pickup spot is correct", on the card and in the question: nothing is being changed any more.
  assert.match(screen, /setSelectMode\("dropoff"\);\s*setConfirmedPinKey\(pinKey\);/);
  assert.match(screen, /setConfirmedPinKey\(key\);\s*setSelectMode\("dropoff"\);/);
});

test("with no position found, the notice asks for a tap for the pickup only while a tap sets it", () => {
  const notice = block(booking(), /\{locationView === "no_fix" && \([\s\S]*?<\/InlineNotice>/, "the notice");
  // One whole text each: the notice puts only a plain string into a text.
  assert.match(
    notice,
    />\s*\{selectMode === "pickup"\s*\? "Could not find your location\. Tap the map or search to set your pickup\."\s*: "Could not find your location\."\}\s*<\/InlineNotice>/,
  );
});

test("when the page asks about the pin, the map shows it", () => {
  const screen = booking();
  assert.match(screen, /const showPin = \(\) => setPinAsked\(\(times\) => times \+ 1\);/);
  assert.match(screen, /<RouteMap[^>]*?pickupAsked=\{pinAsked\}/);
  assert.match(read("../components/RouteMap.tsx"), /focus=\{routeMapFocus\(\{[^}]*\n\s*pickupAsked,\n/);
  assert.match(
    screen,
    /const adjustPin = \(\) => \{\s*showPin\(\);\s*setSelectMode\("pickup"\);\s*setSheetCollapsed\(true\);\s*\};/,
  );
  // Book: before the question, and in its first answer.
  const book = block(screen, /const handleBook = [\s\S]*?\n  \};/, "handleBook");
  assert.match(book, /showPin\(\);\s*Alert\.alert\("Confirm your pickup spot"/);
  assert.match(book, /\{ text: "Adjust pin", style: "cancel", onPress: adjustPin \}/);
  // The notice in the sheet.
  assert.match(
    screen,
    /accessibilityLabel="Adjust the pickup pin on the map"\s*onPress=\{\(\) => \{\s*Haptics\.selectionAsync\(\);\s*adjustPin\(\);\s*\}\}/,
  );
  // Its other button says yes to a pin that can be out of view, and Book asks nothing after that.
  assert.match(
    screen,
    /accessibilityLabel="Confirm the pickup pin is at the right spot"\s*onPress=\{\(\) => \{[^}]*setConfirmedPinKey\(pinKey\);\s*showPin\(\);\s*\}\}/,
  );
});

test("a new search for the position is not called done because the one before it ends", () => {
  // Book and the question about the pin wait for `loading`. A watch that a
  // refresh stops ends after the new search began.
  const hook = read("../hooks/useLocation.ts");
  assert.match(
    hook,
    /\} finally \{\s*(?:\/\/.*\s*)?if \(seq === loadSeqRef\.current\) \{\s*loadingRef\.current = false;\s*if \(mountedRef\.current\) setLoading\(false\);\s*\}\s*\}/,
  );
});

test("a 'No thanks' to Google's better location is not asked again, and GPS alone still finds the pickup", () => {
  // The watch asked first. The second try takes the phone as it is.
  assert.match(
    read("../hooks/useLocation.ts"),
    /getCurrentPositionAsync\(\{\s*accuracy: precise \? Location\.Accuracy\.High : Location\.Accuracy\.Balanced,\s*(\/\/[^\n]*\s*)?mayShowUserSettingsDialog: !precise,\s*\}\)/,
  );
});

test("a booking without an answer that was made all the same is not left in the fields", () => {
  const screen = booking();
  const send = block(screen, /const sendBooking = [\s\S]*?\n  \};/, "sendBooking");
  assert.match(send, /if \(mayHaveWorked\(error, wasDisconnected\)\) unansweredRef\.current\.set\(clientRequestId, routeKey\);/);
  // "No booking was created": the server looked for this same request first.
  assert.match(send, /if \(\(error as \{ status\?: unknown \} \| null\)\?\.status === 503\) unansweredRef\.current\.delete\(clientRequestId\);/);
  // An answer settles it: a later "No signal" is not about this booking.
  assert.match(send, /onSuccess: \(res\) => \{\s*unansweredRef\.current\.clear\(\);/);
  // The list the ride card asks for says so; no request of its own.
  assert.match(screen, /useListTrips\(\s*\{ limit: 5 \},\s*\{ query: \{ queryKey: getListTripsQueryKey\(\{ limit: 5 \}\), enabled: false \} \},?\s*\)/);
  const late = block(screen, /const booked = tripList[\s\S]*?\}, \[tripList, createTrip\.isPending\]\);/, "the late answer");
  // Only the same trip: other points are a new booking.
  assert.match(late, /if \(sentKey !== routeKey\) return;\s*dropPoint\("dropoff", ""\);\s*forgetPickup\(\);\s*backRef\.current\(0\);\s*setPassengerCount\(1\);\s*setSelectMode\("dropoff"\);/);
});

test("a booking without an answer is never called failed: the ride may be booked", () => {
  const screen = booking();
  const tell = block(screen, /const tellNoAnswer = [\s\S]*?\n  \};/, "tellNoAnswer");
  // It shows on this screen, or they opened it from there: no message then.
  // The list as it is now, not the one from when Book was tapped.
  assert.match(tell, /queryClient\s*\.getQueryData<typeof tripList>\(getListTripsQueryKey\(\{ limit: 5 \}\)\)/);
  assert.match(tell, /unansweredRef\.current\.has\(trip\.clientRequestId \?\? ""\) && trip\.status !== "cancelled"/);
  assert.match(tell, /if \(!made\) Alert\.alert\(NO_ANSWER_TITLE, NO_ANSWER_BOOK\);/);

  // Only a request that may have left the phone: read before it is sent.
  const send = block(screen, /const sendBooking = [\s\S]*?\n  \};/, "sendBooking");
  assert.ok(send.indexOf("const wasDisconnected = isDeviceDisconnected();") > 0);
  assert.ok(send.indexOf("const wasDisconnected = isDeviceDisconnected();") < send.indexOf("createTrip.mutate("));
  // Also when an earlier Book had no answer and this one had no signal, or the
  // fare check before it had none.
  const noAnswerYet = /if \(gotNoReply\(error\) && unansweredRef\.current\.size > 0\) \{\s*tellNoAnswer\(\);\s*return;\s*\}\s*Alert\.alert\(\s*"Booking failed"/;
  assert.match(send, noAnswerYet);
  assert.match(block(screen, /const submitBooking = [\s\S]*?\n  \};/, "submitBooking"), noAnswerYet);
});

test("a booking without an answer that is cancelled already keeps the places for a new one", () => {
  const late = block(booking(), /const booked = tripList[\s\S]*?\}, \[tripList, createTrip\.isPending\]\);/, "the late answer");
  // The same request id would only bring the cancelled ride back; the id of
  // another booking that is on its way stays.
  assert.match(
    late,
    /if \(booked\.status === "cancelled"\) \{\s*unansweredRef\.current\.delete\(sentId\);\s*if \(bookingRequestIdRef\.current === sentId\) bookingRequestIdRef\.current = null;\s*return;\s*\}/,
  );
  assert.ok(late.indexOf('"cancelled"') < late.indexOf("dropPoint("), "before the fields are emptied");
});

test("after a booking the destination is emptied, and a late name cannot fill it", () => {
  const send = block(booking(), /const sendBooking = [\s\S]*?\n  \};/, "sendBooking");
  assert.match(send, /onSuccess: [\s\S]*?dropPoint\("dropoff", ""\);[\s\S]*?router\.push/);
});

test("a tapped c-trike that left says so", () => {
  const screen = booking();
  assert.match(screen, /setPopupMissed\(\(n\) => \(here \? 0 : n \+ 1\)\)/);
  assert.match(screen, /gone=\{popupMissed >= GONE_AFTER\}/);
  assert.match(read("../components/CtrikeDriverPopup.tsx"), /\{gone \? GONE_COPY : FIRST_DRIVER_NOTE\}/);
});

test("the fare refreshes every minute in front, on return, and not while typing", () => {
  const screen = booking();
  const poll =
    screen.match(/useFocusEffect\(\s*useCallback\(\(\) => \{\s*\/\/ Back on the screen[\s\S]*?\}, \[dropBookCheck\]\),\s*\);/)?.[0] ?? "";
  assert.ok(poll, "the fare refresh is a focus effect");
  assert.match(poll, /let inFront = true;\s*refreshFareRef\.current\(0\);/);
  assert.match(poll, /if \(inFront\) refreshFareRef\.current\(FARE_MAX_AGE_MS\);/);
  assert.match(poll, /if \(state === "active"\) refreshFareRef\.current\(0\);/);
  assert.match(poll, /clearInterval\(timer\)/);
  assert.doesNotMatch(poll, /AppState\.currentState/);
  const refresh = block(screen, /refreshFareRef\.current = [\s\S]*?\n  \};/, "refreshFare");
  assert.match(refresh, /typingIn/);
  assert.match(refresh, /createTrip\.isPending/);
});

test("the pop-up price is for this pickup, trip and count, never an older one", () => {
  const screen = booking();
  const query = block(screen, /useGetNearbyDrivers\([\s\S]*?\n {2}\);/, "the nearby query");
  assert.match(query, /useGetNearbyDrivers\(\s*nearbyAsk,/);
  assert.match(
    screen,
    /const nearbyAsk: GetNearbyDriversParams = \{\s*lat: nearLat,\s*lon: nearLon,[^}]*\.\.\.\(tripKm === undefined \? \{\} : \{ tripKm, passengerCount \}\),\s*\};/,
  );
  assert.match(query, /queryKey: \["nearby-drivers", nearLat, nearLon, "ctrike", tripKm \?\? null, tripKm === undefined \? null : passengerCount\]/);
  assert.match(screen, /isPlaceholderData: nearbyIsOld/);
  assert.match(screen, /farePreviewing \|\| \(tripKm !== undefined && \(nearbyLoading \|\| nearbyIsOld\)\)/);
  assert.match(read("../components/CtrikeDriverPopup.tsx"), /FIRST_DRIVER_NOTE\}/);
});

test("the booking sheet says how to pay, in the card above the button, and has no safety card", () => {
  const card = booking().match(/<Card\b[\s\S]*?<\/Card>/)?.[0] ?? "";
  // The last row is "Fare estimate (cash)" (lib/fare-view.test.ts).
  assert.match(card, /\{card\.rows\.map\(\(row, i, \{ length \}\) => \(/);
  assert.match(card, /\{row\.label\}/);
  assert.doesNotMatch(booking(), /Your safety matters/);
});
