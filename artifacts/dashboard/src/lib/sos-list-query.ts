/**
 * How the list of open SOS is asked for. Every reader uses these options, also
 * one that only looks at the answers of the bar (components/attention.tsx).
 * React Query asks again with the options that were set last: a single reader
 * with other ones would bring back the waiting that they take away.
 */
import { getListActiveSosQueryKey, limited, listActiveSos } from "@workspace/api-client-react"

/** A question that hangs is given up, so that the next one is asked: else the list stood still for minutes. */
const ANSWER_LIMIT_MS = 15_000

/** No answer came, or the server was not well. A refusal stays the same however often it is asked. */
function canHelpToAskAgain(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status !== "number" || status >= 500
}

/**
 * One lost answer is asked for again at once. Not with `retry`: in a tab that
 * nobody looks at, React Query waits with it until somebody does.
 */
async function askForSos({ signal }: { signal: AbortSignal }) {
  const ask = () => limited((s) => listActiveSos({ signal: s }), ANSWER_LIMIT_MS, signal)
  try {
    return await ask()
  } catch (error) {
    if (signal.aborted || !canHelpToAskAgain(error)) throw error
    return ask()
  }
}

export const SOS_LIST_QUERY = {
  queryKey: getListActiveSosQueryKey(),
  queryFn: askForSos,
  retry: false,
  // Asked also when the browser thinks that there is no internet: it can be
  // wrong, and without an answer the warning comes all the same.
  networkMode: "always",
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const
