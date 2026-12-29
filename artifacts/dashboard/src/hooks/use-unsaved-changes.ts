import { useEffect } from "react"
import { isInAppPageChange } from "@/lib/unsaved-changes"

/**
 * While `active`, warns before the page is left with unsaved changes:
 * - closing or reloading the tab, or following a link to another site, gets
 *   the browser's own "Leave site?" prompt (beforeunload);
 * - a click on a link to another dashboard page (the sidebar) asks with a
 *   confirm dialog first, and so does a button marked `data-leaves-page`
 *   ("Sign out"). The listener runs in the capture phase, before the router's
 *   own link handler, and cancels the click when the admin stays.
 *
 * The browser's Back button is not covered (the router cannot hold it).
 */
export function useUnsavedChangesGuard(active: boolean, message: string) {
  useEffect(() => {
    if (!active) return

    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      // Older browsers need returnValue set to show the prompt.
      event.returnValue = ""
    }

    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented) return
      const target = event.target instanceof Element ? event.target : null
      if (target?.closest("[data-leaves-page]") && !window.confirm(message)) {
        event.preventDefault()
        event.stopPropagation()
        return
      }
      const anchor = target?.closest("a[href]")
      if (!(anchor instanceof HTMLAnchorElement)) return
      const leaving = isInAppPageChange(
        {
          href: anchor.href,
          target: anchor.target,
          download: anchor.hasAttribute("download"),
          button: event.button,
          modifier: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
        },
        window.location.href,
      )
      if (leaving && !window.confirm(message)) {
        event.preventDefault()
        event.stopPropagation()
      }
    }

    window.addEventListener("beforeunload", onBeforeUnload)
    document.addEventListener("click", onClick, true)
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload)
      document.removeEventListener("click", onClick, true)
    }
  }, [active, message])
}
