CREATE TABLE "fixed_loop_taps" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"tap_id" text NOT NULL,
	"kind" text NOT NULL,
	"actor_id" uuid NOT NULL,
	"reservation_id" integer,
	"place_type" text,
	"place_number" integer,
	"stop_index" integer NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_loop_tap_kind_check" CHECK ("fixed_loop_taps"."kind" in ('on', 'off'))
);
--> statement-breakpoint
CREATE TABLE "trip_message_photos" (
	"message_id" bigint PRIMARY KEY NOT NULL,
	"mime_type" text NOT NULL,
	"bytes" "bytea" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_message_photos_mime_type_check" CHECK ("trip_message_photos"."mime_type" = 'image/jpeg'),
	CONSTRAINT "trip_message_photos_bytes_check" CHECK (octet_length("trip_message_photos"."bytes") between 1 and 614400)
);
--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" ADD COLUMN "pickup_leg_km" double precision;--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" ADD COLUMN "pickup_leg_source" text;--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" ADD COLUMN "fare_amount" double precision;--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" ADD COLUMN "closed_queue_entry_id" integer;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "pickup_leg_km" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "pickup_leg_source" text;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "estimated_fare_amount" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "estimated_pickup_leg_km" double precision;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "fare_confirm_supported" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "fare_confirm_status" text;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "fare_confirm_expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "pickup_kind" text DEFAULT 'stop' NOT NULL;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "dropoff_kind" text DEFAULT 'stop' NOT NULL;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "pickup_lat" double precision;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "pickup_lon" double precision;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "dropoff_lat" double precision;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "dropoff_lon" double precision;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "pickup_measure_m" double precision;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "boarded_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "boarded_stop_index" integer;--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD COLUMN "no_show_source" text;--> statement-breakpoint
ALTER TABLE "fixed_loop_services" ADD COLUMN "outbound_line" jsonb;--> statement-breakpoint
ALTER TABLE "fixed_loop_services" ADD COLUMN "return_line" jsonb;--> statement-breakpoint
ALTER TABLE "trip_messages" ADD COLUMN "photo_width" integer;--> statement-breakpoint
ALTER TABLE "trip_messages" ADD COLUMN "photo_height" integer;--> statement-breakpoint
ALTER TABLE "etrike_waits" ADD COLUMN "spot_lat" double precision;--> statement-breakpoint
ALTER TABLE "etrike_waits" ADD COLUMN "spot_lon" double precision;--> statement-breakpoint
ALTER TABLE "etrike_waits" ADD COLUMN "spot_measure_m" double precision;--> statement-breakpoint
ALTER TABLE "fixed_loop_taps" ADD CONSTRAINT "fixed_loop_taps_run_id_fixed_loop_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."fixed_loop_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_loop_taps" ADD CONSTRAINT "fixed_loop_taps_actor_id_users_id_fk" FOREIGN KEY ("actor_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_message_photos" ADD CONSTRAINT "trip_message_photos_message_id_trip_messages_id_fk" FOREIGN KEY ("message_id") REFERENCES "public"."trip_messages"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_loop_taps_run_tap_idx" ON "fixed_loop_taps" USING btree ("run_id","tap_id");--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" ADD CONSTRAINT "trip_offer_attempts_closed_queue_entry_fk" FOREIGN KEY ("closed_queue_entry_id") REFERENCES "public"."trike_terminal_queue"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_pickup_leg_nonnegative_check" CHECK ("trips"."pickup_leg_km" is null or "trips"."pickup_leg_km" >= 0);--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_pickup_leg_source_check" CHECK ("trips"."pickup_leg_source" is null or "trips"."pickup_leg_source" in ('osrm', 'straight_line'));--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_estimated_fare_nonnegative_check" CHECK ("trips"."estimated_fare_amount" is null or "trips"."estimated_fare_amount" >= 0);--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_estimated_pickup_leg_nonnegative_check" CHECK ("trips"."estimated_pickup_leg_km" is null or "trips"."estimated_pickup_leg_km" >= 0);--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_fare_confirm_status_check" CHECK ("trips"."fare_confirm_status" is null or "trips"."fare_confirm_status" in ('pending', 'kept', 'declined'));--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_fare_confirm_together_check" CHECK (("trips"."fare_confirm_status" is null) = ("trips"."fare_confirm_expires_at" is null));--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD CONSTRAINT "fixed_loop_reservation_pickup_kind_check" CHECK ("fixed_loop_reservations"."pickup_kind" in ('stop', 'spot'));--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD CONSTRAINT "fixed_loop_reservation_dropoff_kind_check" CHECK ("fixed_loop_reservations"."dropoff_kind" in ('stop', 'spot', 'tell_driver'));--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD CONSTRAINT "fixed_loop_reservation_pickup_spot_check" CHECK (("fixed_loop_reservations"."pickup_lat" is not null) = ("fixed_loop_reservations"."pickup_kind" = 'spot') and ("fixed_loop_reservations"."pickup_lon" is not null) = ("fixed_loop_reservations"."pickup_kind" = 'spot'));--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD CONSTRAINT "fixed_loop_reservation_dropoff_spot_check" CHECK (("fixed_loop_reservations"."dropoff_lat" is not null) = ("fixed_loop_reservations"."dropoff_kind" = 'spot') and ("fixed_loop_reservations"."dropoff_lon" is not null) = ("fixed_loop_reservations"."dropoff_kind" = 'spot'));--> statement-breakpoint
ALTER TABLE "fixed_loop_reservations" ADD CONSTRAINT "fixed_loop_reservation_no_show_source_check" CHECK ("fixed_loop_reservations"."no_show_source" is null or "fixed_loop_reservations"."no_show_source" in ('driver', 'run_end'));--> statement-breakpoint
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_photo_size_check" CHECK (("trip_messages"."photo_width" is null and "trip_messages"."photo_height" is null) or ("trip_messages"."photo_width" is not null and "trip_messages"."photo_height" is not null and "trip_messages"."photo_width" between 1 and 2048 and "trip_messages"."photo_height" between 1 and 2048));--> statement-breakpoint
ALTER TABLE "etrike_waits" ADD CONSTRAINT "etrike_waits_spot_check" CHECK (("etrike_waits"."spot_lat" is null) = ("etrike_waits"."spot_lon" is null));--> statement-breakpoint
CREATE TRIGGER fixed_loop_taps_deleted_account_guard BEFORE INSERT ON fixed_loop_taps FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('actor_id');