import { rateLimit, type RateLimitRequestHandler } from "express-rate-limit";
import { getRedis } from "./redis";
import { RateLimitStore, askRedis } from "./rate-limit-store";
import { logger } from "./logger";
import type { AuthenticatedRequest } from "../middlewares/auth";
import type { Request } from "express";
import { signInRateKey } from "./sign-in";
import { isOfficeSosRequest, isSosLimiterExempt } from "./sos";
import { STAFF_REFRESH_COOKIE, verifyAccessToken } from "./tokens";
import { publicShareRateKey } from "./trip-share";
import { readWellnessDeviceAuthorization, wellnessIngestRateKey } from "./wellness";

// Only back the limiter with Redis if Redis is actually configured. Without
// this check, getRedis() returns a no-op stub (see lib/redis.ts) whose calls
// always resolve `null` — rate-limit-redis expects real Redis replies, so
// every single request would throw inside the rate-limit middleware before
// ever reaching a route. Falling back to express-rate-limit's default
// in-memory store keeps local dev (and any single-instance deployment)
// working with no Redis at all; it just won't share limits across instances.
const REDIS_CONFIGURED = !!process.env.REDIS_URL;

if (!REDIS_CONFIGURED) {
  logger.warn(
    "REDIS_URL not set — rate limiting will use an in-memory store (per-process, not shared across instances)",
  );
}

const sendToRedis = askRedis((...args) => getRedis().call(...args));

/**
 * Rate limiter factory. Backed by Redis when available so limits are shared
 * across all server instances instead of resetting per process; falls back
 * to an in-memory store otherwise (see note above), also while Redis is away.
 */
function makeLimiter(
  namespace: string,
  windowMs: number,
  limit: number,
  /** true: per signed-in user (IP fallback); a function: a custom key; false: per IP. */
  byUser: boolean | ((req: Request) => string | Promise<string>) = false,
  /** JSON body for the 429, or a function that makes it; omitted, the library's default text is kept. */
  limitedBody?: Record<string, unknown> | ((req: Request) => Record<string, unknown>),
  /** Requests this limiter never counts or blocks. */
  skip?: (req: Request) => boolean,
): RateLimitRequestHandler {
  return rateLimit({
    ...(limitedBody ? { message: limitedBody } : {}),
    ...(skip ? { skip } : {}),
    windowMs,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    store: REDIS_CONFIGURED
      ? // Multiple limiters run on sensitive routes. A unique prefix keeps
        // the API-wide counter separate from the stricter auth/money counter
        // and prevents one request from incrementing the same Redis key twice.
        new RateLimitStore(`move-apayao:rate-limit:${namespace}:`, sendToRedis)
      : undefined,
    keyGenerator:
      typeof byUser === "function"
        ? byUser
        : byUser
          ? (req: Request) => (req as AuthenticatedRequest).user?.id ?? req.ip ?? "unknown"
          : undefined,
  });
}

const isOfficeSos = (req: Request): boolean =>
  isOfficeSosRequest(req.method, req.originalUrl, req.cookies?.[STAFF_REFRESH_COOKIE] !== undefined);

// General ceiling applied to the whole API.
// High enough for several drivers sharing carrier NAT while endpoint-specific
// limiters still protect expensive/sensitive operations.
// Driver SOS raise, cancel and location skip it (Part 17 / C16, review I4):
// an SOS must never get a 429 because other phones share the carrier NAT IP.
// The per-driver push throttle (lib/sos.ts) and sosLocationLimiter guard them.
// What an office asks about an SOS has a counter of its own, below.
export const generalLimiter = makeLimiter("general", 60_000, 600, false, undefined, (req) =>
  isSosLimiterExempt(req.method, req.originalUrl) || isOfficeSos(req),
);

/** The account of the sign-in, else the internet address. Asks no database: a forged sign-in counts for the address. */
async function officeKey(req: Request): Promise<string> {
  try {
    return `user:${(await verifyAccessToken(req.headers.authorization!.slice("Bearer ".length))).sub}`;
  } catch {
    return `ip:${req.ip ?? "unknown"}`;
  }
}

