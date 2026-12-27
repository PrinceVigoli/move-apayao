/** The passenger's photo beside the name: asked for once per ride, and never kept on the phone. */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { QueryClient, QueryObserver, onlineManager } from "@tanstack/react-query";
import { passengerPhotoQuery } from "./passenger-photo";
import { LIVE_QUERY_TAG, shouldPersistQuery } from "./query-persist-rules";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const PHOTO = { avatarUrl: "data:image/jpeg;base64,AAAA" };
const no = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

const clients: QueryClient[] = [];
/** Until nothing is asked any more, the two more tries included. A fixed time was too short on a busy computer. */
const settle = async () => {
  const until = Date.now() + 10_000;
  do await new Promise((resolve) => setTimeout(resolve, 10));
  while (clients.some((client) => client.isFetching() > 0) && Date.now() < until);
};

const open: (() => void)[] = [];
afterEach(() => {
  open.splice(0).forEach((close) => close());
  clients.length = 0;
  onlineManager.setOnline(true);
});

/** The app's memory and a server that gives the next answer each time; the last one stays. */
function app(...answers: (typeof PHOTO | { avatarUrl: null } | Error)[]) {
  const client = new QueryClient();
  clients.push(client);
  client.mount();
  open.push(() => {
    client.unmount();
    client.clear();
  });
  let asked = 0;
  const openPage = (status: string | undefined, tripId = 7) => {
    const observer = new QueryObserver(client, {
      ...passengerPhotoQuery(tripId, status),
      retryDelay: 1,
      queryFn: async () => {
        const answer = answers[Math.min(asked, answers.length - 1)];
        asked += 1;
        if (answer instanceof Error) throw answer;
        return answer;
      },
    });
    const close = observer.subscribe(() => {});
    open.push(close);
    return { close, photo: () => observer.getCurrentResult().data?.avatarUrl };
  };
  const signalLostAndBack = async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    await settle();
  };
  return { openPage, asked: () => asked, signalLostAndBack };
}

test("asked once per ride, also when the page opens again or the signal was gone", async () => {
  const phone = app(PHOTO);
  const first = phone.openPage("accepted");
  await settle();
  assert.equal(first.photo(), PHOTO.avatarUrl);
  await phone.signalLostAndBack();
  first.close();
  const again = phone.openPage("in_progress");
  assert.equal(again.photo(), PHOTO.avatarUrl, "there at once");
  await settle();
  assert.equal(phone.asked(), 1);
  // Another ride is another passenger.
  assert.equal(phone.openPage("accepted", 8).photo(), undefined);
  await settle();
  assert.equal(phone.asked(), 2);
});

test("a passenger without a photo is an answer too", async () => {
  const phone = app({ avatarUrl: null });
  const page = phone.openPage("arrived");
  await settle();
  assert.equal(page.photo(), null);
  await phone.signalLostAndBack();
  phone.openPage("arrived");
  await settle();
  assert.equal(phone.asked(), 1);
});

test("only while the ride is accepted, arrived or in progress", async () => {
  const phone = app(PHOTO);
  for (const status of [undefined, "requested", "matched", "completed", "cancelled"]) phone.openPage(status);
  await settle();
  assert.equal(phone.asked(), 0);
  for (const [i, status] of ["accepted", "arrived", "in_progress"].entries()) phone.openPage(status, 20 + i);
  await settle();
  assert.equal(phone.asked(), 3);
});

test("a no is final: not this driver's ride, over, or a server that does not know the address", async () => {
  for (const status of [400, 403, 404, 409]) {
    const phone = app(no(status), PHOTO);
    const page = phone.openPage("accepted");
    await settle();
    assert.equal(phone.asked(), 1, String(status));
    await phone.signalLostAndBack();
    page.close();
    const again = phone.openPage("arrived");
    await settle();
    assert.equal(phone.asked(), 1, String(status));
    assert.equal(again.photo(), undefined, "the letter stays");
  }
});

test("a no about the sign-in or about too many questions: not at once again, but when the page opens again", async () => {
  for (const status of [401, 429]) {
    const phone = app(no(status), PHOTO);
    const page = phone.openPage("accepted");
    await settle();
    assert.equal(phone.asked(), 1, String(status));
    page.close();
    const again = phone.openPage("accepted");
    await settle();
    assert.equal(again.photo(), PHOTO.avatarUrl, String(status));
  }
});

test("no answer or a server in trouble: two times more, and again when the signal is back", async () => {
  for (const trouble of [no(503), new TypeError("Network request failed")]) {
    const phone = app(trouble, trouble, trouble, PHOTO);
    const page = phone.openPage("accepted");
    await settle();
    assert.equal(phone.asked(), 3);
    assert.equal(page.photo(), undefined);
    await phone.signalLostAndBack();
    assert.equal(phone.asked(), 4);
    assert.equal(page.photo(), PHOTO.avatarUrl);
  }
});

test("without signal it waits, and is there when the signal is", async () => {
  const phone = app(PHOTO);
  onlineManager.setOnline(false);
  const page = phone.openPage("accepted");
  await settle();
  assert.equal(phone.asked(), 0);
  onlineManager.setOnline(true);
  await settle();
  assert.equal(page.photo(), PHOTO.avatarUrl);
});

test("the photo is never saved on the phone", () => {
  const { queryKey } = passengerPhotoQuery(7, "accepted");
  assert.deepEqual(queryKey, ["/api/trips/7/passenger-photo", LIVE_QUERY_TAG]);
  // A path that is saved is not, with the tag.
  assert.equal(shouldPersistQuery({ queryKey, state: { status: "success", data: PHOTO } }), false);
});

test("wiring: the photo lies over the letter, so the letter stays when there is none or it cannot be shown", () => {
  const page = read("../app/trip/[id].tsx");
  // The ride as read in this session. The server gives it only to its own
  // driver, so the photo waits for nothing else.
  assert.match(page, /query: passengerPhotoQuery\(tripId, sessionStatus\),/);
  const avatar = page.slice(page.indexOf("styles.passengerAvatar,"), page.indexOf("styles.passengerText,"));
  const letter = avatar.indexOf("{driverGreeting(passengerName).initial}");
  const photo = avatar.indexOf("{!!passengerPhoto && (");
  assert.ok(letter > 0 && photo > letter);
  // In memory only, like the photos of the chat.
  assert.match(avatar, /source=\{\{ uri: passengerPhoto \}\}[\s\S]*cachePolicy="memory"/);
  assert.match(page, /import \{ Image \} from "expo-image";/);
  assert.match(page, /passengerAvatar: \{[^}]*overflow: "hidden"/);
  // Not the one that an older server sends with every read of the ride.
  assert.doesNotMatch(page, /passenger\??\.avatarUrl/);
});
