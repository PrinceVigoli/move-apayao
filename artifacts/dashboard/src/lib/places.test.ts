import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { createElement, type SyntheticEvent } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { getListPlacesQueryKey, PlaceKind, type Place, type PlacesResponse } from "@workspace/api-client-react"
import {
  KIND_LABEL,
  NO_FILTER,
  SAVE_FAILED_TEXT,
  afterSave,
  checkForm,
  filterPlaces,
  formPin,
  hasUnsavedPlace,
  isOutside,
  openForm,
  pinText,
  placeLine,
  placePins,
  placeTone,
  saveErrorText,
  withNewest,
  withSavedPlace,
  type PlaceFilter,
  type PlaceForm,
} from "./places"
import { PIN_FILL } from "./places-map"

const AREA = { lat: 18.283, lon: 121.372, radiusKm: 20 }
let nextId = 1
const place = (name: string, over: Partial<Place> = {}): Place => ({
  id: nextId++, name, otherNames: [], kind: "school", municipality: "Luna", lat: 18.32412, lon: 121.37098,
  shown: true, inServiceArea: true, updatedAt: "2026-12-28T01:00:00Z", ...over,
})
const names = (places: Place[]) => places.map((p) => p.name)

test("every kind has a name, in the order of the drawing", () => {
  assert.deepEqual(Object.values(PlaceKind).map((kind) => KIND_LABEL[kind]), [
    "Barangay", "School", "Hospital or clinic", "Office", "Church", "Market", "Store", "Fuel station", "Terminal", "Landmark", "Other",
  ])
})

test("the search wants every typed word in the name, another name, the kind, the town or \"hidden\"", () => {
  const places = [
    place("Doña Loreta Elementary School", { otherNames: ["DLES"], municipality: "Pudtol" }),
    place("Luna District Hospital", { kind: "health" }),
    place("Shell", { kind: "fuel", municipality: "Flora", shown: false }),
  ]
  const found = (search: string) => names(filterPlaces(places, { ...NO_FILTER, search }))
  assert.deepEqual(found(""), names(places))
  assert.deepEqual(found("  "), names(places))
  assert.deepEqual(found("dona SCHOOL"), ["Doña Loreta Elementary School"])
  assert.deepEqual(found("dles pudtol"), ["Doña Loreta Elementary School"])
  assert.deepEqual(found("clinic"), ["Luna District Hospital"])
  assert.deepEqual(found("fuel flóra"), ["Shell"])
  assert.deepEqual(found("hidden"), ["Shell"])
  assert.deepEqual(found("shell luna"), [])
})

test("the filters for town and kind work together with the search", () => {
  const places = [place("A"), place("B", { municipality: "Flora" }), place("C", { kind: "church" })]
  assert.deepEqual(names(filterPlaces(places, { ...NO_FILTER, town: "Luna" })), ["A", "C"])
  assert.deepEqual(names(filterPlaces(places, { search: "", town: "Luna", kind: "church" })), ["C"])
  assert.deepEqual(names(filterPlaces(places, { search: "a", town: "Flora", kind: "all" })), ["B"], "\"a\" is in Flora")
})

test("a row says kind and town, and why passengers don't see the place; the dot shows a hidden one", () => {
  assert.equal(placeLine(place("A", { municipality: "Flora" })), "School · Flora")
  assert.equal(placeLine(place("A", { kind: "landmark", shown: false })), "Landmark · Luna · hidden")
  assert.equal(placeLine(place("A", { inServiceArea: false })), "School · Luna · outside the area")
  assert.equal(placeLine(place("A", { shown: false, inServiceArea: false })), "School · Luna · hidden")
  assert.equal(placeTone(place("A")), "school")
  assert.equal(placeTone(place("A", { kind: "barangay" })), "barangay")
  assert.equal(placeTone(place("A", { kind: "market" })), "other")
  assert.equal(placeTone(place("A", { kind: "barangay", shown: false })), "hidden")
  assert.deepEqual(placePins([place("A", { id: 7, lat: 18.1, lon: 121.2 })]), [{ id: "7", lat: 18.1, lon: 121.2, tone: "school" }])
})

