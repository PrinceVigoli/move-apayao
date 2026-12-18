import { timingSafeEqual } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  auditLogsTable,
  db,
  driverProfilesTable,
  sweeperRunsTable,
  systemSettingsTable,
  usersTable,
  wellnessConsentsTable,
  wellnessDevicesTable,
  wellnessPairingsTable,
  wellnessSummariesTable,
} from "@workspace/db";
import { withDriverLock, type Transaction } from "./driver-lock";
import { correctCapture } from "./clock-skew";
import { isUniqueViolation } from "./pg-errors";
import { logger } from "./logger";
import { runExclusive } from "./sweeper-lock";
import { aggregateWellnessStats, type WellnessStatsRun } from "./wellness-stats-db";
import {
  PAIRING_POLL_SECONDS,
  PAIRING_TTL_MS,
  WELLNESS_CONSENT_VERSION,
  WELLNESS_HISTORY_HOURS,
  WELLNESS_RETENTION_DAYS,
  WELLNESS_SETTING_KEY,
  WORKDAY_HOUR_MAX,
  consentIsCurrent,
  drivingTimes,
  hashWellnessSecret,
  isPlausibleSummary,
  isWindowInShift,
  newPairingCode,
  newPollSecret,
  newWellnessDeviceToken,
  type DrivingTimes,
  type IngestRejection,
  type WellnessSummaryInput,
} from "./wellness";

/**
 * Part 13 database side: the global switch, consent, watch pairing, ingest,
 * reads and retention. Race rules (A16): the link is one conditional UPDATE;
 * the device token is issued at poll time under the driver lock, exactly
 * once; ingest is one INSERT … SELECT that locks the consent row FOR SHARE;
 * withdrawal locks the consent row FOR UPDATE, then revokes and deletes.
 * Lock order everywhere: driver lock → consent row → pairing / device rows.
 */

type Executor = typeof db | Transaction;

// ---- the global switch ---------------------------------------------------------

export interface WellnessSetting {
  enabled: boolean;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** The switch. A missing row (the default) means off. */
export async function readWellnessSetting(exec: Executor = db): Promise<WellnessSetting> {
  const [row] = await exec.select().from(systemSettingsTable).where(eq(systemSettingsTable.key, WELLNESS_SETTING_KEY));
  return {
    enabled: row?.value === true,
    updatedAt: row?.updatedAt.toISOString() ?? null,
    updatedBy: row?.updatedBy ?? null,
  };
}

export async function isWellnessEnabled(exec: Executor = db): Promise<boolean> {
  return (await readWellnessSetting(exec)).enabled;
}

/** Superadmin toggle, audited as `settings.wellness_toggled` (only when it changes). */
export async function setWellnessEnabled(actorId: string, enabled: boolean): Promise<WellnessSetting> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select()
      .from(systemSettingsTable)
      .where(eq(systemSettingsTable.key, WELLNESS_SETTING_KEY))
      .for("update");
    const previous = current?.value === true;
    // Idempotent: setting the current value writes nothing and audits nothing.
    if (previous === enabled) return readWellnessSetting(tx);
    await tx
      .insert(systemSettingsTable)
      .values({ key: WELLNESS_SETTING_KEY, value: enabled, updatedBy: actorId, updatedAt: sql`now()` })
      .onConflictDoUpdate({
        target: systemSettingsTable.key,
        set: { value: enabled, updatedBy: actorId, updatedAt: sql`now()` },
      });
    await tx.insert(auditLogsTable).values({
      actorUserId: actorId,
      action: "settings.wellness_toggled",
      metadata: { key: WELLNESS_SETTING_KEY, enabled, previous },
    });
    return readWellnessSetting(tx);
  });
}

// ---- wellness access (users.can_view_wellness) ----------------------------------

export type WellnessAccessResult =
  | { kind: "ok"; user: { id: string; role: string; canViewWellness: boolean } }
  | { kind: "not_found" }
  | { kind: "not_admin" };

/**
 * Superadmin grant or removal, audited as `user.wellness_access_changed`.
 * Granting is for admin and superadmin accounts only; removal works on any
 * account, so a grant left on a demoted account can be cleared.
 */
