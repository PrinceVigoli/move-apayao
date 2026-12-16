CREATE TABLE "trip_offer_attempts" (
	"id" serial PRIMARY KEY NOT NULL,
	"trip_id" integer NOT NULL,
	"driver_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"offered_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text,
	"responded_at" timestamp with time zone,
	CONSTRAINT "trip_offer_attempts_mode_check" CHECK ("trip_offer_attempts"."mode" in ('terminal', 'nearest')),
	CONSTRAINT "trip_offer_attempts_outcome_check" CHECK ("trip_offer_attempts"."outcome" is null or "trip_offer_attempts"."outcome" in ('accepted', 'declined', 'expired', 'walk_up'))
);
--> statement-breakpoint
CREATE TABLE "walk_up_trips" (
	"id" serial PRIMARY KEY NOT NULL,
	"driver_id" uuid NOT NULL,
	"terminal_id" integer,
	"service_class" text NOT NULL,
	"passenger_count" integer NOT NULL,
	"client_request_id" text NOT NULL,
	"status" text DEFAULT 'in_progress' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"start_position" geometry(point),
	"ended_at" timestamp with time zone,
	"end_position" geometry(point),
	"distance_m" integer,
	"distance_source" text,
	"fare" numeric(10, 2),
	"closed_by" uuid,
	"close_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "walk_up_trips_status_check" CHECK ("walk_up_trips"."status" in ('in_progress', 'completed', 'cancelled')),
	CONSTRAINT "walk_up_trips_service_class_check" CHECK ("walk_up_trips"."service_class" in ('ctrike', 'etrike')),
	CONSTRAINT "walk_up_trips_passenger_count_check" CHECK ("walk_up_trips"."passenger_count" between 1 and 6),
	CONSTRAINT "walk_up_trips_ended_check" CHECK (("walk_up_trips"."status" = 'in_progress') = ("walk_up_trips"."ended_at" is null)),
	CONSTRAINT "walk_up_trips_completed_fare_check" CHECK ("walk_up_trips"."status" <> 'completed' or "walk_up_trips"."fare" is not null),
	CONSTRAINT "walk_up_trips_fare_check" CHECK ("walk_up_trips"."fare" is null or "walk_up_trips"."fare" >= 0),
	CONSTRAINT "walk_up_trips_distance_check" CHECK ("walk_up_trips"."distance_m" is null or "walk_up_trips"."distance_m" >= 0),
	CONSTRAINT "walk_up_trips_distance_source_check" CHECK ("walk_up_trips"."distance_source" is null or "walk_up_trips"."distance_source" in ('gps', 'gps_partial', 'no_gps'))
);
--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "terminal_id" integer;--> statement-breakpoint
ALTER TABLE "trike_terminal_queue" ADD COLUMN "consecutive_expired_offers" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" ADD CONSTRAINT "trip_offer_attempts_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" ADD CONSTRAINT "trip_offer_attempts_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "walk_up_trips" ADD CONSTRAINT "walk_up_trips_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "walk_up_trips" ADD CONSTRAINT "walk_up_trips_terminal_id_trike_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."trike_terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "walk_up_trips" ADD CONSTRAINT "walk_up_trips_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trip_offer_attempts_trip_driver_unique_idx" ON "trip_offer_attempts" USING btree ("trip_id","driver_id");--> statement-breakpoint
CREATE INDEX "trip_offer_attempts_driver_idx" ON "trip_offer_attempts" USING btree ("driver_id");--> statement-breakpoint
CREATE UNIQUE INDEX "walk_up_trips_one_open_per_driver" ON "walk_up_trips" USING btree ("driver_id") WHERE "walk_up_trips"."status" = 'in_progress';--> statement-breakpoint
CREATE UNIQUE INDEX "walk_up_trips_driver_client_request_idx" ON "walk_up_trips" USING btree ("driver_id","client_request_id");--> statement-breakpoint
CREATE INDEX "walk_up_trips_driver_ended_idx" ON "walk_up_trips" USING btree ("driver_id","ended_at");--> statement-breakpoint
CREATE INDEX "walk_up_trips_terminal_idx" ON "walk_up_trips" USING btree ("terminal_id");--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_terminal_id_trike_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."trike_terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trips_terminal_id_idx" ON "trips" USING btree ("terminal_id");--> statement-breakpoint
CREATE TRIGGER walk_up_trips_deleted_account_guard BEFORE INSERT ON walk_up_trips FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');--> statement-breakpoint
CREATE TRIGGER trip_offer_attempts_deleted_account_guard BEFORE INSERT ON trip_offer_attempts FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');