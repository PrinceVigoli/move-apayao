import { useState } from "react"
import { CalendarDays } from "lucide-react"
import { directionTown, manilaDatePlus, type EjeepDayRun } from "@workspace/api-client-react"
import { CallList } from "@/components/ejeep-boxes"
import type { EjeepRequest } from "@/components/ejeep-window"
import { FilterChips } from "@/components/filter-chips"
import { EmptyState } from "@/components/query-state"
import { ToneBadge } from "@/components/status-badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { clock } from "@/lib/dates"
import {
  callsOf,
  dayName,
  dayTabs,
  earlierTrips,
  earlierWords,
  tripLine,
  tripState,
  type OpenDays,
} from "@/lib/ejeep-day"
import { tripName } from "@/lib/ejeep-problem"
import { cn } from "@/lib/utils"

/** The white buttons of the cards. On a phone they are big enough for a finger. */
export const SMALL_BUTTON = "h-11 shrink-0 bg-card text-[13px] font-semibold text-foreground sm:h-8"

const EDGE = "px-5 md:px-6"

/** The trips of one day, a row for each. */
export function EjeepTrips({
  runs,
  isToday,
  isOff,
  now,
  showsEarlier,
  onShowEarlier,
  onAsk,
}: {
  runs: EjeepDayRun[]
  isToday: boolean
  /** The e-jeep is switched off, and this day is not over. */
  isOff: boolean
  now: Date
  showsEarlier: boolean
  onShowEarlier: (shows: boolean) => void
  onAsk: (request: EjeepRequest) => void
}) {
  if (runs.length === 0) {
    return (
      <EmptyState
        compact
        icon={CalendarDays}
        title={isOff ? "No trips are planned: the e-jeep is switched off" : "No e-jeep trips on this day"}
      />
    )
  }
  const earlier = isToday ? earlierTrips(runs, now) : []
  const rows = showsEarlier ? runs : runs.filter((run) => !earlier.includes(run))
  const back = runs.filter(({ comeBack }) => comeBack !== null)
  // The same for all rows, so that the states stand under each other.
  const isWide = rows.some(({ canEnd, comeBack }) => canEnd || comeBack !== null)
  return (
    <>
      {earlier.length > 0 && (
        <div
          className={cn(
            EDGE,
            "flex items-center justify-between gap-3 bg-surface-sunken py-2.5 text-sm text-muted-foreground",
          )}
        >
          <p>{earlierWords(earlier)}</p>
          <Button
            variant="outline"
            size="sm"
            className={SMALL_BUTTON}
            aria-expanded={showsEarlier}
            onClick={() => onShowEarlier(!showsEarlier)}
          >
            {showsEarlier ? "Hide" : "Show"}
          </Button>
        </div>
      )}
      {back.length > 1 && (
        <div className={cn(EDGE, "py-3")}>
          <Button
            variant="outline"
            size="sm"
            className={SMALL_BUTTON}
            onClick={() => onAsk({ kind: "restore", runs: back })}
          >
            Bring back {back.length} trips
          </Button>
        </div>
      )}
      {rows.length === 0 ? (
        <p className={cn(EDGE, "py-4 text-sm text-muted-foreground")}>No trip is left today.</p>
      ) : (
        <ul className="divide-y">
          {rows.map((run) => (
            <TripRow key={run.id} run={run} now={now} isWide={isWide} onAsk={onAsk} />
          ))}
        </ul>
      )}
    </>
  )
}

/** The one thing that can be done with a trip. A screen reader hears which one it is. */
function actionOf(run: EjeepDayRun, now: Date): { words: string; name: string; request: EjeepRequest } | null {
  const name = tripName(run, now)
  if (run.canEnd) return { words: "End this trip", name: `End this trip: ${name}`, request: { kind: "end", run } }
  if (run.canCancel) {
    return {
      words: "Cancel",
      name: `Cancel ${name}`,
      request: { kind: "cancel", date: run.serviceDate, run, only: true },
    }
  }
  if (run.comeBack)
    return { words: "Bring back", name: `Bring back ${name}`, request: { kind: "restore", runs: [run] } }
  return null
}

