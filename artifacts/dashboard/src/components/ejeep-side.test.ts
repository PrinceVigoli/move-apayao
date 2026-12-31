import "../test-support/render"
import { buttonIn, partsOf, pressIn, wordsOf } from "../test-support/ejeep-view"
import { BENJIE, EJEEP_NOW, anEjeepDay } from "../test-support/ejeep"
import assert from "node:assert/strict"
import test from "node:test"
import { createElement, type ReactNode } from "react"
import { Router } from "wouter"
import type { EjeepDriver } from "@workspace/api-client-react"
import type { EjeepRequest } from "./ejeep-window"

const { EjeepDriverPart, EjeepStopsPart, EjeepSwitchPart } = await import("./ejeep-side")

const NOW = new Date(EJEEP_NOW)
const asked: EjeepRequest[] = []
const onAsk = (request: EjeepRequest) => void asked.push(request)
const lastAsked = () => asked.splice(0)
const driver = (over: Partial<EjeepDriver> = {}) =>
  EjeepDriverPart({ driver: { ...anEjeepDay().driver, ...over }, now: NOW, onAsk })

test("who drives the e-jeep, since when, and the number to call", () => {
  const part = driver()
  assert.deepEqual(wordsOf(part), [
    "Driver",
    "Benjie Siababa",
    "On duty since 5:48 AM",
    "0917 000 1107",
    "Change driver",
  ])
  const call = partsOf(part).find((el) => el.type === "a")
  assert.deepEqual(
    [call?.props.href, call?.props["aria-label"]],
    ["tel:09170001107", "Call 0917 000 1107, Benjie Siababa"],
  )
  pressIn(part, "Change driver")
  assert.deepEqual(lastAsked(), [{ kind: "driver" }])
})

test("a driver who is not on duty, has no number, or may not drive", () => {
  assert.deepEqual(wordsOf(driver({ onDutySince: null, phone: null })), [
    "Driver",
    "Benjie Siababa",
    "Not on duty",
    "No phone number is saved.",
    "Change driver",
  ])
  const off = driver({ onDutySince: null, problem: "account_off" })
  assert.ok(wordsOf(off).includes("This account is switched off, so nobody may drive the e-jeep."))
  assert.deepEqual(wordsOf(driver({ name: null, phone: BENJIE.phone })).slice(0, 2), ["Driver", "Name not known"])
})

test("the stops have a page of their own", () => {
  const inRouter = (node: ReactNode) => createElement(Router, { hook: () => ["/loops", () => {}] } as never, node)
  const part = EjeepStopsPart()
  assert.deepEqual(wordsOf(inRouter(part)), ["Stops and road", "Open"])
  const link = partsOf(part).find((el) => el.props.href === "/loops/stops")
  assert.equal(link?.props["aria-label"], "Open: Stops and road")
})

test("the switch says what passengers can do, and what they read while it is off", () => {
  const on = EjeepSwitchPart({ isOn: true, mayDrive: true, onAsk })
  assert.deepEqual(wordsOf(on), [
    "Passengers can book the e-jeep",
    "Switch it off when the e-jeep does not run for a longer time.",
    "Switch off",
  ])
  pressIn(on, "Switch off")
  const off = EjeepSwitchPart({ isOn: false, mayDrive: true, onAsk })
  assert.deepEqual(wordsOf(off), [
    "Passengers can't book the e-jeep",
    "They read: Your daily ride is coming soon.",
    "Switch on",
  ])
  pressIn(off, "Switch on")
  assert.deepEqual(lastAsked(), [{ kind: "switch" }, { kind: "switch" }])
})

test("switched on, but nobody may drive: passengers can't book it, and the card says what helps", () => {
  assert.deepEqual(wordsOf(EjeepSwitchPart({ isOn: true, mayDrive: false, onAsk })), [
    "Passengers can't book the e-jeep",
    "Nobody may drive it now. Choose another driver, then they can book again.",
    "Switch off",
  ])
  // Switched off is the first reason.
  assert.equal(
    wordsOf(EjeepSwitchPart({ isOn: false, mayDrive: false, onAsk }))[1],
    "They read: Your daily ride is coming soon.",
  )
})

test("on a phone the buttons are big enough for a finger", () => {
  for (const [part, name] of [
    [driver(), "Change driver"],
    [EjeepSwitchPart({ isOn: true, mayDrive: true, onAsk }), "Switch off"],
  ] as const) {
    assert.match(String(buttonIn(part, name)?.props.className), /\bh-11\b/)
  }
})
