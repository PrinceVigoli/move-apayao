import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Link } from "wouter"
import type { AdminSos } from "@workspace/api-client-react"
import { BellRing, Siren, Volume2, VolumeX } from "lucide-react"
import { Button } from "@/components/ui/button"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { SosFeedWarning, useSosFeed } from "@/components/sos-feed"
import { createSosSound } from "@/lib/sos-sound"
import {
  SOS_LIST_PATH,
  SOS_MUTE_KEY,
  detectNewSos,
  sosAnnouncement,
  sosBannerState,
  sosDetailPath,
  sosRepeatDue,
  sosSoundDecision,
  sosTitle,
} from "@/lib/sos"

/** At most this many SOS rows in the banner; the rest are on the SOS page. */
const MAX_ROWS = 5

function readMuted(): boolean {
  try {
    return window.localStorage.getItem(SOS_MUTE_KEY) === "1"
  } catch {
    return false
  }
}

function prefersReducedMotion(): boolean {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches
  } catch {
    return false
  }
}

/**
 * The global SOS banner (Part 17): shown on every page to a role that can see
 * SOS. It drives the 10 s poll of `GET /admin/sos/active` from the shared SOS
 * clock (a Web Worker timer, so a background tab keeps polling; polling, not
 * push, is the source of truth) and stays up until each SOS is acknowledged
 * or resolved. A new SOS plays a short tone, which then repeats every minute
 * until the SOS is acknowledged (or sound is muted); it also flashes the tab
 * title and is announced once to screen readers. A failed or old feed shows a warning
 * strip, so it never reads as "no SOS".
 */
