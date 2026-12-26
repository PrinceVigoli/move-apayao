/**
 * Trip chat wording and presentation rules (Part 26), for the passenger app.
 *
 * Plain TypeScript with no React Native imports so it can be unit tested with
 * node:test. The app has no language setting yet, so labels are English; the
 * quick replies are keyed by code so a Filipino table can be added here.
 */
import type { ChatMessage } from "./chat-core";
import { isTripEnded } from "./trip-share";

export interface QuickReply {
  code: string;
  label: string;
}

/** The passenger's quick replies (spec order). */
export const PASSENGER_QUICK_REPLIES: readonly QuickReply[] = [
  { code: "coming_out", label: "I'm coming out now" },
  { code: "at_pickup", label: "I'm at the pickup point" },
  { code: "wait_2_min", label: "Please wait 2 minutes" },
  { code: "where_are_you", label: "Where are you?" },
];

/** The passenger's location button: sends a `location` message, never a quick reply. */
export const SHARE_LOCATION_CODE = "share_location";
export const SHARE_LOCATION_LABEL = "Share my location";

const DRIVER_QUICK_REPLY_LABELS: Record<string, string> = {
  on_my_way: "I'm on my way",
  arrived: "I've arrived at the pickup",
  running_late: "Running about 5 minutes late",
  wait_at_road: "Please wait by the main road",
  cant_find_you: "I can't find you — where exactly are you?",
};

const QUICK_REPLY_LABELS: Record<string, string> = {
  ...DRIVER_QUICK_REPLY_LABELS,
  ...Object.fromEntries(PASSENGER_QUICK_REPLIES.map((q) => [q.code, q.label])),
};

/** The label for a quick-reply code; the text stored at send time if the code is unknown. */
export function quickReplyLabel(code: string | null, stored: string | null): string {
  if (code && Object.hasOwn(QUICK_REPLY_LABELS, code)) return QUICK_REPLY_LABELS[code]!;
  return stored && stored.trim() ? stored : "Quick reply";
}

/**
 * What stands above the message box to be sent with one tap. All of it is
 * about the pickup, so nothing during the ride. After it only the location,
 * for something that was left behind.
 */
export function chatShortcuts(status: string | undefined): "all" | "location" | "none" {
  if (status === "accepted" || status === "arrived") return "all";
  return status === "completed" ? "location" : "none";
}

interface RideEnd {
  status: string;
  completedAt?: string | null;
}
interface ChatEnd {
  chatOpen: boolean;
  closesAt: string | null;
}

const OPEN_AFTER_RIDE_MS = 30 * 60_000;
/** The page asks every 15 s. An older answer is a copy: it can have closed since. */
const FRESH_ANSWER_MS = 60_000;

/**
 * Whether the driver can still be written to after the ride. `answeredAt`:
 * when the server's answer came, by the phone's clock. A fresh answer is
 * right also when that clock is wrong; only an older one is judged by the
 * clock. A chat that was last read before the ride ended does not say when it
 * closes.
 */
export function chatOpenAfterRide(
  trip: RideEnd | undefined,
  chat: ChatEnd | undefined,
  answeredAt: number,
  nowMs: number,
): boolean {
  if (trip?.status !== "completed" || !chat?.chatOpen) return false;
  const age = nowMs - answeredAt;
  if (age >= 0 && age < FRESH_ANSWER_MS) return true;
  return nowMs < (chat.closesAt ? Date.parse(chat.closesAt) : Date.parse(trip.completedAt ?? "") + OPEN_AFTER_RIDE_MS);
}

/** The words on the chat button of the ride's page. */
export function chatButtonText(input: {
  trip: RideEnd;
  chat: ChatEnd | undefined;
  answeredAt: number;
  firstName: string | null;
  nowMs: number;
}): string {
  if (chatOpenAfterRide(input.trip, input.chat, input.answeredAt, input.nowMs)) {
    return `Left something behind? Message ${input.firstName ?? "your driver"}`;
  }
  return isTripEnded(input.trip.status) ? "View chat" : "Message your driver";
}

/** How the ride stands. `closesAt` is set only after a completed ride, so the chat knows it also without the trip. */
export function chatRideStatus(tripStatus: string | undefined, closesAt: string | null | undefined): string | undefined {
  return closesAt ? "completed" : tripStatus;
}

