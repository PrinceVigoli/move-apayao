import { useState } from "react"

/**
 * What went wrong last with a question that has no answer yet, also while it is
 * asked again: React Query forgets the reason at every new try, and "The server
 * has a problem" would turn into "Check your connection" for some seconds.
 */
export function useLastError(error: unknown): unknown {
  const [last, setLast] = useState(error)
  if (error && error !== last) setLast(error)
  return error ?? last
}
