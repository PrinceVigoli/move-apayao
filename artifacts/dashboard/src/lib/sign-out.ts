/**
 * The dashboard sign-out order (final review D-I1). While `POST /auth/logout`
 * is in flight the Shell's polls (SOS every 10 s, live drivers, applications)
 * must not refresh the session or refill the cache:
 *  1. block token refresh (getAccessToken returns null, a refresh in flight
 *     is not kept) and drop the in-memory access token;
 *  2. cancel every query and poll, then clear the cache;
 *  3. drop the user, which unmounts the Shell and with it the SOS feed;
 *  4. only then tell the server, which revokes the cookie's whole rotation
 *     family (a refresh that raced step 1 is revoked too).
 * The block is lifted by the next sign-in.
 */
export interface SignOutSteps {
  blockRefresh: () => void
  cancelQueries: () => Promise<void>
  clearCache: () => void
  dropUser: () => void
  logout: () => Promise<void>
}

export async function runSignOut(steps: SignOutSteps): Promise<void> {
  steps.blockRefresh()
  try {
    await steps.cancelQueries()
  } catch {
    // A cancelled query rejecting must never stop the sign-out.
  }
  steps.clearCache()
  steps.dropUser()
  await steps.logout()
}
