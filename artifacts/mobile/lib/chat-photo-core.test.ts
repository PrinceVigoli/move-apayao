import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PHOTO_SEND_TIMEOUT_MS,
  PHOTO_STATUS_TIMEOUT_MS,
  afterPhotoLoadError,
  askPhotoStatus,
  cameraWorks,
  clearTemporaryPhotos,
  moveZoom,
  photoBox,
  photoStillComing,
  uploadPhoto,
  watchSignal,
  type PhotoLoadState,
  type PhotoUploadDeps,
} from "./chat-photo-core";
import { classifyChatError } from "./chat-core";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const turn = () => new Promise((r) => setImmediate(r));

// --- Files left behind ---------------------------------------------------------

test("photos left behind when the app was closed go, but not one Android is still bringing back", async () => {
  const gone: string[] = [];
  const phone = (waiting: boolean) => ({
    cache: "file:///cache/",
    waiting: async () => waiting,
    list: async (dir: string) => {
      if (dir !== "file:///cache/ImagePicker/") throw new Error("no such folder");
      return ["a.jpg", "b.jpg"];
    },
    remove: (uri: string) => void gone.push(uri),
  });
  await clearTemporaryPhotos(phone(true));
  assert.deepEqual(gone, []);
  await clearTemporaryPhotos(phone(false));
  assert.deepEqual(gone, ["file:///cache/ImagePicker/a.jpg", "file:///cache/ImagePicker/b.jpg"]);
});

test("a camera that never gave its photo back does not keep the leftovers for good", () => {
  const DAY = 24 * 3_600_000;
  const now = 100 * DAY;
  const mark = (over: object) => JSON.stringify({ tripId: 7, ownerId: "A", source: "camera", atMs: now, ...over });
  assert.equal(photoStillComing(null, now), false, "no camera was open");
  assert.equal(photoStillComing(mark({}), now), true);
  assert.equal(photoStillComing(mark({ atMs: now - DAY }), now), true);
  assert.equal(photoStillComing(mark({ atMs: now - DAY - 1 }), now), false, "that chat closed long ago");
  assert.equal(photoStillComing(mark({ atMs: now + DAY + 1 }), now), false, "the phone's clock was wrong");
  assert.equal(photoStillComing(mark({ atMs: undefined }), now), false);
  assert.equal(photoStillComing("{", now), false);
});

// --- The camera ------------------------------------------------------------------

test("no camera button on Android 9 and older: there it needs a storage permission this app does not ask for", () => {
  assert.equal(cameraWorks("android", 28), false);
  assert.equal(cameraWorks("android", 29), true);
  assert.equal(cameraWorks("android", 36), true);
  assert.equal(cameraWorks("ios", "15.1"), true);
});

// --- Showing -----------------------------------------------------------------------

test("a photo keeps its shape in the chat, within limits; an unknown size gets a plain box", () => {
  assert.deepEqual(photoBox(1600, 1200), { width: 200, height: 150 });
  assert.deepEqual(photoBox(1200, 1600), { width: 195, height: 260 });
  assert.deepEqual(photoBox(null, null), { width: 200, height: 150 });
  const thin = photoBox(2048, 10);
  assert.ok(thin.height >= 100 && thin.width === 200, "still big enough to tap");
  const tall = photoBox(10, 2048);
  assert.ok(tall.width >= 100 && tall.height === 260);
});

test("a photo that does not load: a new token once, gone when the server says so, no signal only without an answer", () => {
  assert.equal(afterPhotoLoadError(401, 0), "refresh");
  assert.equal(afterPhotoLoadError(401, 1), "failed");
  assert.equal(afterPhotoLoadError(404, 0), "gone");
  assert.equal(afterPhotoLoadError(200, 0), "reload");
  assert.equal(afterPhotoLoadError(200, 1), "failed");
  assert.equal(afterPhotoLoadError(null, 0), "no_signal");
  assert.equal(afterPhotoLoadError(null, 1), "no_signal");
  assert.equal(afterPhotoLoadError(500, 0), "failed");
});

