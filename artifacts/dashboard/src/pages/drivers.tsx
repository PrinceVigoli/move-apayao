import { useCallback, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  getAdminListEtrikeRoutesQueryKey,
  getListDriverApplicationsQueryKey,
  updateDriverServiceClass,
  useListDriverApplications,
  useUpdateDriverServiceClass,
  type DriverApplication,
  type DriverServiceClass,
} from "@workspace/api-client-react"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { SectionCard } from "@/components/section-card"
import { SearchInput } from "@/components/search-input"
import { StatCard, StatGrid } from "@/components/stat-card"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { CountBadge } from "@/components/count-badge"
import { EmptyState, ErrorState, LoadingState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { positionSourceText, ratingText } from "@/lib/fleet-display"
import { countTone } from "@/lib/status-display"
import { SERVICE_CLASS_LABEL, classChangeWarnings, serviceClassLabel } from "@/lib/service-class"
import { vehicleKind } from "@/lib/vehicle-icon"
import { VehicleIcon } from "@/components/vehicle-icon"
import { useToast } from "@/hooks/use-toast"
import { CancellationsDialog } from "@/components/cancellation-card"
import { DriverApprovalDialog, type ApprovalRequest } from "@/components/driver-approval-dialog"
import { DriverMunicipalityDialog, type MunicipalityTarget } from "@/components/driver-municipality-dialog"
import { dateTime } from "@/lib/dates"
import { NOT_LOADED, loadState } from "@/lib/load-state"
import { failedTitle, givesUp, requestErrorText } from "@/lib/request-error"
import { useAuth } from "@/lib/auth-context"
import {
  canOpenPath,
  countApplications,
  driverDetailPath,
  isProvincialAdmin,
  matchesMunicipality,
  type MunicipalityFilter,
} from "@/lib/admin-access"
import { MUNICIPALITY_OPTIONS } from "@/lib/create-admin"
import { showDriverChange } from "@/lib/driver-lists"
import { useLiveDrivers, formatLastSeen, secondsSince, type FleetDriver } from "@/lib/fleet"
import {
  ArrowRight,
  Check,
  Ban,
  Pencil,
  ClipboardCheck,
  Clock3,
  ListX,
  MapPin,
  MapPinned,
  MoreHorizontal,
  ShieldCheck,
  Star,
  UserRoundCheck,
  X,
} from "lucide-react"
import { Link } from "wouter"
import { STICKY_FIRST_CELL } from "@/components/table-styles"

const SERVICE_CLASS_OPTIONS: DriverServiceClass[] = ["ejeep", "ctrike", "etrike"]

type ApplicationStatus = "pending" | "approved" | "rejected" | "revoked"
type ApplicationFilter = "all" | ApplicationStatus

function initials(name: string | null | undefined) {
  return (name ?? "Driver")
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase()
}

function ReviewButtons({
  application,
  onReview,
  disabled,
}: {
  application: DriverApplication
  onReview: (
    application: DriverApplication,
    status: "approved" | "rejected" | "revoked",
    opener: HTMLElement,
  ) => void
  disabled: boolean
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {(application.approvalStatus === "pending" ||
        application.approvalStatus === "rejected" ||
        application.approvalStatus === "revoked") && (
        <Button
          size="sm"
          className="gap-1.5"
          onClick={(event) => onReview(application, "approved", event.currentTarget)}
          disabled={disabled || !application.isActive}
          aria-label={`${application.approvalStatus === "revoked" ? "Restore access for" : "Approve"} ${application.fullName ?? "this applicant"}`}
        >
          <Check className="h-4 w-4" aria-hidden="true" />
          {application.approvalStatus === "revoked" ? "Restore access" : "Approve"}
        </Button>
      )}
      {application.approvalStatus === "pending" && (
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5 border-destructive/40 text-destructive-strong hover:bg-destructive/10 hover:text-destructive-strong"
          onClick={(event) => onReview(application, "rejected", event.currentTarget)}
          disabled={disabled}
          aria-label={`Reject ${application.fullName ?? "this applicant"}`}
        >
          <X className="h-4 w-4" aria-hidden="true" />
          Reject
        </Button>
      )}
      {application.approvalStatus === "approved" && (
        <Button
          size="sm"
          variant="outline"
          className="gap-1.5 text-destructive-strong hover:text-destructive-strong"
          onClick={(event) => onReview(application, "revoked", event.currentTarget)}
          disabled={disabled}
          aria-label={`Revoke access for ${application.fullName ?? "this driver"}`}
        >
          <Ban className="h-4 w-4" aria-hidden="true" />
          Revoke access
        </Button>
      )}
    </div>
  )
}

/**
 * The province-wide row tools (cancellations, municipality, service class)
 * in one menu, so the row keeps a single visible "Details" button.
 * modal={false}: the dialogs these items open must not inherit the menu's
 * pointer lock; focus returns to the trigger when they close.
 */
function FleetRowMenu({
  name,
  onCancellations,
  onMunicipality,
  onClass,
}: {
  name: string
  onCancellations: () => void
  onMunicipality: (opener: HTMLElement) => void
  onClass: () => void
}) {
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button ref={triggerRef} size="sm" variant="outline" className="px-2" aria-label={`More actions for ${name}`}>
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="truncate text-xs font-medium text-muted-foreground">{name}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onCancellations}>
          <ListX className="mr-2 h-4 w-4" aria-hidden="true" />
          Cancellations
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            if (triggerRef.current) onMunicipality(triggerRef.current)
          }}
        >
          <MapPinned className="mr-2 h-4 w-4" aria-hidden="true" />
          Change municipality
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={onClass}>
          <Pencil className="mr-2 h-4 w-4" aria-hidden="true" />
          Change class
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export default function Drivers() {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [activeTab, setActiveTab] = useState("fleet")
  const [search, setSearch] = useState("")
  const [applicationFilter, setApplicationFilter] = useState<ApplicationFilter>("pending")
  const { user } = useAuth()
  // Provincial admins get the province-wide tools (class, municipality,
  // cancellations). The fleet map link follows canOpenPath: since the owner's
  // 2026-12-17 ruling a municipal admin may open it for their own town. A
  // municipal admin's list is already scoped to
  // their town by the server, and those routes would return 403 for them.
  const provincial = isProvincialAdmin(user?.role)
  const [municipalityFilter, setMunicipalityFilter] = useState<MunicipalityFilter>("all")
  const [approval, setApproval] = useState<ApprovalRequest | null>(null)
  const [municipalityEdit, setMunicipalityEdit] = useState<MunicipalityTarget | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const closeApproval = useCallback(() => setApproval(null), [])
  const closeMunicipality = useCallback(() => setMunicipalityEdit(null), [])
  const [classEdit, setClassEdit] = useState<{
    userId: string
    name: string
    current: DriverServiceClass
  } | null>(null)
  const [classChoice, setClassChoice] = useState<DriverServiceClass>("etrike")
  const [cancelView, setCancelView] = useState<{ userId: string; name: string } | null>(null)

  const fleet = useLiveDrivers({ pollMs: 15000 })
  const fleetState = loadState(fleet)
  const fleetAge = fleetState === "old" ? secondsSince(fleet.dataUpdatedAt) : 0
  const applicationList = useListDriverApplications({
    query: {
      queryKey: getListDriverApplicationsQueryKey(),
      refetchInterval: 30000,
    },
  })
  const applicationState = loadState(applicationList)

  const classMutation = useUpdateDriverServiceClass({
    mutation: {
      mutationFn: givesUp(({ id, data }, options) => updateDriverServiceClass(id, data, options)),
      // Also after an error: a change without an answer may be saved. The
      // window does not wait for the lists: on a slow line that takes long.
      onSettled: () => {
        void queryClient.invalidateQueries({ queryKey: ["admin-drivers-live"] })
        void queryClient.invalidateQueries({ queryKey: getListDriverApplicationsQueryKey() })
        void queryClient.invalidateQueries({ queryKey: getAdminListEtrikeRoutesQueryKey() })
        void queryClient.invalidateQueries({ queryKey: ["audit-logs"] })
      },
      onSuccess: (_, variables) => {
        showDriverChange(queryClient, variables.id, { serviceClass: variables.data.serviceClass })
        setClassEdit(null)
        const name = drivers.find((driver) => driver.userId === variables.id)?.fullName
        toast({
          title: "Service class updated",
          description: `${name ?? "The driver"} is now ${SERVICE_CLASS_LABEL[variables.data.serviceClass]}.`,
        })
      },
      onError: (error) => {
        toast({
          title: failedTitle(error, "Could not change service class", "the service class was changed"),
          description: requestErrorText(error),
          variant: "destructive",
        })
      },
    },
  })

  const drivers = fleet.data?.drivers ?? []
  const applications = applicationList.data?.applications ?? []
  const q = search.trim().toLowerCase()

  const townFilter: MunicipalityFilter = provincial ? municipalityFilter : "all"
  // Counted on the client so the cards and badges follow the Municipality
  // filter (the server's `counts` are over the same unpaginated list).
  const counts = useMemo(() => countApplications(applications, townFilter), [applications, townFilter])
  const countOf = (status: keyof typeof counts) => (applicationState === "failed" ? "—" : counts[status])
  const townDriverCount = useMemo(
    () => drivers.filter((driver) => matchesMunicipality(driver.municipality, townFilter)).length,
    [drivers, townFilter],
  )

  const filteredDrivers = useMemo(
    () =>
      drivers.filter(
        (driver) =>
          matchesMunicipality(driver.municipality, townFilter) &&
          (!q ||
            (driver.fullName ?? "").toLowerCase().includes(q) ||
            (driver.phone ?? "").toLowerCase().includes(q) ||
            (driver.plateNumber ?? "").toLowerCase().includes(q) ||
            driver.vehicleType.toLowerCase().includes(q) ||
            (SERVICE_CLASS_LABEL[driver.serviceClass] ?? "").toLowerCase().includes(q)),
      ),
    [drivers, q, townFilter],
  )

  const filteredApplications = useMemo(
    () =>
      applications.filter((application) => {
        const matchesStatus =
          (applicationFilter === "all" || application.approvalStatus === applicationFilter) &&
          matchesMunicipality(application.municipality, townFilter)
        const matchesSearch =
          !q ||
          (application.fullName ?? "").toLowerCase().includes(q) ||
          application.email.toLowerCase().includes(q) ||
          (application.phone ?? "").toLowerCase().includes(q) ||
          (application.plateNumber ?? "").toLowerCase().includes(q) ||
          (application.licenseNumber ?? "").toLowerCase().includes(q)
        return matchesStatus && matchesSearch
      }),
    [applicationFilter, applications, q, townFilter],
  )

  const beginReview = (
    application: DriverApplication,
    status: "approved" | "rejected" | "revoked",
    opener: HTMLElement,
  ) => {
    returnFocusRef.current = opener
    setApproval({ target: application, status })
  }

  const beginClassEdit = (driver: FleetDriver) => {
    setClassChoice(driver.serviceClass)
    setClassEdit({
      userId: driver.userId,
      name: driver.fullName ?? "Driver",
      current: driver.serviceClass,
    })
  }

  const showApplications = (filter: ApplicationFilter) => {
    setApplicationFilter(filter)
    setActiveTab("applications")
  }

  const fleetColumns = provincial ? 8 : 7

  const beginMunicipalityEdit = (
    target: { userId: string; fullName?: string | null; municipality?: string | null },
    opener: HTMLElement,
  ) => {
    returnFocusRef.current = opener
    setMunicipalityEdit({
      userId: target.userId,
      name: target.fullName ?? "Driver",
      current: target.municipality ?? null,
    })
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Drivers"
        icon={navIcon("/drivers")}
        description={
          provincial
            ? "Review applications and monitor approved drivers from one place."
            : `Review applications and approved drivers registered in ${user?.municipality ?? "your municipality"}.`
        }
        meta={[
          provincial ? null : `${user?.municipality ?? "Your municipality"} only`,
          "Driver list refreshes every 15 s",
          "Times are Manila time",
        ]}
        actions={
          provincial ? (
            <Select
              value={municipalityFilter}
              onValueChange={(value) => setMunicipalityFilter(value as MunicipalityFilter)}
            >
              <SelectTrigger className="w-full sm:w-52" aria-label="Filter by municipality">
                <MapPinned className="mr-2 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All municipalities</SelectItem>
                {MUNICIPALITY_OPTIONS.map((m) => (
                  <SelectItem key={m} value={m}>
                    {m}
                  </SelectItem>
                ))}
                <SelectItem value="none">No municipality yet</SelectItem>
              </SelectContent>
            </Select>
          ) : undefined
        }
      />

      {activeTab === "fleet" && counts.pending > 0 && (
        <div className="flex flex-col gap-3 rounded-xl border border-warning/30 bg-warning/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-start gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-warning/15 text-warning" aria-hidden="true">
              <Clock3 className="h-5 w-5" />
            </span>
            <div>
              <p className="font-semibold">
                {counts.pending} driver application{counts.pending === 1 ? " is" : "s are"} waiting for review
              </p>
              <p className="text-sm text-muted-foreground">
                Applicants cannot take trips until they are approved.
              </p>
            </div>
          </div>
          <Button className="gap-2 self-start sm:self-auto" onClick={() => showApplications("pending")}>
            Review applications
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      )}

      {activeTab === "fleet" && applicationState === "failed" && (
        <ErrorState
          compact
          title="It is not known who is waiting for approval"
          message="The driver applications could not be loaded. The page keeps trying."
          onRetry={() => applicationList.refetch()}
          retrying={applicationList.isFetching}
        />
      )}

      <Tabs value={activeTab} onValueChange={setActiveTab} className="space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <TabsList className="grid h-auto w-full grid-cols-2 sm:w-auto">
            <TabsTrigger value="fleet" className="gap-2">
              <UserRoundCheck className="h-4 w-4" aria-hidden="true" />
              Approved drivers
              {fleet.data && (
                <span className="rounded-full bg-muted px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-muted-foreground">
                  {townDriverCount}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="applications" className="gap-2">
              <ClipboardCheck className="h-4 w-4" aria-hidden="true" />
              Applications
              <CountBadge
                count={counts.pending}
                tone="warning"
                label={(text) => `${text} pending review`}
              />
            </TabsTrigger>
          </TabsList>
          <SearchInput
            label={activeTab === "fleet" ? "Search drivers" : "Search applications"}
            placeholder={
              activeTab === "fleet"
                ? "Name, phone, plate or vehicle…"
                : "Name, email, phone, plate or licence…"
            }
            value={search}
            onValueChange={setSearch}
            className="lg:w-80"
          />
        </div>

        <TabsContent value="fleet" className="mt-0">
          <SectionCard
            title="Approved driver fleet"
            description={
              <>
                Only approved accounts are shown here.{" "}
                {canOpenPath(user?.role, "/fleet") && (
                  <Link href="/fleet" className="font-medium text-primary-strong underline-offset-2 hover:underline">
                    View on map
                  </Link>
                )}
              </>
            }
            flush
            footer={
              drivers.length > 0
                ? q
                  ? `${filteredDrivers.length} of ${townDriverCount} drivers match the search.`
                  : `${townDriverCount} approved driver${townDriverCount === 1 ? "" : "s"}.`
                : undefined
            }
          >
            <NotUpToDate query={fleet} className="m-4" />
            <Table className={provincial ? "min-w-[980px]" : "min-w-[880px]"}>
              <TableHeader className="bg-surface-sunken">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className="sticky left-0 z-10 bg-surface-sunken">Driver</TableHead>
                  <TableHead scope="col">Vehicle</TableHead>
                  {provincial && <TableHead scope="col">Municipality</TableHead>}
                  <TableHead scope="col" className="text-right">Rating</TableHead>
                  <TableHead scope="col" className="text-right">Trips</TableHead>
                  <TableHead scope="col">Status</TableHead>
                  <TableHead scope="col">Last seen</TableHead>
                  <TableHead scope="col" className="text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {fleetState === "loading" ? (
                  <TableSkeletonRows columns={fleetColumns} rows={4} label="Loading approved drivers" />
                ) : fleetState === "failed" ? (
                  <TableStateRow colSpan={fleetColumns}>
                    <ErrorState
                      className="m-4"
                      title="The approved drivers could not be loaded"
                      message="An empty list here does not mean that there are no drivers. Check your connection and try again."
                      onRetry={() => fleet.refetch()}
                      retrying={fleet.isFetching}
                    />
                  </TableStateRow>
                ) : filteredDrivers.length === 0 ? (
                  <TableStateRow colSpan={fleetColumns}>
                    <EmptyState
                      compact
                      icon={UserRoundCheck}
                      title={drivers.length === 0 ? "No approved drivers yet" : "No drivers match"}
                      description={
                        drivers.length === 0
                          ? "Approved applicants appear here."
                          : "Try another search term or municipality."
                      }
                      action={
                        q ? (
                          <Button variant="outline" size="sm" onClick={() => setSearch("")}>
                            Clear search
                          </Button>
                        ) : undefined
                      }
                    />
                  </TableStateRow>
                ) : (
                  filteredDrivers.map((driver) => {
                    const name = driver.fullName ?? "Driver"
                    return (
                      <TableRow key={driver.userId} className="group">
                        <TableCell className={STICKY_FIRST_CELL}>
                          <div className="flex items-center gap-3">
                            <Avatar className="h-8 w-8">
                              <AvatarFallback className="text-xs">{initials(driver.fullName)}</AvatarFallback>
                            </Avatar>
                            <div className="min-w-0">
                              <Link
                                href={driverDetailPath(driver.userId)}
                                className="font-medium underline-offset-2 hover:underline"
                              >
                                {name}
                              </Link>
                              <div className="text-xs text-muted-foreground">
                                {driver.phone ?? "No phone"}
                              </div>
                            </div>
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <VehicleIcon
                              kind={vehicleKind(driver.serviceClass, driver.vehicleType)}
                              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                            />
                            <span className="capitalize">{driver.vehicleType}</span>
                            <ToneBadge tone="neutral">
                              {SERVICE_CLASS_LABEL[driver.serviceClass] ?? driver.serviceClass}
                            </ToneBadge>
                          </div>
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            <span className="font-mono">{driver.plateNumber ?? "No plate"}</span>
                            <span aria-hidden="true"> · </span>
                            <span className="sr-only">, </span>
                            <span className="tabular-nums">
                              {driver.capacity} seat{driver.capacity === 1 ? "" : "s"}
                            </span>
                          </div>
                        </TableCell>
                        {provincial && (
                          <TableCell>
                            {driver.municipality ?? <span className="text-muted-foreground">Not set</span>}
                          </TableCell>
                        )}
                        <TableCell className="text-right tabular-nums">
                          <span className="inline-flex items-center gap-1">
                            <Star className="h-3.5 w-3.5 fill-accent text-accent-strong" aria-hidden="true" />
                            <span className="sr-only">{ratingText(driver.rating).spoken}</span>
                            <span aria-hidden="true">{ratingText(driver.rating).text}</span>
                          </span>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">{driver.totalTrips}</TableCell>
                        <TableCell>
                          <StatusBadge domain="fleetDriver" status={driver.status} dot />
                          {driver.activeTrip && (
                            <div className="mt-1 text-xs tabular-nums text-muted-foreground">
                              Trip #{driver.activeTrip.id}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <span className="inline-flex items-center gap-1 whitespace-nowrap text-sm text-muted-foreground">
                            <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
                            {formatLastSeen(driver.lastSeenSecondsAgo, fleetAge)}
                          </span>
                          <div className="mt-1 text-[11px] text-muted-foreground">
                            {positionSourceText(driver.locationSource)}
                          </div>
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-end gap-2">
                            <Button asChild size="sm" variant="outline">
                              <Link href={driverDetailPath(driver.userId)} aria-label={`Details for ${name}`}>
                                Details
                              </Link>
                            </Button>
                            {provincial && (
                              <FleetRowMenu
                                name={name}
                                onCancellations={() => setCancelView({ userId: driver.userId, name })}
                                onMunicipality={(opener) => beginMunicipalityEdit(driver, opener)}
                                onClass={() => beginClassEdit(driver)}
                              />
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })
                )}
              </TableBody>
            </Table>
          </SectionCard>
        </TabsContent>

        <TabsContent value="applications" className="mt-0 space-y-4">
          <StatGrid columns={4}>
            <StatCard
              label="Pending review"
              value={countOf("pending")}
              icon={Clock3}
              tone={countTone(counts.pending, "warning")}
              loading={applicationState === "loading"}
              hint={applicationState === "failed" ? NOT_LOADED : "Show pending"}
              onClick={() => setApplicationFilter("pending")}
              active={applicationFilter === "pending"}
            />
            <StatCard
              label="Approved"
              value={countOf("approved")}
              icon={ShieldCheck}
              tone={countTone(counts.approved, "success")}
              loading={applicationState === "loading"}
              hint={applicationState === "failed" ? NOT_LOADED : "Show approved"}
              onClick={() => setApplicationFilter("approved")}
              active={applicationFilter === "approved"}
            />
            <StatCard
              label="Rejected"
              value={countOf("rejected")}
              icon={X}
              loading={applicationState === "loading"}
              hint={applicationState === "failed" ? NOT_LOADED : "Show rejected"}
              onClick={() => setApplicationFilter("rejected")}
              active={applicationFilter === "rejected"}
            />
            <StatCard
              label="Access revoked"
              value={countOf("revoked")}
              icon={Ban}
              loading={applicationState === "loading"}
              hint={applicationState === "failed" ? NOT_LOADED : "Show revoked"}
              onClick={() => setApplicationFilter("revoked")}
              active={applicationFilter === "revoked"}
            />
          </StatGrid>

          <SectionCard
            title="Application review"
            description="Verify licence and vehicle details before granting driver access."
            flush
            actions={
              <Select
                value={applicationFilter}
                onValueChange={(value) => setApplicationFilter(value as ApplicationFilter)}
              >
                <SelectTrigger className="w-full sm:w-48" aria-label="Filter by application status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">Pending review</SelectItem>
                  <SelectItem value="approved">Approved</SelectItem>
                  <SelectItem value="rejected">Rejected</SelectItem>
                  <SelectItem value="revoked">Access revoked</SelectItem>
                  <SelectItem value="all">All applications</SelectItem>
                </SelectContent>
              </Select>
            }
          >
            <NotUpToDate query={applicationList} className="m-4" />
            {applicationState === "loading" ? (
              <LoadingState label="Loading driver applications" rows={3} className="p-4" />
            ) : applicationState === "failed" ? (
              <ErrorState
                className="m-4"
                title="Driver applications could not be loaded"
                message="The counts above and this list stay empty until they load."
                onRetry={() => applicationList.refetch()}
                retrying={applicationList.isFetching}
              />
            ) : filteredApplications.length === 0 ? (
              <EmptyState
                icon={applications.length === 0 ? ClipboardCheck : ListX}
                title={applicationFilter === "pending" && !q ? "No applications waiting" : "No applications found"}
                description={
                  applications.length === 0
                    ? "New driver applications will appear here."
                    : "Try another status or search term."
                }
                action={
                  applications.length > 0 && (q || applicationFilter !== "all") ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setSearch("")
                        setApplicationFilter("all")
                      }}
                    >
                      Show all applications
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <>
                <ul className="grid gap-4 p-4 lg:hidden">
                  {filteredApplications.map((application) => (
                    <li key={application.userId} className="rounded-xl border bg-card p-4 shadow-sm">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-center gap-3">
                          <Avatar className="h-10 w-10">
                            <AvatarFallback>{initials(application.fullName)}</AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <p className="truncate font-semibold">{application.fullName ?? "Unnamed applicant"}</p>
                            <p className="truncate text-xs text-muted-foreground">{application.email}</p>
                          </div>
                        </div>
                        <StatusBadge domain="application" status={application.approvalStatus} className="shrink-0" />
                      </div>
                      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
                        <div>
                          <dt className="text-xs text-muted-foreground">Vehicle</dt>
                          <dd className="flex items-center gap-1.5 capitalize">
                            <VehicleIcon
                              kind={vehicleKind(application.serviceClass, application.vehicleType)}
                              className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                            />
                            <span>
                              {application.vehicleColor ? `${application.vehicleColor} ` : ""}
                              {application.vehicleType}
                            </span>
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Service</dt>
                          <dd>{serviceClassLabel(application.serviceClass)}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Seats</dt>
                          <dd className="tabular-nums">{application.capacity}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Plate number</dt>
                          <dd>{application.plateNumber ?? "Not provided"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Licence number</dt>
                          <dd>{application.licenseNumber ?? "Not provided"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Phone</dt>
                          <dd>{application.phone ?? "Not provided"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Municipality</dt>
                          <dd>{application.municipality ?? "Not set"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">Applied</dt>
                          <dd>{dateTime(application.createdAt)}</dd>
                        </div>
                      </dl>
                      {!application.isActive && (
                        <p className="mt-3 text-xs font-medium text-destructive-strong">
                          This account is inactive and cannot be approved.
                        </p>
                      )}
                      {application.reviewReason && (
                        <div className="mt-3 rounded-lg bg-surface-sunken p-3 text-sm">
                          <p className="text-xs font-medium text-muted-foreground">Decision reason</p>
                          <p className="mt-1">{application.reviewReason}</p>
                          {application.reviewedAt && (
                            <p className="mt-1 text-xs text-muted-foreground">Reviewed {dateTime(application.reviewedAt)}</p>
                          )}
                        </div>
                      )}
                      <div className="mt-4 flex flex-wrap gap-2 border-t pt-4">
                        <ReviewButtons application={application} onReview={beginReview} disabled={approval !== null} />
                        <Button asChild size="sm" variant="ghost">
                          <Link href={driverDetailPath(application.userId)}>Details</Link>
                        </Button>
                        {provincial && (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={(event) => beginMunicipalityEdit(application, event.currentTarget)}
                          >
                            Change municipality
                          </Button>
                        )}
                      </div>
                    </li>
                  ))}
                </ul>

                <div className="hidden lg:block">
                  <Table>
                    <TableHeader className="bg-surface-sunken">
                      <TableRow className="hover:bg-transparent">
                        <TableHead scope="col">Applicant</TableHead>
                        <TableHead scope="col">Vehicle</TableHead>
                        <TableHead scope="col">Licence / plate</TableHead>
                        {provincial && <TableHead scope="col">Municipality</TableHead>}
                        <TableHead scope="col">Applied</TableHead>
                        <TableHead scope="col">Status</TableHead>
                        <TableHead scope="col" className="text-right">
                          <span className="sr-only">Actions</span>
                        </TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {filteredApplications.map((application) => {
                        const name = application.fullName ?? "Unnamed applicant"
                        return (
                          <TableRow key={application.userId}>
                            <TableCell>
                              <div className="flex items-center gap-3">
                                <Avatar className="h-9 w-9">
                                  <AvatarFallback className="text-xs">{initials(application.fullName)}</AvatarFallback>
                                </Avatar>
                                <div className="min-w-0">
                                  <Link
                                    href={driverDetailPath(application.userId)}
                                    className="font-medium underline-offset-2 hover:underline"
                                  >
                                    {name}
                                  </Link>
                                  <p className="text-xs text-muted-foreground">{application.email}</p>
                                  <p className="text-xs text-muted-foreground">{application.phone ?? "No phone"}</p>
                                </div>
                              </div>
                            </TableCell>
                            <TableCell>
                              <p className="flex items-center gap-1.5 capitalize">
                                <VehicleIcon
                                  kind={vehicleKind(application.serviceClass, application.vehicleType)}
                                  className="h-3.5 w-3.5 shrink-0 text-muted-foreground"
                                />
                                <span>
                                  {application.vehicleColor ? `${application.vehicleColor} ` : ""}
                                  {application.vehicleType}
                                </span>
                              </p>
                              <p className="text-xs tabular-nums text-muted-foreground">{application.capacity} passenger seats</p>
                              <p className="text-xs text-muted-foreground">Service: {serviceClassLabel(application.serviceClass)}</p>
                            </TableCell>
                            <TableCell>
                              <p>{application.licenseNumber ?? "No licence"}</p>
                              <p className="text-xs text-muted-foreground">Plate: {application.plateNumber ?? "Not provided"}</p>
                            </TableCell>
                            {provincial && (
                              <TableCell>
                                {application.municipality ?? <span className="text-muted-foreground">Not set</span>}
                              </TableCell>
                            )}
                            <TableCell className="whitespace-nowrap text-sm text-muted-foreground">
                              {dateTime(application.createdAt)}
                            </TableCell>
                            <TableCell>
                              <StatusBadge domain="application" status={application.approvalStatus} />
                              {!application.isActive && (
                                <p className="mt-1 text-xs font-medium text-destructive-strong">Inactive account</p>
                              )}
                              {application.reviewReason && (
                                <p className="mt-1 max-w-56 text-xs text-muted-foreground" title={application.reviewReason}>
                                  Reason: {application.reviewReason}
                                </p>
                              )}
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap items-center justify-end gap-2">
                                <ReviewButtons application={application} onReview={beginReview} disabled={approval !== null} />
                                <Button asChild size="sm" variant="ghost">
                                  <Link href={driverDetailPath(application.userId)} aria-label={`Details for ${name}`}>
                                    Details
                                  </Link>
                                </Button>
                                {provincial && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={(event) => beginMunicipalityEdit(application, event.currentTarget)}
                                    aria-label={`Change municipality of ${name}`}
                                  >
                                    Change municipality
                                  </Button>
                                )}
                              </div>
                            </TableCell>
                          </TableRow>
                        )
                      })}
                    </TableBody>
                  </Table>
                </div>
              </>
            )}
          </SectionCard>
        </TabsContent>
      </Tabs>

      <Dialog
        open={classEdit !== null}
        onOpenChange={(open) => {
          // The answer closes this window: it must not be the one of another driver by then.
          if (!open && !classMutation.isPending) setClassEdit(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change service class</DialogTitle>
            <DialogDescription>
              Choose which service {classEdit?.name ?? "this driver"} works. This is blocked while
              the driver has an active trip.
            </DialogDescription>
          </DialogHeader>
          <Select
            value={classChoice}
            onValueChange={(value) => setClassChoice(value as DriverServiceClass)}
          >
            <SelectTrigger aria-label="Service class">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SERVICE_CLASS_OPTIONS.map((option) => (
                <SelectItem key={option} value={option}>
                  <span className="inline-flex items-center gap-2">
                    <VehicleIcon kind={vehicleKind(option)} className="h-4 w-4 shrink-0" />
                    {SERVICE_CLASS_LABEL[option]}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {classEdit && (
            <ul role="status" className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              {classChangeWarnings(classEdit.current, classChoice, classEdit.name).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setClassEdit(null)} disabled={classMutation.isPending}>
              Cancel
            </Button>
            <Button
              disabled={
                classMutation.isPending || !classEdit || classChoice === classEdit.current
              }
              aria-busy={classMutation.isPending || undefined}
              onClick={() =>
                classEdit &&
                classMutation.mutate({ id: classEdit.userId, data: { serviceClass: classChoice } })
              }
            >
              {classMutation.isPending ? "Saving…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <CancellationsDialog
        open={cancelView !== null}
        onOpenChange={(open) => {
          if (!open) setCancelView(null)
        }}
        title={cancelView ? `${cancelView.name}: cancellations` : "Cancellations"}
        subject={cancelView ? { driverId: cancelView.userId } : null}
      />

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
