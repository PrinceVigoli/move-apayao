import type { Query, QueryClient } from "@tanstack/react-query"

const PAUSE_MS = 10_000
const LONGEST_PAUSE_MS = 5 * 60_000

/**
 * No answer, or one that says the server is not well. A refusal (403, 404)
 * stays the same however often a page asks.
 */
function serverWasAway(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return typeof status !== "number" || status === 429 || status >= 500
}

/**
 * What a page shows as "could not be loaded" because the server was away. Not
 * the readings that are noted on the server (wellness, earnings, chats): those
 * happen only when somebody asks for them.
 */
function failedWhileAway({ state, observers }: Query): boolean {
  return (
    state.status === "error" &&
    state.fetchStatus === "idle" &&
    serverWasAway(state.error) &&
    observers.every((observer) => observer.options.refetchOnReconnect !== false)
  )
}

export interface ServerWatch {
  /** Asks the server now, and while it gives no answer again every 10 seconds. */
  check: () => Promise<void>
  stop: () => void
}

/**
 * Makes the pages work again by themselves when the server is back. A page
 * that could not be loaded keeps saying so until the server has answered to
 * something small, the signed-in account. Then it is read again.
 */
export function watchServer(
  client: QueryClient,
  steps: {
    /** Reads the signed-in account again. False when no answer came. */
    readAccount: () => Promise<boolean>
    /** The server answered a page with "not signed in". */
    refused: () => void
  },
): ServerWatch {
  const failed = { type: "active", predicate: failedWhileAway } as const
  /**
   * How often a list was read again though the server had answered. One that
   * keeps failing is asked for less and less.
   */
  const tries = new WeakMap<Query, number>()
  let timer: ReturnType<typeof setTimeout> | undefined
  let due = Infinity
  let checking: Promise<void> | undefined
  let stopped = false

  function checkIn(ms: number) {
    if (stopped || Date.now() + ms >= due) return
    clearTimeout(timer)
    due = Date.now() + ms
    timer = setTimeout(() => {
      due = Infinity
      void check()
    }, ms)
  }

  async function ask() {
    clearTimeout(timer)
    due = Infinity
    if (!(await steps.readAccount())) return checkIn(PAUSE_MS)
    for (const query of client.getQueryCache().findAll(failed)) tries.set(query, (tries.get(query) ?? 0) + 1)
    void client.refetchQueries(failed)
  }

  function check() {
    checking ??= ask().finally(() => {
      checking = undefined
    })
    return checking
  }

  const unsubscribe = client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return
    const { action, query } = event
    if (action.type === "success") tries.delete(query)
    if (action.type !== "failed" && action.type !== "error") return
    if ((action.error as { status?: unknown } | null)?.status === 401) steps.refused()
    if (action.type === "error" && failedWhileAway(query)) {
      checkIn(Math.min(PAUSE_MS * 2 ** (tries.get(query) ?? 0), LONGEST_PAUSE_MS))
    }
  })

  return {
    check,
    stop: () => {
      stopped = true
      clearTimeout(timer)
      unsubscribe()
    },
  }
}