export async function setWellnessAccess(actorId: string, targetId: string, canView: boolean): Promise<WellnessAccessResult> {
  return db.transaction(async (tx) => {
    const [target] = await tx
      .select({ id: usersTable.id, role: usersTable.role, canViewWellness: usersTable.canViewWellness, deletedAt: usersTable.deletedAt })
      .from(usersTable)
      .where(eq(usersTable.id, targetId))
      .for("update");
    if (!target || target.deletedAt) return { kind: "not_found" as const };
    if (canView && target.role !== "admin" && target.role !== "superadmin") return { kind: "not_admin" as const };
    if (target.canViewWellness !== canView) {
      await tx.update(usersTable).set({ canViewWellness: canView, updatedAt: new Date() }).where(eq(usersTable.id, targetId));
      await tx.insert(auditLogsTable).values({
        actorUserId: actorId,
        targetUserId: targetId,
        action: "user.wellness_access_changed",
        metadata: { canViewWellness: canView, previous: target.canViewWellness },
      });
    }
    return { kind: "ok" as const, user: { id: target.id, role: target.role, canViewWellness: canView } };
  });
}

// ---- shapes ----------------------------------------------------------------------

export interface WellnessSummaryView {
  windowStart: string;
  windowEnd: string;
  avgBpm: number;
  minBpm: number;
  maxBpm: number;
  sampleCount: number;
  receivedAt: string;
}

type SummaryRow = typeof wellnessSummariesTable.$inferSelect;

function summaryView(row: SummaryRow): WellnessSummaryView {
  return {
    windowStart: row.windowStart.toISOString(),
    windowEnd: row.windowEnd.toISOString(),
    avgBpm: row.avgBpm,
    minBpm: row.minBpm,
    maxBpm: row.maxBpm,
    sampleCount: row.sampleCount,
    receivedAt: row.receivedAt.toISOString(),
  };
}

async function lastDaySummaries(exec: Executor, driverId: string): Promise<WellnessSummaryView[]> {
  const rows = await exec
    .select()
    .from(wellnessSummariesTable)
    .where(
      and(
        eq(wellnessSummariesTable.driverId, driverId),
        sql`${wellnessSummariesTable.windowEnd} >= now() - make_interval(hours => ${WELLNESS_HISTORY_HOURS})`,
      ),
    )
    .orderBy(wellnessSummariesTable.windowStart);
  return rows.map(summaryView);
}

// ---- driver side -----------------------------------------------------------------

/** The driver's service class, or null without a driver profile. */
export async function driverServiceClass(driverId: string): Promise<string | null> {
  const [row] = await db
    .select({ serviceClass: driverProfilesTable.serviceClass })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, driverId));
  return row?.serviceClass ?? null;
}

export interface DriverWellnessView {
  enabled: boolean;
  /** The version the app must show and send with consent. */
  consentVersion: string;
  consent: { consented: boolean; consentedAt: string | null; version: string | null; current: boolean };
  linked: boolean;
  linkedAt: string | null;
  /** A code was accepted and the watch has not collected its token yet. */
  pairingPending: boolean;
  /** Last 24 h; empty while the switch is off or without consent. */
  summaries: WellnessSummaryView[];
}

export async function driverWellnessView(driverId: string): Promise<DriverWellnessView> {
  const enabled = await isWellnessEnabled();
  const [consent] = await db.select().from(wellnessConsentsTable).where(eq(wellnessConsentsTable.driverId, driverId));
  const [device] = await db
    .select({ createdAt: wellnessDevicesTable.createdAt })
    .from(wellnessDevicesTable)
    .where(and(eq(wellnessDevicesTable.driverId, driverId), isNull(wellnessDevicesTable.revokedAt)));
  const { rows: [pending] } = await db.execute<{ pending: boolean }>(sql`
    select exists (
      select 1 from ${wellnessPairingsTable}
      where ${wellnessPairingsTable.driverId} = ${driverId} and ${wellnessPairingsTable.deviceId} is null
        and ${wellnessPairingsTable.expiresAt} > now()
    ) as pending`);
  const active = consent && consent.withdrawnAt === null;
  return {
    enabled,
    consentVersion: WELLNESS_CONSENT_VERSION,
    consent: {
      consented: !!active,
      consentedAt: active ? consent.consentedAt.toISOString() : null,
      version: active ? consent.consentVersion : null,
      current: consentIsCurrent(consent),
    },
    linked: !!device,
    linkedAt: device?.createdAt.toISOString() ?? null,
    pairingPending: pending?.pending === true,
    summaries: enabled && active ? await lastDaySummaries(db, driverId) : [],
  };
}

