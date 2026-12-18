import type { AdminSos } from "@workspace/api-client-react"
import { Badge } from "@/components/ui/badge"

export function SosStatusBadge({ sos }: { sos: Pick<AdminSos, "status" | "cancelledByReporter"> }) {
  if (sos.status === "open") return <Badge variant="destructive">Open: not acknowledged</Badge>
  if (sos.status === "reviewing") return <Badge variant="warning">Acknowledged</Badge>
  return <Badge variant="success">{sos.cancelledByReporter ? "Cancelled by driver" : "Resolved"}</Badge>
}
