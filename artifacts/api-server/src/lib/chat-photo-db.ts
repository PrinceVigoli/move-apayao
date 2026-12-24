import { and, eq, isNull, ne, type SQL } from "drizzle-orm";
import { auditLogsTable, db, tripMessagePhotosTable, tripMessagesTable } from "@workspace/db";
import { CHAT_PHOTO_BODY, type ChatSenderRole } from "./chat";
import {
  accessFor,
  chatError,
  loadChatTrip,
  participantError,
  storeChatMessage,
  visibleTo,
  type ChatError,
  type ChatUser,
  type SendChatResult,
} from "./chat-db";
import type { Transaction } from "./driver-lock";
import { cleanJpeg } from "./jpeg-clean";

/**
 * Release 2 (contract 3.5): chat photos. A photo is a text message with a size
 * and a row in trip_message_photos; it is deleted with the content of its
 * message (lib/chat-db.ts). Never log the bytes.
 */

export const PHOTO_INVALID = chatError(400, "This photo could not be read. Choose another photo.", { code: "PHOTO_INVALID" });
export const PHOTO_TOO_LARGE = chatError(413, "This photo is too big. Choose another photo.", { code: "PHOTO_TOO_LARGE" });
export const PHOTO_TYPE_UNSUPPORTED = chatError(415, "Only photos can be sent.", { code: "PHOTO_TYPE_UNSUPPORTED" });
const REFUSED = { PHOTO_INVALID, PHOTO_TOO_LARGE, PHOTO_TYPE_UNSUPPORTED } as const;

const TRIP_NOT_FOUND = chatError(404, "Trip not found");
const PHOTO_NOT_FOUND = chatError(404, "Photo removed", { code: "PHOTO_NOT_FOUND" });

/** Cleans the photo and sends it as one message. Only the cleaned bytes are stored. */
export async function sendChatPhoto(
  tripId: number,
  user: ChatUser,
  role: ChatSenderRole,
  clientMessageId: string,
  received: Buffer,
): Promise<SendChatResult> {
  const cleaned = cleanJpeg(received);
  if (!cleaned.ok) return REFUSED[cleaned.code];
  return storeChatMessage(
    tripId,
    user,
    role,
    { clientMessageId: clientMessageId.toLowerCase(), kind: "text", body: CHAT_PHOTO_BODY, quickReplyCode: null, lat: null, lon: null },
    cleaned,
  );
}

export type ChatPhotoResult = { kind: "ok"; bytes: Buffer } | ChatError;

async function readPhotoBytes(executor: typeof db | Transaction, messageId: number, where: SQL): Promise<Buffer | null> {
  const [row] = await executor
    .select({ bytes: tripMessagePhotosTable.bytes })
    .from(tripMessagePhotosTable)
    .innerJoin(tripMessagesTable, eq(tripMessagesTable.id, tripMessagePhotosTable.messageId))
    .where(and(eq(tripMessagePhotosTable.messageId, messageId), ne(tripMessagesTable.kind, "deleted"), where));
  return row?.bytes ?? null;
}

/** The picture for a participant who sees its message; gone as soon as the sender's account is. */
export async function chatPhotoFor(tripId: number, messageId: number, user: ChatUser): Promise<ChatPhotoResult> {
  const loaded = await loadChatTrip(db, tripId);
  if (!loaded) return TRIP_NOT_FOUND;
  const access = accessFor(loaded.trip, user);
  const refused = participantError(access);
  if (refused) return refused;
  const bytes = await readPhotoBytes(
    db,
    messageId,
    and(visibleTo(tripId, access, user.id), isNull(tripMessagesTable.erasePendingAt))!,
  );
  return bytes ? { kind: "ok", bytes } : PHOTO_NOT_FOUND;
}

/**
 * The picture for a province admin, evidence of a deleted account included.
 * The audit row commits before the bytes leave, one for every view.
 */
export async function adminChatPhoto(tripId: number, messageId: number, admin: ChatUser): Promise<ChatPhotoResult> {
  return db.transaction(async (trx) => {
    const loaded = await loadChatTrip(trx, tripId, "share");
    if (!loaded) return TRIP_NOT_FOUND;
    const access = accessFor(loaded.trip, admin);
    if (access.kind === "not_found") return TRIP_NOT_FOUND;
    if (access.kind !== "admin") return chatError(403, "Forbidden");
    const bytes = await readPhotoBytes(trx, messageId, eq(tripMessagesTable.tripId, tripId));
    if (!bytes) return PHOTO_NOT_FOUND;
    await trx.insert(auditLogsTable).values({
      actorUserId: admin.id,
      action: "trip_chat.photo_viewed",
      metadata: { tripId, messageId },
    });
    return { kind: "ok" as const, bytes };
  });
}
