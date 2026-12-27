/**
 * Trip chat wording and presentation rules (Part 26), for the Trike Driver app.
 *
 * Copied from the passenger app's lib/chat-copy.ts (artifacts/mobile; the two
 * apps share no package) and turned around to the driver's side: the driver's
 * quick replies, the driver's closed-chat wording, and no location sharing
 * (only the passenger shares a location; the driver opens it in navigation).
 *
 * Plain TypeScript with no React Native imports so it can be unit tested with
 * node:test. The app has no language setting, so labels are English; the
 * quick replies are keyed by code so a Filipino table can be added here.
 */

export interface QuickReply {
  code: string;
  label: string;
}

/** The driver's quick replies (spec order). */
export const DRIVER_QUICK_REPLIES: readonly QuickReply[] = [
  { code: "on_my_way", label: "I'm on my way" },
  { code: "arrived", label: "I've arrived at the pickup" },
  { code: "running_late", label: "Running about 5 minutes late" },
  { code: "wait_at_road", label: "Please wait by the main road" },
  { code: "cant_find_you", label: "I can't find you — where exactly are you?" },
];

const PASSENGER_QUICK_REPLY_LABELS: Record<string, string> = {
  coming_out: "I'm coming out now",
  at_pickup: "I'm at the pickup point",
  wait_2_min: "Please wait 2 minutes",
  where_are_you: "Where are you?",
};

const QUICK_REPLY_LABELS: Record<string, string> = {
  ...PASSENGER_QUICK_REPLY_LABELS,
  ...Object.fromEntries(DRIVER_QUICK_REPLIES.map((q) => [q.code, q.label])),
};

/** The label for a quick-reply code; the text stored at send time if the code is unknown. */
export function quickReplyLabel(code: string | null, stored: string | null): string {
  if (code && Object.hasOwn(QUICK_REPLY_LABELS, code)) return QUICK_REPLY_LABELS[code]!;
  return stored && stored.trim() ? stored : "Quick reply";
}

export interface MessageContent {
  kind: string;
  body: string | null;
  quickReplyCode: string | null;
  /** Set when the message is a photo. Its kind and body are only for old apps. */
  photo?: { width: number; height: number } | null;
}

/** What a message says, for the bubble, the screen reader and announcements. */
export function messageText(message: MessageContent): string {
  if (message.photo) return "Photo";
  switch (message.kind) {
    case "photo": // one still on this phone
      return "Photo";
    case "quick_reply":
      return quickReplyLabel(message.quickReplyCode, message.body);
    case "location":
      return "Shared a location";
    case "deleted":
      return "Message removed";
    default:
      return message.body ?? "";
  }
}

/** Why the chat is read-only. `reassigned` comes from the stream when the trip moved to another driver. */
export function closedReasonText(reason: string | null): string {
  switch (reason) {
    case "cancelled":
      return "Chat closed — this trip was cancelled.";
    case "expired":
      return "Chat closed — chat stays open for 30 minutes after a trip ends.";
    case "not_started":
      return "Chat opens when you accept the trip.";
    case "reassigned":
      return "Chat closed — another driver now has this trip.";
    default:
      return "Chat closed.";
  }
}

/** Part 26 driver road safety: shown while the text box is locked. */
export const MOVING_LOCK_TEXT = "Pull over to type — quick replies still work";
export const FORBIDDEN_TEXT = "You're no longer the driver on this trip, so this chat is read-only.";
export const TRIP_LIMIT_TEXT = "You've reached the message limit for this trip. Please call your passenger instead.";
export const OFFLINE_TEXT = "No signal. Messages will send when it's back.";
export const SAVED_TEXT = "Showing your saved chat. Reconnect to send messages.";
export const LOADING_TEXT = "Loading chat…";
export const OUTBOX_FULL_TEXT = "Waiting for your earlier messages to send…";

