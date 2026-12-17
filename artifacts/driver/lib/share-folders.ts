/**
 * Pure helpers for the per-share cache folders of the trip history download
 * (ported from the passenger app's receipt-view). Each export is saved in its
 * own `share-<ms>-<random>/` folder, so no timer or sweep can delete a file
 * another share target is still reading. No React Native imports, so it is
 * unit tested with node:test.
 */

/** How long a shared file's folder is kept (a share target may still be reading it). */
export const SHARE_FOLDER_TTL_MS = 2 * 60 * 1000;

const SHARE_FOLDER_PATTERN = /^share-(\d+)-[a-z0-9]+$/;

/** A unique per-share folder name, `share-<ms>-<random>`, so shares never touch each other's file. */
export function shareFolderName(now: number, random: string): string {
  const suffix = random.toLowerCase().replace(/[^a-z0-9]/g, "") || "x";
  return `share-${Math.floor(now)}-${suffix}`;
}

/**
 * Which entries of the exports folder to delete: share folders older than
 * the delay (an earlier share, or one whose app was killed before its timer
 * ran) and anything that is not a share folder. A younger folder, or one
 * stamped in the future, may still be in flight and is kept.
 */
export function staleShareFolders(
  names: readonly string[],
  now: number,
  ttlMs: number = SHARE_FOLDER_TTL_MS,
): string[] {
  return names.filter((name) => {
    const match = SHARE_FOLDER_PATTERN.exec(name.replace(/\/+$/, ""));
    if (!match) return true;
    return now - Number(match[1]) > ttlMs;
  });
}
