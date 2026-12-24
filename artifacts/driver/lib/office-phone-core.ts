import { withinTime } from "./within-time";

/**
 * The number behind "Call the office". Admins type it in the dashboard; the
 * server gives each driver the one of their town, or the provincial one. It is
 * kept on the phone, so the buttons are there without signal too.
 *
 * Pure, so it runs under node:test; lib/office-phone.ts gives it the phone's
 * storage, the session and the server.
 */
export const OFFICE_PHONE_KEY = "moveapayao.officePhone.v1";

const ASK_AGAIN_MS = 60 * 60 * 1000;
/** On a weak signal the phone itself waits for an answer without end. */
const ASK_LIMIT_MS = 20_000;

interface SavedOfficePhone {
  v: 1;
  /** The driver this number was given to. */
  owner: string;
  phone: string;
  /** When the server last answered. */
  askedAt: number;
}

const isNumber = (value: unknown): value is string => typeof value === "string" && /^\+?\d{7,15}$/.test(value);

function parseSaved(raw: string | null): SavedOfficePhone | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Partial<SavedOfficePhone> | null;
    const whole =
      saved?.v === 1 && typeof saved.owner === "string" && isNumber(saved.phone) && typeof saved.askedAt === "number";
    return whole ? (saved as SavedOfficePhone) : null;
  } catch {
    return null;
  }
}

export interface OfficePhoneStoreDeps {
  storage: {
    getItem: (key: string) => Promise<string | null>;
    setItem: (key: string, value: string) => Promise<void>;
    removeItem: (key: string) => Promise<void>;
  };
  /** Who is signed in now; null when nobody is. */
  signedIn: () => Promise<string | null>;
  /** GET /driver/office-phone. */
  ask: (signal: AbortSignal) => Promise<unknown>;
  now: () => number;
  limitMs?: number;
}

export function createOfficePhoneStore({ storage, signedIn, ask, now, limitMs = ASK_LIMIT_MS }: OfficePhoneStoreDeps) {
  let saved: SavedOfficePhone | null = null;
  /** Goes up at each sign-out and change of town: what was started before it no longer counts. */
  let session = 0;
  /** The driver's town; undefined until a profile was read. */
  let town: string | null | undefined;
  let loading: Promise<void> | null = null;
  /** For whom the server is being asked now. */
  let asking: string | null = null;
  const listeners = new Set<() => void>();

  // One after the other, so a slow save never undoes a removal.
  let writes: Promise<void> = Promise.resolve();
  const write = (job: () => Promise<void>): Promise<void> => {
    writes = writes.then(job).catch(() => undefined);
    return writes;
  };
  const show = (next: SavedOfficePhone | null) => {
    saved = next;
    listeners.forEach((listener) => listener());
  };
  const keep = (next: SavedOfficePhone) => {
    show(next);
    // A phone too full for the new number must not keep an old one.
    void write(() =>
      storage.setItem(OFFICE_PHONE_KEY, JSON.stringify(next)).catch(() => storage.removeItem(OFFICE_PHONE_KEY)),
    );
  };
  const clear = (): Promise<void> => {
    show(null);
    return write(() => storage.removeItem(OFFICE_PHONE_KEY));
  };
  const whoIsSignedIn = () => signedIn().catch(() => null);

  /** Reads the number kept on the phone, once. */
  const load = (): Promise<void> =>
    (loading ??= (async () => {
      const started = session;
      const raw = await storage.getItem(OFFICE_PHONE_KEY).catch(() => null);
      const found = parseSaved(raw);
      if (found && session === started) show(found);
    })());

  /**
   * Asks the server for the signed-in driver's number: at most once an hour
   * while there is one. Only an answer of null clears it. An older server
   * (404), any other failure and an answer that is not from MOVE keep it.
   */
  async function refresh(): Promise<void> {
    await load();
    const owner = await whoIsSignedIn();
    if (!owner) return;
    if (saved && saved.owner !== owner) void clear();
    const age = saved ? now() - saved.askedAt : ASK_AGAIN_MS;
    // Below zero: the phone's clock was put back.
    if (age >= 0 && age < ASK_AGAIN_MS) return;
    const started = session;
    const ticket = `${started}:${owner}`;
    if (asking === ticket) return;
    asking = ticket;
    const request = new AbortController();
    let answer: unknown;
    let failed: unknown = null;
    try {
      answer = await withinTime(ask(request.signal), limitMs);
    } catch (error) {
      failed = error ?? new Error("No answer");
      request.abort();
    } finally {
      if (asking === ticket) asking = null;
    }
    // Signed out, somebody else signed in or another town, before the answer came.
    if ((await whoIsSignedIn()) !== owner || session !== started) return;
    if (failed) {
      const status = (failed as { status?: unknown }).status;
      // The server was reached, so the hour starts. (200: a Wi-Fi sign-in page.)
      if (saved && typeof status === "number" && status >= 400) saved = { ...saved, askedAt: now() };
      return;
    }
    const phone = (answer as { phone?: unknown } | null | undefined)?.phone;
    if (phone === null) void clear();
    else if (isNumber(phone)) keep({ v: 1, owner, phone, askedAt: now() });
  }

  return {
    getPhone: (): string | null => saved?.phone ?? null,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    load,
    refresh,
    /**
     * The town in the driver's profile. Another town has another number, so a
     * change does not wait for the hour; without signal the next opening asks.
     */
    async townIs(next: string | null): Promise<void> {
      const before = town;
      town = next;
      if (before === undefined || before === next) return;
      await load();
      session += 1;
      if (saved) keep({ ...saved, askedAt: 0 });
      await refresh();
    },
    /** The driver signed out. */
    forget(): Promise<void> {
      session += 1;
      return clear();
    },
  };
}
