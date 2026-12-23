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
- Going online no longer needs the pre-shift check (owner decision 2026-12-23), from any driver app or build; checks already stored stay in the admin history.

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

Migration 0031 is not only additive. It:

- adds the tables `etrike_waits` and `etrike_duty_sessions` (with their indexes, CHECKs and deleted-account triggers);
- adds the columns `loop_routes.service`, `loop_routes.municipality`, `loop_routes.stops_version`, `loop_stops.is_active`, `loop_stops.is_end`, `loop_stops.leg_seconds_to_next` and `loop_stops.leg_meters_to_next`;
- drops the unique index `loop_stops_route_sequence_idx` and recreates it as a partial index that covers only active stops (`WHERE is_active`);
- closes every open e-trike terminal-queue entry (`leave_reason = 'reclassed'`).

If you roll only the API back to the previous build and keep the database:

- E-trike routes (`loop_routes.service = 'etrike'`) look like ordinary loop routes to the old API, so old apps would list them. Before switching the API back, hide them: `UPDATE loop_routes SET is_active = false WHERE service = 'etrike';`
- Stops retired by an e-trike stop-list edit stay in `loop_stops` with `is_active = false`, and the old API does not read that column. They exist only on e-trike routes, so hiding those routes (above) hides them too.
- The old API still works with Route 1 and other e-jeep routes: their stops are all active, so the partial index behaves like the old one for them.
- Waits and duty sessions stay in their tables, unused. Queue entries closed by the migration are not reopened.

For a clean rollback that also removes the new tables, columns and index change, restore the database dump taken before the deploy (see "Before deploy"). That loses every change made since the deploy, so use it only if the data written since is not needed.
