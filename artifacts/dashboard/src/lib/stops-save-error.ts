import { maybeSaved } from "./request-error"

export interface StopsSaveError {
  title: string
  text: string
}

/**
 * What both stops editors say after a save that did not work. `reason` is why
 * the server said no. Without a status no answer came: saving again is safe,
 * the server refuses it when the first save has worked. Loading the page again
 * would throw away what was typed.
 */
export function stopsSaveError(error: unknown, reason: string): StopsSaveError {
  const answered = typeof (error as { status?: unknown } | null | undefined)?.status === "number"
  return {
    title: maybeSaved(error) ? "It is not sure that the stops were saved" : "The stops were not saved",
    text: answered ? reason : "The server did not answer. What you typed is still here: check your connection and save again. If the page then says that the stops were changed, that was probably your first save.",
  }
}
