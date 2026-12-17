-- Part 17 (Task 43): driver SOS. Incident type `sos` (no DB check on type),
-- its columns on incident_reports, and the live trail table. lat/lon become
-- nullable, for an SOS only (CHECK). Part 22: one open SOS per driver and one
-- SOS per (driver, sosRequestId) are partial unique indexes (A8, rule 3); one
-- trail row per (incident, captured_at) makes a retried post a no-op (C18).
-- The trail FK is NO ACTION, never CASCADE (C17): it is safety evidence.
-- `position` is a native point (x = lon, y = lat), so no PostGIS is needed.
-- Additive: a pre-0020 API runs on it (it always sends lat/lon).
CREATE TABLE "incident_location_updates" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"incident_id" integer NOT NULL,
	"captured_at" timestamp with time zone NOT NULL,
	"position" "point" NOT NULL,
	"accuracy_m" double precision,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "incident_location_updates_accuracy_check" CHECK ("incident_location_updates"."accuracy_m" is null or "incident_location_updates"."accuracy_m" >= 0)
);
--> statement-breakpoint
ALTER TABLE "incident_reports" ALTER COLUMN "lat" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "incident_reports" ALTER COLUMN "lon" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "fixed_loop_run_id" integer;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "vehicle_plate" text;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "last_location_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "acknowledged_by" uuid;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "acknowledged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "cancelled_by_reporter" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "client_request_id" text;--> statement-breakpoint
ALTER TABLE "incident_location_updates" ADD CONSTRAINT "incident_location_updates_incident_id_incident_reports_id_fk" FOREIGN KEY ("incident_id") REFERENCES "public"."incident_reports"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "incident_location_updates_incident_captured_idx" ON "incident_location_updates" USING btree ("incident_id","captured_at");--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_fixed_loop_run_id_fixed_loop_runs_id_fk" FOREIGN KEY ("fixed_loop_run_id") REFERENCES "public"."fixed_loop_runs"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "incident_reports_one_open_sos" ON "incident_reports" USING btree ("reporter_id") WHERE "incident_reports"."type" = 'sos' and "incident_reports"."status" in ('open', 'reviewing');--> statement-breakpoint
CREATE UNIQUE INDEX "incident_reports_sos_request_idx" ON "incident_reports" USING btree ("reporter_id","client_request_id") WHERE "incident_reports"."type" = 'sos' and "incident_reports"."client_request_id" is not null;--> statement-breakpoint
CREATE INDEX "incident_reports_fixed_loop_run_id_idx" ON "incident_reports" USING btree ("fixed_loop_run_id");--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_position_check" CHECK (("incident_reports"."lat" is null) = ("incident_reports"."lon" is null) and ("incident_reports"."type" = 'sos' or "incident_reports"."lat" is not null));