import { elementsIn, textOf } from "../test-support/render"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { Router } from "wouter"
import type { DriverApplication } from "@workspace/api-client-react"

const { DriverRow, NewDrivers } = await import("./new-drivers")

// Monday, 28 December 2026, 6:12 PM in Manila, as in the drawing the owner said yes to.
const NOW = new Date("2026-12-28T10:12:00Z")
const driver = (
  fullName: string | null,
  plateNumber: string | null,
  municipality: string | null,
  createdAt: string,
  over: Partial<DriverApplication> = {},
): DriverApplication => ({
  userId: fullName?.split(" ")[0]!.toLowerCase() ?? "nobody",
  fullName,
  email: "driver@x.ph",
  phone: "0917 000 1131",
  isActive: true,
  vehicleType: "C-trike",
  capacity: 3,
  plateNumber,
  licenseNumber: "B02-26-00131",
  serviceClass: "ctrike",
  approvalStatus: "pending",
  municipality,
  createdAt,
  updatedAt: createdAt,
  ...over,
})
const NESTOR = driver("Nestor Balao", "CT-131", "Flora", "2026-12-22T02:00:00Z")
const LORNA = driver("Lorna Dayag", "CT-134", "Pudtol", "2026-12-26T02:00:00Z")
const RICO = driver("Rico Tamayo", "ET-012", "Luna", "2026-12-27T02:00:00Z", { serviceClass: "etrike" })

type Props = Parameters<typeof NewDrivers>[0]
const PROVINCE = { now: NOW, disabled: false, onDecide() {}, onTown() {} } satisfies Partial<Props>
const TOWN = { ...PROVINCE, onTown: undefined }

const markup = (applications: DriverApplication[], about: Omit<Props, "applications"> = PROVINCE) =>
  renderToStaticMarkup(
    createElement(Router, { ssrPath: "/drivers" }, createElement(NewDrivers, { applications, ...about })),
  )
/** The words of each line, from left to right. */
const lines = (...[applications, about]: Parameters<typeof markup>) =>
  [...markup(applications, about).matchAll(/<li\b.*?<\/li>/g)].map(([line]) =>
    line
      .replaceAll("&#x27;", "'")
      .split(/(?:<[^>]*>)+/)
      .filter(Boolean)
      .join(" | "),
  )

test("the list of the drawing: one calm line for each new driver", () => {
  assert.deepEqual(lines([NESTOR, LORNA, RICO]), [
    "NB | Nestor Balao | C-trike, CT-131 | Flora | Waiting since 22 December | Approve | Reject",
    "LD | Lorna Dayag | C-trike, CT-134 | Pudtol | Waiting since 26 December | Approve | Reject",
    "RT | Rico Tamayo | E-trike, ET-012 | Luna | Waiting since 27 December | Approve | Reject",
  ])
})

test("a town sees only its own drivers, so it is not told the town", () => {
  assert.deepEqual(lines([RICO], TOWN), [
    "RT | Rico Tamayo | E-trike, ET-012 | Waiting since 27 December | Approve | Reject",
  ])
})

