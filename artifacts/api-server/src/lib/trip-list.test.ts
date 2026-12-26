import assert from "node:assert/strict";
import { test } from "node:test";
import { PgDialect } from "drizzle-orm/pg-core";
import { tripListWhere, wantsOpenTrips } from "./trip-list";
import { TERMINAL, TRIP_STATUSES } from "./trip-status";
import type { TripViewer } from "./trip-view";

const ME = "11111111-1111-4111-8111-111111111111";
const render = (viewer: TripViewer, openOnly: boolean) => {
  const { sql, params } = new PgDialect().sqlToQuery(tripListWhere(viewer, ME, openOnly)!);
  return { sql, params };
};

test("only open=true asks for the open rides; everything else is the whole list, as before", () => {
  assert.equal(wantsOpenTrips({ open: "true" }), true);
  for (const open of [undefined, "false", "", "1", "yes", "TRUE", ["true", "true"], { a: "true" }]) {
    assert.equal(wantsOpenTrips({ open }), false, JSON.stringify(open));
  }
  assert.equal(wantsOpenTrips({}), false);
});

test("the whole list: every ride for an admin, their own for a driver and a passenger", () => {
  assert.equal(tripListWhere("admin", ME, false), undefined);
  assert.deepEqual(render("driver", false), { sql: `"trips"."driver_id" = $1`, params: [ME] });
  assert.deepEqual(render("passenger", false), { sql: `"trips"."passenger_id" = $1`, params: [ME] });
});

test("the open rides: the same people, and no ride that is completed or cancelled", () => {
  // `completing` is never committed, and a ride that is still searching has no driver.
  const open = TRIP_STATUSES.filter((s) => s !== "completing" && !(TERMINAL as readonly string[]).includes(s));
  assert.deepEqual(render("passenger", true), {
    sql: `("trips"."passenger_id" = $1 and "trips"."status" in ($2, $3, $4, $5, $6))`,
    params: [ME, ...open],
  });
  assert.deepEqual(render("driver", true), {
    sql: `("trips"."driver_id" = $1 and "trips"."status" in ($2, $3, $4, $5))`,
    params: [ME, ...open.filter((s) => s !== "requested")],
  });
  assert.deepEqual(render("admin", true), { sql: `"trips"."status" in ($1, $2, $3, $4, $5)`, params: open });
});
