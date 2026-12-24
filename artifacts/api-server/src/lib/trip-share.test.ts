import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  PUBLIC_SHARE_STATUS_TEXT,
  SHARE_AFTER_END_MS,
  SHARE_ENDED_BODY,
  SHARE_LINK_TTL_MS,
  canShareTrip,
  hashShareToken,
  isPublicTripSharePath,
  isShareLinkLive,
  isShareTokenFormat,
  newShareToken,
  parsePublicSiteOrigin,
  publicShareRateKey,
  publicTripView,
  redactLogPath,
  shareExpiry,
  shareUrl,
  type ShareTrip,
} from "./trip-share";
import { TRIP_STATUSES } from "./trip-status";

const T0 = new Date("2026-12-15T02:00:00.000Z");
const min = (n: number) => n * 60_000;
const at = (ms: number) => new Date(T0.getTime() + ms);

function trip(overrides: Partial<ShareTrip> = {}): ShareTrip {
  return {
    status: "accepted",
    pickupLat: 18.2,
    pickupLon: 121.1,
    pickupAddress: "Luna Public Market",
    dropoffLat: 18.3,
    dropoffLon: 121.2,
    dropoffAddress: "Pudtol Town Hall",
    vehicleClass: "etrike",
    createdAt: T0,
    matchedAt: at(min(1)),
    acceptedAt: at(min(2)),
    arrivedAt: null,
    startedAt: null,
    completedAt: null,
    cancelledAt: null,
    ...overrides,
  };
}

// ---- shareExpiry (A10) ------------------------------------------------------

test("shareExpiry: a live trip runs to the 6-hour cap from creation", () => {
  assert.equal(SHARE_LINK_TTL_MS, 6 * 60 * 60_000);
  assert.equal(SHARE_AFTER_END_MS, 30 * 60_000);
  const created = at(min(5));
  for (const status of ["accepted", "arrived", "in_progress"] as const) {
    assert.equal(shareExpiry(trip({ status }), created).getTime(), created.getTime() + SHARE_LINK_TTL_MS, status);
  }
});

test("shareExpiry: 30 minutes after a completed trip", () => {
  const created = at(min(5));
  const completedAt = at(min(40));
  const expiry = shareExpiry(trip({ status: "completed", completedAt }), created);
  assert.equal(expiry.getTime(), completedAt.getTime() + min(30));
});

test("shareExpiry: 30 minutes after a cancel, even one before the driver accepted", () => {
  const created = at(min(5));
  const cancelledAt = at(min(6));
  const expiry = shareExpiry(trip({ status: "cancelled", acceptedAt: null, cancelledAt }), created);
  assert.equal(expiry.getTime(), cancelledAt.getTime() + min(30));
});

test("shareExpiry: the 6-hour cap wins over a late trip end", () => {
  const created = at(0);
  const completedAt = at(min(6 * 60 - 10)); // ends 5 h 50 min in; +30 min would pass the cap
  const expiry = shareExpiry(trip({ status: "completed", completedAt }), created);
  assert.equal(expiry.getTime(), created.getTime() + SHARE_LINK_TTL_MS);
});

test("shareExpiry: a finished trip with no end time has already ended (fail closed)", () => {
  const created = at(min(5));
  assert.equal(shareExpiry(trip({ status: "completed", completedAt: null }), created).getTime(), created.getTime());
  assert.equal(shareExpiry(trip({ status: "cancelled", cancelledAt: null }), created).getTime(), created.getTime());
});

test("shareExpiry: an end time on a trip still live is ignored (only the trip row's status ends it)", () => {
  const created = at(min(5));
  // A stale cancelledAt from an earlier rematch must not end a live ride.
  const expiry = shareExpiry(trip({ status: "in_progress", cancelledAt: at(min(10)) }), created);
  assert.equal(expiry.getTime(), created.getTime() + SHARE_LINK_TTL_MS);
});

test("isShareLinkLive: revoked or past expiry is dead; the boundary instant is dead", () => {
  const created = at(0);
  const live = { createdAt: created, revokedAt: null };
  assert.equal(isShareLinkLive(live, trip(), at(min(10))), true);
  assert.equal(isShareLinkLive({ ...live, revokedAt: at(min(9)) }, trip(), at(min(10))), false);
  assert.equal(isShareLinkLive(live, trip(), at(SHARE_LINK_TTL_MS)), false);
  assert.equal(isShareLinkLive(live, trip(), at(SHARE_LINK_TTL_MS - 1)), true);
  const done = trip({ status: "completed", completedAt: at(min(20)) });
  assert.equal(isShareLinkLive(live, done, at(min(49))), true);
  assert.equal(isShareLinkLive(live, done, at(min(50))), false);
});

