/**
 * Chat photo rules: how a photo is shown, what to do when it does not load,
 * and one upload with its time limit. The driver app follows the same rules
 * in its own copy.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 * The camera, the files and the network are in lib/chat-photo.ts, making a
 * photo small is in lib/photo-shrink.ts.
 */
import { within } from "./session-core";

const LATE = Symbol("late");

/**
 * Android 9 and older opens the camera for the app only with the storage
 * permission, which app.json leaves out. Those phones choose a photo instead.
 */
export function cameraWorks(os: string, version: number | string): boolean {
  return os !== "android" || Number(version) >= 29;
}

// --- Files left behind -----------------------------------------------------------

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

// --- Showing ---------------------------------------------------------------------

const BOX = { width: 200, height: 260, shortest: 100 } as const;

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

export type PhotoLoadState = "loading" | "ready" | "gone" | "no_signal" | "failed";

/** What a photo remembers about the signal. */
export interface SignalWatch {
  offline: boolean;
  /** The signal came back since this photo began to load. */
  cameBack: boolean;
}

/**
 * `again`: load the photo again by itself. The signal is back, or it came back
 * while the last try, begun without it, had still to fail. Once for each time.
 */
export function watchSignal(
  last: SignalWatch,
  offline: boolean,
  state: PhotoLoadState,
): { watch: SignalWatch; again: boolean } {
  const missing = state === "loading" || state === "no_signal";
  const cameBack = missing && (last.cameBack || (last.offline && !offline));
  const again = cameBack && !offline && state === "no_signal";
  return { watch: { offline, cameBack: cameBack && !again }, again };
}

/**
 * What to do when a photo did not load. `status`: what the server says about
 * it, or null when it does not answer. `tries`: repairs already made.
 */
export function afterPhotoLoadError(
  status: number | null,
  tries: number,
): "refresh" | "reload" | Exclude<PhotoLoadState, "loading" | "ready"> {
  if (status === null) return "no_signal";
  if (status === 404) return "gone";
  if (tries > 0) return "failed";
  if (status === 401) return "refresh";
  return status === 200 ? "reload" : "failed";
}

const MAX_ZOOM = 5;

/** A photo on the full screen: how many times bigger, and how far from the middle of the page. */
export interface Zoom {
  scale: number;
  x: number;
  y: number;
}

/**
 * The photo after two fingers grew it by `factor` around a spot (counted from
 * the middle of the page), or a finger moved it. It never leaves its own edge.
 */
export function moveZoom(
  from: Zoom,
  by: { factor?: number; aroundX?: number; aroundY?: number; dx?: number; dy?: number },
  page: { width: number; height: number },
): Zoom {
  "worklet";
  const { factor = 1, aroundX = 0, aroundY = 0, dx = 0, dy = 0 } = by;
  const scale = Math.min(MAX_ZOOM, Math.max(1, from.scale * factor));
  const grown = scale / from.scale;
  const keepInside = (at: number, size: number) => {
    const edge = ((scale - 1) * size) / 2;
    return Math.max(0 - edge, Math.min(edge, at));
  };
  return {
    scale,
    x: keepInside(aroundX - (aroundX - from.x) * grown + dx, page.width),
    y: keepInside(aroundY - (aroundY - from.y) * grown + dy, page.height),
  };
}

/** How long to wait for the server to say why a photo did not load. */
export const PHOTO_STATUS_TIMEOUT_MS = 15_000;

/** The status `ask` gets, or null with no answer in time: on a dead signal a request can hang for minutes. */
export async function askPhotoStatus(
  ask: (signal: AbortSignal) => Promise<{ status: number }>,
  limitMs = PHOTO_STATUS_TIMEOUT_MS,
): Promise<number | null> {
  const controller = new AbortController();
  const status = await within(
    ask(controller.signal).then(
      (answer) => answer.status,
      () => null,
    ),
    limitMs,
    LATE,
  );
  if (typeof status !== "symbol") return status;
  controller.abort();
  return null;
}

// --- Sending ---------------------------------------------------------------------

export const PHOTO_SEND_TIMEOUT_MS = 60_000;

export interface PhotoUploadDeps {
  getToken(): Promise<string | null>;
  /** A new token in place of the one the server refused, or null. */
  replaceToken(refused: string): Promise<string | null>;
  /** The token belongs to the person who took the photo. */
  ownsToken(token: string): boolean;
  /** The answer, or null when the upload was stopped. */
  upload(token: string): Promise<{ status: number; body: string } | null>;
  /** Stops the upload under way. */
  cancel(): void;
}

/** The shape classifyChatError reads. Status 0: the server did not answer. */
const NO_ANSWER = { status: 0, data: null };

function parseBody(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

async function attempt(deps: PhotoUploadDeps, isTooLate: () => boolean): Promise<unknown> {
  const send = async (token: string) => {
    if (isTooLate() || !deps.ownsToken(token)) throw NO_ANSWER;
    const answer = await deps.upload(token).catch(() => null);
    if (!answer) throw NO_ANSWER;
    return answer;
  };
  const token = await deps.getToken();
  if (!token) throw NO_ANSWER;
  let answer = await send(token);
  if (answer.status === 401) {
    const newer = await deps.replaceToken(token);
    if (newer) answer = await send(newer);
  }
  const data = parseBody(answer.body);
  if (answer.status < 200 || answer.status >= 300) throw { status: answer.status, data };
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
export async function uploadPhoto(deps: PhotoUploadDeps, limitMs = PHOTO_SEND_TIMEOUT_MS): Promise<unknown> {
  let late = false;
  const message = await within(attempt(deps, () => late), limitMs, LATE);
  if (message !== LATE) return message;
  late = true;
  deps.cancel();
  throw NO_ANSWER;
}
