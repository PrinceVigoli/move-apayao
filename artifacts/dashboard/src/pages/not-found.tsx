import { Link } from "wouter"
import { Compass, Home } from "lucide-react"
import { Button } from "@/components/ui/button"

export default function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center px-4 text-center">
      <span
        className="mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-muted text-muted-foreground"
        aria-hidden="true"
      >
        <Compass className="h-8 w-8" />
      </span>
      <p className="text-sm font-semibold uppercase tracking-wider text-muted-foreground">Error 404</p>
      <h1 className="mt-1 text-2xl font-bold tracking-tight text-foreground md:text-3xl">Page not found</h1>
      <p className="mt-3 max-w-md text-muted-foreground">
        This page does not exist in the admin dashboard. It may have moved, or the link may be mistyped. Use the
        menu or go back to the overview.
      </p>
      <Button asChild className="mt-8 gap-2">
        <Link href="/">
          <Home className="h-4 w-4" aria-hidden="true" />
          Back to overview
        </Link>
      </Button>
    </div>
  )
}
