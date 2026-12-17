import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link } from "wouter"
import { getListActiveSosQueryKey, useListActiveSos, type AdminSos } from "@workspace/api-client-react"
import { BellRing, Siren, Volume2, VolumeX, WifiOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { createSosSound } from "@/lib/sos-sound"
import {
  SOS_LIST_PATH,
  SOS_MUTE_KEY,
  SOS_POLL_MS,
  detectNewSos,
  sosAnnouncement,
  sosBannerState,
  sosDetailPath,
  sosSoundDecision,
  sosTitle,
} from "@/lib/sos"

/** At most this many SOS rows in the banner; the rest are on the SOS page. */
const MAX_ROWS = 5
const TITLE_FLASH_MS = 1_000

function readMuted(): boolean {
  try {
    return window.localStorage.getItem(SOS_MUTE_KEY) === "1"
  } catch {
    return false
  }
}

/**
 * The global SOS banner (Part 17): shown on every page to a role that can see
 * SOS. It polls `GET /admin/sos/active` every 10 s, also while the tab is in
 * the background (polling, not push, is the source of truth), and stays up
 * until each SOS is acknowledged or resolved. A new SOS plays a short tone
 * once, flashes the tab title and is announced once to screen readers.
 */
export function SosBanner() {
  const { data, isError } = useListActiveSos({
    query: {
      queryKey: getListActiveSosQueryKey(),
      refetchInterval: SOS_POLL_MS,
      refetchIntervalInBackground: true,
      refetchOnWindowFocus: true,
      retry: 1,
    },
  })
  const items: AdminSos[] = data?.items ?? []
  // "n min ago" is on the server clock, so it moves with each 10 s poll.
  const banner = sosBannerState(items, data?.serverTime ?? new Date().toISOString())
  const openCount = banner.open.length

  // --- sound -------------------------------------------------------------
  const sound = useMemo(() => createSosSound(), [])
  const [muted, setMuted] = useState(readMuted)
  const [unlocked, setUnlocked] = useState(false)
  const [waitingForClick, setWaitingForClick] = useState(false)
  const latest = useRef({ muted, openCount, waitingForClick })
  latest.current = { muted, openCount, waitingForClick }

  useEffect(() => () => sound.stop(), [sound])

  // Browsers block audio until a click or key press. Unlock on the first one
  // anywhere; if an SOS arrived meanwhile and is still open, play it then.
  useEffect(() => {
    if (unlocked) return
    const onGesture = () => {
      void sound.unlock().then((ok) => {
        if (!ok) return
        const { waitingForClick, muted, openCount } = latest.current
        if (waitingForClick && !muted && openCount > 0) sound.play()
        setWaitingForClick(false)
        setUnlocked(true)
      })
    }
    document.addEventListener("pointerdown", onGesture, true)
    document.addEventListener("keydown", onGesture, true)
    return () => {
      document.removeEventListener("pointerdown", onGesture, true)
      document.removeEventListener("keydown", onGesture, true)
    }
  }, [sound, unlocked])

  // --- new-SOS detection: one sound and one announcement per new id --------
  const seen = useRef<Set<number>>(new Set())
  const [announcement, setAnnouncement] = useState({ seq: 0, text: "" })

  useEffect(() => {
    if (!data) return
    const { newOpenIds, seen: next } = detectNewSos(seen.current, data.items)
    seen.current = next
    if (newOpenIds.length > 0) {
      const fresh = data.items.filter((item) => newOpenIds.includes(item.id))
      setAnnouncement((prev) => ({ seq: prev.seq + 1, text: sosAnnouncement(fresh) }))
    }
    const decision = sosSoundDecision({ newOpenIds, muted: latest.current.muted, unlocked: sound.isUnlocked() })
    if (decision === "play") sound.play()
    if (decision === "wait-for-unlock") setWaitingForClick(true)
  }, [data, sound])

  // Nothing waiting for an admin any more: stop the tone and the click prompt.
  useEffect(() => {
    if (openCount === 0) {
      sound.stop()
      setWaitingForClick(false)
    }
  }, [openCount, sound])

  const toggleMute = useCallback(() => {
    setMuted((was) => {
      const next = !was
      try {
        window.localStorage.setItem(SOS_MUTE_KEY, next ? "1" : "0")
      } catch {
        // Private mode: the choice lasts for this page only.
      }
      if (next) sound.stop()
      return next
    })
  }, [sound])

  // --- tab title flash ------------------------------------------------------
  useEffect(() => {
    if (openCount === 0) return
    const base = document.title
    let tick = 0
    document.title = sosTitle(base, openCount, tick)
    const timer = window.setInterval(() => {
      tick += 1
      document.title = sosTitle(base, openCount, tick)
    }, TITLE_FLASH_MS)
    return () => {
      window.clearInterval(timer)
      document.title = base
    }
  }, [openCount])

  // --- actions -------------------------------------------------------------
  const [action, setAction] = useState<SosActionRequest | null>(null)
  const closeAction = useCallback(() => setAction(null), [])

  const liveRegion = (
    <div role="alert" className="sr-only">
      {announcement.text && <span key={announcement.seq}>{announcement.text}</span>}
    </div>
  )

  if (openCount === 0) {
    return (
      <>
        {liveRegion}
        {isError && !data ? (
          <div className="flex items-center gap-2 border-b bg-amber-50 px-4 py-2 text-sm text-amber-900 md:px-8 dark:bg-amber-950/40 dark:text-amber-200">
            <WifiOff className="h-4 w-4 shrink-0" aria-hidden="true" />
            Can't check for SOS alerts right now. Retrying every 10 seconds.
          </div>
        ) : banner.handlingCount > 0 ? (
          <div className="flex items-center gap-2 border-b bg-amber-50 px-4 py-2 text-sm text-amber-900 md:px-8 dark:bg-amber-950/40 dark:text-amber-200">
            <BellRing className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {banner.handlingCount === 1 ? "1 acknowledged SOS is" : `${banner.handlingCount} acknowledged SOS are`} still
              open.
            </span>
            <Link href={SOS_LIST_PATH} className="ml-auto font-semibold underline underline-offset-2">
              View
            </Link>
          </div>
        ) : null}
        <SosActionDialog request={action} onClose={closeAction} />
      </>
    )
  }

  const rows = banner.open.slice(0, MAX_ROWS)
  const hidden = banner.open.length - rows.length

  return (
    <>
      {liveRegion}
      <section aria-label="Open SOS alerts" className="border-b border-red-800 bg-red-600 px-4 py-3 text-white md:px-8">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Siren className="h-5 w-5 shrink-0 animate-pulse" aria-hidden="true" />
          <p className="font-bold">{banner.headline}</p>
          {openCount === 1 && (
            <SosRowActions
              id={rows[0]!.id}
              onAcknowledge={() => setAction({ id: rows[0]!.id, action: "acknowledge", label: rows[0]!.line })}
            />
          )}
          <div className="ml-auto flex items-center gap-2">
            {waitingForClick && !muted && !unlocked && (
              <span className="rounded bg-white/15 px-2 py-1 text-xs font-medium">
                Click anywhere to enable SOS sound
              </span>
            )}
            <Button
              size="sm"
              variant="ghost"
              onClick={toggleMute}
              aria-pressed={muted}
              className="h-8 gap-1.5 text-white hover:bg-white/15 hover:text-white"
            >
              {muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
              {muted ? "Sound off" : "Mute sound"}
            </Button>
          </div>
        </div>
        {openCount > 1 && (
          <ul className="mt-2 space-y-1.5">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-red-700/60 px-3 py-1.5 text-sm">
                <span className="font-medium">{row.line}</span>
                <SosRowActions
                  id={row.id}
                  onAcknowledge={() => setAction({ id: row.id, action: "acknowledge", label: row.line })}
                />
              </li>
            ))}
            {hidden > 0 && (
              <li className="text-sm">
                <Link href={SOS_LIST_PATH} className="font-semibold underline underline-offset-2">
                  and {hidden} more: see all SOS
                </Link>
              </li>
            )}
          </ul>
        )}
      </section>
      <SosActionDialog request={action} onClose={closeAction} />
    </>
  )
}

function SosRowActions({ id, onAcknowledge }: { id: number; onAcknowledge: () => void }) {
  return (
    <span className="flex items-center gap-2">
      <Button asChild size="sm" variant="secondary" className="h-8">
        <Link href={sosDetailPath(id)}>Open</Link>
      </Button>
      <Button size="sm" variant="outline" className="h-8 border-white/70 bg-transparent text-white hover:bg-white/15 hover:text-white" onClick={onAcknowledge}>
        Acknowledge
      </Button>
    </span>
  )
}
