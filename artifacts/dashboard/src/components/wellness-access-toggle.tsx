import { useEffect, useRef, useState } from "react"
import { setUserWellnessAccess, useSetUserWellnessAccess } from "@workspace/api-client-react"

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Switch } from "@/components/ui/switch"
import { ToneBadge } from "@/components/status-badge"
import { wellnessAccessTarget } from "@/lib/admin-access"
import { givesUp, maybeSaved } from "@/lib/request-error"
import { accessConfirmCopy, mutationErrorMessage } from "@/lib/wellness"

/**
 * The "Wellness access" cell of the tab All accounts (superadmin viewers only). An admin
 * gets a switch behind a confirm step, one request at a time; a superadmin
 * always has access, so it is shown, not switchable; every other role has
 * none and the server refuses it.
 */
export function WellnessAccessToggle({
  user,
  onChanged,
}: {
  user: { id: string; role: string; fullName?: string | null; email?: string | null; canViewWellness?: boolean }
  onChanged: () => void
}) {
  const target = wellnessAccessTarget(user.role)
  const mutation = useSetUserWellnessAccess({
    mutation: { mutationFn: givesUp(({ id, data }, options) => setUserWellnessAccess(id, data, options)) },
  })
  const [pending, setPending] = useState<boolean | null>(null)
  const [override, setOverride] = useState<boolean | null>(null)
  const [error, setError] = useState("")
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)

  // The refreshed list is the truth again once it arrives.
  useEffect(() => {
    setOverride(null)
  }, [user.canViewWellness])

  const name = user.fullName?.trim() || user.email || "this admin"
  const granted = override ?? user.canViewWellness === true

  if (target === "none") return <span className="text-xs text-muted-foreground">-</span>
  if (target === "always") {
    return <ToneBadge tone="neutral">Always (superadmin)</ToneBadge>
  }

  const copy = pending === null ? null : accessConfirmCopy(pending, name)

  function close() {
    if (savingRef.current) return
    setPending(null)
    setError("")
  }

  async function confirm() {
    // Single-flight: a double click never sends two requests.
    if (savingRef.current || pending === null) return
    savingRef.current = true
    setSaving(true)
    setError("")
    try {
      const result = await mutation.mutateAsync({ id: user.id, data: { canViewWellness: pending } })
      setOverride(result.user.canViewWellness)
      setPending(null)
      onChanged()
    } catch (err) {
      setError(mutationErrorMessage(err))
      if (maybeSaved(err)) {
        // Shows what the list says, as soon as it is read again.
        setOverride(null)
        onChanged()
      }
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  return (
    <>
      <span className="inline-flex items-center gap-2">
        <Switch
          checked={granted}
          disabled={saving}
          onCheckedChange={(next) => setPending(next)}
          aria-label={`Wellness access for ${name}`}
        />
        {/* The switch already announces its state; this is the visible word. */}
        <span className="text-xs font-medium text-muted-foreground" aria-hidden="true">
          {saving ? "Saving…" : granted ? "On" : "Off"}
        </span>
      </span>
      <AlertDialog open={pending !== null} onOpenChange={(open) => !open && close()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy?.title}</AlertDialogTitle>
            <AlertDialogDescription>{copy?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          {error && (
            <p
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive-strong"
            >
              {error}
            </p>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={saving}
              onClick={(event) => {
                event.preventDefault()
                void confirm()
              }}
            >
              {saving ? "Saving…" : copy?.confirm}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
