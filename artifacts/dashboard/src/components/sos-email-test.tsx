import { useMemo } from "react"
import { useMutation } from "@tanstack/react-query"
import { limited, sendSosTestEmail } from "@workspace/api-client-react"
import { Loader2, Mail } from "lucide-react"
import { SectionCard } from "@/components/section-card"
import { Button } from "@/components/ui/button"
import { useAuth } from "@/lib/auth-context"
import { singleFlight } from "@/lib/driver-approval"
import { cn } from "@/lib/utils"

/** Longer than our server waits for its mail server (30 s), so that its own sentence comes first. */
const GIVE_UP_MS = 40_000

/** The server's own sentence about its mail, else what this person can do. */
function problemText(error: unknown): string {
  const { status, data } = error as { status?: number; data?: { error?: unknown; code?: unknown } | null }
  if (typeof data?.code === "string" && data.code.startsWith("SOS_EMAIL_") && typeof data.error === "string") return data.error
  if (status === undefined) return "The server did not answer. Check your connection and try again."
  if (status === 429) return "Too many tries. Wait a minute and try again."
  return "The e-mail could not be sent. Try again in a minute."
}

interface CardProps {
  /** Of the signed-in account; null while it is not known. */
  address: string | null
  sending: boolean
  sent: boolean
  /** What came back instead of an e-mail, or null. */
  error: unknown
  onSend: () => void
}

/** No hooks, so tests can press the button without a browser. */
export function SosEmailTestCard({ address, sending, sent, error, onSend }: CardProps) {
  const Icon = sending ? Loader2 : Mail
  return (
    <SectionCard
      title="The e-mail for an SOS"
      description={
        <>
          When a driver presses SOS, an e-mail goes to every admin of the province and of the driver's town.
          {address && (
            <>
              {" "}
              This one is yours: <span className="break-words font-medium text-foreground">{address}</span>.
            </>
          )}
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {/* Not `disabled` while it sends: a button that is switched off loses the keyboard focus. */}
        <Button
          type="button"
          variant="outline"
          onClick={sending ? undefined : onSend}
          aria-disabled={sending || undefined}
          className="h-11 min-w-44 gap-2 aria-disabled:cursor-default"
        >
          <Icon className={cn("h-4 w-4", sending && "animate-spin")} aria-hidden="true" />
          {sending ? "Sending…" : "Send me a test"}
        </Button>
        <p role="status" className={cn("text-sm font-medium", error ? "text-destructive-strong" : "text-success")}>
          {error ? problemText(error) : sent && "Sent. Look in your inbox and in Spam."}
        </p>
      </div>
    </SectionCard>
  )
}

/** Lets an admin see, on a quiet day, whether the e-mail about an SOS arrives. */
export function SosEmailTest() {
  const { user } = useAuth()
  const { mutateAsync, isPending, isSuccess, error } = useMutation({
    mutationFn: () => limited((signal) => sendSosTestEmail({ signal }), GIVE_UP_MS),
    // Without internet it fails at once. A test that waits would arrive much later, when nobody thinks of it.
    networkMode: "always",
  })
  // The card shows the error, so nothing more is to be done with it here.
  const send = useMemo(() => singleFlight(() => mutateAsync().catch(() => {})), [mutateAsync])
  return (
    <SosEmailTestCard
      address={user?.email ?? null}
      sending={isPending}
      sent={isSuccess}
      error={error}
      onSend={() => void send()}
    />
  )
}