const filled = (over: Partial<PlaceForm> = {}): PlaceForm => ({
  ...openForm(null, null), name: "Nena's Store", kind: "store", town: "Luna", lat: "18.3276", lon: "121.37845", ...over,
})
const problem = (form: PlaceForm) => {
  const checked = checkForm(form)
  return "problem" in checked ? checked.problem : null
}

test("the first thing that is missing is said, from top to bottom", () => {
  const empty = openForm(null, null)
  assert.equal(problem(empty), "Enter a name.")
  assert.equal(problem({ ...empty, name: "  " }), "Enter a name.")
  assert.equal(problem({ ...empty, name: "A" }), "Choose a kind.")
  assert.equal(problem({ ...empty, name: "A", kind: "store" }), "Choose a town.")
  assert.equal(problem({ ...empty, name: "A", kind: "store", town: "Luna" }), "Tap the map where the place is, or type its position.")
  const numbers = "Latitude and longitude must be numbers, like 18.32412 and 121.37098."
  for (const [lat, lon] of [["18.3", ""], ["", "121.3"], ["18,3", "121.3"], ["here", "there"]]) {
    assert.equal(problem(filled({ lat, lon })), numbers, `${lat} ${lon}`)
  }
  assert.equal(problem(filled()), null)
})

test("what is sent: the name as typed, the other names one by one, numbers for the pin", () => {
  assert.deepEqual(checkForm(filled({ name: ` <b>Nena's "Store"</b> `, otherNames: "Tindahan ni Nena, , Niño ", shown: false })), {
    body: {
      name: `<b>Nena's "Store"</b>`, otherNames: ["Tindahan ni Nena", "Niño"], kind: "store", municipality: "Luna",
      lat: 18.3276, lon: 121.37845, shown: false,
    },
  })
})

test("a place that is opened and saved again stays the same", () => {
  const old = place("Barocboc Elementary School", { otherNames: ["BES", "Barocboc School"], lat: 18.1559439, lon: 121.4685338, shown: false })
  const { id, inServiceArea, updatedAt, ...body } = old
  assert.deepEqual(checkForm(openForm(old, null)), { body })
})

test("a town admin's new place is in their town", () => {
  assert.equal(openForm(null, "Luna").town, "Luna")
  assert.equal(openForm(null, null).town, "")
  assert.equal(openForm(null, null).shown, true)
})

test("the form counts as unsaved once something in it differs", () => {
  const old = place("A", { otherNames: ["B"] })
  assert.equal(hasUnsavedPlace(null, null), false)
  assert.equal(hasUnsavedPlace(openForm(null, "Luna"), "Luna"), false)
  assert.equal(hasUnsavedPlace(openForm(old, null), null), false)
  assert.equal(hasUnsavedPlace({ ...openForm(old, null), typing: true, error: "Enter a name." }, null), false)
  assert.equal(hasUnsavedPlace({ ...openForm(old, null), shown: false }, null), true)
  assert.equal(hasUnsavedPlace({ ...openForm(null, "Luna"), lat: "18.3" }, "Luna"), true)
})

test("what somebody else changed while the form was open stays, unless it was changed in the form too", () => {
  const old = place("A", { lat: 18.3, lon: 121.3 })
  const newest = { ...old, otherNames: ["B"], kind: "store" as const, lat: 18.4, lon: 121.4, shown: false }
  const sent = (change: Partial<PlaceForm>, items: Place[] = [newest]) => {
    const checked = checkForm(withNewest({ ...openForm(old, null), ...change }, items))
    return "body" in checked && checked.body
  }
  const body = { name: "A", otherNames: ["B"], kind: "store", municipality: "Luna", lat: 18.4, lon: 121.4, shown: false }
  assert.deepEqual(sent({ name: "A new" }), { ...body, name: "A new" })
  assert.deepEqual(sent({ kind: "church" }), { ...body, kind: "church" })
  assert.deepEqual(sent({ lat: "18.5" }), { ...body, lat: 18.5, lon: 121.3 }, "the pin is one thing, never half of each")
  assert.deepEqual(sent({}, []), { ...body, otherNames: [], kind: "school", lat: 18.3, lon: 121.3, shown: true }, "the server says if the place is gone")
  assert.deepEqual(withNewest(filled(), [newest]), filled(), "a new place")
})

