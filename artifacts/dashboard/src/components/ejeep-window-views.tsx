import type { ReactNode } from "react"
import { Link } from "wouter"
import type { EjeepCancelReason, EjeepDriversResponseItemsItem } from "@workspace/api-client-react"
import { OsmCredit } from "@/components/osm-credit"
import { PEOPLE } from "@/components/people-tabs"
import { ErrorState, LoadingState, NotUpToDate } from "@/components/query-state"
import {
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { switchOnWhen, type Line, type TripChoice } from "@/lib/ejeep-day"
import { REASON_WORDS } from "@/lib/ejeep-words"
import { loadState, type LoadLike } from "@/lib/load-state"
import { requestErrorText } from "@/lib/request-error"
import { phoneWords } from "@/lib/sos-words"
import { cn } from "@/lib/utils"

/** What stands inside the windows of the e-jeep page (components/ejeep-window.tsx). Without hooks, so that tests can press the buttons. */

/** The same in every window. */
export interface WindowState {
  sending: boolean
  problem: { title: string; text: string } | null
  /** The page can't reach the server: from when its numbers are. */
  old: string | null
  onBack: () => void
}

/** A question of the server that is still open, failed or answered. */
type Asked = LoadLike & { error: unknown; dataUpdatedAt: number; isFetching: boolean; refetch: () => unknown }

// --- the parts ------------------------------------------------------------------

/** The question and its two buttons. The keyboard starts on the harmless one, so that Enter breaks nothing. */
function Question({
  title,
  text,
  isTextHidden = false,
  state: { sending, problem, old, onBack },
  back,
  action,
  children,
}: {
  title: string
  text: ReactNode
  /** Only for a screen reader: the eye sees it from the choices. */
  isTextHidden?: boolean
  state: WindowState
  back: string
  action: ReactNode
  children?: ReactNode
}) {
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription className={isTextHidden ? "sr-only" : undefined}>{text}</AlertDialogDescription>
      </AlertDialogHeader>
      {children}
      {old && <p className="text-sm font-medium text-warning">{old}</p>}
      {problem && (
        <div
          role="alert"
          className="rounded-md border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive-strong"
        >
          <p className="font-medium">{problem.title}</p>
          <p>{problem.text}</p>
        </div>
      )}
      <AlertDialogFooter>
        <Button
          variant="outline"
          className="mt-2 h-11 aria-disabled:opacity-50 sm:mt-0 sm:h-10"
          aria-disabled={sending}
          onClick={() => {
            if (!sending) onBack()
          }}
          data-autofocus
        >
          {back}
        </Button>
        {action}
      </AlertDialogFooter>
    </>
  )
}

/** The button that does it. */
function Go({
  words,
  ready = true,
  isOver = false,
  isRed = false,
  sending = false,
  onPress,
}: {
  words: string
  /** Everything is chosen. */
  ready?: boolean
  /** Somebody else was faster: nothing is left to do. */
  isOver?: boolean
  isRed?: boolean
  sending?: boolean
  onPress: () => void
}) {
  const isOff = isOver || sending
  return (
    <Button
      className={cn(
        "h-11 aria-disabled:opacity-50 sm:h-10",
        isRed && "bg-destructive-strong text-white hover:bg-destructive-strong/90 dark:bg-destructive",
      )}
      // Only without a choice: a button that is switched off under the finger loses the keyboard's place.
      disabled={!ready}
      aria-disabled={isOff}
      onClick={() => {
        if (!isOff) onPress()
      }}
    >
      {sending ? "Sending…" : words}
    </Button>
  )
}

function Choices({ legend, sending, children }: { legend: string; sending: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={sending} className="space-y-2">
      <legend className="sr-only">{legend}</legend>
      {children}
    </fieldset>
  )
}

function Choice({
  group,
  label,
  detail,
  isChosen,
  onChoose,
  children,
}: {
  group: string
  label: string
  detail?: string
  isChosen: boolean
  onChoose: () => void
  /** What this choice asks next. */
  children?: ReactNode
}) {
  return (
    <div className={cn("rounded-md border text-sm", isChosen && "border-success bg-success/7")}>
      <label className="flex min-h-11 cursor-pointer gap-3 px-3 py-2.5">
        <input
          type="radio"
          name={group}
          checked={isChosen}
          onChange={onChoose}
          className="mt-0.5 h-4 w-4 shrink-0 accent-success"
        />
        <span className="min-w-0">
          <span className="block font-medium">{label}</span>
          {detail && <span className="block text-[13px] text-muted-foreground">{detail}</span>}
        </span>
      </label>
      {children && <div className="space-y-2 pb-3 pl-10 pr-3">{children}</div>}
    </div>
  )
}

