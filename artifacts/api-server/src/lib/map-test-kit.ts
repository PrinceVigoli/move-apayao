import { randomUUID } from "node:crypto";
import { get, type IncomingHttpHeaders } from "node:http";
import { callerAddress, type Account, type Ejeep } from "./ejeep-test-kit";
import { builtLine } from "./road-line";

/** Shared set-up for the map DB tests (not a test file): e-trike routes beside the kit's e-jeep, and plain HTTP requests. */

export type RawAnswer = { status: number; headers: IncomingHttpHeaders; body: string };

/** Like a phone. (Node's fetch adds "Cache-Control: no-cache" to If-None-Match, which asks for a full answer.) */
export const rawGet = (url: string, user: Account | null, headers: Record<string, string> = {}) =>
  new Promise<RawAnswer>((resolve, reject) => {
    get(url, { headers: { ...callerAddress, ...(user && { authorization: `Bearer ${user.token}` }), ...headers } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (part: string) => { body += part; });
      res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body }));
    }).on("error", reject);
  });

/** Market, School and Plaza on a road that goes round a block; every stop is about 1.1 km from the next. */
const [MARKET, SCHOOL, PLAZA] = [{ lat: 17.1, lon: 121.6 }, { lat: 17.11, lon: 121.6 }, { lat: 17.11, lon: 121.61 }];
export const ETRIKE_STOPS = [
  { name: "Market", ...MARKET, isEnd: true }, { name: "School", ...SCHOOL, isEnd: false }, { name: "Plaza", ...PLAZA, isEnd: true },
];
export const ETRIKE_ROAD = builtLine([MARKET, SCHOOL, PLAZA, { lat: 17.1, lon: 121.61 }, MARKET])!.polyline;

type RouteOptions = { polyline?: string | null; source?: string | null; active?: boolean };

export function mapEtrikes({ db, sql, rows, createUser }: Ejeep) {
  const mark = randomUUID().slice(0, 8);
  const routeIds: number[] = [];
  const driverIds: string[] = [];

  /** An e-trike route with the three stops and one retired stop. */
  const route = async (name: string, { polyline = ETRIKE_ROAD, source = "google_routes", active = true }: RouteOptions = {}) => {
    const fullName = `${name} ${mark}`;
    const [row] = await rows<{ id: number }>(sql`
      insert into loop_routes (name, service, is_active, base_fare, municipality, stops_version, route_polyline, distance_source)
      values (${fullName}, 'etrike', ${active}, 15, 'Luna', 7, ${polyline}, ${source}) returning id`);
    const id = row!.id;
    routeIds.push(id);
    const stopIds: number[] = [];
    for (const [i, stop] of ETRIKE_STOPS.entries()) {
      const [saved] = await rows<{ id: number }>(sql`
        insert into loop_stops (route_id, name, sequence, lat, lon, is_end, leg_seconds_to_next, leg_meters_to_next)
        values (${id}, ${stop.name}, ${i + 1}, ${stop.lat}, ${stop.lon}, ${stop.isEnd}, 180, 1100) returning id`);
      stopIds.push(saved!.id);
    }
    await db.execute(sql`insert into loop_stops (route_id, name, sequence, lat, lon, is_active) values (${id}, 'Old stop', 2, 17.2, 121.7, false)`);
    return { id, name: fullName, stopIds };
  };

  /** An e-trike driver of the route, on shift, whose phone reported this place. */
  const driver = async (routeId: number, plate: string, { at = MARKET, secondsAgo = 0, onShift = true } = {}) => {
    const user = await createUser("driver");
    driverIds.push(user.id);
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, municipality, license_number, plate_number,
                                   is_on_shift, current_lat, current_lon, last_location_at)
      values (${user.id}, 'e-trike', 'etrike', 'approved', 'Luna', 'LIC', ${plate}, ${onShift}, ${at.lat}, ${at.lon},
              ${new Date(Date.now() - secondsAgo * 1000).toISOString()})`);
    const [vehicle] = await rows<{ id: number }>(sql`insert into loop_vehicles (route_id, driver_id) values (${routeId}, ${user.id}) returning id`);
    return { ...user, vehicleId: vehicle!.id };
  };

  /** Before the kit's own clean-up, which removes the accounts. */
  const cleanup = async () => {
    for (const id of driverIds) {
      await db.execute(sql`delete from loop_vehicles where driver_id = ${id}`);
      await db.execute(sql`delete from driver_profiles where user_id = ${id}`);
    }
    for (const id of routeIds) {
      await db.execute(sql`delete from loop_stops where route_id = ${id}`);
      await db.execute(sql`delete from loop_routes where id = ${id}`);
    }
  };
  return { route, driver, cleanup };
}

type CtrikeOptions = { secondsAgo?: number; totalTrips?: number };

export function mapCtrikes({ db, sql, createUser }: Ejeep) {
  const mark = randomUUID().slice(0, 6);
  const ids: string[] = [];

  /** A c-trike that can be booked now: approved, subscribed, on shift, free. */
  const driver = async (fullName: string, { secondsAgo = 0, totalTrips = 12 }: CtrikeOptions = {}) => {
    const { id } = await createUser("driver");
    ids.push(id);
    const plate = `CT-${mark}-${ids.length}`;
    const at = { lat: 17.15 + ids.length / 1000, lon: 121.95 };
    await db.execute(sql`update users set full_name = ${fullName} where id = ${id}`);
    await db.execute(sql`
      insert into driver_profiles (user_id, vehicle_type, service_class, approval_status, is_on_shift, is_available, plate_number,
                                   vehicle_color, rating, total_trips, current_lat, current_lon, last_location_at)
      values (${id}, 'c-trike', 'ctrike', 'approved', true, true, ${plate}, 'Red', 4.5, ${totalTrips}, ${at.lat}, ${at.lon},
              ${new Date(Date.now() - secondsAgo * 1000).toISOString()})`);
    await db.execute(sql`
      insert into subscriptions (user_id, status, starts_at, expires_at)
      values (${id}, 'active', now() - interval '1 day', now() + interval '30 days')`);
    return { id, plate, at };
  };

  /** Before the kit's own clean-up, which removes the accounts. */
  const cleanup = async () => {
    for (const id of ids) {
      for (const table of ["walk_up_trips", "trips"]) await db.execute(sql`delete from ${sql.identifier(table)} where driver_id = ${id}`);
      for (const table of ["subscriptions", "driver_profiles"]) await db.execute(sql`delete from ${sql.identifier(table)} where user_id = ${id}`);
    }
  };
  return { driver, cleanup };
}
