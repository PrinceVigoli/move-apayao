import { useEffect } from "react";
import { Alert, AppState, Platform } from "react-native";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetTripQueryKey,
  getListTripMessagesQueryKey,
  getTrip,
  registerNotificationDevice,
  unregisterNotificationDevice,
} from "@workspace/api-client-react";
import { APP_VARIANT } from "@/lib/app-variant";
import { signOutsSettled } from "@/lib/pending-sign-out";
import { getAccessToken } from "@/lib/session";
import { chatPushTripId, jwtSubject } from "@/lib/chat-core";
import { chatPushTarget } from "@/lib/chat-driving";
import { chatPushOnScreen, chatScreenShowing, noteChatPushTapped } from "@/lib/chat-surface";
import { clearOldRings, ensureRingChannel, ringWanted } from "@/lib/offer-ring";
import { foregroundBehaviour } from "@/lib/offer-ring-core";
import { receivesRideOffers, tripPushTap, tripScreenShowing } from "@/lib/ride-offer";

export const PUSH_TOKEN_KEY = "moveapayao.driverPushToken";

// The chat on screen (lib/chat-surface.ts): its pushes show no system banner.
// A C-trike ride offer in the foreground opens its screen by itself and
// rings there (components/RideOfferWatcher.tsx), so its push shows no banner
// and plays no sound either; it stays in the list.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = notification.request.content.data;
    const show = foregroundBehaviour({
      variant: APP_VARIANT,
      data,
      chatOnScreen: chatPushOnScreen(chatPushTripId(data)),
      ringWanted: ringWanted(data),
    });
    return {
      shouldShowBanner: show.banner,
      shouldShowList: show.list,
      shouldPlaySound: show.sound,
      shouldSetBadge: false,
    };
  },
});

/** Each tapped notification opens its screen once (the listener and the cold-start read can both see it). */
const handledResponses = new Set<string>();
/** One chat push opening at a time (rule 7): it waits for a trip fetch. */
let openingChat = false;
/** A chat push tapped while another was opening: opened next (the latest wins). */
let queuedChatTrip: number | null = null;

function positiveTripId(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

const NOT_YOURS = "You're no longer the driver on this trip, so its chat isn't available.";

export function usePushNotifications(enabled: boolean) {
  const router = useRouter();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled || Platform.OS === "web") return;
    let active = true;
    void (async () => {
      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync("rides", {
          name: APP_VARIANT === "trike" ? "Messages and updates" : "Updates",
          importance: Notifications.AndroidImportance.MAX,
          sound: "default",
          vibrationPattern: [0, 250, 150, 250],
        });
      }
      if (receivesRideOffers(APP_VARIANT)) {
        await ensureRingChannel().catch(() => undefined);
        void clearOldRings();
      }
      const current = await Notifications.getPermissionsAsync();
      const permission = current.granted ? current : await Notifications.requestPermissionsAsync();
      if (!permission.granted || !active) return;
      const projectId = Constants.expoConfig?.extra?.eas?.projectId;
      const token = (await Notifications.getExpoPushTokenAsync({ projectId })).data;
      if (!active) return;
      const previous = await AsyncStorage.getItem(PUSH_TOKEN_KEY);
      if (previous && previous !== token) {
        await unregisterNotificationDevice({ token: previous }).catch(() => undefined);
      }
      // An old sign-out still on its way removes this phone from the server: only then add it.
      await signOutsSettled();
      if (!active) return;
      // First, because the answer can get lost: the sign-out must know which phone to take off.
      await AsyncStorage.setItem(PUSH_TOKEN_KEY, token);
      await registerNotificationDevice({ token, platform: Platform.OS as "ios" | "android", app: "driver" });
    })().catch(() => undefined);

    /**
     * A chat push (`{type:"trip_chat", tripId, messageId}`) is acted on only
     * after the trip is fetched now and found to be this driver's (rule 16):
     * a push can outlive a rematch, or arrive for an account that has since
     * signed out (lib/chat-driving.ts chatPushTarget).
     */
    const openChat = async (tripId: number): Promise<void> => {
      // The E-Jeep build has no chat: nothing to fetch (review m9).
      if (APP_VARIANT !== "trike") return;
      if (openingChat) {
        queuedChatTrip = tripId;
        return;
      }
      // That chat is already the screen showing: nothing to stack (review m4).
      if (chatScreenShowing(tripId)) return;
      openingChat = true;
      try {
        let trip: { driverId?: string | null; status: string } | null = null;
        try {
          const res = await queryClient.fetchQuery({
            queryKey: getGetTripQueryKey(tripId),
            queryFn: ({ signal }) => getTrip(tripId, { signal }),
            staleTime: 0,
          });
          trip = res.trip;
        } catch (error) {
          const status = (error as { status?: unknown } | null)?.status;
          if (status === 403 || status === 404) {
            if (active) Alert.alert("Chat unavailable", NOT_YOURS);
            return;
          }
          // Offline or a server error: the trip screen loads it itself.
          trip = null;
        }
        const myUserId = jwtSubject(await getAccessToken().catch(() => null));
        if (!active) return;
        const target = chatPushTarget({ variant: APP_VARIANT, tripId, trip, myUserId });
        if (target.kind === "chat") {
          // Re-checked: the chat may have been opened while the trip loaded.
          if (!chatScreenShowing(tripId)) router.push(target.route as never);
        } else if (target.kind === "trip") router.push(target.route as never);
        else if (target.kind === "not_yours") Alert.alert("Chat unavailable", NOT_YOURS);
      } finally {
        openingChat = false;
        const next = queuedChatTrip;
        queuedChatTrip = null;
        if (next !== null && active) void openChat(next);
      }
    };

    const open = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      if (handledResponses.has(id)) return;
      handledResponses.add(id);
      const data = response.notification.request.content.data;
      const chatTrip = chatPushTripId(data);
      if (chatTrip !== null) {
        if (APP_VARIANT === "trike") noteChatPushTapped();
        void openChat(chatTrip);
        return;
      }
      const tripId = positiveTripId((data as { tripId?: unknown } | null | undefined)?.tripId);
      if (tripId === null) return;
      // The watcher may already have opened this offer: never a second copy
      // of the same trip screen on top of it (lib/ride-offer.ts).
      const action = tripPushTap({ variant: APP_VARIANT, data, tripId, showing: tripScreenShowing(tripId) });
      if (action === "push") router.push(`/trip/${tripId}` as never);
    };

    const subscription = Notifications.addNotificationResponseReceivedListener(open);
    // A tap that launched the app from closed may predate the listener.
    try {
      const launched = Notifications.getLastNotificationResponse();
      if (launched) {
        Notifications.clearLastNotificationResponse();
        open(launched);
      }
    } catch {
      /* not supported on this platform */
    }

    // A chat push in the foreground: refresh that chat (the trip screen's
    // badge, the navigation screen's banner).
    const received = Notifications.addNotificationReceivedListener((notification) => {
      const tripId = chatPushTripId(notification.request.content.data);
      if (tripId !== null && APP_VARIANT === "trike") {
        void queryClient.invalidateQueries({ queryKey: getListTripMessagesQueryKey(tripId) });
      }
    });
    // Requests that ended while the app was behind another one: no longer true.
    const back = AppState.addEventListener("change", (state) => {
      if (state === "active") void clearOldRings();
    });
    return () => {
      active = false;
      subscription.remove();
      received.remove();
      back.remove();
    };
  }, [enabled, router, queryClient]);
}
