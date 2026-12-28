import { Router, type IRouter } from "express";
import { asc, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, auditLogsTable, chargingStationsTable, driverProfilesTable } from "@workspace/db";
import {
  hasProvincialAdminAccess,
  requireAuth,
  requireRole,
  type AuthenticatedRequest,
} from "../middlewares/auth";
import { readIntensiveLimiter } from "../lib/rate-limit";
import { SERVICE_CLASSES } from "../lib/service-class";
import {
  OUTSIDE_APAYAO_MESSAGE,
  isInsideApayao,
  sortStationsForDriver,
  stationsForClass,
} from "../lib/charging-stations";

const router: IRouter = Router();

/** PostGIS stores x = longitude and y = latitude. */
const stationColumns = {
  id: chargingStationsTable.id,
  name: chargingStationsTable.name,
  lat: sql<number>`ST_Y(${chargingStationsTable.position})`.mapWith(Number),
  lon: sql<number>`ST_X(${chargingStationsTable.position})`.mapWith(Number),
  serves: chargingStationsTable.serves,
  chargerType: chargingStationsTable.chargerType,
  spots: chargingStationsTable.spots,
  openingHours: chargingStationsTable.openingHours,
  contactName: chargingStationsTable.contactName,
  contactPhone: chargingStationsTable.contactPhone,
  notes: chargingStationsTable.notes,
  isActive: chargingStationsTable.isActive,
  updatedAt: chargingStationsTable.updatedAt,
};

type StationRow = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  serves: string[];
  chargerType: string | null;
  spots: number | null;
  openingHours: string | null;
  contactName: string | null;
  contactPhone: string | null;
  notes: string | null;
  isActive: boolean;
  updatedAt: Date;
};

function toJson(row: StationRow) {
  return { ...row, updatedAt: row.updatedAt.toISOString() };
}

/** Trimmed text of at most 200 characters; an empty string becomes null. */
const optionalText = z
  .string()
  .trim()
  .max(200)
  .nullable()
  .transform((v) => (v === null || v === "" ? null : v));

const fields = {
  name: z.string().trim().min(1).max(120),
  lat: z.number().finite(),
  lon: z.number().finite(),
  serves: z
    .array(z.enum(SERVICE_CLASSES))
    .min(1)
    .refine((v) => new Set(v).size === v.length, "serves must not contain duplicates"),
  chargerType: optionalText,
  spots: z.number().int().min(1).max(100).nullable(),
  openingHours: optionalText,
  contactName: optionalText,
  contactPhone: optionalText,
  notes: optionalText,
};

const CreateBody = z.object({
  name: fields.name,
  lat: fields.lat,
  lon: fields.lon,
  serves: fields.serves,
  chargerType: fields.chargerType.optional(),
  spots: fields.spots.optional(),
  openingHours: fields.openingHours.optional(),
  contactName: fields.contactName.optional(),
  contactPhone: fields.contactPhone.optional(),
  notes: fields.notes.optional(),
  isActive: z.boolean().optional(),
});

const UpdateBody = z.object({
  name: fields.name.optional(),
  lat: fields.lat.optional(),
  lon: fields.lon.optional(),
  serves: fields.serves.optional(),
  chargerType: fields.chargerType.optional(),
  spots: fields.spots.optional(),
  openingHours: fields.openingHours.optional(),
  contactName: fields.contactName.optional(),
  contactPhone: fields.contactPhone.optional(),
  notes: fields.notes.optional(),
  isActive: z.boolean().optional(),
});

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  if (!issue) return "Invalid request";
  return issue.path.length > 0 ? `${issue.path.join(".")}: ${issue.message}` : issue.message;
}

const pointSql = (lat: number, lon: number) => sql`ST_SetSRID(ST_MakePoint(${lon}, ${lat}), 4326)`;

/** Fields recorded in audit rows (the audit rows hold before/after values). */
const AUDITED = [
  "name",
  "lat",
  "lon",
  "serves",
  "chargerType",
  "spots",
  "openingHours",
  "contactName",
  "contactPhone",
  "notes",
  "isActive",
] as const;

function pick(row: StationRow, keys: readonly (typeof AUDITED)[number][]) {
  const out: Record<string, unknown> = {};
  for (const key of keys) out[key] = row[key];
  return out;
}

const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

router.get(
  "/admin/charging-stations",
  requireAuth,
  requireRole("admin"),
  async (_req, res): Promise<void> => {
    const rows = await db
      .select(stationColumns)
      .from(chargingStationsTable)
      .orderBy(asc(chargingStationsTable.name));
    res.json(rows.map(toJson));
  },
);

