import { useSyncExternalStore } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { uuidV4 } from "@/lib/cancel-reasons";
import { chatOutboxSaved, discardChatMessage, enqueueChatMessage, retryChatMessage } from "@/lib/chat-outbox";
import { createDriverNote, type DriverNote } from "@/lib/driver-note";
import { hasSession } from "@/lib/session";

/**
 * The note for the driver on this phone. Its rules are in lib/driver-note.ts;
 * components/DriverNoteSender.tsx tells it about the ride.
 */
export const driverNote = createDriverNote({
  storage: AsyncStorage,
  give: async ({ tripId, driverId, messageId, text }) => {
    const queued = enqueueChatMessage({
      tripId,
      kind: "text",
      body: text,
      clientMessageId: messageId,
      onlyDriverId: driverId,
    });
    // A duplicate was put in the queue before the app was closed.
    if (!queued.ok && queued.reason !== "duplicate") return false;
    await chatOutboxSaved();
    return true;
  },
  takeBack: discardChatMessage,
  tryAgain: retryChatMessage,
  signedIn: hasSession,
  newId: uuidV4,
  now: Date.now,
});

/** Undefined until the phone has read it, null when there is none. */
export function useDriverNote(): DriverNote | null | undefined {
  return useSyncExternalStore(driverNote.subscribe, driverNote.get, driverNote.get);
}
