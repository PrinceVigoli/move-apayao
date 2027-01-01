import { useEffect, useRef } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import type { AdminSosListResponse } from "@workspace/api-client-react"
import { useLocation } from "wouter"
import { isDownloading } from "@/lib/file-download"
import { askNewestVersion, filesArrive, loadVersion, versionIn } from "@/lib/new-version"
import { isSigningOut } from "@/lib/session"
import { isLongTaken } from "@/lib/sos"
import { SOS_LIST_QUERY } from "@/lib/sos-list-query"

/** Who was away for so long does not mind that the page begins anew. */
const AWAY_MS = 60_000

/** An open window, list to choose from or short message, and what says itself that it must not vanish. */
const KEEPS_PAGE = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="listbox"]',
  '[role="menu"]',
  "[data-swipe-direction]",
]
  .map((thing) => `${thing}[data-state="open"]`)
  .concat("[data-keeps-page]")
  .join()

/**
 * In Chrome and Edge a page that begins anew may make a sound when somebody clicked before. Firefox and Safari want a
 * new click: who clicks there, leaves and trusts in the alarm would not hear the next SOS.
 */
const wouldNotRing = () => !("userAgentData" in navigator) && navigator.userActivation?.hasBeenActive !== false

/** True while a page that begins anew would take something away from somebody, or from an SOS. */
function isBusy(client: QueryClient): boolean {
  const sos = client.getQueryData<AdminSosListResponse>(SOS_LIST_QUERY.queryKey)
  return (
    // One that was taken and then forgotten doesn't count: it would keep the old version in every office for days.
    (sos?.items.some((one) => !isLongTaken(one, sos.serverTime)) ?? false) ||
    wouldNotRing() ||
    client.isMutating() > 0 ||
    isDownloading() ||
    isSigningOut() ||
    document.querySelector(KEEPS_PAGE) !== null ||
    // Who guards changes that are not saved answers as if the tab were about to close (hooks/use-unsaved-changes.ts).
    !window.dispatchEvent(new Event("beforeunload", { cancelable: true }))
  )
}

/**
 * Brings the newest version of this page after an update, without a word and without a press on F5: when the page
 * opens (it can come out of the browser's own store), when somebody comes back to it, and when they open another page.
 *
 * Never while nobody is there: as long as a page begins anew no SOS can ring, and if that went wrong at night nobody
 * would see it. Never while somebody is in the middle of something: then the next page brings it.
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
    /** It did not work, or nobody saw the page any more: then the next look at it counts, after however short a time. */
    let isMissed = false
    /** When somebody was here last. */
    let seenAt = 0
    const isHidden = () => document.visibilityState === "hidden"
    const mustStay = () => isOver || typed.current || isBusy(client)

    /** False: it has to be tried again. */
    const bringNewest = async () => {
      const newest = await askNewestVersion()
      if (newest === null) return false
      if (newest === own || mustStay()) return true
      if (!(await filesArrive(newest)) || isHidden()) return false
      if (!mustStay()) loadVersion(newest)
      return true
    }
    const ask = () => {
      if (isAsking) return
      isAsking = true
      void bringNewest().then((isDone) => {
        isAsking = false
        isMissed = !isDone
      })
    }
    look.current = () => {
      seenAt = Date.now()
      ask()
    }

    let awaySince = isHidden() ? Date.now() : null
    // The browser tells of the tab and of the window, one after the other.
    const onChange = ({ type }: Event) => {
      if (isHidden() || type === "blur") {
        awaySince ??= Date.now()
        return
      }
      const isBack = awaySince !== null && Math.abs(Date.now() - awaySince) >= AWAY_MS
      awaySince = null
      if (isBack || isMissed) look.current()
    }
    // A computer that wakes up has no internet for a moment. Much later nobody may be there any more.
    const onOnline = () => {
      if (isMissed && Math.abs(Date.now() - seenAt) < AWAY_MS) ask()
    }
    const onType = () => void (typed.current = true)
    document.addEventListener("visibilitychange", onChange)
    window.addEventListener("blur", onChange)
    window.addEventListener("focus", onChange)
    window.addEventListener("online", onOnline)
    document.addEventListener("input", onType, { capture: true })
    document.addEventListener("change", onType, { capture: true })
    return () => {
      isOver = true
      document.removeEventListener("visibilitychange", onChange)
      window.removeEventListener("blur", onChange)
      window.removeEventListener("focus", onChange)
      window.removeEventListener("online", onOnline)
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
