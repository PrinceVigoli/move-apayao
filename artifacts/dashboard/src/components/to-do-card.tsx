import { useRef, useState, type ElementType, type ReactNode } from "react"
import { Link } from "wouter"
import {
  Check,
  CircleHelp,
  Clock,
  Loader2,
  MessageSquare,
  Phone,
  PhoneMissed,
  Radio,
  RefreshCw,
  Siren,
  TriangleAlert,
  UserCheck,
  UserX,
  Waypoints,
} from "lucide-react"
import { longDay, timeWords } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { serverNow } from "@/lib/sos-words"
import type { StatusTone } from "@/lib/status-display"
import { cn } from "@/lib/utils"
import { useWaits, waitsState } from "@/lib/waits-query"
import { listed, toDoList, updatedWords, type NotChecked, type WaitKind, type WaitLine } from "@/lib/what-waits"
import { useSosList } from "./attention"
import { ErrorState, LoadingState, NotUpToDate } from "./query-state"
import { SectionCard } from "./section-card"
import { TONE_SOFT } from "./tone"
import { Button } from "./ui/button"

/**
 * Both answers, and the server's clock at a moment of this computer's. It goes
 * by the newest answer, because an office computer can be minutes off. Until
 * the first answer there is only the computer's own. Looks every second.
 */
function useAnswers() {
  const sos = useSosList()
  const waits = useWaits()
  const { data: list, dataUpdatedAt: listAt } = sos.query
  const { data: answer, dataUpdatedAt: answerAt } = waits
  const onServer = (at: number) =>
    new Date(
      answerAt > listAt
        ? serverNow(answer && { serverTime: answer.checkedAt }, answerAt, at)
        : serverNow(list, listAt, at),
    )
  return { sos, waits, onServer, now: onServer(sos.now) }
}

/** "Monday, 28 December 2026". A `<span>`, because it stands in the paragraph under the title of a page. */
export function TodayLine() {
  return <span>{longDay(useAnswers().now)}</span>
}

const SIGNS: Readonly<Record<WaitKind, ElementType>> = {
  sos: Siren,
  officePhone: Phone,
  reports: TriangleAlert,
  sosTaken: Siren,
  rides: Clock,
  ejeep: Waypoints,
  applications: UserCheck,
  emergencyPhones: PhoneMissed,
  trackers: Radio,
  deletions: UserX,
  feedback: MessageSquare,
}

const EDGE = "px-5 py-4 md:px-6"
const LINE = "flex gap-3 px-5 py-3 sm:items-center md:px-6"
/** The white button of a line. On a phone it is big enough for a finger. */
const BUTTON = "h-11 shrink-0 self-start bg-card text-[13px] font-semibold sm:h-8 sm:self-auto"

/** The sign on its soft square, the words, and the button beside them. On a phone it stands under them. */
function Row({
  sign: Sign,
  tone,
  title,
  detail,
  children,
}: {
  sign: ElementType
  tone: StatusTone
  title: string
  detail?: string
  children?: ReactNode
}) {
  return (
    <>
      <span
        className={cn("flex h-9 w-9 shrink-0 items-center justify-center rounded-lg", TONE_SOFT[tone])}
        aria-hidden="true"
      >
        <Sign className="h-[18px] w-[18px]" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        <div className="min-w-0 break-words sm:flex-1">
          <p className="text-sm font-bold">{title}</p>
          {detail && <p className="text-[13px] text-muted-foreground">{detail}</p>}
        </div>
        {children}
      </div>
    </>
  )
}

/** One thing that waits. Its link has the look of the button, and can be pressed on the whole line. */
function WaitingLine({ line }: { line: WaitLine }) {
  return (
    <li className={cn(LINE, "relative transition-colors hover:bg-surface-sunken")}>
      <Row sign={SIGNS[line.kind]} tone={line.tone} title={line.title} detail={line.detail}>
        <Button
          asChild
          variant="outline"
          size="sm"
          // The button's own hover layer would keep the link inside the button.
          className={cn(BUTTON, "no-default-hover-elevate no-default-active-elevate after:absolute after:inset-0")}
        >
          <Link href={line.href} aria-label={`${line.action}: ${line.title}`}>
            {line.action}
          </Link>
        </Button>
      </Row>
    </li>
  )
}

/** What could not be checked. */
function NotCheckedLine({ line, trying, onTry }: { line: NotChecked; trying: boolean; onTry: () => void }) {
  const Icon = trying ? Loader2 : RefreshCw
  return (
    <li className={LINE}>
      <Row sign={CircleHelp} tone={line.tone} title={line.title}>
        {/* Not `disabled` while it tries: a button that is switched off loses the keyboard focus. */}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={cn(BUTTON, "gap-2 aria-disabled:cursor-default")}
          onClick={onTry}
          aria-disabled={trying || undefined}
          aria-label={`${trying ? "Retrying" : "Try again"}: ${line.what}`}
        >
          <Icon className={cn("h-4 w-4", trying && "animate-spin")} aria-hidden="true" />
          {trying ? "Retrying…" : "Try again"}
        </Button>
      </Row>
    </li>
  )
}