// The alarm of the offices, per account, so that nobody else at the same
// internet address can use it up: an open page asks about 6 times a minute,
// the page of an SOS about 20 times.
export const officeSosLimiter = makeLimiter("office-sos", 60_000, 600, officeKey, undefined, (req) => !isOfficeSos(req));

// Authenticated map/search reads are limited per account, not only per shared
// mobile IP, which avoids both location scraping and carrier-NAT false blocks.
export const readIntensiveLimiter = makeLimiter("read-intensive", 60_000, 60, true);

// Sign-ins, 10 a minute per name and internet address. An office and its
// visitors, or many phones of one carrier, share an address: who tries a
// password there must not keep the office out when a driver sends an SOS.
export const signInLimiter = makeLimiter("sign-in", 60_000, 10, (req) => signInRateKey(req.ip, req.body?.identifier));
// All names of one address together.
export const signInAddressLimiter = makeLimiter("sign-in-address", 60_000, 60);

// Tight limiter for money-moving / auth-adjacent endpoints: wallet top-up,
// NFC tap, registration. These are the highest-value targets for abuse
// (brute force, card draining, load generation) and deserve a much lower
// ceiling than general read traffic.
export const sensitiveActionLimiter = makeLimiter("sensitive", 60_000, 10, true);

// Part 15: pre-shift check submits, 10 a minute per driver. Every attempt is
// kept, so this stops a client stuck in a loop from filling the table and the
// admin day view. Its own counter, so walk-ins and top-ups don't share it.
export const shiftCheckLimiter = makeLimiter("shift-check", 60_000, 10, true);

// Part 9: report downloads, 10 a minute per admin. A year-long report reads
// every trip of the year, so a double-clicking or looping client must not
// queue dozens of them.
export const reportDownloadLimiter = makeLimiter("report-download", 60_000, 10, true, {
  error: "Too many report downloads. Wait a minute and try again.",
});

// Part 19: a driver's trip history export, 10 an hour per driver. Each one
// reads a whole period of the driver's trips and renders a file.
export const driverTripExportLimiter = makeLimiter("driver-trip-export", 60 * 60_000, 10, true, {
  error: "Too many downloads. Try again later.",
  code: "EXPORT_RATE_LIMITED",
});

// Part 20: a passenger's receipt PDFs and receipt emails, 30 an hour per user
// (shared). The JSON receipt is not limited: it is a cheap read.
export const receiptLimiter = makeLimiter("receipt", 60 * 60_000, 30, true, {
  error: "Too many receipt requests. Try again later.",
  code: "RECEIPT_RATE_LIMITED",
});

// Part 17: SOS live-location posts, 120 a minute per driver. The app sends
// one every 30 s, plus a burst when points queued without signal are sent;
// this only stops a client stuck in a loop. Raising and cancelling an SOS are
// exempt from the API-wide limiter and have no limiter of their own; the
// per-driver push throttle (lib/sos.ts) bounds the pushes.
export const sosLocationLimiter = makeLimiter("sos-location", 60_000, 120, true);

// Part 25: in-app navigation routes, 30 a minute per driver. A leg is
// fetched once plus reroutes (at most one every 15 s), so this only stops
// a client stuck in a loop from hammering OSRM. The coded 429 tells the app
// "keep the current route and retry later", not "navigation unavailable".
export const NAV_RATE_LIMITED_BODY = {
  error: "Too many route requests. Keep following the current route and try again shortly.",
  code: "NAV_RATE_LIMITED",
} as const;
export const navigationRouteLimiter = makeLimiter("navigation-route", 60_000, 30, true, NAV_RATE_LIMITED_BODY);

// Release 2: "+ 1 hopped on" and "− 1 got off", 120 a minute per driver. Its
// own counter: a whole e-jeep gets on at one stop, and a phone that was without
// signal sends its saved taps one after the other.
export const hopTapLimiter = makeLimiter("hop-tap", 60_000, 120, true, {
  error: "Too many taps at once. Try again in a minute.",
});

