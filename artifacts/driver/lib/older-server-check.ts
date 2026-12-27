/**
 * Drivers never answer a check before their shift (owner decision
 * 2026-12-23), and the server no longer asks for one. An older server may
 * still refuse an action with 409 SHIFT_CHECK_REQUIRED: the app then shows a
 * plain message (offlineAwareErrorMessage) and opens no other screen, so the
 * driver is never stuck.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export const OLDER_SERVER_CHECK_CODE = "SHIFT_CHECK_REQUIRED";

export const OLDER_SERVER_CHECK_MESSAGE =
  "The MOVE server needs an update before this works. Please contact the MOVE Apayao office.";

/** A generated-client ApiError carrying an older server's 409 SHIFT_CHECK_REQUIRED. */
export function isOlderServerCheckError(err: unknown): boolean {
  const e = err as { status?: unknown; data?: { code?: unknown } | null } | null;
  return e?.status === 409 && e?.data?.code === OLDER_SERVER_CHECK_CODE;
}