test("a photo loads again by itself when the signal is back, also when it came back during the last try", () => {
  // Each step: is the phone offline, and how does the photo stand. True: load it again.
  const follow = (steps: [offline: boolean, state: PhotoLoadState][]) => {
    let watch = { offline: steps[0]![0], cameBack: false };
    return steps.map(([offline, state]) => {
      const next = watchSignal(watch, offline, state);
      watch = next.watch;
      return next.again;
    });
  };
  assert.deepEqual(follow([[true, "loading"], [true, "no_signal"], [false, "no_signal"], [false, "loading"]]), [false, false, true, false]);
  // The try began without signal and ends only after the signal is back.
  assert.deepEqual(follow([[true, "loading"], [false, "loading"], [false, "no_signal"], [false, "loading"]]), [false, false, true, false]);
  // Once for each time the signal comes back, never in a circle.
  assert.deepEqual(
    follow([[true, "no_signal"], [false, "no_signal"], [false, "loading"], [false, "no_signal"], [false, "no_signal"]]),
    [false, true, false, false, false],
  );
  // Lost again before the try ended: it waits for the next return.
  assert.deepEqual(follow([[true, "loading"], [false, "loading"], [true, "loading"], [true, "no_signal"], [false, "no_signal"]]), [false, false, false, false, true]);
  // A photo that is there, removed or broken stays as it is.
  for (const state of ["ready", "gone", "failed"] as const) {
    assert.deepEqual(follow([[true, "loading"], [false, "loading"], [false, state], [true, state], [false, state]]), [false, false, false, false, false]);
  }
});

test("pinch to zoom: from the whole photo to 5 times, around the fingers, never past its edge", () => {
  const page = { width: 400, height: 600 };
  const whole = { scale: 1, x: 0, y: 0 };
  assert.deepEqual(moveZoom(whole, { factor: 2 }, page), { scale: 2, x: 0, y: 0 });
  // The spot under the fingers (100 right, 50 down of the middle) stays there.
  const near = moveZoom(whole, { factor: 2, aroundX: 100, aroundY: 50 }, page);
  assert.deepEqual(near, { scale: 2, x: -100, y: -50 });
  assert.equal(near.x + near.scale * 100, 100);
  assert.equal(moveZoom(near, { factor: 100 }, page).scale, 5);
  assert.deepEqual(moveZoom(near, { factor: 0.01 }, page), whole, "smaller than the page: the whole photo again");
  // One finger moves a zoomed photo, up to its edge; the whole photo stays put.
  assert.deepEqual(moveZoom(near, { dx: 30, dy: -20 }, page), { scale: 2, x: -70, y: -70 });
  assert.deepEqual(moveZoom(near, { dx: 9999, dy: -9999 }, page), { scale: 2, x: 200, y: -300 });
  assert.deepEqual(moveZoom(whole, { dx: 50, dy: 50 }, page), whole);
});

test("asking why a photo did not load ends by itself on a dead signal", async () => {
  assert.equal(PHOTO_STATUS_TIMEOUT_MS, 15_000);
  assert.equal(await askPhotoStatus(async () => ({ status: 404 })), 404);
  assert.equal(await askPhotoStatus(async () => Promise.reject(new TypeError("Network request failed"))), null);
  let aborted = false;
  const answer = await askPhotoStatus((signal) => {
    signal.addEventListener("abort", () => (aborted = true));
    return new Promise(() => undefined);
  }, 5);
  assert.equal(answer, null);
  assert.equal(aborted, true, "the request is stopped too");
});

// --- Sending -----------------------------------------------------------------------

const MESSAGE = { id: 5, kind: "text", photo: { width: 10, height: 10 } };
const sent = (over = {}) => ({ status: 201, body: JSON.stringify({ message: MESSAGE, ...over }) });

function deps(over: Partial<PhotoUploadDeps> = {}) {
  const log: string[] = [];
  const d: PhotoUploadDeps = {
    getToken: async () => "t1",
    replaceToken: async (refused) => (log.push(`replace ${refused}`), "t2"),
    ownsToken: () => true,
    upload: async (token) => (log.push(`upload ${token}`), sent()),
    cancel: () => void log.push("cancel"),
    ...over,
  };
  return { d, log };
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
  assert.deepEqual(log, ["upload t1"]);
  const again = deps({ upload: async () => ({ ...sent({ idempotentReplay: true }), status: 200 }) });
  assert.deepEqual(await uploadPhoto(again.d), MESSAGE);
});

