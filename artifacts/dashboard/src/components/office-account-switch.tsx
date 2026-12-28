import { useRef, useState } from "react"
import { limited, setOfficeAccountAccess } from "@workspace/api-client-react"
import { Loader2 } from "lucide-react"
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
import { Button } from "@/components/ui/button"
import { useReturnFocus } from "@/hooks/use-return-focus"
import { useToast } from "@/hooks/use-toast"
import { GIVE_UP_MS, failedTitle, requestErrorText } from "@/lib/request-error"

/** Takes away the access of an office account after a question, or gives it back at once. */
export function OfficeAccountSwitch({
  user,
  onTried,
}: {
  user: { id: string; fullName?: string | null; email?: string | null; isActive: boolean }
  /** After every try: the new state, or null when it is not known. */
  onTried: (active: boolean | null) => void
}) {
  const { toast } = useToast()
  const returnFocus = useReturnFocus()
  const [asking, setAsking] = useState(false)
  const [saving, setSaving] = useState(false)
  const savingRef = useRef(false)
  const changedAt = useRef(-Infinity)
  const [error, setError] = useState("")
  const name = user.fullName?.trim() || user.email || "this person"

  async function change(active: boolean) {
    // Single-flight: a double click never sends two requests.
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    setError("")
    try {
      const answer = await limited((signal) => setOfficeAccountAccess(user.id, { active }, { signal }), GIVE_UP_MS)
      changedAt.current = performance.now()
      setAsking(false)
      onTried(answer.user.isActive)
      toast(
        active
          ? { title: `The account of ${name} is switched on again`, description: "This person can sign in with the password from before." }
          : { title: `The account of ${name} is switched off`, description: "This person is signed out." },
      )
    } catch (failure) {
      onTried(null)
      const reason = requestErrorText(failure)
      if (active) {
        toast({
          title: failedTitle(
            failure,
            `The account of ${name} could not be switched on`,
            `the account of ${name} was switched on`,
          ),
          description: reason,
          variant: "destructive",
        })
      } else setError(reason)
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  // Not `disabled` while it is saved: a button that is switched off loses the keyboard focus.
  const waiting = { "aria-disabled": saving || undefined, className: "aria-disabled:cursor-default aria-disabled:opacity-50" }
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        {...waiting}
        className={`h-11 gap-2 md:h-9 ${waiting.className}`}
        onClick={(event) => {
          // The keyboard comes back to this button, and it does the opposite now: a second press would undo the change.
          if (performance.now() - changedAt.current < 1_000) return
          if (!user.isActive) return void change(true)
          returnFocus.remember(event.currentTarget)
          setError("")
          setAsking(true)
        }}
      >
        {saving && !user.isActive && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
        {user.isActive ? "Switch off" : "Switch on again"}
        <span className="sr-only"> the account of {name}</span>
      </Button>
      <AlertDialog open={asking} onOpenChange={(open) => !open && !savingRef.current && setAsking(false)}>
        <AlertDialogContent onCloseAutoFocus={returnFocus.onCloseAutoFocus}>
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">Switch off the account of {name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This person is signed out at once, can't sign in any more and gets no email for an SOS. If this person has
              taken an SOS, it rings again for the others. You can switch the account on again.
            </AlertDialogDescription>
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
            <AlertDialogCancel className="h-11 md:h-10" disabled={saving}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              {...waiting}
              className={`h-11 md:h-10 ${waiting.className}`}
              onClick={(event) => {
                event.preventDefault()
                void change(false)
              }}
            >
              {saving ? "Switching off…" : "Switch off"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
