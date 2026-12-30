import { useCallback, useRef, useState } from "react"
import { useParams } from "wouter"
import {
  getGetAdminDriverQueryKey,
  useGetAdminDriver,
  type AdminDriverTrip,
} from "@workspace/api-client-react"
import { Ban, Check, MapPinned, Route, Star, UserX, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { PEOPLE } from "@/components/people-tabs"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, LoadingState, NotUpToDate, TableStateRow } from "@/components/query-state"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { cancelActorLabel } from "@/lib/cancellation"
import { SERVICE_CLASS_LABEL } from "@/lib/service-class"
import { vehicleKind } from "@/lib/vehicle-icon"
import { VehicleIcon } from "@/components/vehicle-icon"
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
import { ApprovalBadge, DriverApprovalDialog, type ApprovalRequest } from "@/components/driver-approval-dialog"
import { DriverMunicipalityDialog, type MunicipalityTarget } from "@/components/driver-municipality-dialog"
import { useAuth } from "@/lib/auth-context"
import { isProvincialAdmin } from "@/lib/admin-access"
import { dateTime } from "@/lib/dates"
import { formatPHP } from "@/lib/utils"
import type { ApprovalStatus } from "@/lib/driver-approval"
import { AUDITED_READ_QUERY_OPTIONS } from "@/lib/driver-earnings"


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
        <Star className="h-3.5 w-3.5 fill-accent text-accent-strong" aria-hidden="true" />
        <span className="tabular-nums">{trip.rating}</span>
        <span className="sr-only">out of 5</span>
      </span>
      {trip.ratingTags && trip.ratingTags.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {trip.ratingTags.map((tag) => (
            <ToneBadge key={tag} tone="neutral" className="text-[11px] font-medium">
              {tag.replace(/_/g, " ")}
            </ToneBadge>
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
  const query = useGetAdminDriver(id, {
    // Audited for a municipal admin: no focus or remount refetch (D-I2).
    query: { queryKey: getGetAdminDriverQueryKey(id), enabled: id !== "", ...AUDITED_READ_QUERY_OPTIONS },
  })
  const { data, isLoading, isFetching, error, refetch } = query

  const [approval, setApproval] = useState<ApprovalRequest | null>(null)
  const [municipalityEdit, setMunicipalityEdit] = useState<MunicipalityTarget | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const closeApproval = useCallback(() => setApproval(null), [])
  const closeMunicipality = useCallback(() => setMunicipalityEdit(null), [])

  const back = data && data.driver.approvalStatus !== "approved" ? PEOPLE.newDrivers : PEOPLE.drivers

  if (isLoading) {
    return (
      <div className="space-y-6">
        <PageHeader title="Driver" icon={navIcon("/drivers")} back={back} description="Loading this driver's profile and trips." />
        <LoadingState label="Loading driver" variant="block" className="h-32" />
        <LoadingState label="Loading trips" rows={5} />
      </div>
    )
  }

  const status = (error as { status?: number } | null)?.status
  // Without internet the page stays, with the phone number and what is typed in an open window.
  if (!id || !data || status === 403 || status === 404) {
    const notFound = status === 404 || !id
    return (
      <div className="space-y-6">
        <PageHeader title={notFound ? "Driver not found" : "Driver"} icon={navIcon("/drivers")} back={back} />
        {notFound ? (
          <div className="rounded-xl border border-dashed bg-card">
            <EmptyState
              icon={UserX}
              title="Driver not found"
              description="This driver doesn't exist or isn't registered in your area."
            />
          </div>
        ) : (
          <ErrorState
            title="Could not load this driver"
            message="Check the connection and try again."
            onRetry={() => refetch()}
            retrying={isFetching}
          />
        )}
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

  const name = driver.fullName ?? "Driver"

  return (
    <div className="space-y-6">
      <PageHeader
        title={name}
        icon={navIcon("/drivers")}
        back={back}
        meta={[
          <ApprovalBadge key="approval" status={driver.approvalStatus} />,
          <ToneBadge key="class" tone="neutral">{SERVICE_CLASS_LABEL[driver.serviceClass] ?? driver.serviceClass}</ToneBadge>,
          <span key="town" className="inline-flex items-center gap-1">
            <MapPinned className="h-3.5 w-3.5" aria-hidden="true" />
            {driver.municipality ?? "No municipality yet"}
          </span>,
          !driver.isActive ? <ToneBadge key="inactive" tone="danger">Inactive account</ToneBadge> : null,
          "Times are Manila time",
        ]}
        actions={
          <>
            {provincial && (
              <Button
                size="sm"
                variant="ghost"
                onClick={(e) => {
                  returnFocusRef.current = e.currentTarget
                  setMunicipalityEdit({
                    userId: driver.userId,
                    name: driver.fullName ?? "Driver",
                    current: driver.municipality,
                  })
                }}
              >
                <MapPinned className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Change municipality
              </Button>
            )}
            {driver.approvalStatus === "pending" && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 border-destructive/40 text-destructive-strong hover:bg-destructive/10 hover:text-destructive-strong"
                onClick={(e) => begin(e, "rejected")}
              >
                <X className="h-4 w-4" aria-hidden="true" />
                Reject
              </Button>
            )}
            {driver.approvalStatus === "approved" && (
              <Button
                size="sm"
                variant="outline"
                className="gap-1.5 text-destructive-strong hover:text-destructive-strong"
                onClick={(e) => begin(e, "revoked")}
              >
                <Ban className="h-4 w-4" aria-hidden="true" />
                Revoke access
              </Button>
            )}
            {(driver.approvalStatus === "pending" ||
              driver.approvalStatus === "rejected" ||
              driver.approvalStatus === "revoked") && (
              <Button
                size="sm"
                className="gap-1.5"
                disabled={!driver.isActive}
                onClick={(e) => begin(e, "approved")}
              >
                <Check className="h-4 w-4" aria-hidden="true" />
                {driver.approvalStatus === "revoked" ? "Restore access" : "Approve"}
              </Button>
            )}
          </>
        }
      />

      <NotUpToDate query={query} title="This page is not up to date" keepsTrying={false} />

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
            <SectionCard title="Profile" className="lg:col-span-2">
              <dl className="grid grid-cols-2 gap-x-4 gap-y-4 text-sm sm:grid-cols-3">
                <Field label="Email" value={<span className="break-all">{driver.email}</span>} />
                <Field label="Phone" value={driver.phone ?? "Not provided"} />
                <Field label="Municipality" value={driver.municipality ?? "Not chosen yet"} />
                <Field
                  label="Vehicle"
                  value={
                    <span className="inline-flex items-center gap-1.5 capitalize">
                      <VehicleIcon
                        kind={vehicleKind(driver.serviceClass, driver.vehicleType)}
                        className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                      />
                      <span>{driver.vehicleColor ? `${driver.vehicleColor} ` : ""}{driver.vehicleType}</span>
                    </span>
                  }
                />
                <Field label="Seats" value={<span className="tabular-nums">{driver.capacity}</span>} />
                <Field label="Plate number" value={driver.plateNumber ?? "Not provided"} />
                <Field label="Licence number" value={driver.licenseNumber ?? "Not provided"} />
                <Field label="On shift" value={driver.isOnShift ? (driver.isAvailable ? "Yes, available" : "Yes") : "No"} />
                <Field label="Registered" value={dateTime(driver.createdAt)} />
              </dl>
              {driver.reviewReason && (
                <div className="mt-4 rounded-lg bg-surface-sunken p-3 text-sm">
                  <p className="text-xs font-medium text-muted-foreground">Decision reason</p>
                  <p className="mt-1">{driver.reviewReason}</p>
                  {driver.reviewedAt && (
                    <p className="mt-1 text-xs text-muted-foreground">Reviewed {dateTime(driver.reviewedAt)}</p>
                  )}
                </div>
              )}
            </SectionCard>
            <SectionCard title="Passenger ratings">
              <p className="flex items-center gap-2 text-3xl font-bold tabular-nums">
                <Star className="h-6 w-6 fill-accent text-accent-strong" aria-hidden="true" />
                {ratings.average != null ? ratings.average.toFixed(1) : "—"}
                {ratings.average != null && <span className="sr-only">out of 5</span>}
              </p>
              <p className="mt-1 text-sm text-muted-foreground">
                {ratings.count === 0 ? "No ratings yet" : `${ratings.count} rating${ratings.count === 1 ? "" : "s"}`}
                {" · "}
                {driver.totalTrips} trip{driver.totalTrips === 1 ? "" : "s"} in total
              </p>
            </SectionCard>
          </div>

          <SectionCard
            title="Latest trips"
            description="The latest 50 trips, newest first. Times are in Manila time. Passengers are not identified."
            flush
            footer={trips.length > 0 ? `Showing ${trips.length} trip${trips.length === 1 ? "" : "s"}${trips.length >= 50 ? " (the latest 50)" : ""}.` : undefined}
          >
            <Table className="min-w-[720px]">
              <TableHeader className="bg-surface-sunken">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col">Trip</TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col">Requested</TableHead>
                  <TableHead scope="col" className="text-right">Fare</TableHead>
                  <TableHead scope="col" className="text-right">Distance</TableHead>
                  <TableHead scope="col">Rating</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {trips.length === 0 ? (
                  <TableStateRow colSpan={6}>
                    <EmptyState compact icon={Route} title="No trips yet" description={`${name} has not driven a trip yet.`} />
                  </TableStateRow>
                ) : (
                  trips.map((trip) => (
                    <TableRow key={trip.id}>
                      <TableCell className="font-mono text-xs font-semibold tabular-nums">#{trip.id}</TableCell>
                      <TableCell>
                        <StatusBadge domain="trip" status={trip.status} />
                        {trip.cancelledByRole && (
                          <p className="mt-1 text-xs text-muted-foreground">Cancelled by {cancelActorLabel(trip.cancelledByRole).toLowerCase()}</p>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm text-muted-foreground">{dateTime(trip.createdAt)}</TableCell>
                      {/* The server keeps the estimate of a cancelled ride, but nobody has paid it. */}
                      <TableCell className="text-right tabular-nums">
                        {trip.status !== "cancelled" && trip.fareAmount != null ? formatPHP(trip.fareAmount) : "—"}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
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
                  ))
                )}
              </TableBody>
            </Table>
          </SectionCard>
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
