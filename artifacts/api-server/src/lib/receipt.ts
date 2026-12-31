/**
 * Passenger trip and reservation receipts (Part 20, Task 51), pure part:
 * numbering, access rules and the JSON the passenger app renders. The PDF is
 * drawn from the same JSON (receipt-render.ts); the database reads are in
 * receipt-db.ts.
 *
 * A receipt is a ride record, not an official receipt or BIR document: fares
 * are paid in cash and the app does not record that the passenger paid.
 *
 * - Trike fare lines come from Part 18's `fareBreakdownCentavos` using the
 *   trip's own policy. The driver's road to the pickup is its own line. Peso
 *   rounding is folded into the trip's line so the lines add up to the total;
 *   an amount the policy cannot explain is "Other".
 * - Places: the passenger is reading their own trip, so the address they
 *   typed is used first (as the app shows it), then the terminal's name, then
 *   a point rounded to 2 decimals. Deleted accounts have blank addresses and
 *   coarse points, so those trips still read cleanly.
 * - The source types carry no passenger phone or email, so neither can reach
 *   a receipt.
 */
import { fareBreakdownCentavos } from "./earnings";
import type { FarePolicyParts } from "./fare";
import { DIRECTION_LABELS } from "./reports/ejeep-runs";
import { SERVICE_CLASS_LABELS, formatManilaDateTime, tripPlaceLabel } from "./reports/common";

export const RECEIPT_FOOTER = "This is a trip receipt from MOVE Apayao, not an official receipt. Fare paid in cash to the driver.";
export const RECEIPT_TOTAL_LABEL = "Total fare (cash)";
export const RECEIPT_NO_FARE = "Fare: none recorded";

export const tripReceiptNumber = (tripId: number): string => `MA-T-${String(tripId).padStart(6, "0")}`;
export const reservationReceiptNumber = (reservationId: number): string => `MA-E-${String(reservationId).padStart(6, "0")}`;
export const receiptFilename = (number: string): string => `move-receipt-${number}.pdf`;

