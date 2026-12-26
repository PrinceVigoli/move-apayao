/**
 * The sound of a ride offer. The phone plays it as a notification on its own
 * channel, so it also works with the app closed (then the server's push rings)
 * and it stops when the notification is dismissed. lib/offer-ring.ts does the
 * phone's part.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */
import type { Trip } from "@workspace/api-client-react";
import { offerTiles } from "./offer-view";
import {
  OFFER_RING_TYPE,
  OFFER_VIBRATION_PATTERN,
  isOfferPush,
  isRing,
  offerPushSilentInForeground,
  receivesRideOffers,
} from "./ride-offer";

/** The server's offer push names this channel. Android never changes a channel's sound, so a new sound needs a new id. */
export const RING_CHANNEL_ID = "ride-offers-v1";
/** assets/sounds, made by scripts/make-offer-ring.mjs: 30 s, as long as an offer. */
export const RING_SOUND = "offer_ring.wav";

const [WAIT, ...BUZZ] = OFFER_VIBRATION_PATTERN;
/** The offer screen's buzzing, for the whole 30 s (a channel's pattern does not repeat). */
export const RING_VIBRATION: number[] = [WAIT, ...Array.from({ length: 12 }, () => BUZZ).flat()];

/** The server's title for an offer push (api-server dispatch.ts). */
const OFFER_TITLE = "New ride request";
/** How expo-notifications names a notification Android showed by itself, for a push while the app was closed. */
const SHOWN_BY_ANDROID = "expo-notifications://foreign_notifications";
/** An offer lives 30 s, and its push cannot come before it: after this it is over for sure. */
const OFFER_OVER_MS = 35_000;
const LOOK_EVERY_MS = 30_000;

type OfferTrip = Pick<Trip, "id" | "pickupLegKm" | "pickupLegApproximate" | "distanceKm" | "fareAmount">;

export interface RingContent {
  title: string;
  body: string;
  data: { type: typeof OFFER_RING_TYPE; tripId: number };
}

export interface ShownNotification {
  id: string;
  title: string | null;
  data: unknown;
  /** When this phone showed it, by its own clock. */
  shownAtMs: number;
}

export interface RingDevice {
  ensureChannel(): Promise<unknown>;
  shown(): Promise<ShownNotification[]>;
  present(id: string, content: RingContent): Promise<unknown>;
  dismiss(id: string): Promise<unknown>;
  wait(ms: number): Promise<void>;
}

export function ringId(tripId: number): string {
  return `offer-ring-${tripId}`;
}

export function ringContent(trip: OfferTrip): RingContent {
  const tiles = offerTiles(trip);
  const known = (label: string, value: string) => (value === "--" ? [] : [label + value]);
  return {
    title: OFFER_TITLE,
    body: [...known("To pickup ", tiles.toPickup), ...known("Trip ", tiles.trip), ...known("", tiles.fare)].join(" · "),
    data: { type: OFFER_RING_TYPE, tripId: trip.id },
  };
}

/** An offer push Android showed by itself. Its data cannot be read back. */
function unreadableOfferPush(shown: ShownNotification): boolean {
  return shown.id.startsWith(SHOWN_BY_ANDROID) && shown.title === OFFER_TITLE;
}

/** Whether a shown notification is the server's push for this offer. */
export function offerPushOf(shown: ShownNotification, tripId: number): boolean {
  if (isOfferPush(shown.data)) return Number((shown.data as { tripId?: unknown }).tripId) === tripId;
  // A driver has one offer at a time, so it is this one.
  return unreadableOfferPush(shown);
}

/** The push of an offer that nobody answered in time. "New ride request" is no longer true. */
export function offerPushIsOld(shown: ShownNotification, nowMs: number): boolean {
  return (isOfferPush(shown.data) || unreadableOfferPush(shown)) && nowMs - shown.shownAtMs > OFFER_OVER_MS;
}

/** What a notification does while the app is in front. */
export function foregroundBehaviour(input: {
  variant: "ejeep" | "trike";
  data: unknown;
  /** Its chat is on screen. */
  chatOnScreen: boolean;
  /** The offer this ring is for is still waiting for an answer. */
  ringWanted: boolean;
}): { banner: boolean; list: boolean; sound: boolean } {
  const { variant, data, chatOnScreen, ringWanted } = input;
  const all = (on: boolean) => ({ banner: on, list: on, sound: on });
  if (isRing(data)) return all(receivesRideOffers(variant) && ringWanted);
  if (chatOnScreen) return all(false);
  // The offer opens its own screen, which rings.
  if (offerPushSilentInForeground(variant, data)) return { banner: false, list: true, sound: false };
  return all(true);
}

/** The phone's sound for a ride request (modules/phone-sound). */
export interface PhoneSound {
  /** Neither on silent nor on vibrate. */
  on: boolean;
  /** 0 to 1. */
  volume: number;
  /** Android's interruption filter: 1 lets everything through, 2 is "Do not disturb" with exceptions, more is stricter. */
  filter: number;
}

