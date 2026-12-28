/**
 * Session storage and token refresh for the admin dashboard.
 *
 * A short-lived access token lives only in memory. The staff refresh token is
 * held by the API in an HttpOnly cookie, so browser JavaScript and XSS cannot
 * read or persist the 30-day credential.
 *
 * As in the apps, a single in-flight refresh promise is shared so parallel
 * requests can't each rotate the token — the server treats a reused refresh
 * token as theft and would end the session.
 *
 * Only a 401 or 403 ends the session. When the server can't be reached, or
 * answers anything else, the person stays and the next call tries again: a
 * computer that falls back to the sign-in page doesn't ring for an SOS.
 *
 * The tabs of a browser share the saved user and the cookie, so another tab
 * can sign out or sign in as somebody else at any time (followSavedUser).
 */

import { limited } from "@workspace/api-client-react"
import { isDashboardRole, type DashboardRole } from "./admin-access"

const USER_KEY = "moveapayao.admin.user"
const EXPIRY_SKEW_MS = 60_000
/**
 * The longest a refresh may take: every request waits for it. An answer that
 * got lost is asked for again, and the server allows that for one minute
 * (STAFF_REFRESH_GRACE_MS), so there must be time for more than one try.
 */
const REFRESH_LIMIT_MS = 15_000
/** The same for the questions somebody waits for in front of a button. */
const ANSWER_LIMIT_MS = 30_000

const SERVER_AWAY_TEXT = "Could not reach the server. Check your connection and try again."
const TOO_MANY_TRIES_TEXT = "Too many attempts. Wait a minute and try again."

export interface AdminUser {
  id: string
  email: string
  fullName?: string | null
  role: DashboardRole
  /** Set only for a municipal admin: the one town they manage (Part 14). */
  municipality?: string | null
  /** Part 13: a superadmin granted this admin driver-wellness access. Only a hint; the server re-checks. */
  canViewWellness?: boolean
}

interface SessionPayload {
  accessToken: string
  refreshToken?: string
  expiresIn: number
  user?: AdminUser
}

let accessToken: string | null = null
let expiresAt = 0
let refreshPromise: Promise<string | null> | null = null
let signOutPromise: Promise<void> | null = null
/** Whose session this tab works with: the owner of the access token. */
let userId = getStoredUser()?.id ?? null
const userListeners = new Set<() => void>()
/**
 * Set from the first step of sign-out until the next sign-in (final review
 * D-I1): no token is handed out or refreshed, so a poll firing during sign-out
 * cannot mint a new session. See lib/sign-out.ts.
 */
let signingOut = false

const API_BASE_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "")

