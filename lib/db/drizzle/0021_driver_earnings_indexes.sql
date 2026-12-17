-- Part 18 (Task 46): indexes for one driver's earnings and e-jeep work
-- summary over a period (completed trips by driver and completion time,
-- completed runs by driver and end time, and a run's reservations by status).
-- Additive: no table or column changes.
CREATE INDEX "trips_driver_completed_at_idx" ON "trips" USING btree ("driver_id","completed_at") WHERE "trips"."status" = 'completed';--> statement-breakpoint
CREATE INDEX "fixed_loop_reservation_run_status_idx" ON "fixed_loop_reservations" USING btree ("run_id","status");--> statement-breakpoint
CREATE INDEX "fixed_loop_runs_driver_completed_ended_idx" ON "fixed_loop_runs" USING btree ("driver_id","ended_at") WHERE "fixed_loop_runs"."status" = 'completed';