const LIST =
  "h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:h-9 sm:text-sm"

const REASONS = Object.entries(REASON_WORDS) as [EjeepCancelReason, string][]

function Why({
  reason,
  sending,
  onReason,
}: {
  reason: EjeepCancelReason | null
  sending: boolean
  onReason: (reason: EjeepCancelReason) => void
}) {
  return (
    <div>
      <label htmlFor="ejeep-why" className="mb-2 block text-sm font-medium">
        Why?
      </label>
      <select
        id="ejeep-why"
        value={reason ?? ""}
        disabled={sending}
        onChange={(event) => onReason(event.target.value as EjeepCancelReason)}
        className={LIST}
      >
        <option value="" disabled>
          Choose a reason
        </option>
        {REASONS.map(([value, words]) => (
          <option key={value} value={value}>
            {words}
          </option>
        ))}
      </select>
    </div>
  )
}

/** The grey box: what the press will do. A screen reader says it when a choice changes it. */
function Outcome({ isEmpty = false, children }: { isEmpty?: boolean; children: ReactNode }) {
  return (
    <div
      aria-live="polite"
      // Empty it is there too: a screen reader does not say what comes together with its box.
      className={isEmpty ? "sr-only" : "space-y-1 rounded-md bg-surface-sunken px-3 py-2.5 text-sm"}
    >
      {children}
    </div>
  )
}

function MessageBox({ lines }: { lines: Line[] }) {
  return (
    <Outcome isEmpty={lines.length === 0}>
      {lines.map(({ text, message }) => (
        <p key={text} className={message ? "font-medium" : "text-[13px] text-muted-foreground"}>
          {text}
        </p>
      ))}
    </Outcome>
  )
}

// --- cancel -----------------------------------------------------------------------

export type CancelChoice = TripChoice | "another"

export interface CancelDraft {
  choice: CancelChoice | null
  /** The other day. */
  date: string | null
  reason: EjeepCancelReason | null
}

export function CancelView({
  options,
  otherDays,
  another,
  anotherWords,
  anotherOld,
  draft,
  onDraft,
  lines,
  back,
  go,
  ready,
  isOver,
  onGo,
  state,
}: {
  options: { choice: CancelChoice; label: string; detail?: string }[]
  otherDays: { date: string; label: string }[]
  /** The trips of the other day, asked when it is chosen. */
  another: Asked
  anotherWords: string
  /** From when they are, for the case that the server does not answer any more. */
  anotherOld?: string
  draft: CancelDraft
  onDraft: (draft: CancelDraft) => void
  lines: Line[]
  back: string
  go: string
  ready: boolean
  /** The choice has no trip that can be cancelled. */
  isOver: boolean
  onGo: () => void
  state: WindowState
}) {
  const { sending } = state
  return (
    <Question
      title="Cancel e-jeep trips"
      text="Choose which trips do not run, and why."
      isTextHidden
      state={state}
      back={back}
      action={<Go words={go} ready={ready} isOver={isOver} isRed sending={sending} onPress={onGo} />}
    >
      <Choices legend="Which trips?" sending={sending}>
        {options.map(({ choice, label, detail }) => (
          <Choice
            key={choice}
            group="ejeep-trips"
            label={label}
            detail={detail}
            isChosen={draft.choice === choice}
            onChoose={() => onDraft({ ...draft, choice })}
          >
            {choice === "another" && draft.choice === choice && (
              <>
                <select
                  id="ejeep-other-day"
                  aria-label="Which day?"
                  value={draft.date ?? ""}
                  onChange={(event) => onDraft({ ...draft, date: event.target.value })}
                  className={LIST}
                >
                  <option value="" disabled>
                    Choose a day
                  </option>
                  {otherDays.map(({ date, label: day }) => (
                    <option key={date} value={date}>
                      {day}
                    </option>
                  ))}
                </select>
                {draft.date && <AnotherDay asked={another} words={anotherWords} old={anotherOld} />}
              </>
            )}
          </Choice>
        ))}
      </Choices>
      <Why reason={draft.reason} sending={sending} onReason={(reason) => onDraft({ ...draft, reason })} />
      <MessageBox lines={lines} />
    </Question>
  )
}

