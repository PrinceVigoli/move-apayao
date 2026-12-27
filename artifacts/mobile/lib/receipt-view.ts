/**
 * Pure helpers for the passenger receipt screen (Part 20, Task 52): peso and
 * time formatting, the view model for trip and e-jeep receipts, the PDF
 * address and file name, and the wording of each failure. No React Native
 * imports, so it is unit tested with node:test.
 *
 * The server builds the receipt; nothing here changes what it says, except
 * that map codes are left out of the addresses and "C-Trike" is "C-trike". Driver name, plate and times
 * can be blank (an erased driver, a trip with no recorded time), and a blank is
 * shown as a dash.
 */
import type { ReservationReceipt, TripReceipt } from "@workspace/api-client-react";
import { kmText } from "./fare-view";
import { cleanAddress } from "./place-label";

export const RECEIPT_BLANK = "—";

export const RECEIPT_PDF_OFFLINE_MESSAGE =
  "No signal. You can share the PDF receipt when it's back.";
export const RECEIPT_EMAIL_OFFLINE_MESSAGE =
  "No signal. You can email the receipt when it's back.";
export const RECEIPT_SHARE_UNAVAILABLE_MESSAGE =
  "This phone can't open the share sheet, so the PDF could not be opened.";
export const RECEIPT_RATE_LIMIT_MESSAGE =
  "Too many receipt requests. Try again in a little while.";
export const RECEIPT_EMAIL_UNAVAILABLE_MESSAGE = "Email is not available right now.";

export type ReceiptKind = "trip" | "reservation";
export type ReceiptAction = "load" | "pdf" | "email";

export interface ReceiptRow {
  label: string;
  value: string;
}

export interface ReceiptFareRow {
  label: string;
  amount: string;
}

export interface ReceiptView {
  kind: ReceiptKind;
  number: string;
  /** The ride in two lines, for the top of the card. */
  heading: string;
  rows: ReceiptRow[];
  /** Trip receipts only. */
  fareLines: ReceiptFareRow[];
  /** Trip: "Total fare (cash)" and the peso total. Reservation: the fare note. */
  total: ReceiptRow | null;
  note: string | null;
  footer: string;
}

/** A blank (null, undefined, empty or spaces) shows as a dash. */
export function orBlank(value: string | null | undefined): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  return trimmed ? trimmed : RECEIPT_BLANK;
}

/** `₱1,234.50`. Null or a non-number is a dash. */
export function formatReceiptPeso(amount: number | null | undefined): string {
  if (typeof amount !== "number" || !Number.isFinite(amount)) return RECEIPT_BLANK;
  const negative = amount < 0;
  const cents = Math.round(Math.abs(amount) * 100);
  const whole = Math.floor(cents / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const fraction = (cents % 100).toString().padStart(2, "0");
  return `${negative ? "-" : ""}₱${whole}.${fraction}`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** `Dec 15, 2026` for a `YYYY-MM-DD` string; a dash when it is not one. */
export function formatReceiptDay(day: string | null | undefined): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day ?? "");
  if (!match) return RECEIPT_BLANK;
  const month = Number(match[2]);
  if (month < 1 || month > 12) return RECEIPT_BLANK;
  return `${MONTHS[month - 1]} ${Number(match[3])}, ${match[1]}`;
}

/** `Dec 15, 2026, 2:05 PM` for the server's Manila `YYYY-MM-DD HH:mm`; a dash when blank or odd. */
export function formatReceiptStamp(stamp: string | null | undefined): string {
  const match = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})/.exec(stamp ?? "");
  if (!match) return RECEIPT_BLANK;
  const day = formatReceiptDay(match[1]);
  const hour = Number(match[2]);
  const minute = Number(match[3]);
  if (day === RECEIPT_BLANK || hour > 23 || minute > 59) return RECEIPT_BLANK;
  const hour12 = hour % 12 === 0 ? 12 : hour % 12;
  return `${day}, ${hour12}:${match[3]} ${hour < 12 ? "AM" : "PM"}`;
}