/**
 * "To do today": everything that waits for the office, the most urgent on top.
 * Which lines there are and what they say stands in lib/what-waits.ts. Nothing
 * here asks the server by itself: the red bar asks for SOS, the page frame for
 * everything else.
 */
export function ToDoCard() {
  const { sos, waits, onServer, now } = useAnswers()
  const titleRef = useRef<HTMLSpanElement>(null)
  /** What somebody asks for again just now. The question of every minute does not count. */
  const [trying, setTrying] = useState({ sos: false, waits: false })

  const state = waitsState(waits, sos.now)
  const { lines, nothing, allClear } = toDoList({
    waits: waits.data,
    waitsState: state,
    sos: sos.query.data?.items,
    sosState: sos.state,
    sosReadAt: onServer(sos.query.dataUpdatedAt),
    now,
  })
  // There is an answer from before, and the newest try got none. An answer can be old without that.
  const newestTryFailed = loadState(waits) === "old"
  // An old answer in which nothing waited is no news, and an empty card would look like
  // "nothing". The lines about SOS are no part of it: they come from their own list.
  const onlySos = lines.every((line) => ("ask" in line ? line.ask === "sos" : ["sos", "sosTaken"].includes(line.kind)))
  const checking = state === "loading" || (state === "old" && !newestTryFailed && onlySos)
  const checkingSos = sos.state === "loading"
  const readAt = [sos.query.dataUpdatedAt, waits.dataUpdatedAt].filter((at) => at > 0)

  /** Asks only the source that failed. Afterwards its button is often gone, so the keyboard goes on from the title. */
  const tryAgain = async (ask: NotChecked["ask"]) => {
    if (trying[ask]) return
    const pressed = document.activeElement
    setTrying((all) => ({ ...all, [ask]: true }))
    await (ask === "sos" ? sos.query : waits).refetch()
    setTrying((all) => ({ ...all, [ask]: false }))
    const { activeElement } = document
    // Not when somebody has gone on to another place in the meantime.
    if (!activeElement || activeElement === document.body || activeElement === pressed) titleRef.current?.focus()
  }

  return (
    <SectionCard
      flush
      contentClassName="divide-y"
      title={
        <span
          ref={titleRef}
          tabIndex={-1}
          className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          To do today
        </span>
      }
      actions={
        waits.data &&
        !newestTryFailed && ( // The box below then says from when it is.
          <span className="text-[13px] leading-5 text-muted-foreground">
            {updatedWords(onServer(Math.min(...readAt)), now)}
          </span>
        )
      }
      footer={
        nothing.length > 0 &&
        !allClear &&
        !checking &&
        !checkingSos && (
          <p className="flex gap-3 text-[13px]">
            <Check className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            {`Nothing waits for you: ${listed(nothing)}.`}
          </p>
        )
      }
    >
      {newestTryFailed && (
        <div className={EDGE}>
          <NotUpToDate
            query={{ ...waits, isFetching: trying.waits, refetch: () => tryAgain("waits") }}
            message={`What you see is from ${timeWords(onServer(waits.dataUpdatedAt), now)}. The page keeps trying.`}
          />
        </div>
      )}
      {checkingSos && !checking && <LoadingState rows={1} label="Checking for SOS" className={EDGE} />}
      {lines.length > 0 && (
        <ul className="divide-y">
          {lines.map((line) =>
            "ask" in line ? (
              <NotCheckedLine
                key={line.key}
                line={line}
                trying={trying[line.ask]}
                onTry={() => void tryAgain(line.ask)}
              />
            ) : (
              <WaitingLine key={line.key} line={line} />
            ),
          )}
        </ul>
      )}
      {checking && <LoadingState rows={3} label="Checking what waits" className={EDGE} />}
      {state === "failed" && (
        <div className={EDGE}>
          <ErrorState
            compact
            title={`It is not known what ${lines.some((line) => "href" in line) ? "else " : ""}waits`}
            message="The page could not check it. It tries again by itself."
            onRetry={() => tryAgain("waits")}
            retrying={trying.waits}
          />
        </div>
      )}
      {allClear && (
        <div className={LINE}>
          <Row sign={Check} tone="success" title="Nothing waits for you" detail={`Checked: ${listed(nothing)}.`} />
        </div>
      )}
    </SectionCard>
  )
}
