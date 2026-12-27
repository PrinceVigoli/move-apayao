import { useEffect, useRef } from "react";
import { Platform } from "react-native";
import { usePathname, useRouter } from "expo-router";
import Constants from "expo-constants";
import * as Notifications from "expo-notifications";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCurrentEtrikeWaitQueryKey,
  getGetPendingRatingQueryKey,
  getGetTripQueryKey,
  getListMyFixedLoopReservationsQueryKey,
  getListTripMessagesQueryKey,
  getListTripsQueryKey,
  registerNotificationDevice,
  unregisterNotificationDevice,
} from "@workspace/api-client-react";
import {
  chatPushTripId,
  isRouteOnScreen,
  notificationRefreshes,
  notificationRoute,
  notificationTripId,
} from "@/lib/chat-core";
import { finishSignOuts } from "@/lib/session";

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
  // Read inside the listeners, which are set up once.
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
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
      // An unfinished sign-out of the same account would take this phone off again.
      await finishSignOuts();
      if (!active) return;
      // Noted first, so that one sent while this is on its way does not either.
      await AsyncStorage.setItem(PUSH_TOKEN_KEY, token);
      try {
        await registerNotificationDevice({ token, platform: Platform.OS as "ios" | "android", app: "passenger" });
      } catch {
        if (active && !previous) await AsyncStorage.removeItem(PUSH_TOKEN_KEY);
      }
    })().catch(() => undefined);

    /** A push about the e-trike wait or an e-jeep ticket: fetch it again. */
    const refresh = (data: unknown) => {
      const old = notificationRefreshes(data);
      if (old === "wait") {
        void queryClient.invalidateQueries({ queryKey: getGetCurrentEtrikeWaitQueryKey() });
      }
      if (old === "reservations") {
        // The lists and every ticket: all their keys begin with this path.
        const path = getListMyFixedLoopReservationsQueryKey()[0];
        void queryClient.invalidateQueries({ predicate: (query) => String(query.queryKey[0]).startsWith(path) });
      }
    };

    const open = (response: Notifications.NotificationResponse) => {
      const id = response.notification.request.identifier;
      if (handledResponses.has(id)) return;
      handledResponses.add(id);
      // Chat push: `{type:"trip_chat", tripId, messageId}` opens the trip's chat.
      const data = response.notification.request.content.data;
      const route = notificationRoute(data);
      if (!route) return;
      if (isRouteOnScreen(route, pathnameRef.current)) {
        // Already in front: refresh it instead of stacking a second copy.
        refresh(data);
        const tripId = notificationTripId(data);
        if (tripId !== null) {
          void queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(tripId) });
        }
        return;
      }
      router.push(route as never);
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
    // A trip status push in the foreground (e.g. no c-trike found): refresh
    // that trip, so an open trip screen shows it at once. A ride that is over
    // asks for its rating.
    const received = Notifications.addNotificationReceivedListener((notification) => {
      const data = notification.request.content.data;
      refresh(data);
      const tripId = chatPushTripId(data);
      if (tripId !== null) {
        void queryClient.invalidateQueries({ queryKey: getListTripMessagesQueryKey(tripId) });
        return;
      }
      const statusTripId = notificationTripId(data);
      if (statusTripId !== null) {
        void queryClient.invalidateQueries({ queryKey: getGetTripQueryKey(statusTripId) });
        void queryClient.invalidateQueries({ queryKey: getListTripsQueryKey() });
        void queryClient.invalidateQueries({ queryKey: getGetPendingRatingQueryKey() });
      }
    });
    return () => {
      active = false;
      subscription.remove();
      received.remove();
    };
  }, [enabled, router, queryClient]);
}
