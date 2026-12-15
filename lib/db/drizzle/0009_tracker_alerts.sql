CREATE TABLE "tracker_alerts" (
	"id" serial PRIMARY KEY NOT NULL,
	"device_id" uuid NOT NULL,
	"vehicle_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"acknowledged_by" uuid,
	"acknowledged_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tracker_alerts_kind_check" CHECK ("tracker_alerts"."kind" in ('silent', 'power_cut'))
);
--> statement-breakpoint
ALTER TABLE "gps_devices" ADD COLUMN "last_external_voltage" double precision;--> statement-breakpoint
ALTER TABLE "gps_devices" ADD COLUMN "last_power_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "tracker_alerts" ADD CONSTRAINT "tracker_alerts_device_id_gps_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."gps_devices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracker_alerts" ADD CONSTRAINT "tracker_alerts_vehicle_id_fleet_vehicles_id_fk" FOREIGN KEY ("vehicle_id") REFERENCES "public"."fleet_vehicles"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tracker_alerts" ADD CONSTRAINT "tracker_alerts_acknowledged_by_users_id_fk" FOREIGN KEY ("acknowledged_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tracker_alerts_open_device_kind_idx" ON "tracker_alerts" USING btree ("device_id","kind") WHERE "tracker_alerts"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "tracker_alerts_started_idx" ON "tracker_alerts" USING btree ("started_at");--> statement-breakpoint
CREATE INDEX "tracker_alerts_vehicle_idx" ON "tracker_alerts" USING btree ("vehicle_id");