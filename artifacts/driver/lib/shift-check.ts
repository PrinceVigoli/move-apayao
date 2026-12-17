/**
 * Pre-shift self-check in the driver apps (Part 15, Task 39).
 *
 * The check is an action precondition, not a gate (lib/driver-gates.ts):
 * tapping "Go online" opens the "Pre-shift check" screen when today's check
 * has not passed, and any SHIFT_CHECK_REQUIRED 409 (go-online, accept,
 * walk-up start, queue join, e-jeep boarding/start) opens it too. The server
 * decides what "today" is and whether the check is valid (rules 9, 10); the
 * Manila day here is used for display only.
 *
 * Kept free of React Native imports so it can be unit tested with node:test.
 */

export const SHIFT_CHECK_REQUIRED_CODE = "SHIFT_CHECK_REQUIRED";

// --- Copy (Part 15, verbatim where the plan gives it) -----------------------
export const SHIFT_CHECK_TITLE = "Pre-shift check";
export const SHIFT_CHECK_SUBMIT = "Submit";
export const SHIFT_CHECK_RETAKE = "Retake check";
export const SHIFT_CHECK_CLOSE = "Close";
export const SHIFT_CHECK_COMPLETE = "Check complete";
export const SHIFT_CHECK_GO_ONLINE = "Go online";
export const SHIFT_CHECK_FITNESS_FAIL =
  "Please don't drive today. Rest, and contact the MOVE Apayao office if you need help.";
export const SHIFT_CHECK_VEHICLE_FAIL =
  "Fix the problem before driving. You can report it in Report an issue.";
export const SHIFT_CHECK_DONE_LINE = "Today's check: done ✓";
export const SHIFT_CHECK_NOTE_LABEL = "Note (optional)";
export const SHIFT_CHECK_RATE_LIMITED = "Too many attempts. Wait a minute, then try again.";
export const SHIFT_CHECK_UNANSWERED = "Answer every item with Yes or No.";

/** Matches the server's note limit (Part 15). */
export const SHIFT_CHECK_NOTE_MAX = 300;

/** Automatic retries of one Submit tap, reusing its clientRequestId. */
export const SHIFT_CHECK_AUTO_RETRIES = 2;

// --- Why the screen opened ---------------------------------------------------

/**
 * What the driver was doing when the check was needed. Keyed on the action,
 * not on the server's message, which only speaks of going online.
 */
export const SHIFT_CHECK_REASONS = [
  "go_online",
  "restore",
  "accept",
  "walk_up",
  "queue_join",
  "run_control",
  "runs",
  "check",
] as const;
export type ShiftCheckReason = (typeof SHIFT_CHECK_REASONS)[number];

/** A route param back to a reason; anything unknown is a plain "check". */
export function parseShiftCheckReason(value: unknown): ShiftCheckReason {
  const v = Array.isArray(value) ? value[0] : value;
  return (SHIFT_CHECK_REASONS as readonly unknown[]).includes(v) ? (v as ShiftCheckReason) : "check";
}

/** The line under the title: why the check is asked for now. */
export function shiftCheckIntro(reason: ShiftCheckReason): string {
  switch (reason) {
    case "go_online":
      return "Complete today's pre-shift check before going online.";
    case "restore":
      return "A new day has started. Complete today's pre-shift check to keep getting work.";
    case "accept":
      return "Complete today's pre-shift check before accepting rides.";
    case "walk_up":
      return "Complete today's pre-shift check before starting a walk-up trip.";
    case "queue_join":
      return "Complete today's pre-shift check before joining the terminal queue.";
    case "run_control":
      return "Complete today's pre-shift check before starting a run.";
    case "runs":
      return "Complete today's pre-shift check before your first run.";
    case "check":
      return "Answer each item honestly before you drive.";
  }
}

/** Which generated mutation a SHIFT_CHECK_REQUIRED 409 came from. */
const MUTATION_REASONS: Record<string, ShiftCheckReason> = {
  updateDriverAvailability: "go_online",
  acceptTrip: "accept",
  startWalkUpTrip: "walk_up",
  joinTerminalQueue: "queue_join",
  controlFixedLoopRun: "run_control",
};

