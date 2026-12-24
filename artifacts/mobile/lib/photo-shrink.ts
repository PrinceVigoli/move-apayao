/**
 * How small a chat photo is made before it is sent, and which photos are
 * refused. The driver app follows the same rules in its own copy.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 * lib/chat-photo.ts opens and saves the pictures.
 */

/** Small enough to send on a weak signal. */
export const PHOTO_TARGET_BYTES = 300_000;
/** The server keeps at most this much. */
export const PHOTO_MAX_BYTES = 600_000;

/** A photo this big can close the app on a phone with little memory (as components/ProfilePhotoEditor.tsx). */
export function tooBigToOpen(photo: { width: number; height: number; fileSize?: number | null }): boolean {
  return photo.width * photo.height > 32_000_000 || (photo.fileSize ?? 0) > 15_000_000;
}

export interface ShrinkStep {
  width: number;
  height: number;
  compress: number;
}

const STEPS = [
  { longest: 1600, compress: 0.7 },
  { longest: 1280, compress: 0.6 },
  { longest: 1024, compress: 0.5 },
  { longest: 800, compress: 0.5 },
] as const;

/** The sizes to try, biggest first. Never bigger than the photo itself. */
export function shrinkSteps(width: number, height: number): ShrinkStep[] {
  const longest = Math.max(width, height);
  return STEPS.map((step) => {
    const scale = Math.min(1, step.longest / longest);
    return {
      width: Math.max(1, Math.round(width * scale)),
      height: Math.max(1, Math.round(height * scale)),
      compress: step.compress,
    };
  });
}

/** Which try to send: the first at or under the target, else the last if the server takes it. */
export function pickShrunk(sizes: readonly number[]): number | "too_large" {
  const small = sizes.findIndex((bytes) => bytes <= PHOTO_TARGET_BYTES);
  if (small >= 0) return small;
  const last = sizes.length - 1;
  return last >= 0 && sizes[last]! <= PHOTO_MAX_BYTES ? last : "too_large";
}

/** A photo that is ready to send. */
export interface SmallPhoto {
  uri: string;
  width: number;
  height: number;
}

/** The phone could not make the smaller picture. A copy that cannot be written is another error. */
export class NoMemoryForCopy extends Error {}

type SaveCopy = (step: ShrinkStep) => Promise<{ uri: string; bytes: number }>;

/** Saves smaller and smaller copies until one is good; `drop` gets the copies that are not used. */
export async function shrinkToFit(
  width: number,
  height: number,
  save: SaveCopy,
  drop: (uri: string) => void,
): Promise<SmallPhoto | "too_large"> {
  const saved: (SmallPhoto & { bytes: number })[] = [];
  try {
    for (const step of shrinkSteps(width, height)) {
      const copy = await save(step);
      saved.push({ ...copy, width: step.width, height: step.height });
      if (copy.bytes <= 0) throw new Error("Nothing was written");
      if (copy.bytes <= PHOTO_TARGET_BYTES) break;
    }
  } catch (error) {
    saved.forEach((s) => drop(s.uri)); // the phone may be full
    throw error;
  }
  const pick = pickShrunk(saved.map((s) => s.bytes));
  saved.forEach((s, i) => {
    if (i !== pick) drop(s.uri);
  });
  if (pick === "too_large") return pick;
  const { bytes: _bytes, ...photo } = saved[pick]!;
  return photo;
}

/** A photo opened for making smaller copies of it. */
export interface OpenedPhoto {
  width: number;
  height: number;
  /** Rejects with NoMemoryForCopy, or with any other error when the copy cannot be written. */
  save: SaveCopy;
  close(): void;
}

/** "unreadable": not a picture this phone can open. "not_saved": no room for a copy. */
export type ShrinkResult = SmallPhoto | "too_large" | "unreadable" | "not_saved";

export async function makeSmallPhoto(
  open: () => Promise<OpenedPhoto>,
  drop: (uri: string) => void,
): Promise<ShrinkResult> {
  let photo: OpenedPhoto;
  try {
    photo = await open();
  } catch {
    return "unreadable";
  }
  try {
    return await shrinkToFit(photo.width, photo.height, (step) => photo.save(step), drop);
  } catch (error) {
    return error instanceof NoMemoryForCopy ? "too_large" : "not_saved";
  } finally {
    photo.close();
  }
}
