import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { PassThrough, type Writable } from "node:stream";
import { auditLogsTable, db } from "@workspace/db";
import { requireAuth, type AuthenticatedRequest } from "../middlewares/auth";
import { parseIdParam } from "../lib/http";
import { logger } from "../lib/logger";
import { isMailConfigured, sendTripReceiptEmail } from "../lib/mailer";
import { receiptLimiter } from "../lib/rate-limit";
import { maskEmail, receiptFilename, receiptSummary, type Receipt, type ReservationReceipt, type TripReceipt } from "../lib/receipt";
import { loadAccountEmail, loadReservationReceipt, loadTripReceipt, type ReceiptLookup } from "../lib/receipt-db";
import { writeReceiptPdf } from "../lib/receipt-render";

/**
 * Part 20 (Task 51): passenger trip and reservation receipts.
 *
 * - GET /trips/:id/receipt?format=json|pdf and
 *   GET /fixed-loop/reservations/:id/receipt?format=json|pdf: the owner only
 *   (anyone else, or no such row: 404); completed only (else 409). `json` is
 *   the default. A PDF is limited to 30 an hour per user and audited as
 *   `receipt.generated`.
 * - POST /trips/:id/receipt/email and
 *   POST /fixed-loop/reservations/:id/receipt/email: send the PDF to the
 *   account's own email (never from the request body). 503 when SMTP is not
 *   configured. Shares the 30 an hour limit; audited as `receipt.emailed`
 *   (the address is not written to the audit row).
 *
 * A receipt is a ride record, not an official receipt: fares are paid in cash.
 */
const router: IRouter = Router();

export type ReceiptKind = "trip" | "reservation";

export type ReceiptAudit = {
  actorUserId: string;
  action: "receipt.generated" | "receipt.emailed";
  metadata: { kind: ReceiptKind; id: number; number: string };
};

/** What the handlers do besides HTTP, injectable for tests. */
export interface ReceiptDeps {
  load(kind: ReceiptKind, id: number, userId: string): Promise<ReceiptLookup<Receipt>>;
  loadEmail(userId: string): Promise<string | null>;
  audit(values: ReceiptAudit): Promise<unknown>;
  render(receipt: Receipt, out: Writable): Promise<void>;
  mailConfigured(): boolean;
  sendEmail(to: string, mail: { number: string; summary: string; filename: string; pdf: Buffer }): Promise<void>;
}

const appDeps: ReceiptDeps = {
  load: (kind, id, userId) => (kind === "trip" ? loadTripReceipt(id, userId) : loadReservationReceipt(id, userId)),
  loadEmail: loadAccountEmail,
  audit: (values) => db.insert(auditLogsTable).values(values),
  render: writeReceiptPdf,
  mailConfigured: isMailConfigured,
  sendEmail: sendTripReceiptEmail,
};

const NOT_FOUND: Record<ReceiptKind, string> = { trip: "Trip not found", reservation: "Reservation not found" };
const NOT_COMPLETED: Record<ReceiptKind, string> = {
  trip: "A receipt is available once the trip is completed.",
  reservation: "A receipt is available once the ride is completed.",
};
export const EMAIL_UNAVAILABLE = "Email is not available right now.";

/** `json` (the default) or `pdf`; anything else is null. */
export function parseReceiptFormat(value: unknown): "json" | "pdf" | null {
  if (value === undefined) return "json";
  return value === "json" || value === "pdf" ? value : null;
}

const asKind = (receipt: Receipt): ReceiptKind => receipt.kind;
const auditRow = (userId: string, action: ReceiptAudit["action"], id: number, receipt: Receipt): ReceiptAudit => ({
  actorUserId: userId,
  action,
  metadata: { kind: asKind(receipt), id, number: receipt.number },
});

