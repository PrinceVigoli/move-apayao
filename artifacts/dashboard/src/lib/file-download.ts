/**
 * Authenticated binary download, shared by the Reports page and the admin
 * driver trip export. The caller supplies the bearer token source and the
 * wording of a failure, so this stays free of the session module and can be
 * unit tested. The server's filename (Content-Disposition) wins over the
 * fallback; a JSON error body is handed to `errorMessage` along with the
 * status.
 */
import { filenameFromDisposition } from "./reports"

export class DownloadError extends Error {}

export interface DownloadOptions {
  url: string
  fallbackFilename: string
  /** The text for a failure: `status` is null when the server could not be reached. */
  errorMessage: (status: number | null, body: unknown) => string
  getToken: () => Promise<string | null>
  /** Injected in tests; defaults to the global fetch. */
  fetchFn?: typeof fetch
}

let onTheWay = 0
/** True while somebody waits for a file. */
export const isDownloading = () => onTheWay > 0

export async function downloadFile(options: DownloadOptions): Promise<{ blob: Blob; filename: string }> {
  onTheWay++
  try {
    return await fetchFile(options)
  } finally {
    onTheWay--
  }
}

async function fetchFile(options: DownloadOptions): Promise<{ blob: Blob; filename: string }> {
  const { url, fallbackFilename, errorMessage, getToken } = options
  const doFetch = options.fetchFn ?? fetch
  let response: Response
  try {
    const token = await getToken()
    response = await doFetch(url, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      credentials: "include",
    })
  } catch {
    throw new DownloadError(errorMessage(null, null))
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new DownloadError(errorMessage(response.status, body))
  }
  const blob = await response.blob().catch(() => {
    throw new DownloadError(errorMessage(null, null))
  })
  return { blob, filename: filenameFromDisposition(response.headers.get("Content-Disposition"), fallbackFilename) }
}

/** Saves a blob through a temporary link; the object URL is released straight away. */
export function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}
