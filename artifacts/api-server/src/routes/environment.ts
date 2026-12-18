import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";
import { FUELS, validateFactorSet, type EnvironmentalFactors } from "../lib/environment";
import { createFactorSet, listFactorSets, loadImpactSummary } from "../lib/environment-db";
import { manilaDate, parseManilaRange } from "../lib/manila-time";

/**
 * Environmental factor sets and the impact summary (Part 12). Admin only.
 * Every figure the summary returns is an estimate and is labelled so.
 */
const router: IRouter = Router();

// A factor is a non-negative number or null (not entered yet). The bounds
// only catch typing mistakes; real values are far below them.
const factor = z.number().finite().min(0).max(100).nullable().default(null);
const ClassFactorsBody = z
  .object({
    kwhPerKm: factor,
    baselineFuel: z.enum(FUELS).nullable().default(null),
    baselineLitresPerKm: factor,
  })
  .strict();

export const FactorSetBody = z
  .object({
    effectiveFrom: z.string(),
    sourceNote: z.string().trim().min(1, "A source note is required").max(2000),
    correction: z.boolean().default(false),
    factors: z
      .object({
        classes: z
          .object({ ejeep: ClassFactorsBody, ctrike: ClassFactorsBody, etrike: ClassFactorsBody })
          .strict(),
        fuelEmissionKgPerLitre: z.object({ gasoline: factor, diesel: factor }).strict(),
        gridEmissionKgPerKwh: factor,
      })
      .strict(),
  })
  .strict();

router.get(
  "/admin/environment/factors",
  requireAuth,
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    res.json(await listFactorSets());
  },
);

router.post(
  "/admin/environment/factors",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = FactorSetBody.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const path = issue?.path.join(".");
      res.status(400).json({ error: issue ? (path ? `${path}: ${issue.message}` : issue.message) : "Invalid factor set" });
      return;
    }
    const body = parsed.data;
    const today = manilaDate();
    const valid = validateFactorSet({ effectiveFrom: body.effectiveFrom, today, correction: body.correction });
    if (!valid.ok) {
      res.status(400).json({ error: valid.error });
      return;
    }
    const result = await createFactorSet(
      {
        effectiveFrom: body.effectiveFrom,
        sourceNote: body.sourceNote,
        correction: body.correction,
        factors: body.factors as EnvironmentalFactors,
        today,
      },
      { id: authReq.user.id, fullName: authReq.user.fullName },
    );
    if (result.status === "conflict") {
      res.status(409).json({ error: `A factor set already takes effect on ${body.effectiveFrom}. Sets can't be edited; choose another date.` });
      return;
    }
    res.status(201).json({ set: result.set });
  },
);

router.get(
  "/admin/environment/summary",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const parsed = parseManilaRange(req.query.from, req.query.to);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    res.json(await loadImpactSummary(parsed.range));
  },
);

export default router;
