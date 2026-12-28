import { maybeSaved } from "./request-error"

export interface StopsSaveError {
  title: string
  text: string
}

/**
 * What both stops editors say after a save that did not work. `reason` is why
 * the server said no. Without a status no answer came.
 */
export function stopsSaveError(error: unknown, reason: string): StopsSaveError {
  const answered = typeof (error as { status?: unknown } | null | undefined)?.status === "number"
  return {
    title: maybeSaved(error) ? "It is not sure that the stops were saved" : "The stops were not saved",
    text: answered ? reason : "The server did not answer. Load this page again to see the stops as they are now.",
  }
}
