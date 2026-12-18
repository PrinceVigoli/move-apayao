-- Part 26 (Task 66): driver–passenger trip chat. Additive only: new tables,
-- one nullable incident_reports column and its indexes, so a pre-0014 API
-- keeps working against this schema.
CREATE TABLE "sweeper_runs" (
	"name" text PRIMARY KEY NOT NULL,
	"last_run_on" date NOT NULL,
	"last_run_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "trip_chat_reads" (
	"trip_id" integer NOT NULL,
	"user_id" uuid NOT NULL,
	"last_read_message_id" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_chat_reads_trip_id_user_id_pk" PRIMARY KEY("trip_id","user_id"),
	CONSTRAINT "trip_chat_reads_last_read_check" CHECK ("trip_chat_reads"."last_read_message_id" >= 0)
);
--> statement-breakpoint
CREATE TABLE "trip_messages" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"trip_id" integer NOT NULL,
	"driver_id" uuid NOT NULL,
	"sender_id" uuid,
	"sender_role" text NOT NULL,
	"kind" text NOT NULL,
	"body" text,
	"quick_reply_code" text,
	"lat" double precision,
	"lon" double precision,
	"client_message_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trip_messages_sender_role_check" CHECK ("trip_messages"."sender_role" in ('passenger', 'driver')),
	CONSTRAINT "trip_messages_kind_check" CHECK ("trip_messages"."kind" in ('text', 'quick_reply', 'location', 'deleted')),
	CONSTRAINT "trip_messages_text_check" CHECK ("trip_messages"."kind" <> 'text' or ("trip_messages"."body" is not null and char_length("trip_messages"."body") between 1 and 500 and "trip_messages"."quick_reply_code" is null and "trip_messages"."lat" is null and "trip_messages"."lon" is null)),
	CONSTRAINT "trip_messages_quick_reply_check" CHECK ("trip_messages"."kind" <> 'quick_reply' or ("trip_messages"."quick_reply_code" is not null and "trip_messages"."quick_reply_code" in ('on_my_way', 'arrived', 'running_late', 'wait_at_road', 'cant_find_you', 'coming_out', 'at_pickup', 'wait_2_min', 'where_are_you') and "trip_messages"."body" is not null and char_length("trip_messages"."body") between 1 and 500 and "trip_messages"."lat" is null and "trip_messages"."lon" is null)),
	CONSTRAINT "trip_messages_location_check" CHECK ("trip_messages"."kind" <> 'location' or ("trip_messages"."lat" is not null and "trip_messages"."lon" is not null and "trip_messages"."lat" between 17.5 and 18.7 and "trip_messages"."lon" between 120.7 and 121.8 and "trip_messages"."body" is null and "trip_messages"."quick_reply_code" is null)),
	CONSTRAINT "trip_messages_deleted_check" CHECK ("trip_messages"."kind" <> 'deleted' or ("trip_messages"."body" is null and "trip_messages"."quick_reply_code" is null and "trip_messages"."lat" is null and "trip_messages"."lon" is null))
);
--> statement-breakpoint
ALTER TABLE "incident_reports" ADD COLUMN "trip_message_id" bigint;--> statement-breakpoint
ALTER TABLE "trip_chat_reads" ADD CONSTRAINT "trip_chat_reads_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_chat_reads" ADD CONSTRAINT "trip_chat_reads_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_sender_id_users_id_fk" FOREIGN KEY ("sender_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "trip_chat_reads_user_id_idx" ON "trip_chat_reads" USING btree ("user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "trip_messages_client_message_idx" ON "trip_messages" USING btree ("trip_id","sender_id","client_message_id");--> statement-breakpoint
CREATE INDEX "trip_messages_trip_id_idx" ON "trip_messages" USING btree ("trip_id","id");--> statement-breakpoint
CREATE INDEX "trip_messages_created_at_idx" ON "trip_messages" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "trip_messages_sender_id_idx" ON "trip_messages" USING btree ("sender_id");--> statement-breakpoint
ALTER TABLE "incident_reports" ADD CONSTRAINT "incident_reports_trip_message_id_trip_messages_id_fk" FOREIGN KEY ("trip_message_id") REFERENCES "public"."trip_messages"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "incident_reports_trip_message_id_idx" ON "incident_reports" USING btree ("trip_message_id");--> statement-breakpoint
CREATE UNIQUE INDEX "incident_reports_chat_report_unique_idx" ON "incident_reports" USING btree ("reporter_id","trip_message_id") WHERE "incident_reports"."trip_message_id" is not null;--> statement-breakpoint
-- A request already in flight when an account is deleted can't add chat rows afterwards (C17).
CREATE TRIGGER trip_messages_deleted_account_guard BEFORE INSERT ON trip_messages FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('sender_id');--> statement-breakpoint
CREATE TRIGGER trip_chat_reads_deleted_account_guard BEFORE INSERT ON trip_chat_reads FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('user_id');