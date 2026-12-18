import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { API_BASE_URL } from "@/lib/api-config";
import { appHeaders } from "@/lib/app-variant";
import { isDeviceOffline, isOfflineFailure } from "@/lib/offline-errors";
import { getAccessToken } from "@/lib/session";
import {
  EXPORT_SHARE_UNAVAILABLE_MESSAGE,
  type ExportFormat,
  exportErrorMessage,
  exportFilenameFromDisposition,
  exportUrl,
  fallbackExportFilename,
  headerValue,
  mimeTypeFor,
  parseErrorBody,
} from "@/lib/trip-export";
import { SHARE_FOLDER_TTL_MS, shareFolderName, staleShareFolders } from "@/lib/share-folders";

/** A failed export, with the text to show the driver. */
export class TripExportError extends Error {}

/** Exports live in their own cache folder so they can be cleared in one go. */
const EXPORT_DIR_NAME = "move-trip-exports/";

async function remove(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

/**
 * Downloads the driver's trip history with the bearer token and the app
 * header, into the cache directory, then opens the OS share sheet.
 *
 * The legacy `downloadAsync` is used on purpose: it reports the HTTP status
 * instead of throwing on a non-2xx answer, which the 429 and 400 messages
 * need. Each export gets its own folder, so a second export of the same
 * period never deletes a file a share target is still reading; only folders
 * older than the delay are swept at the start, a failed download removes
 * just its own folder, and the shared file's folder is removed a couple of
 * minutes after the share sheet closes. Throws TripExportError with the
 * message to show; resolves when the share sheet was opened.
 */
export async function downloadAndShareTripExport(
  from: string,
  to: string,
  format: ExportFormat,
): Promise<void> {
  if (isDeviceOffline()) throw new TripExportError(exportErrorMessage({ offline: true }));
  const cacheDir = FileSystem.cacheDirectory;
  if (!API_BASE_URL || !cacheDir) throw new TripExportError(exportErrorMessage({}));

  let token: string | null;
  try {
    token = await getAccessToken();
  } catch (e) {
    throw new TripExportError(exportErrorMessage({ offline: isOfflineFailure(e) }));
  }
  if (!token) throw new TripExportError(exportErrorMessage({ status: 401 }));

  // Each share gets its own folder, so no timer or sweep can delete a file
  // another share is still using. Sweep only folders older than the delay
  // (this also clears what a killed app left behind).
  const root = `${cacheDir}${EXPORT_DIR_NAME}`;
  const now = Date.now();
  const dir = `${root}${shareFolderName(now, Math.random().toString(36).slice(2, 10))}/`;
  try {
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
    const names = await FileSystem.readDirectoryAsync(root).catch(() => [] as string[]);
    await Promise.all(staleShareFolders(names, now).map((name) => remove(`${root}${name}`)));
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  } catch {
    throw new TripExportError(exportErrorMessage({}));
  }

  // Download under a temp name first: a failed answer must not leave a file
  // that looks like a trip history, and the server's own name is applied after.
  const tempUri = `${dir}download.tmp`;
  // Whatever happens below, this share's folder is removed on failure (the
  // temp file included, even when moveAsync throws).
  let keepFinal = false;
  try {
    let result: FileSystem.FileSystemDownloadResult;
    try {
      result = await FileSystem.downloadAsync(exportUrl(API_BASE_URL, from, to, format), tempUri, {
        headers: { ...appHeaders(), Authorization: `Bearer ${token}` },
      });
    } catch (e) {
      // downloadAsync rejects with its own text, not a fetch TypeError; with no
      // signal that is the offline case, anything else is a generic failure.
      throw new TripExportError(exportErrorMessage({ offline: isDeviceOffline() || isOfflineFailure(e) }));
    }

    if (result.status < 200 || result.status >= 300) {
      const text = await FileSystem.readAsStringAsync(result.uri).catch(() => null);
      throw new TripExportError(exportErrorMessage({ status: result.status, body: parseErrorBody(text) }));
    }

    const filename = exportFilenameFromDisposition(
      headerValue(result.headers, "Content-Disposition"),
      fallbackExportFilename(from, to, format),
    );
    const finalUri = `${dir}${filename}`;
    try {
      await FileSystem.moveAsync({ from: result.uri, to: finalUri });
    } catch {
      throw new TripExportError(exportErrorMessage({}));
    }

    if (!(await Sharing.isAvailableAsync())) {
      throw new TripExportError(EXPORT_SHARE_UNAVAILABLE_MESSAGE);
    }
    keepFinal = true;
    await Sharing.shareAsync(finalUri, {
      mimeType: mimeTypeFor(format),
      dialogTitle: "Trip history",
      UTI: format === "pdf" ? "com.adobe.pdf" : "org.openxmlformats.spreadsheetml.sheet",
    });
  } finally {
    if (!keepFinal) await remove(dir);
    else setTimeout(() => void remove(dir), SHARE_FOLDER_TTL_MS);
  }
}