/**
 * Whether the driver still has wellness data to delete: an active (not
 * withdrawn) consent, an unrevoked watch, a code waiting for the watch, or
 * any summary (they stay until the 30-day retention). Yes/no only, never a
 * figure; any service class, switch on or off. A driver moved from e-jeep to
 * trike keeps their data until they delete it, and the Trike app uses this
 * to offer DELETE /drivers/me/wellness (review M3, owner decision: delete in
 * the app, not on reclass).
 */
export async function hasWellnessLeftover(driverId: string): Promise<boolean> {
  const { rows: [row] } = await db.execute<{ hasData: boolean }>(sql`
    select (
      exists (
        select 1 from ${wellnessConsentsTable}
        where ${wellnessConsentsTable.driverId} = ${driverId} and ${wellnessConsentsTable.withdrawnAt} is null
      )
      or exists (
        select 1 from ${wellnessDevicesTable}
        where ${wellnessDevicesTable.driverId} = ${driverId} and ${wellnessDevicesTable.revokedAt} is null
      )
      or exists (
        select 1 from ${wellnessPairingsTable}
        where ${wellnessPairingsTable.driverId} = ${driverId} and ${wellnessPairingsTable.deviceId} is null
          and ${wellnessPairingsTable.expiresAt} > now()
      )
      or exists (select 1 from ${wellnessSummariesTable} where ${wellnessSummariesTable.driverId} = ${driverId})
    ) as "hasData"`);
  return row?.hasData === true;
}

/**
 * Records explicit consent to the current version. Idempotent: an active
 * consent of this version is left as it is (no new audit row).
 */
export async function recordConsent(driverId: string): Promise<{ changed: boolean }> {
  return db.transaction(async (tx) => {
    await withDriverLock(tx, driverId);
    const [current] = await tx
      .select()
      .from(wellnessConsentsTable)
      .where(eq(wellnessConsentsTable.driverId, driverId))
      .for("update");
    if (consentIsCurrent(current)) return { changed: false };
    await tx
      .insert(wellnessConsentsTable)
      .values({ driverId, consentedAt: sql`now()`, withdrawnAt: null, consentVersion: WELLNESS_CONSENT_VERSION })
      .onConflictDoUpdate({
        target: wellnessConsentsTable.driverId,
        set: { consentedAt: sql`now()`, withdrawnAt: null, consentVersion: WELLNESS_CONSENT_VERSION },
      });
    await tx.insert(auditLogsTable).values({
      actorUserId: driverId,
      targetUserId: driverId,
      action: "wellness.consented",
      metadata: { consentVersion: WELLNESS_CONSENT_VERSION },
    });
    return { changed: true };
  });
}

/**
 * Withdraws consent (A16 c): one transaction that locks the consent row FOR
 * UPDATE (so an ingest holding it FOR SHARE finishes first, and a later one
 * sees the withdrawal), sets `withdrawn_at`, revokes the watch, drops pending
 * pairings and deletes every summary. Safe to repeat.
 */
export async function withdrawConsent(driverId: string): Promise<{ withdrawn: boolean; deletedSummaries: number }> {
  return db.transaction(async (tx) => {
    await withDriverLock(tx, driverId);
    const [consent] = await tx
      .select()
      .from(wellnessConsentsTable)
      .where(eq(wellnessConsentsTable.driverId, driverId))
      .for("update");
    const wasActive = !!consent && consent.withdrawnAt === null;
    if (wasActive) {
      await tx.update(wellnessConsentsTable).set({ withdrawnAt: sql`now()` }).where(eq(wellnessConsentsTable.driverId, driverId));
    }
    await tx
      .update(wellnessDevicesTable)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(wellnessDevicesTable.driverId, driverId), isNull(wellnessDevicesTable.revokedAt)));
    await tx.delete(wellnessPairingsTable).where(eq(wellnessPairingsTable.driverId, driverId));
    const deleted = await tx
      .delete(wellnessSummariesTable)
      .where(eq(wellnessSummariesTable.driverId, driverId))
      .returning({ id: wellnessSummariesTable.id });
    if (wasActive || deleted.length > 0) {
      await tx.insert(auditLogsTable).values({
        actorUserId: driverId,
        targetUserId: driverId,
        action: "wellness.withdrawn",
        metadata: { deletedSummaries: deleted.length },
      });
    }
    return { withdrawn: true, deletedSummaries: deleted.length };
  });
}

export type LinkResult = { kind: "linked" } | { kind: "consent_required" } | { kind: "invalid" };

/**
 * The driver types the watch's code (A16 a). One conditional UPDATE claims
 * an unlinked, unexpired pairing; a second call for the same code by the same
 * driver is a replay (200), anyone else gets the uniform "invalid".
 */
