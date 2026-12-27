import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  FlatList,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type AccessibilityActionEvent,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { KeyboardAvoidingView } from "react-native-keyboard-controller";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
import * as Location from "expo-location";
import { useQueryClient } from "@tanstack/react-query";
import {
  formatManilaTime,
  getGetProfileQueryKey,
  getGetTripQueryKey,
  listTripMessages,
  reportTripMessage,
  useGetProfile,
  useGetTrip,
  type TripChatMessage,
} from "@workspace/api-client-react";
import { ChatPhotoBubble } from "@/components/ChatPhotoBubble";
import type { ChatPhotoRef } from "@/components/ChatPhotoImage";
import { ChatPhotoPreview } from "@/components/ChatPhotoPreview";
import { ChatPhotoViewer } from "@/components/ChatPhotoViewer";
import { IconButton } from "@/components/ui/IconButton";
import { TapOnce } from "@/components/ui/TapOnce";
import { useChatPhotoDraft } from "@/hooks/useChatPhotoDraft";
import { useColors } from "@/hooks/useColors";
import { MIN_TARGET } from "@/constants/theme";
import { CAMERA_WORKS } from "@/lib/chat-photo";
import { fareQuestionKey } from "@/lib/fare-confirm";
import { useIsOffline } from "@/lib/network";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import { chatPhotosAllowed } from "@/lib/old-server";
import { tripPollMs } from "@/lib/trip-view";
import { setVisibleChatTrip } from "@/hooks/usePushNotifications";
import {
  chatFetchedThisSession,
  patchChatCache,
  useMarkChatRead,
  useScreenVisible,
  useTripChatQuery,
  useTripChatStream,
} from "@/hooks/useTripChat";
import {
  closeChatOutboxTrip,
  discardChatMessage,
  enqueueChatMessage,
  reconcileChatOutbox,
  retryChatMessage,
  useChatOutbox,
  type EnqueueResult,
} from "@/lib/chat-outbox";
import {
  CHAT_PAGE_SIZE,
  CHAT_POLL_MS,
  CHAT_ACTIVE_STATUSES,
  buildTimeline,
  chatLoadFailed,
  chatRefused,
  composerState,
  counterAnnouncement,
  noticeAnnouncement,
  photoBlockedText,
  tripOutbox,
  type OutboxItem,
  type TimelineRow,
} from "@/lib/chat-core";
import {
  PASSENGER_QUICK_REPLIES,
  SHARE_LOCATION_LABEL,
  arrivalAnnouncement,
  bubbleAccessibilityLabel,
  charactersLeftText,
  charactersOverText,
  chatRideStatus,
  chatShortcuts,
  chatStatusText,
  failureText,
  locationShareDecision,
  messageText,
  splitLinks,
} from "@/lib/chat-copy";
import { followNewHeight, staysAtEnd } from "@/lib/chat-scroll";

/** Final reasons: the chat never reopens, so unsent messages fail. */
const FINAL_REASONS = new Set(["cancelled", "expired", "reassigned"]);
/** A second tap on the same quick reply this soon is ignored (single-flight). */
const QUICK_REPLY_DEBOUNCE_MS = 1500;
/** How long to wait for a location fix before giving up. */
const FIX_TIMEOUT_MS = 20_000;
// Touch targets come from the shared theme (48dp; was a local 44).

function timeLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return formatManilaTime(iso);
}

function openInMaps(lat: number, lon: number): void {
  const fallback = `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=17/${lat}/${lon}`;
  const url = Platform.select({
    ios: `maps://?q=Shared%20location&ll=${lat},${lon}`,
    android: `geo:${lat},${lon}?q=${lat},${lon}(Shared%20location)`,
    default: fallback,
  });
  Linking.openURL(url as string).catch(() => Linking.openURL(fallback).catch(() => undefined));
}

