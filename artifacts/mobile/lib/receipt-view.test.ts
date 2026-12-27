import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { ReservationReceipt, TripReceipt } from "@workspace/api-client-react";
import { shouldPersistQuery } from "./query-persist-rules";
import {
  RECEIPT_BLANK,
  RECEIPT_PDF_OFFLINE_MESSAGE,
  SHARE_FOLDER_TTL_MS,
  failureFromError,
  formatReceiptDay,
  formatReceiptDistance,
  formatReceiptMoment,
  formatReceiptPeso,
  formatReceiptStamp,
  receiptEmailSentMessage,
  receiptErrorMessage,
  receiptPdfFilename,
  receiptPdfUrl,
  reservationReceiptView,
  shareFolderName,
  staleShareFolders,
  tripReceiptView,
} from "./receipt-view";

const FOOTER =
  "This is a trip receipt from MOVE Apayao, not an official receipt. Fare paid in cash to the driver.";

function tripReceipt(over: Partial<TripReceipt> = {}): TripReceipt {
  return {
    kind: "trip",
    number: "MA-T-000042",
    passengerName: "Ana Reyes",
    pickupAt: "2026-12-15T06:05:00.000Z",
    pickupAtManila: "2026-12-15 14:05",
    dropoffAt: "2026-12-15T06:20:00.000Z",
    dropoffAtManila: "2026-12-15 14:20",
    pickupLabel: "Public Market",
    dropoffLabel: "Provincial Hospital",
    distanceKm: 3.42,
    passengers: 2,
    driver: { name: "Juan C.", plate: "ABC 123", vehicleClass: "E-Trike" },
    fare: {
      lines: [
        { label: "Base fare", amount: 20 },
        { label: "Distance", amount: 1234.5 },
      ],
      total: 1254.5,
      totalLabel: "Total fare (cash)",
    },
    footer: FOOTER,
    ...over,
  };
}

function reservationReceipt(over: Partial<ReservationReceipt> = {}): ReservationReceipt {
  return {
    kind: "reservation",
    number: "MA-E-000007",
    passengerName: "Ana Reyes",
    loopName: "Kabugao Loop",
    directionLabel: "Clockwise",
    boardingStop: "Town Hall",
    dropoffStop: "Terminal",
    runDate: "2026-12-15",
    departureAt: "2026-12-15T00:00:00.000Z",
    departureAtManila: "2026-12-15 08:00",
    arrivalAt: "2026-12-15T00:40:00.000Z",
    arrivalAtManila: "2026-12-15 08:40",
    driver: { name: "Pedro R.", unit: "EJ-3" },
    fareNote: "Fare: none recorded",
    footer: FOOTER,
    ...over,
  };
}

const row = (view: ReturnType<typeof tripReceiptView>, label: string) =>
  view.rows.find((r) => r.label === label)?.value;

