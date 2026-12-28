import { OFFICE_PHONE_AREAS, type OfficePhoneArea } from "@workspace/db";
import type { AdminScope } from "./admin-scope";

/**
 * The MOVE office numbers drivers call from the app. Admins type them in the
 * dashboard: one for the province and one for each town, any of them empty.
 * Pure rules only; the reads and writes are in office-phone-db.ts.
 */

export const BAD_OFFICE_PHONE = "Enter a full number, for example 0917 123 4567 or 078 123 4567.";

/** Spaces, dashes, dots and brackets, the only signs a number is typed with. */
export const SEPARATORS = /[\s.()[\]\-\u2010-\u2015\u2212]/g;
const MOBILE = /^09\d{9}$/;
/** 0 and an area code (they start with 2 to 8), 9 or 10 digits in all. A 09 number that is too short is no landline. */
const LANDLINE = /^0[2-8]\d{7,8}$/;

/** The number as it is stored (0 first, digits only), or null when it is not a full Philippine number. */
export function cleanOfficePhone(typed: string): string | null {
  const bare = typed.replace(SEPARATORS, "");
  const phone = bare.startsWith("+63") ? `0${bare.slice(3)}` : bare;
  return MOBILE.test(phone) || LANDLINE.test(phone) ? phone : null;
}

export function isOfficePhoneArea(value: unknown): value is OfficePhoneArea {
  return typeof value === "string" && (OFFICE_PHONE_AREAS as readonly string[]).includes(value);
}

/** The areas an admin may change: all for the province, only its own town for a municipality. */
export function editableOfficePhoneAreas(scope: AdminScope): OfficePhoneArea[] {
  return OFFICE_PHONE_AREAS.filter((area) => scope.kind === "province" || area === scope.municipality);
}

type OfficePhoneRow = { area: string; phone: string; updatedAt: Date; updatedByArea: string | null };

/** One area as the dashboard reads it; an area without a row has no number. */
export function officePhoneView(area: OfficePhoneArea, row: OfficePhoneRow | undefined) {
  return {
    area,
    phone: row?.phone ?? null,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedByArea: row?.updatedByArea ?? null,
  };
}

/**
 * What an admin sees. A town also reads the province's number, because its
 * drivers get that one while the town's is empty; never another town's.
 */
export function officePhoneList(scope: AdminScope, rows: readonly OfficePhoneRow[]) {
  const canEdit = editableOfficePhoneAreas(scope);
  return {
    items: OFFICE_PHONE_AREAS.filter((area) => area === "province" || canEdit.includes(area)).map((area) =>
      officePhoneView(area, rows.find((row) => row.area === area)),
    ),
    canEdit,
  };
}

/** The number for a driver of `town`: the town's, else the province's, else none. */
export function numberForTown(town: string | null | undefined, rows: ReadonlyArray<{ area: string; phone: string }>): string | null {
  const of = (area: string) => rows.find((row) => row.area === area)?.phone;
  return (town ? of(town) : undefined) ?? of("province") ?? null;
}
