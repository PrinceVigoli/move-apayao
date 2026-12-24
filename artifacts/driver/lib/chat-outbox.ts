import { useEffect, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { onlineManager, useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  getListTripMessagesQueryKey,
  sendTripMessage,
  type TripChatMessage,
  type TripChatQuickReplyCode,
} from "@workspace/api-client-react";
import { getAccessToken } from "@/lib/session";
import { uuidV4 } from "@/lib/trike-home";
import { deletePhotoFile, sendPhoto, storePhotoForOutbox, sweepPhotoFiles } from "@/lib/chat-photo-files";
import {
  applyChatPatch,
  classifyChatError,
  type ChatMessage,
  type ChatSnapshot,
  type OutboxItem,
  type OutboxKind,
} from "@/lib/chat-core";
import { createOutboxEngine, type EnqueueResult } from "@/lib/chat-outbox-engine";

/**
 * The trip chat outbox (Part 26) for the Trike Driver app: messages the
 * driver wrote that the server has not confirmed yet.
 *
 * - Saved in AsyncStorage, each message stamped with its owner and trip and
 *   carrying its own clientMessageId, so a retry after an app restart is the
 *   same request (the server answers a replay with 200).
 * - One photo and one other message are sent at a time, each trip's oldest first, with backoff (2, 4, 8 …
 *   60 s) while online, giving up to "tap to retry" after 8 online failures,
 *   and at once when the device is back online or the app back in front.
 * - Only ever sent as its owner (the access token's subject). A different
 *   user signing in drops the previous user's messages; an explicit sign-out
 *   clears the outbox; an involuntary one keeps it unsent (rule 18).
 * - On 409 CHAT_CLOSED (or 403) the trip's pending messages fail; those are
 *   never saved, so they are dropped.
 *
 * The sequencing is lib/chat-outbox-engine.ts (a copy of the passenger app's,
 * with its tests); the rules are lib/chat-core.ts. The root layout mounts the
 * runner in the Trike build only. The driver never sends a location.
 */

export type ChatCache = ChatSnapshot<TripChatMessage>;
export type { EnqueueResult };

let client: QueryClient | null = null;

const engine = createOutboxEngine<TripChatMessage>({
  storage: AsyncStorage,
  send: async (tripId, { kind, fileUri, ...body }): Promise<TripChatMessage> => {
    if (kind === "photo") {
      return sendPhoto(tripId, { clientMessageId: body.clientMessageId, fileUri: fileUri! }, engine.getOwner());
    }
    const { message } = await sendTripMessage(tripId, {
      ...body,
      kind,
      quickReplyCode: body.quickReplyCode as TripChatQuickReplyCode | null,
    });
    return message;
  },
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

/** Explicit sign-out: forget every unsent message and photo. */
export const clearChatOutbox = (): void => engine.clear();

/** Every outbox message (filter with tripOutbox). */
export function useChatOutbox(): readonly OutboxItem[] {
  return useSyncExternalStore(engine.subscribe, engine.getItems, engine.getItems);
}

/** Queues a message; it is sent as soon as possible. */
export function enqueueChatMessage(input: {
  tripId: number;
  kind: Exclude<OutboxKind, "location" | "photo">;
  body?: string | null;
  quickReplyCode?: string | null;
}): EnqueueResult {
  return engine.enqueue(input);
}

/**
 * Queues a photo that is ready to send (shrunk, a JPEG). It is copied to a
 * folder that lasts until the server has it. "storage": the phone is full.
 */
export async function enqueueChatPhoto(
  tripId: number,
  uri: string,
): Promise<EnqueueResult | { ok: false; reason: "storage" }> {
  const owner = engine.getOwner();
  if (!owner) return { ok: false, reason: "signed_out" };
  const clientMessageId = uuidV4();
  let fileUri: string;
  try {
    fileUri = await storePhotoForOutbox(uri, clientMessageId);
  } catch {
    return { ok: false, reason: "storage" };
  }
  const result: EnqueueResult =
    engine.getOwner() === owner
      ? engine.enqueue({ tripId, kind: "photo", fileUri, clientMessageId })
      : { ok: false, reason: "signed_out" };
  if (!result.ok) deletePhotoFile(fileUri);
  return result;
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
 * Runs the sender for the signed-in driver (mounted once, in the root
 * layout). `ownerId` is the signed-in user's id, or null while signed out.
 */
export function useChatOutboxRunner(ownerId: string | null): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    client = queryClient;
    engine.start();
    void engine.load();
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
