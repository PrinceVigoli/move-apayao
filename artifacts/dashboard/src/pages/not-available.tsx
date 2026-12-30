import { Link } from "wouter"
import { Lock } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/lib/auth-context"
import { NOT_AVAILABLE_MESSAGE, homePathFor } from "@/lib/admin-access"
import { menuWordFor } from "@/lib/nav"

/**
 * Shown instead of a page the signed-in role may not open (Part 14). The page
 * itself is never mounted, so it fires no API calls and no 403 toasts.
 */
export default function NotAvailable() {
  const { user } = useAuth()
  const home = homePathFor(user?.role)
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center">
      <div className="mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-muted">
        <Lock className="h-10 w-10 text-muted-foreground" aria-hidden="true" />
      </div>
      <h1 className="mb-2 text-2xl font-semibold tracking-tight">{NOT_AVAILABLE_MESSAGE}</h1>
      <p className="mb-8 max-w-md text-muted-foreground">You don't have access to this page.</p>
      <Button asChild>
        <Link href={home}>{`Go to ${menuWordFor(home, user?.role)}`}</Link>
      </Button>
    </div>
  )
}
