import { z } from "zod";
import { parsePublicSiteOrigin } from "./trip-share";

const nonLocalHttpsUrl = z
  .string()
  .url()
  .refine((value) => value.startsWith("https://"), "must use HTTPS")
  .refine((value) => {
    const host = new URL(value).hostname.toLowerCase();
    return (
      host !== "localhost" &&
      host !== "127.0.0.1" &&
      !host.endsWith(".ngrok-free.app") &&
      !host.endsWith(".ngrok-free.dev")
    );
  }, "must use a permanent public hostname, not localhost or ngrok");

const productionSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535),
  DATABASE_URL: z.string().url().refine((value) => value.startsWith("postgres"), "must be PostgreSQL"),
  REDIS_URL: z.string().url().refine((value) => value.startsWith("redis"), "must be Redis"),
  JWT_SECRET: z.string().min(32),
  CORS_ALLOWED_ORIGINS: z.string().min(1).refine(
    (value) => value.split(",").every((origin) => nonLocalHttpsUrl.safeParse(origin.trim()).success),
    "must contain only permanent HTTPS origins",
  ),
  GOOGLE_MAPS_SERVER_API_KEY: z.string().min(20),
  SMTP_HOST: z.string().min(1),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535),
  SMTP_USER: z.string().min(1),
  SMTP_PASS: z.string().min(8),
  SMTP_FROM: z.string().min(3),
  PASSWORD_RESET_URL_BASE: nonLocalHttpsUrl,
  GIS_SERVICE_URL: z.string().url(),
  GIS_SERVICE_TOKEN: z.string().min(32),
  // Optional self-hosted OSRM (infra/osrm). Empty or unset: travelled km comes
  // from GPS points only, and there is no c-trike fare when Google gives no
  // road. A value that is set must be a URL, so a typo fails the boot instead
  // of silently disabling both.
  OSRM_URL: z.union([z.literal(""), z.string().url()]).optional(),
  // Part 21: the website origin for trip share links (<origin>/t/<token>) and
  // the only CORS origin of the public share read. Optional so a deploy
  // without it still boots (sharing then answers 503), but a value that is
  // set must be a permanent HTTPS origin with no path.
  PUBLIC_SITE_ORIGIN: z
    .union([
      z.literal(""),
      nonLocalHttpsUrl.refine((value) => parsePublicSiteOrigin(value) !== null, "must be an origin with no path"),
    ])
    .optional(),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10),
  TRIP_PROXIMITY_ENFORCEMENT: z.literal("true"),
  TRIP_LOCATION_MAX_AGE_MS: z.coerce.number().int().min(30_000).max(900_000),
  TRIP_PICKUP_RADIUS_M: z.coerce.number().int().min(100).max(5_000),
  TRIP_DROPOFF_RADIUS_M: z.coerce.number().int().min(100).max(10_000),
  TRIP_MIN_DURATION_SECONDS: z.coerce.number().int().min(0).max(900),
  PILOT_BOOKING_MODE: z.literal("point_to_point"),
  // Legacy guards: reporting no longer reads these (lib/manila-time.ts is the
  // single source of Manila time). Kept so a deploy env that sets anything
  // else fails loudly instead of being silently ignored.
  REPORTING_TIME_ZONE: z.literal("Asia/Manila"),
  REPORTING_UTC_OFFSET: z.literal("+08:00"),
});

/** Fail fast before accepting traffic with an incomplete production config. */
export function validateRuntimeEnvironment(): void {
  if (process.env.NODE_ENV !== "production") return;

  const parsed = productionSchema.safeParse(process.env);
  if (parsed.success) return;

  const details = parsed.error.issues
    .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
    .join("; ");
  throw new Error(`Invalid production environment: ${details}`);
}
