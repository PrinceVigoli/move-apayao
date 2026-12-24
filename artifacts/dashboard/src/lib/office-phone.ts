/**
 * The "Office phone" page's rules and words. Pure. The server decides who may
 * change which number (`canEdit`) and what a full number is; the page shows
 * its sentence under the field and never repeats the rule.
 */
import type { OfficePhone, OfficePhoneArea, OfficePhonesResponse } from "@workspace/api-client-react"

export const LEAVE_MESSAGE = "You have an office phone number that is not saved. Leave this page and lose it?"
export const SAVE_FAILED_TEXT = "The number could not be saved. Check your connection and try again."

export const areaName = (area: OfficePhoneArea) => (area === "province" ? "Provincial office" : area)

/** "0917 123 4567", "078 123 4567", "02 8123 4567". Anything else is shown as it is. */
export function spacedPhone(phone: string | null): string {
  if (!phone) return ""
  const groups = /^(09\d\d)(\d{3})(\d{4})$/.exec(phone) ?? /^(02|0\d\d)(\d{3,4}?)(\d{3,4})$/.exec(phone)
  return groups ? groups.slice(1).join(" ") : phone
}

const manilaDay = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Manila" })
const manilaTime = new Intl.DateTimeFormat("en-PH", { hour: "numeric", minute: "2-digit", timeZone: "Asia/Manila" })

/** Your own change shows when; a change by the other office shows who. */
function smallLine(item: OfficePhone, now: Date, reader: OfficePhoneArea | undefined): string {
  if (!item.phone) return item.area === "province" ? "Empty" : "Empty, uses provincial"
  if (item.updatedByArea && item.updatedByArea !== reader) {
    return `Changed by the ${item.updatedByArea === "province" ? "provincial" : item.updatedByArea} admin`
  }
  if (!item.updatedAt) return ""
  const at = new Date(item.updatedAt)
  const day = manilaDay.format(at)
  return day === manilaDay.format(now) ? `Changed today, ${manilaTime.format(at)}` : `Changed ${day}`
}

type ByArea<T> = Partial<Record<OfficePhoneArea, T>>

/**
 * What this admin did on the page, apart from the list the server sent. Each
 * area is on its own, so saving one row, or reading the list again, never
 * touches what is typed in another.
 */
export interface OfficePhoneEdits {
  drafts: ByArea<string>
  errors: ByArea<string>
  saving: ByArea<true>
  /** The `updatedAt` of the row this admin saved; it is "Saved" until the row is typed in or changed by others. */
  saved: ByArea<{ updatedAt: string | null }>
}

export const NO_EDITS: OfficePhoneEdits = { drafts: {}, errors: {}, saving: {}, saved: {} }

function without<T>(record: ByArea<T>, area: OfficePhoneArea): ByArea<T> {
  const { [area]: _, ...rest } = record
  return rest as ByArea<T>
}

export function typed(edits: OfficePhoneEdits, area: OfficePhoneArea, text: string): OfficePhoneEdits {
  return { ...edits, drafts: { ...edits.drafts, [area]: text }, errors: without(edits.errors, area), saved: without(edits.saved, area) }
}

export function saving(edits: OfficePhoneEdits, area: OfficePhoneArea): OfficePhoneEdits {
  return { ...edits, saving: { ...edits.saving, [area]: true }, errors: without(edits.errors, area) }
}

export function saved(edits: OfficePhoneEdits, { area, updatedAt }: OfficePhone): OfficePhoneEdits {
  return {
    drafts: without(edits.drafts, area),
    errors: without(edits.errors, area),
    saving: without(edits.saving, area),
    saved: { ...edits.saved, [area]: { updatedAt } },
  }
}

export function saveFailed(edits: OfficePhoneEdits, area: OfficePhoneArea, reason: string): OfficePhoneEdits {
  return { ...edits, saving: without(edits.saving, area), errors: { ...edits.errors, [area]: reason } }
}

/** The text without the signs numbers are written with, to see if a row really changed. */
const bare = (text: string) => text.replace(/[\s.()[\]-]/g, "")

export interface OfficePhoneRow {
  area: OfficePhoneArea
  name: string
  small: string
  value: string
  changed: boolean
  state: "idle" | "saving" | "saved"
  error: string | null
}

/** The rows this admin may change, as they are shown now. */
export function officePhoneRows(list: OfficePhonesResponse, edits: OfficePhoneEdits, now: Date): OfficePhoneRow[] {
  const reader = list.canEdit.includes("province") ? "province" : list.canEdit[0]
  return list.items
    .filter((item) => list.canEdit.includes(item.area))
    .map((item) => {
      const { area } = item
      const draft = edits.drafts[area]
      const mine = edits.saved[area]
      const changed = draft !== undefined && bare(draft) !== bare(item.phone ?? "")
      return {
        area,
        name: areaName(area),
        small: smallLine(item, now, reader),
        value: draft ?? spacedPhone(item.phone),
        changed,
        state: edits.saving[area] ? "saving" : mine && mine.updatedAt === item.updatedAt ? "saved" : "idle",
        // The answer to a save can get lost after the number was kept: then nothing failed.
        error: (changed && edits.errors[area]) || null,
      }
    })
}

export function hasUnsavedNumber(list: OfficePhonesResponse | undefined, edits: OfficePhoneEdits): boolean {
  return list !== undefined && officePhoneRows(list, edits, new Date(0)).some((row) => row.changed)
}

/** An emptied field removes the number. */
export const phoneToSend = (text: string): string | null => text.trim() || null

export function withSavedRow(list: OfficePhonesResponse | undefined, row: OfficePhone): OfficePhonesResponse | undefined {
  return list && { ...list, items: list.items.map((item) => (item.area === row.area ? row : item)) }
}

/** The server's own sentence for a refused number or area; else that it did not work. */
export function saveErrorText(error: unknown): string {
  const data = (error as { data?: { error?: unknown; code?: unknown } | null } | null)?.data
  const known = typeof data?.code === "string" && data.code.startsWith("OFFICE_PHONE_")
  return known && typeof data?.error === "string" ? data.error : SAVE_FAILED_TEXT
}

/** The line under the card's title, and for a town what its drivers get while its number is empty. */
export function cardText(list: OfficePhonesResponse): { text: string; below: string | null } {
  const town = list.canEdit.includes("province") ? undefined : list.items.find((item) => list.canEdit.includes(item.area))
  if (!town) {
    return {
      text: "Drivers call this number from the app. A driver sees their town's number. If it is empty, they see the provincial number.",
      below: null,
    }
  }
  const provincial = list.items.find((item) => item.area === "province")?.phone ?? null
  return {
    text: `Drivers of ${town.area} call this number from the app.`,
    below: provincial
      ? `If you leave it empty, drivers see the provincial number: ${spacedPhone(provincial)}`
      : town.phone
        ? "If you leave it empty, drivers get no call button: the provincial number is empty too."
        : "The provincial number is empty too, so drivers get no call button.",
  }
}
