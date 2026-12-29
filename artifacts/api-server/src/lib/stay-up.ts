import { logger } from "./logger";

/**
 * Node ends a server when a call failed that nobody waited for, and until it
 * runs again no office sees an SOS. The Redis library makes such a call when
 * Redis goes away in the same moment in which it came back.
 */
export function stayUp(): void {
  process.on("unhandledRejection", (error) => logger.error({ error }, "A call failed that nobody waited for"));
}