/** Resolves the id, applies owner and completed rules, and answers the error itself; null when it did. */
async function lookup(
  deps: ReceiptDeps,
  kind: ReceiptKind,
  req: Request,
  res: Response,
): Promise<{ id: number; userId: string; receipt: Receipt } | null> {
  const id = parseIdParam(req.params.id as string);
  if (id === null) {
    res.status(400).json({ error: kind === "trip" ? "Invalid trip ID" : "Invalid reservation ID" });
    return null;
  }
  const userId = (req as AuthenticatedRequest).user.id;
  const found = await deps.load(kind, id, userId);
  if (!found.ok) {
    if (found.reason === "not_completed") res.status(409).json({ error: NOT_COMPLETED[kind] });
    else res.status(404).json({ error: NOT_FOUND[kind] });
    return null;
  }
  return { id, userId, receipt: found.receipt };
}

function noStore(res: Response): void {
  res.setHeader("Cache-Control", "no-store");
}

export function receiptHandler(kind: ReceiptKind, deps: ReceiptDeps = appDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    const format = parseReceiptFormat(req.query.format);
    if (!format) {
      res.status(400).json({ error: "format must be json or pdf" });
      return;
    }
    const found = await lookup(deps, kind, req, res);
    if (!found) return;
    noStore(res);
    if (format === "json") {
      res.status(200).json(found.receipt);
      return;
    }
    await deps.audit(auditRow(found.userId, "receipt.generated", found.id, found.receipt));
    res.status(200);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${receiptFilename(found.receipt.number)}"`);
    // The app saves the file under the server's name.
    res.setHeader("Access-Control-Expose-Headers", "Content-Disposition");
    try {
      await deps.render(found.receipt, res);
    } catch (err) {
      // Once bytes are out the error handler can't answer; cut the download.
      if (!res.headersSent) throw err;
      req.log?.error({ err }, "Receipt PDF stream failed");
      res.destroy(err instanceof Error ? err : undefined);
    }
  };
}

async function renderToBuffer(deps: ReceiptDeps, receipt: Receipt): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (chunk: Buffer) => chunks.push(chunk));
  await deps.render(receipt, out);
  return Buffer.concat(chunks);
}

export function receiptEmailHandler(kind: ReceiptKind, deps: ReceiptDeps = appDeps) {
  return async (req: Request, res: Response): Promise<void> => {
    // Checked first so an unconfigured server answers the same whatever the id.
    if (!deps.mailConfigured()) {
      res.status(503).json({ error: EMAIL_UNAVAILABLE });
      return;
    }
    const found = await lookup(deps, kind, req, res);
    if (!found) return;
    noStore(res);
    const to = await deps.loadEmail(found.userId);
    if (!to) {
      res.status(409).json({ error: "Your account has no email address." });
      return;
    }
    try {
      const pdf = await renderToBuffer(deps, found.receipt);
      await deps.sendEmail(to, {
        number: found.receipt.number,
        summary: receiptSummary(found.receipt),
        filename: receiptFilename(found.receipt.number),
        pdf,
      });
    } catch (err) {
      logger.error({ err, receipt: found.receipt.number }, "Receipt email failed");
      res.status(502).json({ error: "We couldn't send the email. Try again later." });
      return;
    }
    await deps.audit(auditRow(found.userId, "receipt.emailed", found.id, found.receipt));
    res.status(200).json({ sent: true, maskedEmail: maskEmail(to) });
  };
}

/** Only the PDF counts against the limit; the JSON receipt is a cheap read. */
export function limitPdfOnly(req: Request, res: Response, next: NextFunction): void {
  if (req.query.format === "pdf") receiptLimiter(req, res, next);
  else next();
}

router.get("/trips/:id/receipt", requireAuth, limitPdfOnly, receiptHandler("trip"));
router.get("/fixed-loop/reservations/:id/receipt", requireAuth, limitPdfOnly, receiptHandler("reservation"));
router.post("/trips/:id/receipt/email", requireAuth, receiptLimiter, receiptEmailHandler("trip"));
router.post("/fixed-loop/reservations/:id/receipt/email", requireAuth, receiptLimiter, receiptEmailHandler("reservation"));

export type { TripReceipt, ReservationReceipt };
export default router;
