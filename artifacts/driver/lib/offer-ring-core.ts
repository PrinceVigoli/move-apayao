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

/** Whether a shown notification is the server's push for this offer. */
export function offerPushOf(shown: ShownNotification, tripId: number): boolean {
  if (isOfferPush(shown.data)) return Number((shown.data as { tripId?: unknown }).tripId) === tripId;
  // Its data cannot be read back. A driver has one offer at a time, so it is this one.
  return shown.id.startsWith(SHOWN_BY_ANDROID) && shown.title === OFFER_TITLE;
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

/** Whether the driver can hear a ring: allowed, and the channel not turned down in the phone's settings. */
export function ringHeard(allowed: boolean, channel: { importance: number; sound: string | null } | null): boolean {
  // 5 is expo's AndroidImportance.DEFAULT, the lowest that makes a sound.
  return allowed && (channel === null || (channel.importance >= 5 && channel.sound !== null));
}

/** Rings one offer at a time. Starting and stopping can overlap; the last word wins. */
export class OfferRing {
  private current: { tripId: number } | null = null;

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

  /** Rings left behind when Android closed the app during an offer. */
  async clearOld(): Promise<void> {
    if (!this.enabled) return;
    for (const { id, data } of await this.shown()) {
      if (isRing(data) && !(this.current && id === ringId(this.current.tripId))) await this.dismiss(id);
    }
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
