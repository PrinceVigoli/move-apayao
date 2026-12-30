import React, { useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  createAdmin as postCreateAdmin,
  limited,
  useListUsers,
  type ListUsersResponse,
  type ListUsersRole,
} from "@workspace/api-client-react"
import { useAuth } from "@/lib/auth-context"
import {
  CREATABLE_ADMIN_ROLES,
  MUNICIPALITY_OPTIONS,
  canCreateAdmins,
  validateCreateAdmin,
  type CreatableAdminRole,
  type CreateAdminForm,
} from "@/lib/create-admin"
import { day } from "@/lib/dates"
import { loadState } from "@/lib/load-state"
import { canSwitchAccount, switchedOffLabel } from "@/lib/office-accounts"
import { GIVE_UP_MS, maybeSaved, requestErrorText } from "@/lib/request-error"
import { useToast } from "@/hooks/use-toast"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { CancellationsDialog } from "@/components/cancellation-card"
import { OfficeAccountSwitch } from "@/components/office-account-switch"
import { WellnessAccessToggle } from "@/components/wellness-access-toggle"
import { canManageWellness } from "@/lib/admin-access"
import { changeLoaded } from "@/lib/change-loaded"
import { 
  Table, 
  TableBody, 
  TableCell, 
  TableHead, 
  TableHeader, 
  TableRow 
} from "@/components/ui/table"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Check, Copy, ShieldAlert, UserCircle, UserPlus, Users as UsersIcon } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"
import { PageHeader } from "@/components/page-header"
import { PeopleTabs } from "@/components/people-tabs"
import { SectionCard } from "@/components/section-card"
import { SearchInput } from "@/components/search-input"
import { EmptyState, ErrorState, NotUpToDate, TableSkeletonRows } from "@/components/query-state"
import { useReturnFocus } from "@/hooks/use-return-focus"
import { StatusBadge, ToneBadge } from "@/components/status-badge"

const USER_LIMIT = 100
/** Every list of accounts begins with this: the one of all roles and the one of each role. */
const USERS_KEY = ["list-users"]

/** A shortened user id with a copy button; the full id stays in the title and the clipboard. */
function CopyableId({ id, name }: { id: string; name: string }) {
  const [copied, setCopied] = useState(false)
  const canCopy = typeof navigator !== "undefined" && Boolean(navigator.clipboard)
  return (
    <span className="inline-flex items-center justify-end gap-1">
      <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground" title={id}>
        {id.substring(0, 8)}…
      </span>
      {canCopy && (
        <button
          type="button"
          onClick={() => {
            void navigator.clipboard.writeText(id).then(
              () => {
                setCopied(true)
                window.setTimeout(() => setCopied(false), 1500)
              },
              () => undefined,
            )
          }}
          aria-label={copied ? `User ID of ${name} copied` : `Copy user ID of ${name}`}
          title="Copy full user ID"
          className="inline-flex h-11 w-11 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-7 md:w-7"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-success" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
        </button>
      )}
    </span>
  )
}