// ---- who may share (C1) ------------------------------------------------------

test("canShareTrip: only accepted, arrived and in_progress (C1 overrides Part 21 'matched')", () => {
  const allowed = TRIP_STATUSES.filter((s) => canShareTrip(s));
  assert.deepEqual(allowed, ["accepted", "arrived", "in_progress"]);
  assert.equal(canShareTrip("bogus"), false);
});

// ---- tokens ------------------------------------------------------------------

test("newShareToken: 32 random bytes as base64url; only the SHA-256 hex is for storage", () => {
  const a = newShareToken();
  const b = newShareToken();
  assert.match(a.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(Buffer.from(a.token, "base64url").length, 32);
  assert.notEqual(a.token, b.token);
  assert.equal(a.tokenHash, createHash("sha256").update(a.token).digest("hex"));
  assert.match(a.tokenHash, /^[0-9a-f]{64}$/);
  assert.equal(hashShareToken(a.token), a.tokenHash, "lookup hashes the same way");
  assert.notEqual(a.tokenHash, a.token);
});

test("isShareTokenFormat: exactly 43 base64url characters, nothing else", () => {
  assert.equal(isShareTokenFormat(newShareToken().token), true);
  for (const bad of ["", "short", "a".repeat(42), "a".repeat(44), `${"a".repeat(42)}=`, `${"a".repeat(42)}/`, `${"a".repeat(42)}+`, null, undefined, 42, ["a".repeat(43)]]) {
    assert.equal(isShareTokenFormat(bad), false, JSON.stringify(bad));
  }
});

test("publicShareRateKey: per IP and token, and the raw token never reaches the limiter store", () => {
  const { token } = newShareToken();
  const key = publicShareRateKey("203.0.113.9", token);
  assert.ok(key.startsWith("203.0.113.9:"));
  assert.ok(!key.includes(token));
  assert.equal(key, publicShareRateKey("203.0.113.9", token));
  assert.notEqual(key, publicShareRateKey("203.0.113.10", token));
  assert.notEqual(key, publicShareRateKey("203.0.113.9", newShareToken().token));
  assert.ok(publicShareRateKey(undefined, token).startsWith("unknown:"));
});

// ---- URL and origin ------------------------------------------------------------

test("parsePublicSiteOrigin: an http(s) origin only, trailing slash dropped; anything else is unset", () => {
  assert.equal(parsePublicSiteOrigin("https://moveapayao.example"), "https://moveapayao.example");
  assert.equal(parsePublicSiteOrigin(" https://moveapayao.example/ "), "https://moveapayao.example");
  assert.equal(parsePublicSiteOrigin("http://localhost:5173"), "http://localhost:5173");
  for (const bad of [undefined, "", "  ", "moveapayao.example", "https://moveapayao.example/t", "https://moveapayao.example?x=1", "ftp://moveapayao.example", "https://user:pw@moveapayao.example"]) {
    assert.equal(parsePublicSiteOrigin(bad), null, String(bad));
  }
});

test("shareUrl: <origin>/t/<token>", () => {
  const { token } = newShareToken();
  assert.equal(shareUrl("https://moveapayao.example", token), `https://moveapayao.example/t/${token}`);
});

test("redactLogPath: the share token never reaches a log line (review I1)", () => {
  const { token } = newShareToken();
  const cases: Array<[string, string]> = [
    [`/api/public/trip-share/${token}`, "/api/public/trip-share/:token"],
    [`/api/public/trip-share/${token}?x=1&t=${token}`, "/api/public/trip-share/:token"],
    [`/api/public/trip-share/${token}/`, "/api/public/trip-share/:token/"],
    [`/api/Public/Trip-Share/${token}`, "/api/Public/Trip-Share/:token"],
    [`/public/trip-share/${token}#frag`, "/public/trip-share/:token"],
    ["/api/public/trip-share/not-a-real-token", "/api/public/trip-share/:token"],
    ["/api/public/trip-share/", "/api/public/trip-share/:token"],
    ["/api/trips/12/share?a=b", "/api/trips/12/share"],
    ["/api/auth/login", "/api/auth/login"],
  ];
  for (const [input, expected] of cases) {
    const out = redactLogPath(input)!;
    assert.equal(out, expected, input);
    assert.ok(!out.includes(token), input);
  }
  assert.equal(redactLogPath(undefined), undefined);
});

test("app.ts logs request URLs and error paths only through redactLogPath (review I1)", () => {
  const src = readFileSync(new URL("../app.ts", import.meta.url), "utf8");
  assert.match(src, /url: redactLogPath\(req\.url\)/);
  assert.match(src, /path: redactLogPath\(req\.originalUrl\)/);
  assert.doesNotMatch(src, /path: req\.path/);
  assert.doesNotMatch(src, /url: req\.url/);
});

test("isPublicTripSharePath: only the public read uses the website CORS policy", () => {
  assert.equal(isPublicTripSharePath(`/api/public/trip-share/${newShareToken().token}`), true);
  for (const path of ["/api/trips/1/share", "/api/public/trip-share", "/api/public/other", "/public/trip-share/x", "/api/auth/login"]) {
    assert.equal(isPublicTripSharePath(path), false, path);
  }
});

// ---- publicTripView (Part 21 "returns ONLY") -----------------------------------

const DRIVER = {
  fullName: "Juan Dela Cruz",
  vehicleClass: "etrike",
  plate: "AB 1234",
  // Fields the caller may hold; none may leak.
  id: "11111111-1111-4111-8111-111111111111",
  phone: "+639171234567",
  email: "juan@example.test",
  avatarUrl: "https://cdn.example.test/juan.jpg",
  rating: 4.9,
};
const PASSENGER = { fullName: "Maria Santos Reyes", phone: "+639181112222", email: "maria@example.test", id: "22222222-2222-4222-8222-222222222222" };
const POSITION = { lat: 18.25, lon: 121.15, headingDegrees: 90, capturedAt: at(min(10) - 20_000) };
const NOW = at(min(10));

test("publicTripView: the allowed fields only, with names cut down", () => {
  const view = publicTripView(trip({ status: "in_progress", startedAt: at(min(8)) }), DRIVER, POSITION, { passenger: PASSENGER, now: NOW });
  assert.deepEqual(view, {
    status: "on_trip",
    statusText: "On the trip",
    ended: false,
    passengerFirstName: "Maria",
    driver: { name: "Juan C.", vehicleClass: "etrike", vehicleClassLabel: "E-Trike", plate: "AB 1234" },
    pickup: { label: "Luna Public Market", lat: 18.2, lon: 121.1 },
    dropoff: { label: "Pudtol Town Hall", lat: 18.3, lon: 121.2 },
    vehicle: { lat: 18.25, lon: 121.15, heading: 90, ageSeconds: 20 },
    updatedAt: POSITION.capturedAt.toISOString(),
  });
});

test("publicTripView: never a phone, email, id, fare, rating or photo, whatever the inputs hold", () => {
  const richTrip = { ...trip({ status: "arrived", arrivedAt: at(min(9)) }), id: 77, passengerId: PASSENGER.id, driverId: DRIVER.id, fareAmount: 120, pickupCode: "4321" } as ShareTrip;
  const text = JSON.stringify(publicTripView(richTrip, DRIVER, POSITION, { passenger: PASSENGER, now: NOW }));
  for (const secret of [DRIVER.phone, DRIVER.email, DRIVER.id, DRIVER.avatarUrl, PASSENGER.phone, PASSENGER.email, PASSENGER.id, "Dela", "Santos", "Reyes", "4321"]) {
    assert.ok(!text.includes(secret), `leaked ${secret}`);
  }
  for (const key of ["phone", "email", "id", "fare", "fareAmount", "rating", "avatarUrl", "photo", "passengerId", "driverId", "pickupCode", "token"]) {
    assert.ok(!text.includes(`"${key}"`), `key ${key} present`);
  }
});

test("publicTripView: the position only while accepted, arrived or in_progress", () => {
  const expectations: Record<string, boolean> = {
    requested: false, matched: false, accepted: true, arrived: true, in_progress: true,
    completing: false, completed: false, cancelled: false,
  };
  for (const status of TRIP_STATUSES) {
    const view = publicTripView(
      trip({ status, completedAt: status === "completed" ? at(min(9)) : null, cancelledAt: status === "cancelled" ? at(min(9)) : null }),
      DRIVER, POSITION, { passenger: PASSENGER, now: NOW },
    );
    assert.equal(view.vehicle !== null, expectations[status], status);
  }
  // A visible status with no fix yet still has no vehicle.
  assert.equal(publicTripView(trip(), DRIVER, null, { passenger: PASSENGER, now: NOW }).vehicle, null);
});

test("publicTripView: every status has plain words; ended only for completed and cancelled", () => {
  const expected: Record<string, [string, string, boolean]> = {
    requested: ["finding_driver", "Finding a driver", false],
    matched: ["finding_driver", "Finding a driver", false],
    accepted: ["on_the_way", "Driver on the way", false],
    arrived: ["arrived", "Driver has arrived", false],
    in_progress: ["on_trip", "On the trip", false],
    completing: ["on_trip", "On the trip", false],
    completed: ["completed", "Trip completed", true],
    cancelled: ["cancelled", "Trip cancelled", true],
  };
  for (const status of TRIP_STATUSES) {
    const view = publicTripView(trip({ status }), DRIVER, POSITION, { passenger: PASSENGER, now: NOW });
    assert.deepEqual([view.status, view.statusText, view.ended], expected[status], status);
    assert.equal(PUBLIC_SHARE_STATUS_TEXT[view.status], view.statusText);
  }
  // An unknown status (a future one) fails safe: no driver, no position.
  const odd = publicTripView(trip({ status: "weird" as ShareTrip["status"] }), DRIVER, POSITION, { passenger: PASSENGER, now: NOW });
  assert.equal(odd.driver, null);
  assert.equal(odd.vehicle, null);
});

test("publicTripView: no driver before one accepted (an offer may still be declined)", () => {
  for (const status of ["requested", "matched"] as const) {
    assert.equal(publicTripView(trip({ status }), DRIVER, POSITION, { passenger: PASSENGER, now: NOW }).driver, null, status);
  }
  const done = publicTripView(trip({ status: "completed", completedAt: at(min(9)) }), DRIVER, POSITION, { passenger: PASSENGER, now: NOW });
  assert.equal(done.driver?.name, "Juan C.", "the finished trip still names who drove");
  assert.equal(publicTripView(trip(), null, POSITION, { passenger: PASSENGER, now: NOW }).driver, null);
});

test("publicTripView: while an offer is out the page says 'Finding a driver' and holds nothing about the driver (release 2)", () => {
  const offered = { ...trip({ status: "matched", acceptedAt: null }), driverId: DRIVER.id, vehicleId: "vehicle-1", offerExpiresAt: at(min(11)), pickupLegKm: 1.4, fareAmount: 82 } as ShareTrip;
  const view = publicTripView(offered, DRIVER, POSITION, { passenger: PASSENGER, now: NOW });
  assert.equal(view.statusText, "Finding a driver");
  assert.equal(view.ended, false);
  assert.equal(view.driver, null);
  assert.equal(view.vehicle, null);
  const text = JSON.stringify(view);
  for (const secret of [DRIVER.id, DRIVER.plate, "Juan", "Cruz", "vehicle-1", "18.25", "121.15", "82", POSITION.capturedAt.toISOString()]) {
    assert.ok(!text.includes(secret), `leaked ${secret}`);
  }
});

test("publicTripView: names, labels and ages degrade safely", () => {
  const one = publicTripView(trip({ vehicleClass: null }), { ...DRIVER, fullName: "  Pedro  ", vehicleClass: "ctrike", plate: null }, null, {
    passenger: { fullName: null },
    now: NOW,
  });
  assert.deepEqual(one.driver, { name: "Pedro", vehicleClass: "ctrike", vehicleClassLabel: "C-Trike", plate: null });
  assert.equal(one.passengerFirstName, null);
  const noName = publicTripView(trip({ vehicleClass: null }), { ...DRIVER, fullName: null, vehicleClass: null }, null, { passenger: { fullName: "" }, now: NOW });
  assert.deepEqual(noName.driver, { name: null, vehicleClass: null, vehicleClassLabel: null, plate: "AB 1234" });
  assert.equal(noName.passengerFirstName, null);
  // The trip's class wins over the profile (it is the class that took this ride).
  assert.equal(publicTripView(trip({ vehicleClass: "ctrike" }), DRIVER, null, { passenger: PASSENGER, now: NOW }).driver?.vehicleClass, "ctrike");
  // A future-dated fix (device clock ahead) is age 0, never negative.
  const ahead = publicTripView(trip(), DRIVER, { ...POSITION, capturedAt: at(min(11)) }, { passenger: PASSENGER, now: NOW });
  assert.equal(ahead.vehicle?.ageSeconds, 0);
  // A fix with no stored time has unknown age (null), never "fresh", and never moves updatedAt (review M3).
  const untimed = publicTripView(trip(), DRIVER, { ...POSITION, capturedAt: null }, { passenger: PASSENGER, now: NOW });
  assert.equal(untimed.vehicle?.ageSeconds, null);
  assert.equal(untimed.vehicle?.lat, POSITION.lat);
  assert.equal(untimed.updatedAt, at(min(2)).toISOString());
  // No heading recorded.
  assert.equal(publicTripView(trip(), DRIVER, { ...POSITION, headingDegrees: null }, { passenger: PASSENGER, now: NOW }).vehicle?.heading, null);
});

test("publicTripView: updatedAt is the latest trip event or shown fix", () => {
  const view = publicTripView(trip({ status: "arrived", arrivedAt: at(min(9)) }), DRIVER, { ...POSITION, capturedAt: at(min(5)) }, { passenger: PASSENGER, now: NOW });
  assert.equal(view.updatedAt, at(min(9)).toISOString());
  const ended = publicTripView(trip({ status: "completed", completedAt: at(min(9)) }), DRIVER, { ...POSITION, capturedAt: at(min(10)) }, { passenger: PASSENGER, now: NOW });
  assert.equal(ended.updatedAt, at(min(9)).toISOString(), "a hidden position never moves updatedAt");
});

test("the ended body is the same text for unknown, expired and revoked", () => {
  assert.deepEqual(SHARE_ENDED_BODY, { error: "This trip link has ended." });
});

// ---- static wiring (rules 2, 3, 23) -------------------------------------------------

test("migration 0022: one live link per trip, hashed tokens, cascade FKs and the deleted-account guard", () => {
  const migration = readFileSync(new URL("../../../../lib/db/drizzle/0022_trip_share_links.sql", import.meta.url), "utf8");
  assert.match(migration, /CREATE UNIQUE INDEX "trip_share_links_one_live" ON "trip_share_links" USING btree \("trip_id"\) WHERE "trip_share_links"\."revoked_at" is null/);
  assert.match(migration, /CREATE UNIQUE INDEX "trip_share_links_token_hash_idx"[^;]*\("token_hash"\)/);
  assert.match(migration, /trip_share_links_trip_id_trips_id_fk" FOREIGN KEY \("trip_id"\) REFERENCES "public"\."trips"\("id"\) ON DELETE cascade/);
  assert.match(migration, /trip_share_links_created_by_users_id_fk" FOREIGN KEY \("created_by"\) REFERENCES "public"\."users"\("id"\) ON DELETE cascade/);
  assert.match(migration, /CREATE TRIGGER trip_share_links_deleted_account_guard BEFORE INSERT ON trip_share_links FOR EACH ROW EXECUTE FUNCTION guard_deleted_account_write\('created_by'\)/);
  assert.doesNotMatch(migration, /"token"\s+text/, "the raw token is never a column");
});

test("account deletion deletes the user's share links and every link on their trips (C17, rule 23)", () => {
  const src = readFileSync(new URL("../routes/account-deletion.ts", import.meta.url), "utf8");
  assert.match(src, /deleteShareLinksForAccount\(tx,uid\)/);
  const db = readFileSync(new URL("./trip-share-db.ts", import.meta.url), "utf8");
  assert.match(db, /delete from trip_share_links where created_by=\$\{userId\} or trip_id in \(select id from trips where passenger_id=\$\{userId\} or driver_id=\$\{userId\}\)/);
});

test("share routes take status sets from lib/trip-status.ts only (rule 2)", () => {
  for (const file of ["./trip-share.ts", "./trip-share-db.ts", "../routes/trip-share.ts"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(src, /\[\s*["']accepted["']\s*,\s*["']arrived["']/, `${file} has an inline status array`);
  }
});
