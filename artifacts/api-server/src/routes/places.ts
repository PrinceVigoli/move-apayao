import { Router, type IRouter, type Response } from "express";
import { findPlace, PlacesError, searchPlaces } from "../lib/google-places";
import { logger } from "../lib/logger";
import { placeSearchLimiter } from "../lib/rate-limit";
import { requireAuth } from "../middlewares/auth";

const router: IRouter = Router();

// Place search for the c-trike booking page. The apps ask this server, not
// Google: every request is paid, and a key inside an app can be taken out of it.
//
// Nothing is kept for the next search: Google's terms don't allow storing the
// names and addresses it gives.
//
// The `sessiontoken` of both questions ties the searches for one place and the
// choice together: Google then charges them as one.
const apiKey = () => process.env.GOOGLE_PLACES_API_KEY?.trim();
const textOf = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The app then says "Tap the map instead". Never an empty list, which would read as "No place found". */
function sendFailure(res: Response, err: unknown, error: string): void {
  logger.error({ err }, error);
  res.status(502).json({ error, ...(err instanceof PlacesError ? { googleStatus: err.status } : {}) });
}

/**
 * GET /api/places/search?q=<text>[&sessiontoken=<token>]
 *
 * Places in the service area whose name fits the typed text:
 * `{ predictions: [{ placeId, primary, secondary }] }`. The `placeId` is only
 * good for /places/details. Without a key the list is empty and marked
 * `unavailable`.
 */
router.get("/places/search", requireAuth, placeSearchLimiter, async (req, res): Promise<void> => {
  const text = textOf(req.query.q);
  if (text.length < 2) {
    res.json({ predictions: [] });
    return;
  }
  const key = apiKey();
  if (!key) {
    res.json({ predictions: [], unavailable: true });
    return;
  }
  try {
    res.json({ predictions: await searchPlaces(key, text, textOf(req.query.sessiontoken)) });
  } catch (err) {
    sendFailure(res, err, "Place search unavailable");
  }
});

/**
 * GET /api/places/details?placeId=<id>[&sessiontoken=<token>]
 *
 * Where the chosen place is: `{ lat, lon, address }`. The app puts a pin there,
 * so a wrong pick is seen on the map before anything is booked.
 */
router.get("/places/details", requireAuth, placeSearchLimiter, async (req, res): Promise<void> => {
  const placeId = textOf(req.query.placeId);
  if (!placeId) {
    res.status(400).json({ error: "Missing placeId" });
    return;
  }
  const key = apiKey();
  if (!key) {
    res.status(503).json({ error: "Place lookup unavailable" });
    return;
  }
  try {
    res.json(await findPlace(key, placeId, textOf(req.query.sessiontoken)));
  } catch (err) {
    sendFailure(res, err, "Place lookup unavailable");
  }
});

export default router;
