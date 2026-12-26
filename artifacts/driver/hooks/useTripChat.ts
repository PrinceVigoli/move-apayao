import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useFocusEffect } from "expo-router";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  createTripChatTicket,
  getListTripMessagesQueryKey,
  listTripMessages,
  markTripMessagesRead,
  type TripChatMessage,
} from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { openEventStream, type EventStreamHandle } from "@/lib/event-stream";
import type { ChatCache } from "@/lib/chat-outbox";
import {
  CHAT_PAGE_SIZE,
  applyChatPatch,
  chatRefused,
  classifyChatError,
  mergeChatSnapshot,
  newestId,
  readPointerToSend,
  reconnectDelayMs,
  streamOpenOutcome,
  type ChatPatch,
} from "@/lib/chat-core";

const AFTER_PAGE = 100;
const MAX_AFTER_PAGES = 10;

/** Trips whose chat was fetched successfully in this app session (rule 16). */
const fetchedThisSession = new Set<number>();

export function chatFetchedThisSession(tripId: number): boolean {
  return fetchedThisSession.has(tripId);
}

/** Signed out: the next account must fetch every chat again before acting on it. */
export function resetChatSession(): void {
  fetchedThisSession.clear();
}

export const chatQueryKey = (tripId: number) => getListTripMessagesQueryKey(tripId);

export function patchChatCache(client: QueryClient, tripId: number, patch: ChatPatch<TripChatMessage>): void {
  client.setQueryData<ChatCache>(chatQueryKey(tripId), (old) => applyChatPatch(old, patch));
}

/**
 * Reads the chat into the cache. With nothing cached: the latest page. With
 * a cached chat: everything after its newest message, page by page, so a
 * long gap (offline, app closed) leaves no hole. The result is merged with
 * whatever the cache holds by the time it returns (pages loaded with "Load
 * earlier", messages the stream added meanwhile), so a fetch never drops a
 * message and read cursors never go back.
 */
async function fetchChat(client: QueryClient, tripId: number, signal: AbortSignal): Promise<ChatCache> {
  const key = chatQueryKey(tripId);
  const start = client.getQueryData<ChatCache>(key);
  let acc: ChatCache | undefined = start;
  if (!start || start.messages.length === 0) {
    acc = mergeChatSnapshot(start, await listTripMessages(tripId, { limit: CHAT_PAGE_SIZE }, { signal }));
  } else {
    let after = newestId(start.messages);
    for (let page = 0; page < MAX_AFTER_PAGES; page++) {
      const fresh = await listTripMessages(tripId, { after, limit: AFTER_PAGE }, { signal });
      acc = mergeChatSnapshot(acc, fresh);
      if (fresh.messages.length < AFTER_PAGE) break;
      after = newestId(fresh.messages);
    }
  }
  fetchedThisSession.add(tripId);
  return mergeChatSnapshot(client.getQueryData<ChatCache>(key), acc!);
}

/** The trip's chat (GET /trips/:id/messages), merged on every fetch. */
export function useTripChatQuery(
  tripId: number,
  options: {
    enabled: boolean;
    refetchInterval: number | false | ((data: ChatCache | undefined) => number | false);
  },
) {
  const client = useQueryClient();
  const interval = options.refetchInterval;
  return useQuery<ChatCache>({
    queryKey: chatQueryKey(tripId),
    queryFn: ({ signal }) => fetchChat(client, tripId, signal),
    enabled: options.enabled && Number.isSafeInteger(tripId) && tripId > 0,
    refetchInterval: (query) => {
      if (chatRefused(query.state.error)) return false;
      return typeof interval === "function" ? interval(query.state.data) : interval;
    },
    retry: (count, error) => {
      const kind = classifyChatError(error).kind;
      return (kind === "network" || kind === "server") && count < 2;
    },
  });
}

/** True while this screen is focused and the app is in the foreground. */
export function useScreenVisible(): boolean {
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(AppState.currentState === "active");
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );
  useEffect(() => {
    const sub = AppState.addEventListener("change", (state) => setActive(state === "active"));
    // A change since the first drawing was told to nobody.
    setActive(AppState.currentState === "active");
    return () => sub.remove();
  }, []);
  return focused && active;
}

function isChatMessage(value: unknown, tripId: number): value is TripChatMessage {
  const m = value as Partial<TripChatMessage> | null;
  return (
    !!m &&
    typeof m.id === "number" &&
    Number.isInteger(m.id) &&
    m.id > 0 &&
    m.tripId === tripId &&
    typeof m.kind === "string" &&
    typeof m.mine === "boolean" &&
    typeof m.driverId === "string" &&
    typeof m.createdAt === "string"
  );
}

/**
 * The live chat stream (SSE) while `enabled`. It reuses the XHR stream client
 * of the tracking screen with a chat-scoped ticket, and resumes after the
 * newest cached message (`?after` and Last-Event-ID), so a reconnect has no
 * gap. Messages, the other side's read cursor and the close go into the
 * cache. After `closed` (or a 204, a chat already read-only) it stops for
 * good and never reconnects. A 403/404 means the driver is no longer on
 * the trip.
 */
