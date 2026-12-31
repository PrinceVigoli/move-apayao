ALTER TABLE "loop_vehicles" ADD COLUMN "driver_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "run_cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD COLUMN "cancel_reason_code" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD COLUMN "cancelled_by" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD COLUMN "restored_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD CONSTRAINT "fixed_loop_run_cancel_reason_check" CHECK ("fixed_loop_runs"."cancel_reason_code" is null or "fixed_loop_runs"."cancel_reason_code" in ('broken', 'weather', 'road_closed', 'no_driver', 'holiday', 'other'));--> statement-breakpoint
ALTER TABLE "fixed_loop_runs" ADD CONSTRAINT "fixed_loop_run_cancelled_by_check" CHECK ("fixed_loop_runs"."cancelled_by" is null or "fixed_loop_runs"."cancelled_by" in ('driver', 'office', 'switch'));