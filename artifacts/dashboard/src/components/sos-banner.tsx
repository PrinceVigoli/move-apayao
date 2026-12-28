import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { Link } from "wouter"
import type { AdminSos } from "@workspace/api-client-react"
import { BellRing, Siren, Volume2, VolumeX } from "lucide-react"
import { Button } from "@/components/ui/button"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { SosFeedWarning, useSosFeed } from "@/components/sos-feed"
import { SosSoundLine, SteadyText, WARNING_LINE } from "@/components/sos-sound-line"
import { keepTabAwake } from "@/lib/awake-tab"
import { alarmLine } from "@/lib/sos-alarm"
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
  type SosBannerItem,
} from "@/lib/sos"
import { cn } from "@/lib/utils"

/** At most this many SOS rows in the banner; the rest are on the SOS page. */
const MAX_ROWS = 5

/** A finger on a touch screen counts only when it is up again, and that is the click. */
const GESTURES = ["pointerdown", "keydown", "click"] as const

function readMuted(): boolean {
  try {
    return window.localStorage.getItem(SOS_MUTE_KEY) === "1"
  } catch {
    return false
  }
}

function saveMuted(muted: boolean): void {
  try {
    window.localStorage.setItem(SOS_MUTE_KEY, muted ? "1" : "0")
  } catch {
    // Private mode: the choice lasts for this page only.
  }
}

function deviceHas(query: string): boolean {
  try {
    return window.matchMedia(query).matches
  } catch {
    return false
  }
}

/**
 * The global SOS banner (Part 17): shown on every page to a role that can see
 * SOS. It drives the 10 s poll of `GET /admin/sos/active` from the shared SOS
 * clock (a Web Worker timer, so a background tab keeps polling; polling, not
 * push, is the source of truth) and stays up until each SOS is taken or
 * closed. A new SOS plays a tone, which then repeats every `SOS_REPEAT_MS`
 * until somebody takes the SOS (or the sound is switched off); it also flashes
 * the tab title and is announced once to screen readers. While no SOS waits, a
 * line says whether this computer can ring at all. A failed or old feed shows a
 * warning strip, so it never reads as "no SOS".
 */
