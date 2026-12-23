import assert from "node:assert/strict"
import test from "node:test"
import { classChangeWarnings } from "./service-class"

const ASSIGN = "Assign them to a route on the E-trike routes page. Until then the app shows them no route."
const REMOVED = "They are removed from their e-trike route."
const OFFLINE = "If they are online, they are taken offline now."

test("class changes name the app to use and the route effect", () => {
  assert.deepEqual(classChangeWarnings("ctrike", "ctrike", "Ana"), [])
  assert.deepEqual(classChangeWarnings("etrike", "ctrike", "Ana"), ["Ana must sign in to the MOVE C-trike Driver app from now on, not the MOVE LGU Driver app.", OFFLINE, REMOVED])
  assert.deepEqual(classChangeWarnings("ctrike", "etrike", "Ana"), ["Ana must sign in to the MOVE LGU Driver app from now on, not the MOVE C-trike Driver app.", OFFLINE, ASSIGN])
  assert.deepEqual(classChangeWarnings("ejeep", "etrike", "Ana"), ["Ana keeps the MOVE LGU Driver app, which switches to its e-trike mode.", ASSIGN])
  assert.deepEqual(classChangeWarnings("etrike", "ejeep", "Ana"), ["Ana keeps the MOVE LGU Driver app, which switches to its e-jeep mode.", REMOVED])
  assert.deepEqual(classChangeWarnings("ejeep", "ctrike", "Ana"), ["Ana must sign in to the MOVE C-trike Driver app from now on, not the MOVE LGU Driver app.", OFFLINE])
})

test("the offline line follows A1 R12: only a change of app ends the shift", () => {
  for (const [from, to] of [["etrike", "ctrike"], ["ctrike", "etrike"], ["ejeep", "ctrike"], ["ctrike", "ejeep"]] as const)
    assert.ok(classChangeWarnings(from, to, "Ana").includes(OFFLINE), `${from} → ${to}`)
  for (const [from, to] of [["ejeep", "etrike"], ["etrike", "ejeep"], ["ctrike", "ctrike"]] as const)
    assert.ok(!classChangeWarnings(from, to, "Ana").includes(OFFLINE), `${from} → ${to}`)
})
