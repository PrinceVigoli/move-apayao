/** A change without an answer is given up after this time (`limited`), so that the button works again. */
export const GIVE_UP_MS = 20_000

/**
 * Why a change did not work, for the person who pressed the button. The
 * server's own sentence wins, except the "Internal server error" of a fault
 * that it did not expect: such an answer has no code. Without a status no
 * answer came at all.
 */
export function requestErrorText(error: unknown): string {
  const { status, data } = (error ?? {}) as { status?: unknown; data?: { error?: unknown; code?: unknown } | null }
  const unexpected = typeof status === "number" && status >= 500 && !data?.code
  if (typeof data?.error === "string" && data.error && !unexpected) return data.error
  return typeof status === "number"
    ? "The server has a problem. Try again in a moment."
    : "The server did not answer. Check your connection and try again."
}
