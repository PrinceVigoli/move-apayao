import { useState } from "react"
import { Link } from "wouter"
import type { AdminSos } from "@workspace/api-client-react"
import { History, ShieldCheck, Siren } from "lucide-react"
import { SosFeedWarning, useSosFeed } from "@/components/sos-feed"
import { SosStatusBadge } from "@/components/sos-status-badge"
import { Button } from "@/components/ui/button"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, LoadingState, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { useAuth } from "@/lib/auth-context"
import { cn } from "@/lib/utils"
import {
  canResolveSos,
  formatLocationAge,
  formatSosPosition,
  sosBannerLine,
  sosDetailPath,
  sosTime,
} from "@/lib/sos"

const COLUMN_COUNT = 5

/**
 * Open and acknowledged SOS, newest first. The global banner (always mounted
 * for roles that reach this page) drives the 10 s poll; this page reads the
 * same cache and warns when the feed is not updating.
 */
export default function SosAlerts() {
  const { user } = useAuth()
  const provincial = canResolveSos(user?.role)
  const { data, isLoading, isError, isFetching, refetch, health } = useSosFeed({ drive: false })
  const [action, setAction] = useState<SosActionRequest | null>(null)
  const items = data?.items ?? []
  const serverTime = data?.serverTime ?? new Date().toISOString()
  const openCount = items.filter((item) => item.status === "open").length
  const handlingCount = items.filter((item) => item.status === "reviewing").length
  const scope = user?.role === "municipal_admin" && user.municipality ? ` in ${user.municipality}` : ""

  const acknowledge = (sos: AdminSos) =>
    setAction({ id: sos.id, action: "acknowledge", label: sosBannerLine(sos, serverTime) })

  const emptyText = health.ok
    ? "No open SOS. Drivers' SOS alerts appear here and in a red banner on every page."
    : "No open SOS at the last successful check. The feed is not updating, so this list may be out of date."

  const loadFailed = isError && !data

  return (
    <div className="space-y-6">
      <PageHeader
        title="SOS alerts"
        icon={Siren}
        iconTone="danger"
        description={`Open and acknowledged driver SOS${scope}.`}
        meta={["Updated every 10 seconds", "Times are Manila time"]}
        actions={
          provincial ? (
            <Button asChild variant="outline" className="gap-1.5">
              <Link href="/incidents?type=sos">
                <History className="h-4 w-4" aria-hidden="true" />
                SOS history
              </Link>
            </Button>
          ) : null
        }
      />

      <SosFeedWarning message={health.message} className="rounded-md border" />

      <SectionCard
        title="Active SOS"
        description={
          data
            ? `${openCount} not acknowledged · ${handlingCount} acknowledged and still being handled`
            : "Waiting for the SOS feed"
        }
        flush
      >
        {/* Phones and narrow tablets: one card per SOS. */}
        <div className="sm:hidden">
          {isLoading ? (
            <LoadingState label="Loading SOS alerts" rows={2} className="p-4" />
          ) : loadFailed ? (
            <ErrorState
              className="m-4"
              title="Could not load SOS alerts"
              message="The banner keeps retrying every 10 seconds."
              onRetry={() => refetch()}
              retrying={isFetching}
            />
          ) : items.length === 0 ? (
            <EmptyState compact icon={ShieldCheck} title="No open SOS" description={emptyText} />
          ) : (
            <ul className="divide-y">
              {items.map((sos) => (
                <li key={sos.id} className={cn("space-y-3 p-4", sos.status === "open" && "bg-destructive/5")}>
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium">{sos.driver.name ?? "Unknown driver"}</p>
                      <p className="text-xs text-muted-foreground">
                        {sos.plate ?? "No plate"}
                        {sos.driver.municipality ? ` · ${sos.driver.municipality}` : ""}
                      </p>
                    </div>
                    <SosStatusBadge sos={sos} />
                  </div>
                  <dl className="grid grid-cols-[6.5rem_1fr] gap-x-2 gap-y-1 text-sm">
                    <dt className="text-muted-foreground">Raised</dt>
                    <dd>{sosTime(sos.createdAt)}</dd>
                    <dt className="text-muted-foreground">Location</dt>
                    <dd className="min-w-0">
                      <LocationCell sos={sos} />
                    </dd>
                    {sos.acknowledgedBy && (
                      <>
                        <dt className="text-muted-foreground">Acknowledged</dt>
                        <dd>by {sos.acknowledgedBy.name ?? "an admin"}</dd>
                      </>
                    )}
                  </dl>
                  <RowActions sos={sos} onAcknowledge={() => acknowledge(sos)} />
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* Wider screens: the table. */}
        <div className="hidden sm:block">
          <Table className="min-w-[720px]">
            <TableHeader className="bg-surface-sunken">
              <TableRow className="hover:bg-transparent">
                <TableHead scope="col">Driver</TableHead>
                <TableHead scope="col">Raised</TableHead>
                <TableHead scope="col">Latest location</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col" className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                <TableSkeletonRows columns={COLUMN_COUNT} rows={2} label="Loading SOS alerts" />
              ) : loadFailed ? (
                <TableStateRow colSpan={COLUMN_COUNT}>
                  <ErrorState
                    className="m-4"
                    title="Could not load SOS alerts"
                    message="The banner keeps retrying every 10 seconds."
                    onRetry={() => refetch()}
                    retrying={isFetching}
                  />
                </TableStateRow>
              ) : items.length === 0 ? (
                <TableStateRow colSpan={COLUMN_COUNT}>
                  <EmptyState compact icon={ShieldCheck} title="No open SOS" description={emptyText} />
                </TableStateRow>
              ) : (
                items.map((sos) => (
                  <TableRow key={sos.id} className={cn(sos.status === "open" && "bg-destructive/5 hover:bg-destructive/10")}>
                    <TableCell>
                      <p className="font-medium">{sos.driver.name ?? "Unknown driver"}</p>
                      <p className="text-xs text-muted-foreground">
                        {sos.plate ?? "No plate"}
                        {sos.driver.municipality ? ` · ${sos.driver.municipality}` : ""}
                      </p>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm tabular-nums">{sosTime(sos.createdAt)}</TableCell>
                    <TableCell className="text-sm">
                      <LocationCell sos={sos} />
                    </TableCell>
                    <TableCell>
                      <SosStatusBadge sos={sos} />
                      {sos.acknowledgedBy && (
                        <p className="mt-1 text-xs text-muted-foreground">by {sos.acknowledgedBy.name ?? "an admin"}</p>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <RowActions sos={sos} onAcknowledge={() => acknowledge(sos)} align="end" />
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </div>
      </SectionCard>
      <SosActionDialog request={action} onClose={() => setAction(null)} />
    </div>
  )
}

function LocationCell({ sos }: { sos: AdminSos }) {
  return (
    <>
      <span className="font-mono tabular-nums">
        {formatSosPosition(sos.latestLocation?.lat, sos.latestLocation?.lon)}
      </span>
      {sos.latestLocation && (
        <span
          className={cn(
            "block text-xs",
            sos.latestLocation.stale ? "font-medium text-warning" : "text-muted-foreground",
          )}
        >
          {formatLocationAge(sos.latestLocation.ageSeconds)}
          {sos.latestLocation.stale ? " (stale)" : ""}
        </span>
      )}
    </>
  )
}

function RowActions({
  sos,
  onAcknowledge,
  align = "start",
}: {
  sos: AdminSos
  onAcknowledge: () => void
  align?: "start" | "end"
}) {
  const driverName = sos.driver.name ?? "unknown driver"
  return (
    <div className={cn("flex flex-wrap gap-2", align === "end" && "justify-end")}>
      {sos.status === "open" && (
        <Button size="sm" onClick={onAcknowledge} aria-label={`Acknowledge SOS from ${driverName}`}>
          Acknowledge
        </Button>
      )}
      <Button asChild size="sm" variant="outline">
        <Link href={sosDetailPath(sos.id)} aria-label={`View details of the SOS from ${driverName}`}>
          View details
        </Link>
      </Button>
    </div>
  )
}
