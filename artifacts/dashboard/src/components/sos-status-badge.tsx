import type { AdminSos } from "@workspace/api-client-react"
import { ToneBadge } from "@/components/status-badge"
import { adminName } from "@/lib/sos-words"

/** Whether somebody takes care of an SOS, and who. */
export function SosStatusBadge({ sos }: { sos: Pick<AdminSos, "status" | "cancelledByReporter" | "acknowledgedBy"> }) {
  if (sos.status === "open") return <ToneBadge tone="danger" dot>Nobody has taken it yet</ToneBadge>
  if (sos.status === "reviewing") {
    return (
      <ToneBadge tone="warning" className="whitespace-normal">
        {`${adminName(sos.acknowledgedBy)} takes care of it`}
      </ToneBadge>
    )
  }
  return <ToneBadge tone="neutral">{sos.cancelledByReporter ? "The driver ended it" : "Closed"}</ToneBadge>
}
