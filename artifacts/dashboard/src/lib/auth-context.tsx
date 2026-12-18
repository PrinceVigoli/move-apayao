import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { getProfile, setAuthTokenGetter, setBaseUrl } from "@workspace/api-client-react"
import { isDashboardRole, profileErrorEndsSession, shouldClearQueryCache } from "./admin-access"
import { runSignOut } from "./sign-out"
import {
  blockRefreshForSignOut,
  getAccessToken,
  getStoredUser,
  hasSession,
  signIn as apiSignIn,
  signOut as apiSignOut,
  storeUser,
  type AdminUser,
} from "./session"

/**
 * The cached user is only a hint. The role and municipality that decide the
 * nav and the route guard come from the server's `GET /auth/profile`, so a
 * role changed since the last sign-in (or a cache from an older dashboard
 * without `municipality`) is corrected on load. Returns null when the account
 * no longer has dashboard access or the session is gone (401/404).
 */
async function fetchCurrentUser(): Promise<AdminUser | null | undefined> {
  try {
    const { user } = await getProfile()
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
  const [isAuthenticated, setIsAuthenticated] = useState(false)
  const [isLoading, setIsLoading] = useState(true)

  useEffect(() => {
    // Every generated API hook pulls its token from here; the getter
    // refreshes on demand so callers never handle expiry.
    setBaseUrl(import.meta.env.VITE_API_URL || null)
    setAuthTokenGetter(() => getAccessToken())

    let cancelled = false
    ;(async () => {
      if (hasSession()) {
        const cached = getStoredUser()
        const token = await getAccessToken()
        const current = token ? await fetchCurrentUser() : null
        if (cancelled) return
        if (!token || current === null) {
          if (token) await apiSignOut()
          if (cancelled) return
          queryClient.clear()
          setUser(null)
          setIsAuthenticated(false)
        } else {
          if (current) {
            if (shouldClearQueryCache(cached, current)) queryClient.clear()
            storeUser(current)
            setUser(current)
          }
          setIsAuthenticated(true)
        }
      }
      if (!cancelled) setIsLoading(false)
    })()

    return () => {
      cancelled = true
      setAuthTokenGetter(null)
      setBaseUrl(null)
    }
  }, [queryClient])

  async function signIn(identifier: string, password: string) {
    const { user: next, error } = await apiSignIn(identifier, password)
    if (next) {
      // Before the login page navigates: nothing cached for a previous
      // account may render for this one.
      if (shouldClearQueryCache(null, next)) queryClient.clear()
      setUser(next)
      setIsAuthenticated(true)
    }
    return { error }
  }

  async function signOut() {
    // Final review D-I1: block refresh, stop every poll and clear the cache
    // BEFORE the logout request, so nothing re-mints a session or refills
    // the cache of a signed-out tab (order in lib/sign-out.ts). Dropping the
    // user unmounts the Shell, which stops the SOS feed's polling.
    await runSignOut({
      blockRefresh: blockRefreshForSignOut,
      cancelQueries: () => queryClient.cancelQueries(),
      clearCache: () => queryClient.clear(),
      dropUser: () => {
        setUser(null)
        setIsAuthenticated(false)
      },
      logout: apiSignOut,
    })
  }

  return (
    <AuthContext.Provider value={{ user, isAuthenticated, isLoading, signIn, signOut }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error("useAuth must be used within AuthProvider")
  return ctx
}
