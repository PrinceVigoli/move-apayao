import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PHOTO_MAX_BYTES,
  PHOTO_SEND_TIMEOUT_MS,
  PHOTO_TARGET_BYTES,
  afterPhotoLoadError,
  photoBox,
  photoButtonsState,
  pickShrunk,
  shrinkSteps,
  shrinkToFit,
  uploadPhoto,
  type PhotoUploadDeps,
} from "./chat-photo-core";
import { MAX_WAITING_PHOTOS, classifyChatError, composerState, newOutboxItem, type OutboxItem } from "./chat-core";
import { PHOTOS_WAITING_TEXT, PHOTO_LIMIT_TEXT, PHOTO_MOVING_TEXT } from "./chat-copy";

// --- Shrinking -----------------------------------------------------------------

test("a big photo is tried at 1600, 1280, 1024 and 800, keeping its shape", () => {
  assert.deepEqual(shrinkSteps(4000, 3000), [
    { width: 1600, height: 1200, compress: 0.7 },
    { width: 1280, height: 960, compress: 0.6 },
    { width: 1024, height: 768, compress: 0.5 },
    { width: 800, height: 600, compress: 0.5 },
  ]);
  assert.deepEqual(shrinkSteps(3000, 4000)[0], { width: 1200, height: 1600, compress: 0.7 }, "upright");
});

test("a small photo is never made bigger, and a very thin one keeps at least one pixel", () => {
  for (const s of shrinkSteps(640, 480)) assert.deepEqual([s.width, s.height], [640, 480]);
  assert.deepEqual(shrinkSteps(1100, 500).map((s) => s.width), [1100, 1100, 1024, 800]);
  assert.ok(shrinkSteps(20_000, 3).every((s) => s.height >= 1));
});

test("the first size at or under the target wins, else the last one if the server takes it", () => {
  assert.equal(pickShrunk([PHOTO_TARGET_BYTES]), 0);
  assert.equal(pickShrunk([900_000, 299_000, 200_000]), 1);
  assert.equal(pickShrunk([900_000, 800_000, 700_000, PHOTO_MAX_BYTES]), 3);
  assert.equal(pickShrunk([900_000, 800_000, 700_000, PHOTO_MAX_BYTES + 1]), "too_large");
  assert.equal(pickShrunk([]), "too_large");
});

test("shrinking stops at the first good size and removes the copies it does not use", async () => {
  const sizes = [900_000, 250_000, 1, 1];
  const dropped: string[] = [];
  let n = 0;
  const run = (list: number[]) =>
    shrinkToFit(4000, 3000, async () => ({ uri: `f${n}`, bytes: list[n++]! }), (uri) => dropped.push(uri));
  assert.equal(await run(sizes), "f1");
  assert.equal(n, 2, "no more work than needed");
  assert.deepEqual(dropped, ["f0"]);
  n = 0;
  dropped.length = 0;
  assert.equal(await run([900_000, 900_000, 900_000, 900_000]), "too_large");
  assert.deepEqual(dropped, ["f0", "f1", "f2", "f3"]);
});

// --- The two buttons ------------------------------------------------------------

const waiting = (n: number, over: Partial<OutboxItem> = {}): OutboxItem => ({
  ...newOutboxItem({
    ownerId: "a",
    tripId: 7,
    kind: "photo",
    fileUri: `file:///p${n}.jpg`,
    clientMessageId: `p${n}`,
    nowMs: 1000,
  }),
  ...over,
});

function buttons(over: { movingLocked?: boolean; offline?: boolean; chatOpen?: boolean; allowed?: boolean; tripItems?: OutboxItem[] } = {}) {
  const { movingLocked = false, offline = false, chatOpen = true, allowed = true, tripItems = [] } = over;
  const composer = composerState({
    latched: true, offline, chatOpen, closedReason: chatOpen ? null : "expired", forbidden: false, tripItems, nowMs: 1000, text: "", movingLocked,
  });
  return photoButtonsState({ allowed, composer, movingLocked, tripItems });
}

test("photos can be sent while stopped, also with no signal (they wait on the phone)", () => {
  assert.deepEqual(buttons(), { visible: true, enabled: true, hint: null });
  assert.deepEqual(buttons({ offline: true }), { visible: true, enabled: true, hint: null });
});

test("no buttons at all unless the server said it takes photos", () => {
  assert.equal(buttons({ allowed: false }).visible, false);
  assert.equal(buttons({ allowed: false }).enabled, false);
});