// Release 2: fare estimates, 30 a minute per passenger. Every new pair of
// places is a paid route from Google. Its own counter: the map's polls count
// in readIntensiveLimiter.
export const fareEstimateLimiter = makeLimiter("fare-estimate", 60_000, 30, true, {
  error: "Too many fare checks. Try again in a minute.",
  code: "FARE_RATE_LIMITED",
});

// Place search, 60 a minute per user, both questions together: every request to
// Google is paid. The app asks when someone stops typing for a moment, so this
// only stops a client stuck in a loop.
export const placeSearchLimiter = makeLimiter("place-search", 60_000, 60, true, {
  error: "Too many searches. Try again in a minute.",
  code: "PLACES_RATE_LIMITED",
});

// Release 2: chat photo uploads, 20 a minute per user, checked before any
// byte of the photo is read. The body is the chat's own rate answer, so the
// app waits and tries again.
export const chatPhotoLimiter = makeLimiter("chat-photo", 60_000, 20, true, (req) => {
  const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit?.resetTime;
  const seconds = resetTime ? Math.ceil((resetTime.getTime() - Date.now()) / 1000) : 60;
  return {
    error: "You're sending messages too fast. Wait a moment.",
    code: "CHAT_RATE_LIMITED",
    retryAfter: Math.min(60, Math.max(1, seconds)),
  };
});

// Part 21: creating a trip share link, 10 an hour per passenger. Each create
// rotates the link, so a client stuck in a loop would keep killing the link
// the family already has.
export const tripShareCreateLimiter = makeLimiter("trip-share-create", 60 * 60_000, 10, true, {
  error: "Too many share links. Try again later.",
  code: "SHARE_RATE_LIMITED",
});

// Part 21: the public share page, 120 a minute per IP and token. The page
// polls every 10 s, so this leaves room for a household behind one IP. The
// key hashes the token (lib/trip-share.ts), so the raw link never reaches
// Redis.
export const publicTripShareLimiter = makeLimiter(
  "trip-share-public",
  60_000,
  120,
  (req) => publicShareRateKey(req.ip, String(req.params.token ?? "")),
  { error: "Too many requests. Try again shortly." },
);

// Part 21: the public share page per IP across all tokens, below the API-wide
// ceiling, so one address cannot walk through guessed tokens quickly. Tokens
// are 256-bit random, so this is defence in depth, not the protection.
export const publicTripShareIpLimiter = makeLimiter("trip-share-public-ip", 60_000, 300, false, {
  error: "Too many requests. Try again shortly.",
});

// Part 13 wellness (watch endpoints have no account; drivers sit behind
// carrier NAT, so the per-IP ceilings leave room for several watches).
const WELLNESS_RATE_LIMITED_BODY = {
  error: "Too many requests. Try again later.",
  code: "WELLNESS_RATE_LIMITED",
} as const;

// A watch asks for a pairing code only when it is not linked: 20 per 10 min per IP.
export const wellnessPairingCreateLimiter = makeLimiter(
  "wellness-pairing-create",
  10 * 60_000,
  20,
  false,
  WELLNESS_RATE_LIMITED_BODY,
);

// The watch polls its pairing every 5 s while the code is on screen: 120 a minute per IP.
export const wellnessPairingPollLimiter = makeLimiter("wellness-pairing-poll", 60_000, 120, false, WELLNESS_RATE_LIMITED_BODY);

// Typing a watch code: 10 tries per 15 min per driver, so codes can't be walked.
export const wellnessLinkLimiter = makeLimiter("wellness-link", 15 * 60_000, 10, true, WELLNESS_RATE_LIMITED_BODY);

// One summary every 5 min per watch; 20 a minute per device token (keyed by a
// hash, so the raw token never reaches Redis), IP when there is no token.
export const wellnessIngestLimiter = makeLimiter(
  "wellness-ingest",
  60_000,
  20,
  (req) => {
    const token = readWellnessDeviceAuthorization(req.headers.authorization);
    return token ? wellnessIngestRateKey(token) : `ip:${req.ip ?? "unknown"}`;
  },
  WELLNESS_RATE_LIMITED_BODY,
);
