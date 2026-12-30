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
import { PageHeader } from "@/components/page-header"
import { navIcon } from "@/components/nav-icons"
import { SectionCard } from "@/components/section-card"
import { SearchInput } from "@/components/search-input"
import { Initials } from "@/components/initials"
import { NewDrivers } from "@/components/new-drivers"
import { StatusBadge, ToneBadge } from "@/components/status-badge"
import { DRIVER_LISTS, PEOPLE, PeopleTabs } from "@/components/people-tabs"
import { WaitsBox, useWaiting } from "@/components/waits-box"
import { EmptyState, ErrorState, LoadingState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { positionSourceText, ratingText } from "@/lib/fleet-display"
import { SERVICE_CLASS_LABEL, classChangeWarnings } from "@/lib/service-class"
import { vehicleKind } from "@/lib/vehicle-icon"
import { VehicleIcon } from "@/components/vehicle-icon"
import { useAddressChoices } from "@/hooks/use-address-choices"
import { useListState } from "@/hooks/use-list-state"
import { useToast } from "@/hooks/use-toast"
import { CancellationsDialog } from "@/components/cancellation-card"
import {
  DriverApprovalDialog,
  WAITING_FOR_YES,
  type ApprovalRequest,
} from "@/components/driver-approval-dialog"
import { DriverMunicipalityDialog, type MunicipalityTarget } from "@/components/driver-municipality-dialog"
import { loadState } from "@/lib/load-state"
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
import { useServerNow } from "@/lib/waits-query"
import type { MenuNumber } from "@/lib/what-waits"
import {
  Pencil,
  ClipboardCheck,
  ListX,
  MapPin,
  MapPinned,
  MoreHorizontal,
  Star,
  UserRoundCheck,
} from "lucide-react"
import { Link } from "wouter"
import { STICKY_FIRST_CELL } from "@/components/table-styles"

const SERVICE_CLASS_OPTIONS: DriverServiceClass[] = ["ejeep", "ctrike", "etrike"]

/** What the address can say, as in "/drivers?tab=applications&status=approved". */
const CHOICES = { tab: DRIVER_LISTS, status: ["pending", "approved", "rejected", "revoked", "all"] } as const
type ApplicationFilter = (typeof CHOICES.status)[number]

const SEARCH_ID = "driver-search"
const TOWN_FILTER_ID = "driver-town-filter"
const STATUS_FILTER_ID = "driver-status-filter"
/** For a button that goes when it is pressed. */
const focusOn = (id: string) => document.getElementById(id)?.focus()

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
        <Button
          ref={triggerRef}
          size="sm"
          variant="outline"
          className="h-11 min-w-11 px-2 sm:h-9 sm:min-w-0"
          aria-label={`More actions for ${name}`}
        >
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
  const [{ tab, status: applicationFilter }, choose] = useAddressChoices(CHOICES)
  const [search, setSearch] = useState("")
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
  // Counted on the client so the box follows the Municipality filter (the
  // server's `counts` are over the same unpaginated list).
  const { pending } = useMemo(() => countApplications(applications, townFilter), [applications, townFilter])
  /** In every town, as the number at the tab and in the menu counts them. */
  const { pending: pendingAnywhere } = useMemo(() => countApplications(applications, "all"), [applications])
  const fromTown =
    townFilter === "all" ? "" : townFilter === "none" ? " without a municipality" : ` from ${townFilter}`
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

  const filteredApplications = useMemo(() => {
    const found = applications.filter((application) => {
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
    })
    // They come with the newest first. Who waits is asked for in the order of waiting.
    return applicationFilter === "pending"
      ? found.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
      : found
  }, [applicationFilter, applications, q, townFilter])
  const showsAllWaiting = applicationFilter === "pending" && !q

  const applicationState = useListState(applicationList, {
    part: "applications",
    counted: pendingAnywhere,
    shown: filteredApplications.length,
  })
  const now = useServerNow()

  // Counted in the list of this page: the link in the yellow box shows exactly
  // these. Until the list can be read, the menu knows how many they are.
  const inMenu = useWaiting("/drivers")
  const one = pending === 1
  const inList: MenuNumber = {
    count: pending,
    tone: "warning",
    label: `${pending} new ${one ? "driver" : "drivers"}${fromTown} ${one ? "waits" : "wait"} for your yes`,
  }
  const waiting = pending > 0 ? inList : applicationState !== "ready" && townFilter === "all" ? inMenu : null
  /** The number at the tab counts them too, but the chosen town hides them. */
  const hiddenByTown = showsAllWaiting ? pendingAnywhere - pending : 0

  const beginReview = (
    application: DriverApplication,
    status: "approved" | "rejected" | "revoked",
    opener: HTMLElement,
  ) => {
    returnFocusRef.current = opener
    setApproval({ target: application, status, papers: application })
  }

  const beginClassEdit = (driver: FleetDriver) => {
    setClassChoice(driver.serviceClass)
    setClassEdit({
      userId: driver.userId,
      name: driver.fullName ?? "Driver",
      current: driver.serviceClass,
    })
  }

  const showAll = () => {
    choose({ status: "all" })
    focusOn(STATUS_FILTER_ID)
  }
  const showAllTowns = () => {
    setMunicipalityFilter("all")
    focusOn(TOWN_FILTER_ID)
  }
  const clearSearch = () => {
    setSearch("")
    focusOn(SEARCH_ID)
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
        title={provincial ? "People" : "Drivers"}
        icon={navIcon("/drivers")}
        tabs={<PeopleTabs />}
        actions={
          provincial ? (
            <Select
              value={municipalityFilter}
              onValueChange={(value) => setMunicipalityFilter(value as MunicipalityFilter)}
            >
              <SelectTrigger
                id={TOWN_FILTER_ID}
                className="h-11 w-full sm:h-10 sm:w-52 [&>span]:mr-auto"
                aria-label="Filter by municipality"
              >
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

      {tab === "fleet" ? (
        <>
          {waiting && (
            // A typed name would hide some of those that the box counts. The
            // link has stopped the event when it opens them here, and not in a new window.
            <div onClick={(event) => event.defaultPrevented && setSearch("")}>
              <WaitsBox
                waiting={waiting}
                detail="They can't take rides until you say yes."
                href={PEOPLE.newDrivers.href}
                action="Check"
              />
            </div>
          )}

          {applicationState === "failed" && (
            <ErrorState
              compact
              title="It is not known who is waiting for approval"
              message="The driver applications could not be loaded. The page keeps trying."
              onRetry={() => applicationList.refetch()}
              retrying={applicationList.isFetching}
            />
          )}

          <SectionCard
            title="Approved drivers"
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
            actions={
              <SearchInput
                id={SEARCH_ID}
                label="Search drivers"
                placeholder="Name, phone, plate or vehicle…"
                value={search}
                onValueChange={setSearch}
                className="sm:w-80"
                inputClassName="h-11 sm:h-10"
              />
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
                          : "Try another search term or municipality. A driver whose access was revoked stands under New drivers."
                      }
                      action={
                        q ? (
                          <Button variant="outline" size="sm" className="h-11 sm:h-9" onClick={clearSearch}>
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
                            <Initials name={driver.fullName} />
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
                            <Button asChild size="sm" variant="outline" className="h-11 sm:h-9">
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
        </>
      ) : (
        <SectionCard
          title="New drivers"
          description={
            applicationFilter === "pending" &&
            filteredApplications.length > 0 &&
            "Who has waited longest stands first."
          }
          flush
          actions={
            <>
              <SearchInput
                id={SEARCH_ID}
                label="Search new drivers"
                placeholder="Name or plate"
                value={search}
                onValueChange={setSearch}
                className="sm:w-48"
                inputClassName="h-11 sm:h-10"
              />
              <Select
                value={applicationFilter}
                onValueChange={(value) => choose({ status: value as ApplicationFilter })}
              >
                <SelectTrigger
                  id={STATUS_FILTER_ID}
                  className="h-11 w-full sm:h-10 sm:w-52"
                  aria-label="Filter by application status"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="pending">{WAITING_FOR_YES}</SelectItem>
                  <SelectItem value="approved">Approved</SelectItem>
                  <SelectItem value="rejected">Rejected</SelectItem>
                  <SelectItem value="revoked">Access revoked</SelectItem>
                  <SelectItem value="all">All applications</SelectItem>
                </SelectContent>
              </Select>
            </>
          }
        >
          {applicationState !== "failed" && <NotUpToDate query={applicationList} className="m-4" />}
          {applicationState === "loading" ? (
            <LoadingState label="Loading driver applications" rows={3} className="p-4" />
          ) : applicationState === "failed" ? (
            <ErrorState
              className="m-4"
              title="Driver applications could not be loaded"
              message="The page keeps trying."
              onRetry={() => applicationList.refetch()}
              retrying={applicationList.isFetching}
            />
          ) : filteredApplications.length === 0 ? (
            <EmptyState
              icon={applications.length === 0 ? ClipboardCheck : ListX}
              title={showsAllWaiting ? `Nobody${fromTown} waits for your yes` : "No applications found"}
              description={
                hiddenByTown > 0
                  ? `${hiddenByTown} ${hiddenByTown === 1 ? "other waits" : "others wait"} for your yes.`
                  : applications.length === 0
                    ? "New driver applications will appear here."
                    : showsAllWaiting
                      ? "Somebody may have checked them a moment ago."
                      : `Try another status${provincial ? ", search term or municipality" : " or search term"}.`
              }
              action={
                applications.length > 0 && (q || applicationFilter !== "all") ? (
                  <Button
                    variant="outline"
                    size="sm"
                    className="h-11 sm:h-9"
                    onClick={hiddenByTown > 0 ? showAllTowns : applicationFilter === "all" ? clearSearch : showAll}
                  >
                    {hiddenByTown > 0
                      ? "Show all municipalities"
                      : applicationFilter === "all"
                        ? "Clear search"
                        : q
                          ? "Search all applications"
                          : "Show all applications"}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <NewDrivers
              applications={filteredApplications}
              now={now}
              disabled={approval !== null}
              onDecide={beginReview}
              onTown={provincial ? beginMunicipalityEdit : undefined}
            />
          )}
        </SectionCard>
      )}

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