export async function linkPairing(driverId: string, code: string): Promise<LinkResult> {
  const codeHash = hashWellnessSecret(code);
  return db.transaction(async (tx) => {
    await withDriverLock(tx, driverId);
    const [consent] = await tx
      .select()
      .from(wellnessConsentsTable)
      .where(eq(wellnessConsentsTable.driverId, driverId))
      .for("share");
    if (!consentIsCurrent(consent)) return { kind: "consent_required" as const };
    const [claimed] = await tx
      .update(wellnessPairingsTable)
      .set({ driverId, linkedAt: sql`now()` })
      .where(
        and(
          eq(wellnessPairingsTable.codeHash, codeHash),
          isNull(wellnessPairingsTable.driverId),
          sql`${wellnessPairingsTable.expiresAt} > now()`,
        ),
      )
      .returning({ id: wellnessPairingsTable.id });
    if (claimed) {
      await tx.insert(auditLogsTable).values({
        actorUserId: driverId,
        targetUserId: driverId,
        action: "wellness.watch_linked",
        metadata: { pairingId: claimed.id },
      });
      return { kind: "linked" as const };
    }
    const [existing] = await tx
      .select({ driverId: wellnessPairingsTable.driverId })
      .from(wellnessPairingsTable)
      .where(eq(wellnessPairingsTable.codeHash, codeHash));
    return existing?.driverId === driverId ? { kind: "linked" as const } : { kind: "invalid" as const };
  });
}

// ---- watch side ------------------------------------------------------------------

export interface CreatedPairing {
  pairingId: string;
  code: string;
  pollSecret: string;
  expiresAt: string;
  pollIntervalSeconds: number;
}

/** A new pairing (DB time + 10 min). A code-hash collision draws a new code (A16). */
export async function createPairing(): Promise<CreatedPairing> {
  for (let attempt = 0; ; attempt++) {
    const code = newPairingCode();
    const pollSecret = newPollSecret();
    try {
      const [row] = await db
        .insert(wellnessPairingsTable)
        .values({
          codeHash: hashWellnessSecret(code),
          pollSecretHash: hashWellnessSecret(pollSecret),
          expiresAt: sql`now() + make_interval(secs => ${PAIRING_TTL_MS / 1000})`,
        })
        .returning({ id: wellnessPairingsTable.id, expiresAt: wellnessPairingsTable.expiresAt });
      return {
        pairingId: row!.id,
        code,
        pollSecret,
        expiresAt: row!.expiresAt.toISOString(),
        pollIntervalSeconds: PAIRING_POLL_SECONDS,
      };
    } catch (err) {
      if (!isUniqueViolation(err) || attempt >= 4) throw err;
    }
  }
}

export type PollResult =
  | { kind: "not_found" }
  | { kind: "pending"; expiresAt: string }
  | { kind: "expired" }
  | { kind: "used" }
  | { kind: "token"; deviceToken: string };

function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, "hex");
  const y = Buffer.from(b, "hex");
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

/**
 * The watch polls its pairing (A16 b, d). Once the driver linked it, the
 * first poll issues the device token, inside one transaction under the
 * driver lock: lock the pairing, check consent, revoke the driver's active
 * device, insert the new one, mark the pairing used, return the raw token.
 * The token is never returned again: a watch whose response was lost gets
 * `used` and starts a new pairing.
 */
