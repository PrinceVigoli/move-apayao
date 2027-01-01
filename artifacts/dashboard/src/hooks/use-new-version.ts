import { useEffect, useRef } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { useLocation } from "wouter"
import { askNewestVersion, loadVersion, versionIn } from "@/lib/new-version"
import { isSigningOut } from "@/lib/session"
import { SOS_LIST_QUERY } from "@/lib/sos-list-query"

/** Who was away for so long does not mind that the page begins anew. */
const AWAY_MS = 60_000

/** A window, a list to choose from or a short message. One that fades out is "closed" and does not count. */
const OPEN_NOW = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="listbox"]',
  '[role="menu"]',
  "[data-swipe-direction]",
]
  .map((thing) => `${thing}:not([data-state="closed"])`)
  .join()

/** True while a page that begins anew would take something away from somebody, or from an SOS. */
function isBusy(client: QueryClient): boolean {
  return (
    (client.getQueryData<{ items: unknown[] }>(SOS_LIST_QUERY.queryKey)?.items.length ?? 0) > 0 ||
    client.isMutating() > 0 ||
    isSigningOut() ||
    document.querySelector(OPEN_NOW) !== null ||
    // Who guards changes that are not saved answers as if the tab were about to close (hooks/use-unsaved-changes.ts).
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  )
}

/**
 * Brings the newest version of this page after an update, without a word and without a press on F5: when the page
 * opens (it can come out of the browser's own store), when somebody comes back to it, and when they open another page.
 *
 * Never while nobody is there: in some browsers a page that begins anew makes no sound before the first click, and
 * then an SOS at night would not ring. Never while somebody is in the middle of something: then the next page brings it.
 */
export function useNewVersion(): void {
  const client = useQueryClient()
  const [path] = useLocation()
  /** Something was typed or chosen on the page that is open now. */
  const typed = useRef(false)
  const look = useRef(() => {})

  useEffect(() => {
    const own = versionIn(document.head.outerHTML)
    if (own === null) return
    let isAsking = false
    let isOver = false
    look.current = () => {
      if (isAsking || isOver) return
      isAsking = true
      void askNewestVersion().then((newest) => {
        isAsking = false
        if (isOver || newest === null || newest === own || typed.current || isBusy(client)) return
        loadVersion(newest)
      })
    }

    const isHidden = () => document.visibilityState === "hidden"
    let awaySince = isHidden() ? Date.now() : null
    // The browser tells of the tab and of the window, one after the other.
    const onChange = ({ type }: Event) => {
      if (isHidden() || type === "blur") {
        awaySince ??= Date.now()
        return
      }
      const isBack = awaySince !== null && Math.abs(Date.now() - awaySince) >= AWAY_MS
      awaySince = null
      if (isBack) look.current()
    }
    const onType = () => void (typed.current = true)
    document.addEventListener("visibilitychange", onChange)
    window.addEventListener("blur", onChange)
    window.addEventListener("focus", onChange)
    document.addEventListener("input", onType, { capture: true })
    document.addEventListener("change", onType, { capture: true })
    return () => {
      isOver = true
      document.removeEventListener("visibilitychange", onChange)
      window.removeEventListener("blur", onChange)
      window.removeEventListener("focus", onChange)
      document.removeEventListener("input", onType, { capture: true })
      document.removeEventListener("change", onType, { capture: true })
    }
  }, [client])

  // The first page too.
  useEffect(() => {
    typed.current = false
    look.current()
  }, [path])
}