/** 0 to 3 of 15: not to be heard next to a running engine. */
const TOO_QUIET = 0.25;

/** Why the driver would not hear a ride request. */
export type RingSilence = "notifications_off" | "requests_muted" | "do_not_disturb" | "too_quiet";

/** Null when a ride request can be heard. */
export function ringSilence(input: {
  allowed: boolean;
  channel: { importance: number; sound: string | null; bypassDnd: boolean } | null;
  /** Null when the phone does not tell. */
  sound: PhoneSound | null;
}): RingSilence | null {
  const { allowed, channel, sound } = input;
  if (!allowed) return "notifications_off";
  // 5 is expo's AndroidImportance.DEFAULT, the lowest that makes a sound.
  if (channel && (channel.importance < 5 || channel.sound === null)) return "requests_muted";
  if (!sound) return null;
  // A driver can make ride requests an exception in the phone's settings.
  const exception = sound.filter === 2 && channel?.bypassDnd === true;
  if (sound.filter > 1 && !exception) return "do_not_disturb";
  // While "Do not disturb" is on, Android names every phone silent; the volume still tells: a muted one has 0.
  return (sound.on || exception) && sound.volume >= TOO_QUIET ? null : "too_quiet";
}

/** Home's notice for each reason. */
export const RING_NOTICE: Record<RingSilence, { text: string; button: string; hint: string }> = {
  notifications_off: {
    text: "Turn on notifications to hear ride requests",
    button: "Open settings",
    hint: "Opens this app's settings, where you can turn on notifications",
  },
  requests_muted: {
    text: "The sound of “Ride requests” is off on this phone",
    button: "Open settings",
    hint: "Opens the settings of ride requests, where you can turn their sound on",
  },
  do_not_disturb: {
    text: "“Do not disturb” is on. Ride requests make no sound.",
    button: "Open settings",
    hint: "Opens the phone's settings, where you can turn it off",
  },
  too_quiet: {
    text: "Your phone is too quiet for ride requests",
    button: "Turn on sound",
    hint: "Turns the sound of your phone on and up",
  },
};

/** Rings one offer at a time. Starting and stopping can overlap; the last word wins. */
export class OfferRing {
  private current: { tripId: number } | null = null;
  private lookedAtMs = -Infinity;

  constructor(
    private readonly phone: RingDevice,
    /** False in the LGU build, which gets no ride offers. */
    private readonly enabled = true,
  ) {}

  wants(tripId: number): boolean {
    return this.current?.tripId === tripId;
  }

  /** Does nothing when this offer is ringing already. */
  async start(trip: OfferTrip): Promise<void> {
    if (!this.enabled || this.wants(trip.id)) return;
    if (this.current) void this.stop(this.current.tripId);
    const mine = { tripId: trip.id };
    this.current = mine;
    await this.phone.ensureChannel().catch(() => undefined);
    // The push rings already if it came while the app was closed: never two.
    await this.dismissPushes(trip.id);
    if (this.current !== mine) return;
    // Refused (notifications are off): the phone still buzzes.
    await this.phone.present(ringId(trip.id), ringContent(trip)).catch(() => undefined);
    if (this.wants(trip.id)) await this.dismissPushes(trip.id);
    else await this.dismiss(ringId(trip.id));
  }

  /** Silence, and nothing of this offer left in the notification list. */
  async stop(tripId: number): Promise<void> {
    if (!this.enabled) return;
    if (this.wants(tripId)) this.current = null;
    // Android may show a ring a moment after it said it did, so look again.
    for (const later of [0, 400, 1500]) {
      if (later) await this.phone.wait(later);
      if (this.wants(tripId)) return;
      await Promise.all([this.dismiss(ringId(tripId)), this.dismissPushes(tripId)]);
    }
  }

  /** Rings left behind when Android closed the app during an offer, and the pushes of offers that are over. */
  async clearOld(nowMs: number): Promise<void> {
    if (!this.enabled) return;
    for (const shown of await this.shown()) {
      const oldRing = isRing(shown.data) && !(this.current && shown.id === ringId(this.current.tripId));
      if (oldRing || offerPushIsOld(shown, nowMs)) await this.dismiss(shown.id);
    }
  }

  /** For the background task, which runs with every position: no old request stays on the lock screen either. */
  async clearOldNowAndThen(nowMs: number): Promise<void> {
    const since = nowMs - this.lookedAtMs;
    // Below zero: the phone's clock was set back.
    if (since >= 0 && since < LOOK_EVERY_MS) return;
    this.lookedAtMs = nowMs;
    await this.clearOld(nowMs);
  }

  private async dismissPushes(tripId: number): Promise<void> {
    const pushes = (await this.shown()).filter((n) => offerPushOf(n, tripId));
    await Promise.all(pushes.map((n) => this.dismiss(n.id)));
  }

  private shown(): Promise<ShownNotification[]> {
    return this.phone.shown().catch(() => []);
  }

  private dismiss(id: string): Promise<unknown> {
    return this.phone.dismiss(id).catch(() => undefined);
  }
}
