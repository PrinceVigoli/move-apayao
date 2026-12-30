import { useEffect, useRef } from "react"
import { Link, useLocation, useSearch } from "wouter"
import { choicesIn } from "@/hooks/use-address-choices"
import { canOpenPath } from "@/lib/admin-access"
import { useAuth } from "@/lib/auth-context"
import { cn } from "@/lib/utils"
import { CountBadge } from "./count-badge"
import { useWaiting } from "./waits-box"

/** The two lists on the page Drivers, as they stand in its address. */
export const DRIVER_LISTS = ["fleet", "applications"] as const

export const PEOPLE = {
  drivers: { href: "/drivers", label: "Drivers" },
  newDrivers: { href: "/drivers?tab=applications", label: "New drivers" },
  accounts: { href: "/users", label: "All accounts" },
}

/**
 * The tab that somebody has just pressed. All accounts is a page of its own: the
 * pressed link goes with its page, and the keyboard would begin at the top again.
 */
let pressed: string | null = null

/**
 * The row under the title of Drivers and of All accounts: links that look like
 * tabs, because they open two pages. An account sees only what it may open.
 */
export function PeopleTabs() {
  const { user } = useAuth()
  const [path] = useLocation()
  const { tab } = choicesIn(useSearch(), { tab: DRIVER_LISTS })
  const waiting = useWaiting(PEOPLE.drivers.href)
  const current =
    path === PEOPLE.accounts.href ? PEOPLE.accounts : tab === "applications" ? PEOPLE.newDrivers : PEOPLE.drivers

  const currentLink = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    const isWanted = pressed === current.href
    pressed = null
    // Whoever has gone on with the keyboard while the page was loading is left alone.
    const active = document.activeElement
    if (isWanted && (!active || active === document.body)) currentLink.current?.focus({ preventScroll: true })
  }, [current])

  return (
    <nav aria-label="People">
      <ul className="flex flex-wrap gap-1 rounded-xl bg-muted p-1 sm:inline-flex">
        {Object.values(PEOPLE)
          .filter(({ href }) => canOpenPath(user?.role, href))
          .map((one) => (
            <li key={one.href} className="flex-auto sm:flex-none">
              <Link
                ref={one === current ? currentLink : undefined}
                href={one.href}
                replace={one === current}
                onClick={() => {
                  pressed = one === current ? null : one.href
                }}
                aria-current={one === current ? "page" : undefined}
                className={cn(
                  "flex min-h-11 items-center justify-center gap-2 rounded-lg px-2 text-sm font-semibold transition-colors sm:min-h-10 sm:px-4",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  one === current ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {one.label}
                {one === PEOPLE.newDrivers && waiting && (
                  <CountBadge
                    count={waiting.count}
                    label={() => waiting.label}
                    title={waiting.label}
                    // The bright yellow of the menu, so that both numbers look the same.
                    className="bg-sidebar-primary text-sidebar-primary-foreground"
                  />
                )}
              </Link>
            </li>
          ))}
      </ul>
    </nav>
  )
}
