/**
 * The rules and words of the page "Office phone" and of its card "The number
 * that drivers call"; the other card is in emergency-phones.ts. Pure. The server decides
 * who may change which number (`canEdit`) and what a full number is; the page
 * shows its sentence under the field and never repeats the rule.
 */
import type { OfficePhone, OfficePhoneArea, OfficePhonesResponse } from "@workspace/api-client-react"
import { clock, day } from "./dates"
import { maybeSaved } from "./request-error"

export const LEAVE_MESSAGE = "You have a phone number that is not saved. Leave this page and lose it?"
export const SAVE_FAILED_TEXT = "The number could not be saved. Check your connection and try again."

export const areaName = (area: OfficePhoneArea) => (area === "province" ? "Provincial office" : area)

/** "0917 123 4567", "078 123 4567", "02 8123 4567". Anything else is shown as it is. */
export function spacedPhone(phone: string | null): string {
  if (!phone) return ""
  const groups = /^(09\d\d)(\d{3})(\d{4})$/.exec(phone) ?? /^(02|0\d\d)(\d{3,4}?)(\d{3,4})$/.exec(phone)
  return groups ? groups.slice(1).join(" ") : phone
}

/** The area an admin works for, to know which changes were made by the other office. */
export const readerArea = ({ canEdit }: { canEdit: OfficePhoneArea[] }) => (canEdit.includes("province") ? "province" : canEdit[0])

/** Your own change shows when; a change by the other office shows who. */
export function changedLine(
  { updatedAt, updatedByArea }: { updatedAt: string | null; updatedByArea: string | null },
  now: Date,
  reader: OfficePhoneArea | undefined,
): string {
  if (updatedByArea && updatedByArea !== reader) {
    return `Changed by the ${updatedByArea === "province" ? "provincial" : updatedByArea} admin`
  }
  if (!updatedAt) return ""
  return day(updatedAt) === day(now) ? `Changed today, ${clock(updatedAt)}` : `Changed ${day(updatedAt)}`
}

type ByKey<K extends string, T> = Partial<Record<K, T>>

/**
 * What this admin did in a card, apart from the list the server sent. Each
 * number has its own key, so saving one, or reading the list again, never
 * touches what is typed in another.
 */
export interface PhoneEdits<K extends string> {
  drafts: ByKey<K, string>
  errors: ByKey<K, string>
  saving: ByKey<K, true>
  /** The `updatedAt` of a number this admin saved; it is "Saved" until it is typed in or changed by others. */
  saved: ByKey<K, { updatedAt: string | null }>
}
export type OfficePhoneEdits = PhoneEdits<OfficePhoneArea>

export const NO_EDITS: PhoneEdits<never> = { drafts: {}, errors: {}, saving: {}, saved: {} }

function without<K extends string, T>(record: ByKey<K, T>, key: K): ByKey<K, T> {
  const rest = { ...record }
  delete rest[key]
  return rest
}

export function typed<K extends string>(edits: PhoneEdits<K>, key: K, text: string): PhoneEdits<K> {
  return { ...edits, drafts: { ...edits.drafts, [key]: text }, errors: without(edits.errors, key), saved: without(edits.saved, key) }
}

export function saving<K extends string>(edits: PhoneEdits<K>, key: K): PhoneEdits<K> {
  return { ...edits, saving: { ...edits.saving, [key]: true }, errors: without(edits.errors, key) }
}

export function saved<K extends string>(edits: PhoneEdits<K>, key: K, updatedAt: string | null): PhoneEdits<K> {
  return {
    drafts: without(edits.drafts, key),
    errors: without(edits.errors, key),
    saving: without(edits.saving, key),
    saved: { ...edits.saved, [key]: { updatedAt } },
  }
}

export function saveFailed<K extends string>(edits: PhoneEdits<K>, key: K, reason: string): PhoneEdits<K> {
  return { ...edits, saving: without(edits.saving, key), errors: { ...edits.errors, [key]: reason } }
}

/** The text without the signs numbers are written with, to see if a number really changed. */
const bare = (text: string) => text.replace(/[\s.()[\]-]/g, "")

export interface PhoneField {
  value: string
  changed: boolean
  state: "idle" | "saving" | "saved"
  error: string | null
}

/** One number as it is shown now: what the server has, and what was typed and saved here. */
export function phoneField<K extends string>(
  edits: PhoneEdits<K>,
  key: K,
  { phone, updatedAt }: { phone: string | null; updatedAt: string | null },
): PhoneField {
  const draft = edits.drafts[key]
  const mine = edits.saved[key]
  const changed = draft !== undefined && bare(draft) !== bare(phone ?? "")
  return {
    value: draft ?? spacedPhone(phone),
    changed,
    state: edits.saving[key] ? "saving" : mine && mine.updatedAt === updatedAt ? "saved" : "idle",
    // The answer to a save can get lost after the number was kept: then nothing failed.
    error: (changed && edits.errors[key]) || null,
  }
}

export interface OfficePhoneRow extends PhoneField {
  area: OfficePhoneArea
  name: string
  small: string
}

/** The rows this admin may change, as they are shown now. */
export function officePhoneRows(list: OfficePhonesResponse, edits: OfficePhoneEdits, now: Date): OfficePhoneRow[] {
  return list.items
    .filter((item) => list.canEdit.includes(item.area))
    .map((item) => ({
      ...phoneField(edits, item.area, item),
      area: item.area,
      name: areaName(item.area),
      small: item.phone ? changedLine(item, now, readerArea(list)) : item.area === "province" ? "Empty" : "Empty, uses provincial",
    }))
}

export function hasUnsavedNumber(list: OfficePhonesResponse | undefined, edits: OfficePhoneEdits): boolean {
  return list !== undefined && officePhoneRows(list, edits, new Date(0)).some((row) => row.changed)
}

/** An emptied field removes the number. */
export const phoneToSend = (text: string): string | null => text.trim() || null

export function withSavedRow(list: OfficePhonesResponse | undefined, row: OfficePhone): OfficePhonesResponse | undefined {
  return list && { ...list, items: list.items.map((item) => (item.area === row.area ? row : item)) }
}

/** The server's own sentence for a refused number or area; else that it did not work, or that nobody knows. */
export function saveErrorText(error: unknown): string {
  const data = (error as { data?: { error?: unknown; code?: unknown } | null } | null)?.data
  const known = typeof data?.code === "string" && /^(OFFICE|EMERGENCY)_PHONE_/.test(data.code)
  if (known && typeof data?.error === "string") return data.error
  return maybeSaved(error) ? "It is not sure that the number was saved. Check your connection and save again." : SAVE_FAILED_TEXT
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
