import { useCallback, useRef, useState } from "react"
import { Link, useParams } from "wouter"
import {
  getGetAdminDriverQueryKey,
  useGetAdminDriver,
  type AdminDriverDetail,
  type AdminDriverTrip,
} from "@workspace/api-client-react"
import { ArrowLeft, Ban, Check, MapPinned, Star, X } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { DriverEarningsTab } from "@/components/driver-earnings-tab"
import { DriverApprovalDialog, type ApprovalRequest } from "@/components/driver-approval-dialog"
import { DriverMunicipalityDialog, type MunicipalityTarget } from "@/components/driver-municipality-dialog"
import { useAuth } from "@/lib/auth-context"
import { isProvincialAdmin } from "@/lib/admin-access"
import { formatChatTime } from "@/lib/trip-chat"
import { formatPHP } from "@/lib/utils"
import type { ApprovalStatus } from "@/lib/driver-approval"
import { AUDITED_READ_QUERY_OPTIONS } from "@/lib/driver-earnings"

const SERVICE_CLASS_LABEL: Record<string, string> = { ejeep: "E-jeep", ctrike: "C-trike", etrike: "E-trike" }

const APPROVAL_LABEL: Record<AdminDriverDetail["approvalStatus"], string> = {
  pending: "Pending review",
  approved: "Approved",
  rejected: "Rejected",
  revoked: "Access revoked",
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  )
}

function TripRating({ trip }: { trip: AdminDriverTrip }) {
  if (trip.rating == null) return <span className="text-muted-foreground">—</span>
  return (
    <div className="space-y-1">
      <span className="inline-flex items-center gap-1">
        <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" aria-hidden="true" />
        <span>{trip.rating}</span>
        <span className="sr-only">out of 5</span>
      </span>
      {trip.ratingTags && trip.ratingTags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {trip.ratingTags.map((tag) => (
            <Badge key={tag} variant="outline" className="text-[11px]">
              {tag.replace(/_/g, " ")}
            </Badge>
          ))}
        </div>
      )}
      {trip.ratingComment && <p className="max-w-64 text-xs text-muted-foreground">“{trip.ratingComment}”</p>}
    </div>
  )
}

/**
 * One driver: profile, rating summary and latest 50 trips, from
 * `GET /admin/drivers/:id`. Used by both admin roles; for a municipal admin
 * the server returns 404 for a driver outside their town. Passengers are
 * never identified here. Times are on the Manila clock.
 */
