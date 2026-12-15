import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import type { DevicePoint } from "./iot-ingest";

/**
 * Pure translation of Traccar's JSON position forwarding (`forward.json =
 * true`) into the hardware-neutral point used by /iot/v1/locations.
 * See "Traccar bridge" in IOT_GPS_GUIDE.md for the Traccar configuration.
 */

export const KNOTS_TO_MPS = 0.514444;

/** Readings that only update tracker health, never the location history. */
export interface TraccarHealthReading {
  /** Device fix time. Health columns only move forward by this (A14). */
  fixTime: Date;
  /** External supply voltage (Traccar `attributes.power`, volts). */
  externalVoltage: number | null;
  batteryPercent: number | null;
}

export type TraccarMapResult =
  | { kind: "point"; uniqueId: string; point: DevicePoint; health: TraccarHealthReading }
  | { kind: "invalid"; invalid: true; uniqueId: string; health: TraccarHealthReading }
  | { kind: "error"; error: string };

// Lenient: Traccar adds fields between versions and per protocol, so unknown
// keys pass through and only the fields we use are checked.
const TraccarForwardBody = z
  .object({
    position: z
      .object({
        id: z.union([z.number().int(), z.string().trim().min(1).max(40)]),
        fixTime: z.string().min(1).max(64),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
        speed: z.number().nullish(),
        course: z.number().nullish(),
        accuracy: z.number().nullish(),
        valid: z.boolean().nullish(),
        attributes: z.record(z.string(), z.unknown()).nullish(),
      })
      .passthrough(),
    device: z
      .object({
        uniqueId: z.string().trim().min(1).max(64),
        name: z.string().nullish(),
      })
      .passthrough(),
  })
  .passthrough();

function finite(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

/** A value inside [min, max], or null (the DB checks would reject it). */
function bounded(value: number | null, min: number, max: number): number | null {
  return value != null && value >= min && value <= max ? value : null;
}

export function mapTraccarPosition(body: unknown): TraccarMapResult {
  const parsed = TraccarForwardBody.safeParse(body);
  if (!parsed.success) return { kind: "error", error: parsed.error.message };
  const { position, device } = parsed.data;

  const fixMs = Date.parse(position.fixTime);
  if (!Number.isFinite(fixMs)) return { kind: "error", error: "position.fixTime is not a valid timestamp" };
  const fixTime = new Date(fixMs);

  const attributes = position.attributes ?? {};
  const batteryPercent = bounded(finite(attributes.batteryLevel), 0, 100);
  const health: TraccarHealthReading = {
    fixTime,
    externalVoltage: bounded(finite(attributes.power), 0, 1000),
    batteryPercent,
  };

  const uniqueId = device.uniqueId;
  if (position.valid === false || (position.latitude === 0 && position.longitude === 0)) {
    return { kind: "invalid", invalid: true, uniqueId, health };
  }

  const speedKnots = finite(position.speed);
  const accuracy = finite(position.accuracy);
  const point: DevicePoint = {
    eventId: `traccar-${position.id}`,
    capturedAt: fixTime,
    lat: position.latitude,
    lon: position.longitude,
    speedMps: bounded(speedKnots == null ? null : speedKnots * KNOTS_TO_MPS, 0, 100),
    headingDegrees: bounded(finite(position.course), 0, 360),
    accuracyM: accuracy != null && accuracy > 0 ? bounded(accuracy, 0, 10_000) : null,
    batteryPercent,
  };
  return { kind: "point", uniqueId, point, health };
}

/** Shorter secrets are treated as unconfigured: the bridge answers 503. */
export const TRACCAR_SECRET_MIN_LENGTH = 24;

/** The usable forwarding secret, or null when unset or too short. */
export function configuredTraccarSecret(raw: string | undefined): string | null {
  const secret = raw?.trim() ?? "";
  return secret.length >= TRACCAR_SECRET_MIN_LENGTH ? secret : null;
}

/** True when a secret is set but too short to be used (worth a startup warning). */
export function traccarSecretTooShort(raw: string | undefined): boolean {
  const secret = raw?.trim() ?? "";
  return secret.length > 0 && secret.length < TRACCAR_SECRET_MIN_LENGTH;
}

/**
 * In-memory limiter for repeated warnings (e.g. one unknown IMEI forwarded
 * every 10 s). Returns true when `key` may be logged now. Per process only.
 */
export function createWarnLimiter(intervalMs: number, maxKeys = 1000): (key: string, nowMs: number) => boolean {
  const lastWarned = new Map<string, number>();
  return (key, nowMs) => {
    const last = lastWarned.get(key);
    if (last != null && nowMs - last < intervalMs) return false;
    if (lastWarned.size >= maxKeys) {
      for (const [k, at] of lastWarned) if (nowMs - at >= intervalMs) lastWarned.delete(k);
      if (lastWarned.size >= maxKeys) lastWarned.clear();
    }
    lastWarned.set(key, nowMs);
    return true;
  };
}

const digest = (value: string) => createHash("sha256").update(value, "utf8").digest();

/** Timing-safe comparison of the `x-traccar-secret` header with the configured secret. */
export function traccarSecretMatches(expected: string, provided: string | undefined): boolean {
  if (!expected || !provided) return false;
  return timingSafeEqual(digest(expected), digest(provided));
}
