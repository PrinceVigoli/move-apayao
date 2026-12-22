# LGU redesign, release step 1: ops note

For the owner. This covers the server release only: on-demand matching serves
c-trikes only, e-trike drivers move to the LGU Driver app, and e-trikes run as
LGU hop-on routes. Spec: `docs/superpowers/specs/2026-12-22-lgu-etrike-ctrike-redesign-design.md`.
Run every command below yourself. Nothing in this note was run against
production while it was written.

## Before deploy

Run these read-only queries on the production database. Both must return no
rows. If either returns rows, finish or cancel those trips first.

```sql
select id, status from trips where (vehicle_class = 'etrike' or requested_class = 'etrike') and status in ('requested','matched','accepted','arrived','in_progress','completing');
```

(A request has no `vehicle_class` until it is matched, so the query also
checks `requested_class`.)

```sql
select id from walk_up_trips w join driver_profiles p on p.user_id = w.driver_id where p.service_class = 'etrike' and w.status = 'in_progress';
```

Then:

- Ask the e-trike test drivers to go offline.
- Take the database backup from HOSTING_GUIDE §6 ("Back up before every later
  migration"; the `pg_dump` command is in §9).

## Deploy

1. Migrate. Migration 0031 closes every open e-trike terminal queue entry with
   the leave reason `reclassed`.
2. Then deploy the API, the admin system and the website together, in the same
   deploy.

## After deploy

1. Run this once. It is idempotent: an old API instance could have queued an
   e-trike between the migration and the restart.

   ```sql
   UPDATE trike_terminal_queue SET left_at = now(), leave_reason = 'reclassed' WHERE left_at IS NULL AND service_class = 'etrike';
   ```

2. Check that this returns 0:

   ```sql
   select count(*) from trike_terminal_queue where left_at is null and service_class = 'etrike';
   ```

3. `GET /api/public/service-map` answers 200.
4. A passenger's `GET /api/drivers/nearby?lat=18.2&lon=121.1&vehicleClass=etrike`
   answers `{"drivers":[],"source":"redis_geo","minimumFare":<the active fare policy's minimum fare, 40 with no policy row>}`.

## LGU routes before the passenger build is announced

Spec §5.10: the LGU enters its real e-trike routes and stops on the admin
E-trike routes page before the passenger build (release step 4) is announced.
That means named stops, pins, route ends, the fare, and the assigned drivers.
Leave route 1's placeholder stops as they are. They only anchor the e-jeep.

## Testing accounts

- Create `livetest-ctrike@moveapayao.test` with the existing account script.
  You type the password yourself. Then confirm on the admin Drivers page that
  its `service_class` is `ctrike`.
- `livetest-trike` stays `etrike`.
- Nobody can be matched for a trike ride until a c-trike driver is approved.
- Delete all livetest accounts after testing.

## Compatibility evidence

Spec §8 asks for compatibility checks "with recorded v6/v8 requests". No
recorded requests exist in the repository. The chosen substitute has two
parts:

- The in-test before/after comparison in
  `artifacts/api-server/src/lib/etrike-integration.db.test.ts`. The `/fixed-loop/*`
  response bodies (`/fixed-loop/service`, `/fixed-loop/runs`) are
  byte-identical before and after e-trike activity: a route is created, a
  driver is assigned and brought online, a location is posted at stop 1, and a
  wait is created. This test creates the real pilot service key and removes it
  again, so it skips itself on a database that already holds that service. It
  takes turns with `fixed-loop-stops.db.test.ts`, the other test that creates
  the key, so a parallel run does not make it skip. The comparison counts as
  evidence only from a run where this test passed and was not skipped.
- The `vehicleClass=etrike` and `any` cases in
  `artifacts/api-server/src/lib/on-demand.db.test.ts`.

You can still replay a v6 phone and a v8 phone against the local server before
the deploy.

## Rollback

The migration only adds columns and tables. If you roll the API back, they are
left unused. Queue entries closed by the migration are not reopened.
