import { EMERGENCY_PHONE_KINDS, OFFICE_PHONE_AREAS, type EmergencyPhoneKind, type OfficePhoneArea } from "@workspace/db";
import type { AdminScope } from "./admin-scope";
import { cleanOfficePhone, editableOfficePhoneAreas } from "./office-phone";

/**
 * The numbers of the police, the rescue team and the hospital that the office
 * calls when a driver needs help: one of each for the province and for each
 * town, any of them empty. Pure rules only; the reads and writes are in
 * emergency-phone-db.ts.
 */

export const BAD_EMERGENCY_PHONE =
  "Enter a full number, for example 0917 123 4567 or 078 123 4567, or a short number like 911.";

/** The signs a short number is typed with; the same ones as in office-phone.ts. */
const SEPARATORS = /[\s.()[\]\-\u2010-\u2015\u2212]/g;
const SHORT = /^[1-9]\d{2,3}$/;

/** The number as it is stored (digits only), or null when nobody could call it. */
export function cleanEmergencyPhone(typed: string): string | null {
  const bare = typed.replace(SEPARATORS, "");
  return SHORT.test(bare) ? bare : cleanOfficePhone(typed);
}

export function isEmergencyPhoneKind(value: unknown): value is EmergencyPhoneKind {
  return typeof value === "string" && (EMERGENCY_PHONE_KINDS as readonly string[]).includes(value);
}

type EmergencyPhoneRow = { area: string; kind: string; phone: string; updatedAt: Date; updatedByArea: string | null };

/** One number as the dashboard reads it; without a row there is none. */
export function emergencyPhoneView(area: OfficePhoneArea, kind: EmergencyPhoneKind, row: EmergencyPhoneRow | undefined) {
  return {
    area,
    kind,
    phone: row?.phone ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedByArea: row?.updatedByArea ?? null,
  };
}

/**
 * What an admin sees: every saved number, also of the other towns, because a
 * driver in need can be outside their own. Changing stays with the own area.
 */
export function emergencyPhoneList(scope: AdminScope, rows: readonly EmergencyPhoneRow[]) {
  return {
    items: OFFICE_PHONE_AREAS.flatMap((area) =>
      EMERGENCY_PHONE_KINDS.flatMap((kind) => {
        const row = rows.find((r) => r.area === area && r.kind === kind);
        return row ? [emergencyPhoneView(area, kind, row)] : [];
      }),
    ),
    canEdit: editableOfficePhoneAreas(scope),
  };
}
