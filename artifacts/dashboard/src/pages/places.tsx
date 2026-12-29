import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import {
  createPlace,
  getListPlacesQueryKey,
  updatePlace,
  useListPlaces,
  type Place,
  type PlacesResponse,
} from "@workspace/api-client-react"
import { Map as MapIcon, PlusCircle } from "lucide-react"
import { useAuth } from "@/lib/auth-context"
import { isMunicipality } from "@/lib/create-admin"
import { doubleClickGuard } from "@/lib/double-click"
import {
  LEAVE_MESSAGE,
  NO_FILTER,
  afterSave,
  checkForm,
  filterPlaces,
  formPin,
  hasUnsavedPlace,
  openForm,
  placeLine,
  placePins,
  saveErrorText,
  withNewest,
  withSavedPlace,
  type PlaceForm,
} from "@/lib/places"
import { PIN_FILL, type PinTone } from "@/lib/places-map"
import { useToast } from "@/hooks/use-toast"
import { useUnsavedChangesGuard } from "@/hooks/use-unsaved-changes"
import { navIcon } from "@/components/nav-icons"
import { PageHeader } from "@/components/page-header"
import { PlaceFormPanel } from "@/components/place-form"
import { PlaceList } from "@/components/place-list"
import { PlacesMap } from "@/components/places-map"
import { ErrorState, LoadingState } from "@/components/query-state"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { changeLoaded } from "@/lib/change-loaded"

const queryKey = getListPlacesQueryKey()

/**
 * Our own list of places, which the passenger app searches first. The same
 * page for both kinds of admin: the server gives a municipal admin only the
 * places of their own town.
 */
export default function PlacesPage() {
  const { user } = useAuth()
  const ownTown = user?.role === "municipal_admin" && isMunicipality(user.municipality) ? user.municipality : null
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { data, isLoading, isError, isFetching, refetch } = useListPlaces()
  const [filter, setFilter] = useState(NO_FILTER)
  // An object, so that a second tap on the same pin shows its row again.
  const [open, setOpen] = useState<{ id: number } | null>(null)
  const [goTo, setGoTo] = useState<{ lat: number; lon: number; seq: number } | null>(null)
  const [form, setForm] = useState<PlaceForm | null>(null)
  const openerId = useRef("")
  // List and form change places under the pointer, and on a phone the page moves to the form.
  const [guard] = useState(doubleClickGuard)
  useUnsavedChangesGuard(hasUnsavedPlace(form, ownTown), LEAVE_MESSAGE)

  const items = data?.items
  const visible = useMemo(() => filterPlaces(items ?? [], filter), [items, filter])
  const openId = open?.id ?? null
  const formOpen = form !== null
  const changedId = form?.place?.id
  // While the form is open every place is on the map, so nobody adds one twice.
  const pins = useMemo(
    () => placePins(formOpen ? (items ?? []).filter((place) => place.id !== changedId) : visible),
    [items, visible, formOpen, changedId],
  )
  const chosen = formOpen ? undefined : visible.find((place) => place.id === openId)

  // A new search or filter starts at its first hit, not where the list stood before.
  useEffect(() => {
    document.getElementById("place-rows")?.scrollTo(0, 0)
  }, [filter])

  // The chosen row comes into view inside the list. scrollIntoView would move the page too, away from the map.
  useEffect(() => {
    const row = document.getElementById(`place-${openId}`)
    const list = row?.parentElement
    if (!row || !list) return
    const at = row.getBoundingClientRect()
    const box = list.getBoundingClientRect()
    if (at.top < box.top || at.bottom > box.bottom) list.scrollTop += at.top - box.top - (box.height - at.height) / 2
  }, [open, formOpen])

  useEffect(() => {
    document.getElementById(formOpen ? "place-form-title" : openerId.current)?.focus()
  }, [formOpen])
  useLayoutEffect(() => {
    guard.switched()
  }, [guard, formOpen])

  const choose = (place: Place) => {
    setOpen({ id: place.id })
    setGoTo((last) => ({ lat: place.lat, lon: place.lon, seq: (last?.seq ?? 0) + 1 }))
  }

  const startForm = (place: Place | null, opener: string) => {
    openerId.current = opener
    if (place) choose(place)
    setForm(openForm(place, ownTown))
  }

  const change = (part: Partial<PlaceForm>) => setForm((current) => current && { ...current, ...part, error: null })

  const save = async () => {
    if (!form) return
    const checked = checkForm(withNewest(form, items ?? []))
    if ("problem" in checked) return setForm({ ...form, error: checked.problem })
    setForm({ ...form, saving: true, error: null })
    try {
      const place = await (form.place ? updatePlace(form.place.id, checked.body) : createPlace(checked.body))
      // A read that started before the save must not put the old place back.
      await queryClient.cancelQueries({ queryKey })
      changeLoaded(queryClient, { queryKey }, (list: PlacesResponse) => withSavedPlace(list, place))
      if (filterPlaces([place], filter).length === 0) setFilter(NO_FILTER) // or the saved place is not in the list
      choose(place)
      setForm((now) => afterSave(form, now, place))
      toast({ title: form.place ? "Place updated" : "Place added" })
    } catch (failure) {
      setForm((current) => current && { ...current, saving: false, error: saveErrorText(failure) })
    } finally {
      // After a failure too: the place may be saved and only the answer lost.
      void queryClient.invalidateQueries({ queryKey })
    }
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-4"
      onPointerDownCapture={guard.onPointerDownCapture}
      onClickCapture={guard.onClickCapture}
    >
      <PageHeader
        title="Places"
        icon={navIcon("/places")}
        description="Places passengers can search for when they book a c-trike."
        actions={
          <Button id="places-add" disabled={!data || formOpen} onClick={() => startForm(null, "places-add")}>
            <PlusCircle className="mr-2 h-4 w-4" aria-hidden="true" /> Add place
          </Button>
        }
      />
      {/* No data, no error and not loading: that would be a reading that waits for the connection. */}
      {(isError || (!data && !isLoading)) && (
        <ErrorState
          compact={Boolean(data)}
          title={data ? "The list could not be read again" : "The places could not be loaded"}
          message={data ? "You see the places as they were before. You can go on working." : "Check your connection and try again."}
          onRetry={() => refetch()}
          retrying={isFetching}
        />
      )}
      {(data || isLoading) && (
        <div className="flex min-h-0 flex-1 flex-col gap-4 md:min-h-[28rem] md:flex-row">
          <div
            className={cn(
              "order-2 flex flex-col overflow-hidden rounded-xl border border-card-border bg-card shadow-sm md:order-1 md:max-h-none md:min-h-0 md:w-80 md:shrink-0",
              !formOpen && "max-h-[60vh] min-h-[24rem]", // or, with large text, filters and foot leave no list
            )}
          >
            {!data ? (
              <LoadingState label="Loading the places" rows={6} className="p-4" />
            ) : form ? (
              <PlaceFormPanel
                form={form}
                ownTown={ownTown}
                area={data.area}
                onChange={change}
                onSave={() => void save()}
                onCancel={() => setForm(null)}
              />
            ) : (
              <PlaceList
                places={data.items}
                filter={filter}
                openId={openId}
                townFilter={!ownTown}
                onFilter={setFilter}
                onChoose={choose}
                onChange={startForm}
              />
            )}
          </div>
          <section
            aria-label="Map of the places"
            className="@container relative order-1 flex min-h-[420px] flex-1 flex-col overflow-hidden rounded-xl border border-card-border bg-card shadow-sm md:order-2 md:min-h-0"
          >
            {data ? (
              <>
                <PlacesMap
                  pins={pins}
                  openId={chosen ? String(chosen.id) : null}
                  draft={form && formPin(form)}
                  placing={formOpen}
                  goTo={goTo}
                  area={data.area}
                  onOpen={(id) => setOpen({ id: Number(id) })}
                  onPlace={(lat, lon) => change({ lat: lat.toFixed(7), lon: lon.toFixed(7) })}
                  className="min-h-[20rem]" // or, with large text, the legend and the hint leave no map
                />
                <MapBox place={chosen ?? null} placing={formOpen} onChange={startForm} />
              </>
            ) : (
              <div className="flex-1 bg-muted" />
            )}
            <MapLegend />
          </section>
        </div>
      )}
    </div>
  )
}

