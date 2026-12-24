/** "7Q2X+3F" or "7Q637Q2X+3F": Google's plus code, which means nothing to a driver. */
const PLUS_CODE = /\b[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,3}\b,?\s*/gi;

/**
 * An address as a driver reads it: plus codes and the commas they leave are
 * removed, on the phone, so bookings already stored are fixed too. A place
 * that was only a code is a "Pinned location"; `missing` is for no address.
 */
export function cleanAddress(text: string | null | undefined, missing = "Pinned location"): string {
  const raw = text?.trim();
  if (!raw) return missing;
  const cleaned = raw.replace(PLUS_CODE, "");
  if (cleaned === raw) return raw;
  return cleaned.replace(/,(\s*,)+/g, ",").replace(/^[\s,]+|[\s,]+$/g, "") || "Pinned location";
}
