import * as React from "react"
import { useLocation, useSearch, Link as WouterLink } from "wouter"
import {
  LogOut,
  MapPinned,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Siren,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "./ui/button"
import { Sheet, SheetContent, SheetTitle } from "./ui/sheet"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import { useAuth } from "@/lib/auth-context"
import { useMenuPaths } from "@/hooks/use-menu-paths"
import { useReturnFocus } from "@/hooks/use-return-focus"
import { isProvincialAdmin, roleLabel } from "@/lib/admin-access"
import { canSeeSos, SOS_LIST_PATH } from "@/lib/sos"
import { doubleClickGuard } from "@/lib/double-click"
import { environmentLabel, menuFor, shortEnvironmentLabel, isFullBleedPath, type MenuDef } from "@/lib/nav"
import { useWaits, useWaitsFeed } from "@/lib/waits-query"
import { menuNumbers } from "@/lib/what-waits"
import { SosBanner } from "./sos-banner"
import { BrandMark } from "./brand-mark"
import { PageGuard } from "./page-guard"
import { PageLoading } from "./query-state"
import { useSosAttention } from "./attention"
import { NavMore } from "./nav-more"
import { NavRows, type NavState } from "./nav-row"

const COLLAPSE_KEY = "move-apayao:sidebar-collapsed"
/**
 * At or below this width (tablets, 1024 and 1280 px laptops) the sidebar starts
 * as the icon rail, so wide tables fit without sideways scrolling. A choice the
 * admin made with the collapse button is kept instead.
 */
const RAIL_BY_DEFAULT_AT_OR_BELOW = 1280
/** Tailwind's md breakpoint: from here up the desktop sidebar replaces the menu sheet. */
const DESKTOP_NAV_QUERY = "(min-width: 768px)"

function readCollapsed(): boolean {
  if (typeof window === "undefined") return false
  try {
    const stored = window.localStorage.getItem(COLLAPSE_KEY)
    if (stored === "1") return true
    if (stored === "0") return false
  } catch {
    // Storage blocked: fall through to the width default.
  }
  return window.innerWidth <= RAIL_BY_DEFAULT_AT_OR_BELOW
}

function NavGroups({ menu: { groups, more, help }, ...state }: NavState & { menu: MenuDef }) {
  const { collapsed } = state
  const baseId = React.useId()
  // Opened or closed, "More" puts other entries under the pointer.
  const [guard] = React.useState(doubleClickGuard)
  const gap = collapsed ? "mt-2 border-t border-sidebar-border pt-2 short:mt-1 short:pt-1" : "mt-4 short:mt-2"
  return (
    <nav
      aria-label="Main"
      onPointerDownCapture={guard.onPointerDownCapture}
      onClickCapture={guard.onClickCapture}
      className="relative flex flex-1 flex-col overflow-y-auto overflow-x-hidden px-2.5 py-2 [scrollbar-color:hsl(var(--sidebar-foreground)/.35)_transparent] [scrollbar-width:thin] short:py-1"
    >
      {/* More and Help stand at the bottom when there is room. */}
      <div className="grow">
        {groups.map(({ id, label, items }, index) => (
          <div
            key={id}
            {...(label && { role: "group", "aria-labelledby": `${baseId}-${id}` })}
            className={cn(index > 0 && gap)}
          >
            {label && (
              <p
                id={`${baseId}-${id}`}
                className={collapsed ? "sr-only" : "mb-1 px-2.5 text-xs text-sidebar-foreground/60 short:mb-0"}
              >
                {label}
              </p>
            )}
            <ul className="space-y-0.5 short:space-y-0">
              <NavRows items={items} {...state} />
            </ul>
          </div>
        ))}
      </div>
      {(more.length > 0 || help) && (
        <ul className={cn("space-y-0.5 short:space-y-0", gap)}>
          {more.length > 0 && (
            <li>
              <NavMore items={more} onSwitched={guard.switched} {...state} />
            </li>
          )}
          {help && <NavRows items={[help]} {...state} />}
        </ul>
      )}
    </nav>
  )
}

function UserBlock({ collapsed }: { collapsed: boolean }) {
  const { user, signOut } = useAuth()
  const initials = (user?.email ?? "?").slice(0, 2).toUpperCase()
  const userRoleLabel = roleLabel(user)
  const signedInId = React.useId()

  const signedInAs = `Signed in as ${user?.email ?? "admin"}, ${userRoleLabel}`

  const signOutButton = (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => signOut()}
          // Typed words that are not saved: hooks/use-unsaved-changes.ts asks first.
          data-leaves-page
          aria-label="Sign out"
          {...(collapsed ? { "aria-describedby": signedInId } : {})}
          className="h-11 w-11 shrink-0 text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-sidebar-ring md:h-9 md:w-9"
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={collapsed ? "right" : "top"} sideOffset={8}>
        {collapsed ? (
          <>
            <span className="block font-semibold">Sign out</span>
            <span className="block">{userRoleLabel}</span>
            <span className="block">{user?.email ?? "Admin"}</span>
          </>
        ) : (
          "Sign out"
        )}
      </TooltipContent>
    </Tooltip>
  )

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1">
        {/* Not focusable: the role and email are read with the sign-out button
            and shown in its tooltip, so the rail has no extra tab stop. */}
        <span className="flex h-10 w-10 items-center justify-center short:hidden" aria-hidden="true">
          <span className="flex h-7 w-7 items-center justify-center rounded-full bg-sidebar-accent text-[11px] font-semibold">
            {initials}
          </span>
        </span>
        <span id={signedInId} className="sr-only">
          {signedInAs}
        </span>
        {signOutButton}
      </div>
    )
  }

  return (
    <div className="flex items-center gap-3 rounded-lg px-2 py-2 text-sm short:py-0">
      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-sidebar-accent text-xs font-semibold">
        {initials}
      </span>
      <div className="min-w-0 flex-1">
        <div className="truncate font-semibold text-sidebar-foreground">{userRoleLabel}</div>
        <div className="truncate text-xs text-sidebar-foreground/65">{user?.email}</div>
      </div>
      {signOutButton}
    </div>
  )
}

