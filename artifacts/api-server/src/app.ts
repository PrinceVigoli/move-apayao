import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import { errorLogSerializer, redactErrorForLog } from "./lib/log-redact";
import { generalLimiter, officeSosLimiter } from "./lib/rate-limit";
import { isPublicTripSharePath, parsePublicSiteOrigin, redactLogPath } from "./lib/trip-share";
import type { AuthenticatedRequest } from "./middlewares/auth";

const app: Express = express();

app.disable("x-powered-by");
app.use(cookieParser());

const trustProxyHops = Number(process.env.TRUST_PROXY_HOPS ?? 0);
if (!Number.isInteger(trustProxyHops) || trustProxyHops < 0 || trustProxyHops > 10) {
  throw new Error("TRUST_PROXY_HOPS must be an integer between 0 and 10");
}
if (trustProxyHops > 0) app.set("trust proxy", trustProxyHops);

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'; base-uri 'none'");
  if (process.env.NODE_ENV === "production") {
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  }
  next();
});

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          // No query string, and never a trip share token (review I1).
          url: redactLogPath(req.url),
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
      // pino-http replaces the logger's err serializer with its own unless
      // one is given here (final review A-I2: no query params in logs).
      err: errorLogSerializer,
    },
  }),
);

// Restrict cross-origin access to known frontends instead of reflecting any
// origin. Bearer-token auth means CSRF isn't the primary concern here, but a
// wide-open CORS policy still lets any website read this API's responses
// (including error bodies) from a victim's browser.
const allowedOrigins = (process.env.CORS_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const appCors = cors({
  origin: allowedOrigins.length > 0 ? allowedOrigins : false,
  credentials: true,
});

// Part 21: the public trip share read is called by the website's /t/<token>
// page only. It is allowed from PUBLIC_SITE_ORIGIN alone, with no
// credentials, and never through the app-wide list above.
const publicSiteOrigin = parsePublicSiteOrigin(process.env.PUBLIC_SITE_ORIGIN);
const publicCors = cors({
  origin: publicSiteOrigin ? [publicSiteOrigin] : false,
  credentials: false,
  methods: ["GET"],
});

app.use((req, res, next) => (isPublicTripSharePath(req.path) ? publicCors : appCors)(req, res, next));

app.use(express.json({ limit: "256kb" }));
app.use(express.urlencoded({ extended: true, limit: "64kb" }));

app.use("/api", generalLimiter, officeSosLimiter, router);

// Centralized error handler — must be registered last. Express 5 forwards
// rejected promises from async route handlers here automatically, so this
// is the single place that decides what an unhandled error looks like to a
// client, instead of leaving that to Express's default handler (whose
// stack-trace-leaking behavior depends on NODE_ENV being set correctly in
// every deploy environment).
app.use((err: unknown, req: Request, res: Response, _next: NextFunction): void => {
  const authReq = req as AuthenticatedRequest;
  req.log?.error(
    // Redacted before pino-http's own error serializer flattens the cause
    // chain, so the database's own message (e.g. "deadlock detected") stays.
    { err: redactErrorForLog(err), userId: authReq.user?.id, path: redactLogPath(req.originalUrl), method: req.method },
    "Unhandled error",
  );
  if (res.headersSent) return;
  res.status(500).json({ error: "Internal server error" });
});

export default app;
