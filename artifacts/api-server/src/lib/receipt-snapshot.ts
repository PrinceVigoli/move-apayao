import { eq } from "drizzle-orm";
import { driverProfilesTable, usersTable, type db } from "@workspace/db";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Part 20: the driver's name and plate right now, read inside the completion
 * transaction and stored on the trip, so its receipt never changes if the
 * driver is renamed or changes vehicle afterwards.
 */
export async function driverReceiptSnapshot(
  tx: Tx,
  driverId: string | null | undefined,
): Promise<{ driverNameSnapshot: string | null; plateSnapshot: string | null }> {
  if (!driverId) return { driverNameSnapshot: null, plateSnapshot: null };
  const [row] = await tx
    .select({ name: usersTable.fullName, plate: driverProfilesTable.plateNumber })
    .from(usersTable)
    .leftJoin(driverProfilesTable, eq(driverProfilesTable.userId, usersTable.id))
    .where(eq(usersTable.id, driverId));
  return { driverNameSnapshot: row?.name ?? null, plateSnapshot: row?.plate ?? null };
}
