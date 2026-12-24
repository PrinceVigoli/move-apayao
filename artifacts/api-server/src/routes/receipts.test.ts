import assert from "node:assert/strict";
import test from "node:test";
import type { Request, Response } from "express";
import { LEGACY_DEFAULT_FARE_POLICY } from "../lib/fare";
import { buildReservationReceipt, buildTripReceipt, type Receipt } from "../lib/receipt";
import router, { receiptEmailHandler, receiptHandler, type ReceiptAudit, type ReceiptDeps, type ReceiptKind } from "./receipts";

const TRIP = buildTripReceipt({
  id: 42,
  passengerName: "Maria Santos",
  startedAt: new Date("2027-03-10T00:05:00Z"),
  completedAt: new Date("2027-03-10T00:25:00Z"),
  pickupAddress: "Rizal St",
  dropoffAddress: null,
  pickupTerminalName: null,
  pickupLat: 18.3,
  pickupLon: 121.37,
  dropoffLat: 18.24,
  dropoffLon: 121.41,
  distanceKm: 3,
  pickupLegKm: null,
  passengerCount: 1,
  fareAmount: 64,
  policy: LEGACY_DEFAULT_FARE_POLICY,
  driverName: "Juan Dela Cruz",
  plate: "ABC 123",
  vehicleClass: "etrike",
});
const RESERVATION = buildReservationReceipt({
  id: 7,
  passengerName: "Maria Santos",
  serviceName: "Luna-Pudtol E-Jeep",
  direction: "to_pudtol",
  serviceDate: "2027-03-10",
  departureAt: new Date("2027-03-10T00:00:00Z"),
  arrivalAt: new Date("2027-03-10T01:00:00Z"),
  pickupName: "Luna Plaza",
  dropoffName: "Pudtol Market",
  driverName: "Carla Diaz",
  unitLabel: "EJ-01",
});

interface Captured {
  status: number;
  body: unknown;
  headers: Record<string, string>;
  loads: { kind: ReceiptKind; id: number; userId: string }[];
  audits: ReceiptAudit[];
  rendered: Receipt[];
  emails: { to: string; number: string; summary: string; filename: string; pdfBytes: number }[];
}

type Overrides = Partial<ReceiptDeps> & { reason?: "not_found" | "not_completed" };

async function run(
  factory: (kind: ReceiptKind, deps: ReceiptDeps) => (req: Request, res: Response) => Promise<void>,
  kind: ReceiptKind,
  req: Record<string, unknown>,
  over: Overrides = {},
): Promise<Captured> {
  const got: Captured = { status: 0, body: null, headers: {}, loads: [], audits: [], rendered: [], emails: [] };
  const deps: ReceiptDeps = {
    load: async (k, id, userId) => {
      got.loads.push({ kind: k, id, userId });
      if (over.reason) return { ok: false, reason: over.reason };
      return { ok: true, receipt: k === "trip" ? TRIP : RESERVATION };
    },
    loadEmail: async () => "juan.delacruz@gmail.com",
    audit: async (values) => {
      got.audits.push(values);
    },
    render: async (receipt, out) => {
      got.rendered.push(receipt);
      // The PDF route's fake response has no write; the email path's buffer does.
      if (typeof out.write === "function") out.write(Buffer.from("%PDF-fake"));
    },
    mailConfigured: () => true,
    sendEmail: async (to, mail) => {
      got.emails.push({ to, number: mail.number, summary: mail.summary, filename: mail.filename, pdfBytes: mail.pdf.length });
    },
    ...over,
  };
  const res = {
    headersSent: false,
    status(code: number) {
      got.status = code;
      return res;
    },
    json(body: unknown) {
      got.body = body;
      return res;
    },
    setHeader(name: string, value: string) {
      got.headers[name] = value;
      return res;
    },
  };
  await factory(kind, deps)(req as unknown as Request, res as unknown as Response);
  return got;
}

const user = { id: "passenger-1", role: "passenger" };
const get = (kind: ReceiptKind, query: Record<string, unknown> = {}, id = "42", over: Overrides = {}) =>
  run(receiptHandler, kind, { user, query, params: { id } }, over);
const email = (kind: ReceiptKind, id = "42", over: Overrides = {}) =>
  run(receiptEmailHandler, kind, { user, query: {}, params: { id }, body: { email: "attacker@example.com" } }, over);

test("JSON is the default: the receipt as built, no audit row, not cached", async () => {
  const got = await get("trip");
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, TRIP);
  assert.equal(got.headers["Cache-Control"], "no-store");
  assert.deepEqual(got.audits, []);
  assert.deepEqual(got.loads, [{ kind: "trip", id: 42, userId: "passenger-1" }]);
});

test("the reservation receipt works the same way", async () => {
  const got = await get("reservation", { format: "json" }, "7");
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, RESERVATION);
  assert.deepEqual(got.loads, [{ kind: "reservation", id: 7, userId: "passenger-1" }]);
});

