/**
 * Which dashboard pages each staff role may open (Part 14, Task 37). Pure, so
 * the nav and the route guard share one tested matrix.
 *
 * The server is the source of truth: a municipal admin can reach exactly
 * four admin routes (`GET /admin/drivers/applications`, `GET
 * /admin/drivers/live` (own town only), `GET /admin/drivers/:id` and
 * `PATCH /admin/drivers/:id/approval`) plus, since Task 38, `GET
 * /admin/shift-checks` and, since Task 46, `GET /admin/drivers/:id/earnings`
 * and `/work-summary` (the driver detail's Earnings tab, no new page, so no
 * matrix change), and what is named below; every other admin route returns
 * 403.
 *
 * Overview (owner, 2026-12-30): `GET /admin/waits` tells a municipal admin
 * what waits in their own town, so "/" is in MUNICIPAL_PATHS. It is a page of
 * its own (pages/town-overview.tsx): the province's Overview asks for more.
 *
 * Map: since the owner's 2026-12-17 ruling ("Allow map positions"),
 * `GET /admin/drivers/live` returns a municipal admin's own town's drivers
 * WITH positions (never another town's, never a passenger's drop-off), so
 * `/fleet` is in MUNICIPAL_PATHS. The page loads only that feed.
 *
 * Files to download: since Task 35, `GET /admin/reports/:report` also admits
 * a municipal admin and filters every file on the server to their own
 * municipality, so `/reports` is in MUNICIPAL_PATHS. The page is the same; it
 * shows the scope.
 *
 * Office phone (owner, 2026-12-24): `GET /admin/office-phones` gives a
 * municipal admin the provincial number and their own town's, and `PUT` lets
 * them change only their own, so `/office-phone` is in MUNICIPAL_PATHS.
 *
 * Places (owner, 2026-12-28): `/admin/places` gives a municipal admin the
 * places of their own town and takes changes to those only, so `/places` is in
 * MUNICIPAL_PATHS.
 *
 * Help (owner, 2026-12-30): `/help` asks the server for nothing of its own and
 * explains only the pages in the account's own menu, so it is open to the
 * province and to a town. A developer has one page and needs none.
 *
 * SOS (Part 17, Task 45): `/sos` and `/sos/<id>` are open to every role that
 * can see SOS (admin, superadmin, municipal admin), never to a developer.
 */

import { sosDetailId } from "./sos"

export type DashboardRole = "admin" | "superadmin" | "developer" | "municipal_admin"

export const DASHBOARD_ROLES: readonly DashboardRole[] = [
  "admin",
  "superadmin",
  "developer",
  "municipal_admin",
]

export function isDashboardRole(role: unknown): role is DashboardRole {
  return typeof role === "string" && (DASHBOARD_ROLES as readonly string[]).includes(role)
}

/**
 * LGU e-trike routes. Provincial only: the admin e-trike endpoints admit no
 * municipal admin, so this path is never in MUNICIPAL_PATHS.
 */
export const ETRIKE_ROUTES_PATH = "/etrike-routes"

/** Every page a provincial admin may open. The order of the menu stands in nav.ts. */
export const PROVINCIAL_PATHS = [
  "/",
  "/trips",
  "/drivers",
  "/shift-checks",
  "/fleet",
  "/trackers",
  "/incidents",
  "/sos",
  "/feedback",
  "/account-deletion",
  "/analytics",
  "/reports",
  "/environment",
  "/subscriptions",
  "/loops",
  ETRIKE_ROUTES_PATH,
  "/charging-stations",
  "/terminals",
  "/places",
  "/fare-policy",
  "/users",
  "/office-phone",
  "/audit-logs",
  "/help",
] as const

export const GIS_PATH = "/gis-intelligence"

