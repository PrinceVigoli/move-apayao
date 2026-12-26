import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { onlineManager, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  getListTripMessagesQueryKey,
  getTrip,
  sendTripMessage,
  type TripChatMessage,
  type TripChatQuickReplyCode,
} from "@workspace/api-client-react";
import { getAccessToken } from "@/lib/session";
import { uuidV4 } from "@/lib/cancel-reasons";
import { applyChatPatch, classifyChatError, type ChatMessage, type ChatSnapshot, type OutboxItem, type OutboxKind } from "@/lib/chat-core";
import { createOutboxEngine, type EnqueuePhotoResult, type EnqueueResult } from "@/lib/chat-outbox-engine";
import {
  deletePhotoFile,
  forgetPhotoPick,
  removeTemporaryPhotos,
  sendPhoto,
  storePhotoForOutbox,
  sweepPhotoFiles,
} from "@/lib/chat-photo";
import { noteDriver } from "@/lib/driver-note";
import type { SmallPhoto } from "@/lib/photo-shrink";

/**
 * The trip chat outbox (Part 26): messages the passenger wrote that the
 * server has not confirmed yet.
 *
 * - Saved in AsyncStorage, each message stamped with its owner and trip and
 *   carrying its own clientMessageId, so a retry after an app restart is the
 *   same request (the server answers a replay with 200).
 * - One photo and one other message are sent at a time, each trip's oldest
 *   first, with backoff (2, 4, 8 … 60 s) while online, and at once when the
 *   device comes back online or the app returns to the foreground.
 * - Only ever sent as its owner: the sender checks the access token's subject.
 *   A different user signing in drops the previous user's messages. An
 *   explicit sign-out clears the outbox; an involuntary one keeps it (rule 18).
 * - On 409 CHAT_CLOSED (or 403) every pending message of the trip is marked
 *   failed; those are never saved, so they are dropped on the next launch.
 *
 * The sequencing lives in lib/chat-outbox-engine.ts and the rules in
 * lib/chat-core.ts; both are unit tested. This file wires them to React Native.
 */

export type ChatCache = ChatSnapshot<TripChatMessage>;
export type { EnqueuePhotoResult, EnqueueResult };

let client: QueryClient | null = null;

const engine = createOutboxEngine<TripChatMessage>({
  storage: AsyncStorage,
  send: async (tripId, { kind, fileUri, ...body }, ownerId): Promise<TripChatMessage> => {
    if (kind === "photo") {
      return sendPhoto(tripId, { clientMessageId: body.clientMessageId, fileUri: fileUri! }, ownerId);
    }
    const { message } = await sendTripMessage(tripId, {
      ...body,
      kind,
      quickReplyCode: body.quickReplyCode as TripChatQuickReplyCode | null,
    });
    return message;
  },
  pickingUp: async (tripId, driverId) => noteDriver((await getTrip(tripId)).trip) === driverId,
  getAccessToken,
  isOnline: () => onlineManager.isOnline(),
  patchCache: (tripId, patch) => {
    client?.setQueryData<ChatCache>(getListTripMessagesQueryKey(tripId), (old) => applyChatPatch(old, patch));
  },
  classify: classifyChatError,
  deleteFile: deletePhotoFile,
  sweepFiles: sweepPhotoFiles,
  newId: uuidV4,
  now: Date.now,
});

/** Loads the saved outbox once (messages added before it finishes are kept). */
export const loadChatOutbox = (): Promise<void> => engine.load();

/** The signed-in user (null while signed out: messages are kept but not sent). */
export const setChatOutboxOwner = (ownerId: string | null): void => engine.setOwner(ownerId);

/** Explicit sign-out: forget every unsent message and photo. */
export const clearChatOutbox = (): void => {
  engine.clear();
  void forgetPhotoPick().then(removeTemporaryPhotos);
};

/** Every outbox message (filter with tripOutbox). */
export function useChatOutbox(): readonly OutboxItem[] {
  return useSyncExternalStore(engine.subscribe, engine.getItems, engine.getItems);
}

/** Queues a message; it is sent as soon as possible. */
export function enqueueChatMessage(input: {
  tripId: number;
  kind: Exclude<OutboxKind, "photo">;
  body?: string | null;
  quickReplyCode?: string | null;
  lat?: number | null;
  lon?: number | null;
  accuracyM?: number | null;
  /** When it has an id already: the server takes a message with the same id once. */
  clientMessageId?: string;
  /** For this driver only, and only until the ride starts. */
  onlyDriverId?: string;
}): EnqueueResult {
  return engine.enqueue(input);
}

/** Resolves once what is in the queue is saved on the phone. */
export const chatOutboxSaved = (): Promise<void> => engine.flushWrites();

/**
 * Queues a photo that is ready to send. It is copied to a folder that lasts
 * until the server has it. "storage": the phone is full. "not_wanted":
 * `wanted` said no before the photo was queued.
 */
export function enqueueChatPhoto(
  tripId: number,
  ownerId: string | null,
  { uri, width, height }: SmallPhoto,
  wanted: () => boolean,
): Promise<EnqueuePhotoResult> {
  return engine.enqueuePhoto({ tripId, ownerId, width, height, store: (id) => storePhotoForOutbox(uri, id), wanted });
}

/** "Tap to retry" on a message that gave up. */
export const retryChatMessage = (clientMessageId: string): void => engine.retry(clientMessageId);

/** Deletes an unsent message. */
export const discardChatMessage = (clientMessageId: string): void => engine.discard(clientMessageId);

/** The chat became read-only: its pending messages fail with the reason. */
export const closeChatOutboxTrip = (tripId: number, failure: "closed" | "forbidden", detail: string | null): void =>
  engine.closeTrip(tripId, failure, detail);

/** Drops messages whose server echo arrived another way (the stream or a poll). */
export const reconcileChatOutbox = (messages: readonly ChatMessage[]): void => engine.reconcile(messages);

/**
 * Runs the sender for the signed-in passenger (mounted once, in the root
 * layout). `ownerId` is the signed-in user's id, or null while signed out.
 */
export function useChatOutboxRunner(ownerId: string | null): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    client = queryClient;
    engine.start();
    void engine.load().then(removeTemporaryPhotos);
    // Back online: everything pending goes now.
    const unsubscribeOnline = onlineManager.subscribe((online) => {
      if (online) engine.online();
    });
    // Back in the foreground: timers may have been frozen in the background.
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") engine.foreground();
    });
    return () => {
      unsubscribeOnline();
      appState.remove();
      engine.stop();
      client = null;
    };
  }, [queryClient]);

  useEffect(() => {
    engine.setOwner(ownerId);
  }, [ownerId]);
}
