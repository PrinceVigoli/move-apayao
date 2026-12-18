ALTER TABLE "driver_profiles" ADD COLUMN "service_class" text DEFAULT 'etrike' NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "requested_class" text DEFAULT 'any' NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "vehicle_class" text;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "travelled_km" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "travelled_km_source" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD COLUMN "driver_id" uuid;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD COLUMN "distance_km" double precision;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD COLUMN "distance_source" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD CONSTRAINT "fixed_loop_runs_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD CONSTRAINT "driver_profiles_service_class_check" CHECK ("driver_profiles"."service_class" in ('ejeep', 'ctrike', 'etrike'));--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_requested_class_check" CHECK ("trips"."requested_class" in ('any', 'ctrike', 'etrike'));--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_vehicle_class_check" CHECK ("trips"."vehicle_class" is null or "trips"."vehicle_class" in ('ejeep', 'ctrike', 'etrike'));--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_travelled_km_source_check" CHECK ("trips"."travelled_km_source" is null or "trips"."travelled_km_source" in ('gps', 'gps_partial', 'no_gps'));--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD CONSTRAINT "fixed_loop_run_distance_source_check" CHECK ("fixed_loop_runs"."distance_source" is null or "fixed_loop_runs"."distance_source" in ('gps', 'gps_partial', 'no_gps'));
--> statement-breakpoint
-- Backfill: drivers assigned to a loop vehicle, or whose vehicle type is a
-- jeepney, become e-jeep drivers. Everyone else keeps the 'etrike' default.
-- Deleted accounts are skipped: the 0004 driver_profiles_deleted_account_guard
-- trigger rejects any UPDATE on their rows and would roll back the migration.
UPDATE "driver_profiles" SET "service_class" = 'ejeep'
WHERE ("user_id" IN (SELECT "driver_id" FROM "loop_vehicles" WHERE "driver_id" IS NOT NULL)
   OR lower(trim("vehicle_type")) IN ('jeepney', 'e-jeepney'))
  AND "user_id" NOT IN (SELECT "id" FROM "users" WHERE "deleted_at" IS NOT NULL);--> statement-breakpoint
-- Trips that already have a driver take that driver's class.
UPDATE "trips" SET "vehicle_class" = "driver_profiles"."service_class"
FROM "driver_profiles"
WHERE "trips"."driver_id" IS NOT NULL AND "driver_profiles"."user_id" = "trips"."driver_id";
