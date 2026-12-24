import AsyncStorage from "@react-native-async-storage/async-storage";
import * as FileSystem from "expo-file-system/legacy";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { shrinkToFit } from "@/lib/chat-photo-core";

/**
 * Taking, choosing and shrinking a chat photo (C-trike build only). Waiting
 * photos and the upload are in lib/chat-photo-files.ts, the rules in
 * lib/chat-photo-core.ts.
 */

export type PhotoSource = "camera" | "gallery";

export type PickedPhoto =
  | { kind: "photo"; uri: string }
  | { kind: "cancelled" }
  /** The driver did not let MOVE use the camera. */
  | { kind: "denied" }
  | { kind: "failed" };

const OPTIONS: ImagePicker.ImagePickerOptions = { mediaTypes: ["images"], quality: 1, exif: false };

/**
 * Which chat the camera or gallery was opened from. Android may close the app
 * meanwhile on a phone with little memory; the photo then comes back after a
 * restart, and must not land in another trip's or another driver's chat.
 */
const PICK_KEY = "moveapayao.chatPhotoPick";
interface PickMark {
  tripId: number;
  ownerId: string;
  source: PhotoSource;
}

const forgetPick = () => AsyncStorage.removeItem(PICK_KEY).catch(() => undefined);

function read(result: ImagePicker.ImagePickerResult): PickedPhoto {
  const uri = result.canceled ? undefined : result.assets[0]?.uri;
  return uri ? { kind: "photo", uri } : { kind: "cancelled" };
}

/** Opens the camera or the phone's photo picker. The picker needs no permission. */
export async function pickPhoto(mark: PickMark): Promise<PickedPhoto> {
  try {
    if (mark.source === "camera" && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
      return { kind: "denied" };
    }
    await AsyncStorage.setItem(PICK_KEY, JSON.stringify(mark)).catch(() => undefined);
    return read(
      mark.source === "camera"
        ? await ImagePicker.launchCameraAsync(OPTIONS)
        : await ImagePicker.launchImageLibraryAsync(OPTIONS),
    );
  } catch (error) {
    // Android 9 and older also asks for storage before the camera opens.
    const denied = (error as { code?: unknown } | null)?.code === "ERR_USER_REJECTED_PERMISSIONS";
    return { kind: denied ? "denied" : "failed" };
  } finally {
    await forgetPick();
  }
}

/** The photo of a camera or gallery that Android closed the app under, for this chat only. */
export async function photoFromBeforeRestart(
  tripId: number,
  ownerId: string,
): Promise<{ uri: string; source: PhotoSource } | null> {
  try {
    const mark = JSON.parse((await AsyncStorage.getItem(PICK_KEY)) ?? "null") as PickMark | null;
    if (!mark || mark.tripId !== tripId || mark.ownerId !== ownerId) return null;
    await forgetPick();
    const result = await ImagePicker.getPendingResultAsync();
    if (!result || !("canceled" in result)) return null;
    const picked = read(result);
    return picked.kind === "photo" ? { uri: picked.uri, source: mark.source } : null;
  } catch {
    return null;
  }
}

/** Deletes a copy the picker or the shrinking made. Never a file outside the app's cache. */
export function dropTemporary(uri: string | null): void {
  const cache = FileSystem.cacheDirectory;
  if (!uri || !cache || !uri.startsWith(cache)) return;
  void FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

/**
 * A JPEG of about 300 KB, the right way up. The picture is decoded once and
 * every try is made from it, to spare a phone with little memory.
 */
export async function shrinkPhoto(uri: string): Promise<{ uri: string } | "too_large" | "unreadable"> {
  try {
    const full = await ImageManipulator.manipulate(uri).renderAsync();
    try {
      const small = await shrinkToFit(
        full.width,
        full.height,
        async ({ width, height, compress }) => {
          const resized = await ImageManipulator.manipulate(full).resize({ width, height }).renderAsync();
          try {
            const saved = await resized.saveAsync({ compress, format: SaveFormat.JPEG });
            const info = await FileSystem.getInfoAsync(saved.uri);
            if (!info.exists) throw new Error("Not saved");
            return { uri: saved.uri, bytes: info.size };
          } finally {
            resized.release();
          }
        },
        dropTemporary,
      );
      return small === "too_large" ? small : { uri: small };
    } finally {
      full.release();
    }
  } catch {
    return "unreadable";
  }
}
