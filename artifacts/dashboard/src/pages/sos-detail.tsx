import { useRef, useState, type ReactNode } from "react"
import { useParams } from "wouter"
import { useQueryClient } from "@tanstack/react-query"
import {
  getAdminSos,
  getAdminSosTrail,
  getGetAdminSosQueryKey,
  getGetAdminSosTrailQueryKey,
  getListActiveSosQueryKey,
  getListEmergencyPhonesQueryKey,
  getListOfficePhonesQueryKey,
  limited,
  listEmergencyPhones,
  listOfficePhones,
  useGetAdminSos,
  useGetAdminSosTrail,
  useListEmergencyPhones,
  useListOfficePhones,
  type AdminSosListResponse,
  type OfficePhoneArea,
} from "@workspace/api-client-react"
import { SearchX, Siren } from "lucide-react"
import { PageHeader } from "@/components/page-header"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { ServerAway } from "@/components/server-away"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { usePollOnSosClock } from "@/components/sos-feed"
import { SosOutcome } from "@/components/sos-outcome"
import { SosPlaceCard } from "@/components/sos-place-card"
import { SosStatusBadge } from "@/components/sos-status-badge"
import { SosSteps } from "@/components/sos-steps"
import { useAuth } from "@/lib/auth-context"
import { when } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { SOS_LIST_PATH, SOS_POLL_MS, canResolveSos, feedHealth, parseSosId, type SosAction } from "@/lib/sos"
import { agoWords, helpNumbers, serverNow, sosFrom, sosLine, sosTown, timeWords } from "@/lib/sos-words"

const BACK = { href: SOS_LIST_PATH, label: "SOS alerts" }

/**
 * A question that hangs is given up after 15 seconds. The next one goes out
 * only when it is over, so without a limit the page would stand still.
 */
function inTime<T>(ask: (options: { signal: AbortSignal }) => Promise<T>) {
  return (query: { signal: AbortSignal }) => limited((signal) => ask({ signal }), 15_000, query.signal)
}

/** For the phone numbers: they are asked for again until they are there. */
const UNTIL_THERE = {
  retry: false,
  refetchInterval: (query: { state: { data: unknown } }) => (query.state.data === undefined ? SOS_POLL_MS : false),
} as const

/** A question that waits for the internet is still on its way: asking again would only start it anew. */
function onItsWay<Q extends { isFetching: boolean; isPaused: boolean }>(query: Q): Q {
  return { ...query, isFetching: query.isFetching || query.isPaused }
}

/**
 * One SOS: four steps that say what to do, and where the driver is in words
 * that can be read out on the phone. It asks the server every 10 seconds until
 * the SOS is closed, and goes on asking while the server is away.
 */
export default function SosDetailPage() {
  const id = parseSosId(useParams<{ id: string }>().id)
  // Keyed: what was typed or chosen for one SOS must not show up in another one.
  return id === null ? <SosNotFound /> : <SosDetail key={id} id={id} />
}

function SosNotFound() {
  const { user } = useAuth()
  return (
    <div className="space-y-6">
      <PageHeader back={BACK} title="SOS" icon={Siren} />
      <EmptyState
        icon={SearchX}
        title="SOS not found"
        description={`This SOS does not exist${user?.role === "municipal_admin" ? ", or it is not in your town" : ""}.`}
        className="rounded-xl border bg-card"
      />
    </div>
  )
}

