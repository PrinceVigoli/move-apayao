import { elementsIn, textOf } from "../test-support/render"
import { page as browser, run } from "../test-support/mount"
import assert from "node:assert/strict"
import test, { type TestContext } from "node:test"
import { act, createElement, useState, type ReactNode, type RefObject } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { useToast } from "../hooks/use-toast"
import type { ApprovalRequest } from "./driver-approval-dialog"

const PAPERS: ApprovalRequest["papers"] = {
  ...{ vehicleType: "C-trike", vehicleColor: "green", capacity: 3, plateNumber: "CT-131" },
  ...{ licenseNumber: "B02-26-00131", phone: "0917 000 1131", municipality: "Flora" },
}

const office = { id: "a1", email: "office@x.ph", fullName: "Ana Cruz", role: "admin", municipality: null }
Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: { getItem: () => JSON.stringify(office), setItem() {}, removeItem() {} },
})

/** What the server does with a decision. Each time one new driver less waits afterwards. */
type Answer = "saved" | "refused" | "lost"
type Before = ApprovalRequest["target"]["approvalStatus"]
interface Decision {
  /** Approval: from what to what. Without it the window is the one for the town. */
  approval?: [Before, ApprovalRequest["status"]]
  button: string
  papers?: ApprovalRequest["papers"]
}
const DECISIONS: Decision[] = [
  { approval: ["pending", "approved"], button: "Approve driver" },
  { approval: ["pending", "rejected"], button: "Reject application" },
  { approval: ["approved", "revoked"], button: "Revoke access" },
  { approval: ["revoked", "approved"], button: "Restore access" },
  { button: "Save" },
]

/** One of the two windows, and behind it the number in the menu. */
async function open(t: TestContext, { approval, button, papers }: Decision, answer: Answer = "saved") {
  let waiting = 3
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit = {}) => {
    const path = new URL(url, "https://x").pathname.replace(/^\/api/, "")
    if (path === "/auth/refresh") return Response.json({ accessToken: "token", expiresIn: 900 })
    if (path === "/auth/profile") return Response.json({ user: office })
    if (init.method === "PATCH") {
      waiting = 2
      if (answer === "lost") throw new TypeError("Failed to fetch")
      if (answer === "refused") return Response.json({ error: "Somebody else was faster" }, { status: 409 })
      return Response.json({ municipality: "Flora", profile: { approvalStatus: approval?.[1] } })
    }
    const applications = { count: waiting, oldestAt: "2026-12-22T02:00:00.000Z" }
    return Response.json({ municipality: null, applications, officePhone: null, emergencyPhones: null })
  })
  const { AuthProvider } = await import("../lib/auth-context")
  const { useWaitsFeed } = await import("../lib/waits-query")
  const { useWaiting } = await import("./waits-box")
  const { DriverApprovalDialog } = await import("./driver-approval-dialog")
  const { DriverMunicipalityDialog } = await import("./driver-municipality-dialog")

  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity }, mutations: { gcTime: Infinity } } })
  const target = { userId: "d1", fullName: "Nestor Balao", approvalStatus: approval?.[0] ?? "pending" }
  const request = approval && { target, status: approval[1], papers }
  const town = { userId: "d1", name: "Nestor Balao", current: "Luna" }
  const opener: RefObject<{ isConnected: boolean; focus: () => void } | null> = { current: null }
  let inMenu: number | undefined
  let corner: ReactNode
  const window = await run(
    () => {
      corner = useToast().toasts[0]?.description
      useWaitsFeed(true, "/drivers")
      inMenu = useWaiting("/drivers")?.count
      const [isOpen, setOpen] = useState(true)
      const about = { onClose: () => setOpen(false), returnFocusRef: opener as unknown as RefObject<HTMLElement> }
      return request
        ? DriverApprovalDialog({ request: isOpen ? request : null, ...about })
        : DriverMunicipalityDialog({ target: isOpen ? town : null, ...about })
    },
    (node: ReactNode) => createElement(QueryClientProvider, { client }, createElement(AuthProvider, null, node)),
  )
  const settle = () =>
    act(async () => {
      for (let i = 0; i < 12; i++) await new Promise((resolve) => setTimeout(resolve, 1))
    })
  t.after(async () => {
    await window.end()
    client.clear()
  })
  await settle()
  const parts = () => elementsIn(window.tree())
  const fill = async (heard: "onChange" | "onValueChange", value: unknown) => {
    const field = parts().find((el) => el.props[heard] !== undefined && el.props.value !== undefined)!
    await act(async () => (field.props[heard] as (value: unknown) => void)(value))
  }
  return {
    opener,
    parts,
    inMenu: () => inMenu,
    /** The message at the edge of the page. */
    corner: () => corner,
    decide: async () => {
      if (!approval) await fill("onValueChange", "Flora")
      else if (approval[1] !== "approved") await fill("onChange", { target: { value: "The licence is not readable." } })
      const confirm = parts().find((el) => el.props.onClick !== undefined && textOf(el) === button)!
      await act(async () => (confirm.props.onClick as () => void)())
      await settle()
    },
  }
}

