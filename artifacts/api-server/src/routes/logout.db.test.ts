import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { createTripKit, tripTestSkip as skip, type Account, type TripKit } from "../lib/trip-test-kit";

/**
 * POST /auth/logout, also when it comes late: a phone without signal keeps the
 * sign-out and sends it when it can. Needs TEST_DATABASE_URL and REDIS_URL.
 */
let kit: TripKit;
let tokens: typeof import("../lib/tokens");

before(async () => {
  if (skip) return;
  kit = await createTripKit({ lat: 17.62, lon: 121.05 });
  tokens = await import("../lib/tokens");
});
after(async () => {
  if (!skip) await kit.close();
});

/** A sign-in of this account; `minutesAgo`: when the app last renewed it. */
const signIn = async (user: Account, minutesAgo = 0): Promise<string> => {
  const { refreshToken } = await tokens.issueSession({ id: user.id, email: `${user.id}@example.test`, role: "driver" });
  await kit.db.execute(kit.sql`
    update refresh_tokens set created_at = now() - make_interval(mins => ${minutesAgo}) where token_hash = ${tokens.hashToken(refreshToken)}`);
  return refreshToken;
};
const signOut = async (refreshToken: string, pushToken?: unknown) => {
  const res = await kit.call("POST", "/auth/logout", "", pushToken === undefined ? { refreshToken } : { refreshToken, pushToken });
  assert.equal(res.status, 204, res.text);
};
const devices = async (user: Account) =>
  (await kit.rows<{ token: string }>(kit.sql`select token from device_push_tokens where user_id = ${user.id} order by id`)).map((d) => d.token);
const onDuty = async (user: Account) =>
  (await kit.rows<{ is_on_shift: boolean }>(kit.sql`select is_on_shift from driver_profiles where user_id = ${user.id}`))[0]!.is_on_shift;
const liveSessions = async (user: Account) =>
  (await kit.rows(kit.sql`select id from refresh_tokens where user_id = ${user.id} and revoked_at is null`)).length;

test("logout with a push token removes that device, and only for that user", { skip }, async () => {
  const [mine, other] = [await kit.createUser("passenger"), await kit.createUser("passenger")];
  const [phone, otherPhone] = [await kit.registerPhone(mine), await kit.registerPhone(other)];
  await kit.db.execute(kit.sql`
    insert into device_push_tokens (user_id, token, platform, app) values (${mine.id}, ${`${phone}-tablet`}, 'android', 'passenger')`);

  await signOut(await signIn(mine), otherPhone);
  assert.deepEqual(await devices(other), [otherPhone], "not somebody else's phone");
  assert.deepEqual(await devices(mine), [phone, `${phone}-tablet`]);

  await signOut(await signIn(mine));
  assert.deepEqual(await devices(mine), [phone, `${phone}-tablet`], "an app from before release 2 sends no push token");

  await signOut(await signIn(mine), phone);
  assert.deepEqual(await devices(mine), [`${phone}-tablet`], "only the phone that signed out");
});

test("the device also goes when the session had ended before; an unknown token removes nothing", { skip }, async () => {
  const mine = await kit.createUser("passenger");
  const phone = await kit.registerPhone(mine);
  await signOut("a-token-nobody-has", phone);
  assert.deepEqual(await devices(mine), [phone]);

  const ended = await signIn(mine);
  await tokens.revokeAllUserSessions(mine.id);
  await signOut(ended, phone);
  assert.deepEqual(await devices(mine), []);
});

test("a push token that makes no sense does not stop the sign-out", { skip }, async () => {
  const mine = await kit.createUser("passenger");
  for (const pushToken of [null, 7, "", { token: "x" }]) await signOut(await signIn(mine), pushToken);
  assert.equal(await liveSessions(mine), 0);
});

