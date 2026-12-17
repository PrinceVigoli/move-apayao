import { useState } from "react"
import { Link } from "wouter"
import { getListActiveSosQueryKey, useListActiveSos } from "@workspace/api-client-react"
import { History, Siren } from "lucide-react"
import { SosStatusBadge } from "@/components/sos-status-badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { SosActionDialog, type SosActionRequest } from "@/components/sos-action-dialog"
import { useAuth } from "@/lib/auth-context"
import {
  SOS_POLL_MS,
  canResolveSos,
  formatLocationAge,
  formatSosPosition,
  sosBannerLine,
  sosDetailPath,
  sosTime,
} from "@/lib/sos"

/** Open and acknowledged SOS, newest first. The banner and this page share one 10 s poll. */
export default function SosAlerts() {
  const { user } = useAuth()
  const provincial = canResolveSos(user?.role)
  const { data, isLoading, isError, refetch } = useListActiveSos({
    query: {
      queryKey: getListActiveSosQueryKey(),
      refetchInterval: SOS_POLL_MS,
      refetchIntervalInBackground: true,
    },
  })
  const [action, setAction] = useState<SosActionRequest | null>(null)
  const items = data?.items ?? []
  const serverTime = data?.serverTime ?? new Date().toISOString()

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 text-3xl font-bold tracking-tight text-destructive">
            <Siren className="h-8 w-8" aria-hidden="true" />
            SOS alerts
          </h1>
          <p className="mt-1 text-muted-foreground">
            Open and acknowledged driver SOS{user?.role === "municipal_admin" && user.municipality ? ` in ${user.municipality}` : ""}.
            Updated every 10 seconds. Times are Manila time.
          </p>
        </div>
        {provincial && (
          <Button asChild variant="outline" className="gap-1.5">
            <Link href="/incidents?type=sos">
              <History className="h-4 w-4" aria-hidden="true" />
              SOS history
            </Link>
          </Button>
        )}
      </div>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader className="bg-muted/30">
              <TableRow>
                <TableHead>Driver</TableHead>
                <TableHead>Raised</TableHead>
                <TableHead>Latest location</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 2 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={5}>
                      <Skeleton className="h-10 w-full" />
                    </TableCell>
                  </TableRow>
                ))
              ) : isError && !data ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-32 text-center">
                    <p className="font-medium">Could not load SOS alerts</p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={() => refetch()}>
                      Try again
                    </Button>
                  </TableCell>
                </TableRow>
              ) : items.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={5} className="h-32 text-center text-muted-foreground">
                    No open SOS. Drivers' SOS alerts appear here and in a red banner on every page.
                  </TableCell>
                </TableRow>
              ) : (
                items.map((sos) => (
                  <TableRow key={sos.id}>
                    <TableCell>
                      <p className="font-medium">{sos.driver.name ?? "Unknown driver"}</p>
                      <p className="text-xs text-muted-foreground">
                        {sos.plate ?? "No plate"}
                        {sos.driver.municipality ? ` · ${sos.driver.municipality}` : ""}
                      </p>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-sm">{sosTime(sos.createdAt)}</TableCell>
                    <TableCell className="text-sm">
                      <span className="font-mono">
                        {formatSosPosition(sos.latestLocation?.lat, sos.latestLocation?.lon)}
                      </span>
                      {sos.latestLocation && (
                        <span className={sos.latestLocation.stale ? "block text-xs text-amber-700 dark:text-amber-400" : "block text-xs text-muted-foreground"}>
                          {formatLocationAge(sos.latestLocation.ageSeconds)}
                          {sos.latestLocation.stale ? " (stale)" : ""}
                        </span>
                      )}
                    </TableCell>
                    <TableCell>
                      <SosStatusBadge sos={sos} />
                      {sos.acknowledgedBy && (
                        <p className="mt-1 text-xs text-muted-foreground">by {sos.acknowledgedBy.name ?? "an admin"}</p>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-2">
                        {sos.status === "open" && (
                          <Button
                            size="sm"
                            onClick={() => setAction({ id: sos.id, action: "acknowledge", label: sosBannerLine(sos, serverTime) })}
                          >
                            Acknowledge
                          </Button>
                        )}
                        <Button asChild size="sm" variant="outline">
                          <Link href={sosDetailPath(sos.id)}>Open</Link>
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <SosActionDialog request={action} onClose={() => setAction(null)} />
    </div>
  )
}
