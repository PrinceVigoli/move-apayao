import * as React from "react"
import { Link as WouterLink } from "wouter"
import { cn } from "@/lib/utils"
import { isItemActive, type NavItemDef } from "@/lib/nav"
import type { MenuNumber, MenuNumbers } from "@/lib/what-waits"
import { CountBadge } from "./count-badge"
import { navIcon } from "./nav-icons"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip"

/** What every part of the menu needs to know. */
export interface NavState {
  location: string
  /** The narrow menu shows only the signs. */
  collapsed: boolean
  numbers: MenuNumbers
  onNavigate?: () => void
}

interface NavLine {
  label: string
  Icon: React.ElementType
  isActive: boolean
  collapsed: boolean
  number?: MenuNumber | null
}

/** The look of one line of the menu: a link, or the button "More". */
export function navLineClass({ isActive, collapsed }: NavLine): string {
  return cn(
    "relative flex items-center rounded-lg text-sm font-medium transition-colors outline-none",
    "focus-visible:ring-2 focus-visible:ring-sidebar-ring",
    collapsed
      ? "mx-auto h-10 w-10 justify-center short:h-7"
      : "min-h-11 w-full gap-2.5 px-2.5 py-2 text-left md:min-h-0 short:py-1",
    isActive
      ? "bg-sidebar-accent text-sidebar-accent-foreground before:absolute before:inset-y-1.5 before:-left-2.5 before:w-1 before:rounded-r-full before:bg-sidebar-primary before:content-['']"
      : "text-sidebar-foreground/70 hover:bg-sidebar-accent/60 hover:text-sidebar-foreground",
  )
}

export function NavLineContent({ label, Icon, isActive, collapsed, number }: NavLine) {
  return (
    <>
      <Icon
        className={cn("h-[18px] w-[18px] shrink-0", isActive ? "text-sidebar-primary" : "text-sidebar-foreground/55")}
        aria-hidden="true"
      />
      {/* Too long for its line, a word goes on in the next one and is never cut off. */}
      <span className={collapsed ? "sr-only" : "flex-1"}>{label}</span>
      {number && (
        <CountBadge
          count={number.count}
          tone={number.tone}
          label={() => number.label}
          title={collapsed ? undefined : number.label}
          className={cn(
            // The yellow of the pages is a dark one, for a light ground.
            number.tone === "warning" && "bg-sidebar-primary text-sidebar-primary-foreground",
            // In a low window the lines stand close together, and in the corner it would seem to belong to the sign above.
            collapsed &&
              "absolute -right-1 -top-1 ring-2 ring-sidebar short:-right-3 short:top-1/2 short:-translate-y-1/2",
          )}
        />
      )}
    </>
  )
}

/** In the narrow menu the words stand beside the sign when somebody points at it. */
export function NavLineTooltip({ label, collapsed, number, children }: NavLine & { children: React.ReactNode }) {
  if (!collapsed) return children
  return (
    <Tooltip delayDuration={200}>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8}>
        {number ? `${label}. ${number.label}` : label}
      </TooltipContent>
    </Tooltip>
  )
}

/** One page in the menu. */
export function NavRow({ href, onNavigate, ...line }: NavLine & { href: string; onNavigate?: () => void }) {
  return (
    <NavLineTooltip {...line}>
      <WouterLink
        href={href}
        onClick={onNavigate}
        aria-current={line.isActive ? "page" : undefined}
        className={navLineClass(line)}
      >
        <NavLineContent {...line} />
      </WouterLink>
    </NavLineTooltip>
  )
}

/** Some pages in the menu, as entries of a list. */
export function NavRows({
  items,
  location,
  collapsed,
  numbers,
  onNavigate,
}: NavState & { items: readonly NavItemDef[] }) {
  return items.map((item) => (
    <li key={item.href}>
      <NavRow
        href={item.href}
        label={item.label}
        Icon={navIcon(item.href)}
        isActive={isItemActive(location, item)}
        collapsed={collapsed}
        number={numbers[item.href]}
        onNavigate={onNavigate}
      />
    </li>
  ))
}
