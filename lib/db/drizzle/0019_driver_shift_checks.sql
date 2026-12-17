-- Part 15 (Task 38): drivers' pre-shift self-checks, and the C2 check date on
-- the shift. Additive: a new table, a nullable column, and one more allowed
-- offer outcome (`shift_check`, an offer released because the driver lost
-- today's check), so a pre-0019 API runs on it unchanged. The driver FK is NO
-- ACTION, never CASCADE (C17): every attempt is a safety record. The CHECKs
-- hold the API's invariants (review M6). The 0004 guard stops an in-flight
-- submit from writing a row for an account deleted meanwhile.
CREATE TABLE "driver_shift_checks" (
	"id" serial PRIMARY KEY NOT NULL,
	"driver_id" uuid NOT NULL,
	"manila_date" date NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"answers" jsonb NOT NULL,
	"passed" boolean NOT NULL,
	"failed_items" text[] DEFAULT '{}' NOT NULL,
	"note" text,
	"app" text,
	"client_request_id" text NOT NULL,
	CONSTRAINT "driver_shift_checks_passed_check" CHECK ("driver_shift_checks"."passed" = (cardinality("driver_shift_checks"."failed_items") = 0)),
	CONSTRAINT "driver_shift_checks_note_length_check" CHECK ("driver_shift_checks"."note" is null or char_length("driver_shift_checks"."note") <= 300),
	CONSTRAINT "driver_shift_checks_app_check" CHECK ("driver_shift_checks"."app" is null or "driver_shift_checks"."app" in ('ejeep-driver', 'trike-driver'))
);
--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" DROP CONSTRAINT "trip_offer_attempts_outcome_check";--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "shift_check_date" date;--> statement-breakpoint
ALTER TABLE "driver_shift_checks" ADD CONSTRAINT "driver_shift_checks_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "driver_shift_checks_manila_date_driver_idx" ON "driver_shift_checks" USING btree ("manila_date","driver_id");--> statement-breakpoint
CREATE UNIQUE INDEX "driver_shift_checks_driver_client_request_idx" ON "driver_shift_checks" USING btree ("driver_id","client_request_id");--> statement-breakpoint
ALTER TABLE "trip_offer_attempts" ADD CONSTRAINT "trip_offer_attempts_outcome_check" CHECK ("trip_offer_attempts"."outcome" is null or "trip_offer_attempts"."outcome" in ('accepted', 'declined', 'expired', 'walk_up', 'shift_check'));--> statement-breakpoint
CREATE TRIGGER driver_shift_checks_deleted_account_guard BEFORE INSERT ON driver_shift_checks FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');
