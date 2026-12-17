import { useEffect } from "react";
import { Platform } from "react-native";
import { useRouter } from "expo-router";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQueryClient } from "@tanstack/react-query";
import {
  getListTripMessagesQueryKey,
  registerNotificationDevice,
  unregisterNotificationDevice,
} from "@workspace/api-client-react";
import { chatPushTripId, notificationRoute } from "@/lib/chat-core";

export const PUSH_TOKEN_KEY = "moveapayao.passengerPushToken";

/** The trip whose chat is on screen right now: its chat pushes show no banner. */
let visibleChatTripId: number | null = null;

export function setVisibleChatTrip(tripId: number | null): void {
  visibleChatTripId = tripId;
}

Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const chatTrip = chatPushTripId(notification.request.content.data);
    const onScreen = chatTrip !== null && chatTrip === visibleChatTripId;
    return {
      shouldShowBanner: !onScreen,
      shouldShowList: !onScreen,
      shouldPlaySound: !onScreen,
      shouldSetBadge: false,
    };
  },
});

/** Each tapped notification opens its screen once (the listener and the cold-start read can both see it). */
const handledResponses = new Set<string>();

export function usePushNotifications(enabled: boolean) {
  const router = useRouter();
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled || Platform.OS === "web") return;
    let active = true;
    void (async () => {
      if (Platform.OS === "android") {
        await Notifications.setNotificationChannelAsync("rides", {
          name: "Ride updates",
          importance: Notifications.AndroidImportance.HIGH,
          sound: "default",
        });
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
      await registerNotificationDevice({ token, platform: Platform.OS as "ios" | "android", app: "passenger" });
      await AsyncStorage.setItem(PUSH_TOKEN_KEY, token);
    })().catch(() => undefined);

    const open = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      if (handledResponses.has(id)) return;
      handledResponses.add(id);
      // Chat push: `{type:"trip_chat", tripId, messageId}` opens the trip's chat.
      const route = notificationRoute(response.notification.request.content.data);
      if (route) router.push(route as never);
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

    // A chat push in the foreground: refresh that chat (the trip screen's badge).
    const received = Notifications.addNotificationReceivedListener((notification) => {
      const tripId = chatPushTripId(notification.request.content.data);
      if (tripId !== null) {
        void queryClient.invalidateQueries({ queryKey: getListTripMessagesQueryKey(tripId) });
      }
    });
    return () => {
      active = false;
      subscription.remove();
      received.remove();
    };
  }, [enabled, router, queryClient]);
}
