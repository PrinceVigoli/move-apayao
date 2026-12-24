import type { AppVariant } from "./app-variant";
import { GO_ONLINE_LOCATION_ERROR } from "./location-gate";

/**
 * The driver's shift in words. An LGU driver is on or off duty; a C-trike
 * driver is online or offline. "Offline" in the LGU build was read as "the
 * phone has no signal", so that build never uses the word.
 */
export interface ShiftWords {
  on: string;
  off: string;
  start: string;
  end: string;
  startFailed: string;
  restoreFailed: string;
  locationNeeded: string;
  locationOff: string;
}

const LGU: ShiftWords = {
  on: "On duty",
  off: "Off duty",
  start: "Start duty",
  end: "End duty",
  startFailed: "Could not start duty.",
  restoreFailed: "Could not bring back your shift. Start duty again.",
  locationNeeded: "Allow location to start duty.",
  locationOff: "Turn on location to start duty.",
};

const CTRIKE: ShiftWords = {
  on: "Online",
  off: "Offline",
  start: "Go online",
  end: "Go offline",
  startFailed: "Could not go online.",
  restoreFailed: "Could not restore your shift. Go online again.",
  locationNeeded: "Location permission is required to go online.",
  locationOff: GO_ONLINE_LOCATION_ERROR,
};

export function shiftWords(variant: AppVariant): ShiftWords {
  return variant === "trike" ? CTRIKE : LGU;
}

/** LGU: why "End duty" is off while a trip is under way. */
export const END_DUTY_BLOCKED = "You can end duty after this trip.";