/** The line under the driver's name. `live`: new messages come at once; after the ride that word would only confuse. */
export function chatStatusText(status: string | undefined, live: boolean): string {
  const now = live ? " · Live" : "";
  switch (status) {
    case "accepted":
      return `Driver is on the way${now}`;
    case "arrived":
      return `Driver has arrived${now}`;
    case "in_progress":
      return `On your trip${now}`;
    case "completed":
      return "Trip completed";
    case "cancelled":
      return "Trip cancelled";
    default:
      return `Trip chat${now}`;
  }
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

/** What the screen reader says when a message from the other side arrives. */
export function arrivalAnnouncement(sender: string, message: MessageContent): string {
  return message.photo ? `${sender} sent a photo` : `${sender} says: ${messageText(message)}`;
}

/**
 * The driver's newest unread message in one line, for the tracking page:
 * "Ramon: I will stop at the main gate". During the ride only one that was
 * sent after it began: an older one was about the pickup.
 */
export function driverMessageLine(input: {
  messages: readonly ChatMessage[];
  myLastReadId: number;
  driverId: string | null | undefined;
  firstName: string | null;
  riding: boolean;
  startedAt: string | null | undefined;
}): string | null {
  const from = input.riding ? Date.parse(input.startedAt ?? "") : 0;
  let newest: ChatMessage | null = null;
  for (const m of input.messages) {
    if (m.mine || m.kind === "deleted" || m.driverId !== input.driverId || m.id <= input.myLastReadId) continue;
    if (Date.parse(m.createdAt) >= from && (!newest || m.id > newest.id)) newest = m;
  }
  if (!newest) return null;
  const name = input.firstName ?? "Your driver";
  if (newest.photo) return `${name} sent a photo`;
  if (newest.kind === "location") return `${name} shared a location`;
  return `${name}: ${messageText(newest).replace(/\s+/g, " ")}`;
}

/** Why the chat is read-only. `reassigned` comes from the stream when the trip moved to another driver. */
export function closedReasonText(reason: string | null): string {
  switch (reason) {
    case "cancelled":
      return "Chat closed — this trip was cancelled.";
    case "expired":
      return "Chat closed — chat stays open for 30 minutes after a trip ends.";
    case "not_started":
      return "Chat opens when a driver accepts your trip.";
    case "reassigned":
      return "Chat closed — another driver now has this trip.";
    default:
      return "Chat closed.";
  }
}

export const FORBIDDEN_TEXT = "You're no longer on this trip, so this chat is read-only.";
export const TRIP_LIMIT_TEXT = "You've reached the message limit for this trip. Please call your driver instead.";
export const OFFLINE_TEXT = "No signal. Messages will send when you have signal.";
export const SAVED_TEXT = "Showing your saved chat. Reconnect to send messages.";
export const LOADING_TEXT = "Loading chat…";
export const OUTBOX_FULL_TEXT = "Waiting for your earlier messages to send…";

export const PHOTOS_WAITING_TEXT = "Wait for your photos to send first.";
export const PHOTO_LIMIT_TEXT = "You have sent the most photos for this trip.";
export const PHOTO_INVALID_TEXT = "This photo could not be read. Choose another photo.";
export const PHOTO_TOO_LARGE_TEXT = "This photo is too big. Choose another photo.";
export const PHOTO_TYPE_TEXT = "Only photos can be sent.";
export const PHOTO_NO_SPACE_TEXT = "Your phone is out of space. The photo was not sent.";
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
const characters = (n: number): string => `${n} ${n === 1 ? "character" : "characters"}`;
export const charactersLeftText = (n: number): string => `${characters(n)} left`;
export const charactersOverText = (n: number): string => `${characters(n)} over the limit`;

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

/** A best fix worse than this is "approximate" (Part 24), so the passenger confirms again. */
export const LOCATION_APPROXIMATE_M = 50;
/** A fix worse than this is no help to a driver looking for the passenger. */
export const LOCATION_UNUSABLE_M = 1000;
/** A fix older than this is not "fresh". */
export const FIX_MAX_AGE_MS = 30_000;
/** Device clocks drift: a fix stamped up to this far ahead still counts. */
const FUTURE_SKEW_MS = 5_000;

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

export type LocationShareDecision =
  | { kind: "ok"; accuracyM: number }
  | { kind: "approximate"; accuracyM: number | null }
  | { kind: "stale" }
  | { kind: "too_imprecise"; accuracyM: number }
  | { kind: "outside_area" };

/** Whether a device fix may be shared with the driver as the passenger's location. */
export function locationShareDecision(
  fix: { lat: number; lon: number; accuracyM: number | null; fixedAtMs: number },
  nowMs: number,
): LocationShareDecision {
  if (!insideApayao(fix.lat, fix.lon)) return { kind: "outside_area" };
  const age = nowMs - fix.fixedAtMs;
  if (!Number.isFinite(age) || age > FIX_MAX_AGE_MS || age < -FUTURE_SKEW_MS) return { kind: "stale" };
  const acc = fix.accuracyM;
  const known = typeof acc === "number" && Number.isFinite(acc) && acc >= 0;
  if (!known) return { kind: "approximate", accuracyM: null };
  if (acc > LOCATION_UNUSABLE_M) return { kind: "too_imprecise", accuracyM: acc };
  if (acc > LOCATION_APPROXIMATE_M) return { kind: "approximate", accuracyM: acc };
  return { kind: "ok", accuracyM: acc };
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

/** The same for a photo: "Photo from Ramon, 4:43 PM". */
export function photoAccessibilityLabel(input: { sender: string; time: string; state: string | null }): string {
  const head = `Photo from ${input.sender}, ${input.time}`;
  return input.state ? `${head}. ${input.state}` : head;
}

/** What stands in place of a photo that is not there, or null while it loads or shows. */
export function photoLoadNote(state: "loading" | "ready" | "gone" | "no_signal" | "failed"): string | null {
  switch (state) {
    case "gone":
      return "Photo removed";
    case "no_signal":
      return "Photo · needs signal to open";
    case "failed":
      return "Photo not loaded";
    default:
      return null;
  }
}
