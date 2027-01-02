import { useId, useLayoutEffect, useRef, useState, type RefObject } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  cancelEjeepRuns,
  changeEjeepDriver,
  endEjeepRun,
  getGetEjeepDayQueryKey,
  getListEjeepDriversQueryKey,
  restoreEjeepRuns,
  switchEjeep,
  useCancelEjeepRuns,
  useChangeEjeepDriver,
  useEndEjeepRun,
  useGetEjeepDay,
  useListEjeepDrivers,
  useRestoreEjeepRuns,
  useSwitchEjeep,
  type EjeepCancelReason,
  type EjeepDayResponse,
  type EjeepDayRun,
  type EjeepDriversResponseItemsItem,
  type SwitchEjeepResponse,
} from "@workspace/api-client-react"
import {
  CancelView,
  DriverView,
  EndView,
  OnTheRoadView,
  RestoreView,
  SwitchOffView,
  SwitchOnView,
  type CancelChoice,
  type CancelDraft,
  type EndDraft,
  type WindowState,
} from "@/components/ejeep-window-views"
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog"
import { useDoubleClickGuard } from "@/hooks/use-double-click-guard"
import { useLastError } from "@/hooks/use-last-error"
import { useReturnFocus } from "@/hooks/use-return-focus"
import { readAgain } from "@/lib/change-loaded"
import { sinceWords, timeWords } from "@/lib/dates"
import {
  arrivedMessage,
  arrivedWords,
  callAfterSwitch,
  cancelDone,
  cancelMessage,
  cannotGoOnWords,
  countWords,
  dayName,
  dayTabs,
  driverDone,
  driverNowWords,
  endDone,
  endMessage,
  hasPartOfDay,
  isCancelled,
  leftTodayWords,
  nameAmong,
  nextTripWords,
  oldWords,
  onTheRoadWords,
  partEnd,
  phoneSeen,
  restoreDone,
  restoreMessage,
  runAgainWords,
  runAlready,
  runsWords,
  switchDone,
  switchOffMessage,
  theTrips,
  tripOnTheRoad,
  tripsOf,
  type Done,
} from "@/lib/ejeep-day"
import { tripName } from "@/lib/ejeep-problem"
import { failedTitle, givesUp, maybeSaved, requestErrorText } from "@/lib/request-error"
import { askWaitsAgain } from "@/lib/waits-query"

/** So often the page asks what happens on the road. */
export const EJEEP_POLL_MS = 15_000

/** What the office asked for. A new object for each time a window opens. */
export type EjeepRequest =
  /** `run`: from the row of a trip or from a yellow box. `only`: this trip was meant, so it is chosen already. */
  | { kind: "cancel"; date: string; run?: EjeepDayRun; only?: boolean }
  | { kind: "restore"; runs: EjeepDayRun[] }
  | { kind: "end"; run: EjeepDayRun }
  | { kind: "driver" }
  | { kind: "switch" }
type Asks<Kind extends EjeepRequest["kind"]> = { request: Extract<EjeepRequest, { kind: Kind }> }

/** The newest answers of the server: about today, and about the day that is open on the page. */
export interface EjeepDays {
  today: EjeepDayResponse
  day: EjeepDayResponse
}

/** What every window gets from the frame around it. */
interface Inside {
  /** `other`: the trips of another day, when the answer about them got lost. */
  days: EjeepDays & { other?: EjeepDayResponse }
  now: Date
  /** The press before got no answer. */
  isAgain: boolean
  /** Something else is chosen, so the window goes by the newest numbers. */
  onNewChoice: () => void
  /**
   * Sends once. `no` is the headline when the server refused, `done` what is not sure when no answer came.
   * `other`: the day of these trips when the page does not have it.
   */
  send: (ask: () => Promise<Done>, said: { no: string; done: string }, other?: EjeepDayResponse) => Promise<void>
  onRequest: (request: EjeepRequest) => void
  state: WindowState
}

/**
 * The windows of the e-jeep page: cancel, bring back, end, the driver and the
 * switch. A press that did not work stays here with everything that was chosen.
 * After one that worked the window closes, and the page shows what was done.
 */