const MANILA_OFFSET_MS = 8 * 60 * 60_000;

/** The same for an ISO moment, in Philippine time whatever the phone's language or clock; a dash when blank or odd. */
export function formatReceiptMoment(iso: string | null | undefined): string {
  const ms = Date.parse(iso ?? "");
  return Number.isFinite(ms) ? formatReceiptStamp(new Date(ms + MANILA_OFFSET_MS).toISOString()) : RECEIPT_BLANK;
}

/** `3.4 km`; a missing distance is a dash. */
export function formatReceiptDistance(km: number | null | undefined): string {
  if (typeof km !== "number" || !Number.isFinite(km) || km < 0) return RECEIPT_BLANK;
  return kmText(km);
}

/** "C-trike", as everywhere in the app: the server sends "C-Trike", the word of its reports. */
function vehicleWord(label: string): string {
  return label.replace(/^([CE])-(Trike|Jeep)$/, (word) => word[0] + word.slice(1).toLowerCase());
}

export function tripReceiptView(receipt: TripReceipt): ReceiptView {
  const rows: ReceiptRow[] = [
    { label: "Passenger", value: orBlank(receipt.passengerName) },
    { label: "Pickup time", value: formatReceiptStamp(receipt.pickupAtManila) },
    { label: "Drop-off time", value: formatReceiptStamp(receipt.dropoffAtManila) },
    { label: "From", value: orBlank(cleanAddress(receipt.pickupLabel)) },
    { label: "To", value: orBlank(cleanAddress(receipt.dropoffLabel)) },
    // The fare covers both parts; trips from before that have one distance.
    ...(typeof receipt.pickupKm === "number"
      ? [
          { label: "Driver to pickup", value: formatReceiptDistance(receipt.pickupKm) },
          { label: "Trip distance", value: formatReceiptDistance(receipt.distanceKm) },
        ]
      : [{ label: "Distance", value: formatReceiptDistance(receipt.distanceKm) }]),
    { label: "Passengers", value: String(receipt.passengers) },
    { label: "Driver", value: orBlank(receipt.driver?.name) },
    { label: "Plate", value: orBlank(receipt.driver?.plate) },
    { label: "Vehicle", value: vehicleWord(orBlank(receipt.driver?.vehicleClass)) },
  ];
  return {
    kind: "trip",
    number: receipt.number,
    heading: "Trip receipt",
    rows,
    fareLines: (receipt.fare?.lines ?? []).map((line) => ({
      label: line.label,
      amount: formatReceiptPeso(line.amount),
    })),
    total: {
      label: receipt.fare?.totalLabel?.trim() || "Total fare (cash)",
      value: formatReceiptPeso(receipt.fare?.total),
    },
    note: null,
    footer: receipt.footer,
  };
}

export function reservationReceiptView(receipt: ReservationReceipt): ReceiptView {
  const loop = orBlank(receipt.loopName);
  const direction = receipt.directionLabel?.trim();
  const rows: ReceiptRow[] = [
    { label: "Passenger", value: orBlank(receipt.passengerName) },
    { label: "Route", value: direction ? `${loop} (${direction})` : loop },
    { label: "Boarding stop", value: orBlank(receipt.boardingStop) },
    { label: "Drop-off stop", value: orBlank(receipt.dropoffStop) },
    // Of the whole trip, not of the passenger's own stops.
    { label: "Trip date", value: formatReceiptDay(receipt.runDate) },
    { label: "Trip start", value: formatReceiptStamp(receipt.departureAtManila) },
    { label: "Trip end", value: formatReceiptStamp(receipt.arrivalAtManila) },
    { label: "Driver", value: orBlank(receipt.driver?.name) },
    { label: "Unit", value: orBlank(receipt.driver?.unit) },
  ];
  return {
    kind: "reservation",
    number: receipt.number,
    heading: "E-jeep ride record",
    rows,
    fareLines: [],
    total: null,
    note: receipt.fareNote,
    footer: receipt.footer,
  };
}

