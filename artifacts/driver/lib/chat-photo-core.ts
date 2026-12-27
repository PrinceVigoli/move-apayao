/**
 * Chat photo rules for the C-trike driver app: how small a photo is made, when
 * the camera and gallery buttons work, and one upload with its time limit.
 * The passenger app follows the same rules in its own copy.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 * The camera, the files and the network are in lib/chat-photo.ts.
 */
import { PHOTOS_WAITING_TEXT, PHOTO_LIMIT_TEXT, PHOTO_MOVING_TEXT } from "./chat-copy";
import { MAX_WAITING_PHOTOS, type ComposerState, type OutboxItem } from "./chat-core";

/** Small enough to send on a weak signal. */
export const PHOTO_TARGET_BYTES = 300_000;
/** The server keeps at most this much. */
export const PHOTO_MAX_BYTES = 600_000;
export const PHOTO_SEND_TIMEOUT_MS = 60_000;

// --- Shrinking -----------------------------------------------------------------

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

/** Saves smaller and smaller copies until one is good; `drop` gets the copies that are not used. */
export async function shrinkToFit(
  width: number,
  height: number,
  save: (step: ShrinkStep) => Promise<{ uri: string; bytes: number }>,
  drop: (uri: string) => void,
): Promise<string | "too_large"> {
  const saved: { uri: string; bytes: number }[] = [];
  try {
    for (const step of shrinkSteps(width, height)) {
      const copy = await save(step);
      saved.push(copy);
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
  return pick === "too_large" ? pick : saved[pick]!.uri;
}

/** A photo opened for making smaller copies of it. */
export interface OpenedPhoto {
  width: number;
  height: number;
  /** Rejects when the copy cannot be written. */
  save(step: ShrinkStep): Promise<{ uri: string; bytes: number }>;
  close(): void;
}

export type SmallPhoto = { uri: string } | "too_large" | "unreadable" | "not_saved";

/** "unreadable": not a picture this phone can open. "not_saved": no room for a copy. */
export async function makeSmallPhoto(
  open: () => Promise<OpenedPhoto>,
  drop: (uri: string) => void,
): Promise<SmallPhoto> {
  let photo: OpenedPhoto;
  try {
    photo = await open();
  } catch {
    return "unreadable";
  }
  try {
    const small = await shrinkToFit(photo.width, photo.height, (step) => photo.save(step), drop);
    return small === "too_large" ? small : { uri: small };
  } catch {
    return "not_saved";
  } finally {
    photo.close();
  }
}

/** The folders in the app's cache where the picker and the shrinking put their copies. */
const TEMPORARY_FOLDERS = ["ImagePicker/", "ImageManipulator/"] as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Whether Android may still bring a photo back to the chat its camera was
 * opened from. `mark` is what was saved then. After a day that chat is closed.
 */
export function photoStillComing(mark: string | null, nowMs: number): boolean {
  const at = (parseBody(mark ?? "null") as { atMs?: unknown } | null)?.atMs;
  return typeof at === "number" && Math.abs(nowMs - at) <= DAY_MS;
}

/**
 * Removes copies left behind when the app was closed during a preview. None
 * while `waiting`: Android still brings a photo back to the chat.
 */
export async function clearTemporaryPhotos(deps: {
  cache: string | null;
  waiting(): Promise<boolean>;
  list(dir: string): Promise<string[]>;
  remove(uri: string): void;
}): Promise<void> {
  if (!deps.cache || (await deps.waiting())) return;
  for (const folder of TEMPORARY_FOLDERS) {
    const dir = `${deps.cache}${folder}`;
    for (const name of await deps.list(dir).catch(() => [])) deps.remove(`${dir}${name}`);
  }
}

// --- The camera and gallery buttons -----------------------------------------------

export interface PhotoButtonsState {
  visible: boolean;
  enabled: boolean;
  /** Why they are off, when nothing else on the screen says it. */
  hint: string | null;
}

/**
 * The buttons are off while moving, exactly as typing is. With no signal they
 * work: the photo waits on the phone. `allowed`: the server takes photos.
 */
export function photoButtonsState(input: {
  allowed: boolean;
  composer: Pick<ComposerState, "mode" | "canQuickReply">;
  movingLocked: boolean;
  /** This trip's outbox. */
  tripItems: readonly OutboxItem[];
}): PhotoButtonsState {
  if (!input.allowed) return { visible: false, enabled: false, hint: null };
  const off = (hint: string | null): PhotoButtonsState => ({ visible: true, enabled: false, hint });
  // Closed, still loading or full: the chat's own notice says so.
  if (input.composer.mode !== "open" || !input.composer.canQuickReply) return off(null);
  if (input.movingLocked) return off(PHOTO_MOVING_TEXT);
  const photos = input.tripItems.filter((i) => i.kind === "photo");
  if (photos.some((i) => i.failure === "photo_limit")) return off(PHOTO_LIMIT_TEXT);
  if (photos.filter((i) => i.status === "pending").length >= MAX_WAITING_PHOTOS) return off(PHOTOS_WAITING_TEXT);
  return { visible: true, enabled: true, hint: null };
}

// --- Showing ---------------------------------------------------------------------

const BOX = { width: 220, height: 280, shortest: 110 } as const;

/** The size of a photo in the chat: its own shape, never too small to tap. */
export function photoBox(width: number | null, height: number | null): { width: number; height: number } {
  const w = width && width > 0 ? width : 4;
  const h = height && height > 0 ? height : 3;
  const scale = Math.min(BOX.width / w, BOX.height / h);
  return {
    width: Math.max(BOX.shortest, Math.round(w * scale)),
    height: Math.max(BOX.shortest, Math.round(h * scale)),
  };
}

/**
 * What to do when a photo did not load. `status`: what the server says about
 * it, or null when it does not answer. `tries`: repairs already made.
 */
export function afterPhotoLoadError(status: number | null, tries: number): "refresh" | "reload" | "gone" | "failed" {
  if (status === 404) return "gone";
  if (tries > 0) return "failed";
  if (status === 401) return "refresh";
  return status === 200 ? "reload" : "failed";
}

/** How long to wait for the server to say why a photo did not load. */
export const PHOTO_STATUS_TIMEOUT_MS = 15_000;

type Timers = Pick<PhotoUploadDeps, "setTimer" | "clearTimer">;

/** The status of `head`, or null with no answer in time: on a dead signal a request can hang for minutes. */
export async function askPhotoStatus(
  head: (signal: AbortSignal) => Promise<{ status: number }>,
  timers: Timers = {},
): Promise<number | null> {
  const setTimer = timers.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = timers.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  const controller = new AbortController();
  let timer: unknown;
  const tooSlow = new Promise<null>((resolve) => {
    timer = setTimer(() => {
      controller.abort();
      resolve(null);
    }, PHOTO_STATUS_TIMEOUT_MS);
  });
  try {
    return await Promise.race([
      head(controller.signal).then(
        (r) => r.status,
        () => null,
      ),
      tooSlow,
    ]);
  } finally {
    clearTimer(timer);
  }
}

// --- Sending ---------------------------------------------------------------------

export interface PhotoUploadDeps {
  getToken(): Promise<string | null>;
  /** A new token after a 401, or null. */
  refreshToken(): Promise<string | null>;
  /** The token belongs to the person who took the photo. */
  ownsToken(token: string): boolean;
  /** The answer, or null when the upload was stopped. */
  upload(token: string): Promise<{ status: number; body: string } | null>;
  /** Stops the upload under way. */
  cancel(): void;
  setTimer?(fn: () => void, ms: number): unknown;
  clearTimer?(handle: unknown): void;
}

/** The shape classifyChatError reads. Status 0: the server did not answer. */
interface PhotoSendError {
  status: number;
  data: unknown;
}

const NO_ANSWER: PhotoSendError = { status: 0, data: null };

function parseBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

async function attempt(deps: PhotoUploadDeps, isTooLate: () => boolean): Promise<unknown> {
  const send = async (token: string | null) => {
    if (isTooLate() || !token || !deps.ownsToken(token)) throw NO_ANSWER;
    const answer = await deps.upload(token).catch(() => null);
    if (!answer) throw NO_ANSWER;
    return answer;
  };
  let answer = await send(await deps.getToken());
  if (answer.status === 401) {
    const token = await deps.refreshToken();
    if (token) answer = await send(token);
  }
  const data = parseBody(answer.body);
  if (answer.status < 200 || answer.status >= 300) throw { status: answer.status, data } satisfies PhotoSendError;
  const message = (data as { message?: { id?: unknown } } | null)?.message;
  // Not MOVE's answer (a Wi-Fi sign-in page): the photo was not sent.
  if (typeof message?.id !== "number") throw NO_ANSWER;
  return message;
}

/**
 * Sends one photo and returns the server's message. Rejects with the server's
 * status and body, or status 0 when there was no answer within a minute. The
 * same photo may be sent again safely: the server knows it by its id.
 */
export async function uploadPhoto(deps: PhotoUploadDeps): Promise<unknown> {
  const setTimer = deps.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((h: unknown) => clearTimeout(h as ReturnType<typeof setTimeout>));
  let timer: unknown;
  let late = false;
  const tooSlow = new Promise<never>((_, reject) => {
    timer = setTimer(() => {
      late = true;
      deps.cancel();
      reject(NO_ANSWER);
    }, PHOTO_SEND_TIMEOUT_MS);
  });
  try {
    return await Promise.race([attempt(deps, () => late), tooSlow]);
  } finally {
    clearTimer(timer);
  }
}