describe("formatting", () => {
  it("formats pesos with grouping and two decimals, and a dash for no amount", () => {
    assert.equal(formatReceiptPeso(1254.5), "₱1,254.50");
    assert.equal(formatReceiptPeso(0), "₱0.00");
    assert.equal(formatReceiptPeso(1234567), "₱1,234,567.00");
    assert.equal(formatReceiptPeso(null), RECEIPT_BLANK);
    assert.equal(formatReceiptPeso(Number.NaN), RECEIPT_BLANK);
  });

  it("formats Manila timestamps and days, and dashes for blank or odd input", () => {
    assert.equal(formatReceiptStamp("2026-12-15 14:05"), "Dec 15, 2026, 2:05 PM");
    assert.equal(formatReceiptStamp("2026-12-15 00:30"), "Dec 15, 2026, 12:30 AM");
    assert.equal(formatReceiptStamp("2026-12-15 12:00"), "Dec 15, 2026, 12:00 PM");
    assert.equal(formatReceiptStamp(null), RECEIPT_BLANK);
    assert.equal(formatReceiptStamp("soon"), RECEIPT_BLANK);
    assert.equal(formatReceiptStamp("2026-13-15 10:00"), RECEIPT_BLANK);
    assert.equal(formatReceiptDay("2026-01-05"), "Jan 5, 2026");
    assert.equal(formatReceiptDay(""), RECEIPT_BLANK);
  });

  it("formats a moment in Philippine time, whatever the phone's language or clock", () => {
    assert.equal(formatReceiptMoment("2026-12-25T01:38:26.123Z"), "Dec 25, 2026, 9:38 AM");
    assert.equal(formatReceiptMoment("2026-12-31T16:05:00.000Z"), "Jan 1, 2027, 12:05 AM");
    assert.equal(formatReceiptMoment(null), RECEIPT_BLANK);
    assert.equal(formatReceiptMoment("soon"), RECEIPT_BLANK);
  });

  it("no page lets the phone write a date in its own way", () => {
    // "12/25/2026, 9:38:26 AM" in Trip history, "Dec 25, 2026, 9:38 AM" on the receipt (F25).
    const pages = ["mobile", "driver"].flatMap((app) =>
      ["app", "components"].flatMap((folder) => {
        const root = join(import.meta.dirname, "../..", app, folder);
        return readdirSync(root, { recursive: true, encoding: "utf8" })
          .filter((file) => file.endsWith(".tsx"))
          .map((file) => join(root, file));
      }),
    );
    assert.ok(pages.length > 100, String(pages.length));
    for (const page of pages) {
      const source = readFileSync(page, "utf8");
      assert.doesNotMatch(source, /\.toLocale(Date)?String\(/, page);
      // Only the driver's arrival time: it stands beside the clock of the same phone.
      if (!page.endsWith("navigate.tsx")) assert.doesNotMatch(source, /\.toLocaleTimeString\(/, page);
    }
    const history = readFileSync(join(import.meta.dirname, "../app/history.tsx"), "utf8");
    assert.match(history, /const when = formatReceiptMoment\(trip\.createdAt\);/);
  });

  it("writes the time of a chat message in Philippine time, as the receipt of the same ride", () => {
    for (const app of ["mobile", "driver"]) {
      const chat = readFileSync(join(import.meta.dirname, "../..", app, "app/trip/[id]/chat.tsx"), "utf8");
      const timeLabel = chat.slice(chat.indexOf("function timeLabel("), chat.indexOf("}", chat.indexOf("function timeLabel(")));
      assert.match(timeLabel, /if \(Number\.isNaN\(d\.getTime\(\)\)\) return "";\s*return formatManilaTime\(iso\);/, app);
    }
  });

  it("formats distance to one decimal and a dash when missing", () => {
    assert.equal(formatReceiptDistance(3.42), "3.4 km");
    assert.equal(formatReceiptDistance(0.02), "under 0.1 km");
    assert.equal(formatReceiptDistance(null), RECEIPT_BLANK);
  });
});

describe("tripReceiptView", () => {
  it("shapes the trip receipt with its fare lines and the cash total", () => {
    const view = tripReceiptView(tripReceipt());
    assert.equal(view.number, "MA-T-000042");
    assert.equal(row(view, "Pickup time"), "Dec 15, 2026, 2:05 PM");
    assert.equal(row(view, "Drop-off time"), "Dec 15, 2026, 2:20 PM");
    assert.equal(row(view, "From"), "Public Market");
    assert.equal(row(view, "Distance"), "3.4 km");
    assert.equal(row(view, "Passengers"), "2");
    assert.equal(row(view, "Driver"), "Juan C.");
    assert.equal(row(view, "Plate"), "ABC 123");
    assert.deepEqual(view.fareLines, [
      { label: "Base fare", amount: "₱20.00" },
      { label: "Distance", amount: "₱1,234.50" },
    ]);
    assert.deepEqual(view.total, { label: "Total fare (cash)", value: "₱1,254.50" });
    assert.equal(view.footer, FOOTER);
  });

  it("writes the vehicle as the rest of the app does", () => {
    // The server sends "C-Trike", which its reports use.
    const vehicle = (vehicleClass: string) =>
      row(tripReceiptView(tripReceipt({ driver: { name: null, plate: null, vehicleClass } })), "Vehicle");
    assert.equal(vehicle("C-Trike"), "C-trike");
    assert.equal(vehicle("E-Trike"), "E-trike");
    assert.equal(vehicle("E-Jeep"), "E-jeep");
    assert.equal(vehicle("C-trike"), "C-trike");
    assert.equal(vehicle("Tricycle"), "Tricycle");
  });

  it("renders an erased driver, missing times, distance and fare as dashes", () => {
    const view = tripReceiptView(
      tripReceipt({
        driver: { name: null, plate: "  ", vehicleClass: null },
        pickupAtManila: null,
        dropoffAtManila: null,
        distanceKm: null,
        pickupLabel: null,
        fare: { lines: [], total: null, totalLabel: "Total fare (cash)" },
      }),
    );
    for (const label of ["Driver", "Plate", "Vehicle", "Pickup time", "Drop-off time", "Distance", "From"]) {
      assert.equal(row(view, label), RECEIPT_BLANK, label);
    }
    assert.deepEqual(view.fareLines, []);
    assert.equal(view.total?.value, RECEIPT_BLANK);
  });

  it("never exposes a phone or email row", () => {
    const labels = tripReceiptView(tripReceipt()).rows.map((r) => r.label.toLowerCase());
    assert.ok(!labels.some((l) => /phone|email|mobile/.test(l)));
  });
});

describe("reservationReceiptView", () => {
  it("shapes the e-jeep record with the no-fare note and no fare total", () => {
    const view = reservationReceiptView(reservationReceipt());
    assert.equal(view.number, "MA-E-000007");
    assert.equal(row(view, "Route"), "Kabugao Loop (Clockwise)");
    assert.equal(row(view, "Boarding stop"), "Town Hall");
    // The times of the whole trip, beside the passenger's own stops.
    assert.equal(row(view, "Trip date"), "Dec 15, 2026");
    assert.equal(row(view, "Trip start"), "Dec 15, 2026, 8:00 AM");
    assert.equal(row(view, "Trip end"), "Dec 15, 2026, 8:40 AM");
    assert.equal(row(view, "Unit"), "EJ-3");
    assert.equal(view.note, "Fare: none recorded");
    assert.equal(view.total, null);
    assert.deepEqual(view.fareLines, []);
  });

  it("renders a blank driver and unit as dashes", () => {
    const view = reservationReceiptView(
      reservationReceipt({ driver: { name: null, unit: null }, directionLabel: "" }),
    );
    assert.equal(row(view, "Driver"), RECEIPT_BLANK);
    assert.equal(row(view, "Unit"), RECEIPT_BLANK);
    assert.equal(row(view, "Route"), "Kabugao Loop");
  });
});

describe("pdf address and file name", () => {
  it("builds the trip and reservation PDF urls", () => {
    assert.equal(receiptPdfUrl("https://x.test/", "trip", 42), "https://x.test/api/trips/42/receipt?format=pdf");
    assert.equal(
      receiptPdfUrl("https://x.test", "reservation", 7),
      "https://x.test/api/fixed-loop/reservations/7/receipt?format=pdf",
    );
  });

  it("names the file move-receipt-<number>.pdf and keeps it path-safe", () => {
    assert.equal(receiptPdfFilename("MA-T-000042"), "move-receipt-MA-T-000042.pdf");
    assert.equal(receiptPdfFilename("../x/y"), "move-receipt-.._x_y.pdf");
    assert.equal(receiptPdfFilename(""), "move-receipt-receipt.pdf");
  });
});

describe("receiptErrorMessage", () => {
  it("uses the exact offline wording for the PDF", () => {
    assert.equal(receiptErrorMessage("pdf", { offline: true }), "No signal. You can share the PDF receipt when it's back.");
    assert.equal(RECEIPT_PDF_OFFLINE_MESSAGE, "No signal. You can share the PDF receipt when it's back.");
    assert.equal(receiptErrorMessage("email", { offline: true }), "No signal. You can email the receipt when it's back.");
  });

  it("maps the server's answers", () => {
    assert.match(receiptErrorMessage("pdf", { status: 429 }), /too many/i);
    assert.match(receiptErrorMessage("load", { status: 404 }), /couldn't find/i);
    assert.match(receiptErrorMessage("load", { status: 409 }), /isn't finished/i);
    assert.equal(receiptErrorMessage("email", { status: 503 }), "Email is not available right now.");
    assert.match(receiptErrorMessage("email", { status: 502 }), /could not be sent/i);
    assert.equal(
      receiptErrorMessage("email", { status: 409, body: { error: "Your account has no email address." } }),
      "Your account has no email address.",
    );
  });

  it("falls back to a generic line per action", () => {
    assert.match(receiptErrorMessage("load", {}), /could not be loaded/);
    assert.match(receiptErrorMessage("pdf", { status: 500 }), /PDF receipt/);
    assert.match(receiptErrorMessage("email", { status: null }), /emailed/);
  });

  it("reads status and body from an api error", () => {
    assert.deepEqual(failureFromError({ status: 429, data: { code: "RECEIPT_RATE_LIMITED" } }), {
      status: 429,
      body: { code: "RECEIPT_RATE_LIMITED" },
    });
    assert.deepEqual(failureFromError(new Error("x")), { status: null, body: null });
  });

  it("confirms the email with the masked address", () => {
    assert.equal(receiptEmailSentMessage("ju***@gmail.com"), "Receipt sent to ju***@gmail.com");
    assert.equal(receiptEmailSentMessage(""), "Receipt sent to your email");
  });
});

describe("per-share folders", () => {
  const NOW = 1_800_000_000_000;
  it("names a folder per share, unique by time and random part", () => {
    assert.equal(shareFolderName(NOW, "AbC9"), `share-${NOW}-abc9`);
    assert.notEqual(shareFolderName(NOW, "aaaa"), shareFolderName(NOW, "bbbb"));
    assert.equal(shareFolderName(NOW, "!!"), `share-${NOW}-x`);
  });

  it("sweeps only folders older than the delay, never one in flight", () => {
    const old = shareFolderName(NOW - SHARE_FOLDER_TTL_MS - 1, "a1");
    const edge = shareFolderName(NOW - SHARE_FOLDER_TTL_MS, "a2");
    const young = shareFolderName(NOW - 30_000, "a3");
    const current = shareFolderName(NOW, "a4");
    const future = shareFolderName(NOW + 5_000, "a5");
    assert.deepEqual(staleShareFolders([old, edge, young, current, future], NOW), [old]);
  });

  it("also sweeps leftovers that are not share folders, and tolerates a trailing slash", () => {
    const young = shareFolderName(NOW - 1_000, "b1");
    assert.deepEqual(staleShareFolders(["move-receipt-MA-T-000042.pdf", "download-1.tmp", `${young}/`], NOW), [
      "move-receipt-MA-T-000042.pdf",
      "download-1.tmp",
    ]);
    assert.deepEqual(staleShareFolders([], NOW), []);
  });
});

describe("persisted cache", () => {
  const q = (head: string) => ({ queryKey: [head] as const, state: { status: "success" } });
  it("keeps opened receipts for offline use, with or without the format param", () => {
    assert.equal(shouldPersistQuery(q("/api/trips/42/receipt")), true);
    assert.equal(shouldPersistQuery(q("/api/fixed-loop/reservations/7/receipt")), true);
    assert.equal(
      shouldPersistQuery({ queryKey: ["/api/trips/42/receipt", { format: "json" }], state: { status: "success" } }),
      true,
    );
  });

  it("does not persist the email or PDF-shaped or other paths", () => {
    assert.equal(shouldPersistQuery(q("/api/trips/42/receipt/email")), false);
    assert.equal(shouldPersistQuery(q("/api/trips/abc/receipt")), false);
    assert.equal(shouldPersistQuery(q("/api/fixed-loop/reservations/7/receipt/x")), false);
  });
});

it("a plus code in a saved address does not show on the receipt", () => {
  const view = tripReceiptView(tripReceipt({ pickupLabel: "8F5G+2X, Public Market" }));
  assert.equal(view.rows.find((row) => row.label === "From")?.value, "Public Market");
});

it("a fare that covers both parts shows both distances", () => {
  const view = tripReceiptView(tripReceipt({ pickupKm: 1.44, distanceKm: 2 }));
  assert.equal(row(view, "Driver to pickup"), "1.4 km");
  assert.equal(row(view, "Trip distance"), "2.0 km");
  assert.equal(row(view, "Distance"), undefined);
  // An older trip, or an older server.
  for (const pickupKm of [null, undefined]) {
    assert.equal(row(tripReceiptView(tripReceipt({ pickupKm })), "Distance"), "3.4 km");
  }
});