export default function DriverDetail() {
  const params = useParams<{ id: string }>()
  let id = ""
  try {
    id = decodeURIComponent(params.id ?? "")
  } catch {
    id = ""
  }
  const { user } = useAuth()
  const provincial = isProvincialAdmin(user?.role)
  const { data, isLoading, isError, error, refetch } = useGetAdminDriver(id, {
    // Audited for a municipal admin: no focus or remount refetch (D-I2).
    query: { queryKey: getGetAdminDriverQueryKey(id), enabled: id !== "", ...AUDITED_READ_QUERY_OPTIONS },
  })

  const [approval, setApproval] = useState<ApprovalRequest | null>(null)
  const [municipalityEdit, setMunicipalityEdit] = useState<MunicipalityTarget | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const closeApproval = useCallback(() => setApproval(null), [])
  const closeMunicipality = useCallback(() => setMunicipalityEdit(null), [])

  const back = (
    <Button asChild variant="ghost" size="sm" className="gap-1.5">
      <Link href="/drivers">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to drivers
      </Link>
    </Button>
  )

  if (isLoading) {
    return (
      <div className="space-y-4 p-4 md:p-6">
        {back}
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  const status = (error as { status?: number } | null)?.status
  if (!id || isError || !data) {
    return (
      <div className="space-y-4 p-4 md:p-6">
        {back}
        <Card>
          <CardContent className="py-12 text-center">
            <p className="font-medium">{status === 404 || !id ? "Driver not found" : "Could not load this driver"}</p>
            <p className="mt-1 text-sm text-muted-foreground">
              {status === 404 || !id
                ? "This driver doesn't exist or isn't registered in your area."
                : "Check the connection and try again."}
            </p>
            {status !== 404 && id && (
              <Button variant="outline" size="sm" className="mt-3" onClick={() => refetch()}>
                Try again
              </Button>
            )}
          </CardContent>
        </Card>
      </div>
    )
  }

  const { driver, ratings, trips } = data
  const begin = (event: React.MouseEvent<HTMLElement>, next: ApprovalStatus) => {
    returnFocusRef.current = event.currentTarget
    setApproval({
      target: { userId: driver.userId, fullName: driver.fullName, approvalStatus: driver.approvalStatus },
      status: next,
    })
  }

  return (
    <div className="space-y-6 p-4 md:p-6">
      {back}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-start">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{driver.fullName ?? "Driver"}</h1>
          <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
            <Badge variant="outline">{APPROVAL_LABEL[driver.approvalStatus]}</Badge>
            <Badge variant="outline">{SERVICE_CLASS_LABEL[driver.serviceClass] ?? driver.serviceClass}</Badge>
            <span className="inline-flex items-center gap-1 text-muted-foreground">
              <MapPinned className="h-3.5 w-3.5" aria-hidden="true" />
              {driver.municipality ?? "No municipality yet"}
            </span>
            {!driver.isActive && <Badge variant="destructive">Inactive account</Badge>}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {(driver.approvalStatus === "pending" ||
            driver.approvalStatus === "rejected" ||
            driver.approvalStatus === "revoked") && (
            <Button
              size="sm"
              className="gap-1.5 bg-emerald-600 text-white hover:bg-emerald-700"
              disabled={!driver.isActive}
              onClick={(e) => begin(e, "approved")}
            >
              <Check className="h-4 w-4" aria-hidden="true" />
              {driver.approvalStatus === "revoked" ? "Restore access" : "Approve"}
            </Button>
          )}
          {driver.approvalStatus === "pending" && (
            <Button size="sm" variant="outline" className="gap-1.5" onClick={(e) => begin(e, "rejected")}>
              <X className="h-4 w-4" aria-hidden="true" />
              Reject
            </Button>
          )}
          {driver.approvalStatus === "approved" && (
            <Button size="sm" variant="outline" className="gap-1.5" onClick={(e) => begin(e, "revoked")}>
              <Ban className="h-4 w-4" aria-hidden="true" />
              Revoke access
            </Button>
          )}
          {provincial && (
            <Button
              size="sm"
              variant="outline"
              onClick={(e) => {
                returnFocusRef.current = e.currentTarget
                setMunicipalityEdit({
                  userId: driver.userId,
                  name: driver.fullName ?? "Driver",
                  current: driver.municipality,
                })
              }}
            >
              Change municipality
            </Button>
          )}
        </div>
      </div>

      <Tabs defaultValue="overview" className="space-y-6">
        <TabsList aria-label="Driver sections">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="earnings">{driver.serviceClass === "ejeep" ? "Work summary" : "Earnings"}</TabsTrigger>
        </TabsList>
        <TabsContent value="earnings" className="mt-0">
          <DriverEarningsTab driverId={driver.userId} serviceClass={driver.serviceClass} />
        </TabsContent>
        <TabsContent value="overview" className="mt-0 space-y-6">
      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader className="border-b py-4">
            <p className="font-semibold">Profile</p>
          </CardHeader>
          <CardContent className="pt-4">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
              <Field label="Email" value={driver.email} />
              <Field label="Phone" value={driver.phone ?? "Not provided"} />
              <Field label="Municipality" value={driver.municipality ?? "Not chosen yet"} />
              <Field
                label="Vehicle"
                value={<span className="capitalize">{driver.vehicleColor ? `${driver.vehicleColor} ` : ""}{driver.vehicleType}</span>}
              />
              <Field label="Seats" value={driver.capacity} />
              <Field label="Plate number" value={driver.plateNumber ?? "Not provided"} />
              <Field label="Licence number" value={driver.licenseNumber ?? "Not provided"} />
              <Field label="On shift" value={driver.isOnShift ? (driver.isAvailable ? "Yes, available" : "Yes") : "No"} />
              <Field label="Registered" value={formatChatTime(driver.createdAt)} />
            </dl>
            {driver.reviewReason && (
              <div className="mt-4 rounded-lg bg-muted/60 p-3 text-sm">
                <p className="text-xs font-medium text-muted-foreground">Decision reason</p>
                <p className="mt-1">{driver.reviewReason}</p>
                {driver.reviewedAt && (
                  <p className="mt-1 text-xs text-muted-foreground">Reviewed {formatChatTime(driver.reviewedAt)}</p>
                )}
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="border-b py-4">
            <p className="font-semibold">Passenger ratings</p>
          </CardHeader>
          <CardContent className="pt-4">
            <p className="flex items-center gap-2 text-3xl font-bold">
              <Star className="h-6 w-6 fill-amber-400 text-amber-400" aria-hidden="true" />
              {ratings.average != null ? ratings.average.toFixed(1) : "—"}
            </p>
            <p className="mt-1 text-sm text-muted-foreground">
              {ratings.count === 0 ? "No ratings yet" : `${ratings.count} rating${ratings.count === 1 ? "" : "s"}`}
              {" · "}
              {driver.totalTrips} trip{driver.totalTrips === 1 ? "" : "s"} in total
            </p>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="border-b py-4">
          <p className="font-semibold">Latest trips</p>
          <p className="text-xs text-muted-foreground">
            The latest 50 trips, newest first. Times are in Manila time. Passengers are not identified.
          </p>
        </CardHeader>
        <CardContent className="p-0">
          {trips.length === 0 ? (
            <p className="px-6 py-12 text-center text-sm text-muted-foreground">No trips yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Trip</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Requested</TableHead>
                    <TableHead className="text-right">Fare</TableHead>
                    <TableHead className="text-right">Distance</TableHead>
                    <TableHead>Rating</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {trips.map((trip) => (
                    <TableRow key={trip.id}>
                      <TableCell className="font-medium">#{trip.id}</TableCell>
                      <TableCell>
                        <span className="capitalize">{trip.status.replace(/_/g, " ")}</span>
                        {trip.cancelledByRole && (
                          <p className="text-xs text-muted-foreground">Cancelled by {trip.cancelledByRole}</p>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{formatChatTime(trip.createdAt)}</TableCell>
                      <TableCell className="text-right">{trip.fareAmount != null ? formatPHP(trip.fareAmount) : "—"}</TableCell>
                      <TableCell className="text-right">
                        {trip.travelledKm != null
                          ? `${trip.travelledKm.toFixed(1)} km`
                          : trip.distanceKm != null
                            ? `${trip.distanceKm.toFixed(1)} km`
                            : "—"}
                      </TableCell>
                      <TableCell>
                        <TripRating trip={trip} />
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
        </TabsContent>
      </Tabs>

      <DriverApprovalDialog request={approval} onClose={closeApproval} returnFocusRef={returnFocusRef} />
      {provincial && (
        <DriverMunicipalityDialog
          target={municipalityEdit}
          onClose={closeMunicipality}
          returnFocusRef={returnFocusRef}
        />
      )}
    </div>
  )
}