for (const answer of ["saved", "refused", "lost"] as const) {
  test(`after each decision about a driver the number in the menu is right at once, its answer was ${answer}`, async (t) => {
    for (const decision of DECISIONS) {
      const window = await open(t, decision, answer)
      assert.equal(window.inMenu(), 3)
      await window.decide()
      assert.equal(window.inMenu(), 2, decision.button)
      t.mock.restoreAll()
    }
  })
}

test("after the window the keyboard is on the button that opened it, or on the page when that is gone with its row", async (t) => {
  const focused: string[] = []
  Object.assign(browser, { getElementById: (id: string) => ({ focus: () => focused.push(id) }) })
  for (const decision of [DECISIONS[0], DECISIONS[4]]) {
    const { opener, parts } = await open(t, decision)
    const close = () => {
      let isHeld = false
      const content = parts().find((el) => el.props.onCloseAutoFocus !== undefined)!
      ;(content.props.onCloseAutoFocus as (event: object) => void)({ preventDefault: () => (isHeld = true) })
      return [isHeld, focused.splice(0)]
    }
    const button = { isConnected: true, focus: () => focused.push("the button") }
    opener.current = button
    assert.deepEqual(close(), [true, ["the button"]])
    button.isConnected = false
    assert.deepEqual(close(), [true, ["main-content"]], decision.button)
    t.mock.restoreAll()
  }
})

test("who writes a reason knows before and after that the driver reads it", async (t) => {
  for (const decision of DECISIONS.slice(1, 3)) {
    const window = await open(t, decision)
    const field = window.parts().find((el) => el.props.id === "review-reason")!
    assert.equal(field.props.placeholder, "Write a clear reason. The driver gets it by email and reads it in the app.")
    await window.decide()
    assert.equal(window.corner(), "The driver gets your reason by email and reads it in the app.")
    t.mock.restoreAll()
  }
})

test("before a yes or a no the window shows the papers, and names what is missing", async (t) => {
  const { Papers } = await import("./driver-approval-dialog")
  const { AlertDialogDescription } = await import("./ui/alert-dialog")
  const shown = async (decision: Decision) => {
    const { parts } = await open(t, decision)
    const list = parts().find((el) => el.type === Papers)
    // Only what stands in the description is read out when the window opens.
    const description = parts().find((el) => el.type === AlertDialogDescription)!
    assert.equal(
      elementsIn(description).some((el) => el.type === Papers),
      list !== undefined,
    )
    t.mock.restoreAll()
    if (!list) return null
    const box = Papers(list.props as unknown as Parameters<typeof Papers>[0])
    assert.match(String(box.props.className), /\btext-foreground\b/, "not in the grey of the sentence above it")
    const cells = elementsIn(box).filter(
      (el) => el.type === "dt" || el.type === "dd",
    )
    return cells.map(textOf).join(" | ")
  }
  const yes: Decision = { approval: ["pending", "approved"], button: "Approve driver", papers: PAPERS }
  const papers =
    "Vehicle | Green C-trike, 3 seats | Plate number | CT-131 | Licence number | B02-26-00131 | Phone | 0917 000 1131 | Municipality | Flora"
  assert.equal(await shown(yes), papers)
  // The reason for a no is often a paper: the wrong plate, a licence that is missing.
  assert.equal(await shown({ ...yes, approval: ["pending", "rejected"] }), papers)
  assert.equal(
    await shown({
      ...yes,
      papers: {
        vehicleType: "Habal-habal",
        capacity: 1,
        plateNumber: null,
        licenseNumber: "",
        phone: null,
        municipality: null,
      },
    }),
    "Vehicle | Habal-habal, 1 seat | Plate number | Not provided | Licence number | Not provided | Phone | Not provided | Municipality | Not provided",
  )
  // The page of the driver shows them already, and access is taken away for what somebody did.
  assert.equal(await shown({ ...yes, papers: undefined }), null)
  assert.equal(await shown({ ...yes, approval: ["approved", "revoked"] }), null)
})
