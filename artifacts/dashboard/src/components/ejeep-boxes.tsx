import type { ReactNode, RefObject } from "react"
import { Check, CircleAlert, Clock3, Phone } from "lucide-react"
import type { EjeepDayResponse, EjeepProblem } from "@workspace/api-client-react"
import type { EjeepRequest } from "@/components/ejeep-window"
import { OsmCredit } from "@/components/osm-credit"
import { Button } from "@/components/ui/button"
import { driverNowWords, ejeepPlace, tripOnTheRoad, type Call, type Done } from "@/lib/ejeep-day"
import { problemWords, tripName } from "@/lib/ejeep-problem"
import { callName, phoneWords } from "@/lib/sos-words"
import { cn } from "@/lib/utils"

/** The two kinds of box above the trips: what is wrong now, and what was done just now. Without hooks, for their tests. */

const BOX = "flex flex-col gap-3 rounded-xl border p-4 lg:flex-row lg:items-center lg:justify-between"
const SIGN = "flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
/** On a phone the buttons stand one under the other, as wide as the box. */
const BUTTONS = "flex shrink-0 flex-col gap-2 sm:flex-row"
const BUTTON = "h-11 bg-card font-semibold sm:h-9"

/** A number to read out and to press: on most office computers "Call" does nothing. */
export function PhoneLink({ phone, who, className }: { phone: string; who: string; className?: string }) {
  const number = phoneWords(phone)
  return (
    <a
      href={`tel:${phone}`}
      aria-label={`Call ${number}, ${who}`}
      className={cn(
        "inline-flex min-h-11 items-center font-medium tabular-nums text-foreground underline-offset-4 hover:underline sm:min-h-0",
        className,
      )}
    >
      {number}
    </a>
  )
}

/** Who has to be called, because no message reaches them or because it is urgent. */
export function CallList({ calls }: { calls: Call[] }) {
  return (
    <div className="text-[13px] text-muted-foreground">
      <p>Please call:</p>
      <ul>
        {calls.map(({ who, phone, about }, n) => (
          <li key={n}>
            <b className="text-foreground">{who}</b>,{" "}
            {phone ? <PhoneLink phone={phone} who={who} /> : "no phone number is saved"}, {about}
          </li>
        ))}
      </ul>
    </div>
  )
}

/** Something is wrong with the e-jeep, and somebody can do something about it. Nothing stands here while all is well. */
export function EjeepProblemBox({
  problem,
  today,
  now,
  onAsk,
}: {
  problem: EjeepProblem
  today: EjeepDayResponse
  now: Date
  onAsk: (request: EjeepRequest) => void
}) {
  const { kind } = problem
  const { driver, place } = today
  const { title, detail } = problemWords(problem, now)
  const isAboutATrip = kind === "not_left" || kind === "trip_open"
  const nobodyMayDrive = kind === "nobody_may_drive"
  const other = kind === "not_left" ? tripOnTheRoad(today) : null
  const where = isAboutATrip ? ejeepPlace(place, now) : null
  // Missing when somebody else has ended it since.
  const run = isAboutATrip ? [...today.runs, ...today.open].find(({ id }) => id === problem.runId) : undefined
  // The page knows more than the list on the first page, which has the same words up to here.
  const more = [
    // So it is called on the page Rides, which sends people here.
    kind === "trip_open" && `This is E-jeep trip #${problem.runId}.`,
    // The first page of the driver's app shows the next trip from then on. One that people are getting on stays there.
    run?.state === "not_left" && "The driver finds it in the app under Details, Trips.",
    other && `The e-jeep is still on ${tripName(other, now)}.`,
    where,
    nobodyMayDrive && driverNowWords(driver),
    !nobodyMayDrive && !driver.phone && "No phone number is saved for this driver.",
  ]

  const ask = (words: string, request: EjeepRequest): ReactNode => (
    <Button variant="outline" className={BUTTON} onClick={() => onAsk(request)}>
      {words}
    </Button>
  )
  return (
    <div className={cn(BOX, "border-warning/30 bg-warning/10")}>
      <div className="flex min-w-0 items-center gap-3">
        <span className={cn(SIGN, "bg-warning/15 text-warning")} aria-hidden="true">
          <Clock3 className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0">
          {/* Only the title is read aloud, once: the minutes below it go on. */}
          <p role="alert" className="text-sm font-bold">
            {title}
          </p>
          <p className="text-[13px] text-muted-foreground">
            {[detail, ...more].filter(Boolean).join(" ")}
            {where && place?.near && (
              <>
                {" "}
                <OsmCredit className="text-[13px]" />
              </>
            )}
          </p>
        </div>
      </div>
      <div className={BUTTONS}>
        {!nobodyMayDrive && driver.phone && (
          <Button asChild variant="outline" className={BUTTON}>
            <a href={`tel:${driver.phone}`} aria-label={`Call ${phoneWords(driver.phone)}, ${callName(driver.name)}`}>
              <Phone className="mr-2 h-4 w-4" aria-hidden="true" />
              Call {phoneWords(driver.phone)}
            </a>
          </Button>
        )}
        {run?.canEnd && ask("End this trip", { kind: "end", run })}
        {run?.canCancel && ask("Cancel this trip", { kind: "cancel", date: run.serviceDate, run, only: true })}
        {!isAboutATrip && ask("Change driver", { kind: "driver" })}
        {nobodyMayDrive && ask("Cancel several trips", { kind: "cancel", date: today.today })}
      </div>
    </div>
  )
}

/** What was done, in the numbers of the server. It stays until somebody closes it: a message in the corner would be gone too soon. */
export function EjeepDoneBox({
  done: { ok, title, text, toCall, driver, cancelNext },
  boxRef,
  onClose,
  onCancelNext,
}: {
  done: Done
  /** The keyboard comes here after sending, and a screen reader reads it. */
  boxRef: RefObject<HTMLDivElement | null>
  onClose: () => void
  /** Null when no trip is left today. */
  onCancelNext: (() => void) | null
}) {
  const Sign = ok ? Check : CircleAlert
  return (
    <div
      ref={boxRef}
      tabIndex={-1}
      role="group"
      data-keeps-page
      aria-labelledby="ejeep-done-title"
      aria-describedby="ejeep-done-text"
      className={cn(
        BOX,
        "outline-none focus-visible:ring-2 focus-visible:ring-ring",
        ok ? "border-success/30 bg-success/7" : "border-warning/30 bg-warning/10",
      )}
    >
      <div className="flex min-w-0 gap-3">
        <span className={cn(SIGN, ok ? "bg-success/10 text-success" : "bg-warning/15 text-warning")} aria-hidden="true">
          <Sign className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 space-y-1">
          <p id="ejeep-done-title" className="text-sm font-bold">
            {title}
          </p>
          <p id="ejeep-done-text" className="text-[13px] text-muted-foreground">
            {text}
            {driver && ` ${driver.text}`}
            {driver?.phone && (
              <>
                {" "}
                <PhoneLink phone={driver.phone} who="the driver" />.
              </>
            )}
          </p>
          {toCall.length > 0 && <CallList calls={toCall} />}
        </div>
      </div>
      <div className={BUTTONS}>
        {cancelNext && onCancelNext && (
          <Button variant="outline" className={BUTTON} onClick={onCancelNext}>
            Cancel the next trips
          </Button>
        )}
        <Button variant="outline" className={BUTTON} onClick={onClose}>
          Close
        </Button>
      </div>
    </div>
  )
}
