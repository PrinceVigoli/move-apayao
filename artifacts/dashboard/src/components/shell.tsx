import * as React from "react"
import { useLocation, Link as WouterLink } from "wouter"
import {
  Activity,
  Map as MapIcon,
  Users,
  CarFront,
  ClipboardCheck,
  AlertTriangle,
  BarChart3,
  CreditCard,
  LogOut,
  Menu,
  PanelLeft,
  ShieldCheck,
  LocateFixed,
  Network,
  Calculator,
  MessageSquare,
  BatteryCharging,
  MapPinned,
  Radio,
  Leaf,
  Siren,
  HeartPulse,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "./ui/button"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"
import { useAuth } from "@/lib/auth-context"
import { getListTrackerAlertsQueryKey, useListTrackerAlerts } from "@workspace/api-client-react"
import { badgeLabel } from "@/lib/tracker-display"
import { isProvincialAdmin, navPathsFor, roleLabel } from "@/lib/admin-access"
import { canSeeSos } from "@/lib/sos"
import { SosBanner } from "./sos-banner"

const navItems: Array<{
  href: string
  label: string
  icon: React.ElementType
}> = [
  { href: "/", label: "Overview", icon: Activity },
  { href: "/trips", label: "Trips", icon: MapIcon },
  { href: "/drivers", label: "Drivers", icon: CarFront },
  { href: "/shift-checks", label: "Shift checks", icon: ClipboardCheck },
  { href: "/wellness", label: "Driver wellness", icon: HeartPulse },
  { href: "/fleet", label: "Fleet Map", icon: LocateFixed },
  { href: "/trackers", label: "Trackers", icon: Radio },
  { href: "/incidents", label: "Incidents", icon: AlertTriangle },
  { href: "/sos", label: "SOS alerts", icon: Siren },
  { href: "/feedback", label: "App feedback", icon: MessageSquare },
  { href: "/account-deletion", label: "Account deletion", icon: ShieldCheck },
  { href: "/analytics", label: "Analytics", icon: BarChart3 },
  // Task 20: move this item after "Reports" when the Reports page lands (Tasks 18-20 are deferred).
  { href: "/environment", label: "Environmental factors", icon: Leaf },
  { href: "/subscriptions", label: "Subscriptions", icon: CreditCard },
  { href: "/loops", label: "Loop Routes", icon: MapIcon },
  { href: "/charging-stations", label: "Charging Stations", icon: BatteryCharging },
  { href: "/terminals", label: "Terminals", icon: MapPinned },
  { href: "/fare-policy", label: "Fare Policy", icon: Calculator },
  { href: "/users", label: "Users", icon: Users },
  { href: "/audit-logs", label: "Audit Logs", icon: ShieldCheck },
  { href: "/gis-intelligence", label: "GIS Intelligence", icon: Network },
]

const COLLAPSE_KEY = "move-apayao:sidebar-collapsed"

function NavRow({
  href,
  label,
  Icon,
  isActive,
  collapsed,
  onClick,
  badge,
}: {
  href: string
  label: string
  Icon: React.ElementType
  isActive: boolean
  collapsed: boolean
  onClick: () => void
  badge?: string | null
}) {
  const link = (
    <WouterLink
      href={href}
      onClick={onClick}
      className={cn(
        "relative flex items-center rounded-lg text-sm font-medium transition-colors",
        collapsed ? "justify-center h-10 w-10 mx-auto" : "gap-3 px-3 py-2.5",
        isActive
          ? "bg-sidebar-accent text-sidebar-accent-foreground"
          : "text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground"
      )}
    >
      <Icon className={cn("h-[18px] w-[18px] shrink-0", isActive ? "text-primary" : "text-sidebar-foreground/50")} />
      {!collapsed && <span className="truncate">{label}</span>}
      {badge && (
        <span
          aria-label={`${badge} unacknowledged alerts`}
          className={cn(
            "rounded-full bg-red-600 text-white text-[11px] font-semibold leading-none px-1.5 py-1 min-w-5 text-center",
            collapsed ? "absolute -top-0.5 -right-0.5" : "ml-auto",
          )}
        >
          {badge}
        </span>
      )}
    </WouterLink>
  )

  if (!collapsed) return link

  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

export function Shell({ children }: { children: React.ReactNode }) {
  const [location] = useLocation()
  const [mobileOpen, setMobileOpen] = React.useState(false)
  const [collapsed, setCollapsed] = React.useState(() => {
    if (typeof window === "undefined") return false
    return window.localStorage.getItem(COLLAPSE_KEY) === "1"
  })
  const { user, signOut } = useAuth()
  // One tested matrix (lib/admin-access) decides the nav per role. A municipal
  // admin sees only Drivers; Reports joins it when Task 20 lands.
  const allowedPaths = new Set(navPathsFor(user?.role, { canViewWellness: user?.canViewWellness }))
  const visibleNavItems = navItems.filter((item) => allowedPaths.has(item.href))
  const isMunicipal = user?.role === "municipal_admin"
  const userRoleLabel = roleLabel(user)

  React.useEffect(() => {
    window.localStorage.setItem(COLLAPSE_KEY, collapsed ? "1" : "0")
  }, [collapsed])

  // Badge count comes from the server (Traccar-tracker alerts only). Polled every
  // 60 s, and only while the tab is visible (refetchIntervalInBackground is off).
  const alertParams = { status: "open" as const }
  const { data: openAlerts } = useListTrackerAlerts(alertParams, {
    query: {
      queryKey: getListTrackerAlertsQueryKey(alertParams),
      // Tracker alerts are provincial-only; a municipal admin would get 403.
      enabled: isProvincialAdmin(user?.role),
      refetchInterval: 60_000,
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: true,
    },
  })
  const trackerBadge = badgeLabel(openAlerts?.unacknowledgedOpenCount)

  const initials = (user?.email ?? "?").slice(0, 2).toUpperCase()

  return (
    <div className="min-h-screen bg-background flex flex-col md:flex-row">
      {/* Mobile Header */}
      <header className="md:hidden flex items-center justify-between p-4 border-b border-sidebar-border bg-sidebar text-sidebar-foreground">
        <div className="flex items-center gap-2 font-bold text-xl tracking-tight">
          <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center text-primary-foreground">
            M
          </div>
          MOVE Apayao
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={() => setMobileOpen(!mobileOpen)}
          aria-label={mobileOpen ? "Close menu" : "Open menu"}
          aria-expanded={mobileOpen}
          className="text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
        >
          <Menu className="h-6 w-6" />
        </Button>
      </header>

      {/* Sidebar */}
      <aside
        className={cn(
          "flex-shrink-0 bg-sidebar border-r border-sidebar-border text-sidebar-foreground flex flex-col transition-all duration-200 z-40",
          "fixed inset-y-0 left-0 md:relative md:translate-x-0",
          mobileOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0",
          collapsed ? "md:w-[76px] w-64" : "w-64"
        )}
      >
        {/* Header / brand + collapse toggle */}
        <div
          className={cn(
            "flex items-center gap-2 px-3 pt-4 pb-2",
            collapsed ? "md:flex-col md:gap-3" : "justify-between"
          )}
        >
          <div className={cn("flex items-center gap-2.5 min-w-0", collapsed && "md:justify-center")}>
            <div className="w-8 h-8 rounded-lg bg-primary flex items-center justify-center text-primary-foreground text-sm font-bold shrink-0">
              M
            </div>
            {!collapsed && (
              <span className="font-bold text-lg tracking-tight truncate">
                MOVE <span className="text-primary">Apayao</span>
              </span>
            )}
          </div>

          <Button
            variant="ghost"
            size="icon"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            className="hidden md:inline-flex h-8 w-8 text-sidebar-foreground/60 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground shrink-0"
          >
            <PanelLeft className="h-[18px] w-[18px]" />
          </Button>
        </div>

        {/* Nav */}
        <div className="flex-1 overflow-y-auto overflow-x-hidden py-2 px-2.5 space-y-0.5">
          {!collapsed && (
            <div className="text-[11px] font-semibold text-sidebar-foreground/40 uppercase tracking-wider mb-1.5 px-3 pt-2">
              Control Center
            </div>
          )}
          {visibleNavItems.map((item) => {
            const isActive = location === item.href || (item.href !== "/" && location.startsWith(item.href))
            return (
              <NavRow
                key={item.href}
                href={item.href}
                label={item.label}
                Icon={item.icon}
                isActive={isActive}
                collapsed={collapsed}
                badge={item.href === "/trackers" ? trackerBadge : null}
                onClick={() => setMobileOpen(false)}
              />
            )
          })}
        </div>

        {/* Footer / user */}
        <div className="p-2.5 border-t border-sidebar-border">
          {collapsed ? (
            <div className="flex flex-col items-center gap-1">
              <Tooltip delayDuration={200}>
                <TooltipTrigger asChild>
                  <div className="flex items-center justify-center h-10 w-10 rounded-lg cursor-default">
                    <div className="w-7 h-7 rounded-full bg-sidebar-accent flex items-center justify-center text-[11px] font-semibold">
                      {initials}
                    </div>
                  </div>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                  {user?.email ?? "Admin"}
                </TooltipContent>
              </Tooltip>
              <Tooltip delayDuration={200}>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => signOut()}
                    aria-label="Sign out"
                    className="h-10 w-10 text-sidebar-foreground/50 hover:text-sidebar-foreground hover:bg-sidebar-accent/60"
                  >
                    <LogOut className="h-4 w-4" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent side="right" sideOffset={8}>
                  Sign out
                </TooltipContent>
              </Tooltip>
            </div>
          ) : (
            <div className="flex items-center gap-3 px-2 py-2 rounded-lg text-sm font-medium">
              <div className="w-8 h-8 rounded-full bg-sidebar-accent flex items-center justify-center flex-shrink-0">
                <span className="text-xs font-semibold">{initials}</span>
              </div>
              <div className="flex-1 overflow-hidden">
                <div className="truncate font-semibold text-sidebar-foreground">
                  {userRoleLabel}
                </div>
                <div className="truncate text-xs text-sidebar-foreground/50">{user?.email}</div>
              </div>
              <Button
                variant="ghost"
                size="icon"
                onClick={() => signOut()}
                className="text-sidebar-foreground/60 hover:text-sidebar-foreground hover:bg-sidebar-accent flex-shrink-0"
                title="Sign out"
              >
                <LogOut className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Overlay */}
      {mobileOpen && (
        <div
          className="fixed inset-0 bg-black/50 z-30 md:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Main Content */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-background">
        {/* Part 17: on every page for a role that can see SOS. Keyed by account
            so a new sign-in starts with a fresh "seen" set and sound state. */}
        {user && canSeeSos(user.role) && <SosBanner key={user.id} />}
        {isMunicipal && (
          <header className="flex items-center gap-2 border-b bg-muted/40 px-4 py-2.5 text-sm md:px-8">
            <MapPinned className="h-4 w-4 text-primary" aria-hidden="true" />
            <span className="font-semibold">{userRoleLabel}</span>
            <span className="text-muted-foreground">
              You see and act only on drivers registered in this municipality.
            </span>
          </header>
        )}
        <div className="flex-1 overflow-y-auto p-4 md:p-8">
          <div className="mx-auto max-w-7xl">
            {children}
          </div>
        </div>
      </main>
    </div>
  )
}
