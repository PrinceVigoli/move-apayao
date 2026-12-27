import type { ShiftWords } from "./shift-words";

/**
 * What the screens say about the driver's duty. After an app start a shift
 * that was on is brought back only once the server has answered, or has not
 * for a while. Until then the shift saved on this phone counts: a driver on
 * duty must never read "Off duty" or be asked to start again.
 *
 * Pure (no React Native import) so it runs under node:test.
 */
export type ShownDuty = "on" | "off" | "checking";

export const DUTY_CHECKING = "Checking…";

export function shownDuty(i: {
  /** The shift runs in the app now. */
  online: boolean;
  /** A shift saved on this phone that still has to be brought back. undefined: not read yet. */
  savedShift: boolean | undefined;
  /** Nothing is brought back while location is off. */
  locationOff: boolean;
}): ShownDuty {
  if (i.online) return "on";
  if (i.savedShift === undefined) return "checking";
  return i.savedShift && !i.locationOff ? "on" : "off";
}

/**
 * Whether the duty button waits. A restore locks only starting: on a weak
 * signal it can hang for minutes, and a driver shown on duty can always end it.
 */
export function dutyBusy(i: { duty: ShownDuty; toggling: boolean; restoring: boolean }): boolean {
  return i.toggling || (i.restoring && i.duty !== "on");
}

export function dutyWord(duty: ShownDuty, words: Pick<ShiftWords, "on" | "off">): string {
  return duty === "checking" ? DUTY_CHECKING : words[duty];
}