export function EjeepWindow({
  request,
  onRequest,
  onDone,
  days,
  now,
  old,
  focusAfter,
}: {
  /** Null while it is closed. */
  request: EjeepRequest | null
  onRequest: (request: EjeepRequest | null) => void
  /** Closes the window and shows the box with what was done. */
  onDone: (done: Done) => void
  days: EjeepDays
  /** The server's clock. */
  now: Date
  /** The page can't reach the server: from when its numbers are. */
  old: string | null
  /** The box with what was done: there the keyboard goes on. */
  focusAfter: RefObject<HTMLElement | null>
}) {
  const queryClient = useQueryClient()
  const { remember, onCloseAutoFocus } = useReturnFocus()
  // What was asked last stays while the window fades out, so that its words do not vanish first.
  const [shown, setShown] = useState<{ request: EjeepRequest; n: number } | null>(null)
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<WindowState["problem"]>(null)
  // The change can be saved although its answer got lost, and the page behind may show it by now. The
  // window keeps the numbers it asked with until something else is chosen: so the next press asks for the
  // same again, and the box after it still says what was done and whom to call.
  const [kept, setKept] = useState<Inside["days"] | null>(null)
  const busy = useRef(false)
  const isDone = useRef(false)
  const windowRef = useRef<HTMLDivElement>(null)
  const guard = useDoubleClickGuard(`${shown?.n}`)

  if (request && request !== shown?.request) {
    setShown({ request, n: (shown?.n ?? 0) + 1 })
    setProblem(null)
    setKept(null)
  }

  // One window can lead to the next one, for example from the driver to the trip on the road.
  // The harmless button is one of the last things in it: on a small phone the title would scroll out of sight.
  useLayoutEffect(() => {
    windowRef.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true })
  }, [shown?.n])

  const asked = kept ?? days
  const send: Inside["send"] = async (ask, { no, done }, other) => {
    if (busy.current) return
    busy.current = true
    setSending(true)
    setProblem(null)
    try {
      onDone(await ask())
      isDone.current = true
    } catch (error) {
      setProblem({ title: failedTitle(error, no, done), text: requestErrorText(error) })
      setKept(maybeSaved(error) ? { ...asked, other } : null)
    }
    busy.current = false
    setSending(false)
    // Also when it was refused: somebody else was faster.
    readAgain(queryClient, { queryKey: getGetEjeepDayQueryKey() })
    askWaitsAgain(queryClient)
  }

  const inside: Inside = {
    days: asked,
    now,
    isAgain: kept !== null,
    onNewChoice: () => setKept(null),
    send,
    onRequest,
    state: {
      sending,
      problem,
      old: kept ? `What you see here is from ${timeWords((kept.other ?? kept.today).now, now)}.` : old,
      onBack: () => onRequest(null),
    },
  }
  return (
    <AlertDialog
      open={request !== null}
      onOpenChange={(open) => {
        // The answer must be seen, so the window stays until it has come.
        if (!open && !sending) onRequest(null)
      }}
    >
      <AlertDialogContent
        ref={windowRef}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          isDone.current = false
          remember()
          const harmless = (event.currentTarget as HTMLElement).querySelector<HTMLElement>("[data-autofocus]")
          harmless?.focus({ preventScroll: true })
        }}
        onCloseAutoFocus={(event) => {
          if (!isDone.current) onCloseAutoFocus(event)
          if (event.defaultPrevented) return
          event.preventDefault()
          const next = isDone.current ? focusAfter.current : null
          // What was done must be seen. Without it the page stays where it is.
          if (next) next.focus()
          else document.getElementById("main-content")?.focus({ preventScroll: true })
        }}
      >
        <div className="grid min-w-0 gap-4" data-typed-for-now {...guard}>
          {shown?.request.kind === "cancel" && <CancelWindow key={shown.n} request={shown.request} {...inside} />}
          {shown?.request.kind === "restore" && <RestoreWindow key={shown.n} request={shown.request} {...inside} />}
          {shown?.request.kind === "end" && <EndWindow key={shown.n} request={shown.request} {...inside} />}
          {shown?.request.kind === "driver" && <DriverWindow key={shown.n} {...inside} />}
          {shown?.request.kind === "switch" && <SwitchWindow key={shown.n} {...inside} />}
        </div>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** The trips of a day. Of an earlier one often only those are read that nobody ended. */
