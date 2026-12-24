import { Platform } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import type { TripChatMessage } from "@workspace/api-client-react";
import { API_BASE_URL } from "@/lib/api-config";
import { jwtSubject } from "@/lib/chat-core";
import { cameraWorks, clearTemporaryPhotos, photoStillComing, uploadPhoto } from "@/lib/chat-photo-core";
import { NoMemoryForCopy, makeSmallPhoto, tooBigToOpen, type ShrinkResult } from "@/lib/photo-shrink";
import { getAccessToken, replaceAccessToken } from "@/lib/session";

/**
 * Chat photos on this phone: taking or choosing one, making it small, keeping
 * it until it is sent, and the upload. The rules are in lib/photo-shrink.ts
 * and lib/chat-photo-core.ts, the queue in lib/chat-outbox.ts. Only the
 * passenger's own unsent photos are ever saved here.
 */

// --- Taking or choosing ------------------------------------------------------------

export type PhotoSource = "camera" | "gallery";
export const CAMERA_WORKS = cameraWorks(Platform.OS, Platform.Version);

/** A photo as the camera or the gallery gave it. */
export interface ChosenPhoto {
  uri: string;
  width: number;
  height: number;
  fileSize?: number;
}

export type PickResult =
  | { kind: "photo"; photo: ChosenPhoto }
  | { kind: "cancelled" }
  /** The passenger did not let MOVE use the camera. */
  | { kind: "denied" }
  | { kind: "failed" };

const OPTIONS: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 1, exif: false };

/** Set while the camera or gallery is open, also when Android closes the app under it. */
const PICK_KEY = "moveapayao.chatPhotoPick";
export const forgetPhotoPick = (): Promise<void> => AsyncStorage.removeItem(PICK_KEY).catch(() => undefined);

/**
 * Which chat the camera or gallery was opened from. Android may close the app
 * meanwhile on a phone with little memory; the photo then comes back after a
 * restart, and must not land in another trip's or another passenger's chat.
 */
interface PickMark {
  tripId: number;
  ownerId: string;
  source: PhotoSource;
}

function read(result: ImagePicker.ImagePickerResult): PickResult {
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return { kind: "cancelled" };
  const { uri, width, height, fileSize } = asset;
  return { kind: "photo", photo: { uri, width, height, fileSize } };
}

/** Opens the camera or the phone's photo picker. The picker needs no permission. */
export async function pickPhoto(mark: PickMark): Promise<PickResult> {
  try {
    if (mark.source === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
      return { kind: "denied" };
    }
    await AsyncStorage.setItem(PICK_KEY, JSON.stringify({ ...mark, atMs: Date.now() })).catch(() => undefined);
    return read(
      mark.source === "camera"
        ? await ImagePicker.launchCameraAsync(OPTIONS)
        : await ImagePicker.launchImageLibraryAsync(OPTIONS),
    );
  } catch {
    return { kind: "failed" };
  } finally {
    await forgetPhotoPick();
  }
}

/** The photo of a camera or gallery that Android closed the app under, for this chat only. */
export async function photoFromBeforeRestart(
  tripId: number,
  ownerId: string,
): Promise<{ photo: ChosenPhoto; source: PhotoSource } | null> {
  try {
    const mark = JSON.parse((await AsyncStorage.getItem(PICK_KEY)) ?? "null") as PickMark | null;
    if (!mark || mark.tripId !== tripId || mark.ownerId !== ownerId) return null;
    await forgetPhotoPick();
    const result = await ImagePicker.getPendingResultAsync();
    if (!result || !("canceled" in result)) return null;
    const picked = read(result);
    return picked.kind === "photo" ? { photo: picked.photo, source: mark.source } : null;
  } catch {
    return null;
  }
}

// --- Making it small ---------------------------------------------------------------

/** Deletes a copy the picker or the shrinking made. Never a file outside the app's cache. */
export function dropTemporary(uri: string): void {
  const cache = FileSystem.cacheDirectory;
  if (cache && uri.startsWith(cache)) deletePhotoFile(uri);
}

/**
 * A JPEG of about 300 KB, the right way up. The picture is decoded once and
 * every try is made from it, to spare a phone with little memory.
 */
export async function shrinkPhoto(photo: ChosenPhoto): Promise<ShrinkResult> {
  if (tooBigToOpen(photo)) return "too_large";
  return makeSmallPhoto(async () => {
    const full = await ImageManipulator.manipulate(photo.uri).renderAsync();
    return {
      width: full.width,
      height: full.height,
      save: async ({ width, height, compress }) => {
        const resized = await ImageManipulator.manipulate(full)
          .resize({ width, height })
          .renderAsync()
          .catch(() => {
            throw new NoMemoryForCopy();
          });
        try {
          const saved = await resized.saveAsync({ compress, format: SaveFormat.JPEG });
          const info = await FileSystem.getInfoAsync(saved.uri);
          return { uri: saved.uri, bytes: info.exists ? info.size : 0 };
        } finally {
          resized.release();
        }
      },
      close: () => full.release(),
    };
  }, dropTemporary);
}

// --- Keeping it until it is sent ---------------------------------------------------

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
    for (const name of await FileSystem.readDirectoryAsync(dir)) {
      const uri = `${dir}${name}`;
      if (!keep.includes(uri) && !madeNow.has(uri)) deletePhotoFile(uri);
    }
  })().catch(() => undefined); // no folder yet
}

/** At start and at sign-out: photos the camera, gallery or shrinking left in the app's cache. */
export function removeTemporaryPhotos(): Promise<void> {
  return clearTemporaryPhotos({
    cache: FileSystem.cacheDirectory,
    waiting: async () => photoStillComing(await AsyncStorage.getItem(PICK_KEY), Date.now()),
    list: (dir) => FileSystem.readDirectoryAsync(dir),
    remove: deletePhotoFile,
  }).catch(() => undefined);
}

// --- Sending and loading -----------------------------------------------------------

const messagesUrl = (tripId: number): string =>
  `${API_BASE_URL.replace(/\/+$/, "")}/api/trips/${tripId}/messages`;

/** Where the picture of a message in the chat is. It needs the access token. */
export const photoUrl = (tripId: number, messageId: number): string =>
  `${messagesUrl(tripId)}/${messageId}/photo`;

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
  const url = `${messagesUrl(tripId)}/photo?clientMessageId=${encodeURIComponent(photo.clientMessageId)}`;
  let task: FileSystem.UploadTask | null = null;
  const message = await uploadPhoto({
    getToken: getAccessToken,
    replaceToken: replaceAccessToken,
    ownsToken: (token) => jwtSubject(token) === ownerId,
    upload: async (token) => {
      task = FileSystem.createUploadTask(url, photo.fileUri, {
        httpMethod: "POST",
        uploadType: FileSystem.FileSystemUploadType.BINARY_CONTENT,
        sessionType: FileSystem.FileSystemSessionType.FOREGROUND,
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" },
      });
      return (await task.uploadAsync()) ?? null;
    },
    cancel: () => void task?.cancelAsync().catch(() => undefined),
  });
  return message as TripChatMessage;
}
