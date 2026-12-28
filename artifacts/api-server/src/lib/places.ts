import { PLACE_KINDS, type Municipality, type PlaceKind } from "@workspace/db";
import { isMunicipality, type AdminScope } from "./admin-scope";
import { isInsideApayao, OUTSIDE_APAYAO_MESSAGE } from "./charging-stations";
import type { FoundPlace, PlaceSpot } from "./google-places";
import { placeKey } from "./place-match";
import { isInServiceArea } from "./service-area";

/** What the office fills in for a place. */
export interface PlaceFields {
  name: string;
  otherNames: string[];
  kind: PlaceKind;
  municipality: Municipality;
  lat: number;
  lon: number;
  shown: boolean;
}

export interface StoredPlace extends PlaceFields {
  id: number;
  osmId: string | null;
  updatedAt: Date;
}

const MAX_NAME = 100;
const MAX_OTHER_NAMES = 10;
/** The largest id the table can hold: Postgres refuses to compare with a larger one. */
export const MAX_PLACE_ID = 2_147_483_647;

const singleSpaced = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
/** Control signs, invisible ones and halves of a sign. Postgres takes no NUL. The four by number are Korean letters without a shape. */
const cannotBeShown = (name: string) => /[\p{C}\u115f\u1160\u3164\uffa0]/u.test(name);
const roundPin = (degrees: number) => Math.round(degrees * 1e7) / 1e7;

/** The form of the Places page, cleaned, or a sentence about the first thing that is wrong. */
export function cleanPlace(body: unknown, scope: AdminScope): { ok: true; place: PlaceFields } | { ok: false; error: string } {
  const form = (body ?? {}) as Record<keyof PlaceFields, unknown>;
  const refuse = (error: string) => ({ ok: false as const, error });

  const name = singleSpaced(form.name);
  if (name.length < 2 || name.length > MAX_NAME || !placeKey(name)) return refuse("Enter a name of 2 to 100 letters.");
  if (cannotBeShown(name)) return refuse("The name has signs that cannot be shown.");

  const typedNames: unknown = form.otherNames;
  if (!Array.isArray(typedNames) || typedNames.some((other) => typeof other !== "string")) return refuse("Enter at most 10 other names.");
  const seen = new Set(["", placeKey(name)]);
  const otherNames = typedNames.map(singleSpaced).filter((other) => {
    const key = placeKey(other);
    return !seen.has(key) && seen.add(key);
  });
  if (otherNames.length > MAX_OTHER_NAMES) return refuse("Enter at most 10 other names.");
  if (otherNames.some((other) => other.length > MAX_NAME)) return refuse("Another name can have at most 100 letters.");
  if (otherNames.some(cannotBeShown)) return refuse("The name has signs that cannot be shown.");

  const kind = PLACE_KINDS.find((known) => known === form.kind);
  if (!kind) return refuse("Choose what kind of place it is.");

  const municipality = scope.kind === "province" ? form.municipality : scope.municipality;
  if (!isMunicipality(municipality)) return refuse("Choose a town.");

  const { lat, lon, shown } = form;
  if (typeof lat !== "number" || typeof lon !== "number" || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return refuse("Tap the map where the place is.");
  }
  if (!isInsideApayao(lat, lon)) return refuse(OUTSIDE_APAYAO_MESSAGE);
  if (typeof shown !== "boolean") return refuse("Say if the place is shown in the app.");

  return { ok: true, place: { name, otherNames, kind, municipality, lat: roundPin(lat), lon: roundPin(lon), shown } };
}

export function nameTakenText(town: Municipality, hidden: boolean): string {
  return `${town} already has a place with this name.${hidden ? " It is hidden: show it again instead." : ""}`;
}

/** A place for the admin page. */
export function placeView(place: StoredPlace) {
  return {
    id: place.id,
    name: place.name,
    otherNames: place.otherNames,
    kind: place.kind,
    municipality: place.municipality,
    lat: place.lat,
    lon: place.lon,
    shown: place.shown,
    inServiceArea: isInServiceArea(place),
    updatedAt: place.updatedAt.toISOString(),
  };
}

/** Marks an id of ours. Google's ids have no colon. */
const OWN_ID = "own:";

/** undefined: not an id of ours. null: ours, but no place can have it. */
export function ownPlaceId(placeId: string): number | null | undefined {
  if (!placeId.startsWith(OWN_ID)) return undefined;
  const digits = placeId.slice(OWN_ID.length);
  return /^[1-9]\d*$/.test(digits) && Number(digits) <= MAX_PLACE_ID ? Number(digits) : null;
}

/** A row in the search of the passenger app. OpenStreetMap's licence asks for its name where the places are shown. */
export function searchRow(place: StoredPlace): FoundPlace {
  return { placeId: `${OWN_ID}${place.id}`, primary: place.name, secondary: `${place.municipality} · © OpenStreetMap` };
}

/** Where a chosen place is. The address is saved with the trip, so the credit is not in it. */
export function placeSpot(place: StoredPlace): PlaceSpot {
  return { lat: place.lat, lon: place.lon, address: `${place.name}, ${place.municipality}, Apayao` };
}

/** Our list as a public GeoJSON file, with what OpenStreetMap's licence asks for at the top. */
export function placesFile(places: readonly StoredPlace[], now: Date) {
  return {
    type: "FeatureCollection",
    title: "Places in Apayao, from the MOVE Apayao app",
    license: "Open Database License (ODbL) 1.0, https://opendatacommons.org/licenses/odbl/1-0/",
    attribution: "© OpenStreetMap contributors, https://www.openstreetmap.org/copyright",
    changes: "A changed and extended part of OpenStreetMap: names corrected and written out, other names, kinds, towns and new places added.",
    generatedAt: now.toISOString(),
    features: places.map((place) => ({
      type: "Feature",
      id: place.id,
      geometry: { type: "Point", coordinates: [place.lon, place.lat] },
      properties: {
        name: place.name,
        other_names: place.otherNames,
        kind: place.kind,
        town: place.municipality,
        osm_id: place.osmId,
      },
    })),
  };
}
