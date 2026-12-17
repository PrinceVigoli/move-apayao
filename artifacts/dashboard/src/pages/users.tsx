import React, { useRef, useState } from "react"
import { createAdmin as postCreateAdmin, useListUsers } from "@workspace/api-client-react"
import { useAuth } from "@/lib/auth-context"
import {
  CREATABLE_ADMIN_ROLES,
  MUNICIPALITY_OPTIONS,
  canCreateAdmins,
  validateCreateAdmin,
  type CreatableAdminRole,
  type CreateAdminForm,
} from "@/lib/create-admin"
import { useToast } from "@/hooks/use-toast"
import { Button } from "@/components/ui/button"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { formatDate } from "@/lib/utils"
import { CancellationsDialog } from "@/components/cancellation-card"
import { WellnessAccessToggle } from "@/components/wellness-access-toggle"
import { canManageWellness } from "@/lib/admin-access"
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
import { Card, CardContent, CardHeader } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Search, UserCircle, ShieldAlert } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Avatar, AvatarFallback } from "@/components/ui/avatar"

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
  const [roleFilter, setRoleFilter] = useState<string>("all")
  const [search, setSearch] = useState("")
  const [cancelView, setCancelView] = useState<{ id: string; name: string } | null>(null)

  const { data, isLoading, isError, refetch } = useListUsers(
    { limit: 100, offset: 0 },
    { query: { queryKey: ["list-users", 100, 0] } }
  )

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
      const { user: created } = await postCreateAdmin(checked.body)
      setAddOpen(false)
      setFullName("")
      setEmail("")
      setPassword("")
      setConfirmPassword("")
      setRole("admin")
      setMunicipality("")
      setRoleFilter(created.role)
      setSearch("")
      toast({
        title: created.role === "municipal_admin" ? "Municipal admin created" : "Admin created",
        description:
          created.role === "municipal_admin"
            ? `The new municipal admin can sign in and review drivers in ${created.municipality ?? "their municipality"} only.`
            : "The new admin can sign in to the dashboard. GIS Intelligence is restricted.",
      })
      void refetch()
    } catch (error) {
      const details = error as { data?: { error?: string } | null }
      setCreateError(details.data?.error ?? "Could not create the admin. Please try again.")
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  const fieldError = (field: keyof CreateAdminForm) =>
    errorField === field ? { "aria-invalid": true, "aria-describedby": "admin-create-error" } : {}

  // Only a superadmin sees the "Wellness access" column (server: PATCH is superadmin-only).
  const showWellnessAccess = canManageWellness(currentUser?.role)
  const columnCount = showWellnessAccess ? 7 : 6
  const users = data?.users ?? []
  const filtered = users.filter(u => {
    const matchRole = roleFilter === "all" || u.role === roleFilter
    const matchSearch = (u.fullName?.toLowerCase() || "").includes(search.toLowerCase()) || 
                        (u.email?.toLowerCase() || "").includes(search.toLowerCase())
    return matchRole && matchSearch
  })

  const getRoleBadge = (role: string) => {
    switch (role) {
      case "superadmin": return <Badge className="bg-sidebar text-sidebar-foreground border-transparent">Superadmin</Badge>
      case "developer": return <Badge variant="outline">Developer</Badge>
      case "admin": return <Badge className="bg-sidebar text-sidebar-foreground border-transparent">Admin</Badge>
      case "municipal_admin": return <Badge variant="outline">Municipal admin</Badge>
      case "driver": return <Badge className="bg-primary text-primary-foreground border-transparent">Driver</Badge>
      case "passenger": return <Badge variant="secondary">Passenger</Badge>
      default: return <Badge variant="outline">{role}</Badge>
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Users</h1>
          <p className="text-muted-foreground mt-1">
            Directory of all registered accounts in the system.
          </p>
        </div>
        {canCreateAdmins(currentUser?.role) && (
          <Dialog open={addOpen} onOpenChange={changeAddOpen}>
            <DialogTrigger asChild><Button>Add admin</Button></DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add admin</DialogTitle>
                <DialogDescription>
                  {role === "municipal_admin"
                    ? "A municipal admin sees and reviews only the drivers registered in one municipality. They have no other dashboard pages."
                    : "Create an admin for daily operations. This account cannot access GIS Intelligence or create other admins."}
                </DialogDescription>
              </DialogHeader>
              <form onSubmit={createAdmin} className="space-y-4" noValidate>
                <div className="space-y-2"><Label htmlFor="admin-name">Full name</Label><Input id="admin-name" value={fullName} onChange={e => setFullName(e.target.value)} required maxLength={100} disabled={saving} autoComplete="off" {...fieldError("fullName")} /></div>
                <div className="space-y-2"><Label htmlFor="admin-email">Email</Label><Input id="admin-email" type="email" value={email} onChange={e => setEmail(e.target.value)} required maxLength={254} disabled={saving} autoComplete="off" {...fieldError("email")} /></div>
                <fieldset className="space-y-2" disabled={saving}>
                  <legend className="text-sm font-medium leading-none">Role</legend>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    {CREATABLE_ADMIN_ROLES.map((option) => (
                      <label
                        key={option.value}
                        className="flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5"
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
                      <SelectTrigger id="admin-municipality" aria-required="true" {...fieldError("municipality")}>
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
                <div className="space-y-2"><Label htmlFor="admin-password">Password</Label><Input id="admin-password" type="password" value={password} onChange={e => setPassword(e.target.value)} required minLength={12} maxLength={200} disabled={saving} autoComplete="new-password" aria-invalid={errorField === "password" || undefined} aria-describedby={errorField === "password" ? "admin-password-help admin-create-error" : "admin-password-help"} /><p id="admin-password-help" className="text-xs text-muted-foreground">Use at least 12 characters. Share the login details privately with the new admin.</p></div>
                <div className="space-y-2"><Label htmlFor="admin-confirm-password">Confirm password</Label><Input id="admin-confirm-password" type="password" value={confirmPassword} onChange={e => setConfirmPassword(e.target.value)} required minLength={12} maxLength={200} disabled={saving} autoComplete="new-password" {...fieldError("confirmPassword")} /></div>
                {createError && <p id="admin-create-error" role="alert" className="text-sm text-destructive">{createError}</p>}
                <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={saving} onClick={() => changeAddOpen(false)}>Cancel</Button><Button type="submit" disabled={saving}>{saving ? "Creating…" : "Create admin"}</Button></div>
              </form>
            </DialogContent>
          </Dialog>
        )}
      </div>

      <Card>
        <CardHeader className="pb-3 border-b">
          <div className="flex flex-col sm:flex-row gap-4 items-center justify-between">
            <div className="relative w-full sm:max-w-md">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
              <Input
                type="search"
                placeholder="Search name or email..."
                className="w-full pl-9 bg-muted/50 border-transparent focus-visible:bg-background focus-visible:border-primary"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
            <div className="w-full sm:w-[200px]">
              <Select value={roleFilter} onValueChange={setRoleFilter}>
                <SelectTrigger>
                  <SelectValue placeholder="Filter by role" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Roles</SelectItem>
                  <SelectItem value="passenger">Passengers</SelectItem>
                  <SelectItem value="driver">Drivers</SelectItem>
                  <SelectItem value="admin">Admins</SelectItem>
                  <SelectItem value="municipal_admin">Municipal admins</SelectItem>
                  {currentUser?.role === "superadmin" && <SelectItem value="superadmin">Superadmins</SelectItem>}
                  {currentUser?.role === "superadmin" && <SelectItem value="developer">Developers</SelectItem>}
                </SelectContent>
              </Select>
            </div>
          </div>
        </CardHeader>
        <CardContent className="p-0">
          {isError && (
            <div className="border-b bg-destructive/5 px-6 py-3 text-sm text-destructive">
              The user directory could not be loaded. Check the API connection and try again.
            </div>
          )}
          <Table>
            <TableHeader className="bg-muted/30">
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead className="text-right">ID</TableHead>
                <TableHead className="text-right">Cancellations</TableHead>
                {showWellnessAccess && <TableHead className="text-right">Wellness access</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {isLoading ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell><div className="flex items-center gap-3"><Skeleton className="h-10 w-10 rounded-full" /><div className="space-y-2"><Skeleton className="h-4 w-32" /><Skeleton className="h-3 w-24" /></div></div></TableCell>
                    <TableCell><Skeleton className="h-6 w-20 rounded-full" /></TableCell>
                    <TableCell><Skeleton className="h-6 w-16" /></TableCell>
                    <TableCell><Skeleton className="h-5 w-24" /></TableCell>
                    <TableCell className="text-right"><Skeleton className="h-5 w-20 ml-auto" /></TableCell>
                    <TableCell className="text-right"><Skeleton className="h-8 w-24 ml-auto" /></TableCell>
                    {showWellnessAccess && <TableCell className="text-right"><Skeleton className="h-5 w-9 ml-auto" /></TableCell>}
                  </TableRow>
                ))
              ) : filtered.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={columnCount} className="h-32 text-center text-muted-foreground">
                    No users found.
                  </TableCell>
                </TableRow>
              ) : (
                filtered.map((user) => (
                  <TableRow key={user.id}>
                    <TableCell>
                      <div className="flex items-center gap-3">
                        <Avatar className="h-10 w-10 border border-border">
                          <AvatarFallback className="bg-secondary text-secondary-foreground font-medium">
                            {user.fullName?.substring(0, 2).toUpperCase() || <UserCircle className="h-5 w-5" />}
                          </AvatarFallback>
                        </Avatar>
                        <div className="flex flex-col">
                          <span className="font-semibold">{user.fullName || "Unnamed User"}</span>
                          <span className="text-xs text-muted-foreground">{user.email} {user.phone && `• ${user.phone}`}</span>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      {getRoleBadge(user.role)}
                      {user.role === "municipal_admin" && user.municipality && (
                        <div className="mt-1 text-xs text-muted-foreground">{user.municipality}</div>
                      )}
                    </TableCell>
                    <TableCell>
                      {user.isActive ? (
                        <Badge variant="success" className="px-2.5">Active</Badge>
                      ) : (
                        <Badge variant="destructive" className="px-2.5 flex w-fit items-center gap-1">
                          <ShieldAlert className="w-3 h-3" />
                          Suspended
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground">
                      {formatDate(user.createdAt)}
                    </TableCell>
                    <TableCell className="text-right">
                      <span className="font-mono text-xs text-muted-foreground bg-muted px-1.5 py-0.5 rounded" title={user.id}>
                        {user.id.substring(0, 8)}...
                      </span>
                    </TableCell>
                    <TableCell className="text-right">
                      {user.role === "passenger" ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => setCancelView({ id: user.id, name: user.fullName || "Passenger" })}
                        >
                          View
                        </Button>
                      ) : (
                        <span className="text-xs text-muted-foreground">-</span>
                      )}
                    </TableCell>
                    {showWellnessAccess && (
                      <TableCell className="text-right">
                        <div className="flex justify-end">
                          <WellnessAccessToggle user={user} onChanged={() => void refetch()} />
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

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