test("PDF: attachment named move-receipt-<number>.pdf and one receipt.generated audit row", async () => {
  const got = await get("trip", { format: "pdf" });
  assert.equal(got.status, 200);
  assert.equal(got.headers["Content-Type"], "application/pdf");
  assert.equal(got.headers["Content-Disposition"], 'attachment; filename="move-receipt-MA-T-000042.pdf"');
  assert.equal(got.headers["Access-Control-Expose-Headers"], "Content-Disposition");
  assert.deepEqual(got.rendered, [TRIP]);
  assert.deepEqual(got.audits, [
    { actorUserId: "passenger-1", action: "receipt.generated", metadata: { kind: "trip", id: 42, number: "MA-T-000042" } },
  ]);
  const res = await get("reservation", { format: "pdf" }, "7");
  assert.equal(res.headers["Content-Disposition"], 'attachment; filename="move-receipt-MA-E-000007.pdf"');
});

test("not the owner or no such row is 404; not completed is 409; neither renders or audits", async () => {
  const missing = await get("trip", { format: "pdf" }, "42", { reason: "not_found" });
  assert.equal(missing.status, 404);
  assert.deepEqual(missing.body, { error: "Trip not found" });
  const open = await get("trip", {}, "42", { reason: "not_completed" });
  assert.equal(open.status, 409);
  const missingRes = await get("reservation", {}, "7", { reason: "not_found" });
  assert.deepEqual(missingRes.body, { error: "Reservation not found" });
  for (const got of [missing, open, missingRes]) {
    assert.deepEqual(got.rendered, []);
    assert.deepEqual(got.audits, []);
  }
});

test("a bad id or format is 400 and nothing is loaded", async () => {
  const badId = await get("trip", {}, "abc");
  assert.equal(badId.status, 400);
  const badFormat = await get("trip", { format: "xlsx" });
  assert.equal(badFormat.status, 400);
  assert.deepEqual([...badId.loads, ...badFormat.loads], []);
});

test("email: sends the PDF to the account's own address, never the body's, and audits receipt.emailed", async () => {
  const got = await email("trip");
  assert.equal(got.status, 200);
  assert.deepEqual(got.body, { sent: true, maskedEmail: "ju***@gmail.com" });
  assert.equal(got.emails.length, 1);
  assert.equal(got.emails[0]!.to, "juan.delacruz@gmail.com");
  assert.equal(got.emails[0]!.filename, "move-receipt-MA-T-000042.pdf");
  assert.ok(got.emails[0]!.pdfBytes > 0);
  assert.match(got.emails[0]!.summary, /Total fare \(cash\): PHP 64\.00/);
  assert.deepEqual(got.audits, [
    { actorUserId: "passenger-1", action: "receipt.emailed", metadata: { kind: "trip", id: 42, number: "MA-T-000042" } },
  ]);
  // The audit row never holds the address.
  assert.ok(!JSON.stringify(got.audits).includes("gmail"));
});

test("email: 503 when SMTP is not configured, whatever the id, and nothing is loaded or sent", async () => {
  const got = await email("reservation", "7", { mailConfigured: () => false });
  assert.equal(got.status, 503);
  assert.deepEqual(got.body, { error: "Email is not available right now." });
  assert.deepEqual([...got.loads, ...got.emails, ...got.audits], []);
});

test("email: 404 and 409 like the receipt itself; no email, no audit", async () => {
  const missing = await email("trip", "42", { reason: "not_found" });
  assert.equal(missing.status, 404);
  const open = await email("reservation", "7", { reason: "not_completed" });
  assert.equal(open.status, 409);
  for (const got of [missing, open]) assert.deepEqual([...got.emails, ...got.audits], []);
});

test("email: a failed send is 502 and not audited as emailed", async () => {
  const got = await email("trip", "42", {
    sendEmail: async () => {
      throw new Error("smtp down");
    },
  });
  assert.equal(got.status, 502);
  assert.deepEqual(got.audits, []);
});

test("email: an account with no address is 409", async () => {
  const got = await email("trip", "42", { loadEmail: async () => null });
  assert.equal(got.status, 409);
  assert.deepEqual(got.emails, []);
});

test("the four routes are mounted behind sign-in, and the email ones are limited", () => {
  const stack = (router as unknown as { stack: { route?: { path: string; methods: Record<string, boolean>; stack: { name: string }[] } }[] }).stack;
  const routes = stack.flatMap((layer) => (layer.route ? [layer.route] : []));
  const find = (method: string, path: string) => routes.find((r) => r.path === path && r.methods[method]);
  for (const [method, path] of [
    ["get", "/trips/:id/receipt"],
    ["get", "/fixed-loop/reservations/:id/receipt"],
    ["post", "/trips/:id/receipt/email"],
    ["post", "/fixed-loop/reservations/:id/receipt/email"],
  ] as const) {
    const route = find(method, path);
    assert.ok(route, `${method} ${path} is mounted`);
    assert.equal(route.stack[0]!.name, "requireAuth", `${path} requires sign-in first`);
  }
  assert.ok(find("post", "/trips/:id/receipt/email")!.stack.length >= 3);
});