/** At the top left of the map: the chosen place, or what a tap does. */
export function MapBox({ place, placing, onChange }: {
  place: Place | null
  placing: boolean
  onChange: (place: Place, openerId: string) => void
}) {
  return (
    // As wide as the zoom buttons on the right allow. With large text on a phone the button goes below a long name.
    <div className="absolute left-3 top-3 z-10 flex max-w-[calc(100%-4.75rem)] items-center gap-x-3 gap-y-2 rounded-lg @max-[18rem]:flex-wrap border bg-card px-3 py-2 text-sm font-medium shadow-sm">
      {placing ? (
        "Tap the map where the place is. Drag the pin to move it."
      ) : place ? (
        <>
          <div className="min-w-0">
            <p className="line-clamp-4 break-words font-semibold">{place.name}</p>
            <p className="text-xs font-normal text-muted-foreground">{placeLine(place)}</p>
          </div>
          <Button id="places-map-change" type="button" variant="outline" className="shrink-0 px-3" onClick={() => onChange(place, "places-map-change")}>
            Change<span className="sr-only"> {place.name}</span>
          </Button>
        </>
      ) : (
        "Tap a pin to open the place"
      )}
    </div>
  )
}

const LEGEND: [PinTone, string][] = [["barangay", "Barangay"], ["school", "School"], ["other", "Other"], ["hidden", "Hidden"]]

function MapLegend() {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t bg-surface-sunken px-4 py-2 text-xs text-muted-foreground">
      <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
        <MapIcon className="h-3.5 w-3.5" aria-hidden="true" />
        Legend
      </span>
      {LEGEND.map(([tone, label]) => (
        <span key={tone} className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: PIN_FILL[tone] }} aria-hidden="true" />
          {label}
        </span>
      ))}
    </div>
  )
}