test("the form closes after a save, but not when the pin was moved meanwhile", () => {
  const sent = filled({ saving: true })
  const saved = place("Nena's Store", { kind: "store", lat: 18.3276, lon: 121.37845 })
  assert.equal(afterSave(sent, sent, saved), null)
  assert.equal(afterSave(sent, null, saved), null)
  assert.deepEqual(afterSave(sent, { ...sent, lat: "18.33" }, saved), { ...openForm(saved, null), lat: "18.33" })
})

test("the pin of the form in words", () => {
  const old = place("A")
  assert.equal(pinText(openForm(null, null)), "No pin yet. Tap the map.")
  assert.equal(pinText(filled({ lat: "18", lon: "" })), "No pin yet. Tap the map.")
  assert.equal(pinText(filled({ lat: "18.3241234", lon: "121.3709812" })), "Pin at 18.32412, 121.37098")
  assert.equal(pinText(openForm(old, null)), "Pin at 18.32412, 121.37098")
  assert.equal(pinText({ ...openForm(old, null), lat: "18.33" }), "Pin moved to 18.33000, 121.37098")
  assert.deepEqual(formPin(filled()), { lat: 18.3276, lon: 121.37845 })
  assert.equal(formPin(filled({ lat: "x" })), null)
})

test("outside is what lies further from the middle than the server allows", () => {
  // One degree of latitude is 111.195 km on a sphere of 6371.0088 km.
  const north = (km: number) => ({ lat: AREA.lat + km / 111.19508, lon: AREA.lon })
  assert.equal(isOutside(north(19.999), AREA), false)
  assert.equal(isOutside(north(20.001), AREA), true)
  assert.equal(isOutside({ lat: AREA.lat, lon: AREA.lon + 0.18 }, AREA), false, "19 km to the east")
  assert.equal(isOutside({ lat: AREA.lat, lon: AREA.lon + 0.2 }, AREA), true, "21 km to the east")
})

test("a saved place takes the place of the old one, a new one comes in by name", () => {
  const a = place("A"), c = place("C")
  const list: PlacesResponse = { items: [a, c], area: AREA }
  assert.deepEqual(names(withSavedPlace(list, place("B"))!.items), ["A", "B", "C"])
  assert.deepEqual(names(withSavedPlace(list, { ...a, name: "D" })!.items), ["C", "D"])
  assert.equal(withSavedPlace(undefined, a), undefined)
})

test("the server's own sentence for a refused place; anything else asks to try again", () => {
  const taken = "Luna already has a place with this name. It is hidden: show it again instead."
  assert.equal(saveErrorText({ status: 409, data: { error: taken, code: "PLACE_NAME_TAKEN" } }), taken)
  for (const error of [{ status: 500, data: { error: "Internal server error" } }, new TypeError("Failed to fetch"), { status: 403, data: { error: "Forbidden" } }, null]) {
    assert.equal(saveErrorText(error), SAVE_FAILED_TEXT)
  }
  assert.equal(SAVE_FAILED_TEXT, "The place could not be saved. Check your connection and try again.")
})

type Press = (event?: unknown) => void
const choose = (parts: ReturnType<typeof elementsIn>, trigger: string, value: string) => {
  const select = parts.find((e) => e.props.onValueChange && elementsIn(e).some((c) => c.props.id === trigger || c.props["aria-label"] === trigger))!
  ;(select.props.onValueChange as (value: string) => void)(value)
}
const plain = (html: string) => html.replaceAll("&#x27;", "'").replaceAll("&quot;", '"')