function SosDetail({ id }: { id: number }) {
  const queryClient = useQueryClient()
  const { user } = useAuth()
  const provincial = canResolveSos(user?.role)
  const [action, setAction] = useState<SosActionRequest | null>(null)
  const [chosenTown, setChosenTown] = useState<OfficePhoneArea | null>(null)
  const cardRef = useRef<HTMLDivElement>(null)

  const list = queryClient.getQueryState<AdminSosListResponse>(getListActiveSosQueryKey())
  const sosQuery = useGetAdminSos(id, {
    query: {
      queryKey: getGetAdminSosQueryKey(id),
      queryFn: inTime((options) => getAdminSos(id, options)),
      retry: false,
      // The bar on every page reads the same facts every 10 seconds: who comes from there or from
      // the list sees them at once. A copy from an earlier visit (gcTime) would be older.
      initialData: () => {
        const sos = list?.data?.items.find((item) => item.id === id)
        return sos && { sos }
      },
      initialDataUpdatedAt: list?.dataUpdatedAt,
      gcTime: 0,
    },
  })
  const sos = sosQuery.data?.sos
  const closed = sos?.status === "resolved"
  const gone = [403, 404].includes((sosQuery.error as { status?: number } | null)?.status ?? 0)
  const live = !closed && !gone
  const trailQuery = useGetAdminSosTrail(id, {
    query: {
      queryKey: getGetAdminSosTrailQueryKey(id),
      queryFn: inTime((options) => getAdminSosTrail(id, options)),
      enabled: sos !== undefined && !gone,
      retry: false,
    },
  })
  const now = usePollOnSosClock(onItsWay(sosQuery), live)
  usePollOnSosClock(onItsWay(trailQuery), live && sos !== undefined)

  const stepsShown = live && sos !== undefined
  const emergency = useListEmergencyPhones({
    query: {
      queryKey: getListEmergencyPhonesQueryKey(),
      queryFn: inTime(listEmergencyPhones),
      enabled: stepsShown,
      ...UNTIL_THERE,
    },
  })
  const officePhones = useListOfficePhones({
    query: {
      queryKey: getListOfficePhonesQueryKey(),
      queryFn: inTime(listOfficePhones),
      enabled: stepsShown && !provincial,
      ...UNTIL_THERE,
    },
  })

  const onServerClock = (moment: number) => new Date(serverNow(list?.data, list?.dataUpdatedAt ?? 0, moment))

  let page: ReactNode
  if (gone) {
    page = <SosNotFound />
  } else if (!sos) {
    page = (
      <div className="space-y-6">
        <PageHeader back={BACK} title="SOS" icon={Siren} iconTone="danger" />
        {loadState(sosQuery) === "failed" ? (
          <ErrorState
            title="This SOS could not be loaded"
            message="This page can't reach the server. It tries again by itself."
            onRetry={() => sosQuery.refetch()}
            retrying={sosQuery.isFetching}
          />
        ) : (
          <LoadingState label="Loading the SOS" rows={4} />
        )}
      </div>
    )
  } else {
    const at = onServerClock(now)
    const sinceRead = (now - sosQuery.dataUpdatedAt) / 1000
    const town = chosenTown ?? sosTown(sos) ?? "province"
    const reached = closed || feedHealth(sosQuery.isError, sosQuery.dataUpdatedAt, now, now, sosQuery.isPaused).ok
    const act = (next: SosAction) => setAction({ id, action: next, label: sosLine(sos) })

    page = (
      <div className="space-y-6">
        {!reached && <ServerAway since={timeWords(onServerClock(sosQuery.dataUpdatedAt), at)} />}
        <PageHeader
          back={BACK}
          title={sosFrom(sos.driver.name)}
          icon={Siren}
          iconTone={closed ? "neutral" : "danger"}
          meta={[
            <span key="status" role="status">
              <SosStatusBadge sos={sos} />
            </span>,
            <span key="since" className="text-sm">
              {`${when(sos.createdAt, at)}, ${agoWords((at.getTime() - Date.parse(sos.createdAt)) / 1000)}`}
            </span>,
          ]}
        />
        <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.5fr)_minmax(22rem,1fr)]">
          {/* First on a phone and for a screen reader; from xl on at the right. */}
          <div
            ref={cardRef}
            tabIndex={-1}
            role="group"
            aria-label={closed ? "What happened" : "What to do now"}
            className="min-w-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring xl:col-start-2 xl:row-start-1"
          >
            {closed ? (
              <SosOutcome sos={sos} now={at} />
            ) : (
              <SosSteps
                sos={sos}
                now={at}
                sinceRead={sinceRead}
                mayClose={provincial}
                town={town}
                onTown={setChosenTown}
                help={
                  emergency.data
                    ? helpNumbers(emergency.data.items, town)
                    : loadState(emergency) === "failed"
                      ? "failed"
                      : "loading"
                }
                mayChangeNumbers={emergency.data?.canEdit.includes(town) ?? false}
                provincePhone={officePhones.data?.items.find((row) => row.area === "province")?.phone ?? null}
                onAct={act}
              />
            )}
          </div>
          <div className="min-w-0 xl:col-start-1 xl:row-start-1">
            <SosPlaceCard
              sos={sos}
              points={trailQuery.data?.points ?? NO_POINTS}
              trailFailed={trailQuery.isError && !trailQuery.data}
              now={at}
              sinceRead={sinceRead}
              mayOpenTrip={provincial}
            />
          </div>
        </div>
      </div>
    )
  }

  return (
    <>
      {page}
      {/* Always at the same place, so that nothing the page does can close it or lose what was typed. */}
      <SosActionDialog
        request={action}
        onClose={() => setAction(null)}
        me={user && { id: user.id, name: user.fullName ?? null }}
        focusAfter={cardRef}
      />
    </>
  )
}

/** One and the same empty list: a new one each second would draw the map again each second. */
const NO_POINTS: never[] = []