function AnotherDay({ asked, words, old }: { asked: Asked; words: string; old?: string }) {
  switch (loadState(asked)) {
    case "loading":
      return (
        <p role="status" className="text-[13px] text-muted-foreground">
          Loading the trips of this day…
        </p>
      )
    case "failed":
      return (
        <ErrorState
          compact
          title="The trips of this day could not be loaded"
          message={requestErrorText(asked.error)}
          onRetry={() => asked.refetch()}
          retrying={asked.isFetching}
        />
      )
    default:
      return (
        <>
          <p className="text-[13px] text-muted-foreground">{words}</p>
          <NotUpToDate query={asked} message={old} />
        </>
      )
  }
}

// --- bring back ---------------------------------------------------------------------

export function RestoreView({
  title,
  text,
  isOne,
  go,
  isOver,
  lines,
  onGo,
  state,
}: {
  title: string
  text: string
  isOne: boolean
  go: string
  /** None of them is cancelled any more. */
  isOver: boolean
  lines: Line[]
  onGo: () => void
  state: WindowState
}) {
  return (
    <Question
      title={title}
      text={text}
      state={state}
      back={isOne ? "Keep it cancelled" : "Keep them cancelled"}
      action={<Go words={go} isOver={isOver} sending={state.sending} onPress={onGo} />}
    >
      <MessageBox lines={lines} />
    </Question>
  )
}

// --- end ------------------------------------------------------------------------------

export interface EndDraft {
  how: "arrived" | "cannot_go_on" | null
  reason: EjeepCancelReason | null
}

export function EndView({
  title,
  since,
  phone,
  isFromTheMap,
  arrived,
  cannotGoOn,
  isOver,
  draft,
  onDraft,
  lines,
  onGo,
  state,
}: {
  title: string
  since: string
  /** When and where the driver's phone was last seen. */
  phone: string
  /** It names a place of the map. */
  isFromTheMap: boolean
  /** Under the two ways to end. */
  arrived: string
  cannotGoOn: string
  /** Somebody else was faster. */
  isOver: boolean
  draft: EndDraft
  onDraft: (draft: EndDraft) => void
  lines: Line[]
  onGo: () => void
  state: WindowState
}) {
  const { sending } = state
  const { how, reason } = draft
  return (
    <Question
      title={title}
      text={`On the road since ${since}. Do this only when the driver can't do it in the app. An ended trip can't be opened again.`}
      state={state}
      back="Go back"
      action={
        <Go
          words="End the trip"
          ready={how === "arrived" || (how === "cannot_go_on" && reason !== null)}
          isOver={isOver}
          isRed
          sending={sending}
          onPress={onGo}
        />
      }
    >
      <p className="text-sm text-muted-foreground">
        {phone}
        {isFromTheMap && (
          <>
            {" "}
            <OsmCredit className="text-[13px]" />
          </>
        )}
      </p>
      <Choices legend="How did it end?" sending={sending}>
        <Choice
          group="ejeep-end"
          label="The e-jeep has arrived"
          detail={arrived}
          isChosen={how === "arrived"}
          onChoose={() => onDraft({ ...draft, how: "arrived" })}
        />
        <Choice
          group="ejeep-end"
          label="The e-jeep can't go on"
          detail={cannotGoOn}
          isChosen={how === "cannot_go_on"}
          onChoose={() => onDraft({ ...draft, how: "cannot_go_on" })}
        />
      </Choices>
      {how === "cannot_go_on" && (
        <Why reason={reason} sending={sending} onReason={(next) => onDraft({ ...draft, reason: next })} />
      )}
      <MessageBox lines={lines} />
    </Question>
  )
}

/** Neither the driver nor the switch can change while people sit in the e-jeep. */
export function OnTheRoadView({
  title,
  text,
  road,
  onEnd,
  state,
}: {
  title: string
  text?: string
  /** Which trip, and what has to wait for its end. */
  road: string
  onEnd: () => void
  state: WindowState
}) {
  return (
    <Question
      title={title}
      text={
        <>
          {text && <span className="mb-2 block">{text}</span>}
          <span className="block font-medium text-foreground">{road}</span>
        </>
      }
      state={state}
      back="Close"
      action={<Go words="End this trip" onPress={onEnd} />}
    />
  )
}

// --- the driver -------------------------------------------------------------------------

type OtherDriver = EjeepDriversResponseItemsItem

