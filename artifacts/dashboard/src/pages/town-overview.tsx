import { LayoutDashboard } from "lucide-react"
import { PageHeader } from "@/components/page-header"
import { ToDoCard, TodayLine } from "@/components/to-do-card"

/**
 * The first page of a town admin: what waits in the own town. The numbers and
 * the chart on the province's Overview are about all towns, and the server
 * gives them to no town, so they are not here.
 */
export default function TownOverview() {
  return (
    <div className="space-y-6">
      <PageHeader title="Overview" icon={LayoutDashboard} description={<TodayLine />} />
      <ToDoCard />
    </div>
  )
}
