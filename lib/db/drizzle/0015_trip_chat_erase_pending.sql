-- Part 26 (Task 66 review m12): a deleted account's chat messages on a trip
-- with an open incident are kept as evidence and marked here; the API blanks
-- them when the trip's last open incident is resolved, or in the daily
-- retention run once none is open. Additive: a pre-0015 API runs on it.
ALTER TABLE "trip_messages" ADD COLUMN "erase_pending_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "trip_messages_erase_pending_idx" ON "trip_messages" USING btree ("trip_id") WHERE "trip_messages"."erase_pending_at" is not null;--> statement-breakpoint
ALTER TABLE "trip_messages" ADD CONSTRAINT "trip_messages_erase_pending_check" CHECK ("trip_messages"."erase_pending_at" is null or "trip_messages"."kind" <> 'deleted');
