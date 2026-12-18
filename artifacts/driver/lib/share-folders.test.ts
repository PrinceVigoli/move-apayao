import { test } from "node:test";
import assert from "node:assert/strict";
import { SHARE_FOLDER_TTL_MS, shareFolderName, staleShareFolders } from "./share-folders";

const NOW = 1_800_000_000_000;

test("names a folder per share, unique by time and random part", () => {
  assert.equal(shareFolderName(NOW, "AbC9"), `share-${NOW}-abc9`);
  assert.notEqual(shareFolderName(NOW, "aaaa"), shareFolderName(NOW, "bbbb"));
  assert.equal(shareFolderName(NOW, "!!"), `share-${NOW}-x`);
});

test("sweeps only folders older than the delay, never one in flight", () => {
  const old = shareFolderName(NOW - SHARE_FOLDER_TTL_MS - 1, "a1");
  const edge = shareFolderName(NOW - SHARE_FOLDER_TTL_MS, "a2");
  const young = shareFolderName(NOW - 30_000, "a3");
  const current = shareFolderName(NOW, "a4");
  const future = shareFolderName(NOW + 5_000, "a5");
  assert.deepEqual(staleShareFolders([old, edge, young, current, future], NOW), [old]);
});

test("also sweeps leftovers that are not share folders, and tolerates a trailing slash", () => {
  const young = shareFolderName(NOW - 1_000, "b1");
  assert.deepEqual(staleShareFolders(["move-trips-2026-12.xlsx", "download-1.tmp", `${young}/`], NOW), [
    "move-trips-2026-12.xlsx",
    "download-1.tmp",
  ]);
  assert.deepEqual(staleShareFolders([], NOW), []);
});
