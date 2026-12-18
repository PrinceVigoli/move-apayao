import { useRef } from "react";
import { nextArmedAt, nextSessionLatch, sessionData, type QuerySnapshot } from "@/lib/session-latch";

/**
 * A query's data once it has been fetched successfully this app session, and
 * the last good data after that even if a refetch fails. Undefined before then
 * and after the query is disabled. After a re-enable (for example going
 * offline then online) only data fetched since the re-enable counts. See
 * lib/session-latch.ts.
 */
export function useSessionData<T>(query: QuerySnapshot<T>, enabled: boolean): T | undefined {
  const latched = useRef(false);
  const arm = useRef<{ enabled: boolean; armedAt: number } | null>(null);
  // Idempotent for the same inputs, so updating the refs in render is safe.
  const armedAt = nextArmedAt(arm.current, enabled, Date.now());
  arm.current = { enabled, armedAt };
  latched.current = nextSessionLatch(latched.current, query, enabled, armedAt);
  return sessionData(latched.current, query);
}
