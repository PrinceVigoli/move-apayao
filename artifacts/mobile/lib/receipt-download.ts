import * as FileSystem from "expo-file-system/legacy";
import * as Sharing from "expo-sharing";
import { API_BASE_URL } from "@/lib/api-config";
import { isDeviceOffline, isOfflineFailure } from "@/lib/offline-errors";
import {
  RECEIPT_SHARE_UNAVAILABLE_MESSAGE,
  SHARE_FOLDER_TTL_MS,
  type ReceiptKind,
  receiptErrorMessage,
  receiptPdfFilename,
  receiptPdfUrl,
  shareFolderName,
  staleShareFolders,
} from "@/lib/receipt-view";
import { getAccessToken, hasSession } from "@/lib/session";

/** A failed PDF share, with the text to show the passenger. */
export class ReceiptShareError extends Error {}

/** Receipts live in their own cache folder so they can be cleared in one go. */
const RECEIPT_DIR_NAME = "move-receipts/";

function parseErrorBody(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function remove(uri: string): Promise<void> {
  await FileSystem.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
}

/**
 * Downloads the PDF receipt with the bearer token into the cache directory,
 * then opens the OS share sheet.
 *
 * The legacy `downloadAsync` is used on purpose: it reports the HTTP status
 * instead of throwing on a non-2xx answer, which the 429 and 409 messages
 * need. Each share gets its own folder; at the start only folders older than
 * the delay are swept, a failed download removes just its own folder, and
 * the shared file's folder is removed a couple of minutes after the share
 * sheet closes. Throws ReceiptShareError with the
 * message to show; resolves when the share sheet was opened.
 */
export async function downloadAndShareReceiptPdf(
  kind: ReceiptKind,
  id: number,
  number: string,
): Promise<void> {
  if (isDeviceOffline()) throw new ReceiptShareError(receiptErrorMessage("pdf", { offline: true }));
  const cacheDir = FileSystem.cacheDirectory;
  if (!API_BASE_URL || !cacheDir) throw new ReceiptShareError(receiptErrorMessage("pdf", {}));

  let token: string | null;
  try {
    token = await getAccessToken();
  } catch (e) {
    throw new ReceiptShareError(receiptErrorMessage("pdf", { offline: isOfflineFailure(e) }));
  }
  // No token but still signed in: the refresh got no answer.
  if (!token) throw new ReceiptShareError(receiptErrorMessage("pdf", hasSession() ? { offline: true } : { status: 401 }));

  // Each share gets its own folder, so no timer or sweep can delete a file
  // another share is still using. Sweep only folders older than the delay
  // (this also clears what a killed app left behind).
  const root = `${cacheDir}${RECEIPT_DIR_NAME}`;
  const now = Date.now();
  const dir = `${root}${shareFolderName(now, Math.random().toString(36).slice(2, 10))}/`;
  try {
    await FileSystem.makeDirectoryAsync(root, { intermediates: true });
    const names = await FileSystem.readDirectoryAsync(root).catch(() => [] as string[]);
    await Promise.all(staleShareFolders(names, now).map((name) => remove(`${root}${name}`)));
    await FileSystem.makeDirectoryAsync(dir, { intermediates: true });
  } catch {
    throw new ReceiptShareError(receiptErrorMessage("pdf", {}));
  }

  // Download under a temp name first: a failed answer must not leave a file
  // that looks like a receipt.
  const tempUri = `${dir}download.tmp`;
  const finalUri = `${dir}${receiptPdfFilename(number)}`;
  // Whatever happens below, this share's folder is removed on failure (the
  // temp file included, even when moveAsync throws).
  let keepFinal = false;
  try {
    let result: FileSystem.FileSystemDownloadResult;
    try {
      result = await FileSystem.downloadAsync(receiptPdfUrl(API_BASE_URL, kind, id), tempUri, {
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (e) {
      // downloadAsync rejects with its own text, not a fetch TypeError; with
      // no signal that is the offline case, anything else is a generic failure.
      throw new ReceiptShareError(
        receiptErrorMessage("pdf", { offline: isDeviceOffline() || isOfflineFailure(e) }),
      );
    }

    if (result.status < 200 || result.status >= 300) {
      const text = await FileSystem.readAsStringAsync(result.uri).catch(() => null);
      throw new ReceiptShareError(
        receiptErrorMessage("pdf", { status: result.status, body: parseErrorBody(text) }),
      );
    }

    try {
      await FileSystem.moveAsync({ from: result.uri, to: finalUri });
    } catch {
      throw new ReceiptShareError(receiptErrorMessage("pdf", {}));
    }

    if (!(await Sharing.isAvailableAsync())) {
      throw new ReceiptShareError(RECEIPT_SHARE_UNAVAILABLE_MESSAGE);
    }
    keepFinal = true;
    await Sharing.shareAsync(finalUri, {
      mimeType: "application/pdf",
      dialogTitle: "Trip receipt",
      UTI: "com.adobe.pdf",
    });
  } finally {
    if (!keepFinal) await remove(dir);
    else setTimeout(() => void remove(dir), SHARE_FOLDER_TTL_MS);
  }
}
