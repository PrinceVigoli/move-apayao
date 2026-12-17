import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { getProfile, setAuthTokenGetter, setBaseUrl } from "@workspace/api-client-react"
import { isDashboardRole } from "./admin-access"
import {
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
 * no longer has dashboard access.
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
    }
  } catch {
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
        const token = await getAccessToken()
        const current = token ? await fetchCurrentUser() : null
        if (cancelled) return
        if (!token || current === null) {
          if (token) await apiSignOut()
          if (cancelled) return
          setUser(null)
          setIsAuthenticated(false)
        } else {
          if (current) {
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
  }, [])

  async function signIn(identifier: string, password: string) {
    const { user, error } = await apiSignIn(identifier, password)
    if (user) {
      setUser(user)
      setIsAuthenticated(true)
    }
    return { error }
  }

  async function signOut() {
    await apiSignOut()
    setUser(null)
    setIsAuthenticated(false)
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