/** The sidebar's content, shared by the desktop rail/sidebar and the mobile sheet. */
export function SidebarBody({
  menu,
  envLabel,
  onToggleCollapsed,
  ...state
}: NavState & {
  menu: MenuDef
  envLabel: string | null
  onToggleCollapsed?: () => void
}) {
  const { collapsed, onNavigate } = state
  return (
    <>
      <div
        className={cn(
          "flex items-center gap-2 px-3 pb-2 pt-4 short:pb-1",
          collapsed ? "flex-col gap-3 short:gap-1 short:pt-2" : "justify-between short:pt-3",
        )}
      >
        <WouterLink
          href="/"
          onClick={onNavigate}
          className="min-w-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
          aria-label="MOVE Apayao admin dashboard, home"
        >
          <BrandMark showName={!collapsed} onDark />
        </WouterLink>
        {onToggleCollapsed && (
          <Tooltip delayDuration={200}>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                onClick={onToggleCollapsed}
                aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
                aria-expanded={!collapsed}
                className="h-8 w-8 shrink-0 text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground focus-visible:ring-sidebar-ring"
              >
                {collapsed ? (
                  <PanelLeftOpen className="h-[18px] w-[18px]" aria-hidden="true" />
                ) : (
                  <PanelLeftClose className="h-[18px] w-[18px]" aria-hidden="true" />
                )}
              </Button>
            </TooltipTrigger>
            <TooltipContent side="right" sideOffset={8}>
              {collapsed ? "Expand sidebar" : "Collapse sidebar"}
            </TooltipContent>
          </Tooltip>
        )}
      </div>
      {envLabel && (
        <div className={cn("px-3 pb-1", collapsed && "flex justify-center")}>
          <span
            className="inline-flex items-center rounded-md bg-sidebar-primary px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-sidebar-primary-foreground"
            title="This is not the live dashboard"
          >
            {collapsed ? shortEnvironmentLabel(envLabel) : envLabel}
          </span>
        </div>
      )}
      <NavGroups menu={menu} {...state} />
      <div className="border-t border-sidebar-border p-2.5 short:py-1">
        <UserBlock collapsed={collapsed} />
      </div>
    </>
  )
}