export function DriverView({
  now: nowWords,
  drivers,
  items,
  chosen,
  onChoose,
  next,
  last,
  left,
  isOn,
  onGo,
  state,
}: {
  /** Who drives it now. */
  now: string
  drivers: Asked
  items: OtherDriver[]
  chosen: OtherDriver | null
  onChoose: (driver: OtherDriver) => void
  /** What the chosen driver is called on the buttons, and the one who has the e-jeep now. */
  next: string | null
  last: string
  /** What the next driver takes over today. */
  left: string
  /** The switch. While it is off no driver has anything to start. */
  isOn: boolean
  onGo: () => void
  state: WindowState
}) {
  const { sending } = state
  const loaded = loadState(drivers)
  if (loaded === "ready" && items.length === 0) {
    return (
      <Question
        title="Who drives the e-jeep?"
        text={nowWords}
        state={state}
        back="Close"
        action={
          <Button asChild className="h-11 sm:h-10">
            <Link href={PEOPLE.newDrivers.href} onClick={state.onBack}>
              Open People
            </Link>
          </Button>
        }
      >
        <div className="space-y-2 text-sm">
          <p className="font-semibold">There is no other approved e-jeep driver yet.</p>
          <p className="text-muted-foreground">
            The driver makes an account in the app “MOVE LGU Driver” and chooses “E-jeep”. Then you press “Approve” on
            the page People, and the name stands here.
          </p>
        </div>
      </Question>
    )
  }
  return (
    <Question
      title="Who drives the e-jeep?"
      text={nowWords}
      state={state}
      back={`Keep ${last}`}
      action={
        <Go
          words={next ? `Give it to ${next}` : "Change driver"}
          ready={next !== null}
          sending={sending}
          onPress={onGo}
        />
      }
    >
      {loaded === "loading" && <LoadingState label="Loading the drivers" rows={2} />}
      {loaded === "failed" && (
        <ErrorState
          compact
          title="The drivers could not be loaded"
          message={requestErrorText(drivers.error)}
          onRetry={() => drivers.refetch()}
          retrying={drivers.isFetching}
        />
      )}
      {items.length > 0 && (
        <Choices legend="Who drives it from now on?" sending={sending}>
          {items.map((driver) => (
            <Choice
              key={driver.id}
              group="ejeep-driver"
              label={driver.name?.trim() || "Name not known"}
              detail={`${driver.onDuty ? "On" : "Not on"} duty now, ${driver.phone ? phoneWords(driver.phone) : "no phone number is saved"}`}
              isChosen={chosen?.id === driver.id}
              onChoose={() => onChoose(driver)}
            />
          ))}
        </Choices>
      )}
      <NotUpToDate query={drivers} />
      {(items.length > 0 || next) && (
        <Outcome>
          {next && chosen ? (
            <>
              <p>
                From now on <b>{next}</b> starts the trips and sees who booked. <b>{last}</b> can't start a trip any
                more.
              </p>
              <p className="text-[13px] text-muted-foreground">
                {!isOn
                  ? `Please call both. ${switchOnWhen(next)}`
                  : chosen.onDuty
                    ? "Please call both."
                    : `Please call both: ${next} must press “Start duty” in the app.`}
              </p>
              {isOn && <p className="text-[13px] text-muted-foreground">{left}</p>}
            </>
          ) : (
            <p className="text-[13px] text-muted-foreground">Choose a driver, then you see here what changes.</p>
          )}
        </Outcome>
      )}
    </Question>
  )
}

// --- the switch ---------------------------------------------------------------------------

export function SwitchOffView({
  reason,
  onReason,
  lines,
  onGo,
  state,
}: {
  reason: EjeepCancelReason | null
  onReason: (reason: EjeepCancelReason) => void
  lines: Line[]
  onGo: () => void
  state: WindowState
}) {
  const { sending } = state
  return (
    <Question
      title="Switch the e-jeep off?"
      text="Passengers can't book any more, and the driver can't start a trip. For one single day, cancel the trips of that day instead."
      state={state}
      back="Keep it on"
      action={<Go words="Switch it off" ready={reason !== null} isRed sending={sending} onPress={onGo} />}
    >
      <Why reason={reason} sending={sending} onReason={onReason} />
      <MessageBox lines={lines} />
    </Question>
  )
}

export function SwitchOnView({
  nobodyMayDrive,
  runAgain,
  onGo,
  onChangeDriver,
  state,
}: {
  /** Why; then another driver comes first. */
  nobodyMayDrive: string | null
  runAgain: string | null
  onGo: () => void
  onChangeDriver: () => void
  state: WindowState
}) {
  return (
    <Question
      title="Switch the e-jeep on?"
      text={
        nobodyMayDrive
          ? `${nobodyMayDrive} Choose another driver first.`
          : ["Passengers can book again.", runAgain].filter(Boolean).join(" ")
      }
      state={state}
      back={nobodyMayDrive ? "Close" : "Keep it off"}
      action={
        nobodyMayDrive ? (
          <Go words="Change driver" onPress={onChangeDriver} />
        ) : (
          <Go words="Switch it on" sending={state.sending} onPress={onGo} />
        )
      }
    />
  )
}
