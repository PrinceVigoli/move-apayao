/**
 * Sign-outs the server has not heard of yet. Without signal the phone signs
 * out at once, but the server would go on sending the old account's notices
 * to it. So what the server needs is kept until it has answered.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 * lib/session.ts keeps the list in the phone's secure storage.
 */
import { within } from "./session-core";

export interface PendingSignOut {
  refreshToken: string;
  /** Where this phone got the account's notices, or null when it got none. */
  pushToken: string | null;
}

/** POST /auth/logout. An old server does not look at `pushToken`. */
export interface SignOutBody {
  refreshToken: string;
  pushToken?: string;
}

/** Secure storage is for small things. Nobody signs out this often without signal. */
const MAX_KEPT = 5;
const SEND_TIMEOUT_MS = 10_000;

function parse(saved: string | null): PendingSignOut[] {
  const list: unknown = JSON.parse(saved ?? "[]");
  return Array.isArray(list) ? list.filter((item) => typeof item?.refreshToken === "string") : [];
}

export function createSignOuts(deps: {
  read(): Promise<string | null>;
  /** Null: nothing is left to keep. */
  write(list: string | null): Promise<void>;
  /** The push token of the account that is signed in here now, or null. */
  pushTokenInUse(): Promise<string | null>;
  post(body: SignOutBody, signal: AbortSignal): Promise<{ status: number }>;
  timeoutMs?: number;
}) {
  let items: PendingSignOut[] = [];
  let loading: Promise<void> | null = null;
  let writing: Promise<void> = Promise.resolve();
  let sending: Promise<void> | null = null;
  let again = false;

  const load = (): Promise<void> =>
    (loading ??= deps
      .read()
      .then(parse)
      .catch(() => [])
      .then((saved) => {
        items = [...saved, ...items];
      }));
  const save = (): Promise<void> =>
    (writing = writing
      .then(() => deps.write(items.length > 0 ? JSON.stringify(items) : null))
      .catch(() => undefined));

  /** True when the server has heard it. */
  const tell = async ({ refreshToken, pushToken }: PendingSignOut): Promise<boolean> => {
    const inUse = await deps.pushTokenInUse().catch(() => null);
    // In use: somebody signed in here again. If it is the same person, the
    // server would stop the notices they get now.
    const body = pushToken && pushToken !== inUse ? { refreshToken, pushToken } : { refreshToken };
    const stop = new AbortController();
    const status = await within(
      deps.post(body, stop.signal).then((answer) => answer.status, () => 0),
      deps.timeoutMs ?? SEND_TIMEOUT_MS,
      null,
    );
    if (status === null) stop.abort();
    // The server always answers 204. A Wi-Fi login page answers 200.
    return status === 204;
  };

  const run = async (): Promise<void> => {
    await load();
    while (again) {
      again = false;
      for (const item of items) {
        if (!(await tell(item))) continue;
        items = items.filter((other) => other !== item);
        await save();
      }
    }
    sending = null;
  };

  return {
    /** Resolves once it is saved, or cannot be: then it is kept while the app is open. */
    async add(item: PendingSignOut): Promise<void> {
      await load();
      items = [...items, item].slice(-MAX_KEPT);
      await save();
    },
    /** Tells the server about every sign-out it has not heard of. Never throws. */
    flush(): Promise<void> {
      again = true;
      return (sending ??= run());
    },
  };
}
