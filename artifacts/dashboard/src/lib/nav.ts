/**
 * The sidebar's grouped navigation (2026-12 admin refresh). Pure, so it is
 * tested without React.
 *
 * This file decides only ORDER, GROUPING and LABELS. Which pages a role sees
 * is still decided by `navPathsFor` in admin-access.ts (one tested matrix for
 * the nav and the route guard); `groupNav` keeps only the hrefs it returns and
 * drops a group that ends up empty.
 */

export interface NavItemDef {
  href: string
  /** Sentence case, as shown in the sidebar. */
  label: string
}

export interface NavGroupDef {
  id: string
  label: string
  items: readonly NavItemDef[]
}

/** Task order: things that need attention first, administration last. */
export const NAV_GROUPS: readonly NavGroupDef[] = [
  {
    id: "live",
    label: "Live operations",
    items: [
      { href: "/", label: "Overview" },
      { href: "/sos", label: "SOS alerts" },
      { href: "/fleet", label: "Fleet map" },
      { href: "/trips", label: "Trips" },
      { href: "/incidents", label: "Incidents" },
      { href: "/trackers", label: "Trackers" },
    ],
  },
  {
    id: "drivers",
    label: "Drivers",
    items: [
      { href: "/drivers", label: "Drivers" },
      { href: "/shift-checks", label: "Shift checks" },
      { href: "/wellness", label: "Driver wellness" },
    ],
  },
  {
    id: "network",
    label: "Network & services",
    items: [
      { href: "/loops", label: "E-jeep" },
      { href: "/etrike-routes", label: "E-trike routes" },
      { href: "/terminals", label: "C-trike terminals" },
      { href: "/places", label: "Places" },
      { href: "/charging-stations", label: "Charging stations" },
      { href: "/fare-policy", label: "C-trike fare policy" },
      { href: "/subscriptions", label: "Subscriptions" },
    ],
  },
  {
    id: "reports",
    label: "Reports for DOST",
    items: [
      { href: "/analytics", label: "Analytics" },
      { href: "/reports", label: "Reports" },
      { href: "/environment", label: "Environmental factors" },
    ],
  },
  {
    id: "requests",
    label: "Requests & feedback",
    items: [
      { href: "/feedback", label: "App feedback" },
      { href: "/account-deletion", label: "Account deletion" },
    ],
  },
  {
    id: "admin",
    label: "Administration",
    items: [
      { href: "/users", label: "Users" },
      { href: "/office-phone", label: "Office phone" },
      { href: "/audit-logs", label: "Audit logs" },
      { href: "/gis-intelligence", label: "GIS intelligence" },
    ],
  },
]

/**
 * The groups a role sees: only hrefs in `allowedPaths` (from `navPathsFor`),
 * in NAV_GROUPS order; groups with no visible item are left out.
 */
export function groupNav(allowedPaths: Iterable<string>): NavGroupDef[] {
  const allowed = new Set(allowedPaths)
  return NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => allowed.has(item.href)),
  })).filter((group) => group.items.length > 0)
}

/**
 * Whether a nav item is the current page. Matches on a path-segment boundary,
 * so `/sos/12` lights "SOS alerts" and `/drivers/abc` lights "Drivers", but a
 * future `/sos-export` or `/drivers-archive` would not. "/" matches only "/".
 * The query string and hash are ignored.
 */
export function isNavActive(location: string, href: string): boolean {
  const path = (location.split(/[?#]/, 1)[0] || "/").replace(/(.)\/+$/, "$1")
  if (href === "/") return path === "/"
  return path === href || path.startsWith(`${href}/`)
}

/** The nav label for a path (detail pages resolve to their parent), or null. */
export function navLabelFor(location: string): string | null {
  for (const group of NAV_GROUPS) {
    for (const item of group.items) {
      if (isNavActive(location, item.href)) return item.label
    }
  }
  return null
}

/**
 * Pages that use the full content width (maps). Every other page sits in a
 * centred max-width column. A full-bleed page's root should be
 * `flex min-h-0 flex-1 flex-col` to fill the remaining height.
 */
export const FULL_BLEED_PATHS: readonly string[] = ["/fleet", "/places", "/gis-intelligence"]

export function isFullBleedPath(location: string): boolean {
  return FULL_BLEED_PATHS.some((href) => isNavActive(location, href))
}

/**
 * A short environment label for the sidebar, or null on the production host.
 * Staff must never mistake a test dashboard for the live one (or the reverse).
 */
export function environmentLabel(hostname: string, isDevBuild: boolean): string | null {
  const host = hostname.toLowerCase()
  if (host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost")) {
    return "Local"
  }
  if (/(^|[.-])(staging|stage|dev|test|qa|preview)([.-]|$)/.test(host)) return "Test site"
  if (isDevBuild) return "Development"
  return null
}

/** The environment badge in the collapsed icon rail: a few capitals that fit 76 px. */
export function shortEnvironmentLabel(label: string): string {
  if (label === "Local") return "LOCAL"
  if (label === "Test site") return "TEST"
  if (label === "Development") return "DEV"
  return label.slice(0, 5).toUpperCase()
}

/** Count text for a nav badge: hidden at 0 or less, capped at "99+". */
export function countLabel(count: number | null | undefined): string | null {
  if (!count || !Number.isFinite(count) || count <= 0) return null
  return count > 99 ? "99+" : String(Math.floor(count))
}
