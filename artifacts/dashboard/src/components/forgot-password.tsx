import { useEffect, useRef, useState, type FormEvent } from "react"
import { AlertTriangle, ArrowLeft, Loader2, MailCheck } from "lucide-react"
import { requestPasswordLink } from "@/lib/session"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"

/**
 * In the sign-in card, in place of the sign-in form. The answer is the same
 * for every address: this page must not tell who has an account.
 */
export function ForgotPassword({ typedBefore, onBack }: { typedBefore: string; onBack: () => void }) {
  const [email, setEmail] = useState(() => (typedBefore.includes("@") ? typedBefore.trim() : ""))
  const [step, setStep] = useState<"ask" | "sending" | "sent">("ask")
  const [error, setError] = useState<string | null>(null)
  const busy = useRef(false)
  const answer = useRef<HTMLParagraphElement>(null)

  // The form is gone then: the keyboard and a screen reader go on at the answer.
  useEffect(() => {
    if (step === "sent") answer.current?.focus()
  }, [step])

  async function send(event: FormEvent) {
    event.preventDefault()
    if (busy.current) return
    busy.current = true
    setError(null)
    setStep("sending")
    const failure = await requestPasswordLink(email.trim())
    busy.current = false
    setError(failure)
    setStep(failure ? "ask" : "sent")
  }

  const sending = step === "sending"
  return (
    <div className="mt-4 space-y-4">
      <h1 className="text-xl font-bold tracking-tight">Forgot your password?</h1>
      {step === "sent" ? (
        <p
          ref={answer}
          role="status"
          tabIndex={-1}
          className="flex items-start gap-2 rounded-md border bg-muted/50 px-3 py-3 text-sm focus:outline-none"
        >
          <MailCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          If this email belongs to an account, a link is on its way. Look in your inbox and in Spam. The link works for
          one hour. If you get more than one email, only the newest link works.
        </p>
      ) : (
        <form onSubmit={send} className="space-y-4" noValidate>
          <p id="forgot-hint" className="text-sm text-muted-foreground">
            Type the email address of your account. We send you a link to set a new password.
          </p>
          <div className="space-y-2">
            <Label htmlFor="forgot-email">Email</Label>
            <Input
              id="forgot-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              readOnly={sending}
              required
              autoComplete="email"
              autoFocus
              aria-describedby={error ? "forgot-error" : "forgot-hint"}
              className="h-11 focus-visible:ring-primary"
            />
          </div>
          {error && (
            <div
              id="forgot-error"
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-strong"
            >
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
          {/* Not `disabled`: a button that is switched off loses the keyboard focus. */}
          <Button
            type="submit"
            aria-disabled={sending ? true : undefined}
            className="h-11 w-full gap-2 shadow-md shadow-primary/20 aria-disabled:cursor-default aria-disabled:opacity-50"
          >
            {sending && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            {sending ? "Sending…" : "Send me a link"}
          </Button>
        </form>
      )}
      <Button type="button" variant="ghost" className="h-11 w-full gap-2" onClick={onBack}>
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        Back to sign in
      </Button>
    </div>
  )
}
