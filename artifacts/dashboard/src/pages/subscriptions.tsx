import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { createSubscription, useListSubscriptions, useCreateSubscription, useListUsers } from "@workspace/api-client-react"
import { dateTime } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { readAgain } from "@/lib/change-loaded"
import { failedTitle, givesUp, isListFromBefore, maybeSaved, requestErrorText } from "@/lib/request-error"
import { cn } from "@/lib/utils"
import { useToast } from "@/hooks/use-toast"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@/components/ui/table"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command"
import { Check, ChevronsUpDown, CreditCard, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { PageHeader } from "@/components/page-header"
import { SectionCard } from "@/components/section-card"
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows, TableStateRow } from "@/components/query-state"
import { useReturnFocus } from "@/hooks/use-return-focus"
import { StatusBadge } from "@/components/status-badge"
import { NewButton } from "@/components/new-button"

const PAGE_SIZE = 50
const LIST_KEY = ["list-subscriptions", PAGE_SIZE, 0]
const USER_LIMIT = 100
const COLUMN_COUNT = 5

const formatPlanName = (plan: string) => {
  return plan.split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ')
}

export default function Subscriptions() {
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [selectedUserId, setSelectedUserId] = useState<string>("")
  const [selectedPlan, setSelectedPlan] = useState<string>("premium_monthly")
  const [isCreateOpen, setIsCreateOpen] = useState(false)
  /** `listFrom`: the answer got lost, so the plan may be there all the same; from when the list was. */
  const [problem, setProblem] = useState<{ title: string; message: string; listFrom?: number } | null>(null)
  const [userPickerOpen, setUserPickerOpen] = useState(false)
  const [userError, setUserError] = useState<string | null>(null)
  const { toast } = useToast()
  const queryClient = useQueryClient()

  const userList = useListUsers(
    { limit: USER_LIMIT, offset: 0 },
    { query: { queryKey: ["list-users", 100, 0] } }
  )

  const list = useListSubscriptions(
    { limit: PAGE_SIZE, offset: 0 },
    { query: { queryKey: LIST_KEY } }
  )

  const { isFetching, refetch } = list
  const state = loadState(list)

  const createMutation = useCreateSubscription({
    mutation: { mutationFn: givesUp(({ data }, options) => createSubscription(data, options)) },
  })

  const subs = list.data?.subscriptions ?? []
  const users = userList.data?.users ?? []
  const usersState = loadState(userList)
  const selectedUser = users.find((u) => u.id === selectedUserId) ?? null

  // Names come from the newest 100 accounts only; the others show a short code.
  const enrichedSubs = subs.map(s => {
    const user = users.find(u => u.id === s.userId)
    return { ...s, userName: user ? user.fullName || "No name" : null }
  })

  const filtered = statusFilter === "all" ? enrichedSubs : enrichedSubs.filter(s => s.status === statusFilter)

  const createReturnFocus = useReturnFocus()

  const openCreate = () => {
    setUserError(null)
    setProblem(null)
    setIsCreateOpen(true)
  }

  const handleCreate = () => {
    if (!selectedUserId) {
      setUserError("Select a user first.")
      return
    }
    setUserError(null)
    setProblem(null)

    createMutation.mutate({
      data: { userId: selectedUserId, plan: selectedPlan }
    }, {
      onSuccess: () => {
        setIsCreateOpen(false)
        setSelectedUserId("")
        readAgain(queryClient, { queryKey: LIST_KEY })
        toast({ title: "Subscription created", description: "The plan is now listed below." })
      },
      onError: (error) => {
        // In the window, where it stays: a second press ends the plan that is there and makes another one.
        const unsure = maybeSaved(error)
        setProblem({
          title: failedTitle(error, "Could not create subscription", "the plan was made"),
          message: unsure ? "Close this window and look in the list before you press again." : requestErrorText(error),
          listFrom: unsure ? (queryClient.getQueryState(LIST_KEY)?.dataUpdatedAt ?? 0) : undefined,
        })
        readAgain(queryClient, { queryKey: LIST_KEY })
      }
    })
  }

  const footer = !list.data
    ? null
    : statusFilter !== "all"
      ? `${filtered.length} of the latest ${subs.length} subscriptions match the status filter. The filter looks only at the subscriptions loaded here.`
      : subs.length >= PAGE_SIZE
        ? `Showing the latest ${PAGE_SIZE} subscriptions. Older ones are not listed here.`
        : `Showing ${subs.length} ${subs.length === 1 ? "subscription" : "subscriptions"}.`

  const waits = isListFromBefore(problem?.listFrom, list)

  return (
    <div className="space-y-6">
      <PageHeader
        title="Subscriptions"
        icon={CreditCard}
        description="Manage passenger and driver recurring plans."
        meta={[`Latest ${PAGE_SIZE} subscriptions`]}
        actions={
          <NewButton
            waits={waits}
            onClick={(event) => {
              createReturnFocus.remember(event.currentTarget)
              openCreate()
            }}
          >
            New subscription
          </NewButton>
        }
      />

      <Dialog open={isCreateOpen} onOpenChange={(open) => !createMutation.isPending && setIsCreateOpen(open)}>
        <DialogContent onCloseAutoFocus={createReturnFocus.onCloseAutoFocus}>
          <DialogHeader>
            <DialogTitle>New subscription</DialogTitle>
            <DialogDescription>
              Assign a new subscription plan to a user.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-2">
              <Label htmlFor="user">User</Label>
              <Popover open={userPickerOpen} onOpenChange={setUserPickerOpen}>
                <PopoverTrigger asChild>
                  <Button
                    id="user"
                    type="button"
                    variant="outline"
                    role="combobox"
                    aria-expanded={userPickerOpen}
                    aria-invalid={userError ? true : undefined}
                    aria-describedby={userError ? "user-error user-help" : "user-help"}
                    className={cn("w-full justify-between font-normal", !selectedUser && "text-muted-foreground")}
                  >
                    <span className="truncate">
                      {selectedUser
                        ? [selectedUser.fullName, selectedUser.email].filter(Boolean).join(" · ")
                        : usersState === "loading"
                          ? "Loading users…"
                          : "Search and select a user…"}
                    </span>
                    <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-60" aria-hidden="true" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                  <Command>
                    <CommandInput placeholder="Name or email…" />
                    <CommandList>
                      <CommandEmpty>
                        {usersState === "loading"
                          ? "Loading users…"
                          : usersState === "failed"
                            ? "The users could not be loaded. The page keeps trying."
                            : "No user matches."}
                      </CommandEmpty>
                      <CommandGroup>
                        {users.map(u => (
                          <CommandItem
                            key={u.id}
                            value={`${u.fullName ?? ""} ${u.email} ${u.id}`}
                            onSelect={() => {
                              setSelectedUserId(u.id)
                              setUserError(null)
                              setUserPickerOpen(false)
                            }}
                          >
                            <Check
                              className={cn("mr-2 h-4 w-4", u.id === selectedUserId ? "opacity-100" : "opacity-0")}
                              aria-hidden="true"
                            />
                            <span className="min-w-0 flex-1 truncate">
                              {u.fullName ?? u.email}
                              {u.fullName && <span className="ml-1.5 text-xs text-muted-foreground">{u.email}</span>}
                            </span>
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
              <p id="user-help" className="text-xs text-muted-foreground">
                Lists the newest {USER_LIMIT} accounts.
              </p>
              {userError && (
                <p id="user-error" className="text-xs font-medium text-destructive-strong">{userError}</p>
              )}
            </div>
            <div className="grid gap-2">
              <Label htmlFor="plan">Plan</Label>
              <Select value={selectedPlan} onValueChange={setSelectedPlan}>
                <SelectTrigger id="plan">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="basic_weekly">Basic Weekly</SelectItem>
                  <SelectItem value="premium_monthly">Premium Monthly</SelectItem>
                  <SelectItem value="premium_yearly">Premium Yearly</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {problem && <ErrorState compact title={problem.title} message={problem.message} />}
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsCreateOpen(false)} disabled={createMutation.isPending}>Cancel</Button>
            {/* After a lost answer nobody presses again before the look in the list. */}
            <Button onClick={handleCreate} disabled={createMutation.isPending || problem?.listFrom !== undefined}>
              {createMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
              {createMutation.isPending ? "Creating…" : "Create subscription"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {usersState === "failed" && state !== "failed" && (
        <ErrorState
          compact
          title="User names could not be loaded"
          message="The subscriptions below show a short code until the names are here."
          onRetry={() => userList.refetch()}
          retrying={userList.isFetching}
        />
      )}

      <SectionCard
        title="All subscriptions"
        flush
        footer={footer}
        actions={
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger aria-label="Subscription status" className="w-full sm:w-[180px]">
              <SelectValue placeholder="Filter by status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="active">Active</SelectItem>
              <SelectItem value="expired">Expired</SelectItem>
              <SelectItem value="cancelled">Cancelled</SelectItem>
            </SelectContent>
          </Select>
        }
      >
        <NotUpToDate query={list} className="m-4" />
        <Table className="min-w-[640px]">
          <TableHeader className="bg-surface-sunken">
            <TableRow className="hover:bg-transparent">
              <TableHead scope="col">User</TableHead>
              <TableHead scope="col">Plan</TableHead>
              <TableHead scope="col">Status</TableHead>
              <TableHead scope="col">Starts</TableHead>
              <TableHead scope="col">Expires</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {state === "loading" ? (
              <TableSkeletonRows columns={COLUMN_COUNT} rows={3} label="Loading subscriptions" />
            ) : state === "failed" ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <ErrorState
                  className="m-4"
                  title="Subscriptions could not be loaded"
                  message="An empty list here does not mean that there are no subscriptions. Check your connection and try again."
                  onRetry={() => refetch()}
                  retrying={isFetching}
                />
              </TableStateRow>
            ) : filtered.length === 0 ? (
              <TableStateRow colSpan={COLUMN_COUNT}>
                <EmptyState
                  compact
                  icon={CreditCard}
                  title={statusFilter === "all" ? "No subscriptions yet" : "No subscriptions with this status"}
                  description={statusFilter === "all" ? "Use New subscription to assign a plan to a user." : "Choose All statuses to see every loaded subscription."}
                  action={
                    statusFilter !== "all" ? (
                      <Button variant="outline" size="sm" onClick={() => setStatusFilter("all")}>
                        Show all statuses
                      </Button>
                    ) : undefined
                  }
                />
              </TableStateRow>
            ) : (
              filtered.map((sub) => (
                <TableRow key={sub.id}>
                  <TableCell>
                    {sub.userName ? (
                      <div className="font-semibold">{sub.userName}</div>
                    ) : (
                      <div className="text-muted-foreground">
                        {userList.data ? `Not among the newest ${USER_LIMIT} accounts` : "Name not loaded"}
                      </div>
                    )}
                    <div className="text-xs text-muted-foreground">Code <span className="font-mono">{sub.userId.substring(0, 8)}</span></div>
                  </TableCell>
                  <TableCell>
                    <div className="text-sm font-medium">{formatPlanName(sub.plan)}</div>
                  </TableCell>
                  <TableCell>
                    <StatusBadge domain="subscription" status={sub.status} />
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">
                    {dateTime(sub.startsAt)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">
                    {dateTime(sub.expiresAt)}
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </SectionCard>
    </div>
  )
}