async function list(places: Place[], over: { filter?: typeof NO_FILTER; openId?: number; townFilter?: boolean } = {}) {
  const { PlaceList } = await import("../components/place-list")
  const calls: unknown[][] = []
  const props = {
    places, filter: NO_FILTER, openId: null, townFilter: true, ...over,
    onFilter: (filter: unknown) => calls.push(["filter", filter]),
    onChoose: (p: Place) => calls.push(["choose", p.name]),
    onChange: (p: Place, opener: string) => calls.push(["change", p.name, opener]),
  }
  const html = plain(renderToStaticMarkup(createElement(PlaceList, props)))
  return { html, parts: elementsIn(PlaceList(props)), calls }
}

test("the list: count, rows with two buttons of their own, and how many passengers don't see", async () => {
  const places = [
    place("Balluyan", { id: 1, municipality: "Flora" }),
    place("Shell", { id: 2, kind: "fuel", shown: false }),
    place("Kabugao Municipal Hall", { id: 3, kind: "office", municipality: "Kabugao", inServiceArea: false }),
  ]
  const { html, parts, calls } = await list(places, { openId: 2 })
  assert.match(html, /All places<\/h2><span[^>]*>3<\/span>/)
  assert.match(html, /placeholder="Name, kind or town…"/)
  assert.match(html, /aria-label="Filter by town"/)
  assert.match(html, /aria-label="Filter by kind"/)
  assert.match(html, /School · Flora/)
  assert.match(html, /Fuel station · Luna · hidden/)
  assert.match(html, /1 shown in the app, /)

  const [first, second] = html.split("<li ").slice(1)
  assert.ok(first!.includes(`background-color:${PIN_FILL.school}`))
  assert.ok(second!.includes(`background-color:${PIN_FILL.hidden}`))
  assert.doesNotMatch(first!, /bg-primary\/10/)
  assert.match(second!, /bg-primary\/10/, "the chosen row is marked")

  const rows = parts.filter((e) => e.props["aria-pressed"] !== undefined)
  assert.deepEqual(rows.map((e) => e.props["aria-pressed"]), [false, true, false])
  ;(rows[0]!.props.onClick as Press)()
  const pencil = parts.find((e) => e.props["aria-label"] === "Change Balluyan")!
  ;(pencil.props.onClick as Press)()
  const hidden = parts.find((e) => e.type === "button" && textOf(e) === "1 hidden")!
  ;(hidden.props.onClick as Press)()
  const outside = parts.find((e) => e.type === "button" && textOf(e) === "1 outside the area")!
  ;(outside.props.onClick as Press)()
  assert.deepEqual(calls, [
    ["choose", "Balluyan"],
    ["change", "Balluyan", pencil.props.id],
    ["filter", { search: "hidden", town: "all", kind: "all" }],
    ["filter", { search: "outside the area", town: "all", kind: "all" }],
  ])
  assert.deepEqual(names(filterPlaces(places, { ...NO_FILTER, search: "outside the area" })), ["Kabugao Municipal Hall"])
})

test("each new search or filter gives a new list, which starts at its first hit", async () => {
  const { PlaceList } = await import("../components/place-list")
  const props = { places: [place("Balluyan")], openId: null, townFilter: true, onFilter() {}, onChoose() {}, onChange() {} }
  const listKey = (filter: PlaceFilter) => elementsIn(PlaceList({ ...props, filter })).find((e) => e.type === "ul")!.key
  const filters: PlaceFilter[] = [NO_FILTER, { ...NO_FILTER, search: "b" }, { ...NO_FILTER, town: "Luna" }, { ...NO_FILTER, kind: "school" }]
  assert.equal(new Set(filters.map(listKey)).size, 4)
  assert.equal(listKey({ ...NO_FILTER }), listKey(NO_FILTER), "or it would jump to the top while someone reads it")
})

