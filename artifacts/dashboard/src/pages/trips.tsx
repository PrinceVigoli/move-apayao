import React, { useRef, useState } from "react"
import { useGetAllTrips, useListTrips } from "@workspace/api-client-react"
import {
  CANCEL_ACTOR_LABEL,
  REASON_FILTER_GROUPS,
  buildTripFilterParams,
  cancelActorLabel,
  cancelReasonLabel,
  reasonFilterLabel,
  tripFilterKey,
  tripListSource,
} from "@/lib/cancellation"
import { formatPHP, formatDate } from "@/lib/utils"
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from "@/components/ui/table"
import { Badge } from "@/components/ui/badge"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { MapPin, MessageSquare, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { TripChatDialog } from "@/components/trip-chat-panel"
import { Input } from "@/components/ui/input"
import type { Trip } from "@workspace/api-client-react"

export default function Trips() {
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [chatTripId, setChatTripId] = useState<number | null>(null)
  const chatOpenerRef = useRef<HTMLElement | null>(null)

  const [cancelledBy, setCancelledBy] = useState<string>("all")
  const [reasonFilter, setReasonFilter] = useState<string>("all")

  const filterParams = buildTripFilterParams(
    { status: statusFilter, cancelledBy, reason: reasonFilter },
    { limit: 50, offset: 0 },
  )
  // Any filter is applied by the server (/analytics/trips), never in the
  // browser on a 50-row page. Only the unfiltered list uses /trips, which has
  // the rating join; the server-filtered rows carry no rating.
  const serverFiltered = tripListSource(filterParams) === "analytics"

  const plain = useListTrips(
    { limit: 50, offset: 0 },
    { query: { queryKey: ["list-trips", 50, 0], enabled: !serverFiltered } }
  )
  const filtered = useGetAllTrips(filterParams, {
    query: { queryKey: ["list-trips-filtered", ...tripFilterKey(filterParams)], enabled: serverFiltered },
  })
  const { data, isLoading, isError } = serverFiltered ? filtered : plain

  const filteredTrips: Trip[] = data?.trips ?? []

  const reasonOptions = [
    ...new Set(
      REASON_FILTER_GROUPS
        .filter((g) => cancelledBy === "all" || g.actor === cancelledBy)
        .flatMap((g) => g.reasons),
    ),
  ]

  const changeStatus = (value: string) => {
    setStatusFilter(value)
    if (value !== "cancelled") {
      setCancelledBy("all")
      setReasonFilter("all")
    }
  }
  const changeCancelledBy = (value: string) => {
    setCancelledBy(value)
    setReasonFilter("all")
    if (value !== "all") setStatusFilter("cancelled")
  }
  const changeReason = (value: string) => {
    setReasonFilter(value)
    if (value !== "all") setStatusFilter("cancelled")
  }

  const getStatusBadge = (status: string) => {
    switch (status) {
      case "completed": return <Badge variant="success">Completed</Badge>
      case "in_progress": return <Badge className="bg-primary hover:bg-primary/90 text-primary-foreground border-transparent">In Progress</Badge>
      case "requested": return <Badge className="bg-accent hover:bg-accent/90 text-accent-foreground border-transparent">Requested</Badge>
      case "cancelled": return <Badge variant="destructive">Cancelled</Badge>
      default: return <Badge variant="outline">{status}</Badge>
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Trips</h1>
          <p className="text-muted-foreground mt-1">
            Monitor all passenger trips across the network.
          </p>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-3 border-b">
          <div className="flex flex-col sm:flex-row gap-4 items-center justify-between">
            <div className="relative w-full sm:max-w-sm">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                type="search"
                placeholder="Search trip ID or address..."
                className="w-full pl-9 bg-muted/50 border-transparent focus-visible:bg-background focus-visible:border-primary"
              />
            </div>
            <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
            <div className="w-full sm:w-[160px]">
              <Select value={statusFilter} onValueChange={changeStatus}>
                <SelectTrigger>
                  <SelectValue placeholder="Filter by status" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Statuses</SelectItem>
                  <SelectItem value="requested">Requested</SelectItem>
                  <SelectItem value="in_progress">In Progress</SelectItem>
                  <SelectItem value="completed">Completed</SelectItem>
                  <SelectItem value="cancelled">Cancelled</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="w-full sm:w-[190px]">
              <Select value={cancelledBy} onValueChange={changeCancelledBy}>
                <SelectTrigger aria-label="Cancelled by">
                  <SelectValue placeholder="Cancelled by" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Anyone cancelled</SelectItem>
                  {Object.entries(CANCEL_ACTOR_LABEL).map(([role, label]) => (
                    <SelectItem key={role} value={role}>
                      Cancelled by {label.toLowerCase()}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="w-full sm:w-[220px]">
              <Select value={reasonFilter} onValueChange={changeReason}>
                <SelectTrigger aria-label="Cancel reason">
                  <SelectValue placeholder="Cancel reason" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Any reason</SelectItem>
                  {reasonOptions.map((code) => (
                    <SelectItem key={code} value={code}>
                      {reasonFilterLabel(code)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          <Table>
            <TableHeader className="bg-muted/30">
              <TableRow>
                <TableHead className="w-[100px]">ID</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="min-w-[200px]">Route</TableHead>
                <TableHead>Fare / Dist</TableHead>
                <TableHead>{serverFiltered ? "Cancellation" : "Rating / Cancellation"}</TableHead>
                <TableHead>Time</TableHead>
                <TableHead>Chat</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell><Skeleton className="h-5 w-12" /></TableCell>
                    <TableCell><Skeleton className="h-6 w-20 rounded-full" /></TableCell>
                    <TableCell><Skeleton className="h-10 w-full" /></TableCell>
                    <TableCell><Skeleton className="h-10 w-16" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-12" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-24" /></TableCell>
                  </TableRow>
                ))
              ) : isError ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-32 text-center text-destructive">
                    Trips could not be loaded. Check the API connection and try again.
                  </TableCell>
                </TableRow>
              ) : filteredTrips.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={7} className="h-32 text-center text-muted-foreground">
                    No trips found matching your filters.
                  </TableCell>
                </TableRow>
              ) : (
                filteredTrips.map((trip) => (
                  <TableRow key={trip.id} className="cursor-pointer hover:bg-muted/50 group">
                    <TableCell className="font-mono text-xs font-semibold text-muted-foreground group-hover:text-foreground">
                      #{trip.id}
                    </TableCell>
                    <TableCell>
                      {getStatusBadge(trip.status)}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-col gap-1.5 text-sm">
                        <div className="flex items-start gap-2">
                          <div className="w-4 flex justify-center mt-0.5">
                            <div className="w-2 h-2 rounded-full border-2 border-primary" />
                          </div>
                          <span className="truncate" title={trip.pickupAddress || ""}>{trip.pickupAddress || `${trip.pickupLat.toFixed(4)}, ${trip.pickupLon.toFixed(4)}`}</span>
                        </div>
                        <div className="flex items-start gap-2">
                          <div className="w-4 flex justify-center mt-0.5">
                            <MapPin className="w-3.5 h-3.5 text-accent" />
                          </div>
                          <span className="truncate text-muted-foreground" title={trip.dropoffAddress || ""}>{trip.dropoffAddress || `${trip.dropoffLat.toFixed(4)}, ${trip.dropoffLon.toFixed(4)}`}</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="font-medium">{trip.fareAmount ? formatPHP(trip.fareAmount) : "TBD"}</div>
                      <div className="text-xs text-muted-foreground">{trip.distanceKm ? `${trip.distanceKm.toFixed(1)} km` : "-"}</div>
                    </TableCell>
                    <TableCell className="max-w-[220px]">
                      {trip.status === "cancelled" ? (
                        <div className="flex flex-col gap-0.5 text-sm">
                          <span className="font-medium">
                            {cancelActorLabel(trip.cancelledByRole)}: {cancelReasonLabel(trip.cancelReasonCode)}
                          </span>
                          {trip.cancelStage ? (
                            <span className="text-xs text-muted-foreground">
                              Cancelled while {trip.cancelStage.replace("_", " ")}
                            </span>
                          ) : null}
                          {trip.cancelDetails ? (
                            <span className="truncate text-xs italic text-muted-foreground" title={trip.cancelDetails}>
                              “{trip.cancelDetails}”
                            </span>
                          ) : null}
                        </div>
                      ) : serverFiltered ? (
                        <span className="text-sm text-muted-foreground">—</span>
                      ) : trip.driverRating != null ? (
                        <div className="flex flex-col gap-0.5">
                          <span className="inline-flex items-center gap-1 text-sm font-medium text-amber-600">
                            {"★".repeat(trip.driverRating)}
                            <span className="text-muted-foreground">{trip.driverRating}/5</span>
                          </span>
                          {trip.driverRatingComment ? (
                            <span
                              className="truncate text-xs italic text-muted-foreground"
                              title={trip.driverRatingComment}
                            >
                              “{trip.driverRatingComment}”
                            </span>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-sm text-muted-foreground">—</span>
                      )}
                    </TableCell>
                    <TableCell className="text-sm whitespace-nowrap text-muted-foreground">
                      {formatDate(trip.createdAt)}
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={(e) => {
                          chatOpenerRef.current = e.currentTarget
                          setChatTripId(trip.id)
                        }}
                        aria-label={`Open chat transcript for trip ${trip.id}`}
                      >
                        <MessageSquare className="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
                        Chat
                      </Button>
                    </TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <TripChatDialog
        tripId={chatTripId}
        open={chatTripId !== null}
        returnFocusRef={chatOpenerRef}
        onOpenChange={(open) => { if (!open) setChatTripId(null) }}
      />
    </div>
  )
}