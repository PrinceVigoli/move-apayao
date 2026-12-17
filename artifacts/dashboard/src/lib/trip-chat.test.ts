import assert from "node:assert/strict"
import test from "node:test"
import {
  ERASE_PENDING_NOTE,
  buildTranscriptItems,
  chatErrorKind,
  describeMessage,
  formatChatTime,
  mapLink,
  transcriptQueryOptions,
  quickReplyLabel,
  type ChatMessageLike,
} from "./trip-chat"

function msg(over: Partial<ChatMessageLike>): ChatMessageLike {
  return {
    id: 1,
    driverId: "d1",
    senderRole: "passenger",
    kind: "text",
    body: "hello",
    quickReplyCode: null,
    lat: null,
    lon: null,
    createdAt: "2026-12-14T17:30:00Z",
    reportIncidentIds: [],
    erasePending: false,
    ...over,
  }
}

test("times are shown on the Manila clock", () => {
  // 17:30 UTC on the 14th is 01:30 on the 15th in Manila.
  const text = formatChatTime("2026-12-14T17:30:00Z")
  assert.match(text, /15/)
  assert.match(text, /1:30:00/)
  assert.match(text, /\(Manila\)/)
  assert.equal(formatChatTime("not a date"), "—")
})

test("quick replies are labelled by sender role, with fallbacks", () => {
  assert.equal(quickReplyLabel("driver", "on_my_way", null), "I'm on my way")
  assert.equal(quickReplyLabel("passenger", "coming_out", null), "I'm coming out now")
  // A driver code sent by a passenger is not in the passenger list: use the stored body.
  assert.equal(quickReplyLabel("passenger", "on_my_way", "stored text"), "stored text")
  assert.equal(quickReplyLabel("driver", "toString", null), "toString")
})

test("each message kind is described", () => {
  assert.deepEqual(describeMessage(msg({})), { type: "text", text: "hello" })
  assert.deepEqual(
    describeMessage(msg({ kind: "quick_reply", senderRole: "driver", quickReplyCode: "arrived", body: "x" })),
    { type: "quick_reply", text: "x", label: "I've arrived at the pickup" },
  )
  const loc = describeMessage(msg({ kind: "location", body: null, lat: 18.0123456, lon: 121.1 }))
  assert.deepEqual(loc, {
    type: "location",
    coordinates: "18.01235, 121.10000",
    href: "https://www.google.com/maps?q=18.0123456,121.1",
  })
  assert.deepEqual(describeMessage(msg({ kind: "deleted", body: null })), {
    type: "deleted",
    text: "message deleted",
  })
  assert.equal(describeMessage(msg({ kind: "location", body: null })).type, "unavailable")
})

test("a rematch puts a divider where the driver changes, never before the first message", () => {
  const items = buildTranscriptItems([
    msg({ id: 3, driverId: "d2" }),
    msg({ id: 1, driverId: "d1" }),
    msg({ id: 2, driverId: "d1" }),
    msg({ id: 4, driverId: "d2" }),
  ])
  assert.deepEqual(
    items.map((i) => (i.type === "divider" ? `divider:${i.label}` : `m${i.message.id}`)),
    ["m1", "m2", "divider:New driver assigned", "m3", "m4"],
  )
  assert.deepEqual(buildTranscriptItems([]), [])
})

test("fetch errors map to the forbidden, not found and generic states", () => {
  assert.equal(chatErrorKind({ status: 403 }), "forbidden")
  assert.equal(chatErrorKind({ status: 404 }), "not_found")
  assert.equal(chatErrorKind({ status: 500 }), "error")
  assert.equal(chatErrorKind(new Error("offline")), "error")
  assert.equal(chatErrorKind(null), "error")
})

test("a quick reply shows the stored body first, with the label only when it differs", () => {
  const same = describeMessage(
    msg({ kind: "quick_reply", senderRole: "driver", quickReplyCode: "on_my_way", body: "I'm on my way" }),
  )
  assert.deepEqual(same, { type: "quick_reply", text: "I'm on my way", label: null })
  const noBody = describeMessage(msg({ kind: "quick_reply", senderRole: "passenger", quickReplyCode: "coming_out", body: null }))
  assert.deepEqual(noBody, { type: "quick_reply", text: "I'm coming out now", label: null })
  assert.equal(mapLink(1, 2), "https://www.google.com/maps?q=1,2")
  assert.match(ERASE_PENDING_NOTE, /retained as evidence until the report is closed/)
})

test("transcript query options keep one open to one audit row", () => {
  assert.equal(transcriptQueryOptions(false).enabled, false)
  assert.equal(transcriptQueryOptions(true).enabled, true)
  const o = transcriptQueryOptions(true)
  assert.equal(o.gcTime, 0)
  assert.equal(o.retry, false)
  assert.equal(o.staleTime, Infinity)
  assert.equal(o.refetchOnWindowFocus, false)
  assert.equal(o.refetchOnReconnect, false)
  assert.equal(o.refetchOnMount, false)
  assert.equal(o.refetchInterval, false)
})

test("quick reply: the standard label shows only for a known code that differs; empty body is missing", () => {
  const differs = describeMessage(
    msg({ kind: "quick_reply", senderRole: "driver", quickReplyCode: "on_my_way", body: "Papunta na ako" }),
  )
  assert.deepEqual(differs, { type: "quick_reply", text: "Papunta na ako", label: "I'm on my way" })
  const unknown = describeMessage(msg({ kind: "quick_reply", quickReplyCode: "zzz", body: "custom" }))
  assert.deepEqual(unknown, { type: "quick_reply", text: "custom", label: null })
  const empty = describeMessage(msg({ kind: "quick_reply", senderRole: "driver", quickReplyCode: "arrived", body: "" }))
  assert.deepEqual(empty, { type: "quick_reply", text: "I've arrived at the pickup", label: null })
})
