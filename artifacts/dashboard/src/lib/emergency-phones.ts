/**
 * The rules and words of the card "Police, rescue team and hospital" on the
 * page "Phone numbers". Pure. Which number the office gets to see on the page
 * of an SOS is in sos-words.ts (helpNumbers).
 */
import {
  OfficePhoneArea,
  type EmergencyPhone,
  type EmergencyPhoneKind,
  type EmergencyPhonesResponse,
} from "@workspace/api-client-react"
import { changedLine, phoneField, phoneToSend, readerArea, type PhoneEdits, type PhoneField } from "./office-phone"

export type EmergencyPhoneKey = `${OfficePhoneArea}/${EmergencyPhoneKind}`
export type EmergencyPhoneEdits = PhoneEdits<EmergencyPhoneKey>

const KINDS = [
  ["police", "Police"],
  ["rescue", "Rescue team"],
  ["hospital", "Hospital"],
] as const satisfies readonly (readonly [EmergencyPhoneKind, string])[]

/** "The numbers of the province", "The numbers of Luna". */
export const ownerName = (area: OfficePhoneArea) => (area === "province" ? "the province" : area)

export interface EmergencyField extends PhoneField {
  key: EmergencyPhoneKey
  kind: EmergencyPhoneKind
  label: string
  small: string
}

/** The three numbers of one area. They have one button, so one state. */
export interface EmergencyBlock extends Pick<PhoneField, "changed" | "state"> {
  area: OfficePhoneArea
  name: string
  canEdit: boolean
  fields: EmergencyField[]
}

/** Every area: first the ones this admin may change, then the ones to read. */
export function emergencyBlocks(list: EmergencyPhonesResponse, edits: EmergencyPhoneEdits, now: Date): EmergencyBlock[] {
  const savedNumber = (area: OfficePhoneArea, kind: EmergencyPhoneKind) =>
    list.items.find((item) => item.area === area && item.kind === kind)
  const blocks = Object.values(OfficePhoneArea).map((area): EmergencyBlock => {
    const fields = KINDS.map(([kind, label]): EmergencyField => {
      const key = `${area}/${kind}` as const
      const item = savedNumber(area, kind)
      return {
        ...phoneField(edits, key, item ?? { phone: null, updatedAt: null }),
        key,
        kind,
        label,
        small: item?.phone
          ? changedLine(item, now, readerArea(list))
          : area !== "province" && savedNumber("province", kind)?.phone
            ? "Uses the provincial number"
            : "No number",
      }
    })
    const changed = fields.some((field) => field.changed)
    const has = (state: PhoneField["state"]) => fields.some((field) => field.state === state)
    return {
      area,
      name: area === "province" ? "Provincial numbers" : area,
      canEdit: list.canEdit.includes(area),
      fields,
      changed,
      state: has("saving") ? "saving" : has("saved") && !changed ? "saved" : "idle",
    }
  })
  return [...blocks.filter((block) => block.canEdit), ...blocks.filter((block) => !block.canEdit)]
}

/** What one press on "Save" sends. An emptied field removes the number. */
export function changedNumbers(list: EmergencyPhonesResponse | undefined, edits: EmergencyPhoneEdits, area: OfficePhoneArea) {
  const block = list && emergencyBlocks(list, edits, new Date(0)).find((one) => one.area === area)
  return (block?.fields ?? [])
    .filter((field) => field.changed)
    .map(({ key, kind, value }) => ({ key, kind, phone: phoneToSend(value) }))
}

export function hasUnsavedEmergencyNumber(list: EmergencyPhonesResponse | undefined, edits: EmergencyPhoneEdits): boolean {
  return list !== undefined && emergencyBlocks(list, edits, new Date(0)).some((block) => block.changed)
}

export function withSavedEmergencyNumber(
  list: EmergencyPhonesResponse | undefined,
  row: EmergencyPhone,
): EmergencyPhonesResponse | undefined {
  return list && { ...list, items: [...list.items.filter((item) => item.area !== row.area || item.kind !== row.kind), row] }
}
