ALTER TABLE "driver_profiles" ADD COLUMN "workday_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wellness_summaries" ADD COLUMN "workday_hour" smallint;--> statement-breakpoint
ALTER TABLE "wellness_summaries" ADD CONSTRAINT "wellness_summaries_workday_hour_check" CHECK ("wellness_summaries"."workday_hour" between 1 and 6);