test("everything else stands on the page of the driver: the whole line leads there, only the buttons do something else", () => {
  const html = markup([NESTOR, { ...LORNA, municipality: null }])
  const links = [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)]
  assert.deepEqual(
    links.map(([, about, words]) => [/href="([^"]*)"/.exec(about!)![1], words]),
    [
      ["/drivers/nestor", "Nestor Balao"],
      ["/drivers/lorna", "Lorna Dayag"],
    ],
  )
  for (const [, about] of links) assert.match(about!, /after:absolute after:inset-0/)
  assert.equal(html.match(/<li class="relative/g)?.length, 2, "the link covers its own line")
  // Under the cover of the link a button, or the gap between two of them, would open the page of the driver instead.
  const aboveTheLink = /class="(?:[^"]* )?relative /
  for (const [box] of html.matchAll(/<div\b[^>]*><button\b[^>]*aria-label="(?:Approve|Reject) [^>]*>/g))
    assert.match(box.slice(0, box.indexOf("><")), aboveTheLink)
  assert.match(/<button\b[^>]*aria-label="Set the municipality of [^>]*>/.exec(html)![0], aboveTheLink)
})

test("a screen reader hears whom each button is about", () => {
  const names = (one: DriverApplication) =>
    [...markup([one]).matchAll(/<button\b[^>]*aria-label="([^"]*)"/g)].map(([, name]) => name)
  assert.deepEqual(names(NESTOR), ["Approve Nestor Balao", "Reject Nestor Balao"])
  assert.deepEqual(names({ ...NESTOR, approvalStatus: "rejected" }), ["Approve Nestor Balao"])
  assert.deepEqual(names({ ...NESTOR, approvalStatus: "revoked" }), ["Restore access for Nestor Balao"])
  assert.deepEqual(names({ ...NESTOR, approvalStatus: "approved" }), ["Revoke access for Nestor Balao"])
  assert.deepEqual(names({ ...NESTOR, municipality: null }), [
    "Set the municipality of Nestor Balao",
    "Approve Nestor Balao",
    "Reject Nestor Balao",
  ])
  assert.deepEqual(names(driver(null, null, "Luna", NESTOR.createdAt)), [
    "Approve this applicant",
    "Reject this applicant",
  ])
})

test("what was decided before says when and why", () => {
  const decided = (approvalStatus: DriverApplication["approvalStatus"], reviewReason: string | null = null) => ({
    ...NESTOR,
    ...{ approvalStatus, reviewReason, reviewedAt: "2026-12-24T03:00:00Z" },
  })
  const NAME = "NB | Nestor Balao | C-trike, CT-131 | Flora"
  assert.deepEqual(
    lines([decided("approved"), decided("rejected", "The licence is not readable."), decided("revoked", "Left Luna.")]),
    [
      `${NAME} | Approved | 24 December | Revoke access`,
      `${NAME} | Rejected | 24 December | Reason: The licence is not readable. | Approve`,
      `${NAME} | Access revoked | 24 December | Reason: Left Luna. | Restore access`,
    ],
  )
})

test("what is missing is named, and the province can set the town right there", () => {
  const bare = driver(null, null, null, "2026-12-28T01:05:00Z")
  assert.deepEqual(lines([bare]), [
    "D | Unnamed applicant | C-trike, no plate number | Set municipality | Waiting since 9:05 AM | Approve | Reject",
  ])
})

test("an account that is switched off can't be approved, and the line says so", () => {
  const off = { ...NESTOR, isActive: false }
  const isOff = (one: DriverApplication) =>
    [...markup([one]).matchAll(/<button\b([^>]*)>(.*?)<\/button>/g)].map(([, about, words]) => [
      words,
      /\sdisabled=""/.test(about!),
    ])
  assert.deepEqual(isOff(off), [
    ["Approve", true],
    ["Reject", false],
  ])
  assert.match(lines([off])[0]!, /\| This account is inactive and cannot be approved\. \|/)
  assert.deepEqual(isOff({ ...off, approvalStatus: "approved" }), [["Revoke access", false]])
  assert.match(lines([{ ...off, approvalStatus: "approved" }])[0]!, /\| Inactive account \|/)
})

test("a press says who, what, and which button it was; while a window is open no other one can be opened", () => {
  const heard: unknown[] = []
  const opener = {}
  const row = (disabled: boolean) =>
    elementsIn(
      DriverRow({
        application: { ...NESTOR, municipality: null },
        now: NOW,
        disabled,
        onDecide: (...said) => heard.push(said),
        onTown: (...said) => heard.push(said),
      }),
    ).filter((el) => el.props.onClick !== undefined)
  for (const button of row(false)) (button.props.onClick as (event: object) => void)({ currentTarget: opener })
  const who = { ...NESTOR, municipality: null }
  assert.deepEqual(heard, [
    [who, opener],
    [who, "approved", opener],
    [who, "rejected", opener],
  ])
  assert.deepEqual(
    row(true).map((button) => [textOf(button), button.props.disabled]),
    [
      ["Set municipality", true],
      ["Approve", true],
      ["Reject", true],
    ],
  )
})