/** On a phone in two lines: the time, where it goes and its state, then the people and the button. */
function TripRow({
  run,
  now,
  isWide,
  onAsk,
}: {
  run: EjeepDayRun
  now: Date
  isWide: boolean
  onAsk: (request: EjeepRequest) => void
}) {
  const { words, tone } = tripState(run, now)
  const action = actionOf(run, now)
  const calls = callsOf(run.toCall)
  return (
    <li
      className={cn(
        EDGE,
        "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-3 sm:gap-y-0",
        isWide ? "sm:grid-cols-[4.75rem_minmax(0,1fr)_auto_7rem]" : "sm:grid-cols-[4.75rem_minmax(0,1fr)_auto_4.5rem]",
      )}
    >
      <p className="text-sm font-bold tabular-nums sm:row-span-2">{clock(run.departureAt)}</p>
      <p className="text-sm">
        To {directionTown(run.direction)}
        {/* Other pages call a trip by its number: "E-jeep trip #12". */}
        <span className="ml-1.5 text-[13px] text-muted-foreground">#{run.id}</span>
      </p>
      <ToneBadge tone={tone} className="justify-self-end text-[13px] sm:row-span-2">
        {words}
      </ToneBadge>
      <p className="col-span-2 text-[13px] text-muted-foreground sm:col-span-1 sm:col-start-2 sm:row-start-2">
        {tripLine(run, now)}
      </p>
      {action && (
        <Button
          variant="outline"
          size="sm"
          className={cn(SMALL_BUTTON, "justify-self-end sm:col-start-4 sm:row-span-2 sm:row-start-1")}
          aria-label={action.name}
          onClick={() => onAsk(action.request)}
        >
          {action.words}
        </Button>
      )}
      {calls.length > 0 && (
        <div className="col-span-full pt-1 sm:col-start-2">
          <CallList calls={calls} />
        </div>
      )}
    </li>
  )
}

// --- the days -----------------------------------------------------------------------

const PAST = "past"

/** Round buttons that stand for themselves, the chosen one dark. */
const ROUND = cn(
  "gap-1.5 rounded-none border-0 bg-transparent p-0",
  "[&>button]:rounded-full [&>button]:border [&>button]:bg-card [&>button]:px-3 [&>button]:text-[13px] [&>button]:text-foreground",
  "[&>button[data-state=on]]:border-foreground [&>button[data-state=on]]:bg-foreground [&>button[data-state=on]]:text-background",
)

/** Today and the days that can be booked, one press away. An earlier day is chosen in a date field. */
export function EjeepDayButtons({
  day,
  days,
  now,
  onDay,
}: {
  day: string
  days: OpenDays
  now: Date
  onDay: (day: string) => void
}) {
  const yesterday = manilaDatePlus(days.today, -1)
  const isPast = day < days.today
  return (
    <>
      <FilterChips
        label="Which day?"
        value={isPast ? PAST : day}
        onValueChange={(next) => onDay(next === PAST ? yesterday : next)}
        options={[
          ...dayTabs(days).map(({ date, label }) => ({ value: date, label })),
          { value: PAST, label: "Past days" },
        ]}
        className={ROUND}
      />
      {isPast && <PastDay day={day} last={yesterday} now={now} onDay={onDay} />}
    </>
  )
}

/**
 * Keeps what is typed: on the way to a date the field is empty, or holds a year
 * like 0002. The list below stays then, so the day that it shows stands in words
 * beside the field.
 */
export function PastDay({
  day,
  last,
  now,
  onDay,
}: {
  day: string
  last: string
  now: Date
  onDay: (day: string) => void
}) {
  const [typed, setTyped] = useState(day)
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <Label htmlFor="ejeep-past-day">Which day?</Label>
      <Input
        id="ejeep-past-day"
        type="date"
        data-typed-for-now
        min="2020-01-01"
        max={last}
        value={typed}
        onChange={({ target }) => {
          setTyped(target.value)
          if (target.value && target.validity.valid) onDay(target.value)
        }}
        className="h-11 w-44 text-base sm:h-9 sm:text-sm"
      />
      <p role="status" className="text-sm font-semibold">
        {dayName(day, now)}
      </p>
    </div>
  )
}