test("a filtered list says how many of all, and that nothing fits", async () => {
  const places = [place("Balluyan"), place("Shell")]
  const some = await list(places, { filter: { ...NO_FILTER, search: "shell" } })
  assert.match(some.html, />1 of 2</)
  assert.doesNotMatch(some.html, /Balluyan/)
  assert.match(some.html, /2 shown in the app</, "the foot counts all places")
  const none = await list(places, { filter: { ...NO_FILTER, search: "xyz" } })
  assert.match(none.html, />0 of 2</)
  assert.match(none.html, /No places match/)
})

test("the search and each filter change their own part and keep the others", async () => {
  const filter = { search: "b", town: "Flora", kind: "school" } as const
  const { parts, calls } = await list([place("Balluyan")], { filter })
  ;(parts.find((e) => e.props.placeholder === "Name, kind or town…")!.props.onValueChange as (text: string) => void)("ba")
  choose(parts, "Filter by town", "Luna")
  choose(parts, "Filter by kind", "all")
  assert.deepEqual(calls, [["filter", { ...filter, search: "ba" }], ["filter", { ...filter, town: "Luna" }], ["filter", { ...filter, kind: "all" }]])
})

test("a town admin has no filter for towns", async () => {
  const { html } = await list([place("Balluyan")], { townFilter: false })
  assert.doesNotMatch(html, /Filter by town/)
  assert.match(html, /Filter by kind/)
})

test("a name with signs stays text in the list, the form and the box on the map", async () => {
  const name = `<b>Nena's "Store"</b>`
  const odd = place(name)
  const { MapBox } = await import("../pages/places")
  const box = plain(renderToStaticMarkup(createElement(MapBox, { place: odd, placing: false, onChange() {} })))
  for (const html of [(await list([odd])).html, (await form(openForm(odd, null))).html, box]) {
    assert.ok(html.includes(`&lt;b&gt;Nena's "Store"&lt;/b&gt;`))
    assert.doesNotMatch(html, /<b>/)
  }
})

async function form(state: PlaceForm, ownTown: "Luna" | null = null) {
  const { PlaceFormPanel } = await import("../components/place-form")
  const calls: unknown[][] = []
  const props = {
    form: state, ownTown, area: AREA,
    onChange: (change: unknown) => calls.push(["change", change]),
    onSave: () => calls.push(["save"]),
    onCancel: () => calls.push(["cancel"]),
  }
  const html = plain(renderToStaticMarkup(createElement(PlaceFormPanel, props)))
  const parts = elementsIn(PlaceFormPanel(props))
  const submit = () => (parts.find((e) => e.type === "form")!.props.onSubmit as Press)({ preventDefault() {} })
  return { html, parts, calls, submit }
}

test("the form: its words, and a label for every field", async () => {
  const { html } = await form({ ...openForm(null, null), typing: true })
  for (const text of ["Add a place", "Everybody can see this list. No private homes, nothing copied from Google.", "Other names people use", "(not needed, comma between two)",
    "No pin yet. Tap the map.", "Type it", "Latitude", "Longitude", "Shown in the app", "Switch off to hide a place. Nothing is lost.", "Cancel", "Add place"]) {
    assert.ok(html.includes(text), text)
  }
  const ids = [...html.matchAll(/<(?:input|button)[^>]* id="([^"]+)"/g)].map((m) => m[1]!)
  assert.equal(ids.length, 7, "name, other names, kind, town, latitude, longitude, switch")
  for (const id of ids) assert.ok(html.includes(`for="${id}"`), `label for ${id}`)
  for (const m of html.matchAll(/aria-(?:describedby|labelledby|controls)="([^"]+)"/g)) {
    for (const id of m[1]!.split(" ")) if (id.startsWith("place-")) assert.ok(html.includes(`id="${id}"`), id)
  }
  const old = await form(openForm(place("Balluyan"), null))
  assert.match(old.html, /Change a place/)
  assert.match(old.html, /Save changes/)
  assert.doesNotMatch(old.html, /Latitude/)
})

test("a town admin sees their town as text", async () => {
  const { html } = await form(openForm(null, "Luna"), "Luna")
  assert.match(html, />Luna</)
  assert.doesNotMatch(html, /id="place-town"/)
})

