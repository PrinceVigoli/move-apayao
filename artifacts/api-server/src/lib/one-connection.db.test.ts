import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { randomUUID } from "node:crypto";
import { createTripKit, tripTestSkip as skip, type TripKit } from "./trip-test-kit";

/**
 * The server has 10 database connections. A transaction that asks for a second
 * one while it holds the first can take them all when many come together:
 * then nobody gets an answer for seconds, the SOS of a driver neither.
 */
const TOGETHER = 14;
const FAST_MS = 2_500;

let t: TripKit;
let terminalId = 0;

before(async () => {
  if (skip) return;
  t = await createTripKit({ lat: 17.71, lon: 121.62 });
  const [terminal] = await t.rows<{ id: number }>(t.sql`
    insert into trike_terminals (name, position)
    values (${`Together ${randomUUID().slice(0, 8)}`}, ST_SetSRID(ST_MakePoint(${t.spot.lon}, ${t.spot.lat}), 4326)) returning id`);
  terminalId = terminal!.id;
});
after(async () => {
  if (skip) return;
  await t.db.execute(t.sql`delete from trike_terminal_queue where terminal_id = ${terminalId}`);
  await t.db.execute(t.sql`delete from trike_terminals where id = ${terminalId}`);
  await t.close();
});

/** Sends the same request many times at once; the answers, and how long a simple question took meanwhile. */
async function together(ask: () => Promise<{ status: number }>) {
  const answers = Promise.all(Array.from({ length: TOGETHER }, ask));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const began = Date.now();
  await t.db.execute(t.sql`select 1`);
  const waited = Date.now() - began;
  const statuses = (await answers).map(({ status }) => status);
  return { waited, statuses };
}

test("a driver who joins the queue many times at once keeps nobody waiting", { skip }, async () => {
  const driver = await t.createDriver();
  const { waited, statuses } = await together(() => t.call("POST", `/terminals/${terminalId}/queue/join`, driver.token));
  assert.ok(waited < FAST_MS, `waited ${waited} ms`);
  assert.ok(statuses.every((status) => status < 500), statuses.join());
  assert.equal(statuses.filter((status) => status < 300).length, 1, statuses.join());
});

test("a passenger who did not come, reported many times at once, keeps nobody waiting", { skip }, async () => {
  const driver = await t.createDriver();
  const trip = await t.createTrip("arrived", driver);
  await t.db.execute(t.sql`update trips set arrived_at = now() - interval '6 minutes' where id = ${trip.id}`);
  const { waited, statuses } = await together(() =>
    t.call("POST", `/trips/${trip.id}/cancel`, driver.token, { reason: "passenger_no_show", clientRequestId: `c-${randomUUID()}` }),
  );
  assert.ok(waited < FAST_MS, `waited ${waited} ms`);
  assert.ok(statuses.every((status) => status < 500), statuses.join());
  assert.ok(statuses.includes(200), statuses.join());
});

test("many renewals of the sign-in at once keep nobody waiting", { skip }, async () => {
  const { issueSession } = await import("./tokens");
  const people = await Promise.all(Array.from({ length: TOGETHER }, () => t.createUser("passenger")));
  const sessions: string[] = [];
  for (const { id } of people) sessions.push((await issueSession({ id, email: `${id}@example.test`, role: "passenger" })).refreshToken);
  let n = 0;
  const { waited, statuses } = await together(() => t.call("POST", "/auth/refresh", "", { refreshToken: sessions[n++] }));
  assert.ok(waited < FAST_MS, `waited ${waited} ms`);
  assert.deepEqual(new Set(statuses), new Set([200]), statuses.join());
});
