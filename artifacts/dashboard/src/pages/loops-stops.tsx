import { EjeepStopsEditor } from "@/components/ejeep-stops-editor"
import { navIcon } from "@/components/nav-icons"
import { PageHeader } from "@/components/page-header"

/** Seldom needed, so the stops have a page of their own. The page E-jeep leads here. */
export default function LoopsStops() {
  return (
    <div className="space-y-6">
      <PageHeader title="Stops and road" icon={navIcon("/loops")} back={{ href: "/loops", label: "E-jeep" }} />
      <EjeepStopsEditor />
    </div>
  )
}
