import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAdminScope, type ScopedRequest } from "../lib/admin-scope";
import { BAD_EMERGENCY_PHONE, cleanEmergencyPhone, isEmergencyPhoneKind } from "../lib/emergency-phone";
import { listEmergencyPhones, saveEmergencyPhone } from "../lib/emergency-phone-db";
import { editableOfficePhoneAreas, isOfficePhoneArea } from "../lib/office-phone";
import { requireAuth } from "../middlewares/auth";

/**
 * The numbers of the police, the rescue team and the hospital on the page of
 * an SOS. Every admin reads all of them; a municipal admin changes only their
 * own town's.
 */
const router: IRouter = Router();

/** Null, or an empty field, removes the number. The field must be sent. */
const Body = z.object({ phone: z.string().max(100).nullable() });

/** GET /api/admin/emergency-phones */
router.get("/admin/emergency-phones", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  const list = await listEmergencyPhones((req as ScopedRequest).adminScope);
  res.setHeader("Cache-Control", "no-store");
  res.json(list);
});

/** PUT /api/admin/emergency-phones/:area/:kind — `{ phone }`, the province or a town by its name; police, rescue or hospital. */
router.put("/admin/emergency-phones/:area/:kind", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  const { user, adminScope } = req as ScopedRequest;
  const { area, kind } = req.params;
  if (!isOfficePhoneArea(area) || !isEmergencyPhoneKind(kind)) {
    res.status(404).json({ error: "There is no such emergency number.", code: "EMERGENCY_PHONE_NOT_FOUND" });
    return;
  }
  if (!editableOfficePhoneAreas(adminScope).includes(area)) {
    res.status(403).json({ error: "You can only change your own town's numbers.", code: "EMERGENCY_PHONE_NOT_YOURS" });
    return;
  }
  const body = Body.safeParse(req.body);
  const typed = body.data?.phone?.trim();
  const phone = typed ? cleanEmergencyPhone(typed) : null;
  if (!body.success || (typed && !phone)) {
    res.status(400).json({ error: BAD_EMERGENCY_PHONE, code: "EMERGENCY_PHONE_INVALID" });
    return;
  }
  const row = await saveEmergencyPhone(user.id, adminScope, area, kind, phone);
  res.setHeader("Cache-Control", "no-store");
  res.json(row);
});

export default router;
