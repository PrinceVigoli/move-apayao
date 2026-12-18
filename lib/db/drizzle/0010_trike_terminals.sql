CREATE TABLE "trike_terminal_queue" (
	"id" serial PRIMARY KEY NOT NULL,
	"terminal_id" integer NOT NULL,
	"driver_id" uuid NOT NULL,
	"service_class" text NOT NULL,
	"joined_at" timestamp with time zone DEFAULT now() NOT NULL,
	"left_at" timestamp with time zone,
	"leave_reason" text,
	CONSTRAINT "trike_terminal_queue_service_class_check" CHECK ("trike_terminal_queue"."service_class" in ('ctrike', 'etrike')),
	CONSTRAINT "trike_terminal_queue_leave_reason_check" CHECK ("trike_terminal_queue"."leave_reason" is null or "trike_terminal_queue"."leave_reason" in ('left', 'offline', 'accepted', 'trip', 'out_of_radius', 'location_stale', 'terminal_closed', 'walk_up', 'offer_timeout', 'reclassed')),
	CONSTRAINT "trike_terminal_queue_left_check" CHECK (("trike_terminal_queue"."left_at" is null) = ("trike_terminal_queue"."leave_reason" is null))
);
--> statement-breakpoint
CREATE TABLE "trike_terminals" (
	"id" serial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"position" geometry(point) NOT NULL,
	"radius_m" integer DEFAULT 75 NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "trike_terminals_radius_check" CHECK ("trike_terminals"."radius_m" between 25 and 500),
	CONSTRAINT "trike_terminals_status_check" CHECK ("trike_terminals"."status" in ('open', 'closed'))
);
--> statement-breakpoint
ALTER TABLE "trike_terminal_queue" ADD CONSTRAINT "trike_terminal_queue_terminal_id_trike_terminals_id_fk" FOREIGN KEY ("terminal_id") REFERENCES "public"."trike_terminals"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trike_terminal_queue" ADD CONSTRAINT "trike_terminal_queue_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trike_terminal_queue_open_driver_idx" ON "trike_terminal_queue" USING btree ("driver_id") WHERE "trike_terminal_queue"."left_at" is null;--> statement-breakpoint
CREATE INDEX "trike_terminal_queue_open_line_idx" ON "trike_terminal_queue" USING btree ("terminal_id","service_class","joined_at","id") WHERE "trike_terminal_queue"."left_at" is null;--> statement-breakpoint
CREATE INDEX "trike_terminal_queue_driver_idx" ON "trike_terminal_queue" USING btree ("driver_id");--> statement-breakpoint
CREATE INDEX "trike_terminals_position_gist_idx" ON "trike_terminals" USING gist ("position");--> statement-breakpoint
CREATE TRIGGER trike_terminal_queue_deleted_account_guard BEFORE INSERT ON trike_terminal_queue FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('driver_id');