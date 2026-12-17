-- Part 15 (Task 38): drivers' pre-shift self-checks, and the C2 check date on
-- the shift. Additive: a new table and a nullable column, so a pre-0019 API
-- runs on it unchanged. The driver FK is NO ACTION, never CASCADE (C17): every
-- attempt is a safety record. The 0004 guard stops an in-flight submit from
-- writing a row for an account deleted meanwhile.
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
	"client_request_id" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "shift_check_date" date;--> statement-breakpoint
ALTER TABLE "driver_shift_checks" ADD CONSTRAINT "driver_shift_checks_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "driver_shift_checks_manila_date_driver_idx" ON "driver_shift_checks" USING btree ("manila_date","driver_id");--> statement-breakpoint
CREATE UNIQUE INDEX "driver_shift_checks_driver_client_request_idx" ON "driver_shift_checks" USING btree ("driver_id","client_request_id");--> statement-breakpoint
CREATE TRIGGER driver_shift_checks_deleted_account_guard BEFORE INSERT ON driver_shift_checks FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');