import { getRedisPub, getRedisSub } from "./redis";
import { logger } from "./logger";

/**
 * Live e-jeep updates.
 *
 * After an e-jeep change is COMMITTED (reservation, cancel, walk-in, check-in,
 * run control) the API publishes a bare "run N changed" signal. Clients refetch
 * through the normal endpoints, so the database stays the only authority on
 * seats and the stream never carries personal data.
 *
 * One hub per API process holds a single Redis subscriber and fans messages out
 * to every open SSE stream, instead of one Redis connection per phone.
 */

export type LiveLocation = { lat: number; lon: number; ts: number };

export type HubListener = {
  serviceId: number;
  driverId: string | null;
  onChanged(runId: number): void;
  onLocation(location: LiveLocation): void;
};

/** The slice of an ioredis subscriber the hub uses (kept small so tests can fake it). */
export interface SubscriberLike {
  psubscribe(pattern: string): Promise<unknown>;
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(event: string, listener: (...args: string[]) => void): unknown;
}
type PublisherLike = { publish(channel: string, message: string): Promise<unknown> };

const CHANGE_PATTERN = "fixedloop:updates:*";
const CHANGE_PREFIX = "fixedloop:updates:";
const DRIVER_PREFIX = "driver:location:";

export function fixedLoopChannel(serviceId: number): string {
  return `${CHANGE_PREFIX}${serviceId}`;
}

/** Call only after the transaction has committed. Never throws. */
export async function publishFixedLoopChange(
  serviceId: number,
  runId: number,
  pub: PublisherLike = getRedisPub(),
): Promise<void> {
  try {
    await pub.publish(fixedLoopChannel(serviceId), JSON.stringify({ runId }));
  } catch (err) {
    logger.warn({ err, serviceId, runId }, "fixed-loop live publish failed; clients will catch up by polling");
  }
}

export function parseDriverLocation(message: string, driverId: string): LiveLocation | null {
  try {
    const p = JSON.parse(message) as { driverId?: unknown; lat?: unknown; lon?: unknown; ts?: unknown };
    if (p.driverId !== driverId) return null;
    if (typeof p.lat !== "number" || typeof p.lon !== "number" || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null;
    return { lat: p.lat, lon: p.lon, ts: typeof p.ts === "number" ? p.ts : Date.now() };
  } catch {
    return null;
  }
}

export class FixedLoopLiveHub {
  private listeners = new Set<HubListener>();
  // The drivers Redis was asked for, and whether it took the newest asking.
  private drivers = new Map<string, boolean>();
  private readyPromise: Promise<void>;
  // Subscription changes run one at a time and always converge on the set of
  // drivers that open streams are watching: subscribe on the first, drop on the last.
  private chain: Promise<void> = Promise.resolve();

  constructor(private sub: SubscriberLike) {
    sub.on("pmessage", (_pattern: string, channel: string, message: string) => {
      if (!channel.startsWith(CHANGE_PREFIX)) return;
      const serviceId = Number(channel.slice(CHANGE_PREFIX.length));
      let runId: number;
      try {
        runId = Number((JSON.parse(message) as { runId?: unknown }).runId);
      } catch {
        return;
      }
      if (!Number.isInteger(serviceId) || !Number.isInteger(runId)) return;
      for (const l of [...this.listeners]) if (l.serviceId === serviceId) safeCall(() => l.onChanged(runId));
    });
    sub.on("message", (channel: string, message: string) => {
      if (!channel.startsWith(DRIVER_PREFIX)) return;
      const driverId = channel.slice(DRIVER_PREFIX.length);
      const location = parseDriverLocation(message, driverId);
      if (!location) return;
      for (const l of [...this.listeners]) if (l.driverId === driverId) safeCall(() => l.onLocation(location));
    });
    // Redis knows the channels only as long as the line to it holds. See openSubscriber in redis.ts.
    sub.on("ready", () => {
      for (const id of this.drivers.keys()) this.drivers.set(id, false);
      void this.listen();
      void this.sync();
    });
    this.readyPromise = this.listen();
  }

  private listen(): Promise<void> {
    return Promise.resolve(this.sub.psubscribe(CHANGE_PATTERN))
      .then(() => undefined)
      .catch((err) => logger.warn({ err }, "fixed-loop live subscribe failed"));
  }

  ready(): Promise<void> {
    return this.readyPromise;
  }

  /** Resolves once driver subscriptions match the current listeners. */
  settled(): Promise<void> {
    return this.chain;
  }

  addListener(listener: HubListener): () => void {
    this.listeners.add(listener);
    void this.sync();
    return () => {
      if (this.listeners.delete(listener)) void this.sync();
    };
  }

  /** Point an open stream at another driver (the loop was reassigned). */
  setListenerDriver(listener: HubListener, driverId: string | null): Promise<void> {
    listener.driverId = driverId;
    return this.sync();
  }

  listenerCount(): number {
    return this.listeners.size;
  }

  private sync(): Promise<void> {
    this.chain = this.chain.then(async () => {
      const wanted = new Set<string>();
      for (const l of this.listeners) if (l.driverId) wanted.add(l.driverId);
      for (const id of [...this.drivers.keys()]) {
        if (wanted.has(id)) continue;
        try {
          await this.sub.unsubscribe(`${DRIVER_PREFIX}${id}`);
          this.drivers.delete(id);
        } catch (err) {
          logger.warn({ err }, "fixed-loop live driver unsubscribe failed");
        }
      }
      for (const id of wanted) {
        if (this.drivers.get(id)) continue;
        try {
          await this.sub.subscribe(`${DRIVER_PREFIX}${id}`);
          this.drivers.set(id, true);
        } catch (err) {
          this.drivers.set(id, false);
          logger.warn({ err }, "fixed-loop live driver subscribe failed");
        }
      }
    });
    return this.chain;
  }
}

function safeCall(fn: () => void) {
  try {
    fn();
  } catch (err) {
    logger.warn({ err }, "fixed-loop live listener failed");
  }
}

let hub: FixedLoopLiveHub | null = null;

/** Lazily created; without REDIS_URL the subscriber is a no-op and streams rely on DB re-checks. */
export function getFixedLoopHub(): FixedLoopLiveHub {
  if (!hub) {
    const sub: SubscriberLike = process.env.REDIS_URL ? getRedisSub().duplicate() : noopSubscriber();
    hub = new FixedLoopLiveHub(sub);
  }
  return hub;
}

function noopSubscriber(): SubscriberLike {
  return {
    psubscribe: async () => 0,
    subscribe: async () => 0,
    unsubscribe: async () => 0,
    on() { return this; },
  } as unknown as SubscriberLike;
}
