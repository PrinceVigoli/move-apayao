import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getGetAdminFixedLoopServiceQueryKey,
  getListAdminFixedLoopRunsQueryKey,
  useGetAdminFixedLoopService,
  useUpdateAdminFixedLoopStops,
} from "@workspace/api-client-react"
import type { AdminFixedLoopService, AdminFixedLoopServiceResponse, FixedLoopStop } from "@workspace/api-client-react"
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  CheckCircle2,
  Info,
  Loader2,
  MapPin,
  MapPinOff,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Trash2,
  Undo2,
} from "lucide-react"
import { VEHICLE_KIND_ICON } from "@/lib/vehicle-icon"
import {
  DEFAULT_LIMITS,
  DIRECTION_ROUTE,
  DIRECTION_WORD,
  STOP_DIRECTIONS,
  addExistingPlace,
  addNewPlace,
  changeLines,
  changedDirections,
  countsFor,
  departureEffectLines,
  draftFromService,
  hasPin,
  isDraftChanged,
  keptBreakdown,
  moveStop,
  nameProblem,
  normaliseName,
  orderChanges,
  parsePinInput,
  pinProblem,
  removeStop,
  removedStops,
  renamePlace,
  restoreStop,
  reusablePlaces,
  savedText,
  setPlacePin,
  sharedPlaceIds,
  summariseChanges,
  toRequestBody,
  validateDraft,
  type DepartureCounts as Counts,
  type DraftIssues,
  type DraftStop,
  type Pin,
  type PinBounds,
  type StopDirection,
  type StopLimits,
  type StopsDraft,
} from "@/lib/ejeep-stops"
import { googleMapsBrowserKey } from "@/lib/google-maps"
import { useToast } from "@/hooks/use-toast"
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { ToneBadge } from "@/components/status-badge"
import { StationMapPicker } from "@/components/station-map-picker"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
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
import { cn } from "@/lib/utils"

/** Fallback until the server sends its own box (it always does). */
const DEFAULT_BOUNDS: PinBounds = { minLat: 17.5, maxLat: 18.7, minLon: 120.6, maxLon: 121.8 }

const LEAVE_MESSAGE = "You have unsaved changes to the e-jeep stops. Leave this page and lose them?"

const DIRECTION_NOTE: Record<StopDirection, string> = { outboundStops: "outbound", returnStops: "return" }

/** "Pudtol → ASC (outbound)": the same route label as the apps and the change summary. */
const directionHeading = (direction: StopDirection) => `${DIRECTION_ROUTE[direction]} (${DIRECTION_NOTE[direction]})`

const formatPin = (stop: { lat: number | null; lon: number | null }) =>
  stop.lat === null || stop.lon === null ? "" : `${stop.lat.toFixed(5)}, ${stop.lon.toFixed(5)}`

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

interface ApiErrorLike {
  status?: number
  data?: { error?: unknown; code?: unknown } | null
  message?: string
}

function errorStatus(error: unknown): number | undefined {
  return (error as ApiErrorLike | null)?.status
}

function serverMessage(error: unknown): string | null {
  const data = (error as ApiErrorLike | null)?.data
  return typeof data?.error === "string" && data.error.trim() ? data.error : null
}

type FocusTarget =
  | { stopId: string; part: "up" | "down" | "name" | "pin" | "clear" | "remove" }
  | { add: StopDirection }
  | { id: string }

type PinTarget = { direction: StopDirection; stopId: string }

/** A lasting note at the top of the editor; it also takes focus after a save or a discard. */
type Notice = { kind: "saved" | "discarded" | "remote"; title: string; text: string }

const restoreFocusId = (direction: StopDirection, key: string) => `restore:${direction}:${key}`

/**
 * The e-jeep stops editor on the Loop routes page: both directions' stops,
 * edited as a draft and saved together. Rules and the change summary live in
 * lib/ejeep-stops.ts; the server checks everything again and decides which
 * departures switch.
 */