/**
 * Driver wellness (Part 13, Task 32). Not in PROVINCIAL_PATHS: it is not a
 * page every admin sees. A superadmin always may; an `admin` only with the
 * per-account `can_view_wellness` grant; nobody else (municipal admin and
 * developer never). The server re-checks on every request.
 */
export const WELLNESS_PATH = "/wellness"

/** The account fields that decide wellness access. */
export interface WellnessAccessSubject {
  role?: string | null
  canViewWellness?: boolean | null
}

export function hasWellnessAccess(user: WellnessAccessSubject | null | undefined): boolean {
  if (!user) return false
  if (user.role === "superadmin") return true
  return user.role === "admin" && user.canViewWellness === true
}

/** Only a superadmin flips the global switch or grants access. */
export function canManageWellness(role: string | null | undefined): boolean {
  return role === "superadmin"
}

/**
 * Whether the "Wellness access" toggle applies to a target account in the list
 * of all accounts: admins can be granted it; superadmins always have it (shown, not
 * switchable); every other role is refused by the server (409).
 */
export function wellnessAccessTarget(role: string | null | undefined): "toggle" | "always" | "none" {
  if (role === "admin") return "toggle"
  if (role === "superadmin") return "always"
  return "none"
}

export interface NavOptions {
  /** The signed-in account's `canViewWellness` flag (matters for `admin` only). */
  canViewWellness?: boolean | null
  /** Whether the wellness function is on; leave it out while that is not known. */
  wellnessOn?: boolean | null
}

/**
 * Whether the menu needs the wellness switch from the server: only an `admin`
 * with the wellness right. A superadmin's entry does not depend on it, and
 * nobody else has one.
 */
export function asksForWellnessSwitch(user: WellnessAccessSubject | null | undefined): boolean {
  return user?.role === "admin" && hasWellnessAccess(user)
}

/**
 * Pages that open by their address but have no menu entry. Shift checks:
 * going online needs none, so the page only keeps the ones already stored.
 */
const OFF_MENU_PATHS: readonly string[] = ["/shift-checks"]

/**
 * The only pages a municipal admin may open. Overview (owner, 2026-12-30):
 * what waits in their own town. Shift checks (Task 38 added
 * `GET /admin/shift-checks`, scoped to the admin's town). SOS and one SOS
 * (`/sos/<id>`): Task 43 lets a municipal admin read and acknowledge their
 * own town's SOS, positions included, but not resolve them. Files (Task 35),
 * scoped to their town by the server. Map (owner ruling 2026-12-17): their
 * own town's drivers' live positions.
 * SOS history (owner ruling 2026-12-17, "Yes, own town"): `GET /incidents` and
 * `GET /incidents/:id` give them only SOS in their own town (past alerts);
 * the page opens filtered to SOS with no type filter and no resolve control
 * (`incidentsViewFor` in lib/incidents-view.ts). Office phone (owner,
 * 2026-12-24): the number their own town's drivers call. Places (owner,
 * 2026-12-28): their own town's places in the c-trike search. Help (owner,
 * 2026-12-30): what these pages are for. A path added here also needs its
 * `Route` in App.tsx's municipal `Switch`.
 */
export const MUNICIPAL_PATHS = ["/", "/drivers", "/shift-checks", "/fleet", "/incidents", "/sos", "/reports", "/places", "/office-phone", "/help"] as const

