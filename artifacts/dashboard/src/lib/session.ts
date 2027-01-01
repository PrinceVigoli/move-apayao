/**
 * Session storage and token refresh for the admin dashboard.
 *
 * A short-lived access token lives only in memory. The staff refresh token is
 * held by the API in an HttpOnly cookie, so browser JavaScript and XSS cannot
 * read or persist the 30-day credential.
 *
 * As in the apps, a single in-flight refresh promise is shared so parallel
 * requests can't each rotate the token — the server treats a reused refresh
 * token as theft and would end the session. For the tabs of a browser a lock
 * does the same (renewAlone).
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
/** So long before the end of a token a new one is asked for: there is time for a lost answer and a slow one. */
const EXPIRY_SKEW_MS = 180_000
/** While a new token is asked for, the old one is still used until this long before its end. */
const LAST_USE_MS = 5_000
/**
 * A refresh that is the first try is given up after this time. After a sleep
 * the first question often goes nowhere, and an SOS may be waiting behind it.
 * Shorter than the limit of the list of SOS (lib/sos-list-query.ts): that one
 * asks once more at once, and must not do so while this is still waiting. The
 * server allows the same cookie again for ten minutes (STAFF_REFRESH_GRACE_MS).
 */
const FIRST_TRY_LIMIT_MS = 12_000
/**
 * The longest a refresh may take: the one after a try that got lost. Not
 * shorter: on a very slow line no answer would come in time, and the old cookie
 * would be sent until the server takes it for stolen and ends every session.
 */
const REFRESH_LIMIT_MS = 45_000
/**
 * The longest wait for the tabs before this one. Longer than two of them can
 * take: two renewals at the same time are what the lock is there against.
 */
const LOCK_LIMIT_MS = 2 * REFRESH_LIMIT_MS + 5_000
/** The same for the questions somebody waits for in front of a button. */
const ANSWER_LIMIT_MS = 30_000
/** A sign-in and a sign-out give a renewal on its way this long. */
const RENEWAL_WAIT_MS = 5_000
const REFRESH_LOCK = "move-apayao:refresh"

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
let stopRefresh = new AbortController()
/** The last question here got no answer in its time: the line may be very slow, so a refresh now gets more. */
let lastGotLost = false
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
/** The part of it until the server knows, or is given up. */
let isTellingServer = false

const API_BASE_URL = (import.meta.env.VITE_API_URL ?? "").replace(/\/+$/, "")

function apiUrl(path: string): string {
  return `${API_BASE_URL}${path}`
}

/** Asks the sign-in part of the server. Rejects when no answer comes; `data` is null when it is no JSON. */
async function authPost(path: string, body: object, limitMs = ANSWER_LIMIT_MS, stopped?: AbortSignal) {
  const askedAt = Date.now()
  try {
    const answer = await limited(async (signal) => {
      const resp = await fetch(apiUrl(`/api/auth/${path}`), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
        signal,
      })
      const data = (await resp.json().catch(() => null)) as (Partial<SessionPayload> & { error?: unknown }) | null
      return { status: resp.status, data, askedAt }
    }, limitMs, stopped)
    lastGotLost = false
    return answer
  } catch (error) {
    // One that fails at once says nothing about a slow line: after a sleep the
    // Wi-Fi is often away for a moment.
    if (Date.now() - askedAt >= limitMs) lastGotLost = true
    throw error
  }
}