/** `<base>/api/trips/<id>/receipt?format=pdf` or the reservation's. `base` may end in "/". */
export function receiptPdfUrl(base: string, kind: ReceiptKind, id: number): string {
  const root = base.replace(/\/+$/, "");
  const path =
    kind === "trip"
      ? `/api/trips/${id}/receipt`
      : `/api/fixed-loop/reservations/${id}/receipt`;
  return `${root}${path}?format=pdf`;
}

/** `move-receipt-<number>.pdf`, with only letters, digits, dot, dash and underscore. */
export function receiptPdfFilename(number: string): string {
  const safe = number.replace(/[^A-Za-z0-9._-]/g, "_");
  return `move-receipt-${safe || "receipt"}.pdf`;
}

/** How long a shared PDF folder is kept (a share target may still be reading it). */
export const SHARE_FOLDER_TTL_MS = 2 * 60 * 1000;

const SHARE_FOLDER_PATTERN = /^share-(\d+)-[a-z0-9]+$/;

/** A unique per-share folder name, `share-<ms>-<random>`, so shares never touch each other's file. */
export function shareFolderName(now: number, random: string): string {
  const suffix = random.toLowerCase().replace(/[^a-z0-9]/g, "") || "x";
  return `share-${Math.floor(now)}-${suffix}`;
}

/**
 * Which entries of the receipts folder to delete: share folders older than
 * the delay (an earlier share, or one whose app was killed before its timer
 * ran) and anything that is not a share folder. A younger folder, or one
 * stamped in the future, may still be in flight and is kept.
 */
export function staleShareFolders(
  names: readonly string[],
  now: number,
  ttlMs: number = SHARE_FOLDER_TTL_MS,
): string[] {
  return names.filter((name) => {
    const match = SHARE_FOLDER_PATTERN.exec(name.replace(/\/+$/, ""));
    if (!match) return true;
    return now - Number(match[1]) > ttlMs;
  });
}

function serverMessage(body: unknown): string | null {
  if (body && typeof body === "object") {
    const error = (body as { error?: unknown }).error;
    if (typeof error === "string" && error.trim()) return error.trim();
  }
  return null;
}

/** The status and JSON body of an ApiError-like failure (the generated client's). */
export function failureFromError(error: unknown): { status: number | null; body: unknown } {
  const e = error as { status?: unknown; data?: unknown } | null;
  return {
    status: typeof e?.status === "number" ? e.status : null,
    body: e?.data ?? null,
  };
}

/**
 * The text to show when a receipt action fails. Offline gets the fixed
 * wording from the brief for the PDF; 429 and the server's own 503 text are
 * shown as written; anything else is generic.
 */
export function receiptErrorMessage(
  action: ReceiptAction,
  failure: { offline?: boolean; status?: number | null; body?: unknown },
): string {
  if (failure.offline) {
    return action === "pdf" ? RECEIPT_PDF_OFFLINE_MESSAGE : RECEIPT_EMAIL_OFFLINE_MESSAGE;
  }
  const status = failure.status ?? null;
  const fromServer = serverMessage(failure.body);
  switch (status) {
    case 429:
      return RECEIPT_RATE_LIMIT_MESSAGE;
    case 401:
      return "Your session has ended. Sign in again.";
    case 404:
      return "We couldn't find this receipt.";
    case 409:
      // For email the server also says when the account has no address.
      return action === "email" && fromServer
        ? fromServer
        : "This ride isn't finished yet, so it has no receipt.";
    case 503:
      return RECEIPT_EMAIL_UNAVAILABLE_MESSAGE;
    case 502:
      return "The receipt email could not be sent. Try again.";
    default:
      break;
  }
  if (action === "load") return "This receipt could not be loaded.";
  if (action === "email") return "The receipt could not be emailed. Try again.";
  return "The PDF receipt could not be downloaded. Try again.";
}

/** The confirmation after "Email to me", with the masked address from the server. */
export function receiptEmailSentMessage(maskedEmail: string | null | undefined): string {
  const masked = maskedEmail?.trim();
  return masked ? `Receipt sent to ${masked}` : "Receipt sent to your email";
}
