import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  adminReplaceEtrikeStops,
  getAdminListEtrikeRoutesQueryKey,
  useAdminReplaceEtrikeStops,
  type AdminEtrikeRoute,
  type AdminListEtrikeRoutesResponse,
  type EtrikeStop,
} from "@workspace/api-client-react"
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Info,
  Loader2,
  MapPin,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Undo2,
} from "lucide-react"
import { normaliseName, nameProblem, type Pin } from "@/lib/ejeep-stops"
import {
  ETRIKE_PIN_BOUNDS,
  ETRIKE_STOPS_LEAVE_MESSAGE,
  ETRIKE_STOP_LIMITS,
  addStop,
  draftFromRoute,
  endHint,
  etrikeChangeLines,
  isDraftChanged,
  moveStop,
  remoteState,
  removeStop,
  removedStops,
  removedStopsEffect,
  renameStop,
  restoreStop,
  setStopEnd,
  setStopPin,
  summariseEtrikeChanges,
  toReplaceBody,
  validateEtrikeDraft,
  type EtrikeDraft,
  type EtrikeDraftIssues,
  type EtrikeDraftStop,
} from "@/lib/etrike-stops"
import { etrikeAdminErrorText, upsertRouteInList } from "@/lib/etrike-routes"
import { givesUp, requestErrorText } from "@/lib/request-error"
import { stopsSaveError, type StopsSaveError } from "@/lib/stops-save-error"
import { useToast } from "@/hooks/use-toast"
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes"
import { ErrorState } from "@/components/query-state"
import { ToneBadge } from "@/components/status-badge"
import { PinFields, pinFieldsError } from "@/components/stop-pin-fields"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { clock } from "@/lib/dates"
import { cn } from "@/lib/utils"
import { changeLoaded } from "@/lib/change-loaded"

const formatPin = (stop: { lat: number | null; lon: number | null }) =>
  stop.lat === null || stop.lon === null ? "" : `${stop.lat.toFixed(5)}, ${stop.lon.toFixed(5)}`

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

interface ApiErrorLike {
  status?: number
  data?: { code?: unknown } | null
}

const isVersionConflict = (error: unknown) => {
  const e = error as ApiErrorLike | null
  return e?.status === 409 && e.data?.code === "STOPS_VERSION_CONFLICT"
}

type FocusTarget = { stopId: string; part: "up" | "down" | "name" | "pin" | "remove" } | { add: true } | { id: string }

/** A lasting note at the top of the editor; it also takes focus after a save or a discard. */
type Notice = { kind: "saved" | "discarded" | "remote"; title: string; text: string }

const restoreFocusId = (stopId: number) => `restore:${stopId}`

/**
 * The stops editor in an e-trike route's Manage dialog: one ordered list that
 * loops back to stop 1, edited as a draft and saved together. Rules and the
 * change summary live in lib/etrike-stops.ts; the server checks everything
 * again. `route` is the latest polled route; the draft is never replaced by a
 * newer saved version while it has edits (see `remoteState`).
 */
