/** The phone's part of the ride offer ring; the rules are in lib/offer-ring-core.ts. */
import { Platform } from "react-native";
import { requireOptionalNativeModule } from "expo";
import * as Notifications from "expo-notifications";
import type { Trip } from "@workspace/api-client-react";
import { APP_VARIANT } from "@/lib/app-variant";
import {
  OfferRing,
  RING_CHANNEL_ID,
  RING_SOUND,
  RING_VIBRATION,
  ringSilence,
  type PhoneSound,
  type RingDevice,
  type RingSilence,
} from "@/lib/offer-ring-core";
import { receivesRideOffers } from "@/lib/ride-offer";

const ANDROID = Platform.OS === "android";
/** modules/phone-sound; not on an iPhone and not in Expo Go. */
const phoneSound = requireOptionalNativeModule<{ read(): PhoneSound | null; turnOn(): void }>("PhoneSound");

/** Must exist before an offer push arrives, or Android uses its plain default sound. */
export async function ensureRingChannel(): Promise<void> {
  if (!ANDROID) return;
  await Notifications.setNotificationChannelAsync(RING_CHANNEL_ID, {
    name: "Ride requests",
    importance: Notifications.AndroidImportance.MAX,
    sound: RING_SOUND,
    // Like a phone call: follows the ring volume and silent mode. Since Android 16 it is
    // the notification volume, whatever is asked for here (modules/phone-sound knows).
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
    (await Notifications.getPresentedNotificationsAsync()).map(({ date, request }) => ({
      id: request.identifier,
      title: request.content.title,
      data: request.content.data,
      shownAtMs: ANDROID ? date : date * 1000,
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
export const clearOldRings = (): Promise<void> => offerRing.clearOld(Date.now());
export const clearOldRingsNowAndThen = (): Promise<void> => offerRing.clearOldNowAndThen(Date.now());

/** For the notification handler: the offer a ring belongs to is still waiting for an answer. */
export function ringWanted(data: unknown): boolean {
  return offerRing.wants(Number((data as { tripId?: unknown } | null | undefined)?.tripId));
}

/** Why the driver would not hear a ride request now; null when they would. */
export async function whyNoRing(): Promise<RingSilence | null> {
  const { granted } = await Notifications.getPermissionsAsync();
  return ringSilence({
    allowed: granted,
    channel: ANDROID ? await Notifications.getNotificationChannelAsync(RING_CHANNEL_ID) : null,
    sound: phoneSound?.read() ?? null,
  });
}

/** For the driver's tap. Out of silent mode Android lets only the driver switch: ask whyNoRing again. */
export function turnOnSound(): void {
  phoneSound?.turnOn();
}
