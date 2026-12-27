import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  FlatList,
  Keyboard,
  Linking,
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
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { Feather } from "@expo/vector-icons";
import * as Haptics from "expo-haptics";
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
import { useColors } from "@/hooks/useColors";
import palette from "@/constants/colors";
import { minTarget, withAlpha } from "@/constants/theme";
import { Button } from "@/components/ui/Button";
import { StateView } from "@/components/ui/StateView";
import { useSessionData } from "@/hooks/useSessionData";
import { useTypingLock } from "@/hooks/useTypingLock";
import { claimChatSurface } from "@/lib/chat-surface";
import {
  chatFetchedThisSession,
  patchChatCache,
  useMarkChatRead,
  useScreenVisible,
  useTripChatQuery,
  useTripChatStream,
} from "@/hooks/useTripChat";
import { APP_VARIANT } from "@/lib/app-variant";
import { useIsOffline } from "@/lib/network";
import { offlineAwareErrorMessage } from "@/lib/offline-errors";
import type { LatLon } from "@/lib/navigation";
import { vehicleIconName } from "@/lib/vehicle-icon";
import {
  closeChatOutboxTrip,
  discardChatMessage,
  enqueueChatMessage,
  enqueueChatPhoto,
  reconcileChatOutbox,
  retryChatMessage,
  useChatOutbox,
  type EnqueueResult,
} from "@/lib/chat-outbox";
import {
  CHAT_ACTIVE_STATUSES,
  CHAT_PAGE_SIZE,
  CHAT_POLL_MS,
  buildTimeline,
  chatLoadFailed,
  chatRefused,
  composerState,
  counterAnnouncement,
  noticeAnnouncement,
  tripOutbox,
  type OutboxItem,
  type TimelineRow,
} from "@/lib/chat-core";
import {
  DRIVER_QUICK_REPLIES,
  OFFLINE_TEXT,
  PHOTOS_WAITING_TEXT,
  PHOTO_INVALID_TEXT,
  PHOTO_NOT_SAVED_TEXT,
  PHOTO_NOT_YET_TEXT,
  PHOTO_TOO_LARGE_TEXT,
  bubbleAccessibilityLabel,
  failureText,
  insideApayao,
  messageText,
  splitLinks,
} from "@/lib/chat-copy";
import { followNewHeight, staysAtEnd } from "@/lib/chat-scroll";
import { arrivalNotice, chatArrivals } from "@/lib/chat-driving";
import { dropTemporary, photoFromBeforeRestart, pickPhoto, shrinkPhoto, type PhotoSource } from "@/lib/chat-photo";
import { photoButtonsState } from "@/lib/chat-photo-core";
import { chatPhotosAllowed } from "@/lib/old-server";
import { useDriverStatus } from "@/contexts/DriverStatusContext";
import { LocationSettingsChip } from "@/components/LocationSettingsChip";
import { PhotoBubble } from "@/components/chat/PhotoBubble";
import { PhotoButtons } from "@/components/chat/PhotoButtons";
import { PhotoPreview } from "@/components/chat/PhotoPreview";
import { PhotoViewer } from "@/components/chat/PhotoViewer";
import type { ChatPhotoRef } from "@/components/chat/ChatPhotoImage";
import { SharedLocationMap } from "@/components/SharedLocationMap";
import { SosButton } from "@/components/SosButton";

/** Final reasons: the chat never reopens, so unsent messages fail. */
const FINAL_REASONS = new Set(["cancelled", "expired", "reassigned"]);
/** A second tap on the same quick reply this soon is ignored (single-flight). */
const QUICK_REPLY_DEBOUNCE_MS = 1500;
const MIN_TARGET = minTarget;
/** The rate-limit notice counts down each second; the screen reader hears it once. */
const RATE_LIMIT_A11Y = "You're sending messages quickly. They'll go out shortly.";

function timeLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return formatManilaTime(iso);
}

function confirmOpenLink(url: string): void {
  Alert.alert("Open link outside MOVE?", url, [
    { text: "Cancel", style: "cancel" },
    { text: "Open", onPress: () => void Linking.openURL(url).catch(() => undefined) },
  ]);
}

