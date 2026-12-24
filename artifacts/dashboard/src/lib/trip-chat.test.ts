import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { readFileSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import {
  ERASE_PENDING_NOTE,
  createPhotoOpener,
  buildTranscriptItems,
  chatErrorKind,
  describeMessage,
  formatChatTime,
  mapLink,
  transcriptQueryOptions,
  quickReplyLabel,
  type ChatMessageLike,
  type PhotoState,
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

// ---------------------------------------------------------------- photos

// What the server stores for a photo, so older dashboards still say something.
const PHOTO = { photo: { width: 1280, height: 960 }, body: "Sent a photo. Update the app to see it." }

test("a photo is told by `photo`, before `kind`", () => {
  assert.deepEqual(describeMessage(msg(PHOTO)), { type: "photo", width: 1280, height: 960 })
  // Erased: the photo is gone and only the deleted note is left.
  assert.equal(describeMessage(msg({ kind: "deleted", body: null, photo: null })).type, "deleted")
  // A plain message from the new server (null) and from an old server (no field).
  assert.deepEqual(describeMessage(msg({ photo: null })), { type: "text", text: "hello" })
  assert.deepEqual(describeMessage(msg({})), { type: "text", text: "hello" })
})

/** The real client over a fake network; counts requests, which are audit rows. */
function photoServer(t: import("node:test").TestContext, answer: () => Response | Promise<Response>) {
  const requests: string[] = []
  t.mock.method(globalThis, "fetch", async (url: string) => {
    requests.push(url)
    return answer()
  })
  const released: string[] = []
  t.mock.method(URL, "createObjectURL", () => `blob:${requests.length}`)
  t.mock.method(URL, "revokeObjectURL", (url: string) => released.push(url))
  return { requests, released }
}
const jpeg = () => new Response(new Uint8Array([0xff, 0xd8]), { headers: { "Content-Type": "image/jpeg" } })

test("one click is one request: no load before it, and no second one while loading or shown", async (t) => {
  const server = photoServer(t, jpeg)
  const states: PhotoState[] = []
  const opener = createPhotoOpener(7, 42, (state) => states.push(state))
  assert.equal(server.requests.length, 0)
  const first = opener.open()
  await Promise.all([first, opener.open(), opener.open()])
  await opener.open()
  assert.deepEqual(server.requests, ["/api/admin/trips/7/messages/42/photo"])
  assert.deepEqual(states, [{ type: "loading" }, { type: "shown", url: "blob:1" }])
  opener.close()
  assert.deepEqual(server.released, ["blob:1"])
})

test("a failed photo says why and is asked for again only by another click", async (t) => {
  let status = 404
  const server = photoServer(t, () =>
    status === 200 ? jpeg() : Response.json({ error: "x", code: "PHOTO_NOT_FOUND" }, { status }),
  )
  const states: PhotoState[] = []
  const opener = createPhotoOpener(7, 42, (state) => states.push(state))
  await opener.open()
  assert.deepEqual(states.at(-1), { type: "error", text: "This photo was removed." })
  status = 403
  await opener.open()
  assert.deepEqual(states.at(-1), { type: "error", text: "You are not permitted to see this photo." })
  status = 500
  await opener.open()
  assert.deepEqual(states.at(-1), { type: "error", text: "The photo could not be loaded. Try again." })
  assert.equal(server.requests.length, 3)
  status = 200
  await opener.open()
  assert.equal(states.at(-1)!.type, "shown")
})

test("a page instead of a picture is an error, not a broken image", async (t) => {
  photoServer(t, () => new Response("<html></html>", { headers: { "Content-Type": "text/html" } }))
  const states: PhotoState[] = []
  await createPhotoOpener(7, 42, (state) => states.push(state)).open()
  assert.equal(states.at(-1)!.type, "error")
})

test("a picture the browser cannot draw is let go and says so", async (t) => {
  const server = photoServer(t, jpeg)
  const states: PhotoState[] = []
  const opener = createPhotoOpener(7, 42, (state) => states.push(state))
  opener.broken()
  assert.deepEqual(states, [])
  await opener.open()
  opener.broken()
  assert.deepEqual(states.at(-1), { type: "error", text: "This photo is damaged and cannot be shown." })
  assert.deepEqual(server.released, ["blob:1"])
  assert.equal(server.requests.length, 1)

  const { ChatPhotoView } = await import("../components/trip-chat-panel")
  const props = { tripId: 7, messageId: 42, sender: "Driver", width: 1280, height: 960, onOpen: () => {} }
  let broken = 0
  const view = ChatPhotoView({ ...props, state: { type: "shown", url: "blob:1" }, onBroken: () => broken++ })
  ;(elementsIn(view).find((e) => (e.type as unknown) === "img")!.props.onError as () => void)()
  assert.equal(broken, 1)
})

test("a photo that arrives after the transcript closed is dropped", async (t) => {
  const server = photoServer(t, jpeg)
  const states: PhotoState[] = []
  const opener = createPhotoOpener(7, 42, (state) => states.push(state))
  const pending = opener.open()
  opener.close()
  await pending
  assert.deepEqual(states, [{ type: "loading" }])
  assert.equal(server.requests.length, 1)
})

test("the photo in the transcript: a button first, then the picture; drawing it asks for nothing", async (t) => {
  const server = photoServer(t, jpeg)
  const { ChatPhoto, ChatPhotoView } = await import("../components/trip-chat-panel")
  const { Button } = await import("../components/ui/button")
  const props = { tripId: 7, messageId: 42, sender: "Driver", width: 1280, height: 960 }
  const html = renderToStaticMarkup(createElement(ChatPhoto, props))
  assert.match(html, /View photo/)
  assert.match(html, /Opening a photo is logged/)
  assert.doesNotMatch(html, /<img/)
  assert.equal(server.requests.length, 0)

  const view = (state: PhotoState, onOpen = () => {}) => ChatPhotoView({ ...props, state, onOpen, onBroken: () => {} })
  let clicks = 0
  const buttons = elementsIn(view({ type: "idle" }, () => clicks++)).filter((e) => (e.type as unknown) === Button)
  assert.equal(buttons.length, 1)
  assert.match(textOf(buttons[0]), /View photo/)
  ;(buttons[0]!.props.onClick as () => void)()
  assert.equal(clicks, 1)
  const shown = renderToStaticMarkup(view({ type: "shown", url: "blob:1" }))
  assert.match(shown, /<img[^>]*src="blob:1"/)
  assert.doesNotMatch(shown, /<button/)
  assert.match(renderToStaticMarkup(view({ type: "loading" })), /<button[^>]*disabled/)
})

test("wiring: the picture is never read with a query hook, which would refetch and log again", () => {
  const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8")
  for (const file of ["../components/trip-chat-panel.tsx", "./trip-chat.ts"]) {
    assert.doesNotMatch(read(file), /useGetAdminTripMessagePhoto|GetAdminTripMessagePhotoQueryOptions/)
  }
})