export async function pollPairing(pairingId: string, pollSecret: string): Promise<PollResult> {
  const { rows: [pairing] } = await db.execute<{
    poll_secret_hash: string;
    driver_id: string | null;
    device_id: string | null;
    expires_at: string;
    live: boolean;
  }>(sql`
    select poll_secret_hash, driver_id, device_id, expires_at, expires_at > now() as live
    from ${wellnessPairingsTable} where ${wellnessPairingsTable.id} = ${pairingId}`);
  if (!pairing || !sameHash(pairing.poll_secret_hash, hashWellnessSecret(pollSecret))) return { kind: "not_found" };
  if (pairing.device_id) return { kind: "used" };
  if (!pairing.driver_id) {
    return pairing.live ? { kind: "pending", expiresAt: new Date(pairing.expires_at).toISOString() } : { kind: "expired" };
  }
  const driverId = pairing.driver_id;
  return db.transaction(async (tx): Promise<PollResult> => {
    await withDriverLock(tx, driverId);
    const [consent] = await tx
      .select()
      .from(wellnessConsentsTable)
      .where(eq(wellnessConsentsTable.driverId, driverId))
      .for("share");
    const [locked] = await tx
      .select()
      .from(wellnessPairingsTable)
      .where(eq(wellnessPairingsTable.id, pairingId))
      .for("update");
    if (!locked || locked.driverId !== driverId) return { kind: "not_found" };
    if (locked.deviceId) return { kind: "used" };
    if (!consentIsCurrent(consent)) return { kind: "used" };
    await tx
      .update(wellnessDevicesTable)
      .set({ revokedAt: sql`now()` })
      .where(and(eq(wellnessDevicesTable.driverId, driverId), isNull(wellnessDevicesTable.revokedAt)));
    const deviceToken = newWellnessDeviceToken();
    const [device] = await tx
      .insert(wellnessDevicesTable)
      .values({ driverId, tokenHash: hashWellnessSecret(deviceToken) })
      .returning({ id: wellnessDevicesTable.id });
    await tx.update(wellnessPairingsTable).set({ deviceId: device!.id }).where(eq(wellnessPairingsTable.id, pairingId));
    await tx.insert(auditLogsTable).values({
      actorUserId: driverId,
      targetUserId: driverId,
      action: "wellness.device_issued",
      metadata: { pairingId, deviceId: device!.id },
    });
    return { kind: "token", deviceToken };
  });
}

export type IngestResult =
  | { kind: "unauthorized" }
  | { kind: "stored" }
  | { kind: "ignored"; reason: IngestRejection };

/**
 * `POST /wellness/summaries`. A missing or revoked token is unauthorized.
 * Window times are skew-corrected with `sentAt` (C5), then checked for
 * plausibility on server time. The insert itself is one INSERT … SELECT that
 * re-checks everything (switch on, device active, consent current and locked
 * FOR SHARE, e-jeep driver on shift, window not before the shift) so a
 * withdrawal can never be followed by a stored summary (A16 c).
 */
export async function ingestSummary(token: string, body: WellnessSummaryInput, serverNow = new Date()): Promise<IngestResult> {
  const [device] = await db
    .select({ id: wellnessDevicesTable.id, driverId: wellnessDevicesTable.driverId, revokedAt: wellnessDevicesTable.revokedAt })
    .from(wellnessDevicesTable)
    .where(eq(wellnessDevicesTable.tokenHash, hashWellnessSecret(token)));
  if (!device || device.revokedAt) return { kind: "unauthorized" };

  const start = correctCapture(body.windowStart, body.sentAt, serverNow);
  const end = correctCapture(body.windowEnd, body.sentAt, serverNow);
  if (start.corrected) logger.info({ deviceId: device.id, skewMs: start.skewMs }, "Wellness summary window corrected for watch clock skew");
  const window = {
    windowStart: start.capturedAt,
    windowEnd: end.capturedAt,
    avgBpm: body.avgBpm,
    minBpm: body.minBpm,
    maxBpm: body.maxBpm,
    sampleCount: body.sampleCount,
  };
  if (!isPlausibleSummary(window, serverNow)) return { kind: "ignored", reason: "implausible" };

  const { rows } = await db.execute<{ id: number }>(sql`
    insert into wellness_summaries (driver_id, device_id, window_start, window_end, avg_bpm, min_bpm, max_bpm, sample_count, workday_hour)
    select d.driver_id, d.id, ${window.windowStart}::timestamptz, ${window.windowEnd}::timestamptz,
           ${window.avgBpm}::double precision, ${window.minBpm}::double precision, ${window.maxBpm}::double precision,
           ${window.sampleCount}::integer,
           -- The hour of the working day the window starts in (workdayHour):
           -- 1..6, null when the start is unknown or after the window.
           case
             when p.workday_started_at is null or ${window.windowStart}::timestamptz < p.workday_started_at then null
             else least(${WORKDAY_HOUR_MAX}::integer,
                        floor(extract(epoch from (${window.windowStart}::timestamptz - p.workday_started_at)) / 3600)::integer + 1)
           end::smallint
    from wellness_devices d
    join wellness_consents c on c.driver_id = d.driver_id
    join driver_profiles p on p.user_id = d.driver_id
    where d.id = ${device.id}
      and d.revoked_at is null
      and c.withdrawn_at is null
      and c.consent_version >= ${WELLNESS_CONSENT_VERSION}
      and p.service_class = 'ejeep'
      and p.is_on_shift
      and p.shift_started_at is not null
      -- The whole window lies inside the shift (isWindowInShift): collection
      -- is promised only while online, so a window may not start before it.
      and ${window.windowStart}::timestamptz >= p.shift_started_at
      and exists (select 1 from system_settings s where s.key = ${WELLNESS_SETTING_KEY} and s.value = 'true'::jsonb)
    for share of c
    on conflict (driver_id, window_start) do nothing
    returning id`);
  if (rows.length > 0) return { kind: "stored" };
  return { kind: "ignored", reason: await whyNotStored(device.id, device.driverId, window.windowStart) };
}