function confirmOpenLink(url: string): void {
  Alert.alert("Open link outside MOVE?", url, [
    { text: "Cancel", style: "cancel" },
    { text: "Open", onPress: () => void Linking.openURL(url).catch(() => undefined) },
  ]);
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timeout")), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export default function TripChatScreen() {
  const { id } = useLocalSearchParams();
  const tripId = Number(id);
  const validTrip = Number.isSafeInteger(tripId) && tripId > 0;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const queryClient = useQueryClient();
  const offline = useIsOffline();
  const visible = useScreenVisible();

  const tripQuery = useGetTrip(tripId, {
    query: {
      queryKey: getGetTripQueryKey(tripId),
      enabled: validTrip,
      refetchInterval: (query) => (visible ? tripPollMs(query.state.data?.trip) : false),
    },
  });
  const trip = tripQuery.data?.trip;
  const driver = tripQuery.data?.driver;
  const profile = useGetProfile({ query: { queryKey: getGetProfileQueryKey() } });
  const ownerId = profile.data?.user.id ?? null;

  const [streamForbidden, setStreamForbidden] = useState(false);
  const chatQuery = useTripChatQuery(tripId, {
    enabled: validTrip && !streamForbidden,
    // Safety net while the screen is open (Part 26): every 15 s, de-duplicated by id.
    refetchInterval: (data) =>
      visible && (!data || data.chatOpen || data.closedReason === "not_started") ? CHAT_POLL_MS : false,
  });
  const snapshot = chatQuery.data;
  const forbidden = streamForbidden || chatRefused(chatQuery.error);
  // Rule 16: sending, reporting and read receipts need the chat fetched this session.
  const latched = validTrip && chatFetchedThisSession(tripId) && !!snapshot;
  const loadFailed = chatLoadFailed(chatQuery, latched);
  // Busy only after the passenger's own tap, not at every poll.
  const [retrying, setRetrying] = useState(false);
  const tryAgain = () => {
    setRetrying(true);
    void chatQuery.refetch().finally(() => setRetrying(false));
  };

  const outbox = useChatOutbox();
  const tripItems = useMemo(
    () => (ownerId ? tripOutbox(outbox, ownerId, tripId) : []),
    [outbox, ownerId, tripId],
  );

  // Rate-limit countdown: re-render each second while one is running.
  const [now, setNow] = useState(() => Date.now());
  const limitedUntil = Math.max(
    0,
    ...tripItems.filter((i) => i.status === "pending" && i.lastError === "rate_limited").map((i) => i.nextAttemptAtMs),
  );
  useEffect(() => {
    if (limitedUntil <= now) return;
    const t = setTimeout(() => setNow(Date.now()), 1000);
    return () => clearTimeout(t);
  }, [limitedUntil, now]);

  const [text, setText] = useState("");
  const composer = composerState({
    latched,
    offline,
    loadFailed,
    saved: !!snapshot || tripItems.length > 0,
    chatOpen: snapshot?.chatOpen ?? false,
    closedReason: snapshot?.closedReason ?? null,
    forbidden,
    tripItems,
    nowMs: Math.max(now, Date.now()),
    text,
  });

  const photosAllowed = chatPhotosAllowed(snapshot);
  const draft = useChatPhotoDraft(tripId, ownerId, photosAllowed && composer.canSendPhoto);
  const [openPhoto, setOpenPhoto] = useState<{ photo: ChatPhotoRef; title: string } | null>(null);

  // Live stream only while the chat is on screen and open; closing it when the
  // screen hides lets the server push again.
  const { connected } = useTripChatStream(
    tripId,
    visible && latched && !!snapshot?.chatOpen && !forbidden && !offline,
    () => setStreamForbidden(true),
  );
  useMarkChatRead(tripId, latched ? snapshot : undefined, visible && latched && !forbidden);

  // No banner for this chat's pushes while it is on screen.
  useEffect(() => {
    if (!visible || !validTrip) return;
    setVisibleChatTrip(tripId);
    return () => setVisibleChatTrip(null);
  }, [visible, validTrip, tripId]);

  // A server echo that arrived by stream or poll replaces its pending copy.
  useEffect(() => {
    if (snapshot) reconcileChatOutbox(snapshot.messages);
  }, [snapshot?.messages]);

  // The chat closed for good, or this passenger is off the trip: unsent
  // messages fail with the reason (and are not kept on the device).
  useEffect(() => {
    if (forbidden) closeChatOutboxTrip(tripId, "forbidden", null);
    else if (latched && snapshot && !snapshot.chatOpen && snapshot.closedReason && FINAL_REASONS.has(snapshot.closedReason)) {
      closeChatOutboxTrip(tripId, "closed", snapshot.closedReason);
    }
  }, [forbidden, latched, snapshot?.chatOpen, snapshot?.closedReason, tripId]);

  const driverName = driver?.fullName?.trim() ? driver.fullName.trim().split(/\s+/)[0]! : null;
  const driverLabel = driverName ? `Driver ${driverName}` : "Your driver";

  // Announce new messages from the driver politely (not the history).
  const announced = useRef<number | null>(null);
  useEffect(() => {
    if (!snapshot) return;
    let newest: TripChatMessage | null = null;
    for (const m of snapshot.messages) if (!m.mine && (!newest || m.id > newest.id)) newest = m;
    const newestId = newest?.id ?? 0;
    if (announced.current === null) {
      announced.current = newestId;
      return;
    }
    if (newest && newestId > announced.current) {
      announced.current = newestId;
      if (visible) {
        AccessibilityInfo.announceForAccessibilityWithOptions(arrivalAnnouncement(driverLabel, newest), { queue: true });
      }
    }
  }, [snapshot?.messages, visible, driverLabel]);

  // The notice and the counter are not live regions: the countdown changes
  // every second and the counter on every keystroke. Speak only at state
  // changes (rate limit starts/ends, offline, closed; 50/20/0 left, over).
  const lastNotice = useRef({ notice: composer.notice, rateLimitedSeconds: composer.rateLimitedSeconds });
  useEffect(() => {
    const next = { notice: composer.notice, rateLimitedSeconds: composer.rateLimitedSeconds };
    const say = noticeAnnouncement(lastNotice.current, next);
    lastNotice.current = next;
    if (say && visible) AccessibilityInfo.announceForAccessibilityWithOptions(say, { queue: true });
  }, [composer.notice, composer.rateLimitedSeconds, visible]);

  const lastRemaining = useRef(composer.remaining);
  useEffect(() => {
    const say = composer.canType ? counterAnnouncement(lastRemaining.current, composer.remaining) : null;
    lastRemaining.current = composer.remaining;
    if (say && visible) AccessibilityInfo.announceForAccessibilityWithOptions(say, { queue: true });
  }, [composer.remaining, composer.canType, visible]);

  const rows = useMemo(() => buildTimeline<TripChatMessage>(snapshot, tripItems), [snapshot, tripItems]);

  // --- Actions -------------------------------------------------------------

  const enqueueFailed = (result: EnqueueResult) => {
    if (result.ok) return;
    const message =
      result.reason === "full"
        ? "Wait for your earlier messages to send, then try again."
        : result.reason === "signed_out"
          ? "Your account is still loading. Try again in a moment."
          : "That message is already queued.";
    Alert.alert("Message not queued", message);
  };

  const sendText = () => {
    if (!composer.canSend) return;
    const body = text.trim();
    const result = enqueueChatMessage({ tripId, kind: "text", body });
    if (result.ok) {
      setText("");
      void Haptics.selectionAsync();
    } else enqueueFailed(result);
  };

  const lastQuick = useRef<{ code: string; at: number } | null>(null);
  const sendQuickReply = (code: string) => {
    if (!composer.canQuickReply) return;
    const at = Date.now();
    if (lastQuick.current && lastQuick.current.code === code && at - lastQuick.current.at < QUICK_REPLY_DEBOUNCE_MS) return;
    lastQuick.current = { code, at };
    const result = enqueueChatMessage({ tripId, kind: "quick_reply", quickReplyCode: code });
    if (result.ok) void Haptics.selectionAsync();
    else enqueueFailed(result);
  };

  const [locating, setLocating] = useState(false);
  const locatingRef = useRef(false);
  const queueLocation = (lat: number, lon: number, accuracyM: number | null) => {
    const result = enqueueChatMessage({ tripId, kind: "location", lat, lon, accuracyM });
    if (result.ok) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    else enqueueFailed(result);
  };
  const shareLocationNow = async () => {
    if (locatingRef.current) return;
    locatingRef.current = true;
    setLocating(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== "granted") {
        Alert.alert("Location is off", "Allow MOVE to use your location to share where you are.");
        return;
      }
      const pos = await withTimeout(
        Location.getCurrentPositionAsync({
          accuracy: Platform.OS === "ios" ? Location.Accuracy.BestForNavigation : Location.Accuracy.High,
        }),
        FIX_TIMEOUT_MS,
      );
      const fix = {
        lat: pos.coords.latitude,
        lon: pos.coords.longitude,
        accuracyM: pos.coords.accuracy ?? null,
        fixedAtMs: pos.timestamp ?? Date.now(),
      };
      const decision = locationShareDecision(fix, Date.now());
      switch (decision.kind) {
        case "ok":
          queueLocation(fix.lat, fix.lon, decision.accuracyM);
          return;
        case "approximate":
          Alert.alert(
            "Your location is approximate",
            decision.accuracyM !== null
              ? `Your phone's location is accurate to about ${Math.round(decision.accuracyM)} m. Share it anyway, or move to an open spot and try again.`
              : "Your phone couldn't say how accurate this location is. Share it anyway?",
            [
              { text: "Cancel", style: "cancel" },
              { text: "Share anyway", onPress: () => queueLocation(fix.lat, fix.lon, decision.accuracyM) },
            ],
          );
          return;
        case "too_imprecise":
          Alert.alert(
            "Location too rough to share",
            `Your phone's location is only accurate to about ${Math.round(decision.accuracyM)} m. Move to an open spot and try again, or send a message.`,
          );
          return;
        case "stale":
          Alert.alert("Couldn't get a fresh location", "Please try again in a moment.");
          return;
        case "outside_area":
          Alert.alert("Outside Apayao", "Location sharing works only inside Apayao.");
          return;
      }
    } catch {
      Alert.alert("Couldn't get your location", "Check that location is on, then try again.");
    } finally {
      locatingRef.current = false;
      setLocating(false);
    }
  };
  const shareLocation = () => {
    if (!composer.canShareLocation || locatingRef.current) return;
    Alert.alert(
      "Share your location?",
      "Your driver will see where you are right now on a map. Share it only to help your driver find you.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Share", onPress: () => void shareLocationNow() },
      ],
    );
  };

  const [reported, setReported] = useState<ReadonlySet<number>>(new Set());
  const reporting = useRef(new Set<number>());
  const doReport = (messageId: number) => {
    if (reporting.current.has(messageId)) return;
    reporting.current.add(messageId);
    reportTripMessage(tripId, messageId)
      .then(() => {
        setReported((s) => new Set(s).add(messageId));
        Alert.alert("Message reported", "Thank you. MOVE Apayao's team will review it.");
      })
      .catch((error: unknown) => {
        Alert.alert("Could not report", offlineAwareErrorMessage(error, "Please try again."));
      })
      .finally(() => {
        reporting.current.delete(messageId);
      });
  };
  const confirmReport = (message: TripChatMessage) => {
    if (message.mine) return;
    if (reported.has(message.id)) {
      Alert.alert("Already reported", "MOVE Apayao's team will review this message.");
      return;
    }
    if (!latched) {
      Alert.alert("Reconnect to report", "You can report this message once the chat has loaded.");
      return;
    }
    Alert.alert(
      "Report message?",
      "MOVE Apayao's team will review this message and the trip. Use this for anything rude, unsafe or suspicious.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Report", style: "destructive", onPress: () => doReport(message.id) },
      ],
    );
  };
  const messageOptions = (message: TripChatMessage) => {
    if (message.mine || message.kind === "deleted") return;
    Alert.alert("Message options", undefined, [
      { text: "Report message", style: "destructive", onPress: () => confirmReport(message) },
      { text: "Cancel", style: "cancel" },
    ]);
  };

  const pendingPress = (item: OutboxItem) => {
    if (item.status !== "failed") return;
    const gaveUp = item.failure === "gave_up";
    const what = item.kind === "photo" ? "photo" : "message";
    const why = gaveUp ? "Send it again, or delete it." : failureText(item.failure, item.failureMessage);
    Alert.alert(`${what === "photo" ? "Photo" : "Message"} not sent`, why, [
      { text: `Delete ${what}`, style: "destructive", onPress: () => discardChatMessage(item.clientMessageId) },
      { text: "Keep", style: "cancel" },
      ...(gaveUp ? [{ text: "Send again", onPress: () => retryChatMessage(item.clientMessageId) }] : []),
    ]);
  };

  // --- Paging ----------------------------------------------------------------

  const [reachedStart, setReachedStart] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const loadingEarlierRef = useRef(false);
  const canLoadEarlier =
    latched && !!snapshot && snapshot.messages.length >= CHAT_PAGE_SIZE && !reachedStart && !forbidden;
  const loadEarlier = () => {
    const oldest = snapshot?.messages[0]?.id;
    if (!oldest || loadingEarlierRef.current) return;
    loadingEarlierRef.current = true;
    setLoadingEarlier(true);
    listTripMessages(tripId, { before: oldest, limit: CHAT_PAGE_SIZE })
      .then((page) => {
        patchChatCache(queryClient, tripId, { messages: page.messages });
        if (page.messages.length < CHAT_PAGE_SIZE) setReachedStart(true);
      })
      .catch((error: unknown) => Alert.alert("Couldn't load earlier messages", offlineAwareErrorMessage(error)))
      .finally(() => {
        loadingEarlierRef.current = false;
        setLoadingEarlier(false);
      });
  };

  // --- Scrolling ---------------------------------------------------------------

  const listRef = useRef<FlatList<TimelineRow<TripChatMessage>>>(null);
  const atBottom = useRef(true);
  const lastOffset = useRef(0);
  const contentHeight = useRef(0);
  const listHeight = useRef(0);
  const firstLayout = useRef(true);
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    atBottom.current = staysAtEnd(atBottom.current, lastOffset.current, {
      offset: contentOffset.y,
      content: contentSize.height,
      visible: layoutMeasurement.height,
    });
    lastOffset.current = contentOffset.y;
    contentHeight.current = contentSize.height;
  };
  // The end also comes back on the screen when the keyboard closes, and Android
  // reports nothing then, because the list did not move. So look again right
  // before the end can go out of sight: the chat gets longer, or the list
  // shorter. Not while the list gets taller: who scrolled up is not moved.
  const lookForEnd = () => {
    atBottom.current = staysAtEnd(atBottom.current, lastOffset.current, {
      offset: lastOffset.current,
      content: contentHeight.current,
      visible: listHeight.current,
    });
  };
  const onContentSizeChange = (_width: number, height: number) => {
    lookForEnd();
    contentHeight.current = height;
    if (rows.length === 0) return;
    if (firstLayout.current || atBottom.current) {
      // The list's own scrollToEnd still counts with the old height of a row
      // that just grew; the scroll view under it knows its real end.
      const scroller = listRef.current?.getScrollResponder() as unknown as ScrollView | null | undefined;
      scroller?.scrollToEnd({ animated: !firstLayout.current });
      firstLayout.current = false;
    }
  };
  const onListLayout = (e: LayoutChangeEvent) => {
    const { height } = e.nativeEvent.layout;
    if (height < listHeight.current) lookForEnd();
    listHeight.current = height;
    followNewHeight(
      () => !firstLayout.current && atBottom.current,
      () => {
        const scroller = listRef.current?.getScrollResponder() as unknown as ScrollView | null | undefined;
        scroller?.scrollToEnd({ animated: false });
      },
      requestAnimationFrame,
    );
  };

  const goBack = () => {
    if (router.canGoBack()) router.back();
    else router.replace(`/trip/${tripId}` as never);
  };

  const activeTrip = !!trip && CHAT_ACTIVE_STATUSES.includes(trip.status);
  const status = chatRideStatus(trip?.status, snapshot?.closesAt);
  const shortcuts = chatShortcuts(status);
  const phone = driver?.phone;

  // --- Rendering ---------------------------------------------------------------

  const renderMessage = (row: Extract<TimelineRow<TripChatMessage>, { type: "message" }>) => {
    const m = row.message;
    const mine = m.mine;
    const content = messageText(m);
    const time = timeLabel(m.createdAt);
    const segments = m.kind === "text" && m.body && !m.photo ? splitLinks(m.body) : null;
    const firstLink = segments?.find((s) => s.url)?.url ?? null;
    const isLocation = m.kind === "location" && m.lat !== null && m.lon !== null;
    const state = mine ? (row.seen ? "Seen" : "Sent") : reported.has(m.id) ? "Reported" : null;
    const actions = [
      ...(firstLink ? [{ name: "openLink", label: "Open link" }] : []),
      ...(isLocation ? [{ name: "openMap", label: "Open location in Maps" }] : []),
      ...(!mine && m.kind !== "deleted" ? [{ name: "report", label: "Report message" }] : []),
    ];
    const onAction = (e: AccessibilityActionEvent) => {
      if (e.nativeEvent.actionName === "openLink" && firstLink) confirmOpenLink(firstLink);
      else if (e.nativeEvent.actionName === "openMap" && isLocation) openInMaps(m.lat!, m.lon!);
      else if (e.nativeEvent.actionName === "report") confirmReport(m);
    };
    const meta = (
      <View style={[styles.meta, mine ? styles.metaMine : null]} importantForAccessibility="no-hide-descendants">
        <Text style={[styles.metaText, { color: colors.mutedForeground }]}>{time}</Text>
        {mine && !row.seen && <Feather name="check" size={12} color={colors.mutedForeground} />}
        {mine && row.seen && <Text style={[styles.metaText, { color: colors.primaryStrong }]}>Seen</Text>}
        {!mine && reported.has(m.id) && (
          <Text style={[styles.metaText, { color: colors.mutedForeground }]}>Reported</Text>
        )}
      </View>
    );
    // Before `kind`: the server calls a photo "text", for older apps.
    if (m.photo) {
      const photo = { tripId, messageId: m.id };
      const sender = mine ? "you" : (driverName ?? "your driver");
      return (
        <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
          <ChatPhotoBubble
            photo={photo}
            width={m.photo.width}
            height={m.photo.height}
            mine={mine}
            sender={sender}
            time={time}
            state={state}
            onOpen={() => setOpenPhoto({ photo, title: `Photo from ${sender}` })}
            onLongPress={() => messageOptions(m)}
            accessibilityActions={actions}
            onAccessibilityAction={onAction}
          />
          {meta}
        </View>
      );
    }
    return (
      <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
        <Pressable
          onLongPress={() => messageOptions(m)}
          onPress={isLocation ? () => openInMaps(m.lat!, m.lon!) : undefined}
          delayLongPress={350}
          accessible
          accessibilityRole={isLocation ? "button" : "text"}
          accessibilityLabel={bubbleAccessibilityLabel({
            sender: mine ? "You" : driverLabel,
            time,
            text: content,
            state,
          })}
          accessibilityHint={!mine && m.kind !== "deleted" ? "Long press for options" : undefined}
          accessibilityActions={actions}
          onAccessibilityAction={onAction}
          style={[
            styles.bubble,
            mine
              ? { backgroundColor: colors.primary, borderBottomRightRadius: 6 }
              : { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderBottomLeftRadius: 6 },
          ]}
        >
          {isLocation ? (
            <View style={styles.locationRow}>
              <Feather name="map-pin" size={18} color={mine ? colors.primaryForeground : colors.primary} />
              <View>
                <Text style={[styles.bubbleText, { color: mine ? colors.primaryForeground : colors.foreground }]}>
                  {mine ? "You shared your location" : content}
                </Text>
                <Text style={[styles.linkText, { color: mine ? colors.primaryForeground : colors.primaryStrong }]}>
                  Open in Maps
                </Text>
              </View>
            </View>
          ) : (
            <Text
              style={[
                styles.bubbleText,
                { color: mine ? colors.primaryForeground : colors.foreground },
                m.kind === "deleted" && styles.italic,
              ]}
            >
              {segments
                ? segments.map((s, i) =>
                    s.url ? (
                      <Text
                        key={i}
                        style={[styles.inlineLink, { color: mine ? colors.primaryForeground : colors.primaryStrong }]}
                        onPress={() => confirmOpenLink(s.url!)}
                        accessibilityRole="link"
                      >
                        {s.text}
                      </Text>
                    ) : (
                      s.text
                    ),
                  )
                : content}
            </Text>
          )}
        </Pressable>
        {meta}
      </View>
    );
  };

  const renderPending = (item: OutboxItem) => {
    const failed = item.status === "failed";
    const content =
      item.kind === "location"
        ? item.accuracyM !== null
          ? `You shared your location (about ${Math.round(item.accuracyM)} m)`
          : "You shared your location"
        : messageText({ kind: item.kind, body: item.body, quickReplyCode: item.quickReplyCode });
    const state = failed
      ? failureText(item.failure, item.failureMessage)
      : offline
        ? "Waiting for signal"
        : item.lastError === "rate_limited"
          ? "Sending soon"
          : "Sending…";
    const unsentHint = "Double tap for options";
    const photo = item.kind === "photo" && item.fileUri ? { uri: item.fileUri } : null;
    return (
      <View style={[styles.row, styles.rowMine]}>
        {photo ? (
          <ChatPhotoBubble
            photo={photo}
            width={item.photoWidth}
            height={item.photoHeight}
            mine
            sender="you"
            time="now"
            state={state}
            onOpen={() => setOpenPhoto({ photo, title: "Photo from you" })}
            unsent={failed ? { hint: unsentHint, onPress: () => pendingPress(item) } : undefined}
            sending={!failed}
          />
        ) : (
          <Pressable
            onPress={failed ? () => pendingPress(item) : undefined}
            accessible
            accessibilityRole={failed ? "button" : "text"}
            accessibilityLabel={bubbleAccessibilityLabel({ sender: "You", time: "now", text: content, state })}
            accessibilityHint={failed ? unsentHint : undefined}
            style={[
              styles.bubble,
              {
                backgroundColor: failed ? colors.card : colors.primary,
                borderColor: failed ? colors.destructive : colors.primary,
                borderWidth: 1,
                borderBottomRightRadius: 6,
                opacity: failed ? 1 : 0.75,
              },
            ]}
          >
            <Text style={[styles.bubbleText, { color: failed ? colors.foreground : colors.primaryForeground }]}>
              {content}
            </Text>
          </Pressable>
        )}
        <View style={[styles.meta, styles.metaMine]} importantForAccessibility="no-hide-descendants">
          {failed ? (
            <Feather name="alert-circle" size={12} color={colors.destructive} />
          ) : (
            <Feather name="clock" size={12} color={colors.mutedForeground} />
          )}
          <Text style={[styles.metaText, { color: failed ? colors.destructive : colors.mutedForeground }]}>{state}</Text>
        </View>
      </View>
    );
  };

  const renderRow = ({ item: row }: { item: TimelineRow<TripChatMessage> }) => {
    if (row.type === "divider") {
      return (
        <View style={styles.divider} accessible accessibilityRole="text">
          <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
          <Text style={[styles.dividerText, { color: colors.mutedForeground }]}>{row.label}</Text>
          <View style={[styles.dividerLine, { backgroundColor: colors.border }]} />
        </View>
      );
    }
    if (row.type === "pending") return renderPending(row.item);
    return renderMessage(row);
  };

  const listHeader = canLoadEarlier ? (
    <Pressable
      onPress={loadEarlier}
      disabled={loadingEarlier}
      accessibilityRole="button"
      accessibilityLabel="Load earlier messages"
      accessibilityState={{ disabled: loadingEarlier, busy: loadingEarlier }}
      style={[styles.loadEarlier, { borderColor: colors.borderStrong }]}
    >
      {loadingEarlier ? (
        <ActivityIndicator color={colors.primary} />
      ) : (
        <Text style={[styles.loadEarlierText, { color: colors.primaryStrong }]}>Load earlier</Text>
      )}
    </Pressable>
  ) : null;

  const empty = !snapshot ? (
    forbidden || !validTrip ? (
      <View style={styles.empty}>
        <Feather name="lock" size={28} color={colors.mutedForeground} />
        <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>This chat isn't available.</Text>
      </View>
    ) : offline ? (
      <View style={styles.empty}>
        <Feather name="wifi-off" size={28} color={colors.mutedForeground} />
        <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
          No signal. The chat will load when it's back.
        </Text>
      </View>
    ) : loadFailed ? (
      <View style={styles.empty}>
        <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>Couldn't load the chat.</Text>
        <Pressable
          onPress={tryAgain}
          disabled={retrying}
          accessibilityRole="button"
          accessibilityLabel="Try again"
          accessibilityState={{ disabled: retrying, busy: retrying }}
          style={[styles.retryButton, { borderColor: colors.borderStrong }]}
        >
          {retrying ? (
            <ActivityIndicator color={colors.primaryStrong} />
          ) : (
            <Text style={[styles.loadEarlierText, { color: colors.primaryStrong }]}>Try again</Text>
          )}
        </Pressable>
      </View>
    ) : (
      <View style={styles.empty}>
        <ActivityIndicator color={colors.primary} accessibilityLabel="Loading chat" />
      </View>
    )
  ) : (
    <View style={styles.empty}>
      <Feather name="message-circle" size={28} color={colors.mutedForeground} />
      <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
        {composer.mode !== "open"
          ? "No messages in this chat."
          : shortcuts === "all"
            ? "Send your driver a message. Quick replies below are one tap."
            : "Send your driver a message."}
      </Text>
    </View>
  );

  const counterVisible = composer.canType && composer.remaining < 50;

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { paddingTop: insets.top + 6, borderBottomColor: colors.border, backgroundColor: colors.card }]}>
        <TapOnce
          onPress={goBack}
          accessibilityRole="button"
          accessibilityLabel="Back to trip"
          hitSlop={4}
          style={styles.iconButton}
        >
          <Feather name="chevron-left" size={26} color={colors.foreground} />
        </TapOnce>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header" numberOfLines={1}>
            {driverName ? `Chat with ${driverName}` : "Chat with your driver"}
          </Text>
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]} numberOfLines={1}>
            {chatStatusText(status, connected)}
          </Text>
        </View>
        {!!phone && activeTrip && (
          <TapOnce
            onPress={() => void Linking.openURL(`tel:${phone}`).catch(() => undefined)}
            accessibilityRole="button"
            accessibilityLabel="Call driver"
            style={[styles.iconButton, styles.callButton, { borderColor: colors.borderStrong }]}
          >
            <Feather name="phone" size={18} color={colors.primary} />
          </TapOnce>
        )}
      </View>

      {/* The keyboard's height has the phone's bar in it, and the composer keeps clear of that bar already. */}
      <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding" keyboardVerticalOffset={-insets.bottom}>
        <FlatList
          ref={listRef}
          data={rows}
          keyExtractor={(row) => row.key}
          renderItem={renderRow}
          ListHeaderComponent={listHeader}
          ListEmptyComponent={empty}
          contentContainerStyle={styles.listContent}
          onScroll={onScroll}
          // From 17 on Android leaves places out, also the one where a swipe ends.
          scrollEventThrottle={16}
          onContentSizeChange={onContentSizeChange}
          onLayout={onListLayout}
          maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
          keyboardShouldPersistTaps="handled"
        />

        {composer.notice && (
          <View
            style={[
              styles.notice,
              {
                backgroundColor: composer.mode === "closed" ? colors.muted : colors.secondary,
                borderTopColor: colors.border,
              },
            ]}
            accessible
            accessibilityRole="text"
            accessibilityLabel={composer.notice}
          >
            <Feather
              name={composer.mode === "closed" ? "lock" : offline ? "wifi-off" : "info"}
              size={14}
              color={colors.mutedForeground}
            />
            <Text style={[styles.noticeText, { color: colors.foreground }]}>{composer.notice}</Text>
          </View>
        )}

        {composer.mode !== "closed" && (
          <View style={[styles.composerWrap, { paddingBottom: insets.bottom + 8, borderTopColor: colors.border, backgroundColor: colors.card }]}>
            {shortcuts !== "none" && (
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.quickRow}
                keyboardShouldPersistTaps="handled"
                accessibilityLabel={shortcuts === "all" ? "Quick replies" : undefined}
              >
                {shortcuts === "all" &&
                  PASSENGER_QUICK_REPLIES.map((q) => (
                    <Pressable
                      key={q.code}
                      onPress={() => sendQuickReply(q.code)}
                      disabled={!composer.canQuickReply}
                      accessibilityRole="button"
                      accessibilityLabel={`Quick reply: ${q.label}`}
                      accessibilityState={{ disabled: !composer.canQuickReply }}
                      style={[
                        styles.chip,
                        { borderColor: colors.borderStrong, backgroundColor: colors.background, opacity: composer.canQuickReply ? 1 : 0.5 },
                      ]}
                    >
                      <Text style={[styles.chipText, { color: colors.foreground }]}>{q.label}</Text>
                    </Pressable>
                  ))}
                <Pressable
                  onPress={shareLocation}
                  disabled={!composer.canShareLocation || locating}
                  accessibilityRole="button"
                  accessibilityLabel={SHARE_LOCATION_LABEL}
                  accessibilityHint="Asks before sending your current location to your driver"
                  accessibilityState={{ disabled: !composer.canShareLocation || locating, busy: locating }}
                  style={[
                    styles.chip,
                    styles.chipLocation,
                    {
                      borderColor: colors.primary,
                      backgroundColor: colors.secondary,
                      opacity: composer.canShareLocation && !locating ? 1 : 0.5,
                    },
                  ]}
                >
                  {locating ? (
                    <ActivityIndicator size="small" color={colors.primary} />
                  ) : (
                    <Feather name="map-pin" size={14} color={colors.primaryStrong} />
                  )}
                  <Text style={[styles.chipText, { color: colors.primaryStrong }]}>
                    {locating ? "Getting location…" : SHARE_LOCATION_LABEL}
                  </Text>
                </Pressable>
              </ScrollView>
            )}

            <View style={styles.inputRow}>
              {photosAllowed && (
                <View style={styles.photoButtons}>
                  {CAMERA_WORKS && (
                    <IconButton
                      icon="camera"
                      variant="tinted"
                      accessibilityLabel="Take a photo"
                      disabled={!composer.canSendPhoto}
                      onPress={() => void draft.choose("camera")}
                    />
                  )}
                  <IconButton
                    icon="image"
                    variant="tinted"
                    accessibilityLabel="Choose a photo"
                    disabled={!composer.canSendPhoto}
                    onPress={() => void draft.choose("gallery")}
                  />
                </View>
              )}
              <TextInput
                value={text}
                onChangeText={setText}
                editable={composer.canType}
                placeholder={composer.canType ? "Message your driver" : "Messaging unavailable"}
                placeholderTextColor={colors.mutedForeground}
                multiline
                accessibilityLabel="Message to your driver"
                accessibilityHint={counterVisible ? charactersLeftText(composer.remaining) : undefined}
                style={[
                  styles.input,
                  { color: colors.foreground, borderColor: colors.borderStrong, backgroundColor: colors.background },
                ]}
              />
              <Pressable
                onPress={sendText}
                disabled={!composer.canSend}
                accessibilityRole="button"
                accessibilityLabel="Send message"
                accessibilityState={{ disabled: !composer.canSend }}
                style={[
                  styles.sendButton,
                  { backgroundColor: composer.canSend ? colors.primary : colors.muted },
                ]}
              >
                <Feather name="send" size={20} color={composer.canSend ? colors.primaryForeground : colors.mutedForeground} />
              </Pressable>
            </View>
            {photosAllowed && composer.photoNotice && (
              <Text style={[styles.counter, { color: colors.mutedForeground }]}>{composer.photoNotice}</Text>
            )}
            {counterVisible && (
              <Text
                style={[styles.counter, { color: composer.remaining < 0 ? colors.destructive : colors.mutedForeground }]}
              >
                {composer.remaining < 0
                  ? charactersOverText(-composer.remaining)
                  : charactersLeftText(composer.remaining)}
              </Text>
            )}
          </View>
        )}
        {composer.mode === "closed" && <View style={{ height: insets.bottom }} />}
      </KeyboardAvoidingView>

      {openPhoto && <ChatPhotoViewer {...openPhoto} onClose={() => setOpenPhoto(null)} />}
      {/* A new fare to answer comes first; the photo waits behind it. Without
          signal nobody can answer, and a saved question may be long over. */}
      {draft.photo && (offline || fareQuestionKey(trip) === null) && (
        <ChatPhotoPreview
          key={draft.photo.uri}
          uri={draft.photo.uri}
          source={draft.photo.source}
          blocked={photoBlockedText(composer, photosAllowed)}
          problem={draft.problem}
          preparing={draft.preparing}
          onSend={() => void draft.send()}
          onAgain={() => draft.photo && void draft.choose(draft.photo.source)}
          onCancel={draft.cancel}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 8,
    paddingBottom: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  iconButton: {
    width: MIN_TARGET,
    height: MIN_TARGET,
    alignItems: "center",
    justifyContent: "center",
  },
  callButton: { borderWidth: 1, borderRadius: MIN_TARGET / 2, marginRight: 4 },
  title: { fontFamily: "Inter_700Bold", fontSize: 17, lineHeight: 24 },
  subtitle: { fontFamily: "Inter_400Regular", fontSize: 13, lineHeight: 18, marginTop: 1 },
  listContent: { paddingHorizontal: 14, paddingVertical: 12, gap: 6, flexGrow: 1 },
  row: { maxWidth: "82%", marginVertical: 2 },
  rowMine: { alignSelf: "flex-end", alignItems: "flex-end" },
  rowTheirs: { alignSelf: "flex-start", alignItems: "flex-start" },
  bubble: {
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
    minHeight: MIN_TARGET,
    justifyContent: "center",
  },
  bubbleText: { fontFamily: "Inter_400Regular", fontSize: 15, lineHeight: 21, flexShrink: 1 },
  italic: { fontStyle: "italic" },
  inlineLink: { textDecorationLine: "underline" },
  linkText: { fontFamily: "Inter_600SemiBold", fontSize: 13, marginTop: 2, textDecorationLine: "underline" },
  locationRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 3, paddingHorizontal: 4 },
  metaMine: { justifyContent: "flex-end" },
  metaText: { fontFamily: "Inter_400Regular", fontSize: 12 },
  divider: { flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 10 },
  dividerLine: { flex: 1, height: StyleSheet.hairlineWidth },
  dividerText: { fontFamily: "Inter_600SemiBold", fontSize: 13 },
  loadEarlier: {
    alignSelf: "center",
    minHeight: MIN_TARGET,
    minWidth: 140,
    paddingHorizontal: 16,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 8,
  },
  loadEarlierText: { fontFamily: "Inter_600SemiBold", fontSize: 14 },
  retryButton: {
    minWidth: 112,
    minHeight: MIN_TARGET,
    paddingHorizontal: 20,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  empty: { flex: 1, alignItems: "center", justifyContent: "center", gap: 10, paddingHorizontal: 32 },
  emptyText: { fontFamily: "Inter_400Regular", fontSize: 14, textAlign: "center", lineHeight: 20 },
  notice: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  noticeText: { flex: 1, fontFamily: "Inter_500Medium", fontSize: 13, lineHeight: 18 },
  composerWrap: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 8 },
  quickRow: { paddingHorizontal: 10, gap: 8, alignItems: "center" },
  chip: {
    minHeight: MIN_TARGET,
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  chipLocation: { flexDirection: "row", gap: 6 },
  chipText: { fontFamily: "Inter_500Medium", fontSize: 14 },
  inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 10, paddingTop: 8 },
  // Level with the taller message box and send button.
  photoButtons: { flexDirection: "row", gap: 6, marginBottom: 2 },
  input: {
    flex: 1,
    minHeight: MIN_TARGET + 4,
    maxHeight: 120,
    borderWidth: 1,
    borderRadius: 22,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    fontFamily: "Inter_400Regular",
    fontSize: 15,
    textAlignVertical: "top",
  },
  sendButton: {
    width: MIN_TARGET + 4,
    height: MIN_TARGET + 4,
    borderRadius: (MIN_TARGET + 4) / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  counter: { fontFamily: "Inter_400Regular", fontSize: 12, paddingHorizontal: 18, paddingTop: 4 },
});
