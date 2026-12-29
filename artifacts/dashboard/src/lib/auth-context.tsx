import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { getProfile, limited, setAuthTokenGetter, setBaseUrl, setReadTimeout } from "@workspace/api-client-react"
import {
  isDashboardRole,
  profileChanged,
  profileErrorEndsSession,
  shouldClearQueryCache,
  shouldRecheckProfile,
} from "./admin-access"
import { runProfileRecheck } from "./profile-recheck"
import { watchServer, type ServerWatch } from "./server-watch"
import { runSignOut } from "./sign-out"
import {
  blockRefreshForSignOut,
  dropAccessToken,
  followOtherTab,
  getAccessToken,
  getStoredUser,
  hasSession,
  onSavedUserChange,
  signIn as apiSignIn,
  signOut as apiSignOut,
  storeUser,
  type AdminUser,
} from "./session"

/** The longest somebody waits for the account before the page opens with the saved one. */
const OPEN_ANYWAY_MS = 5_000
const PROFILE_LIMIT_MS = 15_000
/** For every other question of a page. React Query waits for an answer before it asks again. */
const READ_LIMIT_MS = 30_000
/** For a change. The ones that a window waits for are given up earlier (`givesUp`): it covers the SOS bar. */
const CHANGE_LIMIT_MS = 60_000

/**
 * The cached user is only a hint. The role and municipality that decide the
 * nav and the route guard come from the server's `GET /auth/profile`, so a
 * role changed since the last sign-in (or a cache from an older dashboard
 * without `municipality`) is corrected on load. Returns null when the account
 * no longer has dashboard access or the session is gone (401/404).
 */
async function fetchCurrentUser(): Promise<AdminUser | null | undefined> {
  const ask = () => limited((signal) => getProfile({ signal }), PROFILE_LIMIT_MS)
  try {
    const { user } = await ask().catch((error: unknown) => {
      if ((error as { status?: unknown } | null)?.status !== 401 || !hasSession()) throw error
      // The token in memory can be refused though the session goes on, for
      // example after the clock of the computer was changed. The renewal knows.
      dropAccessToken()
      return ask()
    })
    if (!isDashboardRole(user.role)) return null
    return {
      id: user.id,
      email: user.email,
      fullName: user.fullName ?? null,
      role: user.role,
      municipality: user.municipality ?? null,
      canViewWellness: user.canViewWellness === true,
    }
  } catch (error) {
    if (profileErrorEndsSession(error)) return null
    // Offline or a transient error: keep the cached user; every API call is
    // still checked by the server.
    return undefined
  }
}

interface AuthContextValue {
  user: AdminUser | null
  isAuthenticated: boolean
  isLoading: boolean
  signIn: (identifier: string, password: string) => Promise<{ error: string | null }>
  signOut: () => Promise<void>
}

const AuthContext = createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  // React Query keys are not per user. Since Part 14 two accounts on one
  // browser can have different scopes (province vs one town), so the cache is
  // dropped whenever the identity or scope changes (shouldClearQueryCache):
  // a municipal admin must never be shown a provincial admin's cached lists.
  const queryClient = useQueryClient()
  const [user, setUser] = useState<AdminUser | null>(() => getStoredUser())
  const [isLoading, setIsLoading] = useState(true)
  /** `user`, for the code that runs between two renders. */
  const shownUser = useRef(user)
  // When the profile was last read (load, sign-in or a re-check); see
  // recheckProfile below.
  const lastProfileReadAt = useRef(0)
  const server = useRef<ServerWatch | null>(null)

  const show = useCallback((next: AdminUser | null) => {
    if (shouldClearQueryCache(shownUser.current, next)) queryClient.clear()
    shownUser.current = next
    setUser(next)
  }, [queryClient])

  async function signIn(identifier: string, password: string) {
    const { user: next, error } = await apiSignIn(identifier, password)
    if (next) {
      lastProfileReadAt.current = Date.now()
      // Before the login page navigates: `show` drops what is cached for a
      // previous account.
      show(next)
    }
    return { error }
  }

  const signOut = useCallback(async () => {
    // Final review D-I1: block refresh, stop every poll and clear the cache
    // BEFORE the logout request, so nothing re-mints a session or refills
    // the cache of a signed-out tab (order in lib/sign-out.ts). Dropping the
    // user unmounts the Shell, which stops the SOS feed's polling.
    await runSignOut({
      blockRefresh: blockRefreshForSignOut,
      cancelQueries: () => queryClient.cancelQueries(),
      clearCache: () => queryClient.clear(),
      dropUser: () => show(null),
      logout: apiSignOut,
    })
  }, [queryClient, show])

  // The saved user is the truth for all tabs. This one can be behind: the
  // session ended, or another tab signed out, signed in as somebody else, or
  // was the first to read a change of role, town or wellness access.
  const showSavedUser = useCallback(() => {
    const saved = getStoredUser()
    if (profileChanged(shownUser.current, saved)) show(saved)
  }, [show])

  /** Reads the signed-in account again. False when the server gave no answer. */
  const readAccount = useCallback(async () => {
    // A tab on the sign-in page has no say over a session that another tab began.
    if (!shownUser.current) return true
    lastProfileReadAt.current = Date.now()
    const outcome = await runProfileRecheck({
      hasSession,
      getStoredUser,
      fetchCurrentUser,
      signOut,
      clearCache: () => queryClient.clear(),
      applyUser: (next) => {
        storeUser(next)
        show(next)
      },
    })
    showSavedUser()
    return outcome !== "kept"
  }, [queryClient, show, showSavedUser, signOut])

  useEffect(() => {
    // Every generated API hook pulls its token from here; the getter
    // refreshes on demand so callers never handle expiry.
    setBaseUrl(import.meta.env.VITE_API_URL || null)
    setReadTimeout(READ_LIMIT_MS, { background: false, changes: CHANGE_LIMIT_MS })
    setAuthTokenGetter(() => getAccessToken())
    const unfollow = onSavedUserChange(showSavedUser)
    window.addEventListener("storage", followOtherTab)
    const watch = watchServer(queryClient, { readAccount, refused: dropAccessToken })
    server.current = watch

    // While the server is away the page opens with the saved user: the SOS bar
    // must be there and say that it can't check. The watch corrects the user as
    // soon as the server answers.
    const open = () => setIsLoading(false)
    const openAnyway = setTimeout(open, OPEN_ANYWAY_MS)
    void watch.check().finally(open)

    return () => {
      clearTimeout(openAnyway)
      watch.stop()
      window.removeEventListener("storage", followOtherTab)
      unfollow()
      setAuthTokenGetter(null)
      setBaseUrl(null)
      setReadTimeout(null)
    }
  }, [queryClient, readAccount, showSavedUser])

  // The load reads the profile once; without a re-check a superadmin's
  // wellness grant or revoke (or a role or town change) would reach this tab's
  // nav and route guard only after a reload. Re-read it when the tab comes
  // back into view, at most once a minute. The server still checks every
  // request either way.
  const recheckProfile = useCallback(() => {
    const now = Date.now()
    if (!shouldRecheckProfile(lastProfileReadAt.current, now)) return
    void server.current?.check()
  }, [])

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") recheckProfile()
    }
    window.addEventListener("focus", onVisible)
    document.addEventListener("visibilitychange", onVisible)
    return () => {
      window.removeEventListener("focus", onVisible)
      document.removeEventListener("visibilitychange", onVisible)
    }
  }, [recheckProfile])

  return (
    <AuthContext.Provider value={{ user, isAuthenticated: !isLoading && user !== null, isLoading, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used within AuthProvider")
  return ctx
}
