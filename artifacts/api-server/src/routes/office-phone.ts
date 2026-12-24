import { Router, type IRouter } from "express";
import { z } from "zod";
import { requireAdminScope, type ScopedRequest } from "../lib/admin-scope";
import { BAD_OFFICE_PHONE, cleanOfficePhone, editableOfficePhoneAreas, isOfficePhoneArea } from "../lib/office-phone";
import { driverOfficePhone, listOfficePhones, saveOfficePhone } from "../lib/office-phone-db";
import { requireAuth, requireRole, type AuthenticatedRequest } from "../middlewares/auth";

/**
 * The MOVE office number on the drivers' "Call the office" buttons. Provincial
 * admins see and change all of them; a municipal admin changes only their own
 * town's and also reads the provincial one. A driver gets one number and
 * nothing about who set it. Both driver apps (no variant guard).
 */
const router: IRouter = Router();

/** Null, or an empty field, removes the number. The field must be sent. */
const Body = z.object({ phone: z.string().max(100).nullable() });

/** GET /api/admin/office-phones */
router.get("/admin/office-phones", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  const list = await listOfficePhones((req as ScopedRequest).adminScope);
  res.setHeader("Cache-Control", "no-store");
  res.json(list);
});

/** PUT /api/admin/office-phones/:area — `{ phone }`, the province or a town by its name. */
router.put("/admin/office-phones/:area", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  const { user, adminScope } = req as ScopedRequest;
  const area = req.params.area;
  if (!isOfficePhoneArea(area)) {
    res.status(404).json({ error: "There is no office number for that place.", code: "OFFICE_PHONE_AREA_NOT_FOUND" });
    return;
  }
  if (!editableOfficePhoneAreas(adminScope).includes(area)) {
    res.status(403).json({ error: "You can only change your own town's office number.", code: "OFFICE_PHONE_NOT_YOURS" });
    return;
  }
  const body = Body.safeParse(req.body);
  const typed = body.data?.phone?.trim();
  const phone = typed ? cleanOfficePhone(typed) : null;
  if (!body.success || (typed && !phone)) {
    res.status(400).json({ error: BAD_OFFICE_PHONE, code: "OFFICE_PHONE_INVALID" });
    return;
  }
  const row = await saveOfficePhone(user.id, adminScope, area, phone);
  res.setHeader("Cache-Control", "no-store");
  res.json(row);
});

/** GET /api/driver/office-phone — an approved driver or one still waiting for approval. */
router.get("/driver/office-phone", requireAuth, requireRole("driver", "driver_applicant"), async (req, res): Promise<void> => {
  const phone = await driverOfficePhone((req as AuthenticatedRequest).user.id);
  res.setHeader("Cache-Control", "no-store");
  res.json({ phone });
});

export default router;
