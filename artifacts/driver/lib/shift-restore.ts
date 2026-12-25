/**
 * Restoring a saved shift after an app restart (review B3): the restore
 * re-runs go-online against the server and adopts the answer. Active work is
 * never stranded (rule 13): with work, or while it is unknown, broadcasting
 * continues whatever the server said.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export type RestoreServerResult = "ok" | "wrong_app" | "network" | "refused";

export const RESTORE_DECISIONS = [
  /** Server confirmed: broadcast and show online. */
  "resume",
  /** Not confirmed, with active work (or not known): broadcast locally only. */
  "resume_local",
  /** Idle and not confirmed: forget the saved shift, go offline (local-first). */
  "offline",
  /** 403 WRONG_SERVICE_APP: leave it to the gate, which clears the shift. */
  "wait_gate",
  /** No saved shift. */
  "none",
] as const;
export type RestoreDecision = (typeof RESTORE_DECISIONS)[number];

function statusOf(err: unknown): number | null {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : null;
}

export function restoreDecision(input: {
  saved: boolean;
  serverResult: RestoreServerResult;
  activeWork: boolean | "unknown";
}): RestoreDecision {
  if (!input.saved) return "none";
  switch (input.serverResult) {
    case "ok":
      return "resume";
    case "wrong_app":
      return "wait_gate";
    case "network":
    case "refused":
      return input.activeWork !== false ? "resume_local" : "offline";
  }
}

/**
 * The restore told the server the driver is available, then location
 * sharing would not start (seen on Android: expo-task-manager threw while
 * starting the background task). The app cannot show the driver online
 * without broadcasting, so an idle driver goes offline on the server too
 * ("offline"): never available on the server while the app shows offline.
 * Active work, or work not known yet, keeps the saved shift (rule 13) and
 * the driver is asked to go online again ("keep").
 */
export function restoreStartFailedAction(activeWork: boolean | "unknown"): "offline" | "keep" {
  return activeWork === false ? "offline" : "keep";
}

/**
 * The restore's go-online on the server: the fresh position first, because
 * the server refuses stale coordinates. On a weak signal either request can
 * hang for minutes and the shift can end meanwhile. Then nothing more is
 * sent, and an "available" already on its way is taken back once it has
 * settled, answered or not: it may reach the server after the go-offline.
 */
export async function bringBackOnServer(i: {
  sendPosition: () => Promise<unknown>;
  sendAvailable: () => Promise<unknown>;
  /** False once the saved shift should not be brought back now. */
  wanted: () => boolean;
  /** The shift was ended for good since the restore began. */
  ended: () => boolean;
  takeBack: () => Promise<unknown>;
}): Promise<{ stale: boolean; error: unknown }> {
  let error: unknown = null;
  try {
    await i.sendPosition();
    if (!i.wanted()) return { stale: true, error };
    try {
      await i.sendAvailable();
    } finally {
      if (i.ended()) await i.takeBack().catch(() => undefined);
    }
  } catch (e) {
    error = e;
  }
  return { stale: !i.wanted(), error };
}

/**
 * The server's answer to the restore's go-online, for restoreDecision. Any
 * other definite answer (an older server's 409 SHIFT_CHECK_REQUIRED
 * included) is a plain refusal.
 */
export function restoreServerResult(
  err: unknown,
  opts: { isWrongApp: (e: unknown) => boolean; isOffline: (e: unknown) => boolean },
): RestoreServerResult {
  if (err === null || err === undefined) return "ok";
  if (opts.isWrongApp(err)) return "wrong_app";
  const status = statusOf(err);
  if (opts.isOffline(err) || status === null || status >= 500) return "network";
  return "refused";
}