test("what is missing is an alert above the buttons", async () => {
  const { html } = await form({ ...openForm(null, null), error: "Enter a name." })
  assert.match(html, /role="alert"[^>]*>Enter a name\.</)
  assert.ok(html.indexOf('role="alert"') < html.indexOf(">Cancel<"))
  assert.doesNotMatch((await form(openForm(null, null))).html, /role="alert"/)
})

test("a pin outside the area may be saved, with a note", async () => {
  const note = /Passengers can't book there yet/
  const outside = filled({ lat: "17.9", lon: "121.1" })
  assert.match((await form(outside)).html, note)
  assert.equal(problem(outside), null)
  assert.doesNotMatch((await form(filled())).html, note)
  assert.doesNotMatch((await form(openForm(null, null))).html, note)
})

test("typing, choosing and saving are told to the page; a second press while saving sends nothing", async () => {
  const { parts, calls, submit } = await form(filled({ typing: true }))
  const field = (id: string) => parts.find((e) => e.props.id === id)!
  for (const id of ["place-name", "place-other-names", "place-lat", "place-lon"]) (field(id).props.onChange as Press)({ target: { value: id } })
  choose(parts, "place-kind", "church")
  choose(parts, "place-town", "Flora")
  ;(field("place-shown").props.onCheckedChange as (on: boolean) => void)(false)
  ;(parts.find((e) => e.props["aria-expanded"] !== undefined)!.props.onClick as Press)()
  submit()
  ;(parts.find((e) => textOf(e) === "Cancel" && e.props.onClick)!.props.onClick as Press)()
  assert.deepEqual(calls, [
    ["change", { name: "place-name" }], ["change", { otherNames: "place-other-names" }], ["change", { lat: "place-lat" }], ["change", { lon: "place-lon" }],
    ["change", { kind: "church" }], ["change", { town: "Flora" }], ["change", { shown: false }], ["change", { typing: false }], ["save"], ["cancel"],
  ])

  const busy = await form(filled({ saving: true, typing: true }))
  assert.match(busy.html, /Saving…/)
  assert.equal(busy.html.match(/readOnly=""/gi)?.length, 4, "nothing is typed that the save would lose")
  assert.deepEqual(busy.parts.filter((e) => e.props.onValueChange || e.props.onCheckedChange).map((e) => e.props.disabled), [true, true, true], "kind, town, switch")
  busy.submit()
  ;(busy.parts.find((e) => textOf(e) === "Cancel" && e.props.onClick)!.props.onClick as Press)()
  assert.deepEqual(busy.calls, [])
})

async function page(role: "admin" | "municipal_admin", data?: PlacesResponse, failed = false) {
  const user = { id: "u", email: "a@example.com", role, municipality: role === "admin" ? null : "Luna" }
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: { getItem: () => JSON.stringify(user) } })
  const { default: Page } = await import("../pages/places")
  const { AuthProvider } = await import("./auth-context")
  const client = new QueryClient({ defaultOptions: { queries: { retryOnMount: false } } })
  const queryKey = getListPlacesQueryKey()
  if (data) client.setQueryData(queryKey, data)
  if (failed) client.getQueryCache().build(client, { queryKey }).setState({ status: "error", error: new Error("Failed to fetch") })
  return plain(renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, createElement(Page)))))
}

