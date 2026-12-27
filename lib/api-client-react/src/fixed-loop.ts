import { customFetch } from "./custom-fetch";
import type { FixedLoopManifestResponse } from "./generated/api.schemas";

export function getManilaDate(now = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60_000).toISOString().slice(0, 10);
}
export function manilaDatePlus(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
export function formatManilaTime(value: string): string {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(value));
}
export function formatManilaDay(date: string): string {
  return new Intl.DateTimeFormat("en-PH", { timeZone: "Asia/Manila", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${date}T00:00:00+08:00`));
}
export function fixedLoopDirection(direction: string): string {
  return `${directionShort(direction)} · ${direction === "to_asc" ? "Payanan Road" : "National highway"}`;
}
/** The town an e-jeep trip ends in, for "Going to Luna". ASC is in Luna. */
export function directionTown(direction: string): "Luna" | "Pudtol" {
  return direction === "to_asc" ? "Luna" : "Pudtol";
}
/** An e-jeep direction without the road name. */
export function directionShort(direction: string): string {
  return direction === "to_asc" ? "Pudtol → ASC" : "ASC → Pudtol";
}
export function bookingRequestId(): string {
  // Idempotency identifier only; this is not an authentication credential.
  return `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
/**
 * The manifest without completed walk-ins, for the driver app on a weak signal.
 * Pass it as `queryFn` to `useGetFixedLoopManifest`. An older server sends everyone.
 */
export function getDriverManifest(runId: number, init?: RequestInit): Promise<FixedLoopManifestResponse> {
  return customFetch<FixedLoopManifestResponse>(`/api/fixed-loop/runs/${runId}/manifest?view=driver`, { ...init, method: "GET" });
}