function tripsOn({ today, day }: EjeepDays, date: string): EjeepDayRun[] {
  const read = [today, day].find((one) => one.date === date)
  return read ? read.runs : today.open.filter(({ serviceDate }) => serviceDate === date)
}

/** The same trip as the server saw it last. One of an earlier day is not there any more when it has ended. */
const newest = (days: EjeepDays, run: EjeepDayRun): EjeepDayRun | undefined =>
  [...tripsOn(days, run.serviceDate), ...days.today.open].find(({ id }) => id === run.id)

function CancelWindow({
  request: { date, run, only = false },
  days,
  now,
  onNewChoice,
  send,
  state,
}: Inside & Asks<"cancel">) {
  const { today } = days
  const trips = tripsOn(days, date)
  const runId = run?.id ?? null
  // Read once: a choice must not come or go under the finger.
  const [choices] = useState<CancelChoice[]>(() => [
    ...(run ? ["trip" as const] : []),
    ...(hasPartOfDay(trips, runId) ? ["until" as const] : []),
    // Of an earlier day only the trip is left that nobody ended.
    ...(date < today.today ? [] : (["day", "another"] as const)),
  ])
  const [draft, setDraft] = useState<CancelDraft>({ choice: run && only ? "trip" : null, date: null, reason: null })
  const { choice, reason } = draft

  const params = { date: draft.date ?? "" }
  const another = useGetEjeepDay(params, {
    query: {
      queryKey: getGetEjeepDayQueryKey(params),
      enabled: choice === "another" && draft.date !== null,
      refetchInterval: EJEEP_POLL_MS,
    },
  })
  const anotherError = useLastError(another.error)
  const cancel = useCancelEjeepRuns({
    mutation: { mutationFn: givesUp(({ data }, options) => cancelEjeepRuns(data, options)) },
  })

  const other = days.other ?? another.data
  const otherTrips = other?.runs ?? []
  const found =
    choice === null ? [] : choice === "another" ? tripsOf("day", otherTrips, null) : tripsOf(choice, trips, runId)
  // Of an earlier day the page has only what nobody has ended or cancelled.
  const isGone = choice === "trip" && found.length === 0
  const chosen = isGone ? [run!] : found
  const isOne = chosen.length === 1

  const option = (one: CancelChoice) => {
    switch (one) {
      case "trip":
        return {
          choice: one,
          label: `Only ${run && tripName(run, now)}`,
          detail: date < today.today ? undefined : nextTripWords(trips, runId!, now),
        }
      case "until":
        return {
          choice: one,
          label: `This trip and the next ones until ${partEnd(trips, runId!)}`,
          detail: countWords(tripsOf(one, trips, runId)),
        }
      case "day":
        return {
          choice: one,
          label: date === today.today ? "All trips that are left today" : `All trips of ${dayName(date, now)}`,
          detail: countWords(tripsOf(one, trips, runId)),
        }
      case "another":
        return { choice: one, label: "All trips of another day" }
    }
  }

  return (
    <CancelView
      options={choices.map(option)}
      otherDays={dayTabs(today)
        .filter((one) => one.date !== date)
        .map((one) => ({ date: one.date, label: one.date === today.today ? "Today" : dayName(one.date, now) }))}
      another={{ ...another, error: anotherError, ...(days.other && { data: days.other, isError: false }) }}
      anotherWords={countWords(tripsOf("day", otherTrips, null))}
      anotherOld={other && oldWords(other.now, now)}
      draft={draft}
      onDraft={(next) => {
        // Another reason is for the same trips.
        if (next.choice !== choice || next.date !== draft.date) onNewChoice()
        setDraft(next)
      }}
      lines={
        isGone
          ? [{ text: "This trip is over already." }]
          : chosen.length === 0
            ? [{ text: "Choose which trips and why, then you see the message here." }]
            : cancelMessage(chosen, choice === "another" ? otherTrips : trips, reason, now)
      }
      back={isOne ? "Keep the trip" : "Keep the trips"}
      go={`Cancel ${theTrips(chosen, now)}`}
      ready={choice !== null && reason !== null}
      isOver={isGone || chosen.length === 0 || isCancelled(chosen)}
      onGo={() =>
        void send(
          async () =>
            cancelDone(
              await cancel.mutateAsync({ data: { runIds: chosen.map(({ id }) => id), reason: reason! } }),
              chosen,
              now,
            ),
          isOne
            ? { no: "The trip is not cancelled", done: "the trip is cancelled" }
            : { no: "The trips are not cancelled", done: "the trips are cancelled" },
          choice === "another" ? other : undefined,
        )
      }
      state={state}
    />
  )
}

