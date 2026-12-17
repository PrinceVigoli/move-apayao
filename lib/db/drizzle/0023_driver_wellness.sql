-- Part 13 (Task 30): opt-in driver wellness monitoring, OFF by default.
-- Additive: five new tables and two nullable/defaulted columns, so a pre-0023
-- API runs on it unchanged. No system_settings row is inserted: a missing
-- `wellness_monitoring_enabled` row means off.
-- Pairing codes, poll secrets and device tokens are stored only as SHA-256
-- hex. One active device per driver is a partial unique index (A16, rule 3).
-- The wellness FKs cascade (a hard user delete takes the data with it); the
-- consumer account deletion deletes these rows explicitly (rule 23), and the
-- 0004 guard stops an in-flight write for an account deleted meanwhile.
CREATE TABLE "system_settings" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wellness_consents" (
	"driver_id" uuid PRIMARY KEY NOT NULL,
	"consented_at" timestamp with time zone NOT NULL,
	"withdrawn_at" timestamp with time zone,
	"consent_version" text NOT NULL,
	CONSTRAINT "wellness_consents_version_check" CHECK ("wellness_consents"."consent_version" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')
);
--> statement-breakpoint
CREATE TABLE "wellness_devices" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"driver_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	CONSTRAINT "wellness_devices_token_hash_check" CHECK ("wellness_devices"."token_hash" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "wellness_pairings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code_hash" text NOT NULL,
	"poll_secret_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"driver_id" uuid,
	"linked_at" timestamp with time zone,
	"device_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wellness_pairings_code_hash_check" CHECK ("wellness_pairings"."code_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "wellness_pairings_poll_secret_hash_check" CHECK ("wellness_pairings"."poll_secret_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "wellness_pairings_expiry_check" CHECK ("wellness_pairings"."expires_at" > "wellness_pairings"."created_at"),
	CONSTRAINT "wellness_pairings_linked_check" CHECK (("wellness_pairings"."driver_id" is null) = ("wellness_pairings"."linked_at" is null) and ("wellness_pairings"."device_id" is null or "wellness_pairings"."driver_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "wellness_summaries" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"driver_id" uuid NOT NULL,
	"device_id" uuid,
	"window_start" timestamp with time zone NOT NULL,
	"window_end" timestamp with time zone NOT NULL,
	"avg_bpm" double precision NOT NULL,
	"min_bpm" double precision NOT NULL,
	"max_bpm" double precision NOT NULL,
	"sample_count" integer NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "wellness_summaries_bpm_check" CHECK ("wellness_summaries"."min_bpm" >= 30 and "wellness_summaries"."max_bpm" <= 220 and "wellness_summaries"."min_bpm" <= "wellness_summaries"."avg_bpm" and "wellness_summaries"."avg_bpm" <= "wellness_summaries"."max_bpm"),
	CONSTRAINT "wellness_summaries_window_check" CHECK ("wellness_summaries"."window_end" > "wellness_summaries"."window_start" and "wellness_summaries"."window_end" - "wellness_summaries"."window_start" <= interval '10 minutes'),
	CONSTRAINT "wellness_summaries_sample_count_check" CHECK ("wellness_summaries"."sample_count" > 0)
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "can_view_wellness" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "shift_started_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "system_settings" ADD CONSTRAINT "system_settings_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wellness_consents" ADD CONSTRAINT "wellness_consents_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wellness_devices" ADD CONSTRAINT "wellness_devices_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wellness_pairings" ADD CONSTRAINT "wellness_pairings_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wellness_pairings" ADD CONSTRAINT "wellness_pairings_device_id_wellness_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."wellness_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wellness_summaries" ADD CONSTRAINT "wellness_summaries_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wellness_summaries" ADD CONSTRAINT "wellness_summaries_device_id_wellness_devices_id_fk" FOREIGN KEY ("device_id") REFERENCES "public"."wellness_devices"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "wellness_devices_token_hash_idx" ON "wellness_devices" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "wellness_devices_one_active" ON "wellness_devices" USING btree ("driver_id") WHERE "wellness_devices"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "wellness_devices_driver_id_idx" ON "wellness_devices" USING btree ("driver_id");--> statement-breakpoint
CREATE UNIQUE INDEX "wellness_pairings_code_hash_idx" ON "wellness_pairings" USING btree ("code_hash");--> statement-breakpoint
CREATE INDEX "wellness_pairings_driver_id_idx" ON "wellness_pairings" USING btree ("driver_id");--> statement-breakpoint
CREATE INDEX "wellness_pairings_expires_at_idx" ON "wellness_pairings" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "wellness_summaries_driver_window_idx" ON "wellness_summaries" USING btree ("driver_id","window_start");--> statement-breakpoint
CREATE INDEX "wellness_summaries_received_at_idx" ON "wellness_summaries" USING btree ("received_at");--> statement-breakpoint
CREATE TRIGGER wellness_consents_deleted_account_guard BEFORE INSERT OR UPDATE ON wellness_consents FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');--> statement-breakpoint
CREATE TRIGGER wellness_devices_deleted_account_guard BEFORE INSERT ON wellness_devices FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');--> statement-breakpoint
CREATE TRIGGER wellness_pairings_deleted_account_guard BEFORE INSERT OR UPDATE ON wellness_pairings FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');--> statement-breakpoint
CREATE TRIGGER wellness_summaries_deleted_account_guard BEFORE INSERT ON wellness_summaries FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');