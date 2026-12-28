import { Router, type IRouter, type Response } from "express";
import { findPlace, PlacesError, searchPlaces, type FoundPlace } from "../lib/google-places";
import { logger } from "../lib/logger";
import { findOwnPlaces, prepareForSearch } from "../lib/place-match";
import { ownPlaceId, placesFile, placeSpot, searchRow, type StoredPlace } from "../lib/places";
import { findablePlace, findablePlaces } from "../lib/places-db";
import { placeSearchLimiter } from "../lib/rate-limit";
import { requireAuth } from "../middlewares/auth";

// Place search for the c-trike booking page. Our own list is asked first,
// Google only when it has no answer, and the two are never in one answer. The
// apps ask this server, not Google: every request is paid, and a key inside an
// app can be taken out of it.
//
// Nothing of Google's is kept for the next search: its terms don't allow
// storing the names and addresses it gives. Our list is read each time, so a
// place the office just saved is found at once.
//
// The `sessiontoken` of both questions ties the searches for one place and the
// choice together: Google then charges them as one.

const MAX_LETTERS = 100;
const MAX_OWN_ROWS = 8;

/** Our own list as passengers may see it, injectable for tests. */
export interface OwnList {
  all(): Promise<StoredPlace[]>;
  one(id: number): Promise<StoredPlace | null>;
}

const savedList: OwnList = { all: findablePlaces, one: findablePlace };

const apiKey = () => process.env.GOOGLE_PLACES_API_KEY?.trim();
const textOf = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/** The app then says "Tap the map instead". Never an empty list, which would read as "No place found". */
function sendFailure(res: Response, err: unknown, error: string): void {
  logger.error({ err }, error);
  res.status(502).json({ error, ...(err instanceof PlacesError ? { googleStatus: err.status } : {}) });
}

/** Rows of our own list. None when it can't be read: then Google is asked. */
async function ownRows(own: OwnList, text: string): Promise<FoundPlace[]> {
  try {
    return findOwnPlaces(prepareForSearch(await own.all()), text, MAX_OWN_ROWS).map(searchRow);
  } catch (err) {
    logger.error({ err }, "Own list of places unavailable");
    return [];
  }
}

export function createPlacesRouter(own: OwnList = savedList): IRouter {
  const router: IRouter = Router();

  /**
   * GET /api/places/search?q=<text>[&sessiontoken=<token>]
   *
   * Places in the service area whose name fits the typed text:
   * `{ predictions: [{ placeId, primary, secondary }] }`. The `placeId` is only
   * good for /places/details. Without a key the list has only our own places;
   * with none of those it is empty and marked `unavailable`.
   */
  router.get("/places/search", requireAuth, placeSearchLimiter, async (req, res): Promise<void> => {
    const text = [...textOf(req.query.q)].slice(0, MAX_LETTERS).join("");
    if (text.length < 2) {
      res.json({ predictions: [] });
      return;
    }
    const ours = await ownRows(own, text);
    if (ours.length > 0) {
      res.json({ predictions: ours });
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
    const ownId = ownPlaceId(placeId);
    if (ownId !== undefined) {
      try {
        const place = ownId === null ? null : await own.one(ownId);
        if (place) res.json(placeSpot(place));
        else res.status(404).json({ error: "Place not found" });
      } catch (err) {
        sendFailure(res, err, "Place lookup unavailable");
      }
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

  /**
   * GET /api/places/open-data
   *
   * Every place the search can show, as a GeoJSON file for everybody, no
   * sign-in: OpenStreetMap's licence asks for it. Who changed a place and which
   * ones are hidden is not in it.
   */
  router.get("/places/open-data", async (_req, res): Promise<void> => {
    // Read first: after a failure the server's own error must not be a file to save.
    const file = placesFile(await own.all(), new Date());
    res.attachment("move-apayao-places.geojson").json(file);
  });

  return router;
}

export default createPlacesRouter();
