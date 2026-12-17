import { check, index, integer, pgTable, timestamp, uniqueIndex, uuid, text } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { tripsTable } from "./trips";

/**
 * Part 21: a passenger's live share link for a trike trip. Anyone holding the
 * link follows the ride on the public website page, with no account.
 *
 * - Only `token_hash` is stored: the SHA-256 (hex) of a 32-byte random token
 *   sent as base64url. The raw token exists only in the create response.
 * - One live link per trip (A10, rule 3): the partial unique index
 *   `trip_share_links_one_live`. A new create revokes the live link first,
 *   inside a transaction that locks the trip row.
 * - `expires_at` is the 6-hour cap (created_at + 6 h). The link also ends 30
 *   minutes after the trip ends; that is computed at read time from the trip
 *   row (shareExpiry in the API server), never written at trip end.
 * - `view_count` counts viewer-minutes, not views: it is bumped at most once a
 *   minute (`last_viewed_at`), so polling viewers never make a write hotspot.
 *
 * Account deletion (rule 23): the passenger's links, and every link on a trip
 * they rode or drove, are deleted. These rows are not evidence (the create and
 * revoke audit rows are), so both FKs cascade.
 */
export const tripShareLinksTable = pgTable(
  "trip_share_links",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => tripsTable.id, { onDelete: "cascade" }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    viewCount: integer("view_count").notNull().default(0),
    lastViewedAt: timestamp("last_viewed_at", { withTimezone: true }),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex("trip_share_links_token_hash_idx").on(table.tokenHash),
    oneLivePerTrip: uniqueIndex("trip_share_links_one_live")
      .on(table.tripId)
      .where(sql`${table.revokedAt} is null`),
    tripIdx: index("trip_share_links_trip_id_idx").on(table.tripId),
    createdByIdx: index("trip_share_links_created_by_idx").on(table.createdBy),
    tokenHashCheck: check("trip_share_links_token_hash_check", sql`${table.tokenHash} ~ '^[0-9a-f]{64}$'`),
    viewCountCheck: check("trip_share_links_view_count_check", sql`${table.viewCount} >= 0`),
    expiryCheck: check("trip_share_links_expiry_check", sql`${table.expiresAt} > ${table.createdAt}`),
  }),
);

export type TripShareLink = typeof tripShareLinksTable.$inferSelect;
