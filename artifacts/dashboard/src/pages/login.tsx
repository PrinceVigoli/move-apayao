import { useLayoutEffect, useState } from "react"
import { useLocation, useSearch } from "wouter"
import { AlertTriangle, Bell, Loader2 } from "lucide-react"
import { useAuth } from "@/lib/auth-context"
import { returnPathAfterLogin } from "@/lib/admin-access"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { BrandMark } from "@/components/brand-mark"
import { ForgotPassword } from "@/components/forgot-password"
import { FullScreenLoading } from "@/components/query-state"

export default function Login() {
  const [identifier, setIdentifier] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [forgotPassword, setForgotPassword] = useState(false)
  const [, navigate] = useLocation()
  // `?next=` keeps a deep link (e.g. an SOS) across sign-in; same-dashboard paths only.
  const search = useSearch()
  const { user, isLoading, signIn, isAuthenticated } = useAuth()

  // Signed in here or in another tab: the pages open, and with them the alarm. Before this page is drawn once more.
  useLayoutEffect(() => {
    if (isAuthenticated) navigate(returnPathAfterLogin(search), { replace: true })
  }, [isAuthenticated, navigate, search])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    // The server would refuse this too, and it counts every try.
    if (identifier.trim().length < 3 || !password) {
      setError("Type your email or phone number and your password.")
      return
    }
    setError(null)
    setIsSubmitting(true)

    const { error } = await signIn(identifier, password)

    setIsSubmitting(false)
    setError(error)
  }

  // Somebody was signed in the last time and is most likely still: the form would be taken away from under their hands.
  if (isLoading && user) return <FullScreenLoading />

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-sidebar via-sidebar to-primary/20 px-4 py-10">
      <main className="w-full max-w-sm">
        <div className="rounded-2xl border border-sidebar-border/20 bg-card p-6 text-card-foreground shadow-2xl shadow-black/20 sm:p-8">
          <BrandMark subtitle="Admin dashboard" />
          {forgotPassword ? (
            <ForgotPassword typedBefore={identifier} onBack={() => setForgotPassword(false)} />
          ) : (
            <>
              <div className="mt-4 space-y-1">
                <h1 className="text-xl font-bold tracking-tight">Sign in</h1>
                <p className="text-sm text-muted-foreground">Sign in to the MOVE Apayao admin dashboard</p>
              </div>

              <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate aria-describedby={error ? "login-error" : undefined}>
                <div className="space-y-2">
                  <Label htmlFor="identifier">Email or phone</Label>
                  <Input
                    id="identifier"
                    type="text"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                    required
                    autoComplete="username"
                    autoFocus
                    aria-invalid={error ? true : undefined}
                    className="h-11 focus-visible:ring-primary"
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="password">Password</Label>
                  <Input
                    id="password"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    autoComplete="current-password"
                    aria-invalid={error ? true : undefined}
                    className="h-11 focus-visible:ring-primary"
                  />
                </div>
                {error && (
                  <div
                    id="login-error"
                    role="alert"
                    className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive-strong"
                  >
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>{error}</span>
                  </div>
                )}
                <Button type="submit" className="h-11 w-full gap-2 shadow-md shadow-primary/20" disabled={isSubmitting}>
                  {isSubmitting && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                  {isSubmitting ? "Signing in…" : "Sign in"}
                </Button>
                <Button
                  type="button"
                  variant="link"
                  className="h-11 w-full text-primary-strong underline"
                  onClick={() => setForgotPassword(true)}
                >
                  Forgot your password?
                </Button>
              </form>
            </>
          )}
        </div>
        <div className="mt-4 space-y-2 text-center text-xs text-sidebar-foreground">
          <p>For MOVE Apayao project and LGU staff only.</p>
          <p className="flex items-start justify-center gap-1.5">
            <Bell className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            This computer can't ring for an SOS until somebody signs in.
          </p>
        </div>
      </main>
    </div>
  )
}
