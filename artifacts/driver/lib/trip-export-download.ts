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

/** A failed export, with the text to show the driver. */
export class TripExportError extends Error {}

/**
 * Downloads the driver's trip history with the bearer token and the app
 * header, into the cache directory, then opens the OS share sheet.
 *
 * The legacy `downloadAsync` is used on purpose: it reports the HTTP status
 * instead of throwing on a non-2xx answer, which the 429 and 400 messages
 * need. Throws TripExportError with the message to show; resolves when the
 * share sheet was opened.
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

  // Download under a temp name first: a failed answer must not leave a file
  // that looks like a trip history, and the server's own name is applied after.
  const tempUri = `${cacheDir}move-trips-download-${Date.now()}.tmp`;
  let result: FileSystem.FileSystemDownloadResult;
  try {
    result = await FileSystem.downloadAsync(exportUrl(API_BASE_URL, from, to, format), tempUri, {
      headers: { ...appHeaders(), Authorization: `Bearer ${token}` },
    });
  } catch (e) {
    await FileSystem.deleteAsync(tempUri, { idempotent: true }).catch(() => undefined);
    // downloadAsync rejects with its own text, not a fetch TypeError; with no
    // signal that is the offline case, anything else is a generic failure.
    throw new TripExportError(exportErrorMessage({ offline: isDeviceOffline() || isOfflineFailure(e) }));
  }

  if (result.status < 200 || result.status >= 300) {
    const text = await FileSystem.readAsStringAsync(result.uri).catch(() => null);
    await FileSystem.deleteAsync(result.uri, { idempotent: true }).catch(() => undefined);
    throw new TripExportError(exportErrorMessage({ status: result.status, body: parseErrorBody(text) }));
  }

  const filename = exportFilenameFromDisposition(
    headerValue(result.headers, "Content-Disposition"),
    fallbackExportFilename(from, to, format),
  );
  const finalUri = `${cacheDir}${filename}`;
  try {
    await FileSystem.deleteAsync(finalUri, { idempotent: true });
    await FileSystem.moveAsync({ from: result.uri, to: finalUri });
  } catch {
    throw new TripExportError(exportErrorMessage({}));
  }

  if (!(await Sharing.isAvailableAsync())) {
    throw new TripExportError(EXPORT_SHARE_UNAVAILABLE_MESSAGE);
  }
  await Sharing.shareAsync(finalUri, {
    mimeType: mimeTypeFor(format),
    dialogTitle: "Trip history",
    UTI: format === "pdf" ? "com.adobe.pdf" : "org.openxmlformats.spreadsheetml.sheet",
  });
}
