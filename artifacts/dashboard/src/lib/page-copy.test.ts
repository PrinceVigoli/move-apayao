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