/** "Juan Dela Cruz" becomes "Juan C."; a single name stays as it is; nothing becomes null. */
export function shortDriverName(fullName: string | null | undefined): string | null {
  const parts = (fullName ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return null;
  if (parts.length === 1) return parts[0]!;
  return `${parts[0]} ${parts[parts.length - 1]!.charAt(0)}.`;
}

/** `ju***@gmail.com`: the first two letters (one for a very short name) and the domain. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at <= 0) return "***";
  const local = email.slice(0, at);
  const shown = local.slice(0, Math.min(2, Math.max(1, local.length - 1)));
  return `${shown}***${email.slice(at)}`;
}

/**
 * What is stored at completion: the short name the receipt shows ("Juan C.",
 * never the full name) and the plate. Short names are idempotent through
 * `shortDriverName`, so the receipt renders them unchanged.
 */
export function receiptSnapshotFields(
  fullName: string | null | undefined,
  plate: string | null | undefined,
): { driverNameSnapshot: string | null; plateSnapshot: string | null } {
  return { driverNameSnapshot: shortDriverName(fullName), plateSnapshot: plate?.trim() || null };
}

/**
 * The driver identity a receipt shows: what was stored at completion wins; a
 * trip or reservation completed before snapshots existed (null) falls back to
 * the driver's current profile.
 */
export function pickDriverIdentity(
  snapshot: { name: string | null; plate?: string | null },
  current: { name: string | null; plate?: string | null } | null | undefined,
): { name: string | null; plate: string | null } {
  return {
    name: snapshot.name?.trim() ? snapshot.name : (current?.name ?? null),
    plate: snapshot.plate?.trim() ? snapshot.plate : (current?.plate ?? null),
  };
}

export type ReceiptAccess = "ok" | "not_found" | "not_completed";

/**
 * Only the owner sees a receipt (anyone else, and a missing row, is 404), and
 * only for a completed trip or reservation (anything else is 409).
 */
export function receiptAccess(input: { ownerId: string | null | undefined; userId: string; completed: boolean }): ReceiptAccess {
  if (!input.ownerId || input.ownerId !== input.userId) return "not_found";
  return input.completed ? "ok" : "not_completed";
}

// ---------------------------------------------------------------------------
// JSON shapes (the OpenAPI schemas TripReceipt and ReservationReceipt)

export interface ReceiptFareLine {
  label: string;
  /** Pesos. */
  amount: number;
}

export interface TripReceipt {
  kind: "trip";
  number: string;
  passengerName: string | null;
  /** ISO instants and the same moments as `YYYY-MM-DD HH:mm` Manila time. */
  pickupAt: string | null;
  pickupAtManila: string | null;
  dropoffAt: string | null;
  dropoffAtManila: string | null;
  pickupLabel: string | null;
  dropoffLabel: string | null;
  /** Measured trip distance; null when it was not recorded (shown as a dash). */
  distanceKm: number | null;
  /** Road km from the driver to the pickup that the fare covers; null on trips without one. */
  pickupKm: number | null;
  passengers: number;
  driver: { name: string | null; plate: string | null; vehicleClass: string | null };
  fare: { lines: ReceiptFareLine[]; total: number | null; totalLabel: string };
  footer: string;
}

export interface ReservationReceipt {
  kind: "reservation";
  number: string;
  passengerName: string | null;
  loopName: string;
  directionLabel: string;
  boardingStop: string;
  dropoffStop: string;
  /** The run's Manila service date, `YYYY-MM-DD`. */
  runDate: string;
  departureAt: string;
  departureAtManila: string;
  arrivalAt: string;
  arrivalAtManila: string;
  driver: { name: string | null; unit: string | null };
  fareNote: string;
  footer: string;
}

export type Receipt = TripReceipt | ReservationReceipt;

/** One line for the body of the receipt email (the PDF has the detail). */
export function receiptSummary(receipt: Receipt): string {
  if (receipt.kind === "reservation") {
    // Not "from ... to ...": the trip may have ended before that stop.
    return `${receipt.loopName} (${receipt.directionLabel}), ${receipt.runDate}. Boarding stop: ${receipt.boardingStop}. Drop-off stop: ${receipt.dropoffStop}. ${receipt.fareNote}.`;
  }
  const route = `${receipt.pickupLabel ?? "—"} to ${receipt.dropoffLabel ?? "—"}`;
  const when = receipt.dropoffAtManila ?? receipt.pickupAtManila;
  const total = receipt.fare.total == null ? "not recorded" : `PHP ${receipt.fare.total.toFixed(2)}`;
  return `${route}${when ? `, ${when}` : ""}. ${receipt.fare.totalLabel}: ${total}.`;
}

// ---------------------------------------------------------------------------
// Trip

export interface TripReceiptSource {
  id: number;
  passengerName: string | null;
  startedAt: Date | null;
  completedAt: Date | null;
  pickupAddress: string | null;
  dropoffAddress: string | null;
  pickupTerminalName: string | null;
  pickupLat: number;
  pickupLon: number;
  dropoffLat: number;
  dropoffLon: number;
  distanceKm: number | null;
  pickupLegKm: number | null;
  passengerCount: number;
  fareAmount: number | null;
  /** The trip's own fare policy (the loader passes the legacy default for a null policy id). */
  policy: FarePolicyParts | null;
  driverName: string | null;
  plate: string | null;
  /** `trips.vehicle_class` (ejeep, ctrike or etrike). */
  vehicleClass: string | null;
}

const clean = (text: string | null | undefined): string | null => text?.trim() || null;
const toPesos = (centavos: number): number => centavos / 100;
const roundKm = (km: number | null): number | null => (km == null ? null : Math.round(km * 100) / 100);
const manilaOrNull = (instant: Date | null): string | null => (instant ? formatManilaDateTime(instant) : null);

function vehicleClassLabel(value: string | null): string | null {
  if (!value) return null;
  return (SERVICE_CLASS_LABELS as Record<string, string>)[value] ?? value;
}

/**
 * Base fare, Driver to pickup, Trip distance (with peso rounding), Extra
 * passengers, Minimum fare top-up and Other; zero lines are left out. A trip
 * without a pickup leg (before release 2) keeps its one "Distance" line.
 */
export function tripFareLines(
  source: Pick<TripReceiptSource, "fareAmount" | "distanceKm" | "pickupLegKm" | "passengerCount" | "policy">,
): ReceiptFareLine[] {
  if (source.fareAmount == null) return [];
  const parts = fareBreakdownCentavos(
    {
      fareAmount: source.fareAmount,
      distanceKm: source.distanceKm,
      pickupLegKm: source.pickupLegKm,
      passengerCount: source.passengerCount,
    },
    source.policy,
  );
  const charged = parts.distance + parts.rounding;
  // On a very short trip the rounding can be more than the trip's own part.
  const toPickup = Math.min(parts.pickupDistance, Math.max(0, charged));
  const lines: { label: string; centavos: number }[] = [
    { label: "Base fare", centavos: parts.base },
    { label: "Driver to pickup", centavos: toPickup },
    { label: source.pickupLegKm == null ? "Distance" : "Trip distance", centavos: charged - toPickup },
    { label: "Extra passengers", centavos: parts.extraPassengers },
    { label: "Minimum fare top-up", centavos: parts.minimumTopUp },
    { label: "Other", centavos: parts.unexplained },
  ];
  return lines.filter((l) => l.centavos !== 0).map((l) => ({ label: l.label, amount: toPesos(l.centavos) }));
}

export function buildTripReceipt(source: TripReceiptSource): TripReceipt {
  const total = source.fareAmount == null ? null : toPesos(Math.round(source.fareAmount * 100));
  return {
    kind: "trip",
    number: tripReceiptNumber(source.id),
    passengerName: clean(source.passengerName),
    pickupAt: source.startedAt?.toISOString() ?? null,
    pickupAtManila: manilaOrNull(source.startedAt),
    dropoffAt: source.completedAt?.toISOString() ?? null,
    dropoffAtManila: manilaOrNull(source.completedAt),
    pickupLabel: clean(source.pickupAddress) ?? tripPlaceLabel(source.pickupTerminalName, source.pickupLat, source.pickupLon),
    dropoffLabel: clean(source.dropoffAddress) ?? tripPlaceLabel(null, source.dropoffLat, source.dropoffLon),
    distanceKm: roundKm(source.distanceKm),
    pickupKm: roundKm(source.pickupLegKm),
    passengers: source.passengerCount,
    driver: { name: shortDriverName(source.driverName), plate: clean(source.plate), vehicleClass: vehicleClassLabel(source.vehicleClass) },
    fare: { lines: tripFareLines(source), total, totalLabel: "Total fare (cash)" },
    footer: RECEIPT_FOOTER,
  };
}

// ---------------------------------------------------------------------------
// E-jeep reservation

export interface ReservationReceiptSource {
  id: number;
  passengerName: string | null;
  serviceName: string;
  direction: string;
  serviceDate: string;
  departureAt: Date;
  arrivalAt: Date;
  pickupName: string;
  dropoffName: string;
  driverName: string | null;
  unitLabel: string | null;
}

export function buildReservationReceipt(source: ReservationReceiptSource): ReservationReceipt {
  return {
    kind: "reservation",
    number: reservationReceiptNumber(source.id),
    passengerName: clean(source.passengerName),
    loopName: source.serviceName,
    directionLabel: DIRECTION_LABELS[source.direction] ?? source.direction,
    boardingStop: source.pickupName,
    dropoffStop: source.dropoffName,
    runDate: source.serviceDate,
    departureAt: source.departureAt.toISOString(),
    departureAtManila: formatManilaDateTime(source.departureAt),
    arrivalAt: source.arrivalAt.toISOString(),
    arrivalAtManila: formatManilaDateTime(source.arrivalAt),
    driver: { name: shortDriverName(source.driverName), unit: clean(source.unitLabel) },
    fareNote: RECEIPT_NO_FARE,
    footer: RECEIPT_FOOTER,
  };
}
