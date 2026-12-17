-- Part 21 (Task 53): passenger trip share links. Additive: one new table, so a
-- pre-0022 API runs on it unchanged. Only the SHA-256 hex of the token is
-- stored. One live link per trip is a partial unique index (A10, rule 3).
-- Both FKs cascade: the links are not evidence (the create and revoke audit
-- rows are), and account deletion deletes them (rule 23). The 0004 guard stops
-- an in-flight create from writing a link for an account deleted meanwhile.
CREATE TABLE "trip_share_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"trip_id" integer NOT NULL,
	"created_by" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"view_count" integer DEFAULT 0 NOT NULL,
	"last_viewed_at" timestamp with time zone,
	CONSTRAINT "trip_share_links_token_hash_check" CHECK ("trip_share_links"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "trip_share_links_view_count_check" CHECK ("trip_share_links"."view_count" >= 0),
	CONSTRAINT "trip_share_links_expiry_check" CHECK ("trip_share_links"."expires_at" > "trip_share_links"."created_at")
);
--> statement-breakpoint
ALTER TABLE "trip_share_links" ADD CONSTRAINT "trip_share_links_trip_id_trips_id_fk" FOREIGN KEY ("trip_id") REFERENCES "public"."trips"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "trip_share_links" ADD CONSTRAINT "trip_share_links_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "trip_share_links_token_hash_idx" ON "trip_share_links" USING btree ("token_hash");--> statement-breakpoint
CREATE UNIQUE INDEX "trip_share_links_one_live" ON "trip_share_links" USING btree ("trip_id") WHERE "trip_share_links"."revoked_at" is null;--> statement-breakpoint
CREATE INDEX "trip_share_links_trip_id_idx" ON "trip_share_links" USING btree ("trip_id");--> statement-breakpoint
CREATE INDEX "trip_share_links_created_by_idx" ON "trip_share_links" USING btree ("created_by");--> statement-breakpoint
CREATE TRIGGER trip_share_links_deleted_account_guard BEFORE INSERT ON trip_share_links FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write('created_by');