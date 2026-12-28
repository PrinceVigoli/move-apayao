import { and, asc, eq, sql, type SQL } from "drizzle-orm";
import { auditLogsTable, db, placesTable } from "@workspace/db";
import { driverScopeCondition, scopeForAudit, type AdminScope } from "./admin-scope";
import { placeKey } from "./place-match";
import type { PlaceFields, StoredPlace } from "./places";
import { isInServiceArea } from "./service-area";

const columns = {
  id: placesTable.id,
  name: placesTable.name,
  otherNames: placesTable.otherNames,
  kind: placesTable.kind,
  municipality: placesTable.municipality,
  lat: sql<number>`ST_Y(${placesTable.position})`.mapWith(Number),
  lon: sql<number>`ST_X(${placesTable.position})`.mapWith(Number),
  shown: placesTable.shown,
  osmId: placesTable.osmId,
  updatedAt: placesTable.updatedAt,
};

async function readPlaces(where: SQL | undefined): Promise<StoredPlace[]> {
  const rows = await db.select(columns).from(placesTable).where(where).orderBy(asc(placesTable.name), asc(placesTable.municipality));
  // The table has a CHECK for the town.
  return rows as StoredPlace[];
}

/** What a passenger can find: shown, and where rides can be booked. */
async function findable(where?: SQL): Promise<StoredPlace[]> {
  const places = await readPlaces(and(eq(placesTable.shown, true), where));
  return places.filter((place) => isInServiceArea(place));
}

export async function findablePlaces(): Promise<StoredPlace[]> {
  return findable();
}

export async function findablePlace(id: number): Promise<StoredPlace | null> {
  const [place] = await findable(eq(placesTable.id, id));
  return place ?? null;
}

/** Every place that is not hidden, in the whole province: an SOS can come from where no ride can be booked. */
export async function shownPlaces(): Promise<StoredPlace[]> {
  return readPlaces(eq(placesTable.shown, true));
}

/** Hidden places too. A municipal admin gets those of their own town. */
export async function listPlaces(scope: AdminScope): Promise<StoredPlace[]> {
  return readPlaces(driverScopeCondition(scope, placesTable.municipality));
}

/** Fields recorded in audit rows. */
const AUDITED = ["name", "otherNames", "kind", "municipality", "lat", "lon", "shown"] as const;

const pick = (place: PlaceFields, keys: readonly (typeof AUDITED)[number][]) =>
  Object.fromEntries(keys.map((key) => [key, place[key]]));

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const rowOf = (actorId: string, place: PlaceFields) => ({
  name: place.name,
  nameKey: placeKey(place.name),
  otherNames: place.otherNames,
  kind: place.kind,
  municipality: place.municipality,
  position: sql`ST_SetSRID(ST_MakePoint(${place.lon}, ${place.lat}), 4326)`,
  shown: place.shown,
  updatedBy: actorId,
});

/** Throws a unique violation when the town has a place with this name. */
export async function createPlace(actorId: string, scope: AdminScope, place: PlaceFields): Promise<StoredPlace> {
  return db.transaction(async (tx) => {
    const [created] = (await tx.insert(placesTable).values(rowOf(actorId, place)).returning(columns)) as StoredPlace[];
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "place.created",
      metadata: { placeId: created!.id, after: pick(created!, AUDITED), scope: scopeForAudit(scope) },
    });
    return created!;
  });
}

/**
 * Null: no such place, or another town's. The same values again change
 * nothing. Throws a unique violation when the town has another place with
 * this name.
 */
export async function updatePlace(actorId: string, scope: AdminScope, id: number, place: PlaceFields): Promise<StoredPlace | null> {
  return db.transaction(async (tx) => {
    const [before] = (await tx
      .select(columns)
      .from(placesTable)
      .where(and(eq(placesTable.id, id), driverScopeCondition(scope, placesTable.municipality)))
      .for("update")) as StoredPlace[];
    if (!before) return null;
    const changed = AUDITED.filter((key) => !sameValue(before[key], place[key]));
    if (changed.length === 0) return before;

    const [after] = (await tx
      .update(placesTable)
      .set({ ...rowOf(actorId, place), updatedAt: new Date() })
      .where(eq(placesTable.id, id))
      .returning(columns)) as StoredPlace[];
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "place.updated",
      metadata: { placeId: id, name: before.name, before: pick(before, changed), after: pick(after!, changed), scope: scopeForAudit(scope) },
    });
    return after!;
  });
}

/** Whether the place that has this name in this town is hidden. */
export async function isNamesakeHidden({ municipality, name }: PlaceFields): Promise<boolean> {
  const [other] = await db
    .select({ shown: placesTable.shown })
    .from(placesTable)
    .where(and(eq(placesTable.municipality, municipality), eq(placesTable.nameKey, placeKey(name))));
  return other?.shown === false;
}