/**
 * The reason for a SHIFT_CHECK_REQUIRED 409 caught by the app-wide mutation
 * handler, from the generated mutation key. Null for go-online and restore,
 * whose caller (DriverStatusContext) opens the screen itself with the right
 * reason; "check" for any other mutation that gains the code later.
 */
export function shiftCheckReasonForMutation(mutationKey: readonly unknown[] | undefined): ShiftCheckReason | null {
  const head = mutationKey?.[0];
  if (typeof head !== "string") return "check";
  if (head === "updateDriverAvailability") return null;
  return MUTATION_REASONS[head] ?? "check";
}

// --- Errors -------------------------------------------------------------------

/** A generated-client ApiError carrying 409 SHIFT_CHECK_REQUIRED. */
export function isShiftCheckRequiredError(err: unknown): boolean {
  const e = err as { status?: unknown; data?: { code?: unknown } | null } | null;
  return e?.status === 409 && e?.data?.code === SHIFT_CHECK_REQUIRED_CODE;
}

function statusOf(err: unknown): number | null {
  const s = (err as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : null;
}

/**
 * Whether a failed submit may be sent again automatically with the same
 * clientRequestId: only when the outcome is unknown (no answer, or a 5xx), so
 * a replay of a request that did land returns the stored attempt.
 */
export function isRetryableSubmitError(err: unknown): boolean {
  const status = statusOf(err);
  return status === null || status >= 500;
}

// --- Answers --------------------------------------------------------------------

export interface ShiftCheckItemLike {
  id: string;
  group: string;
  label: string;
}

/** Answers so far. An item with no key is unanswered: nothing is pre-selected. */
export type ShiftCheckAnswers = Readonly<Record<string, boolean | undefined>>;

export interface AnswerValidation {
  /** Every item has a Yes or No. */
  complete: boolean;
  /** Unanswered item ids, in checklist order. */
  missing: string[];
  /** Items answered No, in checklist order. */
  failed: string[];
}

export function validateAnswers(
  items: readonly ShiftCheckItemLike[],
  answers: ShiftCheckAnswers,
): AnswerValidation {
  const missing: string[] = [];
  const failed: string[] = [];
  for (const item of items) {
    const a = answers[item.id];
    if (typeof a !== "boolean") missing.push(item.id);
    else if (!a) failed.push(item.id);
  }
  return { complete: items.length > 0 && missing.length === 0, missing, failed };
}

export interface ShiftCheckSubmitBody {
  answers: Record<string, boolean>;
  note?: string;
  clientRequestId: string;
}

/**
 * The POST body, or null while an item is unanswered or the note is too
 * long. Only the checklist's own ids are sent (the server rejects any other
 * key); the note is trimmed and left out when empty.
 */
export function buildSubmitBody(
  items: readonly ShiftCheckItemLike[],
  answers: ShiftCheckAnswers,
  note: string,
  clientRequestId: string,
): ShiftCheckSubmitBody | null {
  if (!validateAnswers(items, answers).complete) return null;
  const trimmed = note.trim();
  if (trimmed.length > SHIFT_CHECK_NOTE_MAX) return null;
  const out: Record<string, boolean> = {};
  for (const item of items) out[item.id] = answers[item.id] as boolean;
  return trimmed ? { answers: out, note: trimmed, clientRequestId } : { answers: out, clientRequestId };
}

/**
 * The guidance after a failed check (Part 15): the fitness line when any
 * fitness item is No, the vehicle line when any vehicle item is No, in that
 * order. Item ids the checklist does not know are ignored.
 */
export function failureMessages(
  items: readonly ShiftCheckItemLike[],
  failedItems: readonly string[],
): string[] {
  const groups = new Set(items.filter((i) => failedItems.includes(i.id)).map((i) => i.group));
  const out: string[] = [];
  if (groups.has("fitness")) out.push(SHIFT_CHECK_FITNESS_FAIL);
  if (groups.has("vehicle")) out.push(SHIFT_CHECK_VEHICLE_FAIL);
  return out;
}

/** What a screen reader announces when a check fails: the guidance, in order. */
export function failureAnnouncement(messages: readonly string[]): string {
  return ["Check not passed.", ...messages].join(" ");
}

/** The message for a submit that got no 2xx. */
export function submitErrorMessage(err: unknown, offlineMessage: string | null): string {
  if (offlineMessage) return offlineMessage;
  const status = statusOf(err);
  if (status === 429) return SHIFT_CHECK_RATE_LIMITED;
  const data = (err as { data?: { error?: unknown; missingItems?: unknown } | null } | null)?.data;
  if (status === 400 && Array.isArray(data?.missingItems) && data.missingItems.length > 0) {
    return SHIFT_CHECK_UNANSWERED;
  }
  if (typeof data?.error === "string" && data.error) return data.error;
  return "Could not send your check. Please try again.";
}

// --- Request ids (rule 6) -----------------------------------------------------

/**
 * Sends one Submit tap. A new clientRequestId is minted for the tap and
 * reused only for this tap's automatic retries (no answer or a 5xx), so a
 * retry of a request that landed is a replay (200 idempotentReplay). The next
 * Submit or Retake tap calls this again and gets a new id: reusing an id
 * would return the old attempt instead of storing the new answers.
 */
export async function submitOnce<T>(opts: {
  send: (clientRequestId: string) => Promise<T>;
  mint: () => string;
  retries?: number;
  wait?: (attempt: number) => Promise<void>;
  /** Stop retrying, e.g. the screen closed. */
  aborted?: () => boolean;
}): Promise<{ result: T; clientRequestId: string }> {
  const id = opts.mint();
  const retries = opts.retries ?? SHIFT_CHECK_AUTO_RETRIES;
  for (let attempt = 0; ; attempt++) {
    try {
      return { result: await opts.send(id), clientRequestId: id };
    } catch (e) {
      if (attempt >= retries || !isRetryableSubmitError(e) || opts.aborted?.()) throw e;
      await opts.wait?.(attempt);
      if (opts.aborted?.()) throw e;
    }
  }
}

// --- After a submit -----------------------------------------------------------

export interface ProfileShiftLike {
  isOnShift: boolean;
  isAvailable: boolean;
}

export type AfterPassAction = "continue_go_online" | "prompt_go_online" | "none";

/**
 * What the screen does after "Check complete".
 * - Opened by the driver's own "Go online" tap: carry on going online (Part
 *   15, "continues going online"); that tap is the request.
 * - Otherwise nothing is sent on its own. A pass after a hold leaves the
 *   driver unavailable, so when the app is offline, or the server profile
 *   (fetched after the submit) is off shift or unavailable with no active
 *   work, the screen offers a "Go online" button.
 * - With active work (or not known yet) the server makes the driver
 *   available again when the work ends; no prompt.
 */
export function afterPassAction(input: {
  reason: ShiftCheckReason;
  appOnline: boolean;
  profile: ProfileShiftLike | null;
  hasActiveWork: boolean | "unknown";
}): AfterPassAction {
  if (input.reason === "go_online") return "continue_go_online";
  if (!input.appOnline) return "prompt_go_online";
  if (input.hasActiveWork !== false) return "none";
  if (input.profile && (!input.profile.isOnShift || !input.profile.isAvailable)) return "prompt_go_online";
  return "none";
}

/**
 * After a failed check the server ends an idle driver's shift, or holds a
 * busy one (on shift, unavailable, work untouched). The app follows the
 * profile fetched after the submit: off shift there means local offline, with
 * nothing sent (the server already knows). On shift (held) keeps
 * broadcasting for the work (rule 13). No profile: keep, never guess.
 */
export function afterFailAction(input: {
  appOnline: boolean;
  profile: ProfileShiftLike | null;
}): "apply_server_offline" | "keep" {
  if (!input.appOnline || !input.profile) return "keep";
  return input.profile.isOnShift ? "keep" : "apply_server_offline";
}

// --- Go-online and restore ------------------------------------------------------

export interface ShiftCheckTodayLike {
  passed: boolean;
  checkedAt: string;
  failedItems?: readonly string[];
}

/**
 * Before going online: open the check unless this session's fresh GET says
 * today's latest attempt passed. When the GET itself failed ("unavailable")
 * go ahead: the server still refuses with 409 if the check is missing.
 */
export function goOnlinePreCheck(today: ShiftCheckTodayLike | null | "unavailable"): "proceed" | "open_check" {
  if (today === "unavailable") return "proceed";
  return today?.passed ? "proceed" : "open_check";
}

export type RestoreServerResult = "ok" | "shift_check_required" | "wrong_app" | "network" | "refused";

export type RestoreDecision =
  /** Server confirmed: broadcast and show online. */
  | "resume"
  /** 409, idle: the server ended the shift. Stay offline and open the check. */
  | "offline_open_check"
  /** 409 with active work (or not known): keep broadcasting for it, open the check. */
  | "resume_open_check"
  /** Network failure with active work (or not known): broadcast locally only. */
  | "resume_local"
  /** Idle and not confirmed: forget the saved shift, go offline (local-first). */
  | "offline"
  /** 403 WRONG_SERVICE_APP: leave it to the gate, which clears the shift. */
  | "wait_gate"
  /** No saved shift. */
  | "none";

/**
 * Review B3: restoring a saved shift after a restart re-runs go-online
 * against the server and adopts the answer. Active work is never stranded
 * (rule 13): with work, or while it is unknown, broadcasting continues
 * whatever the server said.
 */
export function restoreDecision(input: {
  saved: boolean;
  serverResult: RestoreServerResult;
  activeWork: boolean | "unknown";
}): RestoreDecision {
  if (!input.saved) return "none";
  const work = input.activeWork !== false;
  switch (input.serverResult) {
    case "ok":
      return "resume";
    case "wrong_app":
      return "wait_gate";
    case "shift_check_required":
      return work ? "resume_open_check" : "offline_open_check";
    case "network":
    case "refused":
      return work ? "resume_local" : "offline";
  }
}

/** The server's answer to the restore's go-online, for restoreDecision. */
export function restoreServerResult(
  err: unknown,
  opts: { isWrongApp: (e: unknown) => boolean; isOffline: (e: unknown) => boolean },
): RestoreServerResult {
  if (err === null || err === undefined) return "ok";
  if (isShiftCheckRequiredError(err)) return "shift_check_required";
  if (opts.isWrongApp(err)) return "wrong_app";
  const status = statusOf(err);
  if (opts.isOffline(err) || status === null || status >= 500) return "network";
  return "refused";
}

// --- Display ------------------------------------------------------------------

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;

/** YYYY-MM-DD in Asia/Manila (UTC+8, no DST). Display only. */
export function manilaDateOf(ms: number): string {
  return new Date(ms + MANILA_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * The Home "Today's check: done ✓" line: today's latest attempt passed, and
 * it is still the same Manila day on this phone (a screen left open past
 * midnight drops the line until the next fetch).
 */
export function showDoneLine(today: ShiftCheckTodayLike | null | undefined, nowMs: number): boolean {
  if (!today?.passed) return false;
  const at = Date.parse(today.checkedAt);
  return Number.isFinite(at) && manilaDateOf(at) === manilaDateOf(nowMs);
}

/**
 * E-Jeep: opening Runs before a shift opens the check once per app session
 * and Manila day, while offline with no run in progress, when this
 * session's GET says today's check has not passed.
 */
export function shouldPromptRunsCheck(input: {
  appOnline: boolean;
  busy: boolean;
  hasActiveWork: boolean | "unknown";
  today: ShiftCheckTodayLike | null | undefined;
  alreadyPromptedKey: string | null;
  promptKey: string;
}): boolean {
  if (input.appOnline || input.busy) return false;
  if (input.hasActiveWork !== false) return false;
  if (input.today === undefined) return false; // not fetched this session
  if (input.today?.passed) return false;
  return input.alreadyPromptedKey !== input.promptKey;
}