export function SosBanner() {
  const { data, health, now } = useSosFeed({ drive: true })
  const items: AdminSos[] = data?.items ?? []
  // "n min ago" is on the server clock, so it moves with each 10 s poll.
  const banner = sosBannerState(items, data?.serverTime ?? new Date().toISOString())
  const openCount = banner.open.length

  useEffect(() => keepTabAwake(), [])

  // --- sound -------------------------------------------------------------
  const sound = useMemo(() => createSosSound(), [])
  const [muted, setMuted] = useState(readMuted)
  // An SOS arrived while audio was blocked; play it on the next click or key.
  const pendingSound = useRef(false)
  const latest = useRef({ muted, openCount })
  latest.current = { muted, openCount }
  // When the tone last played (any reason); the repeat counts from here.
  const lastPlayedAt = useRef<number | null>(null)
  const playTone = useCallback(() => {
    if (sound.play()) lastPlayedAt.current = Date.now()
  }, [sound])

  const audioRunning = useSyncExternalStore(sound.subscribe, sound.isUnlocked, () => false)
  // Until the browser has had its time to start the sound without a click,
  // "this computer can't ring" would be a guess.
  const [soundKnown, setSoundKnown] = useState(false)

  useEffect(() => {
    // Succeeds when the page already had a gesture (e.g. the sign-in click).
    void sound.unlock().then(() => setSoundKnown(true))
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
    for (const type of GESTURES) document.addEventListener(type, onGesture, { capture: true })
    return () => {
      for (const type of GESTURES) document.removeEventListener(type, onGesture, { capture: true })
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

  // --- switching the sound on and off --------------------------------------------
  // The last press on a button brought no sound.
  const [refused, setRefused] = useState(false)

  const switchSound = (on: boolean) => {
    saveMuted(!on)
    setMuted(!on)
  }

  /** "Turn the sound on" and "Test": in both cases the person must hear the alarm. */
  const ring = async () => {
    setRefused(false)
    switchSound(true)
    if ((await sound.ring()) === false) setRefused(true)
  }

  useEffect(() => {
    if (muted) sound.stop()
  }, [muted, sound])

  // The switch is for the whole computer, so the other tabs follow at once.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      // No key: everything that was saved is gone.
      if (event.key === SOS_MUTE_KEY || event.key === null) setMuted(readMuted())
    }
    window.addEventListener("storage", onStorage)
    return () => window.removeEventListener("storage", onStorage)
  }, [])

  // Audio can start running without our gesture handler (the mount-time
  // unlock resolving late, or the browser resuming a suspended context): play
  // an alert that was waiting for it, once.
  useEffect(() => {
    if (!audioRunning) return
    setRefused(false)
    if (!pendingSound.current) return
    pendingSound.current = false
    if (!latest.current.muted && latest.current.openCount > 0) playTone()
  }, [audioRunning, playTone])

  // --- repeat until somebody takes it -------------------------------------------
  // Rides the SOS clock's 1 s tick (a Web Worker timer, so a background tab
  // keeps repeating) and needs no timer of its own to clean up. `openCount`
  // comes from the polled data, so an SOS taken in another tab, or by another
  // admin, stops the repeat here too, once the next poll shows it.
  useEffect(() => {
    if (openCount === 0 || muted) {
      // Nothing to repeat: forget the last play, so the next SOS starts the
      // wait anew instead of bursting.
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
  const reducedMotion = useMemo(() => deviceHas("(prefers-reduced-motion: reduce)"), [])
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
  const take = (sos: SosBannerItem) => setAction({ id: sos.id, action: "acknowledge", label: sos.line })

  // A finger as the main pointer: a phone or a tablet.
  const phone = deviceHas("(pointer: coarse)")
  const soundLine = alarmLine({
    loaded: data !== undefined && (muted || audioRunning || soundKnown),
    feedOk: health.ok,
    muted,
    running: audioRunning,
    phone,
  })
  const howToStart = phone ? "Tap the screen to turn the sound on" : "Click anywhere or press any key to turn the sound on"

  const only = openCount === 1 ? banner.open[0] : undefined
  const rows = openCount > 1 ? banner.open.slice(0, MAX_ROWS) : []
  const hidden = openCount - MAX_ROWS

  return (
    <>
      <div role="alert" className="sr-only">
        {announcement.text && <span key={announcement.seq}>{announcement.text}</span>}
      </div>
      <SosFeedWarning message={health.message} />

      {openCount > 0 && (
        <section aria-label="SOS waiting" className="border-b border-black/20 bg-destructive-strong px-4 py-3 text-white md:px-8 dark:bg-destructive">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <div className="flex min-w-0 items-start gap-3">
              <Siren className="mt-0.5 h-5 w-5 shrink-0 motion-safe:animate-pulse" aria-hidden="true" />
              <div className="min-w-0 break-words">
                <p className="font-bold">{banner.headline}</p>
                {only?.place && <p className="text-sm">{only.place}</p>}
              </div>
            </div>
            {only && <SosRowActions sos={only} onTake={() => take(only)} />}
            <div className="ml-auto flex min-w-0 items-center gap-2">
              <div className="min-w-0 text-xs font-medium">
                <SteadyText texts={[howToStart]} status>
                  {!muted && !audioRunning && soundKnown && howToStart}
                </SteadyText>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={(event) => {
                  // Many people click twice, and the second click must not undo the first.
                  if (event.detail > 1) return
                  if (muted) void ring()
                  else switchSound(false)
                }}
                className="h-11 shrink-0 gap-1.5 text-white hover:bg-white/15 hover:text-white md:h-8"
              >
                {muted ? <VolumeX className="h-4 w-4" aria-hidden="true" /> : <Volume2 className="h-4 w-4" aria-hidden="true" />}
                {muted ? "Turn the sound on" : "Mute sound"}
              </Button>
            </div>
          </div>
          {rows.length > 0 && (
            <ul className="mt-2 space-y-1.5">
              {rows.map((row) => (
                <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md bg-black/15 px-3 py-1.5 text-sm">
                  <div className="min-w-0 break-words">
                    <p className="font-medium">{row.line}</p>
                    {row.place && <p>{row.place}</p>}
                  </div>
                  <SosRowActions sos={row} onTake={() => take(row)} />
                </li>
              ))}
              {hidden > 0 && (
                <li className="text-sm">
                  <Link
                    href={SOS_LIST_PATH}
                    className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2 md:min-h-0"
                  >
                    and {hidden} more: see all SOS
                  </Link>
                </li>
              )}
            </ul>
          )}
        </section>
      )}

      {/* Always there, so that a screen reader says it when a colleague takes the SOS. */}
      <div role="status">
        {openCount === 0 && banner.handling && (
          <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2 border-b px-4 py-1.5 text-sm font-semibold md:px-8 md:py-2", WARNING_LINE)}>
            <BellRing className="h-[18px] w-[18px] shrink-0" aria-hidden="true" />
            <p className="min-w-0 flex-1 basis-44 break-words">{banner.handling.text}</p>
            <Button asChild variant="outline" className="h-11 shrink-0 bg-card px-3 text-foreground md:h-8">
              <Link href={banner.handling.path}>
                View<span className="sr-only"> the SOS</span>
              </Link>
            </Button>
          </div>
        )}
      </div>
      {openCount === 0 && health.ok && (
        <SosSoundLine line={soundLine} refused={refused} phone={phone} onPress={() => void ring()} />
      )}

      <SosActionDialog request={action} onClose={closeAction} />
    </>
  )
}

function SosRowActions({ sos, onTake }: { sos: SosBannerItem; onTake: () => void }) {
  return (
    <span className="flex items-center gap-2">
      <Button asChild size="sm" variant="secondary" className="h-11 md:h-8">
        <Link href={sosDetailPath(sos.id)} aria-label={`Open the SOS from ${sos.driver}`}>
          Open
        </Link>
      </Button>
      <Button
        size="sm"
        variant="outline"
        className="h-11 border-white/70 bg-transparent text-white hover:bg-white/15 hover:text-white md:h-8"
        onClick={onTake}
        aria-label={`I take it: the SOS from ${sos.driver}`}
      >
        I take it
      </Button>
    </span>
  )
}
