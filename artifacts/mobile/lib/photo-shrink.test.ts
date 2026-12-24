import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  NoMemoryForCopy,
  PHOTO_MAX_BYTES,
  PHOTO_TARGET_BYTES,
  makeSmallPhoto,
  pickShrunk,
  shrinkSteps,
  shrinkToFit,
  tooBigToOpen,
} from "./photo-shrink";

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

test("the first size at or under 300 KB wins, else the last one if the server takes it", () => {
  assert.equal(PHOTO_TARGET_BYTES, 300_000);
  assert.equal(PHOTO_MAX_BYTES, 600_000);
  assert.equal(pickShrunk([300_000]), 0);
  assert.equal(pickShrunk([900_000, 299_000, 200_000]), 1);
  assert.equal(pickShrunk([900_000, 800_000, 700_000, 600_000]), 3);
  assert.equal(pickShrunk([900_000, 800_000, 700_000, 600_001]), "too_large");
  assert.equal(pickShrunk([]), "too_large");
});

test("shrinking stops at the first good size, says its size, and removes the copies it does not use", async () => {
  const dropped: string[] = [];
  let n = 0;
  const run = (list: number[]) =>
    shrinkToFit(4000, 3000, async () => ({ uri: `f${n}`, bytes: list[n++]! }), (uri) => dropped.push(uri));
  assert.deepEqual(await run([900_000, 250_000, 1, 1]), { uri: "f1", width: 1280, height: 960 });
  assert.equal(n, 2, "no more work than needed");
  assert.deepEqual(dropped, ["f0"]);
  n = 0;
  dropped.length = 0;
  assert.equal(await run([900_000, 900_000, 900_000, 900_000]), "too_large");
  assert.deepEqual(dropped, ["f0", "f1", "f2", "f3"]);
});

function opened(saves: (number | Error)[]) {
  const log: string[] = [];
  let n = 0;
  return {
    log,
    open: async () => ({
      width: 4000,
      height: 3000,
      save: async () => {
        const next = saves[n++]!;
        if (next instanceof Error) throw next;
        return { uri: `f${n - 1}`, bytes: next };
      },
      close: () => void log.push("close"),
    }),
    drop: (uri: string) => void log.push(`drop ${uri}`),
  };
}

test("a photo that cannot be opened is unreadable; one that is too big says so", async () => {
  const bad = opened([]);
  assert.equal(await makeSmallPhoto(async () => Promise.reject(new Error("no image")), bad.drop), "unreadable");
  const ok = opened([250_000]);
  assert.deepEqual(await makeSmallPhoto(ok.open, ok.drop), { uri: "f0", width: 1600, height: 1200 });
  assert.deepEqual(ok.log, ["close"]);
  const big = opened([900_000, 900_000, 900_000, 900_000]);
  assert.equal(await makeSmallPhoto(big.open, big.drop), "too_large");
});

test("a full phone: the copies already made are removed, and an empty copy is never sent", async () => {
  const full = opened([900_000, new Error("ENOSPC")]);
  assert.equal(await makeSmallPhoto(full.open, full.drop), "not_saved");
  assert.deepEqual(full.log, ["drop f0", "close"]);
  // Android can answer "saved" for a file it could not write.
  const empty = opened([900_000, 0]);
  assert.equal(await makeSmallPhoto(empty.open, empty.drop), "not_saved");
  assert.deepEqual(empty.log, ["drop f0", "drop f1", "close"]);
});

test("a phone without memory for the smaller picture: the photo is too big, the phone is not full", async () => {
  const big = opened([900_000, new NoMemoryForCopy()]);
  assert.equal(await makeSmallPhoto(big.open, big.drop), "too_large");
  assert.deepEqual(big.log, ["drop f0", "close"]);
  // Making the picture needs memory, writing it needs space.
  const source = readFileSync(new URL("./chat-photo.ts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(source, /\.resize\(\{ width, height \}\)\s*\.renderAsync\(\)\s*\.catch\(\(\) => \{\s*throw new NoMemoryForCopy\(\);\s*\}\);/);
});

test("a photo over 32 megapixels or 15 MB is refused before it is opened", () => {
  assert.equal(tooBigToOpen({ width: 8000, height: 4000, fileSize: 15_000_000 }), false);
  assert.equal(tooBigToOpen({ width: 8001, height: 4000 }), true);
  assert.equal(tooBigToOpen({ width: 4000, height: 3000, fileSize: 15_000_001 }), true);
  assert.equal(tooBigToOpen({ width: 4000, height: 3000 }), false, "a size the phone does not say is let through");
});
