import * as React from "react"
import { ChevronRight } from "lucide-react"
import { cn } from "@/lib/utils"
import { isItemActive, type NavItemDef } from "@/lib/nav"
import { numberBehind } from "@/lib/what-waits"
import { MORE_ICON } from "./nav-icons"
import { NavLineContent, NavLineTooltip, NavRows, navLineClass, type NavState } from "./nav-row"

/** Scrolls the menu, never the page, until `part` is in sight, and only so far that `top` stays in sight. */
function bringIntoView(menu: Element, part: Element, top = part) {
  const edge = menu.getBoundingClientRect()
  const below = part.getBoundingClientRect().bottom - edge.bottom
  const room = top.getBoundingClientRect().top - edge.top
  menu.scrollTop += Math.min(Math.max(below, 0), room)
}

/**
 * The pages that the office needs less often. The list is open while one of them
 * is shown; pressing "More" changes that until another page is shown, so the menu
 * is short again by itself. `onSwitched`: other lines stand under the pointer now.
 */
export function NavMore({
  items,
  onSwitched,
  ...state
}: NavState & { items: readonly NavItemDef[]; onSwitched?: () => void }) {
  const { location, collapsed, numbers } = state
  const listId = React.useId()
  const button = React.useRef<HTMLButtonElement>(null)
  const list = React.useRef<HTMLUListElement>(null)
  const focusInList = React.useRef(false)

  const behind = items.some((item) => isItemActive(location, item))
  const [page, setPage] = React.useState(location)
  const [pressed, setPressed] = React.useState<boolean | null>(null)
  if (page !== location) {
    setPage(location)
    setPressed(null)
  }
  const open = pressed ?? behind

  React.useLayoutEffect(() => {
    onSwitched?.()
    if (open || !focusInList.current) return
    // Back in the browser takes the list away with the entry that has the focus.
    focusInList.current = false
    button.current?.focus({ preventScroll: true })
  }, [open, onSwitched])

  React.useLayoutEffect(() => {
    const menu = button.current?.closest("nav")
    if (!menu || !list.current) return
    if (pressed) bringIntoView(menu, list.current, button.current!)
    const shown = list.current.querySelector("[aria-current]")
    if (shown) bringIntoView(menu, shown)
  }, [open, location])

  const pages = items.map(({ href }) => href)
  const line = {
    label: "More",
    Icon: MORE_ICON,
    isActive: behind && !open,
    collapsed,
    number: open ? null : numberBehind(numbers, pages),
  }
  return (
    <>
      <NavLineTooltip {...line}>
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setPressed(!open)}
          className={navLineClass(line)}
        >
          <NavLineContent {...line} />
          {!collapsed && (
            <ChevronRight
              className={cn("h-4 w-4 shrink-0 transition-transform", open && "rotate-90")}
              aria-hidden="true"
            />
          )}
        </button>
      </NavLineTooltip>
      {open && (
        <ul
          ref={list}
          id={listId}
          onFocus={() => {
            focusInList.current = true
          }}
          onBlur={() => {
            focusInList.current = false
          }}
          className="mt-0.5 space-y-0.5 short:mt-0 short:space-y-0"
        >
          <NavRows items={items} {...state} />
        </ul>
      )}
    </>
  )
}