test("a sign-out takes the driver off duty at once, whatever old phones were never signed out", { skip }, async () => {
  const driver = await kit.createDriver();
  // The app was removed from an old phone: nobody ever signs that session out.
  await signIn(driver, 24 * 60);
  await signOut(await signIn(driver));
  assert.equal(await onDuty(driver), false);
  assert.equal(await liveSessions(driver), 1);
});

test("a sign-out that comes late leaves a driver on duty who has signed in again", { skip }, async () => {
  const driver = await kit.createDriver();
  const oldPhone = await signIn(driver, 180);
  // The new phone has had no signal for two hours, but it signed in after the old one signed out.
  const newPhone = await signIn(driver, 120);
  await signOut(oldPhone);
  assert.equal(await onDuty(driver), true);
  await signOut(oldPhone);
  assert.equal(await onDuty(driver), true, "sent twice");
  await signOut(newPhone);
  assert.equal(await onDuty(driver), false);
});

test("signed in on two phones: the driver stays on duty until the last one signs out", { skip }, async () => {
  const driver = await kit.createDriver();
  // An app in use renews its session every 15 minutes, so this one is in use.
  const inUse = await signIn(driver, 14);
  await signOut(await signIn(driver));
  assert.equal(await onDuty(driver), true);
  await signOut(inUse);
  assert.equal(await onDuty(driver), false);
});

test("an expired session on another phone does not keep the driver on duty", { skip }, async () => {
  const driver = await kit.createDriver();
  const signedOut = await signIn(driver, 60);
  const expired = await signIn(driver);
  await kit.db.execute(kit.sql`update refresh_tokens set expires_at = now() - interval '1 minute' where token_hash = ${tokens.hashToken(expired)}`);
  await signOut(signedOut);
  assert.equal(await onDuty(driver), false);
});

test("the session's own renewed token is not another session, also when it is renewed during the sign-out", { skip }, async () => {
  const driver = await kit.createDriver();
  const lookup = async (id: string) => ({ id, email: "driver@example.test", role: "driver", isActive: true });
  const old = await signIn(driver, 14);
  await tokens.rotateRefreshToken(old, lookup);
  await signOut(old);
  assert.equal(await onDuty(driver), false);

  const second = await kit.createDriver();
  const renewing = await signIn(second, 14);
  let signingOut: Promise<void> | undefined;
  // The renewal has the lock while the sign-out comes in.
  await tokens.rotateRefreshToken(renewing, async (id) => {
    signingOut = signOut(renewing);
    await new Promise((resolve) => setTimeout(resolve, 300));
    return lookup(id);
  });
  await signingOut;
  assert.equal(await liveSessions(second), 0);
  assert.equal(await onDuty(second), false);
});

test("a renewal that comes just behind the sign-out does not start the session again", { skip }, async () => {
  const driver = await kit.createDriver();
  const token = await signIn(driver, 14);
  // Both wait for the token's row, the sign-out first.
  const waiting = (n: number) =>
    kit.waitFor(async () => {
      const [row] = await kit.rows<{ n: number }>(kit.sql`
        select count(*)::int as n from pg_stat_activity
         where wait_event_type = 'Lock' and datname = current_database() and query ilike '%refresh_tokens%' and pid <> pg_backend_pid()`);
      return row!.n >= n ? true : undefined;
    }, `${n} waiting`);
  let signingOut: Promise<void> | undefined;
  let renewing: Promise<unknown> | undefined;
  await kit.db.transaction(async (trx) => {
    await trx.execute(kit.sql`select id from refresh_tokens where token_hash = ${tokens.hashToken(token)} for update`);
    signingOut = signOut(token);
    await waiting(1);
    renewing = tokens
      .rotateRefreshToken(token, async (id) => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { id, email: "driver@example.test", role: "driver", isActive: true };
      })
      .catch((err: unknown) => err);
    await waiting(2);
  });
  await signingOut;
  assert.ok((await renewing) instanceof tokens.RefreshTokenError, "signed out");
  assert.equal(await liveSessions(driver), 0);
  assert.equal(await onDuty(driver), false);
});
