/**
 * The menu: what the office needs often, in three groups, and the rest behind
 * "More". Pure, so it is tested without React.
 *
 * This file decides only ORDER, GROUPS and WORDS. Which pages a role sees is
 * still decided by `navPathsFor` in admin-access.ts (one tested matrix for the
 * menu and the route guard); `menuFor` keeps only the pages it returns.
 */

export interface NavItemDef {
  href: string
  /** The word in the menu, which is also the title of the page. */
  label: string
  /** The word for a town admin, where the page shows them something else. */
  townLabel?: string
  /** Other pages that this entry stands for too. */
  also?: readonly string[]
}

export interface NavGroupDef {
  id: "daily" | "service" | "numbers"
  /** null: a menu that is so short that it needs no heading. */
  label: string | null
  items: readonly NavItemDef[]
}

export interface MenuDef {
  groups: NavGroupDef[]
  /** Behind "More". */
  more: NavItemDef[]
  help: NavItemDef | null
}

const GROUPS: readonly NavGroupDef[] = [
  {
    id: "daily",
    label: "Every day",
    items: [
      { href: "/", label: "Overview" },
      { href: "/sos", label: "SOS" },
      { href: "/fleet", label: "Map" },
      { href: "/trips", label: "Rides" },
      // The server shows a town only its past SOS there.
      { href: "/incidents", label: "Reports from people", townLabel: "SOS history" },
      { href: "/drivers", label: "People", townLabel: "Drivers", also: ["/users"] },
    ],
  },
  {
    id: "service",
    label: "The service",
    items: [
      { href: "/loops", label: "E-jeep" },
      { href: "/etrike-routes", label: "E-trike routes" },
      { href: "/terminals", label: "C-trike terminals" },
      { href: "/places", label: "Places" },
      { href: "/fare-policy", label: "C-trike fare" },
      { href: "/office-phone", label: "Office phone" },
    ],
  },
  {
    id: "numbers",
    label: "Numbers",
    items: [
      { href: "/analytics", label: "Statistics" },
      { href: "/reports", label: "Files for DOST", townLabel: "Files to download" },
    ],
  },
]

/** The pages where something can wait come first. */
const MORE: readonly NavItemDef[] = [
  { href: "/trackers", label: "Trackers" },
  { href: "/account-deletion", label: "Account deletion" },
  { href: "/feedback", label: "App feedback" },
  { href: "/charging-stations", label: "Charging stations" },
  { href: "/subscriptions", label: "Subscriptions" },
  { href: "/environment", label: "Environmental factors" },
  { href: "/wellness", label: "Driver wellness" },
  { href: "/audit-logs", label: "Audit logs" },
  { href: "/gis-intelligence", label: "GIS intelligence" },
]

const HELP: NavItemDef = { href: "/help", label: "Help" }

function wordFor(item: NavItemDef, role: string | null | undefined): string {
  return role === "municipal_admin" ? (item.townLabel ?? item.label) : item.label
}

/**
 * The menu of one account: only the pages in `allowed` (from `navPathsFor`),
 * already in the words of its role. A group without a page is left out.
 */
export function menuFor(role: string | null | undefined, allowed: Iterable<string>): MenuDef {
  const open = new Set(allowed)
  const shown = (items: readonly NavItemDef[]): NavItemDef[] =>
    items
      .filter(({ href }) => open.has(href))
      .map((item) => ({ href: item.href, label: wordFor(item, role), also: item.also?.filter((href) => open.has(href)) }))
  const groups = GROUPS.map((group) => ({ ...group, items: shown(group.items) })).filter(({ items }) => items.length > 0)
  const more = shown(MORE)
  const help = shown([HELP])[0] ?? null
  // The one page of a developer would be the only thing behind "More".
  if (groups.length === 0 && more.length > 0) return { groups: [{ id: "daily", label: null, items: more }], more: [], help }
  return { groups, more, help }
}

/**
 * Whether an address is the current page. Matches on a path-segment boundary,
 * so `/sos/12` lights "SOS" and `/drivers/abc` lights "People", but a future
 * `/sos-export` or `/drivers-archive` would not. "/" matches only "/". The
 * query string and hash are ignored.
 */
export function isNavActive(location: string, href: string): boolean {
  const path = (location.split(/[?#]/, 1)[0] || "/").replace(/(.)\/+$/, "$1")
  if (href === "/") return path === "/"
  return path === href || path.startsWith(`${href}/`)
}

/** Whether an entry of the menu stands for the page that is shown. */
export function isItemActive(location: string, item: NavItemDef): boolean {
  return [item.href, ...(item.also ?? [])].some((href) => isNavActive(location, href))
}

/** The word in the menu for a page and for the pages below it, or null when it has no entry. */
export function menuWordFor(location: string, role: string | null | undefined): string | null {
  const entry = [...GROUPS.flatMap(({ items }) => items), ...MORE, HELP].find((item) => isItemActive(location, item))
  return entry ? wordFor(entry, role) : null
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
