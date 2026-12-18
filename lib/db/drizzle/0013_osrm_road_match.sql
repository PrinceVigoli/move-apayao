-- Part 24 (Task 61): road-matched travelled distance. Additive only: new
-- nullable columns and widened source checks, so a pre-0013 API keeps working
-- against this schema. Run it before starting an API build that writes the
-- new columns.
ALTER TABLE "trips" DROP CONSTRAINT "trips_travelled_km_source_check";--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" DROP CONSTRAINT "fixed_loop_run_distance_source_check";--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "pickup_accuracy_m" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "pickup_source" text;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "travelled_km_computed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "travelled_polyline" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD COLUMN "distance_computed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_pickup_source_check" CHECK ("trips"."pickup_source" is null or "trips"."pickup_source" in ('gps', 'pin_adjusted'));--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_pickup_accuracy_check" CHECK ("trips"."pickup_accuracy_m" is null or "trips"."pickup_accuracy_m" >= 0);--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_travelled_km_source_check" CHECK ("trips"."travelled_km_source" is null or "trips"."travelled_km_source" in ('gps', 'gps_partial', 'no_gps', 'osrm_match', 'osrm_partial'));--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD CONSTRAINT "fixed_loop_run_distance_source_check" CHECK ("fixed_loop_runs"."distance_source" is null or "fixed_loop_runs"."distance_source" in ('gps', 'gps_partial', 'no_gps', 'osrm_match', 'osrm_partial'));