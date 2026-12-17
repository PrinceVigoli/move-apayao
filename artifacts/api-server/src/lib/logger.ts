import pino from "pino";
import { errorLogSerializer } from "./log-redact";

const isProduction = process.env.NODE_ENV === "production";

export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: [
    "req.headers.authorization",
    "req.headers.cookie",
    "res.headers['set-cookie']",
  ],
  // Final review A-I2: a failed query's bound values (coordinates, heart
  // rate, chat text) never reach the logs, whichever key the error is under.
  serializers: {
    err: errorLogSerializer,
    error: errorLogSerializer,
  },
  ...(isProduction
    ? {}
    : {
        transport: {
          target: "pino-pretty",
          options: { colorize: true },
        },
      }),
});
