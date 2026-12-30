import assert from "node:assert/strict"
import test from "node:test"
import {
  AccountDeletionAdminItemStatus,
  AppFeedbackStatus,
  DriverApplicationApprovalStatus,
  FixedLoopRunStatus,
  GisRouteCandidateStatus,
  IncidentReportSeverity,
  IncidentReportStatus,
  ShiftCheckDayStatus,
  SubscriptionStatus,
  TripStatus,
} from "@workspace/api-client-react"
import { SHIFT_STATUS_LABEL } from "./shift-checks"
import { STATUS_DISPLAY, countTone, humanizeStatus, statusDisplay, toneFromChip, type StatusDomain } from "./status-display"

const covered: Array<[StatusDomain, Record<string, string>]> = [
  ["trip", TripStatus],
  ["incidentStatus", IncidentReportStatus],
  ["incidentSeverity", IncidentReportSeverity],
  ["application", DriverApplicationApprovalStatus],
  ["shiftCheck", ShiftCheckDayStatus],
  ["fixedLoopRun", FixedLoopRunStatus],
  ["subscription", SubscriptionStatus],
  ["feedback", AppFeedbackStatus],
  ["accountDeletion", AccountDeletionAdminItemStatus],
  ["gisCandidate", GisRouteCandidateStatus],
]

test("every API status value has a label and tone", () => {
  for (const [domain, values] of covered) {
    for (const value of Object.values(values)) {
      assert.ok(
        Object.hasOwn(STATUS_DISPLAY[domain], value),
        `${domain} is missing "${value}"`,
      )
    }
  }
})

test("a ride that goes on is blue, as each step before it, and not in the colour of the brand", () => {
  for (const status of ["matched", "accepted", "arrived", "in_progress", "completing"])
    assert.equal(statusDisplay("trip", status).tone, "info", status)
  for (const status of ["boarding", "on_route"]) assert.equal(statusDisplay("fixedLoopRun", status).tone, "info", status)
})

test("shift-check labels stay the neutral Part 15 wording", () => {
  for (const [status, label] of Object.entries(SHIFT_STATUS_LABEL)) {
    assert.equal(statusDisplay("shiftCheck", status).label, label)
  }
})

test("unknown values are readable and neutral", () => {
  assert.deepEqual(statusDisplay("trip", "driver_lost"), { label: "Driver lost", tone: "neutral" })
  assert.deepEqual(statusDisplay("trip", null), { label: "Unknown", tone: "neutral" })
  assert.equal(humanizeStatus("wellness.access.granted"), "Wellness access granted")
  assert.equal(humanizeStatus("___"), "Unknown")
})

test("prototype keys are not statuses", () => {
  assert.equal(statusDisplay("trip", "constructor").tone, "neutral")
  assert.equal(statusDisplay("trip", "constructor").label, "Constructor")
})

test("countTone only colours a positive count", () => {
  assert.equal(countTone(0, "danger"), "neutral")
  assert.equal(countTone(undefined, "danger"), "neutral")
  assert.equal(countTone(2, "danger"), "danger")
})

test("toneFromChip", () => {
  assert.equal(toneFromChip("green"), "success")
  assert.equal(toneFromChip("amber"), "warning")
  assert.equal(toneFromChip("red"), "danger")
  assert.equal(toneFromChip("slate"), "neutral")
})