test("the page: first loading without a map, then list, map and legend", async () => {
  const loading = await page("admin")
  assert.match(loading, /Loading the places/)
  assert.doesNotMatch(loading, /aria-label="Map\./)
  const html = await page("admin", { items: [place("Balluyan")], area: AREA })
  assert.equal(html.split("<h1").length - 1, 1)
  for (const text of ["Places passengers can search for when they book a c-trike.", "Add place", "Balluyan", "Filter by town", 'aria-label="Map.',
    "Tap a pin to open the place", "Legend", "Barangay", "School", "Other", "Hidden"]) assert.ok(html.includes(text), text)
  assert.match(html, /<section aria-label="Map of the places" class="[^"]* order-1 /, "on a phone the map comes first")
  assert.match(html, /<div class="order-2 /)
  for (const [tone, word] of [["barangay", "Barangay"], ["school", "School"], ["other", "Other"], ["hidden", "Hidden"]] as const) {
    assert.ok(html.includes(`background-color:${PIN_FILL[tone]}" aria-hidden="true"></span>${word}`), word)
  }
  assert.doesNotMatch(await page("municipal_admin", { items: [place("Balluyan")], area: AREA }), /Filter by town/)
})

test("a list that is not there says so, also while the computer is offline; one that is there stays", async (t) => {
  const failed = await page("admin", undefined, true)
  t.after(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  for (const html of [failed, await page("admin")]) {
    assert.match(html, /role="alert".*The places could not be loaded.*Try again/)
    assert.doesNotMatch(html, /Loading the places|Legend/)
  }
  const again = await page("admin", { items: [place("Balluyan")], area: AREA }, true)
  assert.match(again, /role="alert".*The list could not be read again.*Try again.*Balluyan.*Legend/)
})

test("the box on the map: the chosen place, or what a tap does", async () => {
  const { MapBox } = await import("../pages/places")
  const box = (chosen: Place | null, placing: boolean) => renderToStaticMarkup(createElement(MapBox, { place: chosen, placing, onChange() {} }))
  assert.match(box(null, false), /Tap a pin to open the place/)
  assert.match(box(place("Balluyan"), false), /Balluyan.*School · Luna.*<button[^>]*id="places-map-change"[^>]*>Change</)
  assert.match(box(place("Balluyan"), true), /Tap the map where the place is\. Drag the pin to move it\./)
  assert.doesNotMatch(box(place("Balluyan"), true), /Balluyan/)
  const chosen = place("Balluyan"), calls: unknown[][] = []
  const change = elementsIn(MapBox({ place: chosen, placing: false, onChange: (...call) => calls.push(call) })).find((e) => e.props.onClick)!
  ;(change.props.onClick as Press)()
  assert.deepEqual(calls, [[chosen, change.props.id]])
})

test("the second click of a double click does nothing: list and form change places under it", async () => {
  const { stopSecondClick } = await import("../pages/places")
  const stopped = (timeStamp: number) => {
    const calls: string[] = []
    const event = { timeStamp, preventDefault: () => calls.push("default"), stopPropagation: () => calls.push("propagation") }
    stopSecondClick(event as unknown as SyntheticEvent, 1000)
    return calls.join()
  }
  assert.equal(stopped(1150), "default,propagation")
  assert.equal(stopped(980), "default,propagation", "clicked while the form was still being drawn")
  assert.equal(stopped(1601), "")
  const source = readFileSync(new URL("../pages/places.tsx", import.meta.url), "utf8")
  assert.match(source, /onPointerDownCapture=\{stopSecond\}\s+onClickCapture=\{stopSecond\}/, "around the map and the form")
})

test("the page asks before an unsaved form is left, and reading the list never touches the form", () => {
  const source = readFileSync(new URL("../pages/places.tsx", import.meta.url), "utf8")
  assert.match(source, /useUnsavedChangesGuard\(hasUnsavedPlace\(form, ownTown\), LEAVE_MESSAGE\)/)
  assert.match(source, /cancelQueries\(\{ queryKey \}\)[\s\S]*setQueryData[\s\S]*finally[\s\S]*invalidateQueries/)
  assert.match(source, /checkForm\(withNewest\(form, /)
  assert.match(source, /setForm\(\(now\) => afterSave\(form, now, place\)\)/)
  // The form is filled when it is opened, from the row that was pressed, and nowhere else.
  assert.equal(source.split("openForm(").length - 1, 1)
  const effects = source.split("useEffect(").slice(1).map((text) => text.slice(0, text.indexOf("}, [")))
  assert.equal(effects.length, 2)
  for (const effect of effects) assert.doesNotMatch(effect, /setForm/)
  assert.doesNotMatch(source, /google/i)
})
