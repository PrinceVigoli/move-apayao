import { and, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db, trackerAlertsTable } from "@workspace/db";
import { logger } from "./logger";
import { runExclusive } from "./sweeper-lock";
import {
  TRACCAR_PROTOCOL,
  TRACKER_POWER_CUT_BELOW_V,
  TRACKER_POWER_RESTORED_AT_V,
  TRACKER_SILENT_AFTER_MIN,
} from "./tracker-health";

/**
 * Opens and closes hardware-tracker alerts (Part 8, race review A14).
 *
 * Every rule is one SQL statement evaluated at write time with DB `now()`.
 * The candidate devices are locked `FOR UPDATE ... SKIP LOCKED`, and
 * ingestion (lib/iot-ingest.ts) updates the device row and closes `silent`
 * in one transaction. So:
 * - a device whose position is being stored right now is skipped (it is
 *   reporting, so it is not silent);
 * - a device updated after this statement started is re-checked against the
 *   newest row version (READ COMMITTED re-evaluation) and drops out.
 * The sweeper therefore can't open a `silent` alert that ingestion has just
 * made stale. Opens are `ON CONFLICT DO NOTHING` against the one-open-alert
 * partial unique index, so concurrent opens are idempotent.
 *
 * The sweeper's own writes are internal state only: it sends no push, SMS or
 * email. The dashboard polls for open alerts.
 */

export const TRACKER_SWEEP_INTERVAL_MS = 5 * 60_000;

const silentInterval = sql`(${TRACKER_SILENT_AFTER_MIN}::int * interval '1 minute')`;
const cutBelow = sql`${TRACKER_POWER_CUT_BELOW_V}::double precision`;
const restoredAt = sql`${TRACKER_POWER_RESTORED_AT_V}::double precision`;

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export interface TrackerSweepResult {
  openedSilent: number;
  openedPowerCut: number;
  closedSilent: number;
  closedPowerCut: number;
  closedInactive: number;
}

type AlertRow = { id: number; device_id: string } & Record<string, unknown>;

/**
 * Opens `silent` for e-trike hardware trackers only (protocol `traccar`):
 * the user asked for this alert for e-trikes, and `https_json_v1` e-jeep
 * devices must not raise it.
 */
export function openSilentAlertsSql(): SQL {
  return sql`
    with due as (
      select d.id, d.vehicle_id
      from gps_devices d
      where d.is_active
        and d.protocol = ${TRACCAR_PROTOCOL}
        and coalesce(d.last_seen_at, d.created_at) <= now() - ${silentInterval}
      for update of d skip locked
    )
    insert into tracker_alerts (device_id, vehicle_id, kind, started_at)
    select due.id, due.vehicle_id, 'silent', now() from due
    on conflict do nothing
    returning id, device_id`;
}

export async function sweepTrackerAlerts(): Promise<TrackerSweepResult> {
  const openedSilent = await db.execute<AlertRow>(openSilentAlertsSql());

  const openedPowerCut = await db.execute<AlertRow>(sql`
    with due as (
      select d.id, d.vehicle_id
      from gps_devices d
      where d.is_active
        and d.last_external_voltage < ${cutBelow}
      for update of d skip locked
    )
    insert into tracker_alerts (device_id, vehicle_id, kind, started_at)
    select due.id, due.vehicle_id, 'power_cut', now() from due
    on conflict do nothing
    returning id, device_id`);

  // Safety nets: ingestion closes these itself as positions arrive.
  const closedSilent = await db.execute<AlertRow>(sql`
    with reporting as (
      select d.id
      from gps_devices d
      where d.is_active
        and d.last_seen_at > now() - ${silentInterval}
        and exists (select 1 from tracker_alerts o
                    where o.device_id = d.id and o.kind = 'silent' and o.ended_at is null)
      for update of d skip locked
    )
    update tracker_alerts a set ended_at = now()
    from reporting
    where a.device_id = reporting.id and a.kind = 'silent' and a.ended_at is null
    returning a.id, a.device_id`);

  // Hysteresis (A14 (c)): close only at or above 9.5 V, not merely >= 9.0 V.
  const closedPowerCut = await db.execute<AlertRow>(sql`
    with restored as (
      select d.id
      from gps_devices d
      where d.last_external_voltage >= ${restoredAt}
        and exists (select 1 from tracker_alerts o
                    where o.device_id = d.id and o.kind = 'power_cut' and o.ended_at is null)
      for update of d skip locked
    )
    update tracker_alerts a set ended_at = now()
    from restored
    where a.device_id = restored.id and a.kind = 'power_cut' and a.ended_at is null
    returning a.id, a.device_id`);

  // Deactivation closes alerts in the same transaction; this catches any
  // device deactivated by another path.
  const closedInactive = await db.execute<AlertRow>(sql`
    update tracker_alerts a set ended_at = now()
    from gps_devices d
    where a.device_id = d.id and a.ended_at is null and not d.is_active
    returning a.id, a.device_id`);

  const result: TrackerSweepResult = {
    openedSilent: openedSilent.rows.length,
    openedPowerCut: openedPowerCut.rows.length,
    closedSilent: closedSilent.rows.length,
    closedPowerCut: closedPowerCut.rows.length,
    closedInactive: closedInactive.rows.length,
  };
  if (result.openedSilent > 0 || result.openedPowerCut > 0) {
    logger.warn(
      {
        silent: openedSilent.rows.map((row) => row.device_id),
        powerCut: openedPowerCut.rows.map((row) => row.device_id),
      },
      "Tracker alerts opened",
    );
  }
  return result;
}

/** Ends every open alert of the given devices. Call in the transaction that deactivates them. */
export async function endOpenTrackerAlerts(trx: Transaction, deviceIds: string[]): Promise<void> {
  if (deviceIds.length === 0) return;
  await trx
    .update(trackerAlertsTable)
    .set({ endedAt: sql`now()` })
    .where(and(inArray(trackerAlertsTable.deviceId, deviceIds), isNull(trackerAlertsTable.endedAt)));
}

let timer: NodeJS.Timeout | null = null;
let running = false;

async function sweepOnce(): Promise<void> {
  if (running) return; // never overlap passes in this process
  running = true;
  try {
    // ...nor across API instances (rule 8, A18).
    await runExclusive("tracker-sweeper", sweepTrackerAlerts);
  } catch (err) {
    logger.error({ err }, "Tracker alert sweep failed");
  } finally {
    running = false;
  }
}

export function startTrackerSweeper(): void {
  if (timer) return;
  timer = setInterval(() => void sweepOnce(), TRACKER_SWEEP_INTERVAL_MS);
  timer.unref();
  logger.info({ intervalMs: TRACKER_SWEEP_INTERVAL_MS }, "Tracker alert sweeper started");
}

export function stopTrackerSweeper(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