/** Explains a summary the insert skipped, in the order the driver can act on. */
async function whyNotStored(deviceId: string, driverId: string, windowStart: Date): Promise<IngestRejection> {
  if (!(await isWellnessEnabled())) return "disabled";
  const [consent] = await db.select().from(wellnessConsentsTable).where(eq(wellnessConsentsTable.driverId, driverId));
  const [device] = await db.select({ revokedAt: wellnessDevicesTable.revokedAt }).from(wellnessDevicesTable).where(eq(wellnessDevicesTable.id, deviceId));
  if (!consentIsCurrent(consent) || !device || device.revokedAt) return "no_consent";
  const [profile] = await db
    .select({
      serviceClass: driverProfilesTable.serviceClass,
      isOnShift: driverProfilesTable.isOnShift,
      shiftStartedAt: driverProfilesTable.shiftStartedAt,
    })
    .from(driverProfilesTable)
    .where(eq(driverProfilesTable.userId, driverId));
  if (!profile || profile.serviceClass !== "ejeep") return "not_eligible";
  // A window that began before the shift is "offline" too: the watch already
  // backs off while offline, and the 202 still advances its lastWindowEnd, so
  // its next window starts inside the shift and is stored.
  if (!profile.isOnShift || !isWindowInShift(windowStart, profile.shiftStartedAt)) return "offline";
  return "duplicate";
}

// ---- admin reads -----------------------------------------------------------------

export interface AdminWellnessDriver {
  driverId: string;
  name: string | null;
  shiftStartedAt: string;
  latest: WellnessSummaryView | null;
  /** Minutes since the latest summary arrived (server time); null without one. */
  minutesSinceLatest: number | null;
  /** This shift's summaries, oldest first. */
  shiftSummaries: WellnessSummaryView[];
  drivingTimes: DrivingTimes;
}

/** Consented e-jeep drivers online now. Callers check access and the switch, and audit. */
export async function adminWellnessDrivers(): Promise<{ generatedAt: string; drivers: AdminWellnessDriver[] }> {
  const { rows: [clock] } = await db.execute<{ now: string }>(sql`select now() as now`);
  const now = new Date(clock!.now);
  const people = await db
    .select({ driverId: usersTable.id, name: usersTable.fullName, shiftStartedAt: driverProfilesTable.shiftStartedAt })
    .from(wellnessConsentsTable)
    .innerJoin(usersTable, eq(usersTable.id, wellnessConsentsTable.driverId))
    .innerJoin(driverProfilesTable, eq(driverProfilesTable.userId, wellnessConsentsTable.driverId))
    .where(
      and(
        isNull(wellnessConsentsTable.withdrawnAt),
        sql`${wellnessConsentsTable.consentVersion} >= ${WELLNESS_CONSENT_VERSION}`,
        eq(usersTable.role, "driver"),
        eq(usersTable.isActive, true),
        eq(driverProfilesTable.serviceClass, "ejeep"),
        eq(driverProfilesTable.isOnShift, true),
        sql`${driverProfilesTable.shiftStartedAt} is not null`,
      ),
    )
    .orderBy(usersTable.fullName, usersTable.id);
  if (people.length === 0) return { generatedAt: now.toISOString(), drivers: [] };

  const ids = sql.join(people.map((p) => sql`${p.driverId}`), sql`, `);
  const summaries = await db
    .select({ summary: wellnessSummariesTable })
    .from(wellnessSummariesTable)
    .innerJoin(driverProfilesTable, eq(driverProfilesTable.userId, wellnessSummariesTable.driverId))
    .where(
      and(
        sql`${wellnessSummariesTable.driverId} in (${ids})`,
        sql`${wellnessSummariesTable.windowStart} >= ${driverProfilesTable.shiftStartedAt}`,
      ),
    )
    .orderBy(wellnessSummariesTable.windowStart);
  // Runs this driver took on route (started_at set), overlapping the shift.
  const { rows: runs } = await db.execute<{ driver_id: string; started_at: string; ended_at: string | null }>(sql`
    select r.driver_id, r.started_at, r.ended_at
    from fixed_loop_runs r
    join driver_profiles p on p.user_id = r.driver_id
    where r.driver_id in (${ids})
      and r.started_at is not null
      and (r.ended_at is null or r.ended_at > p.shift_started_at)`);

  const drivers = people.map((person): AdminWellnessDriver => {
    const own = summaries.filter((s) => s.summary.driverId === person.driverId).map((s) => s.summary);
    const latest = own.reduce<SummaryRow | null>((best, s) => (!best || s.receivedAt > best.receivedAt ? s : best), null);
    const intervals = runs
      .filter((r) => r.driver_id === person.driverId)
      .map((r) => ({ start: new Date(r.started_at), end: r.ended_at ? new Date(r.ended_at) : null }));
    return {
      driverId: person.driverId,
      name: person.name,
      shiftStartedAt: person.shiftStartedAt!.toISOString(),
      latest: latest ? summaryView(latest) : null,
      minutesSinceLatest: latest ? Math.max(0, Math.floor((now.getTime() - latest.receivedAt.getTime()) / 60_000)) : null,
      shiftSummaries: own.map(summaryView),
      drivingTimes: drivingTimes(person.shiftStartedAt, intervals, now),
    };
  });
  return { generatedAt: now.toISOString(), drivers };
}