function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`
}

/** Asks the sign-in part of the server. Rejects when no answer comes; `data` is null when it is no JSON. */
function authPost(path: string, body: object, limitMs = ANSWER_LIMIT_MS) {
  return limited(async (signal) => {
    const resp = await fetch(apiUrl(`/api/auth/${path}`), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "include",
      body: JSON.stringify(body),
      signal,
    })
    const data = (await resp.json().catch(() => null)) as (Partial<SessionPayload> & { error?: unknown }) | null
    return { status: resp.status, data }
  }, limitMs)
}

function persist(s: SessionPayload) {
  accessToken = s.accessToken
  expiresAt = Date.now() + s.expiresIn * 1000
  if (s.user) {
    userId = s.user.id
    localStorage.setItem(USER_KEY, JSON.stringify(s.user))
  }
}

export function getStoredUser(): AdminUser | null {
  try {
    const user = JSON.parse(localStorage.getItem(USER_KEY) ?? "null") as AdminUser | null
    return isDashboardRole(user?.role) ? user : null
  } catch {
    return null
  }
}

/**
 * Calls back when the session ended, or another tab changed who is signed in.
 * This tab's own sign-in and sign-out are not told.
 */
export function onSavedUserChange(listener: () => void): () => void {
  userListeners.add(listener)
  return () => void userListeners.delete(listener)
}

/** The saved user. If that is not the one this tab worked with, its token must not be used any more. */
function followSavedUser(): AdminUser | null {
  const saved = getStoredUser()
  if ((saved?.id ?? null) !== userId) {
    userId = saved?.id ?? null
    accessToken = null
    userListeners.forEach((listener) => listener())
  }
  return saved
}

/** Replace the cached user, e.g. after `/auth/profile` returns the current role. */
export function storeUser(user: AdminUser) {
  localStorage.setItem(USER_KEY, JSON.stringify(user))
}

export function clearSession() {
  accessToken = null
  expiresAt = 0
  // Remove access tokens written by older dashboard versions. Access tokens
  // are intentionally memory-only so an XSS has a much smaller replay window.
  localStorage.removeItem("moveapayao.admin.accessToken")
  localStorage.removeItem("moveapayao.admin.refreshToken")
  localStorage.removeItem("moveapayao.admin.expiresAt")
  localStorage.removeItem(USER_KEY)
}

export function hasSession(): boolean {
  // HttpOnly cookies cannot be inspected by JavaScript. The cached non-secret
  // user is only a hint that avoids a refresh request on the public login page.
  return getStoredUser() !== null
}

async function doRefresh(forUserId: string): Promise<string | null> {
  const answer = await authPost("refresh", {}, REFRESH_LIMIT_MS).catch(() => null)
  // Another tab changed who is signed in while this was on its way: the
  // answer is about the person before, also when it is a refusal.
  if (!signingOut && followSavedUser()?.id !== forUserId) throw new Error(SERVER_AWAY_TEXT)
  if (answer?.status === 401 || answer?.status === 403) {
    if (!signingOut) {
      clearSession()
      followSavedUser()
    }
    return null
  }
  const data = answer?.status === 200 ? (answer.data as SessionPayload | null) : null
  if (!data?.accessToken) throw new Error(SERVER_AWAY_TEXT)
  // A refresh that was already in flight when sign-out began: the server's
  // logout revokes the rotated token; never keep it here.
  if (signingOut) return null
  persist(data)
  return data.accessToken
}

/**
 * The token for a request, or null when nobody is signed in. Rejects while the
 * server can't be reached: a request sent without a token would come back as
 * "not signed in", and that would end the session.
 */
export async function getAccessToken(): Promise<string | null> {
  if (signingOut) return null
  const user = followSavedUser()
  if (!user) return null
  if (accessToken && Date.now() < expiresAt - EXPIRY_SKEW_MS) return accessToken
  if (!refreshPromise) {
    refreshPromise = doRefresh(user.id).finally(() => {
      refreshPromise = null
    })
  }
  return refreshPromise
}

/**
 * The server refused the token in memory: the account was switched off, or
 * this computer's clock was changed. The next request asks for a new one and
 * learns there if the session is over.
 */
export function dropAccessToken() {
  accessToken = null
}

export async function signIn(
  identifier: string,
  password: string,
): Promise<{ user: AdminUser | null; error: string | null }> {
  signingOut = false
  // The answers of a refresh and of a sign-out change the cookie too. One that
  // came after this sign-in would replace it.
  await Promise.allSettled([refreshPromise, signOutPromise])
  try {
    const { status, data } = await authPost("login", { identifier, password, client: "dashboard" })
    if (status === 429) return { user: null, error: TOO_MANY_TRIES_TEXT }
    if (status < 500 && typeof data?.error === "string") return { user: null, error: data.error }
    if (!data?.user || !data.accessToken) return { user: null, error: SERVER_AWAY_TEXT }
    const { user } = data
    // The dashboard is an operations tool — a passenger or driver signing in
    // here would see an empty, confusing UI, so reject anyone who isn't staff.
    if (!isDashboardRole(user.role)) {
      return { user: null, error: "This account does not have dashboard access" }
    }
    persist(data as SessionPayload)
    return { user, error: null }
  } catch {
    return { user: null, error: SERVER_AWAY_TEXT }
  }
}

/**
 * Asks for an e-mail with a link to a new password. Null when the server took
 * the question: it says the same for every address, so nobody learns here who
 * has an account. Else what went wrong.
 */
export async function requestPasswordLink(email: string): Promise<string | null> {
  try {
    const { status, data } = await authPost("forgot-password", { email })
    if (status === 200 && data) return null
    if (status === 400) return "Type the whole e-mail address, for example name@example.com."
    if (status === 429) return TOO_MANY_TRIES_TEXT
  } catch {
    // The same as an answer that says nothing.
  }
  return SERVER_AWAY_TEXT
}

/**
 * Sign-out step 1 (lib/sign-out.ts): from now until the next sign-in no
 * token is handed out or refreshed, and the in-memory token is gone.
 */
export function blockRefreshForSignOut() {
  signingOut = true
  clearSession()
}

/**
 * Sign-out's last step. Waits for a refresh already in flight, so the
 * browser holds its rotated cookie and logout sends that one (the server
 * revokes the whole rotation family either way).
 */
export function signOut(): Promise<void> {
  signOutPromise = endSessionOnServer()
  return signOutPromise
}

async function endSessionOnServer(): Promise<void> {
  blockRefreshForSignOut()
  if (refreshPromise) await refreshPromise.catch(() => null)
  await authPost("logout", {}).catch(() => {})
}
