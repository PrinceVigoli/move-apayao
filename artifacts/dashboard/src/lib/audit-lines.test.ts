import assert from "node:assert/strict"
import test from "node:test"
import { auditCountText, olderLines, type AuditPage } from "./audit-lines"
import type { AuditLog } from "./audit-words"

const START = Date.parse("2026-12-01T00:00:00.000Z")

/** The server: newest first, at most 100 at once, and more lines come in while somebody reads. */
function server(count: number) {
  let log: AuditLog[] = []
  const add = (n: number, minute = log.length) => {
    for (let i = 0; i < n; i++) {
      const id = log.length + 1
      const createdAt = new Date(START + (minute + i) * 60_000).toISOString()
      log = [{ id, createdAt } as AuditLog, ...log]
    }
  }
  add(count)
  const calls: [limit: number, offset: number][] = []
  return {
    add,
    calls,
    reorder: (change: (lines: AuditLog[]) => AuditLog[]) => { log = change([...log]) },
    ask: async (limit: number, offset: number) => {
      assert.ok(limit <= 100, "the server gives at most 100 lines")
      calls.push([limit, offset])
      return log.slice(offset, offset + limit)
    },
  }
}

const ids = (pages: AuditPage[]) => pages.flatMap((page) => page.lines.map((line) => line.id))
const down = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => from - i)

/** Presses "Show older lines" until there are no more. */
async function readAll({ ask }: ReturnType<typeof server>, between: () => void = () => {}) {
  const pages: AuditPage[] = []
  do {
    if (pages.length) between()
    pages.push(await olderLines(ask, pages.flatMap((page) => page.lines)))
    assert.ok(pages.length < 50, "it never ends")
  } while (!pages.at(-1)!.end)
  return pages
}

test("50 lines come at a time, and the last step says that there are no more", async () => {
  const pages = await readAll(server(120))
  assert.deepEqual(pages.map((page) => page.lines.length), [50, 50, 20])
  assert.deepEqual(ids(pages), down(120, 1))
})

test("the end is known at once, without a step that brings nothing", async () => {
  for (const count of [0, 1, 50, 100]) {
    const pages = await readAll(server(count))
    assert.equal(pages.length, Math.max(1, count / 50 | 0), `${count} lines`)
    assert.deepEqual(ids(pages), down(count, 1))
  }
})

test("no line is lost or doubled when new ones come in between two steps", async () => {
  for (const news of [1, 9, 45, 50, 130]) {
    const log = server(170)
    let done = false
    const pages = await readAll(log, () => { if (!done) log.add(news, 1000); done = true })
    // The new lines belong on top. They come when the list is read again, never under older ones.
    assert.deepEqual(ids(pages), down(170, 1), `${news} new lines`)
  }
})

test("new lines all the time do not stop anybody from reaching the end", async () => {
  const log = server(170)
  assert.deepEqual(ids(await readAll(log, () => log.add(7, 1000))), down(170, 1))
})

test("lines of one moment can change places, and each is still shown once", async () => {
  const log = server(80)
  const sameMoment = new Date(START + 29.5 * 60_000).toISOString()
  // Ids 28 to 35 were written at the same moment, and the first step ends between them.
  log.reorder((lines) => lines.map((line) => (line.id >= 28 && line.id <= 35 ? { ...line, createdAt: sameMoment } : line)))
  const first = await olderLines(log.ask, [])
  assert.equal(first.lines.at(-1)!.id, 31)
  log.reorder((lines) => [...lines.slice(0, 45), ...lines.slice(45, 53).reverse(), ...lines.slice(53)])
  const second = await olderLines(log.ask, first.lines)
  assert.deepEqual([...ids([first, second])].sort((a, b) => b - a), down(80, 1))
  assert.equal(second.end, true)
})

test("the sentence under the list says how many lines are shown or looked at", () => {
  assert.equal(auditCountText({ lines: 50, end: false }), "Showing the newest 50 lines.")
  assert.equal(auditCountText({ lines: 73, end: true }), "Showing all 73 lines. There are no older ones.")
  assert.equal(auditCountText({ lines: 1, end: true }), "Showing 1 line. There are no older ones.")
  assert.equal(auditCountText({ lines: 50, end: false, fitting: 3 }), "Search and filter look at the newest 50 lines: 3 fit.")
  assert.equal(auditCountText({ lines: 73, end: true, fitting: 1 }), "Search and filter look at all 73 lines: 1 fits. There are no older ones.")
  assert.equal(auditCountText({ lines: 50, end: false, fitting: 0 }), "Search and filter look at the newest 50 lines: none fits.")
})
