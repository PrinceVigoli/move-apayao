-- Task 28 review M1: partial indexes for the report / environment range
-- scans over completed trips, runs and walk-ups by finish time. Additive.
CREATE INDEX "trips_completed_at_idx" ON "trips" USING btree ("completed_at") WHERE "trips"."status" = 'completed';--> statement-breakpoint
CREATE INDEX "fixed_loop_runs_completed_ended_idx" ON "fixed_loop_runs" USING btree ("ended_at") WHERE "fixed_loop_runs"."status" = 'completed';--> statement-breakpoint
CREATE INDEX "walk_up_trips_completed_ended_idx" ON "walk_up_trips" USING btree ("ended_at") WHERE "walk_up_trips"."status" = 'completed';