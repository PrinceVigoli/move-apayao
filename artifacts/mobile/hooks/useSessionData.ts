import { useRef } from "react";
import { nextSessionLatch, sessionData, type QuerySnapshot } from "@/lib/session-latch";

/**
 * A query's data once it has been fetched successfully this app session, and
 * the last good data after that even if a refetch fails. Undefined before then
 * and after the query is disabled. See lib/session-latch.ts.
 */
export function useSessionData<T>(query: QuerySnapshot<T>, enabled: boolean): T | undefined {
  const latched = useRef(false);
  // Idempotent for the same inputs, so updating the ref in render is safe.
  latched.current = nextSessionLatch(latched.current, query, enabled);
  return sessionData(latched.current, query);
}
