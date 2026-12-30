import { and, eq, inArray, isNull, min, ne, sql } from "drizzle-orm";
import {
  accountDeletionRequestsTable,
  appFeedbackTable,
  db,
  driverProfilesTable,
  emergencyPhonesTable,
  incidentReportsTable,
  officePhonesTable,
  trackerAlertsTable,
  usersTable,
} from "@workspace/db";
import { driverScopeCondition, type AdminScope } from "./admin-scope";
import { DELETION_OPEN } from "./waits";

/**
 * The counts behind GET /admin/waits: how many of a kind wait, and since when
 * the first one waits. The rides are counted in rides-not-ended-db.ts. Only
 * numbers and dates are read, nothing about a person.
 */
const count = sql<number>`count(*)::int`;
const fromPeople = {
  fromPassengers: sql<number>`count(*) filter (where ${usersTable.role} = 'passenger')::int`,
  fromDrivers: sql<number>`count(*) filter (where ${usersTable.role} <> 'passenger')::int`,
};

/** Reports that nobody has read. SOS are no reports: they have a list of their own. */
export async function countOpenReports() {
  const [row] = await db
    .select({ count, oldestAt: min(incidentReportsTable.createdAt), ...fromPeople })
    .from(incidentReportsTable)
    .innerJoin(usersTable, eq(usersTable.id, incidentReportsTable.reporterId))
    .where(and(ne(incidentReportsTable.type, "sos"), eq(incidentReportsTable.status, "open")));
  return row!;
}

/** Drivers who wait for a yes or a no, in the scope of the admin; also with an account that is switched off, as on their page. */
export async function countApplications(scope: AdminScope) {
  const [row] = await db
    .select({ count, oldestAt: min(driverProfilesTable.createdAt) })
    .from(driverProfilesTable)
    .where(and(eq(driverProfilesTable.approvalStatus, "pending"), driverScopeCondition(scope, driverProfilesTable.municipality)));
  return row!;
}

/** Accounts that people want deleted. */
export async function countDeletions() {
  const [row] = await db
    .select({ count, oldestAt: min(accountDeletionRequestsTable.requestedAt) })
    .from(accountDeletionRequestsTable)
    .where(inArray(accountDeletionRequestsTable.status, [...DELETION_OPEN]));
  return row!;
}

/** Messages about the app that nobody has read. */
export async function countOpenFeedback() {
  const [row] = await db
    .select({ count, oldestAt: min(appFeedbackTable.createdAt), ...fromPeople })
    .from(appFeedbackTable)
    .innerJoin(usersTable, eq(usersTable.id, appFeedbackTable.reporterId))
    .where(eq(appFeedbackTable.status, "open"));
  return row!;
}

/** Tracker alerts that are still true and that nobody has taken note of: `unacknowledgedOpenCount` of GET /admin/tracker-alerts. */
export async function countTrackerAlerts() {
  const [row] = await db
    .select({ count, oldestAt: min(trackerAlertsTable.startedAt) })
    .from(trackerAlertsTable)
    .where(and(isNull(trackerAlertsTable.endedAt), isNull(trackerAlertsTable.acknowledgedAt)));
  return row!;
}

export async function savedOfficePhones() {
  return db.select({ area: officePhonesTable.area, phone: officePhonesTable.phone }).from(officePhonesTable);
}

export async function savedEmergencyPhones() {
  return db
    .select({ area: emergencyPhonesTable.area, kind: emergencyPhonesTable.kind, phone: emergencyPhonesTable.phone })
    .from(emergencyPhonesTable);
}
