import * as FileSystem from "expo-file-system/legacy";
import type { TripChatMessage } from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { jwtSubject } from "@/lib/chat-core";
import { uploadPhoto } from "@/lib/chat-photo-core";
import { forceRefreshAccessToken, getAccessToken } from "@/lib/session";

/**
 * Chat photos waiting to be sent: their files on this phone, and the upload.
 * The rules are in lib/chat-photo-core.ts, the queue in lib/chat-outbox.ts.
 * Only the driver's own unsent photos are ever saved here.
 */

const DIR_NAME = "chat-photos/";
/** Files made since the app started: the queue knows them, or is about to. */
const madeNow = new Set<string>();

const directory = (): string => {
  if (!FileSystem.documentDirectory) throw new Error("No storage");
  return `${FileSystem.documentDirectory}${DIR_NAME}`;
};

/** Deletes a file, now or never: a missing file is fine. */
export function deletePhotoFile(uri: string): void {
  madeNow.delete(uri);
  void FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

/** Copies a ready photo to where it survives an app restart. Rejects when the phone is full. */
export async function storePhotoForOutbox(uri: string, clientMessageId: string): Promise<string> {
  const dir = directory();
  const kept = `${dir}${clientMessageId.toLowerCase()}.jpg`;
  await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  madeNow.add(kept);
  try {
    await FileSystem.copyAsync({ from: uri, to: kept });
  } catch (error) {
    deletePhotoFile(kept); // half a file
    throw error;
  }
  return kept;
}

/** Deletes files left by an earlier run of the app, except `keep`. */
export function sweepPhotoFiles(keep: readonly string[]): void {
  void (async () => {
    const dir = directory();
    const names = await FileSystem.readDirectoryAsync(dir);
    for (const name of names) {
      const uri = `${dir}${name}`;
      if (!keep.includes(uri) && !madeNow.has(uri)) deletePhotoFile(uri);
    }
  })().catch(() => undefined); // no folder yet
}

/**
 * Uploads one photo as `ownerId`. Rejects with `{ status, data }`, as
 * classifyChatError reads it. Expo's upload is used, not the generated
 * function: it sends the file from disk and can be stopped.
 */
export async function sendPhoto(
  tripId: number,
  photo: { clientMessageId: string; fileUri: string },
  ownerId: string | null,
): Promise<TripChatMessage> {
  const file = await FileSystem.getInfoAsync(photo.fileUri);
  if (!file.exists) throw { status: 400, data: { code: "PHOTO_INVALID" } };
  const url =
    `${API_BASE_URL.replace(/\/+$/, "")}/api/trips/${tripId}/messages/photo` +
    `?clientMessageId=${encodeURIComponent(photo.clientMessageId)}`;
  let task: FileSystem.UploadTask | null = null;
  const message = await uploadPhoto({
    getToken: getAccessToken,
    refreshToken: async () => {
      const result = await forceRefreshAccessToken();
      return result.kind === "token" ? result.token : null;
    },
    ownsToken: (token) => ownerId !== null && jwtSubject(token) === ownerId,
    upload: async (token) => {
      task = FileSystem.createUploadTask(url, photo.fileUri, {
        httpMethod: "POST",
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
        headers: { ...appHeaders(), Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" },
      });
      return (await task.uploadAsync()) ?? null;
    },
    cancel: () => void task?.cancelAsync().catch(() => undefined),
  });
  return message as TripChatMessage;
}
