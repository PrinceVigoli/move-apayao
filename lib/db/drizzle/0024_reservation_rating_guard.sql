-- Final review (A-I1, A-I3): account deletion coverage for two gaps.
-- Additive and data-only, so a pre-0024 API runs on it unchanged.
--
-- 1. fixed_loop_reservation_ratings (0007) holds the passenger's free-text
--    comment and had no deleted-account insert guard, so a rate request
--    already in flight could add a row for an account deleted meanwhile.
--    Every other personal table has this guard (0004 function).
-- 2. Backfill for accounts deleted before this release, matching what the
--    deletion route now does in its transaction:
--    - rating comments and tags written by or about the account are blanked
--      (the star rating stays for driver averages);
--    - the deleted passenger's trip pickup/drop-off text and planned route
--      polyline are cleared and the coordinates rounded to 2 decimals (about
--      1 km). The trip, fare, km and times stay for reports (user question 22).
-- Neither table has an UPDATE guard, so no trigger can abort the backfill.
CREATE TRIGGER fixed_loop_reservation_ratings_deleted_account_guard BEFORE INSERT ON fixed_loop_reservation_ratings FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('passenger_id');
--> statement-breakpoint
UPDATE fixed_loop_reservation_ratings SET comment = NULL, tags = '{}'::text[]
WHERE (comment IS NOT NULL OR tags <> '{}'::text[])
  AND (passenger_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL)
       OR driver_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL));
--> statement-breakpoint
UPDATE trips SET
  pickup_address = NULL,
  dropoff_address = NULL,
  route_polyline = NULL,
  pickup_lat = round(pickup_lat::numeric, 2)::double precision,
  pickup_lon = round(pickup_lon::numeric, 2)::double precision,
  dropoff_lat = round(dropoff_lat::numeric, 2)::double precision,
  dropoff_lon = round(dropoff_lon::numeric, 2)::double precision
WHERE passenger_id IN (SELECT id FROM users WHERE deleted_at IS NOT NULL);