function RestoreWindow({ request, days, now, isAgain, send, state }: Inside & Asks<"restore">) {
  const restore = useRestoreEjeepRuns({
    mutation: { mutationFn: givesUp(({ data }, options) => restoreEjeepRuns(data, options)) },
  })
  const asked = request.runs.map((run) => newest(days, run) ?? run)
  const able = asked.filter(({ comeBack }) => comeBack !== null)
  // When it is too late for all of them, the server says so.
  const trips = able.length > 0 ? able : asked
  const [first] = trips
  const isOne = trips.length === 1
  return (
    <RestoreView
      title={`Bring back ${isOne && first ? tripName(first, now) : theTrips(trips, now)}?`}
      text={runsWords(trips, now)}
      isOne={isOne}
      go={isOne ? "Bring it back" : `Bring back ${theTrips(trips, now)}`}
      isOver={runAlready(trips)}
      lines={restoreMessage(trips, now)}
      onGo={() =>
        void send(
          async () =>
            restoreDone(
              await restore.mutateAsync({ data: { runIds: trips.map(({ id }) => id) } }),
              trips,
              now,
              isAgain ? days.today.driver : null,
            ),
          isOne
            ? { no: "The trip is still cancelled", done: "the trip runs again" }
            : { no: "The trips are still cancelled", done: "the trips run again" },
        )
      }
      state={state}
    />
  )
}

function EndWindow({ request, days, now, send, state }: Inside & Asks<"end">) {
  const end = useEndEjeepRun({
    mutation: { mutationFn: givesUp(({ id, data }, options) => endEjeepRun(id, data, options)) },
  })
  const [draft, setDraft] = useState<EndDraft>({ how: null, reason: null })
  const { how, reason } = draft
  const found = newest(days, request.run)
  const run = found ?? request.run
  const isOver = !found?.canEnd
  const lines = () => {
    if (isOver) return [{ text: "This trip has ended already." }]
    if (how === "arrived") return arrivedMessage(run, now)
    return how === "cannot_go_on" ? endMessage(run, reason, now) : []
  }
  return (
    <EndView
      title={`End ${tripName(run, now)}?`}
      since={sinceWords(run.startedAt ?? run.departureAt, now)}
      phone={phoneSeen(days.today, now)}
      isFromTheMap={Boolean(days.today.place?.near)}
      arrived={arrivedWords(run)}
      cannotGoOn={cannotGoOnWords(run, now)}
      isOver={isOver}
      draft={draft}
      onDraft={setDraft}
      lines={lines()}
      onGo={() =>
        void send(
          async () =>
            endDone(
              await end.mutateAsync({
                id: run.id,
                data: how === "arrived" ? { how } : { how: "cannot_go_on", reason },
              }),
              run,
              now,
            ),
          // The server says no only when somebody else has ended it.
          { no: "Nothing was changed", done: "the trip has ended" },
        )
      }
      state={state}
    />
  )
}

