import { Fragment } from "react"
import { PlaceKind, type Place } from "@workspace/api-client-react"
import { MapPin, Pencil } from "lucide-react"
import { MUNICIPALITY_OPTIONS } from "@/lib/create-admin"
import { KIND_LABEL, NO_FILTER, filterPlaces, placeLine, placeTone, unseenBecause, type PlaceFilter } from "@/lib/places"
import { PIN_FILL } from "@/lib/places-map"
import { EmptyState } from "@/components/query-state"
import { SearchInput } from "@/components/search-input"
import { Button } from "@/components/ui/button"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { cn } from "@/lib/utils"

interface ListProps {
  places: Place[]
  filter: PlaceFilter
  openId: number | null
  /** False for a municipal admin, who gets one town only. */
  townFilter: boolean
  onFilter: (filter: PlaceFilter) => void
  onChoose: (place: Place) => void
  /** `openerId`: the button the focus goes back to. */
  onChange: (place: Place, openerId: string) => void
}

/** All places with search and filters. No hooks, so tests can press its buttons without a browser. */
export function PlaceList({ places, filter, openId, townFilter, onFilter, onChoose, onChange }: ListProps) {
  const visible = filterPlaces(places, filter)
  const countOf = (reason: ReturnType<typeof unseenBecause>) => places.filter((place) => unseenBecause(place) === reason).length
  const unseen = (["hidden", "outside the area"] as const).filter((reason) => countOf(reason) > 0)
  return (
    <section aria-labelledby="place-list-title" className="flex min-h-0 flex-1 flex-col">
      <div className="space-y-2 border-b bg-surface-sunken p-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 id="place-list-title" className="text-base font-semibold tracking-tight">All places</h2>
          <span className="text-xs tabular-nums text-muted-foreground">
            {visible.length === places.length ? places.length : `${visible.length} of ${places.length}`}
          </span>
        </div>
        <SearchInput
          label="Search places by name, kind or town"
          placeholder="Name, kind or town…"
          value={filter.search}
          onValueChange={(search) => onFilter({ ...filter, search })}
          className="sm:w-full"
        />
        <div className="flex gap-2">
          {townFilter && (
            <Select value={filter.town} onValueChange={(town) => onFilter({ ...filter, town: town as PlaceFilter["town"] })}>
              <SelectTrigger className="min-w-0 flex-1 text-left" aria-label="Filter by town">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All towns</SelectItem>
                {MUNICIPALITY_OPTIONS.map((town) => (
                  <SelectItem key={town} value={town}>{town}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select value={filter.kind} onValueChange={(kind) => onFilter({ ...filter, kind: kind as PlaceFilter["kind"] })}>
            <SelectTrigger className="min-w-0 flex-1 text-left" aria-label="Filter by kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All kinds</SelectItem>
              {Object.values(PlaceKind).map((kind) => (
                <SelectItem key={kind} value={kind}>{KIND_LABEL[kind]}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {visible.length === 0 ? (
        <EmptyState
          compact
          icon={MapPin}
          title={places.length === 0 ? "No places yet" : "No places match"}
          description={places.length === 0 ? "Add the first one." : "Change the filters or the search to see more."}
        />
      ) : (
        // The key: a new search or filter starts at its first hit, not where the list stood before.
        <ul key={JSON.stringify(filter)} className="relative min-h-0 flex-1 divide-y overflow-y-auto">
          {visible.map((place) => (
            <li key={place.id} id={`place-${place.id}`} className={cn("flex items-center pr-1", place.id === openId && "bg-primary/10")}>
              <button
                type="button"
                aria-pressed={place.id === openId}
                onClick={() => onChoose(place)}
                className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-4 pr-1 text-left transition-colors hover:bg-surface-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: PIN_FILL[placeTone(place)] }} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold">{place.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{placeLine(place)}</span>
                </span>
              </button>
              <Button
                id={`place-change-${place.id}`}
                type="button"
                variant="ghost"
                size="icon"
                className="shrink-0 text-muted-foreground"
                aria-label={`Change ${place.name}`}
                onClick={() => onChange(place, `place-change-${place.id}`)}
              >
                <Pencil className="h-4 w-4" aria-hidden="true" />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-auto border-t px-4 text-xs leading-10 text-muted-foreground">
        {countOf(null)} shown in the app
        {unseen.map((reason) => (
          <Fragment key={reason}>
            {", "}
            <button
              type="button"
              onClick={() => onFilter({ ...NO_FILTER, search: reason })}
              className="rounded-md underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {countOf(reason)} {reason}
            </button>
          </Fragment>
        ))}
      </p>
    </section>
  )
}