export default function Users() {
  const { user: currentUser } = useAuth()
  const { toast } = useToast()
  const [addOpen, setAddOpen] = useState(false)
  const [fullName, setFullName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [role, setRole] = useState<CreatableAdminRole>("admin")
  const [municipality, setMunicipality] = useState("")
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const [createError, setCreateError] = useState("")
  const [errorField, setErrorField] = useState<keyof CreateAdminForm | null>(null)
  const [roleFilter, setRoleFilter] = useState<ListUsersRole | "all">("all")
  const [search, setSearch] = useState("")
  const [cancelView, setCancelView] = useState<{ id: string; name: string } | null>(null)

  // The server looks for the role: an old office account is not among the newest accounts of all kinds.
  const onlyRole = roleFilter === "all" ? undefined : roleFilter
  const list = useListUsers(
    { limit: USER_LIMIT, offset: 0, role: onlyRole },
    { query: { queryKey: [...USERS_KEY, USER_LIMIT, 0, ...(onlyRole ? [onlyRole] : [])] } }
  )
  const { data, isFetching, refetch } = list
  const state = loadState(list)
  const queryClient = useQueryClient()
  const readAgain = () => void queryClient.invalidateQueries({ queryKey: USERS_KEY })

  async function accountSwitched(id: string, isActive: boolean | null) {
    if (isActive !== null) {
      // The row changes with the answer. A list that was asked for before it must not put the old state back.
      await queryClient.cancelQueries({ queryKey: USERS_KEY })
      changeLoaded(queryClient, { queryKey: USERS_KEY }, (old: ListUsersResponse) => ({
        ...old,
        users: old.users.map((one) => (one.id === id ? { ...one, isActive } : one)),
      }))
    }
    readAgain()
  }

  const addReturnFocus = useReturnFocus()

  function changeAddOpen(open: boolean) {
    if (saving) return
    setAddOpen(open)
    setFullName("")
    setEmail("")
    setPassword("")
    setConfirmPassword("")
    setRole("admin")
    setMunicipality("")
    setCreateError("")
    setErrorField(null)
  }

  async function createAdmin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    // Single-flight: a double submit never creates two requests.
    if (savingRef.current) return
    setCreateError("")
    setErrorField(null)
    const checked = validateCreateAdmin({ fullName, email, password, confirmPassword, role, municipality })
    if (!checked.ok) {
      setCreateError(checked.error)
      setErrorField(checked.field)
      return
    }
    savingRef.current = true
    setSaving(true)
    try {
      const { user: created } = await limited((signal) => postCreateAdmin(checked.body, { signal }), GIVE_UP_MS)
      setAddOpen(false)
      setFullName("")
      setEmail("")
      setPassword("")
      setConfirmPassword("")
      setRole("admin")
      setMunicipality("")
      setRoleFilter(role)
      setSearch("")
      toast({
        title: created.role === "municipal_admin" ? "Municipal admin created" : "Admin created",
        description:
          created.role === "municipal_admin"
            ? `The new municipal admin can sign in and review drivers in ${created.municipality ?? "their municipality"} only.`
            : "The new admin can sign in to the dashboard. GIS Intelligence is restricted.",
      })
    } catch (error) {
      setCreateError(
        maybeSaved(error)
          ? "It is not sure that the account was made. Close this window and look for the email in the list before you press again."
          : requestErrorText(error),
      )
    } finally {
      savingRef.current = false
      setSaving(false)
      // Also after an answer that got lost: the account can be there.
      readAgain()
    }
  }

  const fieldError = (field: keyof CreateAdminForm) =>
    errorField === field ? { "aria-invalid": true, "aria-describedby": "admin-create-error" } : {}

  // Only a superadmin sees the "Wellness access" column (server: PATCH is superadmin-only).
  const showWellnessAccess = canManageWellness(currentUser?.role)
  const columnCount = showWellnessAccess ? 7 : 6
  const users = data?.users ?? []
  // Marked with the mouse, the dots behind a short ID come along.
  const words = search.trim().toLowerCase().replace(/(…|\.{3})$/, "")
  // Of the ID only the start, and at least the 8 characters that other pages
  // show: fewer would bring other people into a search for "Fe".
  const filtered = users.filter(
    (one) =>
      (words.length >= 8 && one.id.startsWith(words)) ||
      [one.fullName, one.email].some((text) => text?.toLowerCase().includes(words)),
  )

  const filtersActive = onlyRole !== undefined || words !== ""
  const clearFilters = () => {
    setRoleFilter("all")
    setSearch("")
  }
  const count = words
    ? `${filtered.length} of ${users.length} accounts match.`
    : `${users.length} ${users.length === 1 ? "account" : "accounts"}.`
  const olderMissing =
    users.length >= USER_LIMIT
      ? `Only the newest ${USER_LIMIT} accounts are in this list.${onlyRole ? "" : " Choose a role to find older ones."}`
      : undefined

  return (
    <div className="space-y-6">
      <PageHeader
        title="People"
        icon={UsersIcon}
        tabs={<PeopleTabs />}
        description="Everybody who has an account: passengers, drivers and the office."
        actions={
          canCreateAdmins(currentUser?.role) ? (
            <Button
              className="h-11 gap-2 md:h-10"
              onClick={(event) => {
                addReturnFocus.remember(event.currentTarget)
                changeAddOpen(true)
              }}
            >
              <UserPlus className="h-4 w-4" aria-hidden="true" />
              Add admin
            </Button>
          ) : undefined
        }
      />
        {canCreateAdmins(currentUser?.role) && (
          <Dialog open={addOpen} onOpenChange={changeAddOpen}>
            <DialogContent onCloseAutoFocus={addReturnFocus.onCloseAutoFocus}>
              <DialogHeader>
                <DialogTitle>Add admin</DialogTitle>
                <DialogDescription>
                  {role === "municipal_admin"
                    ? "A municipal admin works for one town only: its drivers, map, SOS and SOS history, files, places and phone numbers."
                    : "Create an admin for daily operations. This account cannot access GIS Intelligence or create other admins."}
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={createAdmin} className="space-y-4" noValidate>
                <div className="space-y-2">
                  <Label htmlFor="admin-name">Full name</Label>
                  <Input
                    id="admin-name"
                    value={fullName}
                    onChange={e => setFullName(e.target.value)}
                    required
                    maxLength={100}
                    disabled={saving}
                    autoComplete="off"
                    {...fieldError("fullName")}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="admin-email">Email</Label>
                  <Input
                    id="admin-email"
                    type="email"
                    value={email}
                    onChange={e => setEmail(e.target.value)}
                    required
                    maxLength={254}
                    disabled={saving}
                    autoComplete="off"
                    {...fieldError("email")}
                  />
                </div>
                <fieldset className="space-y-2" disabled={saving}>
                  <legend className="text-sm font-medium leading-none">Role</legend>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {CREATABLE_ADMIN_ROLES.map((option) => (
                      <label
                        key={option.value}
                        className="flex min-h-11 cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
                      >
                        <input
                          type="radio"
                          name="admin-role"
                          value={option.value}
                          checked={role === option.value}
                          onChange={() => {
                            setRole(option.value)
                            if (option.value === "admin") setMunicipality("")
                          }}
                          className="accent-primary"
                        />
                        {option.label}
                      </label>
                    ))}
                  </div>
                </fieldset>
                {role === "municipal_admin" && (
                  <div className="space-y-2">
                    <Label htmlFor="admin-municipality">Municipality</Label>
                    <Select value={municipality} onValueChange={setMunicipality} disabled={saving}>
                      <SelectTrigger id="admin-municipality" className="h-11 md:h-10" aria-required="true" {...fieldError("municipality")}>
                        <SelectValue placeholder="Choose a municipality" />
                      </SelectTrigger>
                      <SelectContent>
                        {MUNICIPALITY_OPTIONS.map((m) => (
                          <SelectItem key={m} value={m}>{m}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">Required. This can't be changed from the dashboard later.</p>
                  </div>
                )}
                <div className="space-y-2">
                  <Label htmlFor="admin-password">Password</Label>
                  <Input
                    id="admin-password"
                    type="password"
                    value={password}
                    onChange={e => setPassword(e.target.value)}
                    required
                    minLength={12}
                    maxLength={200}
                    disabled={saving}
                    autoComplete="new-password"
                    aria-invalid={errorField === "password" || undefined}
                    aria-describedby={errorField === "password" ? "admin-password-help admin-create-error" : "admin-password-help"}
                  />
                  <p id="admin-password-help" className="text-xs text-muted-foreground">
                    Use at least 12 characters. Share the login details privately with the new admin.
                  </p>
                </div>
                <div className="space-y-2">
                  <Label htmlFor="admin-confirm-password">Confirm password</Label>
                  <Input
                    id="admin-confirm-password"
                    type="password"
                    value={confirmPassword}
                    onChange={e => setConfirmPassword(e.target.value)}
                    required
                    minLength={12}
                    maxLength={200}
                    disabled={saving}
                    autoComplete="new-password"
                    {...fieldError("confirmPassword")}
                  />
                </div>
                {createError && (
                  <p
                    id="admin-create-error"
                    role="alert"
                    className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm font-medium text-destructive-strong"
                  >
                    {createError}
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" className="h-11 md:h-10" disabled={saving} onClick={() => changeAddOpen(false)}>
                    Cancel
                  </Button>
                  <Button type="submit" className="h-11 md:h-10" disabled={saving}>
                    {saving ? "Creating…" : "Create admin"}
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        )}

      <SectionCard
        title="Accounts"
        flush
        footer={data && <>{count} {olderMissing}</>}
        actions={
          <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
            <SearchInput
              label="Search by name, email or ID"
              placeholder="Name, email or ID…"
              value={search}
              onValueChange={setSearch}
            />
            <Select value={roleFilter} onValueChange={(value) => setRoleFilter(value as typeof roleFilter)}>
              <SelectTrigger aria-label="Role" className="h-11 w-full sm:w-[190px] md:h-10">
                <SelectValue placeholder="Filter by role" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All roles</SelectItem>
                <SelectItem value="passenger">Passengers</SelectItem>
                <SelectItem value="driver">Drivers</SelectItem>
                <SelectItem value="driver_applicant">Driver applicants</SelectItem>
                <SelectItem value="admin">Admins</SelectItem>
                <SelectItem value="municipal_admin">Municipal admins</SelectItem>
                {currentUser?.role === "superadmin" && <SelectItem value="superadmin">Superadmins</SelectItem>}
                {currentUser?.role === "superadmin" && <SelectItem value="developer">Developers</SelectItem>}
              </SelectContent>
            </Select>
          </div>
        }
      >
        <NotUpToDate query={list} className="m-4" />
        {/* These two stand outside of the table: it is wider than a phone, so they would be cut off in it. */}
        {state === "failed" ? (
          <ErrorState
            className="m-4"
            title="The accounts could not be loaded"
            message="This does not mean that there are none. The page keeps trying."
            onRetry={() => refetch()}
            retrying={isFetching}
          />
        ) : state !== "loading" && filtered.length === 0 ? (
          <EmptyState
            compact
            icon={UsersIcon}
            title={filtersActive ? "No account matches" : "No accounts yet"}
            description={olderMissing}
            action={
              filtersActive ? (
                <Button variant="outline" size="sm" className="h-11 md:h-9" onClick={clearFilters}>
                  Clear search and filter
                </Button>
              ) : undefined
            }
          />
        ) : (
          <Table className={showWellnessAccess ? "min-w-[1080px]" : "min-w-[860px]"}>
            <TableHeader className="bg-surface-sunken">
              <TableRow className="hover:bg-transparent">
                <TableHead scope="col">User</TableHead>
                <TableHead scope="col">Role</TableHead>
                <TableHead scope="col">Status</TableHead>
                <TableHead scope="col">Joined</TableHead>
                <TableHead scope="col" className="text-right">ID</TableHead>
                <TableHead scope="col" className="text-right">Cancellations</TableHead>
                {showWellnessAccess && <TableHead scope="col" className="text-right">Wellness access</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {state === "loading" ? (
                <TableSkeletonRows columns={columnCount} label="Loading the accounts" />
              ) : (
                filtered.map((user) => {
                  // The address the server gives to a deleted account.
                  const deleted = !user.isActive && user.email.endsWith("@deleted.invalid")
                  const displayName = deleted ? "Deleted account" : user.fullName || "Unnamed User"
                  return (
                    <TableRow key={user.id}>
                      <TableCell>
                        <div className="flex items-center gap-3">
                          <Avatar className="h-9 w-9 border border-border">
                            <AvatarFallback className="bg-secondary text-xs font-medium text-secondary-foreground">
                              {user.fullName?.substring(0, 2).toUpperCase() || <UserCircle className="h-5 w-5" aria-hidden="true" />}
                            </AvatarFallback>
                          </Avatar>
                          <div className="flex min-w-0 flex-col">
                            <span className={user.fullName ? "font-semibold" : "font-semibold text-muted-foreground"}>{displayName}</span>
                            {!deleted && (
                              <span className="truncate text-xs text-muted-foreground">{user.email} {user.phone && `• ${user.phone}`}</span>
                            )}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>
                        <StatusBadge domain="role" status={user.role} />
                        {user.role === "municipal_admin" && user.municipality && (
                          <div className="mt-1 text-xs text-muted-foreground">{user.municipality}</div>
                        )}
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-2">
                          {deleted ? (
                            <ToneBadge tone="neutral">Deleted</ToneBadge>
                          ) : user.isActive ? (
                            <ToneBadge tone="success">Active</ToneBadge>
                          ) : (
                            <ToneBadge tone="danger" icon={ShieldAlert}>{switchedOffLabel(user.role)}</ToneBadge>
                          )}
                          {canSwitchAccount(currentUser, user) && (
                            <OfficeAccountSwitch user={user} onTried={(active) => void accountSwitched(user.id, active)} />
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-sm tabular-nums text-muted-foreground">
                        {day(user.createdAt)}
                      </TableCell>
                      <TableCell className="text-right">
                        <CopyableId id={user.id} name={displayName} />
                      </TableCell>
                      <TableCell className="text-right">
                        {user.role === "passenger" ? (
                          <Button
                            size="sm"
                            variant="outline"
                            className="h-11 md:h-9"
                            onClick={() => setCancelView({ id: user.id, name: user.fullName || "Passenger" })}
                            aria-label={`View cancellations of ${displayName}`}
                          >
                            View
                          </Button>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      {showWellnessAccess && (
                        <TableCell className="text-right">
                          <div className="flex justify-end">
                            <WellnessAccessToggle user={user} onChanged={readAgain} />
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })
              )}
            </TableBody>
          </Table>
        )}
      </SectionCard>

      <CancellationsDialog
        open={cancelView !== null}
        onOpenChange={(open) => {
          if (!open) setCancelView(null)
        }}
        title={cancelView ? `${cancelView.name}: cancellations` : "Cancellations"}
        subject={cancelView ? { passengerId: cancelView.id } : null}
      />
    </div>
  )
}
