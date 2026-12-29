import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { SQL } from "drizzle-orm";
import { callerAddress } from "./ejeep-test-kit";

/**
 * Shared set-up for the release 2 c-trike trip DB tests (not a test file). It
 * needs TEST_DATABASE_URL (a disposable, migrated database) and REDIS_URL.
 *
 * The dispatch geo index in Redis is shared by every test file running at the
 * same time, so each file passes a `spot` more than 10 km (the match radius)
 * from the others'. Google is never called: `seedRoute` puts the road route in
 * the shared cache, and any Google or Expo request is answered here. Each file
 * calls from its own address (`callerAddress`): the API-wide limit counts by it.
 */
export const tripTestSkip = !process.env.TEST_DATABASE_URL
  ? "TEST_DATABASE_URL is not set"
  : !process.env.REDIS_URL
    ? "REDIS_URL is not set"
    : false;

export type Account = { id: string; token: string };
export type DriverAccount = Account & { name: string; plate: string; color: string; vehicleId: string };
type LatLon = { lat: number; lon: number };
type Push = { to: string; title: string; body: string; data: Record<string, unknown>; [key: string]: unknown };

const GOOGLE_KEY = "GOOGLE_MAPS_SERVER_API_KEY";

export async function createTripKit(spot: LatLon) {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const { signAccessToken } = await import("./tokens");
  const redis = await import("./redis");
  const { markDriverAvailable } = await import("./driver-availability");
  const { default: app } = await import("../app");

  const run = randomUUID().slice(0, 8);
  const userIds: string[] = [];
  const vehicleIds: string[] = [];
  const pushes: Push[] = [];
  const dropoff = { lat: spot.lat + 0.01, lon: spot.lon };

  const savedKey = process.env[GOOGLE_KEY];
  process.env[GOOGLE_KEY] = "test";
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("googleapis.com")) return Promise.resolve(new Response("{}", { status: 500 }));
    if (url.includes("exp.host")) {
      const batch = JSON.parse(String(init?.body)) as Push[];
      if (Array.isArray(batch)) pushes.push(...batch);
      return Promise.resolve(Response.json({ data: [] }));
    }
    return realFetch(input, init);
  }) as typeof fetch;

  app.set("trust proxy", 1);
  const server: Server = app.listen(0);
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  const rows = async <T = any>(query: SQL): Promise<T[]> => (await db.execute(query)).rows as T[];

  // Counted at once, so that accounts made at the same moment have addresses of their own.
  let emails = 0;
  const createUser = async (role: string, fullName = `Rider ${run}`): Promise<Account> => {
    const email = `trip-kit-${run}-${emails++}@example.test`;
    const [user] = await rows<{ id: string }>(
      sql`insert into users (email, role, full_name) values (${email}, ${role}, ${fullName}) returning id`,
    );
    userIds.push(user!.id);
    return { id: user!.id, token: await signAccessToken({ sub: user!.id, email, role }) };
  };

  /** An approved, subscribed, on-shift c-trike at `at` with its own vehicle; not in the geo index. */
  const createDriver = async (at: LatLon = spot): Promise<DriverAccount> => {
    const n = userIds.length;
    const name = `Driver${run}${n} Santos`;
    const plate = `PL${n}-${run}`;
    const color = `Teal${n}${run}`;
    const driver = await createUser("driver", name);
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, is_on_shift, is_available,
                                   plate_number, vehicle_color, current_lat, current_lon, last_location_at)
      values (${driver.id}, 'c-trike', 'ctrike', 'approved', true, false, ${plate}, ${color}, ${at.lat}, ${at.lon}, now())`);
    await db.execute(sql`
      insert into subscriptions (user_id, status, starts_at, expires_at)
      values (${driver.id}, 'active', now() - interval '1 day', now() + interval '30 days')`);
    const [vehicle] = await rows<{ id: string }>(
      sql`insert into fleet_vehicles (plate_number, vehicle_type) values (${plate}, 'c-trike') returning id`,
    );
    vehicleIds.push(vehicle!.id);
    await db.execute(sql`insert into vehicle_driver_assignments (vehicle_id, driver_id) values (${vehicle!.id}, ${driver.id})`);
    return { ...driver, name, plate, color, vehicleId: vehicle!.id };
  };

  /** Puts the driver in the dispatch geo index, so the next booking near the spot is offered to them. */
  const goOnline = (driver: Account) => markDriverAvailable(driver.id);

  const registerPhone = async (user: Account) => {
    const token = `ExponentPushToken[${user.id}]`;
    await db.execute(
      sql`insert into device_push_tokens (user_id, token, platform, app) values (${user.id}, ${token}, 'android', 'passenger')`,
    );
    return token;
  };

  /** A trip in `status` for a fresh passenger. The old PIN is set, as on a ride booked before release 2. */
  const createTrip = async (status: string, driver: DriverAccount | null, passenger?: Account) => {
    const rider = passenger ?? (await createUser("passenger"));
    const accepted = ["accepted", "arrived", "in_progress"].includes(status);
    const [row] = await rows<{ id: number }>(sql`
      insert into trips (passenger_id, driver_id, vehicle_id, vehicle_class, pickup_lat, pickup_lon, dropoff_lat, dropoff_lon,
                         status, pickup_code, distance_km, fare_amount, matched_at, offer_expires_at, accepted_at, arrived_at, started_at)
      values (${rider.id}, ${driver?.id ?? null}, ${driver?.vehicleId ?? null}, ${driver ? "ctrike" : null},
              ${spot.lat}, ${spot.lon}, ${dropoff.lat}, ${dropoff.lon}, ${status}, '4821', 2, 60,
              ${driver ? sql`now()` : null},
              ${status === "matched" ? sql`now() + interval '30 seconds'` : null},
              ${accepted ? sql`now()` : null},
              ${["arrived", "in_progress"].includes(status) ? sql`now()` : null},
              ${status === "in_progress" ? sql`now() - interval '1 hour'` : null})
      returning id`);
    return { id: row!.id, passenger: rider };
  };

  /** The raw answer, as an installed app receives it; `json` is null when it is not JSON. */
  const call = async (method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await realFetch(`${baseUrl}${path}`, {
      method,
      headers: { ...callerAddress, authorization: `Bearer ${token}`, ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      // The plain-text answers (the ordinary rate limiter) have no JSON.
    }
    return { status: res.status, text, json };
  };

  /** Makes POST /trips and fare-estimate find a road route of `distanceKm` without Google. */
  const seedRoute = async (pickup: LatLon, to: LatLon, distanceKm: number) => {
    const key = `google:route:${[pickup, to].map((p) => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join("|")}`;
    const route = { distanceKm, durationSeconds: 300, encodedPolyline: null, source: "google_routes" };
    await redis.getRedis().set(key, JSON.stringify(route), "EX", 600);
  };

  const bookingBody = (extra: Record<string, unknown> = {}) => ({
    pickupLat: spot.lat,
    pickupLon: spot.lon,
    dropoffLat: dropoff.lat,
    dropoffLon: dropoff.lon,
    clientRequestId: `kit-${randomUUID()}`,
    ...extra,
  });

  const waitFor = async <T>(read: () => T | undefined | Promise<T | undefined>, what: string, timeoutMs = 5_000): Promise<T> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await read();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };

  const close = async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    globalThis.fetch = realFetch;
    if (savedKey === undefined) delete process.env[GOOGLE_KEY];
    else process.env[GOOGLE_KEY] = savedKey;
    // A Redis error must not stop the SQL cleanup: a left-over online c-trike would spoil later runs.
    for (const id of userIds) await redis.removeDriverGeo(id).catch(() => undefined);
    if (userIds.length === 0) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    const tripIds = sql`select id from trips where passenger_id in (${ids}) or driver_id in (${ids})`;
    await db.execute(sql`delete from incident_reports where trip_id in (${tripIds}) or reporter_id in (${ids})`);
    await db.execute(sql`delete from trip_offer_attempts where trip_id in (${tripIds}) or driver_id in (${ids})`);
    await db.execute(sql`delete from trips where passenger_id in (${ids}) or driver_id in (${ids})`);
    await db.execute(sql`delete from trike_terminal_queue where driver_id in (${ids})`);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from subscriptions where user_id in (${ids})`);
    await db.execute(sql`delete from driver_profiles where user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
    if (vehicleIds.length > 0) {
      await db.execute(sql`delete from fleet_vehicles where id in (${sql.join(vehicleIds.map((id) => sql`${id}`), sql`, `)})`);
    }
  };

  return {
    db, sql, redis, rows, spot, dropoff, baseUrl, pushes, realFetch,
    createUser, createDriver, goOnline, registerPhone, createTrip, call, seedRoute, bookingBody, waitFor, close,
  };
}

export type TripKit = Awaited<ReturnType<typeof createTripKit>>;
