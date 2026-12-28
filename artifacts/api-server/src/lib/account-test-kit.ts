import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";

/**
 * Shared set-up for the DB tests of accounts, sessions and passwords (not a
 * test file). Needs TEST_DATABASE_URL (a disposable, migrated database).
 */
export const accountTestSkip = process.env.TEST_DATABASE_URL ? false : "TEST_DATABASE_URL is not set";

/** The password of every account of this kit. */
export const PASSWORD = "the old password";

export type Account = { id: string; email: string; role: string; token: string };
export type Answer = { status: number; json: any };

/** Sign-in and new passwords are limited to 10 a minute per address, so every request has its own. */
const freshAddress = () => `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 256)).join(".")}`;

export async function createAccountKit() {
  process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
  process.env.JWT_SECRET ??= "test-secret-that-is-at-least-32-characters-long";
  const { sql } = await import("drizzle-orm");
  const { db, hashPassword } = await import("@workspace/db");
  const tokens = await import("./tokens");
  const { default: app } = await import("../app");

  // One hash for all of them: each takes a third of a second and 128 MB.
  const passwordHash = await hashPassword(PASSWORD);
  const userIds: string[] = [];

  /** An active account that can sign in with PASSWORD; a town admin is Luna's. */
  const createAccount = async (role: string): Promise<Account> => {
    const email = `account-${randomUUID()}@example.test`;
    const { rows: [user] } = await db.execute<{ id: string }>(sql`
      insert into users (email, role, municipality, password_hash)
      values (${email}, ${role}, ${role === "municipal_admin" ? "Luna" : null}, ${passwordHash}) returning id`);
    userIds.push(user!.id);
    return { id: user!.id, email, role, token: await tokens.signAccessToken({ sub: user!.id, email, role }) };
  };

  app.set("trust proxy", 1);
  const server = app.listen(0);
  const { port } = server.address() as AddressInfo;
  const call = async (method: string, path: string, user: Account | null, body?: unknown): Promise<Answer> => {
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      headers: { "x-forwarded-for": freshAddress(), "content-type": "application/json", ...(user && { authorization: `Bearer ${user.token}` }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json: any = null;
    try { json = JSON.parse(text); } catch { /* the rate limit answers in plain text */ }
    return { status: res.status, json };
  };

  const logIn = (user: Account, password = PASSWORD) => call("POST", "/auth/login", null, { identifier: user.email, password });
  /** Another device of this person that is signed in; returns what it renews its session with. */
  const startSession = async (user: Account) => (await tokens.issueSession(user)).refreshToken;
  const renewSession = (refreshToken: string) => call("POST", "/auth/refresh", null, { refreshToken });
  /** A link for a new password as it stands in the e-mail; returns its token. */
  const createLink = async (user: Account, minutesLeft = 60) => {
    const token = randomUUID();
    await db.execute(sql`
      insert into password_reset_tokens (user_id, token_hash, expires_at)
      values (${user.id}, ${tokens.hashToken(token)}, now() + make_interval(mins => ${minutesLeft}))`);
    return token;
  };
  const setPassword = (token: string, password: string) => call("POST", "/auth/reset-password", null, { token, password });
  const registerPhone = (user: Account) =>
    db.execute(sql`insert into device_push_tokens (user_id, token, platform, app) values (${user.id}, ${`ExponentPushToken[${user.id}]`}, 'android', 'driver')`);

  /** What this account can still be reached or used with. */
  const standing = async (user: Account) => {
    const { rows } = await db.execute<{ active: boolean; sessions: number; links: number; phones: number }>(sql`
      select u.is_active as active,
             (select count(*)::int from refresh_tokens where user_id = u.id and revoked_at is null) as sessions,
             (select count(*)::int from password_reset_tokens where user_id = u.id and used_at is null) as links,
             (select count(*)::int from device_push_tokens where user_id = u.id) as phones
        from users u where u.id = ${user.id}`);
    return rows[0]!;
  };
  const auditsAbout = async (user: Account) => {
    const { rows } = await db.execute<{ actor: string; action: string; metadata: unknown }>(
      sql`select actor_user_id as actor, action, metadata from audit_logs where target_user_id = ${user.id} order by id`,
    );
    return rows;
  };

  const close = async () => {
    server.close();
    if (!userIds.length) return;
    const ids = sql.join(userIds.map((id) => sql`${id}`), sql`, `);
    await db.execute(sql`delete from audit_logs where actor_user_id in (${ids}) or target_user_id in (${ids})`);
    await db.execute(sql`delete from users where id in (${ids})`);
  };

  return {
    db, sql, tokens, createAccount, call, logIn, startSession, renewSession, createLink, setPassword, registerPhone, standing, auditsAbout, close,
  };
}

export type AccountKit = Awaited<ReturnType<typeof createAccountKit>>;
