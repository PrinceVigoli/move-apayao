-- Q9: a trip can record that the app defaulted the pickup to the nearest trike
-- terminal (`pickup_source = 'terminal'`). Additive: the CHECK only gains an
-- allowed value, and an old API build never writes 'terminal', so it runs on
-- this schema unchanged. Deploy the API with this migration before a passenger
-- app build that sends 'terminal'.
ALTER TABLE "trips" DROP CONSTRAINT "trips_pickup_source_check";--> statement-breakpoint
ALTER TABLE "trips" ADD CONSTRAINT "trips_pickup_source_check" CHECK ("trips"."pickup_source" is null or "trips"."pickup_source" in ('gps', 'pin_adjusted', 'terminal'));