export interface AdminWellnessHistory {
  driver: { driverId: string; name: string | null; onShift: boolean; shiftStartedAt: string | null };
  summaries: WellnessSummaryView[];
}

/** One consented e-jeep driver's last 24 h, or null (404). */
export async function adminWellnessHistory(driverId: string): Promise<AdminWellnessHistory | null> {
  const [person] = await db
    .select({
      name: usersTable.fullName,
      isOnShift: driverProfilesTable.isOnShift,
      shiftStartedAt: driverProfilesTable.shiftStartedAt,
      consent: wellnessConsentsTable,
    })
    .from(wellnessConsentsTable)
    .innerJoin(usersTable, eq(usersTable.id, wellnessConsentsTable.driverId))
    .innerJoin(driverProfilesTable, eq(driverProfilesTable.userId, wellnessConsentsTable.driverId))
    .where(and(eq(wellnessConsentsTable.driverId, driverId), eq(driverProfilesTable.serviceClass, "ejeep")));
  if (!person || !consentIsCurrent(person.consent)) return null;
  return {
    driver: {
      driverId,
      name: person.name,
      onShift: person.isOnShift,
      shiftStartedAt: person.shiftStartedAt?.toISOString() ?? null,
    },
    summaries: await lastDaySummaries(db, driverId),
  };
}

/**
 * Every admin read is written to the audit log (Part 13). A list read is
 * coalesced (review M6): when the same admin already has a
 * `wellness.viewed_list` row for the same drivers in the last 60 s (DB time),
 * no new row is written, so a polling dashboard tab doesn't write a row a
 * minute. A changed driver set is always a new row. Two exactly concurrent
 * reads may both insert; that only over-audits.
 */
export async function auditWellnessRead(
  actorId: string,
  view: { kind: "list"; driverIds: string[] } | { kind: "driver"; driverId: string },
): Promise<void> {
  if (view.kind === "list") {
    const driverIds = [...view.driverIds].sort();
    const metadata = { driverIds, count: driverIds.length };
    await db.execute(sql`
      insert into audit_logs (actor_user_id, action, metadata)
      select ${actorId}::uuid, 'wellness.viewed_list', ${JSON.stringify(metadata)}::jsonb
      where not exists (
        select 1 from audit_logs
        where actor_user_id = ${actorId}::uuid
          and action = 'wellness.viewed_list'
          and created_at > now() - interval '60 seconds'
          and metadata -> 'driverIds' = ${JSON.stringify(driverIds)}::jsonb
      )`);
    return;
  }
  await db.insert(auditLogsTable).values({
    actorUserId: actorId,
    targetUserId: view.driverId,
    action: "wellness.viewed_driver",
    metadata: { hours: WELLNESS_HISTORY_HOURS },
  });
}

// ---- account deletion ------------------------------------------------------------

/**
 * Rule 23 / C17: account deletion deletes all of the driver's wellness data
 * (summaries, pairings, devices, consent). The consent and withdrawal events
 * stay in the audit log (their metadata is wiped by the deletion). The 0023
 * insert guards stop an in-flight ingest or link from writing afterwards.
 */
