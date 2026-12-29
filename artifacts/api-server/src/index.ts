import app from "./app";
import { logger } from "./lib/logger";
import { startTripSweeper } from "./lib/trip-sweeper";
import { startTrackerSweeper } from "./lib/tracker-sweeper";
import { startQueueSweeper } from "./lib/terminal-queue-db";
import { notifyStaffOfMissedSos } from "./lib/sos-db";
import { purgeExpiredRefreshTokens } from "./lib/tokens";
import { validateRuntimeEnvironment } from "./lib/env";
import { startPushReceiptSweeper } from "./lib/push";
import { startChatRetentionSweeper } from "./lib/chat-db";
import { startWellnessRetentionSweeper } from "./lib/wellness-db";
import { stayUp } from "./lib/stay-up";
import { runExclusive } from "./lib/sweeper-lock";
import { TRACCAR_SECRET_MIN_LENGTH, traccarSecretTooShort } from "./lib/traccar";

validateRuntimeEnvironment();

if (traccarSecretTooShort(process.env.TRACCAR_FORWARD_SECRET)) {
  logger.warn(
    { minLength: TRACCAR_SECRET_MIN_LENGTH },
    "TRACCAR_FORWARD_SECRET is too short; the Traccar bridge stays disabled (503) until it is at least this long",
  );
}

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  stayUp();

  // An SOS that was saved right before this start: the office is told now.
  void notifyStaffOfMissedSos();

  // Background rescue loop for trips that couldn't be matched at booking
  // time (retries matching, expires stale requests). See lib/trip-sweeper.ts.
  startTripSweeper();
  startPushReceiptSweeper();
  // Opens/closes "tracker silent" and "power cut" alerts every 5 minutes.
  startTrackerSweeper();
  // Closes terminal queue entries that went out of radius or silent (30 s).
  startQueueSweeper();
  // Part 26: deletes trip chats 90 days after the trip ended (daily, hourly check).
  startChatRetentionSweeper();
  // Part 13: deletes wellness summaries after 30 days and expired watch
  // pairings (daily, hourly check), whether the feature is on or off.
  startWellnessRetentionSweeper();

  // Idempotent and cheap, so it runs at boot and hourly rather than on a
  // 24 h timer that every deploy restarts. One instance per pass.
  const purgeTokens = () => {
    runExclusive("refresh-token-purge", purgeExpiredRefreshTokens)
      .then((result) => {
        if (result.ran && result.value > 0) logger.info({ deleted: result.value }, "Purged expired refresh tokens");
      })
      .catch((error) => logger.error({ error }, "Failed to purge expired refresh tokens"));
  };
  purgeTokens();
  const tokenPurgeTimer = setInterval(purgeTokens, 60 * 60 * 1000);
  tokenPurgeTimer.unref();
});
