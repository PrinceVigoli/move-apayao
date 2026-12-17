-- DEPLOY NOTE (Task 57, review m2): this migration and the Task 57 API ship
-- together. trips_cancelled_has_role_check below rejects a cancelled trip
-- without cancelled_by_role, which every pre-0012 API process writes (its
-- sweeper and its cancel routes). Stop the old API before running 0012 and
-- start only the new build after it: an old API process must never run
-- against a 0012 database.
ALTER TABLE "trips" ADD COLUMN "cancelled_by_role" text;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "cancel_stage" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "cancel_reason_code" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "cancel_details" text;--> statement-breakpoint
-- Backfill (Part 23), before the checks below; mirrors backfillCancelMetadata
-- in artifacts/api-server/src/lib/cancel-reasons.ts (a pure test ties them).
UPDATE "trips" AS t SET
  "cancelled_by_role" = CASE
    WHEN t."cancelled_by" IS NULL THEN 'system'
    WHEN t."cancelled_by" = t."passenger_id" THEN 'passenger'
    WHEN t."cancelled_by" = t."driver_id" THEN 'driver'
    WHEN (SELECT u."role" FROM "users" u WHERE u."id" = t."cancelled_by") IN ('passenger') THEN 'passenger'
    WHEN (SELECT u."role" FROM "users" u WHERE u."id" = t."cancelled_by") IN ('driver', 'driver_applicant') THEN 'driver'
    ELSE 'admin'
  END,
  "cancel_stage" = CASE
    WHEN t."started_at" IS NOT NULL THEN 'in_progress'
    WHEN t."arrived_at" IS NOT NULL THEN 'arrived'
    WHEN t."accepted_at" IS NOT NULL THEN 'accepted'
    WHEN t."driver_id" IS NOT NULL THEN 'matched'
    ELSE 'requested'
  END
WHERE t."status" = 'cancelled';--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_cancelled_by_role_check" CHECK ("trips"."cancelled_by_role" is null or "trips"."cancelled_by_role" in ('passenger', 'driver', 'admin', 'system'));--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_cancel_stage_check" CHECK ("trips"."cancel_stage" is null or "trips"."cancel_stage" in ('requested', 'matched', 'accepted', 'arrived', 'in_progress'));--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_cancelled_has_role_check" CHECK ("trips"."status" <> 'cancelled' or "trips"."cancelled_by_role" is not null);--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD CONSTRAINT "fixed_loop_reservation_cancel_reason_check" CHECK ("fixed_loop_reservations"."cancel_reason_code" is null or "fixed_loop_reservations"."cancel_reason_code" in ('changed_mind', 'schedule_changed', 'found_other_ride', 'other'));