export async function lockWellnessConsentForDeletion(tx: Transaction, uid: string): Promise<void> {
  // Review M1, lock order: driver lock → wellness_consents → users. Ingest
  // takes the consent row FOR SHARE and only then (in the 0023 BEFORE INSERT
  // guard) the users row FOR SHARE. If the deletion locked users first and the
  // consent row later, each side would wait on the other (deadlock). Taking
  // the consent row FOR UPDATE before users makes an in-flight ingest finish
  // first (or wait and then find no consent).
  await tx.execute(sql`select 1 from wellness_consents where driver_id = ${uid} for update`);
}

export async function deleteWellnessDataForAccount(tx: Transaction, uid: string): Promise<void> {
  await tx.delete(wellnessSummariesTable).where(eq(wellnessSummariesTable.driverId, uid));
  await tx.delete(wellnessPairingsTable).where(eq(wellnessPairingsTable.driverId, uid));
  await tx.delete(wellnessDevicesTable).where(eq(wellnessDevicesTable.driverId, uid));
  await tx.delete(wellnessConsentsTable).where(eq(wellnessConsentsTable.driverId, uid));
}

// ---- retention -------------------------------------------------------------------

/**
 * Deletes summaries that arrived more than 30 days ago and expired pairings.
 * DB time only (rule 8); idempotent. Runs whether the switch is on or off
 * (Part 13: off keeps the 30-day deletion going).
 */
export async function purgeWellnessData(): Promise<{ summaries: number; pairings: number }> {
  const summaries = await db
    .delete(wellnessSummariesTable)
    .where(sql`${wellnessSummariesTable.receivedAt} < now() - make_interval(days => ${WELLNESS_RETENTION_DAYS})`)
    .returning({ id: wellnessSummariesTable.id });
  const pairings = await db
    .delete(wellnessPairingsTable)
    .where(sql`${wellnessPairingsTable.expiresAt} < now()`)
    .returning({ id: wellnessPairingsTable.id });
  return { summaries: summaries.length, pairings: pairings.length };
}

const WELLNESS_RETENTION_JOB = "wellness-retention";

/**
 * The daily pass (A18): every instance's hourly timer calls it, the sweeper
 * lock lets one run at a time, and the `sweeper_runs` row (Manila date, DB
 * time) makes it do the work once a day, not on a 24 h timer every deploy
 * restarts.
 *
 * Anonymous statistics (spec 2026-12-18-wellness-statistics-design): the
 * pass first aggregates the finished days into the statistics tables, THEN
 * purges, so a day is counted while its raw summaries still exist. If the
 * statistics step fails, the purge still runs: the 30-day promise comes
 * first, and the missed days are caught up on a later day while their raw
 * data remains. `stats` is null when the step failed.
 */
export async function runWellnessRetention(): Promise<
  { summaries: number; pairings: number; stats: WellnessStatsRun | null } | null
> {
  const outcome = await runExclusive(WELLNESS_RETENTION_JOB, async () => {
    const clock = await db.execute<{ today: string }>(
      sql`select to_char((now() at time zone 'Asia/Manila')::date, 'YYYY-MM-DD') as today`,
    );
    const today = clock.rows[0]!.today;
    const [last] = await db.select().from(sweeperRunsTable).where(eq(sweeperRunsTable.name, WELLNESS_RETENTION_JOB));
    if (last && last.lastRunOn >= today) return null;
    let stats: WellnessStatsRun | null = null;
    try {
      stats = await aggregateWellnessStats();
    } catch (error) {
      logger.error({ err: error }, "Wellness statistics failed; the retention purge goes ahead");
    }
    const totals = await purgeWellnessData();
    await db
      .insert(sweeperRunsTable)
      .values({ name: WELLNESS_RETENTION_JOB, lastRunOn: today })
      .onConflictDoUpdate({ target: sweeperRunsTable.name, set: { lastRunOn: today, lastRunAt: sql`now()` } });
    return { ...totals, stats };
  });
  return outcome.ran ? outcome.value : null;
}

export function startWellnessRetentionSweeper(): void {
  const run = () =>
    runWellnessRetention()
      .then((totals) => {
        // Counts only: the statistics step never logs anything about a driver.
        if (totals?.stats && totals.stats.days > 0) logger.info(totals.stats, "Wellness statistics aggregated");
        if (totals && (totals.summaries > 0 || totals.pairings > 0)) {
          logger.info({ summaries: totals.summaries, pairings: totals.pairings }, "Wellness retention removed old data");
        }
      })
      .catch((error) => logger.error({ err: error }, "Wellness retention failed"));
  void run();
  const timer = setInterval(run, 60 * 60 * 1000);
  timer.unref();
}
