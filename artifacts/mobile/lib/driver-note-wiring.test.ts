/**
 * The note for the driver on the screens. Source checks: these parts need
 * React Native, which node cannot load. Its rules are in driver-note.test.ts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const booking = () => read("../components/OnDemandBookingScreen.tsx");
const part = (source: string, pattern: RegExp) => {
  const found = source.match(pattern)?.[0] ?? "";
  assert.ok(found, String(pattern));
  return found;
};

test("the note goes through the chat's queue: as a text, with its own id, for that driver only", () => {
  const store = read("./driver-note-store.ts");
  assert.match(
    store,
    /enqueueChatMessage\(\{\s*tripId,\s*kind: "text",\s*body: text,\s*clientMessageId: messageId,\s*onlyDriverId: driverId,\s*\}\);/,
  );
  assert.match(store, /if \(!queued\.ok && queued\.reason !== "duplicate"\) return false;\s*await chatOutboxSaved\(\);\s*return true;/);
  assert.match(store, /takeBack: discardChatMessage,\s*tryAgain: retryChatMessage,\s*signedIn: hasSession,\s*newId: uuidV4,/);
  // Right before it is sent the server says who has the ride, not a copy on the phone.
  assert.match(
    read("./chat-outbox.ts"),
    /pickingUp: async \(tripId, driverId\) => noteDriver\(\(await getTrip\(tripId\)\)\.trip\) === driverId,/,
  );
});

test("on every page, while the app is in front, the ride is read for a note that waits", () => {
  const layout = read("../app/_layout.tsx");
  assert.match(
    layout,
    /const passengerId = isAuthenticated \? \(profile\.data\?\.user\.id \?\? null\) : null;\s*useChatOutboxRunner\(passengerId\);/,
  );
  // Beside the pages and not in one of them.
  assert.match(layout, /<DriverNoteSender ownerId=\{passengerId\} \/>/);
  assert.ok(layout.indexOf("<DriverNoteSender") > layout.indexOf("</Stack>"));

  const sender = read("../components/DriverNoteSender.tsx");
  assert.match(
    sender,
    /note && note\.ownerId === ownerId \? <RideOfNote key=\{note\.tripId\} note=\{note\} inFront=\{inFront\} \/> : null/,
  );
  // The key of the ride page, so that both read it once.
  assert.match(
    sender,
    /queryKey: getGetTripQueryKey\(note\.tripId\),\s*enabled: inFront,\s*refetchInterval: \(query\) => notePollMs\(note, query\.state\.data\?\.trip\),/,
  );
  assert.match(sender, /const trip = useSessionData\(ride, inFront\)\?\.trip;/);
  assert.match(sender, /if \(trip\) void driverNote\.ride\(trip\);\s*\}, \[note, trip, ride\.dataUpdatedAt\]\);/);
  assert.match(sender, /const front = isForegroundAppState\(state\);\s*setInFront\(front\);\s*if \(front\) driverNote\.expire\(\);/);
  assert.doesNotMatch(sender, /AppState\.currentState/);
});

test("signing out takes the note away; a session that ended by itself keeps it, but only for the same person", () => {
  // As with unsent chat messages. The note goes when the session is over: signing out takes seconds on a
  // weak signal, and a booking that is answered meanwhile saves one.
  assert.match(
    read("../contexts/AuthContext.tsx"),
    /async signOut\(\) \{[^}]*?clearChatOutbox\(\);\s*await apiSignOut\(\);\s*(\/\/[^\n]*\n\s*)*driverNote\.clear\(\);/,
  );
  const sender = read("../components/DriverNoteSender.tsx");
  assert.match(sender, /const someoneElses = !!note && ownerId !== null && note\.ownerId !== ownerId;/);
  assert.match(sender, /if \(someoneElses\) driverNote\.clear\(\);\s*\}, \[someoneElses\]\);/);
});

test("the field: its words, 100 letters, one paragraph, and a done key that closes the keyboard", () => {
  const field = read("../components/DriverNoteField.tsx");
  assert.match(field, /"How will the driver find you\? \(optional\)"/);
  assert.match(field, /placeholder="Beside the blue sari-sari store"/);
  assert.match(field, /maxLength=\{DRIVER_NOTE_MAX\}/);
  // It wraps, so that large text is not cut; the key says "done" all the same.
  assert.match(field, /multiline\s+returnKeyType="done"\s+submitBehavior="blurAndSubmit"/);
  assert.match(field, /onChangeText=\{\(text\) => onChangeText\(text\.replace\(\/\\n\/g, " "\)\)\}/);
  assert.match(field, /accessibilityLabel=\{LABEL\}/);
  // A screen reader stops at the field only: a box that can be tapped would be a stop without a name.
  assert.match(field, /<Pressable\s+accessible=\{false\}\s+focusable=\{false\}\s+onPress=\{startTyping\}/);
  // Also after Back closed the keyboard: the field still has the cursor then, and React Native does not ask for it twice.
  assert.match(
    field,
    /if \(input\.current\?\.isFocused\(\) && !KeyboardController\.isVisible\(\)\) input\.current\.blur\(\);\s*input\.current\?\.focus\(\);/,
  );
});

test("booking: the note stands above the price card, together with it, in one place of the list", () => {
  const screen = booking();
  // Always the same place: the field keeps the cursor when the rest of the list goes and comes back.
  assert.match(
    screen,
    /\{bothSet && \(!typingIn \|\| typingIn === "note"\) && \(\s*<DriverNoteField[\s\S]*?\/>\s*\)\}\s*\{!typingIn && bothSet && \(\s*<Card\s/,
  );
  // While it is typed, only the field is there, so it stays above the keyboard on a small phone.
  assert.match(screen, /note: bothSet && focusedField === "note",/);
  assert.match(screen, /\{typingIn !== "note" && \(\s*<View style=\{styles\.inputWrapper\}>/);
  assert.match(screen, /setFocusedField\("note"\);\s*setSearchField\(null\);/);
});

test("booking: the note never goes with the booking, never holds it up, and is saved with the booked ride", () => {
  const screen = booking();
  const send = part(screen, /const sendBooking = [\s\S]*?\n  \};/);
  assert.doesNotMatch(part(send, /data: \{[\s\S]*?pickupSource: [^\n]*\n\s*\},/), /note/i);
  assert.doesNotMatch(part(screen, /disabled=\{!bothSet [^\n]*/), /note/i);
  // Not where the page goes on after a booking: that is not done when the passenger has left it.
  assert.match(
    part(screen, /const createTrip = useCreateTrip\(\{[\s\S]*?\n  \}\);/),
    /onSuccess: \(\{ trip \}\) => driverNote\.save\(trip, noteRef\.current\),/,
  );
  // The next booking begins with an empty field.
  assert.match(part(screen, /const forgetPickup = [\s\S]*?\n  \};/), /setTypedNote\(null\);/);
  // A booking whose answer was lost: the note as it was for those places.
  assert.match(send, /sentNotesRef\.current\.set\(clientRequestId, noteRef\.current\);/);
  const late = part(screen, /const booked = tripList[\s\S]*?\}, \[tripList, createTrip\.isPending\]\);/);
  assert.match(
    late,
    /unansweredRef\.current\.clear\(\);\s*driverNote\.save\(booked, sentKey === routeKey \? noteText : \(sentNotesRef\.current\.get\(sentId\) \?\? ""\)\);/,
  );
});

