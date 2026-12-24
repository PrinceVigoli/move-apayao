import { imageSize } from "image-size";
import { CHAT_PHOTO_MAX_BYTES, CHAT_PHOTO_MAX_SIDE } from "@workspace/db/schema";

export type JpegCleanResult =
  | { ok: true; bytes: Buffer; width: number; height: number }
  | { ok: false; code: "PHOTO_INVALID" | "PHOTO_TOO_LARGE" | "PHOTO_TYPE_UNSUPPORTED" };

const refuse = (code: Extract<JpegCleanResult, { ok: false }>["code"]): JpegCleanResult => ({ ok: false, code });

const START = Buffer.from([0xff, 0xd8]);
const END = Buffer.from([0xff, 0xd9]);
const ICC_PROFILE = Buffer.from("ICC_PROFILE\0", "latin1");
const ADOBE = Buffer.from("Adobe", "latin1");
/** "Adobe", version, two flag words and the colour transform. */
const ADOBE_LENGTH = 12;

const SOF_BASELINE = 0xc0;
const SOF_EXTENDED = 0xc1;
const SOF_PROGRESSIVE = 0xc2;
const DHT = 0xc4;
const DAC = 0xcc;
const SOS = 0xda;
const EOI = 0xd9;
const DQT = 0xdb;
const DRI = 0xdd;
const APP2 = 0xe2;
const APP14 = 0xee;

const isRestart = (marker: number): boolean => marker >= 0xd0 && marker <= 0xd7;
/** Every start-of-frame marker, the ones no phone shows included. */
const isFrame = (marker: number): boolean => marker >= 0xc0 && marker <= 0xcf && marker !== DHT && marker !== 0xc8 && marker !== DAC;

function writeSegment(marker: number, payload: Buffer): Buffer {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([head, payload]);
}

/** Where the picture data that starts at `from` ends: the next real marker, or -1 when the file stops first. */
function endOfScan(input: Buffer, from: number): number {
  let at = from;
  for (;;) {
    at = input.indexOf(0xff, at);
    if (at < 0) return -1;
    let next = at + 1;
    while (input[next] === 0xff) next += 1;
    if (next >= input.length) return -1;
    // FF 00 is a data byte and FF D0–D7 a restart marker: both belong to the picture.
    if (input[next] !== 0 && !isRestart(input[next]!)) return at;
    at = next + 1;
  }
}

/**
 * Rebuilds a chat photo from only the parts a picture needs (release 2). It
 * looks at the real bytes, never at a file name or header, and copies the
 * tables, the frame, the scans, the colour profile and the Adobe colour marker.
 * Everything else is left out: EXIF with its GPS position and turn-the-picture
 * tag, XMP, maker data, thumbnails, comments, and whatever follows the end
 * marker. The phone therefore has to save the photo upright first.
 *
 * No picture is decoded: damaged picture data inside a well-formed file is
 * kept and shows as a damaged picture.
 */
export function cleanJpeg(input: Buffer): JpegCleanResult {
  if (input.length === 0) return refuse("PHOTO_INVALID");
  if (input.length < 3 || input[0] !== 0xff || input[1] !== 0xd8 || input[2] !== 0xff) return refuse("PHOTO_TYPE_UNSUPPORTED");

  const kept: Buffer[] = [START];
  let frame: { width: number; height: number } | null = null;
  let scans = 0;
  let at = 2;
  for (;;) {
    if (input[at] !== 0xff) return refuse("PHOTO_INVALID");
    // Any number of FF bytes may stand before a marker.
    while (input[at] === 0xff) at += 1;
    if (at >= input.length) return refuse("PHOTO_INVALID");
    const marker = input[at]!;
    at += 1;
    if (marker === EOI) break;
    // Markers without a length have no place outside the picture data.
    if (marker < 0xc0 || isRestart(marker) || marker === 0xd8 || at + 2 > input.length) return refuse("PHOTO_INVALID");
    const length = input.readUInt16BE(at);
    if (length < 2 || at + length > input.length) return refuse("PHOTO_INVALID");
    const payload = input.subarray(at + 2, at + length);
    at += length;

    if (isFrame(marker)) {
      const readable = marker === SOF_BASELINE || marker === SOF_EXTENDED || marker === SOF_PROGRESSIVE;
      // 8 bits a colour, and 3 bytes for each of its 1, 3 or 4 colour parts.
      if (frame || !readable || payload[0] !== 8 || ![1, 3, 4].includes(payload[5]!) || payload.length !== 6 + 3 * payload[5]!) {
        return refuse("PHOTO_INVALID");
      }
      frame = { height: payload.readUInt16BE(1), width: payload.readUInt16BE(3) };
      if (frame.width === 0 || frame.height === 0) return refuse("PHOTO_INVALID");
      kept.push(writeSegment(marker, payload));
    } else if (marker === SOS) {
      if (!frame || payload.length !== 4 + 2 * payload[0]!) return refuse("PHOTO_INVALID");
      const end = endOfScan(input, at);
      if (end <= at) return refuse("PHOTO_INVALID");
      kept.push(writeSegment(marker, payload), input.subarray(at, end));
      scans += 1;
      at = end;
    } else if (marker === DQT || marker === DHT || (marker === DRI && payload.length === 2)) {
      kept.push(writeSegment(marker, payload));
    } else if (marker === APP2 && payload.subarray(0, ICC_PROFILE.length).equals(ICC_PROFILE)) {
      kept.push(writeSegment(marker, payload));
    } else if (marker === APP14 && payload.length >= ADOBE_LENGTH && payload.subarray(0, ADOBE.length).equals(ADOBE)) {
      kept.push(writeSegment(marker, payload.subarray(0, ADOBE_LENGTH)));
    }
  }
  if (!frame || scans === 0) return refuse("PHOTO_INVALID");
  if (frame.width > CHAT_PHOTO_MAX_SIDE || frame.height > CHAT_PHOTO_MAX_SIDE) return refuse("PHOTO_TOO_LARGE");
  kept.push(END);
  const bytes = Buffer.concat(kept);
  if (bytes.length > CHAT_PHOTO_MAX_BYTES) return refuse("PHOTO_TOO_LARGE");

  // A second reader has to agree on what was written.
  try {
    const size = imageSize(bytes);
    if (size.type !== "jpg" || size.width !== frame.width || size.height !== frame.height) return refuse("PHOTO_INVALID");
  } catch {
    return refuse("PHOTO_INVALID");
  }
  return { ok: true, bytes, ...frame };
}
