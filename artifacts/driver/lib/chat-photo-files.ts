import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import type { TripChatMessage } from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { jwtSubject } from "@/lib/chat-core";
import { clearTemporaryPhotos, photoStillComing, uploadPhoto } from "@/lib/chat-photo-core";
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

/** Set while the camera or gallery is open (lib/chat-photo.ts), also when Android closes the app under it. */
export const PHOTO_PICK_KEY = "moveapayao.chatPhotoPick";
export const forgetPhotoPick = (): Promise<void> => AsyncStorage.removeItem(PHOTO_PICK_KEY).catch(() => undefined);

/** At start and at sign-out: photos the camera, gallery or shrinking left in the app's cache. */
export function removeTemporaryPhotos(): Promise<void> {
  return clearTemporaryPhotos({
    cache: FileSystem.cacheDirectory,
    waiting: async () => photoStillComing(await AsyncStorage.getItem(PHOTO_PICK_KEY), Date.now()),
    list: (dir) => FileSystem.readDirectoryAsync(dir),
    remove: deletePhotoFile,
  }).catch(() => undefined);
}

/**
 * Uploads one photo as `ownerId`. Rejects with `{ status, data }`, as
 * classifyChatError reads it. Expo's upload is used, not the generated
 * function: it sends the file from disk and can be stopped.
 */
export async function sendPhoto(
  tripId: number,
  photo: { clientMessageId: string; fileUri: string },
  ownerId: string,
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
    ownsToken: (token) => jwtSubject(token) === ownerId,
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
