import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const here = new URL(".", import.meta.url)
const read = (p: string) => readFileSync(new URL(p, here), "utf8")

test("the Loops page is the E-jeep page: runs and stops editor, no legacy route designs", () => {
  const page = read("../pages/loops.tsx")
  assert.match(page, /title="E-jeep"/)
  assert.match(page, /<EjeepStopsEditor \/>/)
  for (const gone of [/Route designs/, /New loop route/, /useListLoopRoutes/, /useCreateLoopRoute/, /useGetLoopRoute/,
    /useAssignLoopDriver/, /useUnassignLoopDriver/, /useListLoopDriverAssignments/, /RouteMapPicker/]) assert.doesNotMatch(page, gone)
})

test("the Drivers page warns about class changes and shows the class on applications", () => {
  const page = read("../pages/drivers.tsx")
  assert.match(page, /classChangeWarnings\(/)
  assert.match(page, /serviceClassLabel\(application\.serviceClass\)/)
  assert.match(page, /getAdminListEtrikeRoutesQueryKey\(\)/)
})

test("the on-demand pages are c-trike only and analytics names the e-trike km date", () => {
  const terminals = read("../pages/terminals.tsx")
  assert.match(terminals, /title="C-trike terminals"/)
  assert.doesNotMatch(terminals, /waitingByClass\.etrike/)
  assert.match(read("../pages/fare-policy.tsx"), /title="C-trike fare policy"/)
  const analytics = read("../pages/analytics.tsx")
  assert.match(analytics, /etrikeCutoverNotes\(/)
  assert.match(analytics, /etrikeGpsKmFrom/)
  const card = read("../components/environment-impact-card.tsx")
  assert.match(card, /etrikeCutoverNotes\(/)
  assert.match(card, /etrikeGpsKmFrom/)
})

test("the fare page says that the driver's road to the pickup is charged too", () => {
  const page = read("../pages/fare-policy.tsx")
  assert.doesNotMatch(page, /Google road-route distance/)
  assert.match(page, /help: "Charged for the driver's road to the pickup plus the trip\."/)
  assert.match(page, />Km charged<\/th>/)
  assert.match(page, /Km charged = driver to pickup \+ trip\./)
  // A booked ride gets its final fare with its driver, at the rates it was booked with.
  assert.doesNotMatch(page, /keep\s+their\s+fares|Existing quotes/)
  assert.match(page, /New bookings will use these rates\. Rides already booked keep theirs\./)
  assert.match(page, /Rides already booked keep\s+the rates they were booked with\./)
})

test("the e-jeep pin dialog says that passengers and drivers see the pin", () => {
  const editor = read("../components/ejeep-stops-editor.tsx")
  assert.doesNotMatch(editor, /not the pin/)
  assert.match(editor, /Passengers and drivers see this pin on their maps\. Put it where the e-jeep really stops\./)
})

test("fare page: a refused save shows the server's reason, read where this client puts it", () => {
  const page = read("../pages/fare-policy.tsx")
  assert.match(page, /error\?\.data\?\.error \?\? "Please try again\."/)
  assert.doesNotMatch(page, /error\?\.response/)
})

test("e-trike stops: the admin is told that people see the pin, not only the name", () => {
  const editor = read("../components/etrike-stops-editor.tsx")
  assert.match(editor, /Passengers and drivers see this pin on their maps\. Put it where the e-trike really stops\./)
  assert.doesNotMatch(editor, /see the stop names?\./)
})

test("a municipal admin is told that the places and the office phone number of their town are theirs too", () => {
  assert.match(read("../pages/users.tsx"), /"A municipal admin works for one town only: its drivers, shift checks, fleet map, SOS alerts and history, reports, places, and office phone number\."/)
  assert.match(read("../components/shell.tsx"), /You see and act only on this town's drivers, places and office phone number\./)
})
