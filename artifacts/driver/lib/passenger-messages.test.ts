/** What the passenger wrote, on the ride's page: the first message and the newest one. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ChatMessage } from "./chat-core";
import { messageText } from "./chat-copy";
import { passengerMessages } from "./passenger-messages";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");

const msg = (id: number, over: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  tripId: 7,
  driverId: "driver-1",
  senderRole: "passenger",
  mine: false,
  kind: "text",
  body: `m${id}`,
  quickReplyCode: null,
  lat: null,
  lon: null,
  clientMessageId: null,
  createdAt: "2026-12-26T08:00:00Z",
  ...over,
});
const note = msg(3, { body: "Beside the blue sari-sari store" });
const mine = (id: number) => msg(id, { mine: true, senderRole: "driver", kind: "quick_reply", quickReplyCode: "on_my_way" });
const texts = (messages: ChatMessage[]) => passengerMessages(messages, "Ana Reyes").map((row) => row.text);

test("the first message and the newest one; the driver's own are not there", () => {
  const rows = passengerMessages([mine(1), note, msg(4), mine(5), msg(6, { body: "I have a red umbrella" }), mine(7)], "Ana Reyes");
  assert.deepEqual(rows, [
    { id: 3, text: "Beside the blue sari-sari store", lines: 3, a11y: "Message from Ana: Beside the blue sari-sari store" },
    { id: 6, text: "I have a red umbrella", lines: 2, a11y: "Message from Ana: I have a red umbrella" },
  ]);
  // By number, whatever order they come in.
  assert.deepEqual(texts([msg(9), note, msg(4)]), ["Beside the blue sari-sari store", "m9"]);
});

test("one row when they are the same, and none without a message", () => {
  assert.deepEqual(passengerMessages([note], "Ana Reyes").map(({ id, lines }) => ({ id, lines })), [{ id: 3, lines: 3 }]);
  assert.deepEqual(texts([]), []);
  assert.deepEqual(texts([mine(1), mine(2)]), []);
});

test("a deleted message is left out: the next one takes its place", () => {
  const gone = (id: number) => msg(id, { kind: "deleted", body: null });
  assert.deepEqual(texts([gone(3), msg(4), msg(5), gone(6)]), ["m4", "m5"]);
  assert.deepEqual(texts([gone(3)]), []);
});

test("quick replies as in the chat, a photo and a place in words", () => {
  const quick = msg(1, { kind: "quick_reply", body: "stored", quickReplyCode: "coming_out" });
  assert.deepEqual(texts([quick]), [messageText(quick)]);
  assert.deepEqual(texts([quick]), ["I'm coming out now"]);
  // The text beside a photo is only for old apps.
  const photo = msg(2, { body: "Sent a photo. Update the app to see it.", photo: { width: 4, height: 3 } });
  const place = msg(3, { kind: "location", body: null, lat: 18, lon: 121.2 });
  assert.deepEqual(texts([photo, place]), ["Sent a photo", "Shared their location"]);
  assert.deepEqual(
    passengerMessages([photo, place], "Ana Reyes").map((row) => row.a11y),
    ["Message from Ana: Sent a photo", "Message from Ana: Shared their location"],
  );
});

test("empty lines in a message take no room, and one without words is no message", () => {
  assert.deepEqual(texts([msg(1, { body: "Beside the\n\n\nblue   store " })]), ["Beside the blue store"]);
  assert.deepEqual(texts([msg(1, { body: "  \n" }), msg(2), msg(3, { body: null })]), ["m2"]);
});

test("a passenger whose name is not known", () => {
  for (const name of [null, undefined, "", "  "]) {
    assert.equal(passengerMessages([note], name)[0].a11y, "Message from your passenger: Beside the blue sari-sari store");
  }
  assert.equal(passengerMessages([note], " Ana ")[0].a11y, "Message from Ana: Beside the blue sari-sari store");
});

test("wiring: under the name until the passenger is on board, from the chat that the page reads already", () => {
  const page = read("../app/trip/[id].tsx");
  assert.match(
    page,
    /const messages =\s*\(isAccepted \|\| isArrived\) && chatData \? passengerMessages\(chatData\.messages, data\?\.passenger\?\.fullName\) : \[\];/,
  );
  // One question for the chat, as often as before.
  assert.equal(page.match(/useTripChatQuery\(/g)?.length, 1);
  assert.match(page, /screenVisible && chatStatus && CHAT_ACTIVE_STATUSES\.includes\(chatStatus\) \? CHAT_POLL_MS : false,/);
  // In the part whose end the panel's height follows: under the row with the name, over the no-show.
  const passenger = page.slice(page.indexOf("setPassengerEnd(bottomOf(e))"), page.indexOf("setPlacesEnd(bottomOf(e))"));
  const rows = passenger.indexOf("<PassengerMessages messages={messages} onOpen={openChat} />");
  assert.ok(rows > passenger.indexOf("styles.passengerActions"));
  assert.ok(rows < passenger.indexOf("{atPickup && stageButton(secondAction, false)}"));
});

test("wiring: each message is a button with its own words, and no longer than its lines", () => {
  const list = read("../components/trip/PassengerMessages.tsx");
  assert.match(list, /<Pressable[\s\S]*onPress=\{onOpen\}[\s\S]*accessibilityRole="button"[\s\S]*accessibilityLabel=\{message\.a11y\}/);
  assert.match(list, /numberOfLines=\{message\.lines\}/);
  assert.match(list, /minHeight: minTarget/);
});
