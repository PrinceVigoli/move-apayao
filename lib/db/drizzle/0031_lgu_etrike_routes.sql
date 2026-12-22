CREATE TABLE "etrike_duty_sessions" (
	"id" serial PRIMARY KEY NOT NULL,
	"driver_id" uuid NOT NULL,
	"route_id" integer NOT NULL,
	"started_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"distance_km" numeric(10, 3)
);
--> statement-breakpoint
CREATE TABLE "etrike_waits" (
	"id" serial PRIMARY KEY NOT NULL,
	"route_id" integer NOT NULL,
	"stop_id" integer NOT NULL,
	"passenger_id" uuid NOT NULL,
	"client_request_id" text NOT NULL,
	"status" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	"served_by_driver_id" uuid,
	CONSTRAINT "etrike_waits_status_check" CHECK ("etrike_waits"."status" in ('waiting', 'served', 'expired', 'cancelled')),
	CONSTRAINT "etrike_waits_ended_reason_check" CHECK ("etrike_waits"."ended_reason" is null or "etrike_waits"."ended_reason" in ('served', 'passenger_cancelled', 'expired', 'stop_retired', 'route_inactive', 'account_deleted'))
);
--> statement-breakpoint
DROP INDEX "loop_stops_route_sequence_idx";--> statement-breakpoint
ALTER TABLE "loop_routes" ADD COLUMN "service" text;--> statement-breakpoint
ALTER TABLE "loop_routes" ADD COLUMN "municipality" text;--> statement-breakpoint
ALTER TABLE "loop_routes" ADD COLUMN "stops_version" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "loop_stops" ADD COLUMN "is_active" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "loop_stops" ADD COLUMN "is_end" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "loop_stops" ADD COLUMN "leg_seconds_to_next" integer;--> statement-breakpoint
ALTER TABLE "loop_stops" ADD COLUMN "leg_meters_to_next" integer;--> statement-breakpoint
ALTER TABLE "etrike_duty_sessions" ADD CONSTRAINT "etrike_duty_sessions_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "etrike_duty_sessions" ADD CONSTRAINT "etrike_duty_sessions_route_id_loop_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."loop_routes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "etrike_waits" ADD CONSTRAINT "etrike_waits_route_id_loop_routes_id_fk" FOREIGN KEY ("route_id") REFERENCES "public"."loop_routes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "etrike_waits" ADD CONSTRAINT "etrike_waits_stop_id_loop_stops_id_fk" FOREIGN KEY ("stop_id") REFERENCES "public"."loop_stops"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "etrike_waits" ADD CONSTRAINT "etrike_waits_passenger_id_users_id_fk" FOREIGN KEY ("passenger_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "etrike_waits" ADD CONSTRAINT "etrike_waits_served_by_driver_id_users_id_fk" FOREIGN KEY ("served_by_driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "etrike_duty_sessions_open_idx" ON "etrike_duty_sessions" USING btree ("driver_id") WHERE "etrike_duty_sessions"."ended_at" is null;--> statement-breakpoint
CREATE UNIQUE INDEX "etrike_waits_client_request_idx" ON "etrike_waits" USING btree ("passenger_id","client_request_id");--> statement-breakpoint
CREATE UNIQUE INDEX "etrike_waits_one_waiting_idx" ON "etrike_waits" USING btree ("passenger_id") WHERE "etrike_waits"."status" = 'waiting';--> statement-breakpoint
CREATE INDEX "etrike_waits_stop_waiting_idx" ON "etrike_waits" USING btree ("stop_id") WHERE "etrike_waits"."status" = 'waiting';--> statement-breakpoint
CREATE UNIQUE INDEX "loop_stops_route_sequence_idx" ON "loop_stops" USING btree ("route_id","sequence") WHERE "loop_stops"."is_active";--> statement-breakpoint
ALTER TABLE "loop_routes" ADD CONSTRAINT "loop_routes_service_check" CHECK ("loop_routes"."service" is null or "loop_routes"."service" = 'etrike');--> statement-breakpoint
ALTER TABLE "loop_routes" ADD CONSTRAINT "loop_routes_municipality_check" CHECK ("loop_routes"."municipality" is null or "loop_routes"."municipality" in ('Calanasan', 'Conner', 'Flora', 'Kabugao', 'Luna', 'Pudtol', 'Santa Marcela'));--> statement-breakpoint
CREATE TRIGGER etrike_waits_deleted_account_guard BEFORE INSERT ON etrike_waits FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('passenger_id');--> statement-breakpoint
CREATE TRIGGER etrike_duty_sessions_deleted_account_guard BEFORE INSERT ON etrike_duty_sessions FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');--> statement-breakpoint
UPDATE trike_terminal_queue SET left_at = now(), leave_reason = 'reclassed' WHERE left_at IS NULL AND service_class = 'etrike';