function statusLine(status: string | undefined): string {
  switch (status) {
    case "accepted":
      return "Heading to pickup";
    case "arrived":
      return "At the pickup";
    case "in_progress":
      return "On the trip";
    case "completed":
      return "Trip completed";
    case "cancelled":
      return "Trip cancelled";
    default:
      return "Trip chat";
  }
}

/**
 * Trip chat with the passenger (Part 26), Trike Driver app only. Mirrors the
 * passenger app's chat screen (Task 67): the outbox, merge and order, the
 * stream with a 15 s safety-net poll, the monotonic read pointer, report.
 * Driver differences: the text box locks while moving ("Pull over to type —
 * quick replies still work"), the driver's quick replies, no location
 * sharing (a passenger's shared location opens on a map in the app), and the
 * call button calls the passenger.
 */
export default function DriverTripChatScreen() {
  const { id } = useLocalSearchParams();
  const tripId = Number(id);
  const enabled = APP_VARIANT === "trike" && Number.isSafeInteger(tripId) && tripId > 0;
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const ownBubbleFill = withAlpha(colors.accent, 0.18);
  const ownBubbleEdge = withAlpha(colors.accent, 0.45);
  const queryClient = useQueryClient();
  const offline = useIsOffline();
  const visible = useScreenVisible();
  const keyboardOpen = useKeyboardState((state) => state.isVisible);

  const tripQuery = useGetTrip(tripId, {
    query: { queryKey: getGetTripQueryKey(tripId), enabled, refetchInterval: visible ? 10_000 : false },
  });
  // Rule 16: status, ownership and the typing lock follow the trip fetched this session.
  const sessionTrip = useSessionData(tripQuery, enabled)?.trip;
  const trip = tripQuery.data?.trip;
  const passenger = tripQuery.data?.passenger;
  const profile = useGetProfile({ query: { queryKey: getGetProfileQueryKey(), enabled } });
  const ownerId = useSessionData(profile, enabled)?.user.id ?? null;
  const notMine = !!sessionTrip && !!ownerId && sessionTrip.driverId !== ownerId;

  const [streamForbidden, setStreamForbidden] = useState(false);
  const chatQuery = useTripChatQuery(tripId, {
    enabled: enabled && !streamForbidden && !notMine,
    // Safety net while the screen is open (Part 26): every 15 s, de-duplicated by id.
    refetchInterval: (data) =>
      visible && (!data || data.chatOpen || data.closedReason === "not_started") ? CHAT_POLL_MS : false,
  });
  const snapshot = chatQuery.data;
  const forbidden = notMine || streamForbidden || chatRefused(chatQuery.error);
  // Rule 16: sending, reporting and read receipts need the chat fetched this session.
  const latched = enabled && chatFetchedThisSession(tripId) && !!snapshot;
  const loadFailed = chatLoadFailed(chatQuery, latched);
  // Busy only after the driver's own tap, not at every poll.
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

  // Part 26 road safety: no typing above 10 km/h while accepted or in progress.
  const movingLocked = useTypingLock(visible && latched && !forbidden, sessionTrip?.status);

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
    movingLocked,
  });

  // The lock engaged with the keyboard up: put it away (the typed text stays).
  // Its notice is spoken by noticeAnnouncement below (once).
  const inputRef = useRef<TextInput>(null);
  useEffect(() => {
    if (!movingLocked) return;
    inputRef.current?.blur();
    Keyboard.dismiss();
  }, [movingLocked]);

  // The notice and the counter are not live regions: the countdown changes
  // every second and the counter on every keystroke, and live regions are
  // Android-only. Speak only at state changes, on both platforms (rate limit
  // starts/ends, moving lock, offline, closed; 50/20/0 left, over). Same as
  // the passenger app (bfbc29a, review m7).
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

  // Live stream only while the chat is on screen and open; closing it when the
  // screen hides lets the server push again.
  const { connected } = useTripChatStream(
    tripId,
    visible && latched && !!snapshot?.chatOpen && !forbidden && !offline,
    () => setStreamForbidden(true),
  );
  useMarkChatRead(tripId, latched ? snapshot : undefined, visible && latched && !forbidden);

  // No system banner for this chat's pushes while it is on screen.
  useEffect(() => {
    if (!visible || !enabled) return;
    return claimChatSurface(tripId, "chat");
  }, [visible, enabled, tripId]);

  // A server echo that arrived by stream or poll replaces its pending copy.
  useEffect(() => {
    if (snapshot) reconcileChatOutbox(snapshot.messages);
  }, [snapshot?.messages]);

  // The chat closed for good, or this driver is off the trip: unsent
  // messages fail with the reason (and are not kept on the device).
  useEffect(() => {
    if (forbidden) closeChatOutboxTrip(tripId, "forbidden", null);
    else if (latched && snapshot && !snapshot.chatOpen && snapshot.closedReason && FINAL_REASONS.has(snapshot.closedReason)) {
      closeChatOutboxTrip(tripId, "closed", snapshot.closedReason);
    }
  }, [forbidden, latched, snapshot?.chatOpen, snapshot?.closedReason, tripId]);

  const passengerName = passenger?.fullName?.trim() ? passenger.fullName.trim().split(/\s+/)[0]! : null;
  const passengerLabel = passengerName ? `Passenger ${passengerName}` : "Your passenger";

  // New passenger messages are announced politely, once; history and a chat
  // restored from the cache are not, and a backfill burst is one summary.
  const pointer = useRef<number | null>(null);
  useEffect(() => {
    if (!snapshot || !latched) return;
    const r = chatArrivals(pointer.current, snapshot.messages);
    pointer.current = r.pointer;
    const notice = arrivalNotice(r.arrivals);
    if (notice && visible) AccessibilityInfo.announceForAccessibilityWithOptions(notice.announcement, { queue: true });
  }, [snapshot?.messages, latched, visible]);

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

  // --- Photos ---------------------------------------------------------------

  const photoButtons = photoButtonsState({
    allowed: latched && chatPhotosAllowed(snapshot),
    composer,
    movingLocked,
    tripItems,
  });
  const photosOn = useRef(photoButtons.enabled);
  photosOn.current = photoButtons.enabled;
  /** The photo waiting for "Send photo". It is kept while the vehicle moves. */
  const [draft, setDraft] = useState<{ uri: string; source: PhotoSource } | null>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [preparing, setPreparing] = useState(false);
  const [photoProblem, setPhotoProblem] = useState<string | null>(null);
  const [openPhoto, setOpenPhoto] = useState<ChatPhotoRef | null>(null);
  const picking = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      dropTemporary(draftRef.current?.uri ?? null);
    };
  }, []);

  const showDraft = (next: { uri: string; source: PhotoSource } | null) => {
    if (!mounted.current) {
      dropTemporary(next?.uri ?? null);
      return;
    }
    if (draftRef.current?.uri !== next?.uri) dropTemporary(draftRef.current?.uri ?? null);
    draftRef.current = next;
    setPhotoProblem(null);
    setDraft(next);
  };

  const choosePhoto = async (source: PhotoSource) => {
    if (!photosOn.current || !ownerId || picking.current) return;
    picking.current = true;
    Keyboard.dismiss();
    const picked = await pickPhoto({ tripId, ownerId, source });
    picking.current = false;
    if (picked.kind === "photo") showDraft({ uri: picked.uri, source });
    else if (!mounted.current) return;
    else if (picked.kind === "denied") {
      Alert.alert("Camera is off", "MOVE needs the camera to take a photo.", [
        { text: "Cancel", style: "cancel" },
        { text: "Open settings", onPress: () => void Linking.openSettings().catch(() => undefined) },
      ]);
    } else if (picked.kind === "failed") {
      Alert.alert(source === "camera" ? "The camera did not open" : "Your photos did not open", "Please try again.");
    }
  };

  // Android may close the app while the camera is open; the photo is shown
  // again when this same chat opens.
  useEffect(() => {
    if (!enabled || !ownerId || picking.current) return;
    void photoFromBeforeRestart(tripId, ownerId).then((back) => {
      if (!back) return;
      if (draftRef.current) dropTemporary(back.uri);
      else showDraft(back);
    });
    // showDraft reads refs only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ownerId, tripId]);

  const sendingDraft = useRef(false);
  const sendDraft = async () => {
    const photo = draftRef.current;
    if (!photo || sendingDraft.current || !photosOn.current) return;
    sendingDraft.current = true;
    setPreparing(true);
    setPhotoProblem(null);
    const problem = await (async (): Promise<string | null> => {
      const small = await shrinkPhoto(photo.uri);
      if (small === "too_large") return PHOTO_TOO_LARGE_TEXT;
      if (small === "unreadable") return PHOTO_INVALID_TEXT;
      if (small === "not_saved") return PHOTO_NOT_SAVED_TEXT;
      try {
        // Cancelled, or moving again: nothing is sent (the preview says why).
        const wanted = () => draftRef.current === photo && photosOn.current;
        const result = await enqueueChatPhoto(tripId, small.uri, wanted);
        if (result.ok) {
          void Haptics.selectionAsync();
          if (draftRef.current === photo) showDraft(null);
          return null;
        }
        if (result.reason === "not_wanted") return null;
        if (result.reason === "storage") return PHOTO_NOT_SAVED_TEXT;
        if (result.reason === "signed_out") return "Your account is still loading. Try again in a moment.";
        return PHOTOS_WAITING_TEXT;
      } finally {
        dropTemporary(small.uri);
      }
    })();
    sendingDraft.current = false;
    if (!mounted.current) return;
    setPreparing(false);
    if (draftRef.current === photo) setPhotoProblem(problem);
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
    if (item.failure === "gave_up") {
      retryChatMessage(item.clientMessageId);
      return;
    }
    const photo = item.kind === "photo";
    Alert.alert(photo ? "Photo not sent" : "Message not sent", failureText(item.failure, item.failureMessage), [
      { text: photo ? "Delete photo" : "Delete message", style: "destructive", onPress: () => discardChatMessage(item.clientMessageId) },
      { text: "Keep", style: "cancel" },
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
  const [sharedPlace, setSharedPlace] = useState<LatLon | null>(null);
  const openShared = (place: LatLon) => {
    Keyboard.dismiss();
    setSharedPlace(place);
  };
  // Followed only during the trip; after it the position may be an old one.
  const { location } = useDriverStatus();
  const here = activeTrip ? location : null;
  const phone = passenger?.phone;

  // The E-Jeep build has no chat (a deep link here goes back).
  if (!enabled) {
    return (
      <View style={[styles.container, styles.empty, { backgroundColor: colors.background, paddingTop: insets.top }]}>
        <Feather name="lock" size={28} color={colors.mutedForeground} />
        <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>This chat isn't available.</Text>
        <SosButton style={{ marginTop: 12 }} />
        <Button title="Go back" variant="outline" onPress={goBack} style={styles.stateButton} />
      </View>
    );
  }

  // --- Rendering ---------------------------------------------------------------

  const renderMessage = (row: Extract<TimelineRow<TripChatMessage>, { type: "message" }>) => {
    const m = row.message;
    const mine = m.mine;
    const content = messageText(m);
    const time = timeLabel(m.createdAt);
    const segments = m.kind === "text" && m.body && !m.photo ? splitLinks(m.body) : null;
    const firstLink = segments?.find((s) => s.url)?.url ?? null;
    const isLocation = m.kind === "location" && m.lat !== null && m.lon !== null && insideApayao(m.lat, m.lon);
    const state = mine ? (row.seen ? "Seen" : "Sent") : reported.has(m.id) ? "Reported" : null;
    const actions = [
      ...(firstLink ? [{ name: "openLink", label: "Open link" }] : []),
      ...(isLocation ? [{ name: "showMap", label: "See this location on the map" }] : []),
      ...(!mine && m.kind !== "deleted" ? [{ name: "report", label: "Report message" }] : []),
    ];
    const onAction = (e: AccessibilityActionEvent) => {
      if (e.nativeEvent.actionName === "openLink" && firstLink) confirmOpenLink(firstLink);
      else if (e.nativeEvent.actionName === "showMap" && isLocation) openShared({ lat: m.lat!, lon: m.lon! });
      else if (e.nativeEvent.actionName === "report") confirmReport(m);
    };
    const sender = mine ? "You" : passengerLabel;
    const ref: ChatPhotoRef = { tripId, messageId: m.id };
    return (
      <View style={[styles.row, mine ? styles.rowMine : styles.rowTheirs]}>
        {m.photo ? (
          <PhotoBubble
            photo={ref}
            width={m.photo.width}
            height={m.photo.height}
            state="sent"
            mine={mine}
            accessibilityLabel={bubbleAccessibilityLabel({ sender, time, text: content, state })}
            accessibilityActions={actions}
            onAccessibilityAction={onAction}
            onOpen={() => {
              Keyboard.dismiss();
              setOpenPhoto(ref);
            }}
            onLongPress={() => messageOptions(m)}
          />
        ) : (
          <Pressable
            onLongPress={() => messageOptions(m)}
            onPress={isLocation ? () => openShared({ lat: m.lat!, lon: m.lon! }) : undefined}
            delayLongPress={350}
            accessible
            accessibilityRole={isLocation ? "button" : "text"}
            accessibilityLabel={bubbleAccessibilityLabel({
              sender,
              time,
              text: isLocation ? "Shared their location" : content,
              state,
            })}
            accessibilityHint={
              isLocation
                ? "Opens this location on a map"
                : !mine && m.kind !== "deleted"
                  ? "Long press for options"
                  : undefined
            }
            accessibilityActions={actions}
            onAccessibilityAction={onAction}
            style={[
              styles.bubble,
              // Your own messages get a lime-tinted surface with a lime edge, so
              // "mine vs theirs" reads from colour as well as from alignment.
              mine
                ? {
                    backgroundColor: ownBubbleFill,
                    borderColor: ownBubbleEdge,
                    borderWidth: 1,
                    borderBottomRightRadius: 6,
                  }
                : { backgroundColor: colors.card, borderColor: colors.border, borderWidth: 1, borderBottomLeftRadius: 6 },
              isLocation && { borderColor: colors.primary, borderWidth: 1.5 },
            ]}
          >
            {isLocation ? (
              <View style={styles.locationRow}>
                <View style={[styles.locationIcon, { backgroundColor: colors.secondary }]}>
                  <Feather name="map-pin" size={20} color={colors.primaryStrong} />
                </View>
                <View style={{ flexShrink: 1 }}>
                  <Text style={[styles.locationTitle, { color: colors.foreground }]}>Passenger's location</Text>
                  <Text style={[styles.linkText, { color: colors.primaryStrong }]}>Tap to see on the map</Text>
                </View>
              </View>
            ) : (
              <Text
                style={[
                  styles.bubbleText,
                  { color: mine ? colors.secondaryForeground : colors.foreground },
                  m.kind === "deleted" && styles.italic,
                ]}
              >
                {segments
                  ? segments.map((s, i) =>
                      s.url ? (
                        <Text
                          key={i}
                          style={[styles.inlineLink, { color: colors.primaryText }]}
                          onPress={() => confirmOpenLink(s.url!)}
                          accessibilityRole="link"
                        >
                          {s.text}
                        </Text>
                      ) : (
                        s.text
                      ),
                    )
                  : m.kind === "location"
                    ? "Shared a location (not available)"
                    : content}
              </Text>
            )}
          </Pressable>
        )}
        <View style={[styles.meta, mine ? styles.metaMine : null]} importantForAccessibility="no-hide-descendants">
          <Text style={[styles.metaText, { color: colors.mutedForeground }]}>{time}</Text>
          {mine && !row.seen && <Feather name="check" size={12} color={colors.mutedForeground} />}
          {mine && row.seen && <Text style={[styles.metaText, { color: colors.primaryStrong }]}>Seen</Text>}
          {!mine && reported.has(m.id) && (
            <Text style={[styles.metaText, { color: colors.mutedForeground }]}>Reported</Text>
          )}
        </View>
      </View>
    );
  };

  const renderPending = (item: OutboxItem) => {
    const failed = item.status === "failed";
    const content = messageText({ kind: item.kind, body: item.body, quickReplyCode: item.quickReplyCode });
    const state = failed
      ? failureText(item.failure, item.failureMessage)
      : offline
        ? "Waiting for signal"
        : item.lastError === "rate_limited"
          ? "Sending soon"
          : "Sending…";
    const label = bubbleAccessibilityLabel({ sender: "You", time: "now", text: content, state });
    const fileUri = item.kind === "photo" ? item.fileUri : null;
    return (
      <View style={[styles.row, styles.rowMine]}>
        {fileUri ? (
          <PhotoBubble
            photo={{ uri: fileUri }}
            width={null}
            height={null}
            state={failed ? "failed" : "sending"}
            mine
            accessibilityLabel={label}
            onOpen={() => {
              Keyboard.dismiss();
              setOpenPhoto({ uri: fileUri });
            }}
            onRetry={() => pendingPress(item)}
          />
        ) : (
          <Pressable
            onPress={failed ? () => pendingPress(item) : undefined}
            accessible
            accessibilityRole={failed ? "button" : "text"}
            accessibilityLabel={label}
            accessibilityHint={
              failed ? (item.failure === "gave_up" ? "Double tap to send again" : "Double tap for options") : undefined
            }
            style={[
              styles.bubble,
              {
                // Pending reads from the dashed edge and the clock line below,
                // not from fading the text.
                backgroundColor: failed ? colors.card : ownBubbleFill,
                borderColor: failed ? colors.destructiveText : colors.borderStrong,
                borderWidth: 1,
                borderStyle: failed ? "solid" : "dashed",
                borderBottomRightRadius: 6,
              },
            ]}
          >
            <Text style={[styles.bubbleText, { color: failed ? colors.foreground : colors.secondaryForeground }]}>
              {content}
            </Text>
          </Pressable>
        )}
        <View style={[styles.meta, styles.metaMine]} importantForAccessibility="no-hide-descendants">
          {failed ? (
            <Feather name="alert-circle" size={14} color={colors.destructiveText} />
          ) : (
            <Feather name="clock" size={14} color={colors.mutedForeground} />
          )}
          <Text style={[styles.metaText, { color: failed ? colors.destructiveText : colors.mutedForeground }]}>{state}</Text>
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
      style={[styles.loadEarlier, { borderColor: colors.border }]}
    >
      {loadingEarlier ? (
        <ActivityIndicator color={colors.accent} />
      ) : (
        <Text style={[styles.loadEarlierText, { color: colors.primaryStrong }]}>Load earlier</Text>
      )}
    </Pressable>
  ) : null;

  // The SOS button stays in the header in every state (no extra one here).
  const empty = !snapshot ? (
    <View style={styles.empty}>
      {forbidden ? (
        <StateView kind="empty" icon="lock" title="This chat isn't available." />
      ) : offline ? (
        <StateView
          kind="offline"
          title="No signal"
          body="The chat will load when it's back."
        />
      ) : loadFailed ? (
        <StateView
          kind="error"
          title="Couldn't load the chat."
          action={{ title: "Try again", onPress: tryAgain, loading: retrying }}
        />
      ) : (
        <StateView kind="loading" title="Loading chat" />
      )}
    </View>
  ) : (
    <View style={styles.empty}>
      <Feather name="message-circle" size={28} color={colors.mutedForeground} />
      <Text style={[styles.emptyText, { color: colors.mutedForeground }]}>
        {composer.mode === "open"
          ? "Send your passenger a message. Quick replies below are one tap."
          : "No messages in this chat."}
      </Text>
    </View>
  );

  const counterVisible = composer.canType && composer.remaining < 50;
  const rateLimitNotice = composer.notice !== null && composer.notice.startsWith("You're sending messages quickly");

  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <View style={[styles.header, { paddingTop: insets.top + 6, borderBottomColor: colors.border, backgroundColor: colors.card }]}>
        <Pressable
          onPress={goBack}
          accessibilityRole="button"
          accessibilityLabel="Back to trip"
          hitSlop={4}
          style={styles.iconButton}
        >
          <Feather name="chevron-left" size={26} color={colors.foreground} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.foreground }]} accessibilityRole="header" numberOfLines={1}>
            {passengerName ? `Chat with ${passengerName}` : "Chat with your passenger"}
          </Text>
          <Text style={[styles.subtitle, { color: colors.mutedForeground }]} numberOfLines={1}>
            {statusLine(sessionTrip?.status ?? trip?.status)}
            {connected ? " · Live" : ""}
          </Text>
        </View>
        {/* Task 44 (C16): the chat's own SOS, in the header, clear of the
            keyboard and the composer (no shared overlay on this screen). */}
        <SosButton style={{ marginRight: 8 }} />
        {!!phone && activeTrip && (
          <Pressable
            onPress={() => void Linking.openURL(`tel:${phone}`).catch(() => undefined)}
            accessibilityRole="button"
            accessibilityLabel="Call passenger"
            style={[styles.iconButton, styles.callButton, { borderColor: colors.borderStrong }]}
          >
            <Feather name="phone" size={20} color={colors.primaryText} />
          </Pressable>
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

        {/* Task 41 (I1): in the column's flow between the messages and the
            notice and composer, so it covers neither the back button at the
            top nor the composer below. Nothing unless location is off during
            active work. With the keyboard open its room is the composer's:
            on a small phone "Send" was behind the keyboard. */}
        {!keyboardOpen && <LocationSettingsChip style={{ marginHorizontal: 12, marginVertical: 6 }} />}

        {/* The bar at the top says "No signal" too: with the keyboard open and
            large text it would push "Send" behind the keys. */}
        {composer.notice && !(keyboardOpen && composer.notice === OFFLINE_TEXT) && (
          <View
            style={[
              styles.notice,
              {
                backgroundColor: movingLocked ? colors.warning : composer.mode === "closed" ? colors.muted : colors.secondary,
                borderTopColor: colors.border,
              },
            ]}
            accessible
            accessibilityRole="text"
            // The countdown changes every second; a focused reader hears a stable text.
            accessibilityLabel={rateLimitNotice ? RATE_LIMIT_A11Y : composer.notice}
          >
            <Feather
              name={movingLocked ? "alert-triangle" : composer.mode === "closed" ? "lock" : offline ? "wifi-off" : "info"}
              size={movingLocked ? 18 : 14}
              color={movingLocked ? colors.warningForeground : colors.mutedForeground}
            />
            <Text
              style={[
                styles.noticeText,
                movingLocked ? styles.noticeTextMoving : { color: colors.foreground },
              ]}
            >
              {composer.notice}
            </Text>
          </View>
        )}

        {composer.mode !== "closed" && (
          <View style={[styles.composerWrap, { paddingBottom: insets.bottom + 8, borderTopColor: colors.border, backgroundColor: colors.card }]}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.quickRow}
              keyboardShouldPersistTaps="handled"
              accessibilityLabel="Quick replies"
            >
              {DRIVER_QUICK_REPLIES.map((q) => (
                <Pressable
                  key={q.code}
                  onPress={() => sendQuickReply(q.code)}
                  disabled={!composer.canQuickReply}
                  accessibilityRole="button"
                  accessibilityLabel={`Quick reply: ${q.label}`}
                  accessibilityState={{ disabled: !composer.canQuickReply }}
                  style={[
                    // Bigger chips while moving: they are the one-tap way to reply.
                    movingLocked ? styles.chipLarge : styles.chip,
                    {
                      borderColor: movingLocked ? colors.primary : colors.border,
                      backgroundColor: colors.background,
                      opacity: composer.canQuickReply ? 1 : 0.5,
                    },
                  ]}
                >
                  <Text style={[movingLocked ? styles.chipTextLarge : styles.chipText, { color: colors.foreground }]}>
                    {q.label}
                  </Text>
                </Pressable>
              ))}
            </ScrollView>

            <View style={styles.inputRow}>
              {photoButtons.visible && (
                <PhotoButtons
                  enabled={photoButtons.enabled}
                  hint={photoButtons.hint}
                  onCamera={() => void choosePhoto("camera")}
                  onGallery={() => void choosePhoto("gallery")}
                />
              )}
              <TextInput
                ref={inputRef}
                value={text}
                onChangeText={setText}
                editable={composer.canType}
                placeholder={
                  movingLocked ? "Pull over to type" : composer.canType ? "Write a message" : "Messaging unavailable"
                }
                placeholderTextColor={colors.mutedForeground}
                multiline
                accessibilityLabel="Message to your passenger"
                accessibilityState={{ disabled: !composer.canType }}
                accessibilityHint={
                  movingLocked
                    ? "Typing is off while the vehicle is moving"
                    : counterVisible
                      ? `${composer.remaining} characters left`
                      : undefined
                }
                style={[
                  styles.input,
                  {
                    color: colors.foreground,
                    borderColor: colors.border,
                    backgroundColor: composer.canType ? colors.background : colors.muted,
                  },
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
            {photoButtons.hint && (
              <Text style={[styles.counter, { color: colors.mutedForeground }]}>{photoButtons.hint}</Text>
            )}
            {counterVisible && (
              // Not a live region: it would speak on every keystroke (Task 67 review m3).
              <Text
                style={[styles.counter, { color: composer.remaining < 0 ? colors.destructiveText : colors.mutedForeground }]}
              >
                {composer.remaining < 0
                  ? `${-composer.remaining} characters over the limit`
                  : `${composer.remaining} characters left`}
              </Text>
            )}
          </View>
        )}
        {composer.mode === "closed" && <View style={{ height: insets.bottom }} />}
      </KeyboardAvoidingView>
      <SharedLocationMap
        visible={sharedPlace !== null}
        point={sharedPlace}
        driver={here}
        driverIcon={vehicleIconName({
          serviceClass: profile.data?.driverProfile?.serviceClass,
          vehicleType: profile.data?.driverProfile?.vehicleType,
          variant: APP_VARIANT,
        })}
        onClose={() => setSharedPlace(null)}
      />
      <PhotoViewer photo={openPhoto} onClose={() => setOpenPhoto(null)} />
      {draft && (
        <PhotoPreview
          key={draft.uri}
          uri={draft.uri}
          source={draft.source}
          locked={!photoButtons.enabled}
          problem={photoButtons.enabled ? photoProblem : (photoButtons.hint ?? composer.notice ?? PHOTO_NOT_YET_TEXT)}
          preparing={preparing}
          onSend={() => void sendDraft()}
          onAgain={() => void choosePhoto(draft.source)}
          onCancel={() => showDraft(null)}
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
  title: { fontFamily: "Inter_700Bold", fontSize: 17 },
  subtitle: { fontFamily: "Inter_400Regular", fontSize: 13, marginTop: 1 },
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
  bubbleText: { fontFamily: "Inter_400Regular", fontSize: 16, lineHeight: 22, flexShrink: 1 },
  italic: { fontStyle: "italic" },
  inlineLink: { textDecorationLine: "underline" },
  linkText: { fontFamily: "Inter_600SemiBold", fontSize: 14, marginTop: 2, textDecorationLine: "underline" },
  locationRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52 },
  locationIcon: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  locationTitle: { fontFamily: "Inter_700Bold", fontSize: 16 },
  meta: { flexDirection: "row", alignItems: "center", gap: 4, marginTop: 3, paddingHorizontal: 4 },
  metaMine: { justifyContent: "flex-end" },
  metaText: { fontFamily: "Inter_400Regular", fontSize: 12 },
  divider: { flexDirection: "row", alignItems: "center", gap: 8, marginVertical: 10 },
  dividerLine: { flex: 1, height: StyleSheet.hairlineWidth },
  dividerText: { fontFamily: "Inter_600SemiBold", fontSize: 12 },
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
  stateButton: { alignSelf: "stretch", maxWidth: 320, width: "100%" },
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
  noticeTextMoving: { fontFamily: "Inter_700Bold", fontSize: 16, lineHeight: 21, color: palette.dark.warningForeground },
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
  chipLarge: {
    minHeight: 56,
    paddingHorizontal: 18,
    borderRadius: 28,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  chipText: { fontFamily: "Inter_500Medium", fontSize: 14 },
  chipTextLarge: { fontFamily: "Inter_700Bold", fontSize: 16 },
  inputRow: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 10, paddingTop: 8 },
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
