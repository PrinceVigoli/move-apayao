import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import {
  CancelEjeepRunsResponse, ChangeEjeepDriverResponse, EndEjeepRunResponse, GetAdminWaitsResponse, GetEjeepDayResponse, ListEjeepDriversResponse,
  RestoreEjeepRunsResponse, SwitchEjeepResponse,
} from "@workspace/api-zod";
import type { SQL } from "drizzle-orm";
import { fitsContract } from "./fixtures/fits-contract";
import { savedLoop, type Place, type StopKey } from "./fixtures/saved-loop";

/**
 * Shared set-up for the release 2 e-jeep DB tests (not a test file): the pilot
 * service with its driver on the made-up loop, trips in any state, and the real
 * HTTP server. It needs TEST_DATABASE_URL (a disposable, migrated database) and
 * REDIS_URL. The service row is one per database, so the tests take turns.
 */
export const ejeepTestSkip = !process.env.TEST_DATABASE_URL
  ? "TEST_DATABASE_URL is not set"
  : !process.env.REDIS_URL
    ? "REDIS_URL is not set"
    : false;

/**
 * The address this test file calls from. The API-wide limit counts by address
 * (600 a minute), and test files that run together share one Redis: from the
 * same address they would use up each other's requests.
 */
export const callerAddress = { "x-forwarded-for": `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 256)).join(".")}` };

/** What the office gets: every such answer in a test has to fit the contract. */
const OFFICE_ANSWERS: Record<string, { parse(answer: unknown): unknown }> = {
  "GET /admin/fixed-loop/day": GetEjeepDayResponse,
  "GET /admin/fixed-loop/drivers": ListEjeepDriversResponse,
  "PUT /admin/fixed-loop/driver": ChangeEjeepDriverResponse,
  "PUT /admin/fixed-loop/enabled": SwitchEjeepResponse,
  "POST /admin/fixed-loop/cancel": CancelEjeepRunsResponse,
  "POST /admin/fixed-loop/restore": RestoreEjeepRunsResponse,
  "POST /admin/fixed-loop/runs/:id/end": EndEjeepRunResponse,
  "GET /admin/waits": GetAdminWaitsResponse,
};

export type Account = { id: string; token: string };
export type Answer = { status: number; json: any };
type TripOptions = { status?: string; current?: number; direction?: "to_asc" | "to_pudtol"; departsInMin?: number; /** Default: today. */ serviceDate?: string };

