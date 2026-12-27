/**
 * Sign-outs the server has not heard of yet. Without signal the phone would
 * stay registered for the old account's notices, so each sign-out is kept
 * until the server answers. No React Native imports: runs under node:test.
 */
import type { KeyValueStorage } from "./pending-offline-core";

export const PENDING_SIGN_OUTS_KEY = "moveapayao.pendingSignOuts";
/** The newest ones: the phone's safe storage is made for small values. */
const MAX_KEPT = 3;

export interface PendingSignOut {
  userId: string | null;
  refreshToken: string;
  /** This phone's address for notices; null when it was never registered. */
  pushToken: string | null;
}

function parse(raw: string | null): PendingSignOut[] {
  try {
    const list: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(list)) return [];
    return list.filter((e): e is PendingSignOut => typeof (e as PendingSignOut | null)?.refreshToken === "string");
  } catch {
    return [];
  }
}

export function createPendingSignOuts({
  storage,
  send,
}: {
  storage: KeyValueStorage;
  /** Whether the server has it now. May reject. */
  send: (entry: PendingSignOut) => Promise<boolean>;
}) {
  const read = async () => parse(await storage.getItem(PENDING_SIGN_OUTS_KEY));

  // Changes run one at a time. A send is never inside one, so signing out does not wait for it.
  let changing: Promise<void> = Promise.resolve();
  function change(next: (all: PendingSignOut[]) => PendingSignOut[]): Promise<void> {
    const work = changing.then(async () => {
      const all = next(await read());
      if (all.length === 0) await storage.removeItem(PENDING_SIGN_OUTS_KEY);
      else await storage.setItem(PENDING_SIGN_OUTS_KEY, JSON.stringify(all.slice(-MAX_KEPT)));
    });
    changing = work.catch(() => undefined);
    return work;
  }

  const tell = (entry: PendingSignOut) => send(entry).catch(() => false);

  async function sendEach(): Promise<void> {
    for (const entry of await read()) {
      // The same driver may have signed in again since the list was read.
      if (!(await read()).some((e) => e.refreshToken === entry.refreshToken)) continue;
      if (await tell(entry)) await change((all) => all.filter((e) => e.refreshToken !== entry.refreshToken));
    }
  }
  let sending: Promise<void> = Promise.resolve();

  return {
    /** Before the session is cleared. Where it cannot be kept, it is sent once, now. */
    async add(entry: PendingSignOut): Promise<void> {
      await change((all) => [...all, entry]).catch(() => void tell(entry));
    },
    /** That driver is signed in here again: the server would end their duty for the old sign-out. */
    async forgetUser(userId: string): Promise<void> {
      await change((all) => all.filter((e) => e.userId !== userId)).catch(() => undefined);
    },
    /** One try for each, after any send that is under way. `first` goes before them. Never rejects. */
    sendAll(first?: () => Promise<unknown>): Promise<void> {
      sending = sending
        .then(() => first?.())
        .catch(() => undefined)
        .then(sendEach)
        .catch(() => undefined);
      return sending;
    },
    /** When nothing is on its way any more. */
    settled: (): Promise<void> => sending,
  };
}