/** The token lives from the moment the server made it. When that was is not known, only that it was not before `askedAt`. */
function persist(s: SessionPayload, askedAt: number) {
  accessToken = s.accessToken
  expiresAt = askedAt + s.expiresIn * 1000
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

/**
 * Asks for a new token while no other tab does. The tabs share the cookie. Two
 * that sent the same one could get their answers in the wrong order, and the
 * browser would keep the older of the two new cookies. The server takes that
 * one for stolen at the next renewal, and ends every session of the account.
 */
async function renewAlone(stopped: AbortSignal) {
  const renew = () => authPost("refresh", {}, lastGotLost ? REFRESH_LIMIT_MS : FIRST_TRY_LIMIT_MS, stopped)
  const locks = navigator.locks as LockManager | undefined
  if (!locks) return renew()
  let asked = false
  try {
    return await limited(
      (signal) =>
        locks.request(REFRESH_LOCK, { signal }, () => {
          asked = true
          return renew()
        }),
      LOCK_LIMIT_MS,
      stopped,
    )
  } catch (error) {
    if (asked || stopped.aborted) throw error
    // The browser refuses locks, or a tab that stands still holds it.
    return renew()
  }
}

async function doRefresh(forUserId: string, stopped: AbortSignal): Promise<string | null> {
  const answer = await renewAlone(stopped).catch(() => null)
  // Signed out while this was on its way: the server's logout ends the new
  // token too; never keep it here.
  if (signingOut) return null
  // Another tab changed who is signed in while this was on its way: the
  // answer is about the person before, also when it is a refusal.
  if (followSavedUser()?.id !== forUserId) throw new Error(SERVER_AWAY_TEXT)
  if (answer?.status === 401 || answer?.status === 403) {
    clearSession()
    followSavedUser()
    return null
  }
  const data = answer?.status === 200 ? (answer.data as SessionPayload | null) : null
  if (!answer || !data?.accessToken) throw new Error(SERVER_AWAY_TEXT)
  persist(data, answer.askedAt)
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
    stopRefresh = new AbortController()
    refreshPromise = doRefresh(user.id, stopRefresh.signal).finally(() => {
      refreshPromise = null
    })
  }
  // The old token is still good: nobody has to wait for the new one, least of
  // all the list of SOS and "I take it".
  if (accessToken && Date.now() < expiresAt - LAST_USE_MS) {
    refreshPromise.catch(() => {})
    return accessToken
  }
  return refreshPromise
}

/**
 * Another tab has changed what is saved. When it is not the same person any
 * more this tab follows at once, and stops its renewal: the answer would put
 * the cookie of the person before in the place of the new one. A tab that has
 * signed out itself stays on the sign-in page.
 */
export function followOtherTab() {
  if (signingOut || (getStoredUser()?.id ?? null) === userId) return
  stopRefresh.abort()
  followSavedUser()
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
  await Promise.allSettled([renewalEnds(), signOutPromise])
  try {
    const { status, data, askedAt } = await authPost("login", { identifier, password, client: "dashboard" })
    if (status === 429) return { user: null, error: TOO_MANY_TRIES_TEXT }
    if (status < 500 && typeof data?.error === "string") return { user: null, error: data.error }
    if (!data?.user || !data.accessToken) return { user: null, error: SERVER_AWAY_TEXT }
    const { user } = data
    // The dashboard is an operations tool — a passenger or driver signing in
    // here would see an empty, confusing UI, so reject anyone who isn't staff.
    if (!isDashboardRole(user.role)) {
      return { user: null, error: "This account does not have dashboard access" }
    }
    persist(data as SessionPayload, askedAt)
    return { user, error: null }
  } catch {
    return { user: null, error: SERVER_AWAY_TEXT }
  }
}

/**
 * Asks for an email with a link to a new password. Null when the server took
 * the question: it says the same for every address, so nobody learns here who
 * has an account. Else what went wrong.
 */
export async function requestPasswordLink(email: string): Promise<string | null> {
  try {
    const { status, data } = await authPost("forgot-password", { email })
    if (status === 200 && data) return null
    if (status === 400) return "Type the whole email address, for example name@example.com."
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
  isTellingServer = true
  clearSession()
}

/** True until the server was told of a sign-out. A page that is loaded again before that cuts the message off. */
export function isSigningOut(): boolean {
  return isTellingServer
}

/** Waits for a refresh on its way, but not for long: somebody waits in front of the page. Then it is stopped. */
async function renewalEnds(): Promise<void> {
  const giveUp = setTimeout(() => stopRefresh.abort(), RENEWAL_WAIT_MS)
  await refreshPromise?.catch(() => null)
  clearTimeout(giveUp)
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
  await renewalEnds()
  await authPost("logout", {}).catch(() => {})
  isTellingServer = false
}