function DriverWindow({ days: { today }, now, isAgain, onNewChoice, send, onRequest, state }: Inside) {
  // Read once: who had the e-jeep when the window came up is sent too, so that the server can say when somebody else was faster.
  const [{ driver, road }] = useState(() => ({ driver: today.driver, road: tripOnTheRoad(today) }))
  // Each window has its own list: the window before is still there while it fades out, and after a change its list names the wrong drivers.
  const queryKey = [...getListEjeepDriversQueryKey(), useId()]
  const drivers = useListEjeepDrivers({ query: { queryKey, enabled: road === null, gcTime: 0 } })
  const driversError = useLastError(drivers.error)
  const change = useChangeEjeepDriver({
    mutation: { mutationFn: givesUp(({ data }, options) => changeEjeepDriver(data, options)) },
  })
  const [chosen, setChosen] = useState<EjeepDriversResponseItemsItem | null>(null)

  if (road) {
    return (
      <OnTheRoadView
        title="Who drives the e-jeep?"
        text={driverNowWords(driver)}
        road={`${onTheRoadWords(road, now)} Another driver can have the e-jeep when it has ended.`}
        onEnd={() => onRequest({ kind: "end", run: road })}
        state={state}
      />
    )
  }
  const items = drivers.data?.items ?? []
  const next = chosen && nameAmong(chosen, [driver, ...items.filter(({ id }) => id !== chosen.id)])
  return (
    <DriverView
      now={driverNowWords(driver)}
      drivers={{ ...drivers, error: driversError }}
      items={items}
      chosen={chosen}
      onChoose={(one) => {
        onNewChoice()
        setChosen(one)
      }}
      next={next}
      last={nameAmong(driver, items)}
      left={next ? leftTodayWords(today.runs, next) : ""}
      isOn={today.enabled}
      onGo={() =>
        void send(
          async () =>
            driverDone(
              await change.mutateAsync({ data: { driverId: chosen!.id, expectedDriverId: driver.id } }),
              today.enabled,
              isAgain ? driver : null,
            ),
          { no: "The driver was not changed", done: "the driver was changed" },
        )
      }
      state={state}
    />
  )
}

function SwitchWindow({ days, now, isAgain, send, onRequest, state }: Inside) {
  const { today } = days
  // Read once: the window must not turn into the opposite question when somebody else has switched meanwhile.
  const [{ isOn, road }] = useState(() => ({ isOn: today.enabled, road: tripOnTheRoad(today) }))
  const [reason, setReason] = useState<EjeepCancelReason | null>(null)
  const turn = useSwitchEjeep({
    mutation: { mutationFn: givesUp(({ data }, options) => switchEjeep(data, options)) },
  })
  const nobody = today.driver.problem && driverNowWords(today.driver)
  // "Change driver" must not turn into "Switch it on" under the finger, so it stays until the window closes.
  const [nobodyMayDrive, setNobodyMayDrive] = useState(nobody)
  if (nobody && !nobodyMayDrive) setNobodyMayDrive(nobody)

  const again = isAgain ? { ...today.driver, ...(!isOn && { toCall: callAfterSwitch(days) }) } : null
  const doneWith = (answer: SwitchEjeepResponse) => switchDone(answer, now, again)
  if (!isOn) {
    return (
      <SwitchOnView
        nobodyMayDrive={nobodyMayDrive}
        runAgain={runAgainWords(today.runAgain)}
        onGo={() =>
          void send(async () => doneWith(await turn.mutateAsync({ data: { enabled: true } })), {
            no: "The e-jeep is still switched off",
            done: "the e-jeep is switched on",
          })
        }
        onChangeDriver={() => onRequest({ kind: "driver" })}
        state={state}
      />
    )
  }
  if (road) {
    return (
      <OnTheRoadView
        title="Switch the e-jeep off?"
        road={`${onTheRoadWords(road, now)} The e-jeep can be switched off when it has ended.`}
        onEnd={() => onRequest({ kind: "end", run: road })}
        state={state}
      />
    )
  }
  return (
    <SwitchOffView
      reason={reason}
      onReason={setReason}
      lines={switchOffMessage(today.coming, reason, now)}
      onGo={() =>
        void send(async () => doneWith(await turn.mutateAsync({ data: { enabled: false, reason } })), {
          no: "The e-jeep is still switched on",
          done: "the e-jeep is switched off",
        })
      }
      state={state}
    />
  )
}