router.post(
  "/admin/charging-stations",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const parsed = CreateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstIssue(parsed.error) });
      return;
    }
    const input = parsed.data;
    if (!isInsideApayao(input.lat, input.lon)) {
      res.status(400).json({ error: OUTSIDE_APAYAO_MESSAGE });
      return;
    }

    const created = await db.transaction(async (trx) => {
      const [inserted] = await trx
        .insert(chargingStationsTable)
        .values({
          name: input.name,
          position: pointSql(input.lat, input.lon),
          serves: input.serves,
          chargerType: input.chargerType ?? null,
          spots: input.spots ?? null,
          openingHours: input.openingHours ?? null,
          contactName: input.contactName ?? null,
          contactPhone: input.contactPhone ?? null,
          notes: input.notes ?? null,
          isActive: input.isActive ?? true,
        })
        .returning(stationColumns);
      await trx.insert(auditLogsTable).values({
        actorUserId: authReq.user.id,
        action: "charging_station.created",
        metadata: { stationId: inserted.id, after: pick(inserted, AUDITED) },
      });
      return inserted;
    });

    res.status(201).json(toJson(created));
  },
);

router.patch(
  "/admin/charging-stations/:id",
  requireAuth,
  requireRole("admin"),
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const id = String(req.params.id ?? "");
    if (!z.string().uuid().safeParse(id).success) {
      res.status(400).json({ error: "Invalid charging station ID" });
      return;
    }
    const parsed = UpdateBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: firstIssue(parsed.error) });
      return;
    }
    const input = parsed.data;
    if ((input.lat === undefined) !== (input.lon === undefined)) {
      res.status(400).json({ error: "lat and lon must be sent together" });
      return;
    }
    if (input.lat !== undefined && input.lon !== undefined && !isInsideApayao(input.lat, input.lon)) {
      res.status(400).json({ error: OUTSIDE_APAYAO_MESSAGE });
      return;
    }

    const set: Partial<Omit<typeof chargingStationsTable.$inferInsert, "position">> & {
      position?: SQL;
    } = {};
    if (input.name !== undefined) set.name = input.name;
    if (input.lat !== undefined && input.lon !== undefined) {
      set.position = pointSql(input.lat, input.lon);
    }
    if (input.serves !== undefined) set.serves = input.serves;
    if (input.chargerType !== undefined) set.chargerType = input.chargerType;
    if (input.spots !== undefined) set.spots = input.spots;
    if (input.openingHours !== undefined) set.openingHours = input.openingHours;
    if (input.contactName !== undefined) set.contactName = input.contactName;
    if (input.contactPhone !== undefined) set.contactPhone = input.contactPhone;
    if (input.notes !== undefined) set.notes = input.notes;
    if (input.isActive !== undefined) set.isActive = input.isActive;
    if (Object.keys(set).length === 0) {
      res.status(400).json({ error: "No fields to update" });
      return;
    }

    const result = await db.transaction(async (trx) => {
      const [before] = await trx
        .select(stationColumns)
        .from(chargingStationsTable)
        .where(eq(chargingStationsTable.id, id))
        .for("update");
      if (!before) return null;

      const [after] = await trx
        .update(chargingStationsTable)
        .set({ ...set, updatedAt: new Date() })
        .where(eq(chargingStationsTable.id, id))
        .returning(stationColumns);

      const changed = AUDITED.filter((key) => !sameValue(before[key], after[key]));
      await trx.insert(auditLogsTable).values({
        actorUserId: authReq.user.id,
        action: "charging_station.updated",
        metadata: { stationId: id, name: before.name, before: pick(before, changed), after: pick(after, changed) },
      });
      return after;
    });

    if (!result) {
      res.status(404).json({ error: "Charging station not found" });
      return;
    }
    res.json(toJson(result));
  },
);

/** A usable origin only when both lat and lon are valid coordinates. */
function parseOrigin(query: Record<string, unknown>): { lat: number; lon: number } | null {
  const parse = (v: unknown, limit: number): number | null => {
    if (typeof v !== "string" || v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && Math.abs(n) <= limit ? n : null;
  };
  const lat = parse(query.lat, 90);
  const lon = parse(query.lon, 180);
  return lat === null || lon === null ? null : { lat, lon };
}

router.get(
  "/drivers/charging-stations",
  requireAuth,
  requireRole("driver", "admin"),
  readIntensiveLimiter,
  async (req, res): Promise<void> => {
    const authReq = req as AuthenticatedRequest;
    const origin = parseOrigin(req.query);

    let serviceClass: string | null = null;
    if (!hasProvincialAdminAccess(authReq.user.role)) {
      const [profile] = await db
        .select({ serviceClass: driverProfilesTable.serviceClass })
        .from(driverProfilesTable)
        .where(eq(driverProfilesTable.userId, authReq.user.id))
        .limit(1);
      if (!profile) {
        res.json([]);
        return;
      }
      serviceClass = profile.serviceClass;
    }

    const rows = await db
      .select(stationColumns)
      .from(chargingStationsTable)
      .where(eq(chargingStationsTable.isActive, true));
    const visible = stationsForClass(rows, serviceClass);
    res.json(sortStationsForDriver(visible, origin).map(toJson));
  },
);

export default router;