test("401: the token is replaced once, then it gives up for now", async () => {
  const seen: string[] = [];
  const once = deps({
    upload: async (t) => {
      seen.push(t);
      return t === "t1" ? { status: 401, body: "" } : sent();
    },
  });
  assert.deepEqual(await uploadPhoto(once.d), MESSAGE);
  assert.deepEqual(seen, ["t1", "t2"]);
  const never = deps({ upload: async () => ({ status: 401, body: "" }) });
  assert.deepEqual(await failureOf(uploadPhoto(never.d)), { kind: "auth" });
  assert.deepEqual(never.log, ["replace t1"]);
});

test("another account's token never carries this photo", async () => {
  let uploads = 0;
  const { d } = deps({ ownsToken: () => false, upload: async () => (uploads++, sent()) });
  assert.deepEqual(await failureOf(uploadPhoto(d)), { kind: "network" });
  assert.equal(uploads, 0);
  // Also when the account changed during the refresh.
  const seen: string[] = [];
  const later = deps({ ownsToken: (t) => t === "t1", upload: async (t) => (seen.push(t), { status: 401, body: "" }) });
  assert.deepEqual(await failureOf(uploadPhoto(later.d)), { kind: "network" });
  assert.deepEqual(seen, ["t1"]);
});

test("after 60 seconds the upload is stopped and tried again later", async () => {
  assert.equal(PHOTO_SEND_TIMEOUT_MS, 60_000);
  const { d, log } = deps({ upload: () => new Promise(() => undefined) });
  assert.deepEqual(await failureOf(uploadPhoto(d, 5)), { kind: "network" });
  assert.deepEqual(log, ["cancel"]);
});

test("a token that comes after the time limit starts no upload", async () => {
  let give!: (t: string) => void;
  const { d, log } = deps({ getToken: () => new Promise((r) => (give = r)) });
  assert.deepEqual(await failureOf(uploadPhoto(d, 5)), { kind: "network" });
  give("t1");
  await turn();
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

// --- The phone side, checked in source -------------------------------------------------

test("the upload is the raw JPEG from disk, with its own id, as the person who took it", () => {
  const src = read("./chat-photo.ts");
  assert.match(src, /const messagesUrl = [^;]*\/api\/trips\/\$\{tripId\}\/messages`;/);
  assert.match(src, /`\$\{messagesUrl\(tripId\)\}\/photo\?clientMessageId=\$\{encodeURIComponent\(photo\.clientMessageId\)\}`/);
  assert.match(src, /`\$\{messagesUrl\(tripId\)\}\/\$\{messageId\}\/photo`/);
  assert.match(src, /httpMethod: "POST"/);
  assert.match(src, /uploadType: FileSystem\.FileSystemUploadType\.BINARY_CONTENT/);
  assert.match(src, /"Content-Type": "image\/jpeg"/);
  assert.match(src, /ownsToken: \(token\) => jwtSubject\(token\) === ownerId/);
});

test("signing out forgets which chat the camera was opened from, and its leftovers", () => {
  const outbox = read("./chat-outbox.ts");
  const clear = outbox.slice(outbox.indexOf("export const clearChatOutbox"));
  assert.match(clear.slice(0, 200), /engine\.clear\(\);\n\s*void forgetPhotoPick\(\)\.then\(removeTemporaryPhotos\);/);
  assert.match(read("../contexts/AuthContext.tsx"), /clearChatOutbox\(\);\s*await apiSignOut\(\);/);
});

test("a text goes to the server without the phone's own photo fields", () => {
  const outbox = read("./chat-outbox.ts");
  assert.match(outbox, /send: async \(tripId, \{ kind, fileUri, \.\.\.body \}, ownerId\)/);
});

test("a refused token is dropped, unless a newer one is already there", () => {
  const src = read("./session.ts");
  assert.match(
    src,
    /export function replaceAccessToken\(refused: string\): Promise<string \| null> \{\n\s*if \(accessToken === refused\) accessToken = null;\n\s*return getAccessToken\(\);\n\}/,
  );
});
