import {
  bigint,
  bigserial,
  check,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { usersTable } from "./users";
import { tripsTable } from "./trips";

/** Postgres `bytea`, read and written as a Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/** Longest side of a stored chat photo, in pixels. */
export const CHAT_PHOTO_MAX_SIDE = 2048;
/** Largest stored chat photo, after cleaning. */
export const CHAT_PHOTO_MAX_BYTES = 614_400;

/**
 * Part 26: one-to-one chat between a trike trip's passenger and its currently
 * assigned driver. E-jeep reservations have no chat.
 *
 * - `id` is the ordering key. Sends on one trip are serialised (per-trip lock
 *   in the API), so a trip's ids commit in ascending order.
 * - `driver_id` is the trip's driver at send time and scopes the conversation:
 *   after a rematch the new driver sees only rows with their own id.
 * - `(trip_id, sender_id, client_message_id)` makes a retried send idempotent.
 * - `created_at` is DB time (rule 9).
 *
 * Account deletion turns the user's own rows into `kind = 'deleted'` (body,
 * code and position nulled, sender_id null) and keeps the other party's. The
 * retention sweeper deletes a trip's rows 90 days after the trip ended,
 * unless the trip has an open incident.
 *
 * While the trip has an open incident (a chat_report, say) the deleted user's
 * rows are kept as evidence instead and only marked: `erase_pending_at` is the
 * deletion time. Participants see them as deleted at once; staff still see the
 * content. They are blanked when the trip's last open incident is resolved,
 * or by the daily retention run once none is open, whichever comes first.
 */
export const tripMessagesTable = pgTable(
  "trip_messages",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    tripId: integer("trip_id")
      .notNull()
      .references(() => tripsTable.id, { onDelete: "cascade" }),
    driverId: uuid("driver_id")
      .notNull()
      .references(() => usersTable.id),
    senderId: uuid("sender_id").references(() => usersTable.id, { onDelete: "set null" }),
    senderRole: text("sender_role").notNull(),
    kind: text("kind").notNull(),
    body: text("body"),
    quickReplyCode: text("quick_reply_code"),
    lat: doublePrecision("lat"),
    lon: doublePrecision("lon"),
    // Release 2: set when the message is a photo. The kind stays 'text' with a
    // body that old apps can show; the picture is in trip_message_photos.
    photoWidth: integer("photo_width"),
    photoHeight: integer("photo_height"),
    clientMessageId: uuid("client_message_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** Sender's account deleted while the trip had an open incident: blank later. */
    erasePendingAt: timestamp("erase_pending_at", { withTimezone: true }),
  },
  (table) => ({
    clientMessageUnique: uniqueIndex("trip_messages_client_message_idx").on(
      table.tripId,
      table.senderId,
      table.clientMessageId,
    ),
    tripIdIdx: index("trip_messages_trip_id_idx").on(table.tripId, table.id),
    createdIdx: index("trip_messages_created_at_idx").on(table.createdAt),
    senderIdx: index("trip_messages_sender_id_idx").on(table.senderId),
    erasePendingIdx: index("trip_messages_erase_pending_idx")
      .on(table.tripId)
      .where(sql`${table.erasePendingAt} is not null`),
    erasePendingCheck: check(
      "trip_messages_erase_pending_check",
      sql`${table.erasePendingAt} is null or ${table.kind} <> 'deleted'`,
    ),
    photoSizeCheck: check(
      "trip_messages_photo_size_check",
      sql`(${table.photoWidth} is null and ${table.photoHeight} is null) or (${table.photoWidth} is not null and ${table.photoHeight} is not null and ${table.photoWidth} between 1 and ${sql.raw(String(CHAT_PHOTO_MAX_SIDE))} and ${table.photoHeight} between 1 and ${sql.raw(String(CHAT_PHOTO_MAX_SIDE))})`,
    ),
    senderRoleCheck: check("trip_messages_sender_role_check", sql`${table.senderRole} in ('passenger', 'driver')`),
    kindCheck: check(
      "trip_messages_kind_check",
      sql`${table.kind} in ('text', 'quick_reply', 'location', 'deleted')`,
    ),
    textCheck: check(
      "trip_messages_text_check",
      sql`${table.kind} <> 'text' or (${table.body} is not null and char_length(${table.body}) between 1 and 500 and ${table.quickReplyCode} is null and ${table.lat} is null and ${table.lon} is null)`,
    ),
    quickReplyCheck: check(
      "trip_messages_quick_reply_check",
      sql`${table.kind} <> 'quick_reply' or (${table.quickReplyCode} is not null and ${table.quickReplyCode} in ('on_my_way', 'arrived', 'running_late', 'wait_at_road', 'cant_find_you', 'coming_out', 'at_pickup', 'wait_2_min', 'where_are_you') and ${table.body} is not null and char_length(${table.body}) between 1 and 500 and ${table.lat} is null and ${table.lon} is null)`,
    ),
    locationCheck: check(
      "trip_messages_location_check",
      sql`${table.kind} <> 'location' or (${table.lat} is not null and ${table.lon} is not null and ${table.lat} between 17.5 and 18.7 and ${table.lon} between 120.7 and 121.8 and ${table.body} is null and ${table.quickReplyCode} is null)`,
    ),
    deletedCheck: check(
      "trip_messages_deleted_check",
      sql`${table.kind} <> 'deleted' or (${table.body} is null and ${table.quickReplyCode} is null and ${table.lat} is null and ${table.lon} is null)`,
    ),
  }),
);

/**
 * The picture of a photo message, apart from it so that reading a chat never
 * loads the bytes. Goes with its message (account deletion, 90-day retention).
 */
export const tripMessagePhotosTable = pgTable(
  "trip_message_photos",
  {
    messageId: bigint("message_id", { mode: "number" })
      .primaryKey()
      .references(() => tripMessagesTable.id, { onDelete: "cascade" }),
    mimeType: text("mime_type").notNull(),
    bytes: bytea("bytes").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    mimeTypeCheck: check("trip_message_photos_mime_type_check", sql`${table.mimeType} = 'image/jpeg'`),
    bytesCheck: check(
      "trip_message_photos_bytes_check",
      sql`octet_length(${table.bytes}) between 1 and ${sql.raw(String(CHAT_PHOTO_MAX_BYTES))}`,
    ),
  }),
);

/**
 * Each participant's read cursor. Updates are monotonic: the API writes
 * `GREATEST(existing, new)`, never lower. Deleted with the account, and by the
 * retention sweeper with the trip's messages.
 */
export const tripChatReadsTable = pgTable(
  "trip_chat_reads",
  {
    tripId: integer("trip_id")
      .notNull()
      .references(() => tripsTable.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => usersTable.id, { onDelete: "cascade" }),
    lastReadMessageId: bigint("last_read_message_id", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.tripId, table.userId] }),
    userIdx: index("trip_chat_reads_user_id_idx").on(table.userId),
    nonNegative: check("trip_chat_reads_last_read_check", sql`${table.lastReadMessageId} >= 0`),
  }),
);

/**
 * Daily jobs record the Manila date of their last completed run (rule 8), so
 * every instance's hourly timer does the work at most once a day.
 */
export const sweeperRunsTable = pgTable("sweeper_runs", {
  name: text("name").primaryKey(),
  lastRunOn: date("last_run_on").notNull(),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }).notNull().defaultNow(),
});

export type TripMessage = typeof tripMessagesTable.$inferSelect;
export type TripMessagePhoto = typeof tripMessagePhotosTable.$inferSelect;
export type TripChatRead = typeof tripChatReadsTable.$inferSelect;