/** Strip the query, hash and trailing slash so "/drivers/" and "/drivers?x" match "/drivers". */
export function normalisePath(path: string): string {
  const bare = path.split(/[?#]/, 1)[0] || "/"
  const trimmed = bare.length > 1 ? bare.replace(/\/+$/, "") : bare
  return trimmed || "/"
}

/** `/drivers/<id>` for one id segment, else null. */
export function driverDetailId(path: string): string | null {
  const match = /^\/drivers\/([^/]+)$/.exec(normalisePath(path))
  if (!match) return null
  try {
    return decodeURIComponent(match[1]!)
  } catch {
    return null
  }
}

export function driverDetailPath(userId: string): string {
  return `/drivers/${encodeURIComponent(userId)}`
}

/** The nav hrefs a role sees, in order. Unknown roles see nothing. */
export function navPathsFor(role: string | null | undefined, options?: NavOptions): string[] {
  switch (role) {
    case "superadmin":
      // Also while wellness is off: the switch is on that page.
      return [...withWellness(menuPaths(PROVINCIAL_PATHS)), GIS_PATH]
    case "admin":
      return hasWellnessAccess({ role, canViewWellness: options?.canViewWellness }) && options?.wellnessOn === true
        ? withWellness(menuPaths(PROVINCIAL_PATHS))
        : menuPaths(PROVINCIAL_PATHS)
    case "developer":
      return [GIS_PATH]
    case "municipal_admin":
      return menuPaths(MUNICIPAL_PATHS)
    default:
      return []
  }
}

function menuPaths(paths: readonly string[]): string[] {
  return paths.filter((path) => !OFF_MENU_PATHS.includes(path))
}

/** The place in this list does not matter: the order of the menu stands in nav.ts. */
function withWellness(paths: string[]): string[] {
  return paths.flatMap((path) => (path === "/drivers" ? [path, WELLNESS_PATH] : [path]))
}

/**
 * Whether a role may open a path. A path outside every list (a typo) is
 * "allowed" for provincial admins so the router can show Not Found, but never
 * for a municipal admin, who gets the "not available" page instead.
 * `/wellness` also needs the wellness grant for an `admin` (see
 * `hasWellnessAccess`); without `options` an admin has none. Whether a page
 * is in the menu does not matter here.
 */
export function canOpenPath(role: string | null | undefined, path: string, options?: NavOptions): boolean {
  const p = normalisePath(path)
  if (p === WELLNESS_PATH) return hasWellnessAccess({ role, canViewWellness: options?.canViewWellness })
  switch (role) {
    case "superadmin":
      return true
    case "admin":
      return p !== GIS_PATH
    case "developer":
      return p === GIS_PATH
    case "municipal_admin":
      return (MUNICIPAL_PATHS as readonly string[]).includes(p) || driverDetailId(p) !== null || sosDetailId(p) !== null
    default:
      return false
  }
}

/** Where a role starts, and where the button on a page that is closed for it leads. */
export function homePathFor(role: string | null | undefined): string {
  switch (role) {
    case "developer":
      return GIS_PATH
    default:
      return "/"
  }
}

/** The role line in the sidebar and the header. */
export function roleLabel(user: { role: string; municipality?: string | null } | null | undefined): string {
  switch (user?.role) {
    case "admin":
      return "Provincial Admin"
    case "superadmin":
      return "Superadmin"
    case "developer":
      return "Developer"
    case "municipal_admin":
      return user.municipality ? `Municipal admin · ${user.municipality}` : "Municipal admin"
    default:
      return "Staff"
  }
}

/** Provincial admins (admin, superadmin) run the province-wide driver tools. */
export function isProvincialAdmin(role: string | null | undefined): boolean {
  return role === "admin" || role === "superadmin"
}

export const NOT_AVAILABLE_MESSAGE = "Not available for your role"

/**
 * The login URL that returns to `from` afterwards, so a deep link such as an
 * SOS (`/sos/<id>`) survives a sign-in. "/" and "/login" need no return path.
 */
export function loginPathFor(from: string): string {
  const next = safeReturnPath(from)
  return next && next !== "/" ? `/login?next=${encodeURIComponent(next)}` : "/login"
}

/**
 * Where to go after sign-in, from the login page's `?next=`: only a path on
 * this dashboard (one leading slash, never "//" or a scheme), else "/". The
 * role guard still decides what the page shows.
 */
export function returnPathAfterLogin(search: string): string {
  const raw = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("next")
  return safeReturnPath(raw) ?? "/"
}

function safeReturnPath(path: string | null | undefined): string | null {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//") || path.includes("\\")) return null
  if (/[\u0000-\u001f]/.test(path)) return null
  const p = normalisePath(path)
  return p === "/login" ? null : path
}

/**
 * Whether the React Query cache must be dropped when the signed-in identity
 * changes. Query keys are not per user, and since Part 14 two accounts on one
 * browser can have different data scopes (province vs one town), so cached
 * data from one account must never be shown to the next. Clear on sign-out
 * and sign-in (`prev` or `next` missing) and whenever the account, role or
 * municipality differs.
 */
export function shouldClearQueryCache(
  prev: { id: string; role: string; municipality?: string | null; canViewWellness?: boolean | null } | null | undefined,
  next: { id: string; role: string; municipality?: string | null; canViewWellness?: boolean | null } | null | undefined,
): boolean {
  if (!prev || !next) return true
  return (
    prev.id !== next.id ||
    prev.role !== next.role ||
    (prev.municipality ?? null) !== (next.municipality ?? null) ||
    // A granted or revoked wellness access must not leave health data cached.
    (prev.canViewWellness ?? false) !== (next.canViewWellness ?? false)
  )
}

/**
 * The shortest gap between two in-session re-reads of `GET /auth/profile`.
 * The dashboard re-reads the signed-in account when the tab comes back into
 * view, so a wellness grant or revoke (or a role or town change) reaches the
 * nav and the route guard without a reload; switching tabs back and forth
 * must not spam the server.
 */
export const PROFILE_RECHECK_MIN_GAP_MS = 60_000

/** Whether enough time has passed since the last profile read to read it again. */
export function shouldRecheckProfile(
  lastAt: number,
  now: number,
  minGapMs: number = PROFILE_RECHECK_MIN_GAP_MS,
): boolean {
  return now - lastAt >= minGapMs
}

/**
 * Whether a re-read profile differs from the cached one in anything the
 * dashboard shows or gates on. An unchanged profile is not re-stored, so the
 * re-check does not re-render the whole app.
 */
export function profileChanged(
  prev:
    | { id: string; email?: string; fullName?: string | null; role: string; municipality?: string | null; canViewWellness?: boolean | null }
    | null
    | undefined,
  next:
    | { id: string; email?: string; fullName?: string | null; role: string; municipality?: string | null; canViewWellness?: boolean | null }
    | null
    | undefined,
): boolean {
  if (!prev || !next) return !prev !== !next
  return (
    shouldClearQueryCache(prev, next) ||
    (prev.email ?? null) !== (next.email ?? null) ||
    (prev.fullName ?? null) !== (next.fullName ?? null)
  )
}

/**
 * Whether a failed `GET /auth/profile` means the session is gone (401, or 404
 * for a deleted account) rather than a transient or offline error.
 */
export function profileErrorEndsSession(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  return status === 401 || status === 404
}

/** The provincial Drivers page filter: every town, drivers with none yet, or one town. */
export type MunicipalityFilter = "all" | "none" | string

export interface ApplicationCounts {
  pending: number
  approved: number
  rejected: number
  revoked: number
}

/** Application counts per status for the applications in the filtered town(s). */
export function countApplications(
  applications: ReadonlyArray<{ approvalStatus: keyof ApplicationCounts; municipality?: string | null }>,
  filter: MunicipalityFilter,
): ApplicationCounts {
  const counts: ApplicationCounts = { pending: 0, approved: 0, rejected: 0, revoked: 0 }
  for (const application of applications) {
    if (!matchesMunicipality(application.municipality, filter)) continue
    if (Object.hasOwn(counts, application.approvalStatus)) counts[application.approvalStatus] += 1
  }
  return counts
}

export function matchesMunicipality(value: string | null | undefined, filter: MunicipalityFilter): boolean {
  if (filter === "all") return true
  if (filter === "none") return value == null || value === ""
  return value === filter
}