test("locked while moving, with the reason", () => {
  assert.deepEqual(buttons({ movingLocked: true }), { visible: true, enabled: false, hint: PHOTO_MOVING_TEXT });
  assert.equal(PHOTO_MOVING_TEXT, "Pull over to send a photo");
});

test("off when the chat is closed; the notice already says why", () => {
  assert.deepEqual(buttons({ chatOpen: false }), { visible: true, enabled: false, hint: null });
});

test("three waiting photos: the next one waits, and failed ones do not count", () => {
  const three = [1, 2, 3].map((n) => waiting(n));
  assert.equal(MAX_WAITING_PHOTOS, 3);
  assert.deepEqual(buttons({ tripItems: three }), { visible: true, enabled: false, hint: PHOTOS_WAITING_TEXT });
  assert.equal(buttons({ tripItems: three.slice(1) }).enabled, true);
  const failed = waiting(4, { status: "failed", failure: "gave_up" });
  assert.equal(buttons({ tripItems: [...three.slice(1), failed] }).enabled, true);
});

test("after the server's photo limit only photos stop; typing goes on", () => {
  const items = [waiting(1, { status: "failed", failure: "photo_limit" })];
  assert.deepEqual(buttons({ tripItems: items }), { visible: true, enabled: false, hint: PHOTO_LIMIT_TEXT });
});

// --- Showing ---

test("a photo keeps its shape in the chat, within limits; an unknown size gets a plain box", () => {
  assert.deepEqual(photoBox(1600, 1200), { width: 220, height: 165 });
  assert.deepEqual(photoBox(1200, 1600), { width: 210, height: 280 });
  assert.deepEqual(photoBox(null, null), { width: 220, height: 165 });
  const thin = photoBox(2048, 10);
  assert.ok(thin.height >= 110 && thin.width === 220, "still big enough to tap");
  const tall = photoBox(10, 2048);
  assert.ok(tall.width >= 110 && tall.height === 280);
});

test("a photo that does not load: a new token once, gone when the server says so, else 'try again'", () => {
  assert.equal(afterPhotoLoadError(401, 0), "refresh");
  assert.equal(afterPhotoLoadError(401, 1), "failed");
  assert.equal(afterPhotoLoadError(404, 0), "gone");
  assert.equal(afterPhotoLoadError(200, 0), "reload");
  assert.equal(afterPhotoLoadError(200, 1), "failed");
  assert.equal(afterPhotoLoadError(null, 0), "failed", "no signal");
  assert.equal(afterPhotoLoadError(500, 0), "failed");
});

test("received photos stay in memory only, and never leave without the driver's own token", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
  const image = read("../components/chat/ChatPhotoImage.tsx");
  assert.match(image, /cachePolicy="memory"/);
  for (const file of ["ChatPhotoImage", "PhotoBubble", "PhotoPreview", "PhotoViewer"]) {
    const src = read(`../components/chat/${file}.tsx`);
    assert.doesNotMatch(src, /cachePolicy="(?:disk|memory-disk)"/, file);
    assert.doesNotMatch(src, /downloadAsync|prefetch/, file);
  }
  const chat = read("../app/trip/[id]/chat.tsx");
  assert.match(chat, /photoButtons\.visible && \(\s*<PhotoButtons/);
  assert.match(chat, /allowed: latched && chatPhotosAllowed\(snapshot\)/);
});

// --- Sending ---------------------------------------------------------------------

const MESSAGE = { id: 5, kind: "text", photo: { width: 10, height: 10 } };

function deps(over: Partial<PhotoUploadDeps> = {}) {
  const log: string[] = [];
  const timers: { fn: () => void; ms: number }[] = [];
  const d: PhotoUploadDeps = {
    getToken: async () => "t1",
    refreshToken: async () => (log.push("refresh"), "t2"),
    ownsToken: () => true,
    upload: async (token) => (log.push(`upload ${token}`), { status: 201, body: JSON.stringify({ message: MESSAGE }) }),
    cancel: () => void log.push("cancel"),
    setTimer: (fn, ms) => {
      timers.push({ fn, ms });
      return timers.length - 1;
    },
    clearTimer: () => void log.push("clear"),
    ...over,
  };
  return { d, log, timers };
}

const failureOf = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return classifyChatError(e);
  }
  return assert.fail("expected a failure");
};

