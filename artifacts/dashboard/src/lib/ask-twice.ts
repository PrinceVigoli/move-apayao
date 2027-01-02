import { limited } from "@workspace/api-client-react"

/** No answer came, or the server was not well. A refusal stays the same however often it is asked. */
function canHelpToAskAgain(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status !== "number" || status >= 500
}

/**
 * One lost answer is asked for again at once, so that it does not make a page
 * "not up to date". Not with `retry`: in a tab that nobody looks at, React Query
 * waits with it until somebody does.
 */
export async function askTwice<T>(
  question: (signal: AbortSignal) => Promise<T>,
  limitMs: number,
  signal?: AbortSignal,
): Promise<T> {
  const ask = () => limited(question, limitMs, signal)
  try {
    return await ask()
  } catch (error) {
    if (signal?.aborted || !canHelpToAskAgain(error)) throw error
    return ask()
  }
}
