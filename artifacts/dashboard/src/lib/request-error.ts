import { limited } from "@workspace/api-client-react"

/** A change without an answer is given up after this time (`limited`), so that the button works again. */
export const GIVE_UP_MS = 20_000

/**
 * The `mutationFn` of a change that is given up after that time. For every
 * window that stays open until there is an answer: it covers the red SOS bar.
 */
export function givesUp<Args, Answer>(send: (args: Args, options: { signal: AbortSignal }) => Promise<Answer>) {
  return (args: Args): Promise<Answer> => limited((signal) => send(args, { signal }), GIVE_UP_MS)
}

/** What the server says about a fault that it did not expect: no help for the person who reads it. */
const UNEXPECTED = "Internal server error"

/**
 * A change that failed may be saved all the same: no answer came at all, or
 * the server broke down in the middle of it.
 */
export function maybeSaved(error: unknown): boolean {
  const { status } = (error ?? {}) as { status?: unknown }
  return typeof status !== "number" || status >= 500
}

/**
 * The headline over a change that did not work: `no` ("Could not change the
 * town") is only true when the server said no. Else `done` ("the town was
 * changed") is not sure, and the page behind may show it already.
 */
export function failedTitle(error: unknown, no: string, done: string): string {
  return maybeSaved(error) ? `It is not sure that ${done}` : no
}

/** What to do about a new thing whose answer got lost. Its window must keep what was typed. */
export const NEW_NOT_SURE = "Close this window and look in the list before you press again. What you typed stays."

/** On the button for a new one meanwhile. */
export const READING_AGAIN = "Reading the list again…"

/**
 * An answer got lost while the list was from `listFrom` (its `dataUpdatedAt`).
 * It still is: it can't show whether the new one was saved. The time itself says
 * nothing, because the clock of a computer can be put back.
 */
export function isListFromBefore(listFrom: number | undefined, list: { dataUpdatedAt: number }): boolean {
  return listFrom !== undefined && list.dataUpdatedAt === listFrom
}

/**
 * Why a change did not work, for the person who pressed the button. The
 * server's own sentence wins. Without a status no answer came at all.
 */
export function requestErrorText(error: unknown): string {
  const { status, data } = (error ?? {}) as { status?: unknown; data?: { error?: unknown } | null }
  if (typeof data?.error === "string" && data.error && data.error !== UNEXPECTED) return data.error
  return typeof status === "number"
    ? "The server has a problem. Try again in a moment."
    : "The server did not answer. Check your connection and try again."
}