test("a sent photo gives back the server's message, new or replayed", async () => {
  const { d, log } = deps();
  assert.deepEqual(await uploadPhoto(d), MESSAGE);
  assert.deepEqual(log, ["upload t1", "clear"]);
  const again = deps({ upload: async () => ({ status: 200, body: JSON.stringify({ message: MESSAGE, idempotentReplay: true }) }) });
  assert.deepEqual(await uploadPhoto(again.d), MESSAGE);
});

test("401: the token is refreshed once, then it gives up for now", async () => {
  const seen: string[] = [];
  const once = deps({
    upload: async (t) => {
      seen.push(t);
      return t === "t1" ? { status: 401, body: "" } : { status: 201, body: JSON.stringify({ message: MESSAGE }) };
    },
  });
  assert.deepEqual(await uploadPhoto(once.d), MESSAGE);
  assert.deepEqual(seen, ["t1", "t2"]);
  const never = deps({ upload: async () => ({ status: 401, body: "" }) });
  assert.deepEqual(await failureOf(uploadPhoto(never.d)), { kind: "auth" });
  assert.equal(never.log.filter((l) => l === "refresh").length, 1);
});

test("another account's token never carries this photo", async () => {
  let uploads = 0;
  const { d } = deps({ ownsToken: () => false, upload: async () => (uploads++, { status: 201, body: "{}" }) });
  assert.deepEqual(await failureOf(uploadPhoto(d)), { kind: "network" });
  assert.equal(uploads, 0);
  // Also when the account changed during the refresh.
  const seen: string[] = [];
  const later = deps({
    ownsToken: (t) => t === "t1",
    upload: async (t) => (seen.push(t), { status: 401, body: "" }),
  });
  assert.deepEqual(await failureOf(uploadPhoto(later.d)), { kind: "network" });
  assert.deepEqual(seen, ["t1"]);
});

test("after 60 seconds the upload is stopped and tried again later", async () => {
  const { d, log, timers } = deps({ upload: () => new Promise(() => undefined) });
  const failed = failureOf(uploadPhoto(d));
  await new Promise((r) => setImmediate(r));
  assert.equal(timers[0]!.ms, PHOTO_SEND_TIMEOUT_MS);
  assert.equal(PHOTO_SEND_TIMEOUT_MS, 60_000);
  timers[0]!.fn();
  assert.deepEqual(await failed, { kind: "network" });
  assert.ok(log.includes("cancel"));
});

test("a token that comes after the time limit starts no second upload", async () => {
  let give!: (t: string) => void;
  const { d, log, timers } = deps({ getToken: () => new Promise((r) => (give = r)) });
  const failed = failureOf(uploadPhoto(d));
  timers[0]!.fn();
  assert.deepEqual(await failed, { kind: "network" });
  give("t1");
  await new Promise((r) => setImmediate(r));
  assert.equal(log.some((l) => l.startsWith("upload")), false);
});

test("a stopped upload, no signal, or a Wi-Fi sign-in page is a network problem, never 'sent'", async () => {
  assert.deepEqual(await failureOf(uploadPhoto(deps({ upload: async () => null }).d)), { kind: "network" });
  const noSignal = deps({ upload: async () => Promise.reject(new Error("Unable to resolve host")) });
  assert.deepEqual(await failureOf(uploadPhoto(noSignal.d)), { kind: "network" });
  const portal = deps({ upload: async () => ({ status: 200, body: "<html>Sign in to Wi-Fi</html>" }) });
  assert.deepEqual(await failureOf(uploadPhoto(portal.d)), { kind: "network" });
});

test("the server's refusals keep their status and code; a proxy's plain 413 is 'too big'", async () => {
  const answer = (status: number, body: unknown) =>
    failureOf(uploadPhoto(deps({ upload: async () => ({ status, body: typeof body === "string" ? body : JSON.stringify(body) }) }).d));
  assert.deepEqual(await answer(409, { error: "x", code: "CHAT_CLOSED", reason: "cancelled" }), { kind: "closed", reason: "cancelled" });
  assert.deepEqual(await answer(413, "<html>413 Request Entity Too Large</html>"), {
    kind: "invalid",
    message: "This photo is too big. Choose another photo.",
  });
  assert.deepEqual(await answer(429, { error: "x", code: "CHAT_PHOTO_LIMIT" }), { kind: "photo_limit" });
});
