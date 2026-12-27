/**
 * What the phones would get in a DB test (not a test file). Expo is never called: its requests end here, all others go
 * out as before. Start it after DATABASE_URL is set, and `stop` it at the end of the test.
 */
export type Push = { to: string; title: string; body: string; ttl?: number; data: Record<string, unknown> };

export const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export const byPhone = (a: { to: string }, b: { to: string }) => a.to.localeCompare(b.to);

/** With `silent` Expo gets the push but never answers. */
export async function watchPushes({ silent = false } = {}) {
  const { sql } = await import("drizzle-orm");
  const { db } = await import("@workspace/db");
  const sent: Push[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = ((input: any, init?: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("exp.host")) return realFetch(input, init);
    sent.push(...(JSON.parse(String(init?.body)) as Push[]));
    return silent ? new Promise(() => undefined) : Promise.resolve(Response.json({ data: [] }));
  }) as typeof fetch;
  return {
    /** Gives the user a phone. Returns its push address. */
    phoneOf: async (userId: string): Promise<string> => {
      const to = `ExponentPushToken[${userId}]`;
      await db.execute(sql`insert into device_push_tokens (user_id, token, platform, app) values (${userId}, ${to}, 'android', 'passenger')`);
      return to;
    },
    /** The pushes since the last call, sorted by phone: waits for `count`, and 200 ms more for one too many. */
    next: async (count: number): Promise<Push[]> => {
      for (const end = Date.now() + 5_000; sent.length < count && Date.now() < end; ) await pause(20);
      await pause(200);
      return sent.splice(0).sort(byPhone);
    },
    stop: () => { globalThis.fetch = realFetch; },
  };
}
