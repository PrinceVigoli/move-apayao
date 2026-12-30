/**
 * Driver approval helpers (Part 14, Task 37): the 409 copy for
 * `PATCH /admin/drivers/:id/approval`, and a single-flight guard so a double
 * click never sends two approval requests. Pure, so they are tested without a
 * browser.
 *
 * The server refuses a revoke with 409 while the driver has an active trip
 * (`activeTripId`), an open walk-up trip (`activeWalkUpId`) or an e-jeep run
 * in progress (`activeRunId`). Out of scope is 404, never 403, so a municipal
 * admin can't probe other towns.
 */

import { failedTitle, requestErrorText } from "./request-error"

export type ApprovalStatus = "approved" | "rejected" | "revoked"

export interface ApprovalErrorCopy {
  title: string
  description: string
}

interface ErrorLike {
  status?: unknown
  data?: unknown
}

function readId(data: Record<string, unknown>, key: string): string | null {
  const value = data[key]
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  if (typeof value === "string" && value.trim()) return value.trim()
  return null
}

/**
 * The toast copy for a failed approval request. `provincial` is true for
 * provincial admins. The dashboard has no force-close control, so nobody is
 * pointed at one: a provincial admin is told to ask the technical team to close
 * a stuck trip, and a municipal admin to ask the provincial office.
 */
export function approvalErrorCopy(error: unknown, options: { provincial: boolean }): ApprovalErrorCopy {
  const e = (error && typeof error === "object" ? error : {}) as ErrorLike
  const status = typeof e.status === "number" ? e.status : null
  const data = (e.data && typeof e.data === "object" ? e.data : {}) as Record<string, unknown>
  const serverMessage = typeof data.error === "string" && data.error.trim() ? data.error.trim() : null

  if (status === 409) {
    const runId = readId(data, "activeRunId")
    if (runId) {
      return {
        title: "E-jeep trip in progress",
        description: `This driver is on E-jeep trip #${runId}. You can revoke access once it has ended.`,
      }
    }
    const tripId = readId(data, "activeTripId")
    if (tripId) {
      return {
        title: "Driver is on an active trip",
        description: options.provincial
          ? `This driver is on trip #${tripId}. Wait for it to end, then try again. If it is stuck, ask the technical team to close it.`
          : `This driver is on trip #${tripId}. Wait for it to end, then try again. Ask the provincial office if the trip is stuck.`,
      }
    }
    const walkUpId = readId(data, "activeWalkUpId")
    if (walkUpId) {
      return {
        title: "A ride from the road has not ended",
        description: options.provincial
          ? `This driver has a ride from the road that has not ended (#${walkUpId}). Wait for it to end, then try again. If it is stuck, ask the technical team to close it.`
          : `This driver has a ride from the road that has not ended (#${walkUpId}). Wait for it to end, then try again. Ask the provincial office if it is stuck.`,
      }
    }
    return {
      title: "Could not update driver access",
      description: serverMessage ?? "The driver's status changed. Refresh and try again.",
    }
  }
  if (status === 404) {
    return {
      title: "Driver not found",
      description: "This driver is no longer in your list. Refresh and try again.",
    }
  }
  if (status === 403) {
    return {
      title: "Not allowed",
      description: "Your role can't change this driver's access.",
    }
  }
  return {
    title: failedTitle(error, "Could not update driver access", "the driver's access was changed"),
    description: requestErrorText(error),
  }
}

/** A revoke or reject needs a reason of at least this many characters (server rule). */
export const MIN_REASON_LENGTH = 10

export function approvalReasonValid(status: ApprovalStatus, reason: string): boolean {
  return status === "approved" || reason.trim().length >= MIN_REASON_LENGTH
}

/**
 * Wraps an async action so a second call while the first is running returns
 * the same promise instead of starting another request.
 */
export function singleFlight<A extends unknown[], R>(fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  let inFlight: Promise<R> | null = null
  return (...args: A) => {
    if (inFlight) return inFlight
    const run = (async () => fn(...args))()
    inFlight = run
    void run.then(
      () => {
        inFlight = null
      },
      () => {
        inFlight = null
      },
    )
    return run
  }
}