export function useTripChatStream(
  tripId: number,
  enabled: boolean,
  onForbidden: () => void,
): { connected: boolean } {
  const client = useQueryClient();
  const [connected, setConnected] = useState(false);
  const onForbiddenRef = useRef(onForbidden);
  onForbiddenRef.current = onForbidden;

  useEffect(() => {
    if (!enabled || !API_BASE_URL) return;
    const base = API_BASE_URL.replace(/\/+$/, "");
    const key = chatQueryKey(tripId);
    let stopped = false;
    let stream: EventStreamHandle | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;

    const stop = () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      stream?.close();
      stream = null;
      setConnected(false);
    };
    const forbidden = () => {
      stop();
      onForbiddenRef.current();
    };
    const retry = () => {
      if (stopped) return;
      stream?.close();
      stream = null;
      setConnected(false);
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => void connect(), reconnectDelayMs(failures++));
    };

    const connect = async (): Promise<void> => {
      timer = null;
      if (stopped) return;
      let ticket: string;
      try {
        ticket = (await createTripChatTicket(tripId)).ticket;
      } catch (error) {
        if (stopped) return;
        const kind = classifyChatError(error).kind;
        if (kind === "forbidden" || kind === "not_found") forbidden();
        else retry();
        return;
      }
      if (stopped) return;
      // Always pass the cursor, 0 included: without one the server starts
      // after its newest message, skipping one that landed since our GET.
      const cursor = newestId(client.getQueryData<ChatCache>(key)?.messages ?? []);
      const url =
        `${base}/api/trips/${tripId}/chat/stream?ticket=${encodeURIComponent(ticket)}&after=${cursor}`;
      // A raw XHR: the generated client's default X-Move-App header isn't
      // applied here, so it is added by hand like every other raw request.
      const headers: Record<string, string> = { ...appHeaders() };
      if (cursor > 0) headers["Last-Event-ID"] = String(cursor);
      stream = openEventStream(url, headers, {
        onOpen: (status) => {
          switch (streamOpenOutcome(status)) {
            case "open":
              failures = 0;
              setConnected(true);
              return;
            case "closed":
              // Read-only already: never reconnect; a refetch brings the reason.
              stop();
              void client.invalidateQueries({ queryKey: key });
              return;
            case "forbidden":
            case "gone":
              forbidden();
              return;
            default:
              // 401 (the ticket expired) or a server error: new ticket, later.
              retry();
          }
        },
        onEvent: ({ event, data }) => {
          let payload: unknown;
          try {
            payload = JSON.parse(data);
          } catch {
            return;
          }
          if (event === "message") {
            if (isChatMessage(payload, tripId)) patchChatCache(client, tripId, { messages: [payload] });
          } else if (event === "read") {
            const id = (payload as { lastReadId?: unknown })?.lastReadId;
            if (typeof id === "number" && Number.isFinite(id)) patchChatCache(client, tripId, { otherLastReadId: id });
          } else if (event === "closed") {
            // The chat became read-only: close explicitly, never reconnect,
            // whatever `retry` the server sent.
            const p = (payload ?? {}) as { reason?: unknown; closesAt?: unknown };
            stop();
            patchChatCache(client, tripId, {
              closed: {
                reason: typeof p.reason === "string" ? p.reason : null,
                closesAt: typeof p.closesAt === "string" ? p.closesAt : null,
              },
            });
          }
          // `ping` keeps the connection (and the server's presence key) alive.
        },
        onEnd: () => retry(),
      });
    };

    void connect();
    return stop;
  }, [enabled, tripId, client]);

  return { connected };
}

/**
 * Moves the read cursor forward while the chat is visible (monotonic: only a
 * newer message from the passenger sends one, never a lower value). One request
 * at a time; a failure leaves the cursor where it was for the next try.
 */
export function useMarkChatRead(tripId: number, snapshot: ChatCache | undefined, active: boolean): void {
  const client = useQueryClient();
  const sentMax = useRef(0);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!active || !snapshot || inFlight.current) return;
    const target = readPointerToSend({
      messages: snapshot.messages,
      serverMyLastReadId: snapshot.myLastReadId,
      sentMax: sentMax.current,
    });
    if (target === null) return;
    inFlight.current = true;
    const previous = sentMax.current;
    sentMax.current = target;
    markTripMessagesRead(tripId, { lastReadId: target })
      .then((res) => {
        patchChatCache(client, tripId, { myLastReadId: res.lastReadId });
        inFlight.current = false;
        if (mounted.current) setTick((t) => t + 1);
      })
      .catch(() => {
        // Try again later (offline, or a server error), not in a loop.
        sentMax.current = previous;
        setTimeout(() => {
          inFlight.current = false;
          if (mounted.current) setTick((t) => t + 1);
        }, READ_RETRY_MS);
      });
  }, [active, snapshot, tripId, client, tick]);
}

const READ_RETRY_MS = 10_000;
