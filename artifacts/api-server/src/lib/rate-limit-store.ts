import { MemoryStore, type ClientRateLimitInfo, type Options, type Store } from "express-rate-limit";
import { RedisStore, type RedisReply } from "rate-limit-redis";
import { logger } from "./logger";

type Send = (...args: [string, ...string[]]) => Promise<unknown>;

/** So long a request waits for Redis. */
const ANSWER_MS = 1_000;
/** So long nobody asks again after a question without an answer, else every request would wait. */
const REST_MS = 10_000;

/**
 * Redis for all counters together: when one has waited for nothing, the others
 * do not wait too. An error that Redis itself sends (a script it has forgotten,
 * a full disk) is an answer.
 */
export function askRedis(send: Send): Send {
  let restUntil = 0;
  return async (...args) => {
    if (Date.now() < restUntil) throw new Error("Redis did not answer a moment ago");
    let timer: NodeJS.Timeout | undefined;
    const tooLong = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Redis did not answer")), ANSWER_MS);
    });
    try {
      return await Promise.race([send(...args), tooLong]);
    } catch (err) {
      if ((err as Error).name !== "ReplyError") {
        if (Date.now() >= restUntil) logger.warn({ err }, "Redis does not answer: this server counts the requests by itself");
        restUntil = Date.now() + REST_MS;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  };
}

/**
 * Counts requests in Redis, where all servers count together. While Redis does
 * not answer, this server counts in its own memory: the SOS of a driver and the
 * office that looks for it must get through, and nobody may try passwords
 * without a limit.
 */
export class RateLimitStore implements Store {
  private readonly memory = new MemoryStore();
  private readonly redis: RedisStore;

  constructor(
    readonly prefix: string,
    send: Send,
  ) {
    this.redis = new RedisStore({
      prefix,
      sendCommand: (...args: string[]) => send(...(args as [string, ...string[]])) as Promise<RedisReply>,
    });
    // It loads its scripts right away. Nobody looks at that error when Redis is not
    // up yet, and it would stop the whole server. The next request loads them again.
    for (const script of [this.redis.incrementScriptSha, this.redis.getScriptSha]) script.catch(() => {});
  }

  init(options: Options): void {
    this.redis.init(options);
    this.memory.init(options);
  }

  increment(key: string): Promise<ClientRateLimitInfo> {
    return this.redis.increment(key).catch(() => this.memory.increment(key));
  }

  async decrement(key: string): Promise<void> {
    await Promise.allSettled([this.redis.decrement(key), this.memory.decrement(key)]);
  }

  async resetKey(key: string): Promise<void> {
    await Promise.allSettled([this.redis.resetKey(key), this.memory.resetKey(key)]);
  }
}