export function EjeepStopsEditor() {
  const { toast } = useToast()
  const queryClient = useQueryClient()
  const query = useGetAdminFixedLoopService({
    query: {
      queryKey: getGetAdminFixedLoopServiceQueryKey(),
      // "Not set up" and "not allowed" will not change on a retry.
      retry: (count, error) => {
        const status = errorStatus(error)
        return status !== 404 && status !== 403 && count < 2
      },
    },
  })
  const save = useUpdateAdminFixedLoopStops()

  const [base, setBase] = useState<AdminFixedLoopService | null>(null)
  const [draft, setDraft] = useState<StopsDraft | null>(null)
  /** The stored stops changed (another admin) while this admin has edits. */
  const [remoteChanged, setRemoteChanged] = useState(false)
  /** The last save was refused with 409. */
  const [conflict, setConflict] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [reloading, setReloading] = useState(false)
  const [pinTarget, setPinTarget] = useState<PinTarget | null>(null)
  const [addTarget, setAddTarget] = useState<StopDirection | null>(null)
  const [announcement, setAnnouncement] = useState("")
  const [notice, setNotice] = useState<Notice | null>(null)
  /** Where focus goes when the save dialog closes after a save attempt (Save itself may be disabled then). */
  const afterSaveFocus = useRef<"notice" | "reload" | "error" | null>(null)
  /** The discard went through: focus the notice, as the Discard button is disabled now. */
  const afterResetFocus = useRef(false)
  const noticeRef = useRef<HTMLDivElement>(null)
  const reloadRef = useRef<HTMLButtonElement>(null)
  const serverErrorRef = useRef<HTMLDivElement>(null)

  const limits: StopLimits = query.data?.limits ?? DEFAULT_LIMITS
  const bounds: PinBounds = query.data?.pinBounds ?? DEFAULT_BOUNDS
  const dirty = base !== null && draft !== null && isDraftChanged(base, draft)
  const issues = useMemo(
    () => (draft ? validateDraft(draft, limits, bounds) : null),
    [draft, limits, bounds],
  )
  const shared = useMemo(() => (draft ? sharedPlaceIds(draft) : new Set<string>()), [draft])
  const stale = conflict || remoteChanged

  useUnsavedChangesGuard(dirty, LEAVE_MESSAGE)

  const loadService = useCallback((service: AdminFixedLoopService) => {
    setBase(service)
    setDraft(draftFromService(service))
    setRemoteChanged(false)
    setConflict(false)
    setServerError(null)
  }, [])

  // Follow the server while there are no edits (and say so); with edits,
  // never overwrite them: flag that the stored stops moved on instead.
  const latest = query.data?.service
  useEffect(() => {
    if (!latest) return
    if (base === null) return loadService(latest)
    if (latest.version === base.version) {
      setRemoteChanged(false)
      return
    }
    if (dirty) {
      setRemoteChanged(true)
      return
    }
    loadService(latest)
    setNotice({
      kind: "remote",
      title: "The stops were updated by another admin",
      text: "The latest saved stops are shown below.",
    })
    setAnnouncement("The e-jeep stops were updated by another admin. The latest stops are shown.")
  }, [latest, base, dirty, loadService])

  // ------------------------------------------------------------- focus
  const focusables = useRef(new Map<string, HTMLElement>())
  /** Focus after a list edit (moved, removed, restored, pin cleared). */
  const pendingFocus = useRef<FocusTarget | null>(null)
  /** Focus when the pin or add dialog closes (Radix would return it to the opener). */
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
          ? [`add:${target.add}`]
          : target.part === "up"
            ? [`${target.stopId}:up`, `${target.stopId}:down`, `${target.stopId}:name`]
            : target.part === "down"
              ? [`${target.stopId}:down`, `${target.stopId}:up`, `${target.stopId}:name`]
              : target.part === "clear"
                ? [`${target.stopId}:pin`]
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

  const edit = (next: StopsDraft, message?: string, focus?: FocusTarget) => {
    setDraft(next)
    setServerError(null)
    // "Discarded" and "updated by another admin" are about the list as it was; a save result stays.
    setNotice((current) => (current?.kind === "saved" ? current : null))
    if (message) setAnnouncement(message)
    if (focus) pendingFocus.current = focus
  }

  // ------------------------------------------------------------- render states
  if (query.isLoading || (query.data && !draft)) {
    return (
      <EditorCard>
        <LoadingState label="Loading e-jeep stops" rows={5} />
      </EditorCard>
    )
  }

  if (query.isError || !query.data || !draft || !base || !issues) {
    const status = errorStatus(query.error)
    return (
      <EditorCard>
        {status === 404 ? (
          <div className="rounded-xl border border-dashed">
            <EmptyState
              icon={VEHICLE_KIND_ICON.ejeep}
              title="The e-jeep service is not set up yet"
              description="There is no e-jeep service to edit. Once the technical team sets it up, its stops can be edited here."
            />
          </div>
        ) : status === 403 ? (
          <ErrorState
            title="Only provincial admins can edit e-jeep stops"
            message="Your account can see this page but not change the e-jeep stops."
          />
        ) : (
          <ErrorState
            title="The e-jeep stops could not be loaded"
            message="Nothing can be edited until they load. The departures and routes on this page still work."
            onRetry={() => query.refetch()}
            retrying={query.isFetching}
            details={serverMessage(query.error) ?? (query.error as ApiErrorLike | null)?.message}
          />
        )}
      </EditorCard>
    )
  }

  const byDirection = query.data.upcomingDepartures.byDirection
  const canSave = dirty && issues.messages.length === 0 && !stale && !save.isPending

  const pinStop = pinTarget ? draft[pinTarget.direction].find((s) => s.id === pinTarget.stopId) ?? null : null

  const reloadLatest = async () => {
    setReloading(true)
    try {
      const result = await query.refetch()
      if (result.data?.service) {
        loadService(result.data.service)
        setNotice(null)
        setAnnouncement("Loaded the latest e-jeep stops.")
      } else {
        toast({ title: "Could not reload the stops", description: "Try again in a moment.", variant: "destructive" })
      }
    } finally {
      setReloading(false)
    }
  }

  const openConfirm = () => {
    if (!canSave) return
    setConfirmOpen(true)
    // Fresh departure counts for the summary (and an early sign of a conflict).
    void query.refetch()
  }

  const handleSave = () => {
    save.mutate(
      { data: toRequestBody(draft, base.version) },
      {
        onSuccess: (result) => {
          // Put the saved stops in the cache first, so the sync effect does
          // not see the pre-save response and load the old stops again.
          queryClient.setQueryData<AdminFixedLoopServiceResponse>(getGetAdminFixedLoopServiceQueryKey(), (old) =>
            old ? { ...old, service: result.service } : old,
          )
          loadService(result.service)
          const text = savedText(result)
          const time = new Date().toLocaleTimeString("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" })
          setNotice({ kind: "saved", title: result.changed ? `Stops saved at ${time}` : "No changes saved", text })
          afterSaveFocus.current = "notice"
          setConfirmOpen(false)
          toast({ title: result.changed ? "E-jeep stops saved" : "No changes saved", description: text })
          setAnnouncement(result.changed ? `E-jeep stops saved. ${text}` : text)
          void queryClient.invalidateQueries({ queryKey: getGetAdminFixedLoopServiceQueryKey() })
          void queryClient.invalidateQueries({ queryKey: [getListAdminFixedLoopRunsQueryKey()[0]] })
        },
        onError: (error) => {
          const status = errorStatus(error)
          afterSaveFocus.current = status === 409 ? "reload" : "error"
          setConfirmOpen(false)
          if (status === 409) {
            setConflict(true)
            return
          }
          const message =
            serverMessage(error) ??
            (status === 403
              ? "Only provincial admins can change the e-jeep stops."
              : "The stops could not be saved. Check your connection and try again.")
          setServerError(message)
          if (status !== 400) toast({ title: "Save failed", description: message, variant: "destructive" })
        },
      },
    )
  }

  const summary = summariseChanges(base, draft)
  const lines = changeLines(summary)
  const changed = changedDirections(base, draft)
  const orders = orderChanges(base, draft)
  const effectLines = departureEffectLines(byDirection, changed, summary)

  const statusText = stale
    ? "Saving is off until you reload the latest stops."
    : issues.messages.length > 0
      ? `Fix ${plural(issues.messages.length, "problem")} listed above before saving.`
      : dirty
        ? `${plural(summary.count || 1, "unsaved change")}. You will see what changes before anything is saved.`
        : "No changes yet. Edit a stop to begin."

  return (
    <EditorCard enabled={base.enabled} dirty={dirty}>
      <p className="sr-only" aria-live="polite" role="status">
        {announcement}
      </p>

      <div className="space-y-4">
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

        <DepartureCounts byDirection={byDirection} directions={changed} />

        {stale && (
          <div role="alert" className="flex flex-col gap-3 rounded-lg border border-warning/40 bg-warning/10 p-4 text-sm sm:flex-row sm:items-start">
            <AlertTriangle className="h-5 w-5 shrink-0 text-warning" aria-hidden="true" />
            <div className="min-w-0 flex-1 space-y-1">
              <p className="font-semibold text-foreground">Another admin changed the e-jeep stops after you opened them</p>
              <p className="text-foreground/80">
                Your edits are still shown below, but they cannot be saved over the newer stops. Reloading shows the
                current stops and discards your edits.
              </p>
              {lines.length > 0 && (
                <div className="pt-1">
                  <p className="font-medium text-foreground">Your changes, to redo after reloading:</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-foreground/80">
                    {lines.map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <Button ref={reloadRef} type="button" size="sm" variant="outline" className="shrink-0 gap-2 self-start bg-card" onClick={() => void reloadLatest()} disabled={reloading}>
              {reloading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <RefreshCw className="h-4 w-4" aria-hidden="true" />}
              Reload latest stops
            </Button>
          </div>
        )}

        {serverError && (
          <div ref={serverErrorRef} tabIndex={-1} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <ErrorState compact title="The server did not accept these stops" message={serverError} />
          </div>
        )}

        <p className="rounded-lg border bg-surface-sunken p-3 text-xs text-muted-foreground">
          <ArrowLeftRight className="mr-1.5 inline h-3.5 w-3.5 align-[-2px]" aria-hidden="true" />
          A place marked <span className="font-semibold text-foreground">Both directions</span> is one place: renaming it or
          moving its pin changes it in both lists. To make them separate places, remove it from one direction and add a
          new place there.
        </p>

        <div className="grid gap-5 xl:grid-cols-2">
          {STOP_DIRECTIONS.map((direction) => (
            <StopColumn
              key={direction}
              direction={direction}
              stops={draft[direction]}
              removed={removedStops(base, draft, direction)}
              base={base}
              issues={issues}
              limits={limits}
              shared={shared}
              registerFocus={registerFocus}
              canAddFromOther={reusablePlaces(draft, direction).length > 0}
              onRename={(stop, name) => edit(renamePlace(draft, stop.placeId, name))}
              onMove={(index, delta) => {
                const stop = draft[direction][index]!
                const next = moveStop(draft, direction, index, delta)
                edit(
                  next,
                  `${normaliseName(stop.name) || "Stop"} moved to position ${index + delta + 1} of ${next[direction].length}, ${DIRECTION_NOTE[direction]}.`,
                  { stopId: stop.id, part: delta < 0 ? "up" : "down" },
                )
              }}
              onRemove={(index) => {
                const list = draft[direction]
                const stop = list[index]!
                const name = normaliseName(stop.name) || "Stop"
                const saved = stop.key !== null && base[direction].some((s) => s.key === stop.key)
                const neighbour = list[index + 1] ?? list[index - 1]
                // A saved stop goes to the "Removed" list with a Restore button,
                // which takes focus so a slip is undone with one key press.
                edit(
                  removeStop(draft, direction, index),
                  saved
                    ? `${name} removed from the ${DIRECTION_NOTE[direction]} stops. Press Restore to put it back.`
                    : `${name} removed from the ${DIRECTION_NOTE[direction]} stops.`,
                  saved
                    ? { id: restoreFocusId(direction, stop.key!) }
                    : neighbour
                      ? { stopId: neighbour.id, part: "remove" }
                      : { add: direction },
                )
              }}
              onRestore={(key) => {
                const result = restoreStop(base, draft, direction, key)
                if (!result) return
                edit(
                  result.draft,
                  `${normaliseName(result.stop.name)} restored as ${DIRECTION_NOTE[direction]} stop ${result.position + 1}.`,
                  { stopId: result.stop.id, part: "name" },
                )
              }}
              onClearPin={(stop) =>
                edit(
                  setPlacePin(draft, stop.placeId, null),
                  `Map pin removed from ${normaliseName(stop.name) || "the stop"}${shared.has(stop.placeId) ? " in both directions" : ""}.`,
                  { stopId: stop.id, part: "clear" },
                )
              }
              onOpenPin={(stop) => {
                dialogFocus.current = { stopId: stop.id, part: "pin" }
                setPinTarget({ direction, stopId: stop.id })
              }}
              onOpenAdd={() => {
                dialogFocus.current = { add: direction }
                setAddTarget(direction)
              }}
            />
          ))}
        </div>

        {issues.messages.length > 0 && <IssueList id="ejeep-save-hint" issues={issues} />}

        {/* The save bar follows the operator down the page while there are edits. */}
        <div
          className={cn(
            "flex flex-col gap-3 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between",
            dirty && "sticky bottom-3 z-10 border-primary/30 shadow-lg",
          )}
        >
          <p id="ejeep-save-status" className={cn("text-sm", dirty ? "font-medium text-foreground" : "text-muted-foreground")}>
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
              aria-describedby={issues.messages.length > 0 ? "ejeep-save-status ejeep-save-hint" : "ejeep-save-status"}
            >
              <Save className="h-4 w-4" aria-hidden="true" />
              Save changes
            </Button>
          </div>
        </div>
      </div>

      <PinDialog
        stop={pinStop}
        shared={pinStop ? shared.has(pinStop.placeId) : false}
        bounds={bounds}
        onClose={() => setPinTarget(null)}
        onCloseAutoFocus={onDialogCloseAutoFocus}
        onSave={(pin) => {
          if (!pinStop) return
          edit(
            setPlacePin(draft, pinStop.placeId, pin),
            `Map pin set for ${normaliseName(pinStop.name)}${shared.has(pinStop.placeId) ? " in both directions" : ""}.`,
          )
          setPinTarget(null)
        }}
      />

      <AddStopDialog
        direction={addTarget}
        draft={draft}
        removed={addTarget ? removedStops(base, draft, addTarget) : []}
        limits={limits}
        bounds={bounds}
        onClose={() => setAddTarget(null)}
        onCloseAutoFocus={onDialogCloseAutoFocus}
        onAdd={(result, direction) => {
          const position = result.draft[direction].findIndex((s) => s.id === result.stop.id) + 1
          edit(result.draft, `${result.stop.name} added as ${DIRECTION_NOTE[direction]} stop ${position}.`)
          dialogFocus.current = { stopId: result.stop.id, part: "name" }
          setAddTarget(null)
        }}
        onRestore={(key, direction) => {
          const result = restoreStop(base, draft, direction, key)
          if (!result) return
          edit(result.draft, `${normaliseName(result.stop.name)} restored as ${DIRECTION_NOTE[direction]} stop ${result.position + 1}.`)
          dialogFocus.current = { stopId: result.stop.id, part: "name" }
          setAddTarget(null)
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
            <AlertDialogDescription>
              Your edits to the e-jeep stops are lost and the saved stops are shown again.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                loadService(query.data?.service ?? base)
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
          className="max-h-[90vh] max-w-2xl overflow-y-auto"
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
            <AlertDialogTitle>Save the e-jeep stops?</AlertDialogTitle>
            <AlertDialogDescription>
              The passenger and driver apps read the stops from the server, so no app update is needed.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-4 text-sm">
            <section aria-labelledby="ejeep-confirm-changes">
              <h3 id="ejeep-confirm-changes" className="font-semibold">
                {plural(summary.count, "change")}
              </h3>
              <ul className="mt-2 list-disc space-y-1 pl-5 text-foreground/90">
                {lines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
            {orders.length > 0 && (
              <section aria-labelledby="ejeep-confirm-order" className="space-y-3">
                <h3 id="ejeep-confirm-order" className="font-semibold">
                  Stops in riding order
                </h3>
                {orders.map((order) => (
                  <div key={order.direction} className="rounded-lg border p-3">
                    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                      {directionHeading(order.direction)}
                    </h4>
                    <StopOrder label="Now" names={order.before} muted />
                    <StopOrder label="After saving" names={order.after} />
                  </div>
                ))}
              </section>
            )}
            <section aria-labelledby="ejeep-confirm-effect" className="rounded-lg border bg-surface-sunken p-3">
              <h3 id="ejeep-confirm-effect" className="font-semibold">What passengers and drivers get</h3>
              <ul className="mt-1 list-disc space-y-1 pl-5 text-foreground/90">
                {effectLines.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </section>
            {remoteChanged && (
              <p role="alert" className="rounded-lg border border-warning/40 bg-warning/10 p-3 font-medium">
                Another admin has just changed the stops. Saving will be refused; reload the latest stops instead.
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
    </EditorCard>
  )
}

// ---------------------------------------------------------------- layout pieces

function EditorCard({ enabled, dirty = false, children }: { enabled?: boolean; dirty?: boolean; children: React.ReactNode }) {
  return (
    <SectionCard
      id="ejeep-stops"
      // Visible overflow so the save bar can stick to the bottom of the window.
      className="relative overflow-visible"
      title={
        <span className="flex flex-wrap items-center gap-2">
          E-jeep stops
          {enabled === false && <ToneBadge tone="neutral">Service paused</ToneBadge>}
          {dirty && (
            <ToneBadge tone="warning" dot>
              Unsaved changes
            </ToneBadge>
          )}
        </span>
      }
      description="Where the e-jeep stops in each direction, in riding order. Passengers book between these stops."
    >
      {children}
    </SectionCard>
  )
}

/** One direction's stop names as "1 A → 2 B → 3 C". */
function StopOrder({ label, names, muted = false }: { label: string; names: string[]; muted?: boolean }) {
  return (
    <div className="mt-2 grid gap-1 sm:grid-cols-[6.5rem_1fr]">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <ol className={cn("flex flex-wrap items-center gap-x-1.5 gap-y-1", muted ? "text-muted-foreground" : "text-foreground")} aria-label={`${label}: ${names.length} stops`}>
        {names.map((name, index) => (
          <li key={`${index}-${name}`} className="flex items-center gap-1.5">
            {index > 0 && <span aria-hidden="true">→</span>}
            <span>
              <span className="tabular-nums font-semibold">{index + 1}</span> {name}
            </span>
          </li>
        ))}
      </ol>
    </div>
  )
}

function DepartureCounts({
  byDirection,
  directions,
}: {
  byDirection: Record<StopDirection, Counts>
  directions: StopDirection[]
}) {
  if (directions.length === 0) {
    return (
      <section aria-labelledby="ejeep-departures-heading" className="rounded-lg border border-dashed p-3">
        <h3 id="ejeep-departures-heading" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Effect on upcoming departures
        </h3>
        <p className="mt-1 text-sm text-muted-foreground">
          No changes yet. Once you edit a direction, this shows how many of its departures would switch to the new stops.
        </p>
      </section>
    )
  }
  const counts = countsFor(byDirection, directions)
  const scope = directions.length === STOP_DIRECTIONS.length ? "both directions" : DIRECTION_ROUTE[directions[0]!]
  const kept = keptBreakdown(counts)
  return (
    <section aria-labelledby="ejeep-departures-heading" className="rounded-lg border bg-surface-sunken p-3">
      <h3 id="ejeep-departures-heading" className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
        If you save now ({scope})
      </h3>
      <dl className="mt-2 grid gap-3 sm:grid-cols-2">
        <div>
          <dt className="text-xs text-muted-foreground">Switch to the new stops</dt>
          <dd className="text-lg font-semibold tabular-nums">{counts.willUpdate}</dd>
          <dd className="text-xs text-muted-foreground">Upcoming, no bookings yet</dd>
        </div>
        <div>
          <dt className="text-xs text-muted-foreground">Keep their current stops</dt>
          <dd className="text-lg font-semibold tabular-nums">{counts.willKeep}</dd>
          <dd className="text-xs text-muted-foreground">{kept || "None booked or under way"}</dd>
        </div>
      </dl>
    </section>
  )
}

function IssueList({ id, issues }: { id: string; issues: DraftIssues }) {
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

interface StopColumnProps {
  direction: StopDirection
  stops: DraftStop[]
  removed: FixedLoopStop[]
  base: AdminFixedLoopService
  issues: DraftIssues
  limits: StopLimits
  shared: Set<string>
  canAddFromOther: boolean
  registerFocus: (id: string) => (element: HTMLElement | null) => void
  onRename: (stop: DraftStop, name: string) => void
  onMove: (index: number, delta: -1 | 1) => void
  onRemove: (index: number) => void
  onRestore: (key: string) => void
  onClearPin: (stop: DraftStop) => void
  onOpenPin: (stop: DraftStop) => void
  onOpenAdd: () => void
}

function StopColumn({
  direction,
  stops,
  removed,
  base,
  issues,
  limits,
  shared,
  canAddFromOther,
  registerFocus,
  onRename,
  onMove,
  onRemove,
  onRestore,
  onClearPin,
  onOpenPin,
  onOpenAdd,
}: StopColumnProps) {
  const headingId = useId()
  const removedHeadingId = useId()
  const word = DIRECTION_WORD[direction]
  const atMin = stops.length <= limits.minStops
  const atMax = stops.length >= limits.maxStops
  const listError = issues.directions[direction]
  const first = stops[0] ? normaliseName(stops[0].name) : ""
  const last = stops.length > 1 ? normaliseName(stops[stops.length - 1]!.name) : ""
  const savedKeys = new Set(base[direction].map((s) => s.key))

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-3 rounded-xl border p-3 sm:p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 id={headingId} className="font-semibold leading-tight">
            {directionHeading(direction)}
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {stops.length} stop{stops.length === 1 ? "" : "s"}
            {first && last ? ` · ${first} to ${last}` : ""}
          </p>
        </div>
        <Button
          ref={registerFocus(`add:${direction}`)}
          type="button"
          variant="outline"
          size="sm"
          className="gap-2"
          onClick={onOpenAdd}
          disabled={atMax}
          aria-label={direction === "outboundStops" ? "Add an outbound stop" : "Add a return stop"}
        >
          <Plus className="h-4 w-4" aria-hidden="true" />
          Add stop
        </Button>
      </div>

      {listError && (
        <p className="text-sm font-medium text-destructive-strong" role="alert">
          {listError}
        </p>
      )}

      <ol className="space-y-2" aria-label={`${word} stops in riding order`}>
        {stops.map((stop, index) => (
          <StopRow
            key={stop.id}
            direction={direction}
            stop={stop}
            index={index}
            total={stops.length}
            error={issues.stops[stop.id]}
            isShared={shared.has(stop.placeId)}
            isNew={stop.key === null || !savedKeys.has(stop.key)}
            removeDisabled={atMin}
            registerFocus={registerFocus}
            onRename={(name) => onRename(stop, name)}
            onMove={(delta) => onMove(index, delta)}
            onRemove={() => onRemove(index)}
            onClearPin={() => onClearPin(stop)}
            onOpenPin={() => onOpenPin(stop)}
          />
        ))}
      </ol>

      {removed.length > 0 && (
        <section aria-labelledby={removedHeadingId} className="rounded-lg border border-dashed p-3">
          <h4 id={removedHeadingId} className="text-xs font-semibold text-muted-foreground">
            Removed from this direction (not saved yet)
          </h4>
          <ul className="mt-2 space-y-1.5">
            {removed.map((stop) => (
              <li key={stop.key} className="flex items-center justify-between gap-2 text-sm">
                <span className="min-w-0 truncate text-muted-foreground">
                  {stop.name}
                  {hasPin(stop) ? " · pinned" : ""}
                </span>
                <Button
                  ref={registerFocus(restoreFocusId(direction, stop.key))}
                  type="button"
                  variant="outline"
                  size="sm"
                  className="shrink-0 gap-1.5"
                  onClick={() => onRestore(stop.key)}
                  disabled={atMax}
                  aria-label={`Restore ${stop.name} to the ${DIRECTION_NOTE[direction]} stops`}
                >
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                  Restore
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className="text-xs text-muted-foreground">
        {atMin
          ? `Each direction needs at least ${limits.minStops} stops, so stops cannot be removed until you add another.`
          : atMax
            ? `This direction has the most stops allowed (${limits.maxStops}).`
            : canAddFromOther
              ? "Add a new place, or one already in the other direction."
              : "Add a new place to this direction."}
      </p>
    </section>
  )
}

interface StopRowProps {
  direction: StopDirection
  stop: DraftStop
  index: number
  total: number
  error?: string
  isShared: boolean
  isNew: boolean
  removeDisabled: boolean
  registerFocus: (id: string) => (element: HTMLElement | null) => void
  onRename: (name: string) => void
  onMove: (delta: -1 | 1) => void
  onRemove: () => void
  onClearPin: () => void
  onOpenPin: () => void
}

function StopRow({
  direction,
  stop,
  index,
  total,
  error,
  isShared,
  isNew,
  removeDisabled,
  registerFocus,
  onRename,
  onMove,
  onRemove,
  onClearPin,
  onOpenPin,
}: StopRowProps) {
  const inputId = useId()
  const errorId = `${inputId}-error`
  const badgesId = `${inputId}-badges`
  const pinned = hasPin(stop)
  const label = normaliseName(stop.name) || `stop ${index + 1}`
  const where = `${DIRECTION_WORD[direction]} stop ${index + 1}`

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
              {where} name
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
                buttonRef={registerFocus(`${stop.id}:clear`)}
                label={`Clear the map pin of ${label}`}
                icon={MapPinOff}
                disabled={!pinned}
                onClick={onClearPin}
              />
              <IconAction
                buttonRef={registerFocus(`${stop.id}:remove`)}
                label={removeDisabled ? `${label} cannot be removed: each direction needs at least 2 stops` : `Remove ${label} from this direction`}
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
          <div id={badgesId} className="flex min-w-0 flex-wrap items-center gap-1.5">
            {pinned ? (
              <ToneBadge tone="success" icon={MapPin}>
                Pinned
              </ToneBadge>
            ) : (
              <ToneBadge tone="neutral" icon={MapPinOff}>
                No map pin
              </ToneBadge>
            )}
            {isShared && (
              <ToneBadge tone="info" icon={ArrowLeftRight}>
                Both directions
              </ToneBadge>
            )}
            {isNew && <ToneBadge tone="brand">Added (not saved)</ToneBadge>}
            {pinned && <span className="font-mono text-[11px] text-muted-foreground">{formatPin(stop)}</span>}
            {isShared && <span className="text-[11px] text-muted-foreground">Renaming changes both directions.</span>}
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

// ---------------------------------------------------------------- pin fields and dialogs

/**
 * Latitude and longitude with a map. A problem is shown once the operator
 * leaves a field, picks on the map or submits (`revealSignal` changes), not
 * on every keystroke: typing "1" on the way to "18.3" is not an error yet.
 */
function PinFields({
  idPrefix,
  latText,
  lonText,
  markerTitle,
  error,
  revealSignal,
  onChange,
}: {
  idPrefix: string
  latText: string
  lonText: string
  markerTitle: string
  error: string | null
  revealSignal: number
  onChange: (latText: string, lonText: string) => void
}) {
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    if (revealSignal > 0) setRevealed(true)
  }, [revealSignal])
  const parsed = parsePinInput(latText, lonText)
  const pin = "pin" in parsed ? parsed.pin : null
  const errorId = `${idPrefix}-pin-error`
  const helpId = `${idPrefix}-pin-help`
  const shown = revealed ? error : null
  const mapAvailable = Boolean(googleMapsBrowserKey)
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground" id={helpId}>
        {mapAvailable
          ? "Click the map to drop the pin, or type the coordinates."
          : "Type the latitude and longitude; the map is not available here."}
      </p>
      <StationMapPicker
        lat={pin?.lat ?? null}
        lon={pin?.lon ?? null}
        markerTitle={markerTitle}
        onChange={(lat, lon) => {
          setRevealed(true)
          onChange(lat.toFixed(7), lon.toFixed(7))
        }}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-lat`}>Latitude</Label>
          <Input
            id={`${idPrefix}-lat`}
            inputMode="decimal"
            placeholder="e.g. 18.3311841"
            value={latText}
            onChange={(event) => {
              setRevealed(false)
              onChange(event.target.value, lonText)
            }}
            onBlur={() => setRevealed(true)}
            aria-invalid={shown ? true : undefined}
            aria-describedby={shown ? errorId : helpId}
            className="font-mono"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={`${idPrefix}-lon`}>Longitude</Label>
          <Input
            id={`${idPrefix}-lon`}
            inputMode="decimal"
            placeholder="e.g. 121.372348"
            value={lonText}
            onChange={(event) => {
              setRevealed(false)
              onChange(latText, event.target.value)
            }}
            onBlur={() => setRevealed(true)}
            aria-invalid={shown ? true : undefined}
            aria-describedby={shown ? errorId : helpId}
            className="font-mono"
          />
        </div>
      </div>
      {shown && (
        <p id={errorId} className="text-xs font-medium text-destructive-strong" role="alert">
          {shown}
        </p>
      )}
    </div>
  )
}

/**
 * The typed pin and its problem. `incomplete` (only one coordinate typed) is
 * shown once the admin submits, not while they move between the two fields.
 */
function pinFieldsError(
  latText: string,
  lonText: string,
  bounds: PinBounds,
): { pin: Pin | null; error: string | null; incomplete: boolean } {
  const blank = (text: string) => text.trim() === ""
  const parsed = parsePinInput(latText, lonText)
  if ("error" in parsed) return { pin: null, error: parsed.error, incomplete: blank(latText) !== blank(lonText) }
  if (parsed.pin === null) return { pin: null, error: null, incomplete: false }
  return { pin: parsed.pin, error: pinProblem(parsed.pin, bounds), incomplete: false }
}

const focusById = (id: string) => document.getElementById(id)?.focus()

function PinDialog({
  stop,
  shared,
  bounds,
  onClose,
  onCloseAutoFocus,
  onSave,
}: {
  stop: DraftStop | null
  shared: boolean
  bounds: PinBounds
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

  const { pin, error, incomplete } = pinFieldsError(latText, lonText, bounds)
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
          focusById("ejeep-pin-lat")
        }}
      >
        <DialogHeader>
          <DialogTitle>Map pin for {name}</DialogTitle>
          <DialogDescription>
            A pin gives better distance (km) figures for trips. Passengers and drivers see the stop name, not the pin.
            {shared ? " This place is in both directions, so the pin changes in both." : ""}
          </DialogDescription>
        </DialogHeader>
        <form
          id="ejeep-pin-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (pin && !error) {
              onSave(pin)
              return
            }
            setSubmits((n) => n + 1)
            focusById("ejeep-pin-lat")
          }}
        >
          <PinFields
            idPrefix="ejeep-pin"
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
          <Button type="submit" form="ejeep-pin-form">
            Use this pin
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

type AddMode = "new" | "existing"
const END = "end"

function AddStopDialog({
  direction,
  draft,
  removed,
  limits,
  bounds,
  onClose,
  onCloseAutoFocus,
  onAdd,
  onRestore,
}: {
  direction: StopDirection | null
  draft: StopsDraft
  /** Saved stops removed from this direction: offered for restore instead of a new place. */
  removed: FixedLoopStop[]
  limits: StopLimits
  bounds: PinBounds
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  onAdd: (result: { draft: StopsDraft; stop: DraftStop }, direction: StopDirection) => void
  onRestore: (key: string, direction: StopDirection) => void
}) {
  const [mode, setMode] = useState<AddMode>("new")
  const [name, setName] = useState("")
  const [latText, setLatText] = useState("")
  const [lonText, setLonText] = useState("")
  const [placeId, setPlaceId] = useState("")
  const [position, setPosition] = useState(END)
  const [submits, setSubmits] = useState(0)
  const nameRef = useRef<HTMLInputElement>(null)
  const placeRef = useRef<HTMLButtonElement>(null)
  // Keep rendering the last direction while the dialog animates closed.
  const [shownDirection, setShownDirection] = useState<StopDirection>("outboundStops")

  useEffect(() => {
    if (!direction) return
    setShownDirection(direction)
    setMode("new")
    setName("")
    setLatText("")
    setLonText("")
    setPlaceId("")
    setPosition(END)
    setSubmits(0)
  }, [direction])

  const submitted = submits > 0
  const target = direction ?? shownDirection
  const stops = draft[target]
  const reusable = reusablePlaces(draft, target)
  const otherWord = target === "outboundStops" ? "return" : "outbound"
  const pinState = pinFieldsError(latText, lonText, bounds)
  const clean = normaliseName(name)
  const same = (other: string) => normaliseName(other).toLocaleLowerCase("en") === clean.toLocaleLowerCase("en")
  const duplicate = clean ? stops.findIndex((s) => same(s.name)) : -1
  const nameError =
    nameProblem(name, limits) ?? (duplicate >= 0 ? `Stop ${duplicate + 1} in this direction already has this name.` : null)
  const sameAsOther = mode === "new" && clean ? reusable.find((s) => same(s.name)) : undefined
  const wasRemoved = mode === "new" && clean ? removed.find((s) => same(s.name)) : undefined
  const at = position === END ? undefined : Number(position)
  const nameHintId = wasRemoved ? "ejeep-add-name-restore" : sameAsOther ? "ejeep-add-name-hint" : undefined

  const submit = () => {
    if (!direction) return
    if (mode === "new") {
      if (!nameError && !pinState.error) {
        onAdd(addNewPlace(draft, direction, { name, pin: pinState.pin }, at), direction)
        return
      }
      setSubmits((n) => n + 1)
      // Focus the first field that needs attention; its message is announced.
      if (nameError) nameRef.current?.focus()
      else focusById("ejeep-add-lat")
    } else {
      const result = placeId ? addExistingPlace(draft, direction, placeId, at) : null
      if (result) {
        onAdd(result, direction)
        return
      }
      setSubmits((n) => n + 1)
      placeRef.current?.focus()
    }
  }

  return (
    <Dialog open={direction !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-2xl overflow-y-auto" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>Add a stop: {directionHeading(target)}</DialogTitle>
          <DialogDescription>
            The stop is added to your draft. Nothing changes for passengers until you save.
          </DialogDescription>
        </DialogHeader>
        <form
          id="ejeep-add-form"
          noValidate
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault()
            submit()
          }}
        >
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">What to add</legend>
            <RadioGroup value={mode} onValueChange={(value) => setMode(value as AddMode)} className="gap-2">
              <div className="flex items-center gap-2">
                <RadioGroupItem value="new" id="ejeep-add-new" />
                <Label htmlFor="ejeep-add-new" className="font-normal">A new place</Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="existing" id="ejeep-add-existing" disabled={reusable.length === 0} />
                <Label htmlFor="ejeep-add-existing" className={cn("font-normal", reusable.length === 0 && "text-muted-foreground")}>
                  A place already in the {otherWord} direction
                  {reusable.length === 0 ? " (all of them are here already)" : ` (${reusable.length})`}
                </Label>
              </div>
            </RadioGroup>
          </fieldset>

          {mode === "new" ? (
            <div className="space-y-4">
              <div className="grid gap-1.5">
                <Label htmlFor="ejeep-add-name">Stop name</Label>
                <Input
                  id="ejeep-add-name"
                  ref={nameRef}
                  value={name}
                  placeholder="e.g. Luna Town Hall"
                  onChange={(event) => setName(event.target.value)}
                  aria-invalid={submitted && nameError ? true : undefined}
                  aria-describedby={[submitted && nameError ? "ejeep-add-name-error" : null, nameHintId].filter(Boolean).join(" ") || undefined}
                  autoComplete="off"
                  autoFocus
                />
                {submitted && nameError && (
                  <p id="ejeep-add-name-error" className="text-xs font-medium text-destructive-strong" role="alert">
                    {nameError}
                  </p>
                )}
                {wasRemoved ? (
                  <div id="ejeep-add-name-restore" className="flex flex-col gap-2 rounded-md border bg-surface-sunken p-2 text-xs sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-foreground/80">
                      "{wasRemoved.name}" was removed from this direction. Restore it to keep its saved identity
                      {hasPin(wasRemoved) ? " and map pin" : ""}.
                    </p>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="shrink-0 gap-1.5"
                      onClick={() => direction && onRestore(wasRemoved.key, direction)}
                    >
                      <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                      Restore it
                    </Button>
                  </div>
                ) : (
                  sameAsOther && (
                    <p id="ejeep-add-name-hint" className="text-xs text-muted-foreground">
                      "{normaliseName(sameAsOther.name)}" is already a stop in the {otherWord} direction. If it is the same place,
                      choose "A place already in the {otherWord} direction" so both lists share it.
                    </p>
                  )
                )}
              </div>
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">
                  Map pin <span className="font-normal text-muted-foreground">(optional)</span>
                </legend>
                <PinFields
                  idPrefix="ejeep-add"
                  latText={latText}
                  lonText={lonText}
                  markerTitle={clean || "New stop"}
                  revealSignal={submits}
                  error={pinState.incomplete && !submitted ? null : pinState.error}
                  onChange={(lat, lon) => {
                    setLatText(lat)
                    setLonText(lon)
                  }}
                />
              </fieldset>
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="ejeep-add-place">Place</Label>
              <Select value={placeId} onValueChange={setPlaceId}>
                <SelectTrigger
                  id="ejeep-add-place"
                  ref={placeRef}
                  aria-invalid={submitted && !placeId ? true : undefined}
                  aria-describedby={submitted && !placeId ? "ejeep-add-place-error ejeep-add-place-help" : "ejeep-add-place-help"}
                >
                  <SelectValue placeholder="Choose a place" />
                </SelectTrigger>
                <SelectContent>
                  {reusable.map((stop) => (
                    <SelectItem key={stop.placeId} value={stop.placeId}>
                      {normaliseName(stop.name)}
                      {hasPin(stop) ? " · pinned" : " · no pin"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id="ejeep-add-place-help" className="text-xs text-muted-foreground">
                It keeps the same name and pin as in the {otherWord} direction; later edits change both.
              </p>
              {submitted && !placeId && (
                <p id="ejeep-add-place-error" className="text-xs font-medium text-destructive-strong" role="alert">
                  Choose a place.
                </p>
              )}
            </div>
          )}

          <div className="grid gap-1.5">
            <Label htmlFor="ejeep-add-position">Position</Label>
            <Select value={position} onValueChange={setPosition}>
              <SelectTrigger id="ejeep-add-position">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={END}>At the end (stop {stops.length + 1})</SelectItem>
                {stops.map((stop, index) => (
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
          <Button type="submit" form="ejeep-add-form" className="gap-2">
            <Plus className="h-4 w-4" aria-hidden="true" />
            Add stop
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
