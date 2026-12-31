import { useRef, useState } from "react"
import { useLocation, useSearch } from "wouter"
import { getGetEjeepDayQueryKey, useGetEjeepDay, type EjeepDayResponse } from "@workspace/api-client-react"
import { EjeepDoneBox, EjeepProblemBox } from "@/components/ejeep-boxes"
import { EjeepDriverPart, EjeepStopsPart, EjeepSwitchPart } from "@/components/ejeep-side"
import { EjeepDayButtons, EjeepTrips, SMALL_BUTTON } from "@/components/ejeep-trips"
import { EJEEP_POLL_MS, EjeepWindow, type EjeepRequest } from "@/components/ejeep-window"
import { navIcon } from "@/components/nav-icons"
import { PageHeader } from "@/components/page-header"
import { ErrorState, LoadingState, NotUpToDate } from "@/components/query-state"
import { SectionCard } from "@/components/section-card"
import { Button } from "@/components/ui/button"
import { kilometres, oldWords, openDay, type Done } from "@/lib/ejeep-day"
import { loadState } from "@/lib/load-state"
import { useSosNow } from "@/lib/sos-ticker"
import { serverNow } from "@/lib/sos-words"
import { cn } from "@/lib/utils"

/** Also in a hidden tab: whoever comes back to it must not press the buttons of an old list. */
const ASK_AGAIN = { refetchInterval: EJEEP_POLL_MS, refetchIntervalInBackground: true } as const

/** After so long nobody can count on an answer any more, also when no try has failed: the computer slept, or a question hangs. */
const OLD_MS = 2 * 60_000

type Read = { data: EjeepDayResponse | undefined; isError: boolean; dataUpdatedAt: number }
const isOld = ({ data, isError, dataUpdatedAt }: Read, at: number) =>
  data !== undefined && (isError || at - dataUpdatedAt > OLD_MS)
/** The server's clock, counted on from this answer: the clock of an office computer can be minutes off. */
const clockOf = ({ data, dataUpdatedAt }: Read, at: number) =>
  new Date(serverNow(data && { serverTime: data.now }, dataUpdatedAt, at))

/**
 * The e-jeep today: what is wrong, the trips with one button each, who drives,
 * and the switch. Another day can be opened in the list; the driver, the
 * problems and the switch are always about today. What may be done with a trip
 * comes from the server, and each button opens a window first.
 */
export default function Loops() {
  const [path, navigate] = useLocation()
  const asked = new URLSearchParams(useSearch()).get("day")
  /** The clock of this computer. */
  const at = useSosNow()

  // Without a date it is always the server's today: at midnight the page goes on by itself.
  const today = useGetEjeepDay(undefined, { query: { queryKey: getGetEjeepDayQueryKey(), ...ASK_AGAIN } })
  const answer = today.data
  const date = answer ? openDay(asked, answer) : ""
  const isToday = date === (answer?.today ?? "")
  const params = { date }
  const other = useGetEjeepDay(params, {
    query: { queryKey: getGetEjeepDayQueryKey(params), enabled: !isToday, ...ASK_AGAIN },
  })
  const shown = isToday ? today : other
  const day = shown.data

  // Of an old answer nothing is counted on: nobody knows whether the trip has left meanwhile.
  const now = answer && isOld(today, at) ? new Date(answer.now) : clockOf(today, at)
  const stale = [shown, today].find((query) => isOld(query, at))
  const old = stale?.data ? oldWords(stale.data.now, clockOf(stale, at)) : null

  const [request, setRequest] = useState<EjeepRequest | null>(null)
  const [done, setDone] = useState<Done | null>(null)
  const [showsEarlier, setShowsEarlier] = useState(false)
  const doneRef = useRef<HTMLDivElement>(null)

  const isOver = answer !== undefined && date < answer.today
  const next = answer?.runs.find(({ left }) => left)
  const driven = day && kilometres(day.runs)
  return (
    <div className="space-y-6">
      <PageHeader title="E-jeep" icon={navIcon("/loops")} />

      {stale && old && (
        <NotUpToDate query={{ ...stale, isError: true }} title="This page is not up to date" message={old} />
      )}
      {answer?.problems.map((problem) => (
        <EjeepProblemBox
          key={`${problem.kind} ${problem.runId}`}
          problem={problem}
          today={answer}
          now={now}
          onAsk={setRequest}
        />
      ))}
      {answer && done && (
        <EjeepDoneBox
          done={done}
          boxRef={doneRef}
          onClose={() => setDone(null)}
          onCancelNext={next ? () => setRequest({ kind: "cancel", date: answer.today, run: next }) : null}
        />
      )}

      {/* On a phone the driver stands before the trips. On a wide screen the driver and the rest are one card beside them. */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-y-0">
        {answer && (
          <SectionCard flush className="lg:col-start-2 lg:row-start-1 lg:rounded-b-none lg:shadow-none">
            <EjeepDriverPart driver={answer.driver} now={now} onAsk={setRequest} />
          </SectionCard>
        )}

        <SectionCard
          flush
          aria-labelledby="ejeep-trips"
          className="self-start lg:col-start-1 lg:row-span-2 lg:row-start-1"
          contentClassName="divide-y"
          footer={
            driven && (
              <p className="text-[13px]">
                <b className="text-foreground">{driven}</b>. ~ means that a part of the way was not measured, a dash
                that nothing was.
              </p>
            )
          }
        >
          <div className="space-y-3 px-5 pb-4 pt-5 md:px-6">
            <div className="flex min-h-8 items-center justify-between gap-3">
              <h2 id="ejeep-trips" className="text-base font-semibold leading-tight tracking-tight">
                Trips
              </h2>
              {day && !isOver && answer?.enabled && (
                <Button
                  variant="outline"
                  size="sm"
                  className={SMALL_BUTTON}
                  onClick={() => setRequest({ kind: "cancel", date })}
                >
                  Cancel several trips
                </Button>
              )}
            </div>
            {answer && (
              <EjeepDayButtons
                day={date}
                days={answer}
                onDay={(next) => navigate(next === answer.today ? path : `${path}?day=${next}`, { replace: true })}
              />
            )}
          </div>
          {day ? (
            <EjeepTrips
              runs={day.runs}
              isToday={isToday}
              isOff={!isOver && answer?.enabled === false}
              now={now}
              showsEarlier={showsEarlier}
              onShowEarlier={setShowsEarlier}
              onAsk={setRequest}
            />
          ) : loadState(shown) === "failed" ? (
            <div className="p-5 md:p-6">
              <ErrorState
                compact
                title="The trips could not be loaded"
                onRetry={() => shown.refetch()}
                retrying={shown.isFetching}
              />
            </div>
          ) : (
            <LoadingState label="Loading the trips" rows={6} className="p-5 md:p-6" />
          )}
        </SectionCard>

        <SectionCard
          flush
          className={cn("lg:col-start-2 lg:row-start-2 lg:self-start", answer && "lg:rounded-t-none lg:border-t-0")}
          contentClassName="divide-y"
        >
          <EjeepStopsPart />
          {answer && <EjeepSwitchPart isOn={answer.enabled} onAsk={setRequest} />}
        </SectionCard>
      </div>

      {answer && (
        <EjeepWindow
          request={request}
          onRequest={setRequest}
          onDone={(what) => {
            setRequest(null)
            setDone(what)
          }}
          days={{ today: answer, day: day ?? answer }}
          now={now}
          old={old}
          focusAfter={doneRef}
        />
      )}
    </div>
  )
}
