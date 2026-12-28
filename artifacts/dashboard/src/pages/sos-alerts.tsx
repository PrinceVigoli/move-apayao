import { useState } from "react"
import { Link } from "wouter"
import type { AdminSos } from "@workspace/api-client-react"
import { History, ShieldCheck, Siren } from "lucide-react"
import { OsmCredit } from "@/components/osm-credit"
import { PageHeader } from "@/components/page-header"
import { EmptyState, ErrorState, LoadingState } from "@/components/query-state"
import { SectionCard } from "@/components/section-card"
import { ServerAway } from "@/components/server-away"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { SosEmailTest } from "@/components/sos-email-test"
import { useSosFeed } from "@/components/sos-feed"
import { SosStatusBadge } from "@/components/sos-status-badge"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/lib/auth-context"
import { when } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { canResolveSos, sosDetailPath } from "@/lib/sos"
import { agoWords, placeAge, placeWords, serverNow, sosFrom, sosLine, timeWords, vehicleWords } from "@/lib/sos-words"
import { formatCoordinates } from "@/lib/trip-chat"
import { cn } from "@/lib/utils"

/**
 * Every SOS that is not closed yet, newest first. The bar on top of every page
 * asks the server every 10 seconds; this page reads the same answers.
 */
export default function SosAlerts() {
  const { user } = useAuth()
  const feed = useSosFeed({ drive: false })
  const { data, dataUpdatedAt, now, health } = feed
  const [action, setAction] = useState<SosActionRequest | null>(null)
  const items = data?.items ?? []
  const at = new Date(serverNow(data, dataUpdatedAt, now))
  const readAt = timeWords(new Date(serverNow(data, dataUpdatedAt, dataUpdatedAt)), at)
  const waiting = items.filter((item) => item.status === "open").length
  const town = user?.role === "municipal_admin" ? user.municipality : null
  const load = loadState(feed)

  return (
    <div className="space-y-6">
      <PageHeader
        title="SOS alerts"
        icon={Siren}
        iconTone="danger"
        description={`Every SOS of a driver${town ? ` in ${town}` : ""} that is not closed yet.`}
        meta={["Updated every 10 seconds", "Times are Manila time"]}
        actions={
          canResolveSos(user?.role) ? (
            <Button asChild variant="outline" className="h-11 gap-1.5 sm:h-10">
              <Link href="/incidents?type=sos">
                <History className="h-4 w-4" aria-hidden="true" />
                SOS history
              </Link>
            </Button>
          ) : null
        }
      />

      {data && !health.ok && <ServerAway since={readAt} />}

      <SectionCard
        title="Open SOS"
        description={
          items.length > 0 &&
          `Nobody has taken it yet: ${waiting} · Somebody takes care of it: ${items.length - waiting}`
        }
        footer={items.some((sos) => placeWords(sos.latestLocation?.near)) && <OsmCredit />}
        flush
      >
        {load === "loading" ? (
          <LoadingState label="Loading the SOS" rows={2} className="p-5 md:px-6" />
        ) : load === "failed" ? (
          <ErrorState
            className="m-4"
            title="The SOS could not be loaded"
            message="This page can't reach the server. It tries again by itself."
            onRetry={() => feed.refetch()}
            retrying={feed.isFetching}
          />
        ) : items.length === 0 ? (
          <EmptyState
            compact
            icon={ShieldCheck}
            title={health.ok ? "No open SOS" : "No answer from the server"}
            description={
              health.ok
                ? "When a driver presses SOS, it appears here and in a red bar on every page."
                : `There was no open SOS at ${readAt}. A newer one would not be shown here.`
            }
          />
        ) : (
          // One list for every width: a table would hide its buttons at the right edge of a tablet.
          <ul className="divide-y">
            {items.map((sos) => (
              <li
                key={sos.id}
                className={cn(
                  "space-y-3 px-5 py-4 md:px-6 xl:flex xl:items-center xl:gap-6 xl:space-y-0",
                  sos.status === "open" && "bg-destructive/5",
                )}
              >
                <div className="min-w-0 break-words text-sm xl:flex-1">
                  <p className="text-base font-semibold">{sos.driver.name?.trim() || "A driver without a name"}</p>
                  <p>{`${vehicleWords(sos)}${sos.driver.municipality ? `, ${sos.driver.municipality}` : ""}`}</p>
                  <p className="text-muted-foreground">
                    {`${when(sos.createdAt, at)}, ${agoWords((at.getTime() - Date.parse(sos.createdAt)) / 1000)}`}
                  </p>
                </div>
                <div className="min-w-0 break-words text-sm xl:flex-[1.4]">
                  <Place location={sos.latestLocation} sinceRead={(now - dataUpdatedAt) / 1000} />
                </div>
                <div className="xl:w-52">
                  <SosStatusBadge sos={sos} />
                </div>
                <div className="flex shrink-0 gap-2 xl:w-44 xl:justify-end">
                  {sos.status === "open" && (
                    <Button
                      className="h-11 sm:h-10"
                      onClick={() => setAction({ id: sos.id, action: "acknowledge", label: sosLine(sos) })}
                      aria-label={`I take it: the ${sosFrom(sos.driver.name)}`}
                    >
                      I take it
                    </Button>
                  )}
                  <Button asChild variant="outline" className="h-11 sm:h-10">
                    <Link href={sosDetailPath(sos.id)} aria-label={`Open the ${sosFrom(sos.driver.name)}`}>
                      Open
                    </Link>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <SosEmailTest />
      <SosActionDialog request={action} onClose={() => setAction(null)} />
    </div>
  )
}

/** The place in words, or the numbers when no known place is near, and how old it is. */
function Place({ location, sinceRead }: { location: AdminSos["latestLocation"]; sinceRead: number }) {
  if (!location) return <p>The phone has not sent a place.</p>
  const words = placeWords(location.near)
  const age = placeAge(location, sinceRead)
  return (
    <>
      <p className="font-medium">{words ?? "No known place is near."}</p>
      {!words && <p className="tabular-nums">{formatCoordinates(location.lat, location.lon)}</p>}
      <p className={age.old ? "font-medium text-warning" : "text-muted-foreground"}>{age.text}</p>
    </>
  )
}