export const PHOTO_MOVING_TEXT = "Pull over to send a photo";
export const PHOTOS_WAITING_TEXT = "Wait for your photos to send first.";
export const PHOTO_LIMIT_TEXT = "You have sent the most photos for this trip.";
export const PHOTO_INVALID_TEXT = "This photo could not be read. Choose another photo.";
export const PHOTO_TOO_LARGE_TEXT = "This photo is too big. Choose another photo.";
export const PHOTO_NOT_SAVED_TEXT = "Couldn't save the photo. Free some space and try again.";
export const PHOTO_TYPE_TEXT = "Only photos can be sent.";
/** A server that is not updated yet has no address for photos. */
export const PHOTO_NOT_YET_TEXT = "Photos can't be sent yet.";

export function rateLimitedText(seconds: number): string {
  return `You're sending messages quickly. They'll go out in ${seconds} s.`;
}

/** Screen-reader copy, spoken once at a state change (never per second or per keystroke). */
export function rateLimitedAnnouncement(seconds: number): string {
  return `You're sending messages quickly. They'll go out in about ${seconds} seconds.`;
}
export const SEND_AGAIN_TEXT = "You can send messages again.";
export const CHAR_LIMIT_REACHED_TEXT = "Character limit reached.";
export const CHAR_LIMIT_OVER_TEXT = "Your message is over the character limit.";
export const charactersLeftText = (n: number): string => `${n} characters left`;

/** Text a failed message shows under its bubble. */
export function failureText(failure: string | null, detail: string | null): string {
  switch (failure) {
    case "gave_up":
      return "Not sent — tap to retry";
    case "closed":
      return "Not sent — chat closed";
    case "forbidden":
      return "Not sent — you're no longer on this trip";
    case "trip_limit":
      return "Not sent — message limit reached";
    case "photo_limit":
      return `Not sent — ${PHOTO_LIMIT_TEXT}`;
    case "invalid":
      return detail ? `Not sent — ${detail}` : "Not sent";
    default:
      return "Not sent";
  }
}

export interface LinkSegment {
  text: string;
  /** The URL to open, or null for plain text. Only http(s) is ever linked. */
  url: string | null;
}

const LINK_RE = /\b(?:https?:\/\/|www\.)[^\s<>"']+/gi;
const TRAILING_PUNCTUATION = /[.,;:!?'")\]}]+$/;

/**
 * Splits text into plain and link segments. Phone numbers and links are not
 * filtered by the server (Part 26); links open only after a confirm.
 */
export function splitLinks(text: string): LinkSegment[] {
  const out: LinkSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(LINK_RE)) {
    let raw = match[0];
    const start = match.index ?? 0;
    // Keep trailing punctuation (and an unmatched ")") outside the link.
    const trail = raw.match(TRAILING_PUNCTUATION)?.[0] ?? "";
    if (trail) raw = raw.slice(0, raw.length - trail.length);
    if (!raw || /^www\.$/i.test(raw)) continue;
    if (start > last) out.push({ text: text.slice(last, start), url: null });
    const url = /^www\./i.test(raw) ? `https://${raw}` : raw;
    out.push({ text: raw, url });
    last = start + raw.length;
  }
  if (last < text.length) out.push({ text: text.slice(last), url: null });
  return out;
}

/** Apayao bounding box `120.70,17.50,121.80,18.70` (the server checks it too). */
export const APAYAO_BBOX = { minLon: 120.7, minLat: 17.5, maxLon: 121.8, maxLat: 18.7 } as const;

/** A shared location the driver can navigate to (the server only stores ones inside Apayao). */
export function insideApayao(lat: number, lon: number): boolean {
  return (
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= APAYAO_BBOX.minLat &&
    lat <= APAYAO_BBOX.maxLat &&
    lon >= APAYAO_BBOX.minLon &&
    lon <= APAYAO_BBOX.maxLon
  );
}

/** The bubble's screen-reader label: sender, time, text, then state. */
export function bubbleAccessibilityLabel(input: {
  sender: string;
  time: string;
  text: string;
  state: string | null;
}): string {
  const head = `${input.sender}, ${input.time}: ${input.text}`;
  return input.state ? `${head}. ${input.state}` : head;
}
