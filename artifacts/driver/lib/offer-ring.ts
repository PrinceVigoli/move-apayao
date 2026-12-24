/** The phone's part of the ride offer ring; the rules are in lib/offer-ring-core.ts. */
import { Platform } from "react-native";
import * as Notifications from "expo-notifications";
import type { Trip } from "@workspace/api-client-react";
import { APP_VARIANT } from "@/lib/app-variant";
import {
  OfferRing,
  RING_CHANNEL_ID,
  RING_SOUND,
  RING_VIBRATION,
  ringHeard,
  type RingDevice,
} from "@/lib/offer-ring-core";
import { receivesRideOffers } from "@/lib/ride-offer";

const ANDROID = Platform.OS === "android";

/** Must exist before an offer push arrives, or Android uses its plain default sound. */
export async function ensureRingChannel(): Promise<void> {
  if (!ANDROID) return;
  await Notifications.setNotificationChannelAsync(RING_CHANNEL_ID, {
    name: "Ride requests",
    importance: Notifications.AndroidImportance.MAX,
    sound: RING_SOUND,
    // Like a phone call: follows the ring volume and silent mode.
    audioAttributes: {
      usage: Notifications.AndroidAudioUsage.NOTIFICATION_RINGTONE,
      contentType: Notifications.AndroidAudioContentType.SONIFICATION,
    },
    vibrationPattern: RING_VIBRATION,
    enableVibrate: true,
  });
}

const phone: RingDevice = {
  ensureChannel: ensureRingChannel,
  shown: async () =>
    (await Notifications.getPresentedNotificationsAsync()).map(({ request }) => ({
      id: request.identifier,
      title: request.content.title,
      data: request.content.data,
    })),
  present: (identifier, { title, body, data }) =>
    Notifications.scheduleNotificationAsync({
      identifier,
      content: { title, body, data, sound: RING_SOUND },
      trigger: ANDROID ? { channelId: RING_CHANNEL_ID } : null,
    }),
  dismiss: (id) => Notifications.dismissNotificationAsync(id),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

const offerRing = new OfferRing(phone, receivesRideOffers(APP_VARIANT) && Platform.OS !== "web");

export const startOfferRing = (trip: Trip): Promise<void> => offerRing.start(trip);
export const stopOfferRing = (tripId: number): Promise<void> => offerRing.stop(tripId);
export const clearOldRings = (): Promise<void> => offerRing.clearOld();

/** For the notification handler: the offer a ring belongs to is still waiting for an answer. */
export function ringWanted(data: unknown): boolean {
  return offerRing.wants(Number((data as { tripId?: unknown } | null | undefined)?.tripId));
}

/** Whether the driver can hear a ride request. */
export async function ringAllowed(): Promise<boolean> {
  const { granted } = await Notifications.getPermissionsAsync();
  return ringHeard(granted, ANDROID ? await Notifications.getNotificationChannelAsync(RING_CHANNEL_ID) : null);
}
