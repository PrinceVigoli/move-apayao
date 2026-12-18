import { profileChanged, shouldClearQueryCache } from "./admin-access"
import type { AdminUser } from "./session"

/**
 * One in-session re-read of the signed-in account (`GET /auth/profile`). The
 * cached user decides the nav and the route guard, and it is otherwise read
 * only at page load, so a superadmin's wellness grant or revoke (or a role or
 * town change) would not reach an open tab until a reload. The auth context
 * runs this when the tab comes back into view, throttled by
 * `shouldRecheckProfile`.
 *
 * Order and guards:
 *  - nothing happens without a session;
 *  - if the session is gone once the request returns (a failed refresh
 *    clears it before the 401 arrives, or another tab signed out), this tab
 *    signs out too, through the same idempotent order, so it never keeps
 *    showing the dashboard with a dead session and never re-applies the user;
 *  - if another account is stored once the request returns (a sign-in in
 *    another tab), nothing is applied, so that sign-in is never overwritten;
 *  - a transient or offline error (`undefined`) keeps everything as is;
 *  - an ended session or lost dashboard access (`null`) signs out through
 *    the normal sign-out order (lib/sign-out.ts);
 *  - an unchanged profile is not re-stored, so nothing re-renders;
 *  - a changed scope (account, role, town, wellness access) clears the query
 *    cache before the new user is applied (`shouldClearQueryCache`).
 */
export interface ProfileRecheckSteps {
  hasSession: () => boolean
  getStoredUser: () => AdminUser | null
  /** A user, `null` when the session or dashboard access is gone, `undefined` on a transient error. */
  fetchCurrentUser: () => Promise<AdminUser | null | undefined>
  signOut: () => Promise<void>
  clearCache: () => void
  /** Store and show the re-read user. */
  applyUser: (user: AdminUser) => void
}

export type ProfileRecheckOutcome = "no-session" | "stale" | "kept" | "signed-out" | "unchanged" | "updated"

export async function runProfileRecheck(steps: ProfileRecheckSteps): Promise<ProfileRecheckOutcome> {
  if (!steps.hasSession()) return "no-session"
  const cached = steps.getStoredUser()
  if (!cached) return "no-session"
  const current = await steps.fetchCurrentUser()
  if (!steps.hasSession()) {
    await steps.signOut()
    return "signed-out"
  }
  if (steps.getStoredUser()?.id !== cached.id) return "stale"
  if (current === undefined) return "kept"
  if (current === null) {
    await steps.signOut()
    return "signed-out"
  }
  if (!profileChanged(cached, current)) return "unchanged"
  if (shouldClearQueryCache(cached, current)) steps.clearCache()
  steps.applyUser(current)
  return "updated"
}
