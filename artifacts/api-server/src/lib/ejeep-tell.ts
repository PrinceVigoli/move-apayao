import { eq, inArray } from "drizzle-orm";
import { db, devicePushTokensTable, driverProfilesTable, loopVehiclesTable, usersTable } from "@workspace/db";
import type { Party } from "./ejeep-people";
import type { Message } from "./ejeep-words";
import { placeLabel, type FixedRun } from "./fixed-loop";
import type { Outbox } from "./push-queue";

/**
 * Who learns that the office changed an e-jeep trip: the passengers on their
 * phone, the driver too, and the office reads whom no message reaches.
 */

type Reader = Pick<typeof db, "select" | "selectDistinct">;

/** Until this long after the departure somebody may still stand at the stop. */
export const WAITING_MS = 60 * 60_000;
export const waitsUntil = (run: Pick<FixedRun, "departureAt">) => new Date(run.departureAt.getTime() + WAITING_MS);

/**
 * The last moment at which a message about this trip still helps. People wait
 * from its time on, from their booking when that came later (a trip that people
 * are getting on can be booked at any hour), or from the moment when they read
 * that it runs after all. On the road they wait longer, and they can book until
 * it ends. Without a booking it is about the driver.
 */
export function helpsUntil(run: Pick<FixedRun, "status" | "departureAt" | "startedAt" | "restoredAt">, booking?: { createdAt: Date }): Date {
  const hasLeft = run.startedAt !== null || run.status === "on_route" || run.status === "completed";
  const since = [run.startedAt ?? run.departureAt, run.restoredAt, booking?.createdAt].map((at) => at?.getTime() ?? 0);
  return new Date(Math.max(...since) + (hasLeft ? 2 : 1) * WAITING_MS);
}
const MIN_TTL_S = 10 * 60;

/** One booking whose passenger must know something. */
export interface Rider {
  run: FixedRun;
  booking: Pick<Party, "id" | "pickupIndex" | "dropoffIndex" | "pickupKind" | "dropoffKind"> & { passengerId: string };
  /** How many people this change concerns; 0 for somebody who only learns about it. */
  people: number;
  message: Message;
  /** "ticket": a tap opens the ticket. "home": there is nothing left to see on it. */
  opens: "ticket" | "home";
  /** After this moment the message helps nobody. */
  until: Date;
}

export interface PersonToCall { runId: number; direction: FixedRun["direction"]; departureAt: string; name: string | null; phone: string | null; people: number; stop: string }
export interface DriverToCall { name: string | null; phone: string | null; onDuty: boolean; told: boolean }
export interface Told { people: number; told: number; tooLate: number; toCall: PersonToCall[]; driver: DriverToCall | null }
export const NOBODY_TOLD: Told = { people: 0, told: 0, tooLate: 0, toCall: [], driver: null };

async function withPhone(reader: Reader, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await reader.selectDistinct({ userId: devicePushTokensTable.userId }).from(devicePushTokensTable)
    .where(inArray(devicePushTokensTable.userId, [...new Set(userIds)]));
  return new Set(rows.map(({ userId }) => userId));
}

/** Whom no message reaches: name and number, for a call. */
export async function peopleToCall(
  reader: Reader, riders: readonly Pick<Rider, "run" | "booking" | "people">[], phones?: ReadonlySet<string>,
): Promise<PersonToCall[]> {
  const reached = phones ?? await withPhone(reader, riders.map(({ booking }) => booking.passengerId));
  const unreached = riders.filter(({ booking, people }) => people > 0 && !reached.has(booking.passengerId));
  if (unreached.length === 0) return [];
  const accounts = await reader.select({ id: usersTable.id, name: usersTable.fullName, phone: usersTable.phone }).from(usersTable)
    .where(inArray(usersTable.id, unreached.map(({ booking }) => booking.passengerId)));
  return unreached.map(({ run, booking, people }) => {
    const account = accounts.find(({ id }) => id === booking.passengerId);
    return {
      runId: run.id, direction: run.direction, departureAt: run.departureAt.toISOString(),
      name: account?.name ?? null, phone: account?.phone ?? null, people, stop: placeLabel(run.stops, booking, "pickup"),
    };
  });
}

/** `isNew` false: the same request came a second time. The numbers are the same, nobody is told again. */
export async function tellRiders(
  reader: Reader, outbox: Outbox, riders: readonly Rider[], now: Date, isNew: (rider: Rider) => boolean = () => true,
): Promise<Omit<Told, "driver">> {
  const phones = await withPhone(reader, riders.map(({ booking }) => booking.passengerId));
  const inTime = riders.filter(({ until }) => until > now);
  const reached = inTime.filter(({ booking }) => phones.has(booking.passengerId));
  for (const { run, booking, message, opens, until } of reached.filter(isNew)) {
    outbox.add(booking.passengerId, {
      ...message, channelId: "rides", ttl: Math.max(MIN_TTL_S, Math.round((until.getTime() - now.getTime()) / 1000)),
      data: opens === "ticket"
        ? { type: "fixed_loop_cancelled", runId: run.id, reservationId: booking.id }
        : { type: "fixed_loop_restored", runId: run.id },
    });
  }
  const sum = (list: readonly Rider[]) => list.reduce((total, { people }) => total + people, 0);
  return { people: sum(riders), told: sum(reached), tooLate: sum(riders) - sum(inTime), toCall: await peopleToCall(reader, inTime, phones) };
}

/**
 * A driver as the office must know them after a change, and one message for one
 * press. The message never holds the number of a trip: the installed app would
 * open a c-trike trip. `message` null: the same request came a second time.
 */
export async function tellDriver(reader: Reader, outbox: Outbox, driverId: string, message: Message | null): Promise<DriverToCall> {
  const [row] = await reader.select({ name: usersTable.fullName, phone: usersTable.phone, onDuty: driverProfilesTable.isOnShift }).from(usersTable)
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id)).where(eq(usersTable.id, driverId));
  const told = (await withPhone(reader, [driverId])).has(driverId);
  if (told && message) outbox.add(driverId, { ...message, channelId: "rides", data: { type: "ejeep_office" } });
  return { name: row?.name ?? null, phone: row?.phone ?? null, onDuty: row?.onDuty ?? false, told };
}

/** The driver of this vehicle now. */
export async function driverOf(reader: Reader, vehicleId: number): Promise<string> {
  const [row] = await reader.select({ driverId: loopVehiclesTable.driverId }).from(loopVehiclesTable).where(eq(loopVehiclesTable.id, vehicleId));
  return row!.driverId;
}
