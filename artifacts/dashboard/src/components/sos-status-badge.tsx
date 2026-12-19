import type { AdminSos } from "@workspace/api-client-react"
import { ToneBadge } from "@/components/status-badge"

/** SOS status copy is fixed (Part 17); colours come from the shared tones. */
export function SosStatusBadge({ sos }: { sos: Pick<AdminSos, "status" | "cancelledByReporter"> }) {
  if (sos.status === "open") return <ToneBadge tone="danger" dot>Open: not acknowledged</ToneBadge>
  if (sos.status === "reviewing") return <ToneBadge tone="warning">Acknowledged</ToneBadge>
  return <ToneBadge tone="success">{sos.cancelledByReporter ? "Cancelled by driver" : "Resolved"}</ToneBadge>
}