export function SosBanner() {
  const { data, health, now } = useSosFeed({ drive: true })
  const items: AdminSos[] = data?.items ?? []
  // "n min ago" is on the server clock, so it moves with each 10 s poll.
  const banner = sosBannerState(items, data?.serverTime ?? new Date().toISOString())
  const openCount = banner.open.length

  // --- sound -------------------------------------------------------------
  const sound = useMemo(() => createSosSound(), [])
  const [muted, setMuted] = useState(readMuted)
  // An SOS arrived while audio was blocked; play it on the next click or key.
  const pendingSound = useRef(false)
  const latest = useRef({ muted, openCount })
  latest.current = { muted, openCount }
  // When the tone last played (any reason); the 60 s repeat counts from here.
  const lastPlayedAt = useRef<number | null>(null)
  const playTone = useCallback(() => {
    if (sound.play()) lastPlayedAt.current = Date.now()
  }, [sound])

  useEffect(() => {
    // Succeeds when the page already had a gesture (e.g. the sign-in click).
    void sound.unlock()
    return () => sound.stop()
  }, [sound])

  // Browsers block audio until a click or key press, and an AudioContext can
  // be suspended again later (Safari "interrupted"). Every gesture re-checks:
  // if audio is not running, resume it and play an alert still pending.
  useEffect(() => {
    const onGesture = () => {
      if (sound.isUnlocked()) return
      void sound.unlock().then((ok) => {
        if (!ok) return
        const { muted, openCount } = latest.current
        if (pendingSound.current && !muted && openCount > 0) playTone()
        pendingSound.current = false
      })
    }
    document.addEventListener("pointerdown", onGesture, true)
    document.addEventListener("keydown", onGesture, true)
    return () => {
      document.removeEventListener("pointerdown", onGesture, true)
      document.removeEventListener("keydown", onGesture, true)
    }
  }, [sound, playTone])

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
    if (decision === "play") playTone()
    if (decision === "wait-for-unlock") pendingSound.current = true
  }, [data, sound, playTone])

  // Nothing waiting for an admin any more: stop the tone and drop a pending one.
  useEffect(() => {
    if (openCount === 0) {
      sound.stop()
      pendingSound.current = false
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

  // Read on every render (the SOS clock re-renders each second), never cached:
  // the context may have been suspended since the last gesture.
  const audioRunning = sound.isUnlocked()
  const soundBlocked = !muted && openCount > 0 && !audioRunning

  // Audio can start running without our gesture handler (the mount-time
  // unlock resolving late, or the browser resuming a suspended context): play
  // an alert that was waiting for it, once.
  useEffect(() => {
    if (!audioRunning || !pendingSound.current) return
    pendingSound.current = false
    if (!latest.current.muted && latest.current.openCount > 0) playTone()
  }, [audioRunning, sound, playTone])

  // --- repeat every minute until acknowledged --------------------------------------
  // Rides the SOS clock's 1 s tick (a Web Worker timer, so a background tab
  // keeps repeating) and needs no timer of its own to clean up. `openCount`
  // comes from the polled data, so an acknowledge in another tab, or by
  // another admin, stops the repeat here too, once the next poll shows it.
  useEffect(() => {
    if (openCount === 0 || muted) {
      // Nothing to repeat: forget the last play, so unmuting or the next SOS
      // starts a fresh minute instead of bursting.
      lastPlayedAt.current = null
      return
    }
    const at = Date.now()
    if (lastPlayedAt.current === null) {
      lastPlayedAt.current = at
      return
    }
    const input = { openCount, muted, lastPlayedAt: lastPlayedAt.current, now: at }
    if (sosRepeatDue({ ...input, unlocked: audioRunning })) {
      playTone()
    } else if (!audioRunning && sosRepeatDue({ ...input, unlocked: true })) {
      // Due but audio is locked again: one pending play, on the next gesture.
      pendingSound.current = true
    }
  }, [now, openCount, muted, audioRunning, playTone])

  // --- tab title flash, on the SOS clock's 1 s tick -----------------------------
  const baseTitle = useRef<string | null>(null)
  const reducedMotion = useMemo(prefersReducedMotion, [])
  useEffect(() => {
    if (openCount === 0) {
      if (baseTitle.current !== null) {
        document.title = baseTitle.current
        baseTitle.current = null
      }
      return
    }
    if (baseTitle.current === null) baseTitle.current = document.title
    // Reduced motion: a steady "(n) SOS!" title instead of a flashing one.
    const tick = reducedMotion ? 0 : Math.floor(now / 1_000)
    document.title = sosTitle(baseTitle.current, openCount, tick)
  }, [now, openCount, reducedMotion])
  useEffect(
    () => () => {
      if (baseTitle.current !== null) document.title = baseTitle.current
    },
    [],
  )

  // --- actions -------------------------------------------------------------
  const [action, setAction] = useState<SosActionRequest | null>(null)
  const closeAction = useCallback(() => setAction(null), [])

  const liveRegion = (
    <div role="alert" className="sr-only">
      {announcement.text && <span key={announcement.seq}>{announcement.text}</span>}
    </div>
  )

  const muteButton = (
    <Button
      size="sm"
      variant="ghost"
      onClick={toggleMute}
      aria-pressed={muted}
      className={
        openCount > 0
          ? "h-8 gap-1.5 text-white hover:bg-white/15 hover:text-white"
          : "h-7 gap-1.5 text-current hover:bg-black/5"
      }
    >
      {muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
      {muted ? (openCount > 0 ? "Sound off" : "Turn SOS sound on") : "Mute sound"}
    </Button>
  )

  if (openCount === 0) {
    return (
      <>
        {liveRegion}
        <SosFeedWarning message={health.message} />
        {banner.handlingCount > 0 && (
          <div className="flex items-center gap-2 border-b border-warning/25 bg-warning/10 px-4 py-2 text-sm text-warning md:px-8">
            <BellRing className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>
              {banner.handlingCount === 1 ? "1 acknowledged SOS is" : `${banner.handlingCount} acknowledged SOS are`} still
              open.
            </span>
            <Link href={SOS_LIST_PATH} className="ml-auto font-semibold underline underline-offset-2">
              View
            </Link>
          </div>
        )}
        {/* A mute left on from an earlier day must not silently swallow the next alarm. */}
        {muted && (
          <div className="flex items-center gap-2 border-b bg-muted/60 px-4 py-1.5 text-sm text-muted-foreground md:px-8">
            <VolumeX className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>SOS sound is off. New SOS alerts will only show here and in the tab title.</span>
            <span className="ml-auto">{muteButton}</span>
          </div>
        )}
        <SosActionDialog request={action} onClose={closeAction} />
      </>
    )
  }

  const rows = banner.open.slice(0, MAX_ROWS)
  const hidden = banner.open.length - rows.length

  return (
    <>
      {liveRegion}
      <SosFeedWarning message={health.message} />
      <section aria-label="Open SOS alerts" className="border-b border-black/20 bg-destructive-strong px-4 py-3 text-white md:px-8 dark:bg-destructive">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Siren className="h-5 w-5 shrink-0 motion-safe:animate-pulse" aria-hidden="true" />
          <p className="font-bold">{banner.headline}</p>
          {openCount === 1 && (
            <SosRowActions
              id={rows[0]!.id}
              onAcknowledge={() => setAction({ id: rows[0]!.id, action: "acknowledge", label: rows[0]!.line })}
            />
          )}
          <div className="ml-auto flex items-center gap-2">
            <span role="status" aria-live="polite">
              {soundBlocked && (
                <span className="rounded bg-white/15 px-2 py-1 text-xs font-medium">
                  Click anywhere or press any key to enable SOS sound
                </span>
              )}
            </span>
            {muteButton}
          </div>
        </div>
        {openCount > 1 && (
          <ul className="mt-2 space-y-1.5">
            {rows.map((row) => (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md bg-black/15 px-3 py-1.5 text-sm">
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
