ALTER TABLE "trips" ADD COLUMN "driver_name_snapshot" text;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "plate_snapshot" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "driver_name_snapshot" text;