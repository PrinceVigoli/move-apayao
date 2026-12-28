import { Router, type IRouter, type Response } from "express";
import { requireAdminScope, type ScopedRequest } from "../lib/admin-scope";
import { parseIdParam } from "../lib/http";
import { isUniqueViolation } from "../lib/pg-errors";
import { cleanPlace, MAX_PLACE_ID, nameTakenText, placeView, type PlaceFields } from "../lib/places";
import { createPlace, isNamesakeHidden, listPlaces, updatePlace } from "../lib/places-db";
import { serviceCircle } from "../lib/service-area";
import { requireAuth } from "../middlewares/auth";

/**
 * Our own list of places, for the Places page. Provincial admins see and
 * change all of them, a municipal admin those of their own town. There is no
 * delete: a place is hidden. Passengers read the list in routes/places.ts.
 */
const router: IRouter = Router();

function sendInvalid(res: Response, error: string): void {
  res.status(400).json({ error, code: "PLACE_INVALID" });
}

function sendNotFound(res: Response): void {
  res.status(404).json({ error: "This place was not found. Load the page again.", code: "PLACE_NOT_FOUND" });
}

/** Two places of a town can't have the same name. Any other error is thrown again. */
async function sendNameTaken(res: Response, err: unknown, place: PlaceFields): Promise<void> {
  if (!isUniqueViolation(err)) throw err;
  const hidden = await isNamesakeHidden(place);
  res.status(409).json({ error: nameTakenText(place.municipality, hidden), code: "PLACE_NAME_TAKEN" });
}

/** GET /api/admin/places */
router.get("/admin/places", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  res.setHeader("Cache-Control", "no-store");
  const places = await listPlaces((req as ScopedRequest).adminScope);
  res.json({ items: places.map(placeView), area: serviceCircle() });
});

/** POST /api/admin/places — the whole form. */
router.post("/admin/places", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  const { user, adminScope } = req as ScopedRequest;
  res.setHeader("Cache-Control", "no-store");
  const form = cleanPlace(req.body, adminScope);
  if (!form.ok) {
    sendInvalid(res, form.error);
    return;
  }
  try {
    res.status(201).json(placeView(await createPlace(user.id, adminScope, form.place)));
  } catch (err) {
    await sendNameTaken(res, err, form.place);
  }
});

/** PUT /api/admin/places/:id — the whole form again. Another town's place is not found. */
router.put("/admin/places/:id", requireAuth, requireAdminScope(), async (req, res): Promise<void> => {
  const { user, adminScope } = req as ScopedRequest;
  res.setHeader("Cache-Control", "no-store");
  const id = parseIdParam(req.params.id);
  if (id === null || id > MAX_PLACE_ID) {
    sendNotFound(res);
    return;
  }
  const form = cleanPlace(req.body, adminScope);
  if (!form.ok) {
    sendInvalid(res, form.error);
    return;
  }
  try {
    const place = await updatePlace(user.id, adminScope, id, form.place);
    if (place) res.json(placeView(place));
    else sendNotFound(res);
  } catch (err) {
    await sendNameTaken(res, err, form.place);
  }
});

export default router;
