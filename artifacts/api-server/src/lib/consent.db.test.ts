import assert from "node:assert/strict";
import test from "node:test";

/** Skipped unless TEST_DATABASE_URL points at a disposable Postgres. */
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
const skip = TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

async function setup() {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { db, usersTable } = await import("@workspace/db");
  const { recordConsent } = await import("./consent-db");
  const { PRIVACY_VERSION, TERMS_VERSION } = await import("./consent");
  const { eq } = await import("drizzle-orm");
  const [u] = await db
    .insert(usersTable)
    .values({ email: `consent-${Date.now()}-${Math.random()}@test.invalid` })
    .returning();
  const reload = async () => (await db.select().from(usersTable).where(eq(usersTable.id, u!.id)))[0]!;
  return { id: u!.id, recordConsent, reload, TERMS_VERSION, PRIVACY_VERSION };
}

test("null to a value records versions and timestamps", { skip }, async () => {
  const t = await setup();
  const r = await t.recordConsent(t.id, { termsVersion: t.TERMS_VERSION, privacyVersion: t.PRIVACY_VERSION, ageConfirmed: true });
  assert.equal(r.ok, true);
  const u = await t.reload();
  assert.equal(u.termsVersion, t.TERMS_VERSION);
  assert.equal(u.privacyVersion, t.PRIVACY_VERSION);
  assert.ok(u.termsAcceptedAt && u.privacyAcceptedAt && u.ageConfirmedAt);
});

test("an older version after a newer one leaves the stored version unchanged", { skip }, async () => {
  const t = await setup();
  await t.recordConsent(t.id, { termsVersion: t.TERMS_VERSION, privacyVersion: t.PRIVACY_VERSION, ageConfirmed: true });
  const before = await t.reload();
  const r = await t.recordConsent(t.id, { termsVersion: "2026-01-01", privacyVersion: "2026-01-01" });
  assert.equal(r.ok, true);
  const after = await t.reload();
  assert.equal(after.termsVersion, before.termsVersion);
  assert.equal(after.privacyVersion, before.privacyVersion);
  assert.deepEqual(after.termsAcceptedAt, before.termsAcceptedAt);
  assert.deepEqual(after.privacyAcceptedAt, before.privacyAcceptedAt);
});

test("an equal version is a no-op and keeps the timestamps", { skip }, async () => {
  const t = await setup();
  await t.recordConsent(t.id, { termsVersion: t.TERMS_VERSION, privacyVersion: t.PRIVACY_VERSION, ageConfirmed: true });
  const before = await t.reload();
  await new Promise((r) => setTimeout(r, 20));
  await t.recordConsent(t.id, { termsVersion: t.TERMS_VERSION, privacyVersion: t.PRIVACY_VERSION });
  const after = await t.reload();
  assert.deepEqual(after.termsAcceptedAt, before.termsAcceptedAt);
  assert.deepEqual(after.privacyAcceptedAt, before.privacyAcceptedAt);
});

test("ageConfirmedAt keeps its first value", { skip }, async () => {
  const t = await setup();
  await t.recordConsent(t.id, { termsVersion: t.TERMS_VERSION, privacyVersion: t.PRIVACY_VERSION, ageConfirmed: true });
  const first = (await t.reload()).ageConfirmedAt;
  await new Promise((r) => setTimeout(r, 20));
  await t.recordConsent(t.id, { termsVersion: t.TERMS_VERSION, privacyVersion: t.PRIVACY_VERSION, ageConfirmed: true });
  assert.deepEqual((await t.reload()).ageConfirmedAt, first);
});

test("ageConfirmed is required while age_confirmed_at is null", { skip }, async () => {
  const t = await setup();
  const r = await t.recordConsent(t.id, { termsVersion: t.TERMS_VERSION, privacyVersion: t.PRIVACY_VERSION });
  assert.deepEqual(r.ok === false && r.status, 400);
});

test("a version newer than the server's is rejected with 400", { skip }, async () => {
  const t = await setup();
  const r = await t.recordConsent(t.id, { termsVersion: "2999-01-01", privacyVersion: t.PRIVACY_VERSION, ageConfirmed: true });
  assert.deepEqual(r.ok === false && r.status, 400);
  assert.equal((await t.reload()).termsVersion, null);
});