export function Shell({ children }: { children: React.ReactNode }) {
  const [location] = useLocation()
  const [mobileOpen, setMobileOpen] = React.useState(false)
  const [collapsed, setCollapsed] = React.useState(readCollapsed)
  const { user } = useAuth()
  const scrollRef = React.useRef<HTMLDivElement>(null)

  // One tested matrix (lib/admin-access) decides which pages a role sees;
  // lib/nav only groups, orders and names them.
  const menu = menuFor(user?.role, useMenuPaths(user))
  const isMunicipal = user?.role === "municipal_admin"
  const showSos = Boolean(user && canSeeSos(user.role))
  const fullBleed = isFullBleedPath(location)
  const envLabel = React.useMemo(
    () => (typeof window === "undefined" ? null : environmentLabel(window.location.hostname, import.meta.env.DEV)),
    [],
  )

  const toggleCollapsed = () => {
    setCollapsed((value) => {
      const next = !value
      try {
        window.localStorage.setItem(COLLAPSE_KEY, next ? "1" : "0")
      } catch {
        // Storage blocked: the choice lasts for this page view only.
      }
      return next
    })
  }

  // The menu sheet is for narrow screens only. If the window grows past md
  // while it is open (a tablet rotated, a laptop window resized), close it so
  // its overlay and scroll lock do not stay over the desktop layout.
  React.useEffect(() => {
    if (typeof window.matchMedia !== "function") return
    const query = window.matchMedia(DESKTOP_NAV_QUERY)
    const closeOnDesktop = () => {
      if (query.matches) setMobileOpen(false)
    }
    closeOnDesktop()
    query.addEventListener?.("change", closeOnDesktop)
    return () => query.removeEventListener?.("change", closeOnDesktop)
  }, [])

  // A new page starts at the top (the content area scrolls, not the window, on desktop).
  const toTheTop = () => {
    scrollRef.current?.scrollTo({ top: 0 })
    if (typeof window.scrollTo === "function") window.scrollTo(0, 0)
    setMobileOpen(false)
  }
  React.useEffect(toTheTop, [location])

  // "Check" and "Read" lead to another page, or to another list of the same one,
  // with other buttons under the pointer. The menu is not in it, nor the SOS bar.
  const [guard] = React.useState(doubleClickGuard)
  const address = `${location}?${useSearch()}`
  const shownAddress = React.useRef(address)
  React.useLayoutEffect(() => {
    if (shownAddress.current === address) return
    shownAddress.current = address
    guard.switched()
  }, [address, guard])

  const menuFocus = useReturnFocus()

  useWaitsFeed(isProvincialAdmin(user?.role) || isMunicipal, location)
  const { data: waits } = useWaits()
  // Read from the SOS banner's cache: no request of its own.
  const sos = useSosAttention()
  const numbers = menuNumbers(waits, sos)
  /** Another account, or the same one with another role or town. */
  const person = `${user?.id} ${user?.role} ${user?.municipality ?? ""}`

  return (
    <div className="flex min-h-screen flex-col bg-background md:h-screen md:flex-row md:overflow-hidden">
      <a
        href="#main-content"
        className="sr-only z-50 rounded-md bg-card px-3 py-2 text-sm font-medium shadow focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>

      {/* Mobile header: sticky, so the SOS count and the menu stay in reach. */}
      <header className="sticky top-0 z-30 flex items-center justify-between gap-2 border-b border-sidebar-border bg-sidebar px-3 py-2.5 text-sidebar-foreground md:hidden">
        <WouterLink href="/" className="min-w-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring">
          <BrandMark onDark />
        </WouterLink>
        <div className="flex items-center gap-1.5">
          {showSos && sos.open > 0 && (
            <WouterLink
              href={SOS_LIST_PATH}
              className="inline-flex h-11 items-center gap-1.5 rounded-md bg-destructive-strong px-2.5 text-sm font-bold text-white outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
            >
              <Siren className="h-4 w-4 motion-safe:animate-pulse" aria-hidden="true" />
              <span>SOS {sos.open}</span>
              <span className="sr-only"> not taken yet</span>
            </WouterLink>
          )}
          <Button
            variant="ghost"
            size="icon"
            onClick={(event) => {
              menuFocus.remember(event.currentTarget)
              setMobileOpen(true)
            }}
            aria-label="Open menu"
            aria-expanded={mobileOpen}
            className="h-11 w-11 text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-sidebar-ring"
          >
            <Menu className="h-6 w-6" aria-hidden="true" />
          </Button>
        </div>
      </header>

      {/* Mobile navigation: a real dialog (focus trap, Escape, scroll lock). */}
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <SheetContent
          side="left"
          aria-describedby={undefined}
          onCloseAutoFocus={menuFocus.onCloseAutoFocus}
          className="flex w-72 flex-col gap-0 border-sidebar-border bg-sidebar p-0 text-sidebar-foreground md:hidden [&>button]:right-2 [&>button]:top-2 [&>button]:flex [&>button]:h-11 [&>button]:w-11 [&>button]:items-center [&>button]:justify-center [&>button]:text-sidebar-foreground"
        >
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarBody
            menu={menu}
            location={location}
            collapsed={false}
            numbers={numbers}
            envLabel={envLabel}
            onNavigate={toTheTop}
          />
        </SheetContent>
      </Sheet>

      {/* Desktop sidebar: full width or the icon rail. */}
      <aside
        className={cn(
          "hidden shrink-0 flex-col border-r border-sidebar-border bg-sidebar text-sidebar-foreground transition-[width] duration-200 md:flex",
          collapsed ? "w-[76px]" : "w-64",
        )}
      >
        <SidebarBody
          menu={menu}
          location={location}
          collapsed={collapsed}
          numbers={numbers}
          envLabel={envLabel}
          // Also when the page is open already, with another list of it on the screen.
          onNavigate={toTheTop}
          onToggleCollapsed={toggleCollapsed}
        />
      </aside>

      <main id="main-content" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none md:overflow-hidden">
        {/* Part 17: on every page for a role that can see SOS. Keyed by account
            so a new sign-in starts with a fresh "seen" set and sound state.
            Outside the scrolling area, so it stays on screen. */}
        {showSos && <SosBanner key={person} />}
        {isMunicipal && (
          <div className="flex items-center gap-2 border-b bg-surface-sunken px-4 py-1.5 text-xs md:px-8">
            <MapPinned className="h-3.5 w-3.5 shrink-0 text-primary-strong" aria-hidden="true" />
            <span className="font-semibold">{roleLabel(user)}</span>
            <span className="text-muted-foreground">
              This account is for this town only: its drivers, places and phone numbers.
            </span>
          </div>
        )}
        <div
          ref={scrollRef}
          onPointerDownCapture={guard.onPointerDownCapture}
          onClickCapture={guard.onClickCapture}
          className="relative flex min-h-0 flex-1 flex-col md:overflow-y-auto"
        >
          <div
            className={cn(
              "mx-auto flex w-full flex-1 flex-col p-4 md:p-6 lg:p-8",
              fullBleed ? "min-h-0" : "max-w-7xl",
            )}
          >
            {/* Pages load lazily: only the content area waits, the sidebar and
                the SOS banner stay mounted, also when a page can't be opened.
                Keyed: nobody must see what the person before them typed. */}
            <PageGuard key={`${location} ${person}`}>
              <React.Suspense fallback={<PageLoading />}>{children}</React.Suspense>
            </PageGuard>
          </div>
        </div>
      </main>
    </div>
  )
}
