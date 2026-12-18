/**
 * E-jeep run status sets (cross-cutting rule 2, the run equivalent of
 * lib/trip-status.ts). RUN_ACTIVE is the predicate of the partial unique index
 * fixed_loop_one_active_run_idx; run-status.test.ts keeps them in step.
 */
export const RUN_ACTIVE = ["boarding", "on_route"] as const;