async function createEjeep(options: { pinned?: readonly StopKey[]; confirmed?: boolean }) {
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const { FIXED_LOOP_KEY } = await import("./fixed-loop-schedule");
  const { splitSavedLoop } = await import("./road-line");
  const { manilaDate } = await import("./manila-time");
  const { getRedisPub } = await import("./redis");
  const { default: app } = await import("../app");

  const loop = savedLoop({ lat: 17.4, lon: 121.2 });
  const stops = loop.stops(options.pinned);
  const mark = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const rows = async <T = any>(query: SQL): Promise<T[]> => (await db.execute(query)).rows as T[];

  const createUser = async (role: string): Promise<Account> => {
    const email = `ejeep-${mark}-${userIds.length}@example.test`;
    const [user] = await rows<{ id: string }>(
      sql`insert into users (email, role, full_name, municipality)
          values (${email}, ${role}, ${`Rider ${userIds.length}`}, ${role === "municipal_admin" ? "Luna" : null}) returning id`);
    userIds.push(user!.id);
    return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
  };

  /** A driver with an approved account of this class, who has no vehicle yet. */
  const newDriver = async (serviceClass = "ejeep"): Promise<Account> => {
    const user = await createUser("driver");
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, license_number, plate_number)
      values (${user.id}, 'e-jeepney', ${serviceClass}, 'approved', 'LIC', 'PLATE')`);
    return user;
  };
  const driver = await newDriver();
  const [route] = await rows<{ id: number }>(sql`insert into loop_routes (name) values (${`ejeep ${mark}`}) returning id`);
  const [vehicle] = await rows<{ id: number }>(
    sql`insert into loop_vehicles (route_id, driver_id, status) values (${route!.id}, ${driver.id}, 'idle') returning id`);
  const both = splitSavedLoop(loop.polyline, stops.outboundStops, stops.returnStops);
  const saved = (line: { polyline: string; lengthM: number } | undefined) => {
    if (!line || options.confirmed === false) return null;
    const now = new Date().toISOString();
    return JSON.stringify({ polyline: line.polyline, lengthM: line.lengthM, source: "saved_loop", sourceRouteId: null, builtAt: now, confirmedAt: now });
  };
  const [service] = await rows<{ id: number }>(sql`
    insert into fixed_loop_services (key, name, vehicle_id, unit_label, outbound_stops, return_stops, outbound_line, return_line, enabled)
    values (${FIXED_LOOP_KEY}, ${`E-jeep ${mark}`}, ${vehicle!.id}, 'EJ-1', ${JSON.stringify(stops.outboundStops)}::jsonb, ${JSON.stringify(stops.returnStops)}::jsonb,
            ${saved(both?.outbound)}::jsonb, ${saved(both?.return)}::jsonb, true)
    returning id`);
  const serviceId = service!.id;

  // What open apps would hear.
  const pub = getRedisPub();
  const publish = pub.publish;
  const published: string[] = [];
  pub.publish = (async (channel: string, message: string) => published.push(`${channel} ${message}`)) as typeof publish;
  app.set("trust proxy", 1);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const call = async (method: string, path: string, user: Account, body?: unknown, headers: Record<string, string> = {}): Promise<Answer> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...callerAddress, authorization: `Bearer ${user.token}`, "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* the plain-text rate limit answer */ }
    const contract = OFFICE_ANSWERS[`${method} ${path.split("?")[0]!.replace(/\/\d+\//, "/:id/")}`];
    if (contract && res.status === 200) fitsContract(contract, json, `${method} ${path}`);
    return { status: res.status, json };
  };

  let trips = 0;
  /** A trip of today. The vehicle has one active trip at a time, so an earlier active one ends. */
  const trip = async ({ status = "scheduled", current = 0, direction = "to_asc", departsInMin = 60, serviceDate = manilaDate() }: TripOptions = {}): Promise<number> => {
    if (status === "boarding" || status === "on_route") {
      await db.execute(sql`update fixed_loop_runs set status = 'completed', ended_at = now() where service_id = ${serviceId} and status in ('boarding', 'on_route')`);
    }
    // Two trips cannot depart at the same moment.
    const departure = new Date(Date.now() + departsInMin * 60_000 + trips++);
    const started = status === "on_route" || status === "completed";
    const [row] = await rows<{ id: number }>(sql`
      insert into fixed_loop_runs (service_id, vehicle_id, unit_label, service_date, direction, departure_at, arrival_at, stops, status, current_stop_index, started_at, driver_id)
      values (${serviceId}, ${vehicle!.id}, 'EJ-1', ${serviceDate}, ${direction}, ${departure.toISOString()}, ${new Date(departure.getTime() + 3_600_000).toISOString()},
              ${JSON.stringify(direction === "to_asc" ? stops.outboundStops : stops.returnStops)}::jsonb, ${status}, ${current},
              ${started ? new Date().toISOString() : null}, ${started ? driver.id : null})
      returning id`);
    return row!.id;
  };

  /** The driver's phone reported this position. */
  const vehicleAt = (place: Place | null, secondsAgo = 0) => db.execute(sql`
    update driver_profiles set current_lat = ${place?.lat ?? null}, current_lon = ${place?.lon ?? null},
      last_location_at = ${place ? new Date(Date.now() - secondsAgo * 1000).toISOString() : null}
    where user_id = ${driver.id}`);

  /** POST /fixed-loop/pickups; by default one person from the first stop who tells the driver where to get off. */
  const book = (user: Account, runId: number, fields: Record<string, unknown> = {}) =>
    call("POST", "/fixed-loop/pickups", user, {
      runId, requestId: randomUUID(), pickup: { kind: "stop", index: 0 }, dropoff: { kind: "tell_driver" }, ...fields,
    });

  const reservation = async (id: number) => (await rows(sql`select * from fixed_loop_reservations where id = ${id}`))[0];
  const reservationsOf = (runId: number) => rows(sql`select * from fixed_loop_reservations where run_id = ${runId} order by id`);
  /** The places a reservation holds now, as "seated 3: 1,2,3" (type, number, stretches). */
  const held = async (reservationId: number): Promise<string[]> => (await rows<{ text: string }>(sql`
    select place_type || ' ' || place_number || ': ' || string_agg(segment::text, ',' order by segment) as text
    from fixed_loop_places where reservation_id = ${reservationId} and released_at is null
    group by place_type, place_number order by place_type, place_number`)).map((row) => row.text);
  const run = async (id: number) => (await rows(sql`select * from fixed_loop_runs where id = ${id}`))[0];

  const cleanup = async () => {
    server.close();
    pub.publish = publish;
    const users = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    const runs = sql`(select id from fixed_loop_runs where service_id = ${serviceId})`;
    await db.execute(sql`delete from audit_logs where actor_user_id in (${users})`);
    await db.execute(sql`delete from fixed_loop_taps where run_id in ${runs}`);
    await db.execute(sql`delete from fixed_loop_places where run_id in ${runs}`);
    await db.execute(sql`delete from fixed_loop_reservations where run_id in ${runs}`);
    await db.execute(sql`delete from fixed_loop_runs where service_id = ${serviceId}`);
    await db.execute(sql`delete from fixed_loop_services where id = ${serviceId}`);
    await db.execute(sql`delete from loop_vehicles where route_id = ${route!.id}`);
    await db.execute(sql`delete from loop_routes where id = ${route!.id}`);
    await db.execute(sql`delete from driver_profiles where user_id in (${users})`);
    await db.execute(sql`delete from users where id in (${users})`);
  };
  const passengers = async (count: number) => {
    const list: Account[] = [];
    for (let i = 0; i < count; i++) list.push(await createUser("passenger"));
    return list;
  };
  return {
    db, sql, rows, loop, at: loop.at, stops, serviceId, vehicleId: vehicle!.id, routeId: route!.id, driver, newDriver,
    createUser, passenger: () => createUser("passenger"), passengers,
    trip, vehicleAt, base, call, book, reservation, reservationsOf, held, run, published, cleanup,
  };
}

export type Ejeep = Awaited<ReturnType<typeof createEjeep>>;

/** Runs `fn` with the pilot e-jeep; both roads are confirmed unless told otherwise, and only the Capitol and ASC have pins (as in production). */
export async function withEjeep(
  ctx: { skip: (why: string) => void },
  options: { pinned?: readonly StopKey[]; confirmed?: boolean },
  fn: (t: Ejeep) => Promise<void>,
) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { FIXED_LOOP_KEY } = await import("./fixed-loop-schedule");
  const { withPilotServiceLock } = await import("./fixtures/pilot-service-lock");
  await withPilotServiceLock(async () => {
    const { rows } = await db.execute(sql`select id from fixed_loop_services where key = ${FIXED_LOOP_KEY}`);
    if (rows.length) return ctx.skip("this database already has the pilot service");
    const t = await createEjeep(options);
    try { await fn(t); } finally { await t.cleanup(); }
  });
}