test("booking: Book again shows the last ride's note until the passenger writes another", () => {
  const screen = booking();
  assert.match(screen, /const noteText = typedNote \?\? noteToFillIn\(savedNote, rebook, pickupCoord\);\s*noteRef\.current = noteText;/);
  assert.match(part(screen, /appliedRebookRef\.current = rebook\.key;[\s\S]*?\}, \[rebook\?\.key\]\);/), /setTypedNote\(null\);/);
});

test("the waiting page shows the note and what happens with it, or one quiet button", () => {
  const page = read("../app/trip/[id].tsx");
  assert.match(page, /<DriverNoteCard trip=\{trip\} stage=\{view\.stage\} \/>/);
  const card = read("../components/DriverNoteCard.tsx");
  assert.match(card, /\{`Your note: “\$\{note\.text\}”`\}/);
  assert.match(card, /We send it when a driver accepts\./);
  assert.match(card, /<Button\s+title="Change"/);
  assert.match(card, /<Button title="Add a note for the driver" variant="ghost" onPress=\{edit\} \/>/);
  assert.match(card, /const waiting = stage === "searching" \|\| stage === "offered";/);
  // Nothing while the phone still reads its note: no button that turns into a note.
  assert.match(card, /if \(saved === undefined\) return null;/);
});

test("the sheet for it has the same field and Save, above the keyboard", () => {
  const card = read("../components/DriverNoteCard.tsx");
  assert.match(card, /<KeyboardAvoidingView style=\{\{ flex: 1 \}\} behavior="padding" keyboardVerticalOffset=\{-sheetInsets\.bottom\}>/);
  assert.match(card, /footer=\{<Button title="Save" onPress=\{save\} \/>\}/);
  assert.match(card, /<DriverNoteField value=\{text\} onChangeText=\{setText\} opensKeyboard \/>/);
  assert.match(card, /driverNote\.save\(trip, text\);\s*setOpen\(false\);/);
  // A driver who accepts meanwhile does not close it: the note then goes to them at once.
  assert.match(card, /visible=\{open && \(waiting \|\| stage === "accepted" \|\| stage === "arrived"\)\}/);
});
