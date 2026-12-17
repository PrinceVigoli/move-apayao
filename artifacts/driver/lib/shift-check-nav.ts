import { router } from "expo-router";
import type { ShiftCheckReason } from "@/lib/shift-check";

/**
 * Opens the "Pre-shift check" screen (app/shift-check.tsx) from anywhere: the
 * go-online step, the shift restore and the app-wide SHIFT_CHECK_REQUIRED
 * handler. At most one copy is open: several 409s in a row (a poll and a
 * tap) open it once. The screen reports itself mounted and unmounted; a push
 * that never mounts (a full-screen gate came up) stops blocking after 3 s.
 */
let screenMounted = false;
let pushedAt = 0;
const PUSH_GRACE_MS = 3_000;

export function setShiftCheckScreenOpen(open: boolean): void {
  screenMounted = open;
  if (!open) pushedAt = 0;
}

export function openShiftCheck(reason: ShiftCheckReason): void {
  if (screenMounted || Date.now() - pushedAt < PUSH_GRACE_MS) return;
  pushedAt = Date.now();
  try {
    router.push({ pathname: "/shift-check", params: { reason } });
  } catch (e) {
    pushedAt = 0;
    console.warn("[shift-check] could not open the check:", e instanceof Error ? e.message : e);
  }
}