export function EtrikeStopsEditor({
  route,
  onDirtyChange,
}: {
  route: AdminEtrikeRoute
  onDirtyChange: (dirty: boolean) => void
}) {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const save = useAdminReplaceEtrikeStops({
    mutation: { mutationFn: givesUp(({ id, data }, options) => adminReplaceEtrikeStops(id, data, options)) },
  })
  const listKey = getAdminListEtrikeRoutesQueryKey()

  const [base, setBase] = useState<AdminEtrikeRoute>(route)
  const [draft, setDraft] = useState<EtrikeDraft>(() => draftFromRoute(route))
  /** The saved stops moved on (another admin, another tab, or an own save whose answer got lost) while this admin has edits. */
  const [remoteChanged, setRemoteChanged] = useState(false)
  /** The last save was refused with 409 STOPS_VERSION_CONFLICT. */
  const [conflict, setConflict] = useState(false)
  const [serverError, setServerError] = useState<StopsSaveError | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [pinTarget, setPinTarget] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [announcement, setAnnouncement] = useState("")
  const [notice, setNotice] = useState<Notice | null>(null)
  const afterSaveFocus = useRef<"notice" | "reload" | "error" | null>(null)
  const afterResetFocus = useRef(false)
  const noticeRef = useRef<HTMLDivElement>(null)
  const reloadRef = useRef<HTMLButtonElement>(null)
  const serverErrorRef = useRef<HTMLDivElement>(null)

  const dirty = isDraftChanged(base, draft)
  const issues = useMemo(() => validateEtrikeDraft(draft), [draft])
  const stale = conflict || remoteChanged
  // Waiting counts and direction labels: the polled route while it holds the
  // same saved stops as the draft's base, else the base (another version's
  // stops would name the wrong places).
  const live: AdminEtrikeRoute = route.stopsVersion === base.stopsVersion ? route : base
  const liveById = useMemo(() => new Map(live.stops.map((s) => [s.id, s])), [live])

  useUnsavedChangesGuard(dirty, ETRIKE_STOPS_LEAVE_MESSAGE)

  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])

  const loadRoute = useCallback((next: AdminEtrikeRoute) => {
    setBase(next)
    setDraft(draftFromRoute(next))
    setRemoteChanged(false)
    setConflict(false)
    setServerError(null)
  }, [])

  // Follow a newer saved version while there are no edits (and say so); with
  // edits, never overwrite them: flag that the saved stops moved on instead.
  useEffect(() => {
    const state = remoteState(base.stopsVersion, route.stopsVersion, dirty)
    if (state === "stale") setRemoteChanged(true)
    if (state !== "follow") return
    loadRoute(route)
    setNotice({ kind: "remote", title: "The stops were updated", text: "The latest saved stops are shown below." })
    setAnnouncement("The e-trike stops were updated. The latest stops are shown.")
  }, [route, base.stopsVersion, dirty, loadRoute])

  // ------------------------------------------------------------- focus
  const focusables = useRef(new Map<string, HTMLElement>())
  const pendingFocus = useRef<FocusTarget | null>(null)
  const dialogFocus = useRef<FocusTarget | null>(null)
  const registerFocus = useCallback(
    (id: string) => (element: HTMLElement | null) => {
      if (element) focusables.current.set(id, element)
      else focusables.current.delete(id)
    },
    [],
  )
  const focusTarget = useCallback((target: FocusTarget) => {
    const ids =
      "id" in target
        ? [target.id]
        : "add" in target
          ? ["add"]
          : target.part === "up"
            ? [`${target.stopId}:up`, `${target.stopId}:down`, `${target.stopId}:name`]
            : target.part === "down"
              ? [`${target.stopId}:down`, `${target.stopId}:up`, `${target.stopId}:name`]
              : [`${target.stopId}:${target.part}`, `${target.stopId}:name`]
    for (const id of ids) {
      const element = focusables.current.get(id)
      if (element && !(element as HTMLButtonElement).disabled) {
        element.focus()
        return true
      }
    }
    return false
  }, [])
  useEffect(() => {
    const target = pendingFocus.current
    if (!target) return
    pendingFocus.current = null
    focusTarget(target)
  }, [draft, focusTarget])
  const onDialogCloseAutoFocus = useCallback(
    (event: Event) => {
      const target = dialogFocus.current
      dialogFocus.current = null
      if (target && focusTarget(target)) event.preventDefault()
    },
    [focusTarget],
  )

  const edit = (next: EtrikeDraft, message?: string, focus?: FocusTarget) => {
    setDraft(next)
    setServerError(null)
    // "Discarded" and "updated" are about the list as it was; a save result stays.
    setNotice((current) => (current?.kind === "saved" ? current : null))
    if (message) setAnnouncement(message)
    if (focus) pendingFocus.current = focus
  }

  const canSave = dirty && issues.messages.length === 0 && !stale && !save.isPending
  const removed = removedStops(base, draft)
  const atMin = draft.length <= ETRIKE_STOP_LIMITS.minStops
  const atMax = draft.length >= ETRIKE_STOP_LIMITS.maxStops
  const hint = endHint(draft)
  const pinStop = pinTarget ? draft.find((s) => s.id === pinTarget) ?? null : null

  const loadLatest = async () => {
    setReloading(true)
    try {
      await queryClient.refetchQueries({ queryKey: listKey })
      const list = queryClient.getQueryState<AdminListEtrikeRoutesResponse>(listKey)
      // After a failed try the list still holds the stops from before.
      const latest = list?.status === "success" ? list.data?.routes.find((r) => r.id === route.id) : undefined
      if (latest) {
        loadRoute(latest)
        setNotice(null)
        setAnnouncement("Loaded the latest e-trike stops.")
      } else {
        toast({ title: "Could not load the latest stops", description: "Try again in a moment.", variant: "destructive" })
      }
    } finally {
      setReloading(false)
    }
  }

  const openConfirm = () => {
    if (!canSave) return
    setConfirmOpen(true)
    // Fresh waiting counts for the summary (and an early sign of a newer version).
    void queryClient.invalidateQueries({ queryKey: listKey })
  }

  const handleSave = () => {
    save.mutate(
      { id: route.id, data: toReplaceBody(draft, base.stopsVersion) },
      {
        onSuccess: (result) => {
          // Put the saved route in the cache first, so the sync effect never
          // sees the pre-save list and flags or reloads the old stops.
          changeLoaded(queryClient, { queryKey: listKey }, (old: AdminListEtrikeRoutesResponse) => upsertRouteInList(old, result))
          loadRoute(result)
          setNotice({ kind: "saved", title: `Stops saved at ${clock(new Date())}`, text: "The saved stops are shown below." })
          afterSaveFocus.current = "notice"
          setConfirmOpen(false)
          toast({ title: "E-trike stops saved" })
          setAnnouncement("E-trike stops saved.")
          void queryClient.invalidateQueries({ queryKey: listKey })
        },
        onError: (error) => {
          setConfirmOpen(false)
          if (isVersionConflict(error)) {
            afterSaveFocus.current = "reload"
            setConflict(true)
            return
          }
          afterSaveFocus.current = "error"
          const problem = stopsSaveError(error, etrikeAdminErrorText(error, requestErrorText(error)))
          setServerError(problem)
          if ((error as ApiErrorLike | null)?.status !== 400) toast({ title: problem.title, description: problem.text, variant: "destructive" })
        },
      },
    )
  }

  const summary = summariseEtrikeChanges(base, draft)
  const lines = etrikeChangeLines(summary)
  const effect = removedStopsEffect(live, draft)

  const statusText = stale
    ? "Saving is off until you load the latest stops."
    : issues.messages.length > 0
      ? `Fix ${plural(issues.messages.length, "problem")} listed above before saving.`
      : dirty
        ? `${plural(summary.count || 1, "unsaved change")}. You will see what changes before anything is saved.`
        : "No changes yet. Edit a stop to begin."

  return (
    <section aria-labelledby="etrike-stops-heading" className="space-y-4">
      <p className="sr-only" aria-live="polite" role="status">
        {announcement}
      </p>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 id="etrike-stops-heading" className="flex flex-wrap items-center gap-2 font-semibold leading-tight">
            Stops in riding order
            {dirty && (
              <ToneBadge tone="warning" dot>
                Unsaved changes
              </ToneBadge>
            )}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">After the last stop the e-trike goes back to stop 1.</p>
        </div>
        <Button
          ref={registerFocus("add")}
          type="button"
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={() => {
            dialogFocus.current = { add: true }
            setAddOpen(true)
          }}
          disabled={atMax}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add stop
        </Button>
      </div>

      {notice && (
        <div
          ref={noticeRef}
          tabIndex={-1}
          className={cn(
            "flex gap-3 rounded-lg border p-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
            notice.kind === "saved" ? "border-success/40 bg-success/10" : "bg-surface-sunken",
          )}
        >
          {notice.kind === "saved" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          ) : (
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <p className="font-semibold text-foreground">{notice.title}</p>
            <p className="text-foreground/80">{notice.text}</p>
          </div>
        </div>
      )}

      {stale && (
        <div role="alert" className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm sm:flex-row sm:items-start">
          <AlertTriangle className="h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-semibold text-foreground">These stops were changed after you opened them</p>
            <p className="text-foreground/80">
              Your edits are still shown below, but they cannot be saved over the newer stops. Loading the latest stops
              discards your edits.
            </p>
            {lines.length > 0 && (
              <div className="pt-1">
                <p className="font-medium text-foreground">Your changes, to redo after loading:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-foreground/80">
                  {lines.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          <Button
            ref={reloadRef}
            type="button"
            size="sm"
            variant="outline"
            className="shrink-0 gap-2 self-start bg-card"
            onClick={() => void loadLatest()}
            disabled={reloading}
          >
            {reloading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
            Load latest
          </Button>
        </div>
      )}

      {serverError && (
        <div ref={serverErrorRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ErrorState compact title={serverError.title} message={serverError.text} />
        </div>
      )}

      {hint && (
        <p className="flex gap-2 rounded-lg border bg-surface-sunken p-3 text-xs text-muted-foreground">
          <Info className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {hint}
        </p>
      )}

      {issues.list && (
        <p className="text-sm font-medium text-destructive-strong" role="alert">
          {issues.list}
        </p>
      )}

      <ol className="space-y-2" aria-label="E-trike stops in riding order">
        {draft.map((stop, index) => (
          <StopRow
            key={stop.id}
            stop={stop}
            saved={stop.stopId !== null ? liveById.get(stop.stopId) ?? null : null}
            index={index}
            total={draft.length}
            error={issues.stops[stop.id]}
            removeDisabled={atMin}
            registerFocus={registerFocus}
            onRename={(name) => edit(renameStop(draft, stop.id, name))}
            onEnd={(isEnd) =>
              edit(
                setStopEnd(draft, stop.id, isEnd),
                `${normaliseName(stop.name) || "Stop"} ${isEnd ? "marked as a route end" : "is no longer a route end"}.`,
              )
            }
            onMove={(delta) => {
              const next = moveStop(draft, index, delta)
              edit(next, `${normaliseName(stop.name) || "Stop"} moved to position ${index + delta + 1} of ${next.length}.`, {
                stopId: stop.id,
                part: delta < 0 ? "up" : "down",
              })
            }}
            onRemove={() => {
              const name = normaliseName(stop.name) || "Stop"
              const saved = stop.stopId !== null && base.stops.some((s) => s.id === stop.stopId)
              const neighbour = draft[index + 1] ?? draft[index - 1]
              // A saved stop goes to the "Removed" list with a Restore button,
              // which takes focus so a slip is undone with one key press.
              edit(
                removeStop(draft, index),
                saved ? `${name} removed. Press Restore to put it back.` : `${name} removed.`,
                saved ? { id: restoreFocusId(stop.stopId!) } : neighbour ? { stopId: neighbour.id, part: "remove" } : { add: true },
              )
            }}
            onOpenPin={() => {
              dialogFocus.current = { stopId: stop.id, part: "pin" }
              setPinTarget(stop.id)
            }}
          />
        ))}
      </ol>

      {removed.length > 0 && (
        <RemovedList
          removed={removed}
          disabled={atMax}
          registerFocus={registerFocus}
          onRestore={(stopId) => {
            const result = restoreStop(base, draft, stopId)
            if (!result) return
            edit(result.draft, `${normaliseName(result.stop.name)} restored as stop ${result.position + 1}.`, {
              stopId: result.stop.id,
              part: "name",
            })
          }}
        />
      )}

      <p className="text-xs text-muted-foreground">
        {atMin
          ? `A route needs at least ${ETRIKE_STOP_LIMITS.minStops} stops, so stops cannot be removed until you add another.`
          : atMax
            ? `This route has the most stops allowed (${ETRIKE_STOP_LIMITS.maxStops}).`
            : "Every stop needs a map pin. Passengers and drivers see the pins and the names."}
      </p>

      {issues.messages.length > 0 && <IssueList id="etrike-save-hint" issues={issues} />}

      {/* The save bar follows the admin down the dialog while there are edits. */}
      <div
        className={cn(
          "flex flex-col gap-3 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between",
          dirty && "sticky bottom-0 z-10 border-primary/30 shadow-lg",
        )}
      >
        <p id="etrike-save-status" className={cn("text-sm", dirty ? "font-medium text-foreground" : "text-muted-foreground")}>
          {statusText}
        </p>
        <div className="flex shrink-0 flex-wrap gap-2">
          <Button type="button" variant="outline" size="sm" className="gap-2" disabled={!dirty || save.isPending} onClick={() => setResetOpen(true)}>
            <RotateCcw className="h-4 w-4" aria-hidden="true" />
            Discard changes
          </Button>
          <Button
            type="button"
            size="sm"
            className="gap-2"
            disabled={!canSave}
            onClick={openConfirm}
            aria-describedby={issues.messages.length > 0 ? "etrike-save-status etrike-save-hint" : "etrike-save-status"}
          >
            <Save className="h-4 w-4" aria-hidden="true" />
            Save changes
          </Button>
        </div>
      </div>

      <PinDialog
        stop={pinStop}
        onClose={() => setPinTarget(null)}
        onCloseAutoFocus={onDialogCloseAutoFocus}
        onSave={(pin) => {
          if (!pinStop) return
          edit(setStopPin(draft, pinStop.id, pin), `Map pin set for ${normaliseName(pinStop.name)}.`)
          setPinTarget(null)
        }}
      />

      <AddStopDialog
        open={addOpen}
        draft={draft}
        removed={removed}
        onClose={() => setAddOpen(false)}
        onCloseAutoFocus={onDialogCloseAutoFocus}
        onAdd={(place, position) => {
          const result = addStop(draft, place, position)
          const at = result.draft.indexOf(result.stop) + 1
          edit(result.draft, `${result.stop.name} added as stop ${at}.`)
          dialogFocus.current = { stopId: result.stop.id, part: "name" }
          setAddOpen(false)
        }}
        onRestore={(stopId) => {
          const result = restoreStop(base, draft, stopId)
          if (!result) return
          edit(result.draft, `${normaliseName(result.stop.name)} restored as stop ${result.position + 1}.`)
          dialogFocus.current = { stopId: result.stop.id, part: "name" }
          setAddOpen(false)
        }}
      />

      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            if (!afterResetFocus.current) return
            afterResetFocus.current = false
            if (noticeRef.current) {
              event.preventDefault()
              noticeRef.current.focus()
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Discard changes?</AlertDialogTitle>
            <AlertDialogDescription>Your edits to the e-trike stops are lost and the saved stops are shown again.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                loadRoute(route.stopsVersion >= base.stopsVersion ? route : base)
                setNotice({ kind: "discarded", title: "Changes discarded", text: "The saved stops are shown again." })
                setAnnouncement("Changes discarded. The saved stops are shown again.")
                afterResetFocus.current = true
                setResetOpen(false)
              }}
            >
              Discard changes
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={confirmOpen}
        onOpenChange={(open) => {
          if (!save.isPending) setConfirmOpen(open)
        }}
      >
        <AlertDialogContent
          className="max-h-[90vh] max-w-xl overflow-y-auto"
          onCloseAutoFocus={(event) => {
            const target = afterSaveFocus.current
            afterSaveFocus.current = null
            const element =
              target === "reload" ? reloadRef.current : target === "error" ? serverErrorRef.current : target === "notice" ? noticeRef.current : null
            if (element) {
              event.preventDefault()
              element.focus()
            }
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>Save the e-trike stops?</AlertDialogTitle>
            <AlertDialogDescription>
              The apps show the new stops by themselves. Nobody needs to update an app.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-4 text-sm">
            <section aria-labelledby="etrike-confirm-changes">
              <h3 id="etrike-confirm-changes" className="font-semibold">
                {plural(summary.count, "change")}
              </h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-foreground/90">
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
            {effect && (
              <section aria-labelledby="etrike-confirm-effect" className="rounded-lg border bg-surface-sunken p-3">
                <h3 id="etrike-confirm-effect" className="font-semibold">
                  Waiting passengers
                </h3>
                <p className="mt-1 text-foreground/90">{effect}</p>
              </section>
            )}
            {remoteChanged && (
              <p role="alert" className="rounded-lg border border-warning/40 bg-warning/10 p-3 font-medium">
                The stops have just been changed. Saving will be refused; load the latest stops instead.
              </p>
            )}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={save.isPending}>Keep editing</AlertDialogCancel>
            <Button type="button" onClick={handleSave} disabled={save.isPending || remoteChanged} className="gap-2">
              {save.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
              {save.isPending ? "Saving…" : "Save changes"}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}

// ---------------------------------------------------------------- layout pieces

function IssueList({ id, issues }: { id: string; issues: EtrikeDraftIssues }) {
  return (
    <div id={id} className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-sm">
      <p className="font-semibold text-destructive-strong">Fix {issues.messages.length === 1 ? "this" : "these"} before saving</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-foreground/90">
        {issues.messages.map((message) => (
          <li key={message}>{message}</li>
        ))}
      </ul>
    </div>
  )
}

function RemovedList({
  removed,
  disabled,
  registerFocus,
  onRestore,
}: {
  removed: EtrikeStop[]
  disabled: boolean
  registerFocus: (id: string) => (element: HTMLElement | null) => void
  onRestore: (stopId: number) => void
}) {
  const headingId = useId()
  return (
    <section aria-labelledby={headingId} className="rounded-lg border border-dashed p-3">
      <h4 id={headingId} className="text-xs font-semibold text-muted-foreground">
        Removed (not saved yet)
      </h4>
      <ul className="mt-2 space-y-1.5">
        {removed.map((stop) => (
          <li key={stop.id} className="flex items-center justify-between gap-2 text-sm">
            <span className="min-w-0 truncate text-muted-foreground">{stop.name}</span>
            <Button
              ref={registerFocus(restoreFocusId(stop.id))}
              type="button"
              variant="outline"
              size="sm"
              className="shrink-0 gap-1.5"
              onClick={() => onRestore(stop.id)}
              disabled={disabled}
              aria-label={`Restore ${stop.name}`}
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              Restore
            </Button>
          </li>
        ))}
      </ul>
    </section>
  )
}

interface StopRowProps {
  stop: EtrikeDraftStop
  /** The saved stop as last polled (direction and waiting count); null for a new stop. */
  saved: EtrikeStop | null
  index: number
  total: number
  error?: string
  removeDisabled: boolean
  registerFocus: (id: string) => (element: HTMLElement | null) => void
  onRename: (name: string) => void
  onEnd: (isEnd: boolean) => void
  onMove: (delta: -1 | 1) => void
  onRemove: () => void
  onOpenPin: () => void
}

function StopRow({
  stop,
  saved,
  index,
  total,
  error,
  removeDisabled,
  registerFocus,
  onRename,
  onEnd,
  onMove,
  onRemove,
  onOpenPin,
}: StopRowProps) {
  const inputId = useId()
  const endId = `${inputId}-end`
  const errorId = `${inputId}-error`
  const badgesId = `${inputId}-badges`
  const label = normaliseName(stop.name) || `stop ${index + 1}`
  const pinned = stop.lat !== null && stop.lon !== null

  return (
    <li className={cn("relative rounded-lg border bg-card p-3", error && "border-destructive/50")}>
      <div className="flex items-start gap-3">
        <span
          className="mt-1.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-bold tabular-nums text-primary-foreground"
          aria-hidden="true"
        >
          {index + 1}
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            <Label htmlFor={inputId} className="sr-only">
              Stop {index + 1} name
            </Label>
            <Input
              id={inputId}
              ref={registerFocus(`${stop.id}:name`)}
              value={stop.name}
              onChange={(event) => onRename(event.target.value)}
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? `${errorId} ${badgesId}` : badgesId}
              autoComplete="off"
              className="h-10 min-w-0 flex-[1_1_12rem] font-medium"
            />
            <div className="ml-auto flex shrink-0 items-center gap-0.5" role="group" aria-label={`Actions for ${label}`}>
              <IconAction
                buttonRef={registerFocus(`${stop.id}:up`)}
                label={`Move ${label} up`}
                icon={ArrowUp}
                disabled={index === 0}
                onClick={() => onMove(-1)}
              />
              <IconAction
                buttonRef={registerFocus(`${stop.id}:down`)}
                label={`Move ${label} down`}
                icon={ArrowDown}
                disabled={index === total - 1}
                onClick={() => onMove(1)}
              />
              <IconAction
                buttonRef={registerFocus(`${stop.id}:pin`)}
                label={pinned ? `Move the map pin of ${label}` : `Set a map pin for ${label}`}
                icon={MapPin}
                onClick={onOpenPin}
              />
              <IconAction
                buttonRef={registerFocus(`${stop.id}:remove`)}
                label={removeDisabled ? `${label} cannot be removed: a route needs at least 2 stops` : `Remove ${label}`}
                icon={Trash2}
                disabled={removeDisabled}
                onClick={onRemove}
                className="text-destructive-strong hover:text-destructive-strong"
              />
            </div>
          </div>
          {error && (
            <p id={errorId} className="text-xs font-medium text-destructive-strong">
              {error}
            </p>
          )}
          <div className="flex items-center gap-2">
            <Checkbox id={endId} checked={stop.isEnd} onCheckedChange={(checked) => onEnd(checked === true)} />
            <Label htmlFor={endId} className="text-sm font-normal">
              End of route
            </Label>
          </div>
          <div id={badgesId} className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {saved ? (
              <>
                <span>{saved.directionLabel}</span>
                <ToneBadge tone={saved.waitingCount > 0 ? "warning" : "neutral"}>{saved.waitingCount} waiting</ToneBadge>
              </>
            ) : (
              <>
                <ToneBadge tone="brand">Added (not saved)</ToneBadge>
                <span>Direction shown after saving</span>
              </>
            )}
            {pinned ? (
              <span className="font-mono text-[11px]">{formatPin(stop)}</span>
            ) : (
              <ToneBadge tone="danger" icon={MapPin}>
                No map pin
              </ToneBadge>
            )}
          </div>
        </div>
      </div>
    </li>
  )
}

const IconAction = ({
  buttonRef,
  label,
  icon: Icon,
  disabled,
  onClick,
  className,
}: {
  buttonRef: (element: HTMLElement | null) => void
  label: string
  icon: React.ElementType
  disabled?: boolean
  onClick: () => void
  className?: string
}) => (
  <Button
    ref={buttonRef}
    type="button"
    variant="ghost"
    size="icon"
    className={cn("h-9 w-9", className)}
    aria-label={label}
    title={label}
    disabled={disabled}
    onClick={onClick}
  >
    <Icon className="h-4 w-4" aria-hidden="true" />
  </Button>
)

// ---------------------------------------------------------------- dialogs

const focusById = (id: string) => document.getElementById(id)?.focus()

function PinDialog({
  stop,
  onClose,
  onCloseAutoFocus,
  onSave,
}: {
  stop: EtrikeDraftStop | null
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  onSave: (pin: Pin) => void
}) {
  const [latText, setLatText] = useState("")
  const [lonText, setLonText] = useState("")
  const [submits, setSubmits] = useState(0)
  const stopId = stop?.id ?? null
  // Keep the last stop's title while the dialog animates closed.
  const lastStop = useRef(stop)
  if (stop) lastStop.current = stop
  const shown = stop ?? lastStop.current

  useEffect(() => {
    if (!stop) return
    setLatText(stop.lat === null ? "" : String(stop.lat))
    setLonText(stop.lon === null ? "" : String(stop.lon))
    setSubmits(0)
    // Only when a different stop opens, not on every draft change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stopId])

  const { pin, error, incomplete } = pinFieldsError(latText, lonText, ETRIKE_PIN_BOUNDS)
  const submitted = submits > 0
  const missing = pin === null && !error
  const name = shown ? normaliseName(shown.name) || "this stop" : ""

  return (
    <Dialog open={stop !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[92vh] max-w-2xl overflow-y-auto"
        onCloseAutoFocus={onCloseAutoFocus}
        // Start in the latitude field: the map only pans from the keyboard.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          focusById("etrike-pin-lat")
        }}
      >
        <DialogHeader>
          <DialogTitle>Map pin for {name}</DialogTitle>
          <DialogDescription>
            Passengers and drivers see this pin on their maps. Put it where the e-trike really stops. An e-trike reaches this stop within 60 m of the pin.
          </DialogDescription>
        </DialogHeader>
        <form
          id="etrike-pin-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (pin && !error) {
              onSave(pin)
              return
            }
            setSubmits((n) => n + 1)
            focusById("etrike-pin-lat")
          }}
        >
          <PinFields
            idPrefix="etrike-pin"
            latText={latText}
            lonText={lonText}
            markerTitle={name}
            revealSignal={submits}
            error={
              incomplete && !submitted
                ? null
                : error ?? (submitted && missing ? "Drop a pin on the map or type both coordinates." : null)
            }
            onChange={(lat, lon) => {
              setLatText(lat)
              setLonText(lon)
            }}
          />
        </form>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="etrike-pin-form">
            Use this pin
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

const END = "end"

function AddStopDialog({
  open,
  draft,
  removed,
  onClose,
  onCloseAutoFocus,
  onAdd,
  onRestore,
}: {
  open: boolean
  draft: EtrikeDraft
  /** Saved stops removed from the draft: offered for restore instead of a new stop. */
  removed: EtrikeStop[]
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  onAdd: (place: { name: string; pin: Pin }, position: number | undefined) => void
  onRestore: (stopId: number) => void
}) {
  const [name, setName] = useState("")
  const [latText, setLatText] = useState("")
  const [lonText, setLonText] = useState("")
  const [position, setPosition] = useState(END)
  const [submits, setSubmits] = useState(0)
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!open) return
    setName("")
    setLatText("")
    setLonText("")
    setPosition(END)
    setSubmits(0)
  }, [open])

  const submitted = submits > 0
  const pinState = pinFieldsError(latText, lonText, ETRIKE_PIN_BOUNDS)
  const pinError = pinState.error ?? (pinState.pin === null ? "Drop a pin on the map or type both coordinates. E-trike stops need one." : null)
  const clean = normaliseName(name)
  const same = (other: string) => normaliseName(other).toLocaleLowerCase("en") === clean.toLocaleLowerCase("en")
  const nameError = nameProblem(name, ETRIKE_STOP_LIMITS)
  const wasRemoved = clean ? removed.find((s) => same(s.name)) : undefined
  const at = position === END ? undefined : Number(position)

  const submit = () => {
    if (!nameError && !pinError && pinState.pin) {
      onAdd({ name, pin: pinState.pin }, at)
      return
    }
    setSubmits((n) => n + 1)
    // Focus the first field that needs attention; its message is announced.
    if (nameError) nameRef.current?.focus()
    else focusById("etrike-add-lat")
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Add a stop</DialogTitle>
          <DialogDescription>The stop is added to your draft. Nothing changes for passengers until you save.</DialogDescription>
        </DialogHeader>
        <form
          id="etrike-add-form"
          noValidate
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="etrike-add-name">Stop name</Label>
            <Input
              id="etrike-add-name"
              ref={nameRef}
              value={name}
              placeholder="e.g. Luna Town Hall"
              onChange={(event) => setName(event.target.value)}
              aria-invalid={submitted && nameError ? true : undefined}
              aria-describedby={
                [submitted && nameError ? "etrike-add-name-error" : null, wasRemoved ? "etrike-add-name-restore" : null]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
              autoComplete="off"
              autoFocus
            />
            {submitted && nameError && (
              <p id="etrike-add-name-error" className="text-xs font-medium text-destructive-strong" role="alert">
                {nameError}
              </p>
            )}
            {wasRemoved && (
              <div
                id="etrike-add-name-restore"
                className="flex flex-col gap-2 rounded-md border bg-surface-sunken p-2 text-xs sm:flex-row sm:items-center sm:justify-between"
              >
                <p className="text-foreground/80">
                  "{wasRemoved.name}" was removed from this route. Restore it, so that it stays the same stop with its map pin.
                </p>
                <Button type="button" size="sm" variant="outline" className="shrink-0 gap-1.5" onClick={() => onRestore(wasRemoved.id)}>
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Restore it
                </Button>
              </div>
            )}
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Map pin</legend>
            <PinFields
              idPrefix="etrike-add"
              latText={latText}
              lonText={lonText}
              markerTitle={clean || "New stop"}
              revealSignal={submits}
              error={pinState.incomplete && !submitted ? null : submitted ? pinError : pinState.error}
              onChange={(lat, lon) => {
                setLatText(lat)
                setLonText(lon)
              }}
            />
          </fieldset>
          <div className="grid gap-1.5">
            <Label htmlFor="etrike-add-position">Position</Label>
            <Select value={position} onValueChange={setPosition}>
              <SelectTrigger id="etrike-add-position">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={END}>At the end (stop {draft.length + 1})</SelectItem>
                {draft.map((stop, index) => (
                  <SelectItem key={stop.id} value={String(index)}>
                    Before stop {index + 1}: {normaliseName(stop.name) || "(no name)"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </form>
        <DialogFooter className="gap-2 sm:gap-0">
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form="etrike-add-form" className="gap-2">
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add stop
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
