/**
 * Pure rules for the E-Jeep Driver "Driver wellness" screen (Part 13,
 * Task 31): which state to show, the consent note, pairing-code input and
 * formatting, error copy and the last-24-hours list; and the Trike build's
 * delete-only row and screen for data left from e-jeep driving. Kept free of React
 * Native imports so it can be unit tested with node:test.
 *
 * Monitoring only: nothing here (or on the screen) judges the numbers. No
 * alerts, prompts or verdict words, just times and beats per minute.
 */
import { isOfflineFailure } from "./offline-errors";

// --- Consent note -----------------------------------------------------------------

/**
 * The version of the consent note bundled in this build. It must equal the
 * server's `WELLNESS_CONSENT_VERSION`; the app only offers "Turn on" when the
 * server asks for exactly this version, so a driver never agrees to a note
 * they were not shown.
 */
export const WELLNESS_CONSENT_VERSION = "2026-12-18";

/**
 * The consent note (spec 2026-12-14 "What each person sees", item 1; Part 13;
 * "Anonymous statistics" from spec 2026-12-18).
 * DRAFT 2026-12-18: the project team and the DPO approve the final wording.
 * To change it, edit the text and bump WELLNESS_CONSENT_VERSION together
 * with the server's constant.
 */
export const WELLNESS_CONSENT_NOTE: {
  title: string;
  intro: string;
  points: readonly { label: string; text: string }[];
} = {
  title: "Driver wellness (optional)",
  intro:
    "You can choose to share heart-rate summaries from your Garmin watch with MOVE Apayao. It is optional and off unless you turn it on. Saying no has no effect on your work or your account.",
  points: [
    {
      label: "What is collected",
      text: "Heart-rate summaries from your watch, about every 5 minutes: the average, lowest and highest heart rate and the number of readings. Only while you are online.",
    },
    {
      label: "Why",
      text: "So the project team can check on drivers' wellbeing during the pilot. It is for monitoring only: it never sends you alerts, never blocks your runs and never acts on your account.",
    },
    {
      label: "Who sees it",
      text: "You, here in the app, and only the MOVE Apayao administrators who have been given wellness access. Every time they look, it is recorded in the audit log.",
    },
    { label: "How long it is kept", text: "30 days. Then it is deleted." },
    {
      label: "Anonymous statistics",
      text: "Before your summaries are deleted, they may be combined with at least two other drivers' data into anonymous monthly statistics (for example, average heart rate by time of day) for the project's DOST reporting. These statistics never name or identify you, are kept after your data is deleted, and cannot be traced back to you.",
    },
    {
      label: "Your choice",
      text: "You can turn it off at any time on this screen. Turning it off deletes your wellness data and disconnects your watch.",
    },
  ],
};

// --- Screen state -----------------------------------------------------------------

/** The subset of the server's `MyWellness` the screen reads. */
export interface MyWellnessLike {
  enabled: boolean;
  consentVersion: string;
  consent: { consented: boolean; current: boolean };
  linked: boolean;
  pairingPending: boolean;
  summaries: readonly WellnessSummaryLike[];
}

export interface WellnessSummaryLike {
  windowStart: string;
  windowEnd: string;
  avgBpm: number;
  minBpm: number;
  maxBpm: number;
  sampleCount: number;
  receivedAt: string;
}

export type WellnessScreenState =
  /** The global switch is off: nothing is collected; delete still offered when there is data to delete. */
  | { kind: "off"; canDelete: boolean }
  /** Show the consent note. `outdated`: agreed before, the note has changed since. */
  | { kind: "consent"; outdated: boolean }
  /** The server wants a note version this build doesn't have: update the app. */
  | { kind: "update_app"; canDelete: boolean }
  /** Consented, no watch: the steps and the code input. */
  | { kind: "link" }
  /** A code was accepted; the watch hasn't collected its token yet. */
  | { kind: "waiting" }
  /** A watch is linked and sharing. `newWatchPending`: a second watch's code was accepted. */
  | { kind: "linked"; newWatchPending: boolean };

/**
 * Which state the screen shows for the status fetched this session. Order:
 * switch off, then consent (an outdated consent stops sharing, so it comes
 * before linked), then linked, waiting, link.
 */
export function wellnessScreenState(w: MyWellnessLike, bundledVersion = WELLNESS_CONSENT_VERSION): WellnessScreenState {
  const hasData = w.consent.consented || w.linked || w.pairingPending;
  if (!w.enabled) return { kind: "off", canDelete: hasData };
  if (!w.consent.consented || !w.consent.current) {
    if (w.consentVersion !== bundledVersion) return { kind: "update_app", canDelete: hasData };
    return { kind: "consent", outdated: w.consent.consented };
  }
  if (w.linked) return { kind: "linked", newWatchPending: w.pairingPending };
  if (w.pairingPending) return { kind: "waiting" };
  return { kind: "link" };
}

/** Poll every 5 s while the watch is collecting its token (contract: pollIntervalSeconds 5). */
export const WELLNESS_PENDING_POLL_MS = 5_000;
/** Consecutive failed attempts after which polling stops until the driver taps "Try again" (M1). */
export const WELLNESS_POLL_MAX_FAILURES = 3;

/**
 * The status query's refetch interval. Polls only while a code waits for the
 * watch, and stops once the last fetch failed (its retries included) or
 * after WELLNESS_POLL_MAX_FAILURES failures in a row: a failed refetch keeps
 * the old `pairingPending: true`, which would otherwise poll forever.
 */
export function wellnessRefetchInterval(
  w: MyWellnessLike | undefined,
  fetchState: { status?: string; failureCount?: number } = {},
): number | false {
  if (!w || !w.enabled) return false;
  if (fetchState.status === "error") return false;
  if ((fetchState.failureCount ?? 0) >= WELLNESS_POLL_MAX_FAILURES) return false;
  return w.pairingPending ? WELLNESS_PENDING_POLL_MS : false;
}

/** The driver has something stored: consent, a linked watch or a pending code. */
export function hasWellnessData(w: MyWellnessLike): boolean {
  return w.consent.consented || w.linked || w.pairingPending;
}

/**
 * The Profile row (Part 13 + controller ruling I1): E-Jeep build, an e-jeep
 * driver, status fetched this session, and either the switch is on or the
 * driver has data, so "Turn off and delete" stays reachable while the
 * switch is off.
 */
export function showWellnessProfileRow(input: {
  appVariant: string;
  serviceClass: string | null | undefined;
  wellness: MyWellnessLike | undefined;
}): boolean {
  const w = input.wellness;
  if (input.appVariant !== "ejeep" || input.serviceClass !== "ejeep" || !w) return false;
  return w.enabled || hasWellnessData(w);
}

/** What happened to a code that was waiting for the watch (M2). */
export type PairingOutcome = "linked" | "expired" | null;

/**
 * Compares the previous status with the new one: a pending code that is
 * gone either linked a watch (a new `linkedAt`) or expired (codes last 10
 * minutes; the server drops `pairingPending` at expiry).
 */
export function pairingOutcome(
  prev: { pairingPending: boolean; linkedAt: string | null } | null,
  next: { pairingPending: boolean; linked: boolean; linkedAt: string | null },
): PairingOutcome {
  if (!prev || !prev.pairingPending || next.pairingPending) return null;
  if (next.linked && next.linkedAt !== prev.linkedAt) return "linked";
  return "expired";
}

export const PAIRING_EXPIRED_MESSAGE = "The code expired. Get a new code on your watch.";

/** The Profile row's status text. "Paused": the switch is off (the driver's data is kept). */
export function wellnessRowStatus(w: MyWellnessLike): string {
  const s = wellnessScreenState(w);
  switch (s.kind) {
    case "off":
      return "Paused";
    case "linked":
      return "Sharing";
    case "waiting":
      return "Linking watch";
    case "link":
      return "Watch not linked";
    default:
      return "Off";
  }
}

// --- Pairing code -----------------------------------------------------------------

/** The watch's code alphabet: no 0/O, 1/I/L (server `lib/wellness.ts`). */
export const PAIRING_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const PAIRING_CODE_LENGTH = 6;
const CODE_RE = new RegExp(`^[${PAIRING_CODE_ALPHABET}]{${PAIRING_CODE_LENGTH}}$`);

/**
 * What the input box keeps: upper case, without spaces, dashes or other
 * separators, at most 6 characters. Letters and digits outside the alphabet
 * are kept so `pairingCodeProblem` can explain them.
 */
export function normalisePairingCodeInput(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, PAIRING_CODE_LENGTH);
}

export function isCompletePairingCode(code: string): boolean {
  return CODE_RE.test(code);
}

/** Why the typed code can't be sent yet, or null when it can. */
export function pairingCodeProblem(code: string): string | null {
  if (/[^A-Z0-9]/.test(code)) return "Use only the letters and numbers shown on your watch.";
  if (/[01OIL]/.test(code)) return "Codes never use 0, O, 1, I or L. Check the code on your watch.";
  if (code.length < PAIRING_CODE_LENGTH) return `Type all ${PAIRING_CODE_LENGTH} characters shown on your watch.`;
  if (!isCompletePairingCode(code)) return "Use only the letters and numbers shown on your watch.";
  return null;
}

/** "ABC DEF": easier to compare with the watch. */
export function formatPairingCode(code: string): string {
  return code.length > 3 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/** Spelled out for screen readers: "A, B, C, 2, 3, 4". */
export function pairingCodeA11yLabel(code: string): string {
  return code.split("").join(", ");
}

// --- Errors -----------------------------------------------------------------------

/** "delete": the Trike build's "Delete my wellness data" (the same DELETE as "withdraw"). */
export type WellnessAction = "consent" | "link" | "withdraw" | "delete" | "load";

export interface WellnessErrorView {
  title: string;
  message: string;
  /** Re-read the status (the server's answer shows it changed). */
  refetch: boolean;
}

/** Shown when the switch is off (409 WELLNESS_DISABLED and `enabled: false`) to a driver with consent or a watch. */
export const WELLNESS_OFF_MESSAGE =
  "MOVE Apayao has paused driver wellness for everyone. Nothing is being collected. Your choice and your watch link are kept, so sharing picks up again if it is turned back on.";

/** The same, for a driver who never turned sharing on (M4). */
export const WELLNESS_OFF_MESSAGE_NO_DATA =
  "MOVE Apayao has paused driver wellness for everyone. Nothing is being collected. You can turn sharing on once it is available again.";

export function wellnessOffMessage(hasData: boolean): string {
  return hasData ? WELLNESS_OFF_MESSAGE : WELLNESS_OFF_MESSAGE_NO_DATA;
}

function errorStatus(error: unknown): number | undefined {
  const s = (error as { status?: unknown } | null)?.status;
  return typeof s === "number" ? s : undefined;
}

function errorCode(error: unknown): string | undefined {
  const e = error as { data?: { code?: unknown }; response?: { data?: { code?: unknown } } } | null;
  const code = e?.data?.code ?? e?.response?.data?.code;
  return typeof code === "string" ? code : undefined;
}

const TRY_AGAIN: Record<WellnessAction, string> = {
  consent: "Could not turn on sharing",
  link: "Could not link your watch",
  withdraw: "Could not turn off sharing",
  delete: "Could not delete your wellness data",
  load: "Could not load driver wellness",
};

/** Friendly copy for a failed wellness request. */
export function wellnessErrorView(error: unknown, action: WellnessAction): WellnessErrorView {
  const title = TRY_AGAIN[action];
  if (isOfflineFailure(error)) {
    return { title, message: "You're offline. Try again when you have signal.", refetch: false };
  }
  const code = errorCode(error);
  const status = errorStatus(error);
  switch (code) {
    case "WELLNESS_DISABLED":
      // Consent is refused only to drivers without a current consent; link
      // needs one, so a link attempt means the driver has data.
      return { title: "Driver wellness is paused", message: wellnessOffMessage(action !== "consent"), refetch: true };
    case "WELLNESS_CONSENT_OUTDATED":
      return {
        title: "The wellness note has changed",
        message: "Please read the note again before turning sharing on.",
        refetch: true,
      };
    case "WELLNESS_CONSENT_REQUIRED":
      return { title, message: "Turn on wellness sharing first, then link your watch.", refetch: true };
    case "PAIRING_CODE_INVALID":
      return {
        title,
        message:
          status === 400
            ? `Type the ${PAIRING_CODE_LENGTH}-character code shown on your watch.`
            : "That code didn't work. It may have expired (codes last 10 minutes). Check the code on your watch, or open MOVE Wellness again for a new one.",
        refetch: false,
      };
    case "WELLNESS_EJEEP_ONLY":
      return { title, message: "Driver wellness is for e-jeep drivers only.", refetch: true };
    case "WELLNESS_RATE_LIMITED":
      return { title, message: "Too many tries. Wait 15 minutes, then try again.", refetch: false };
    default:
      break;
  }
  if (status === 429) return { title, message: "Too many tries. Wait a few minutes, then try again.", refetch: false };
  return { title, message: "Something went wrong. Please try again.", refetch: false };
}

// --- After turning it off ---------------------------------------------------------

/** What "Turn off and delete my wellness data" removed (DELETE /drivers/me/wellness). */
export const WELLNESS_DELETED_ITEMS: readonly string[] = [
  "All your heart-rate summaries",
  "The link to your watch (it stops sending)",
  "Any watch code you had entered",
  "Your agreement to share",
];

// --- Trike build: data left from e-jeep driving ---------------------------------------

/**
 * A driver moved from e-jeep to trike keeps their wellness data until they
 * delete it (owner decision: delete in the app, not on reclass). The Trike
 * build reads only the yes/no GET /drivers/me/wellness/leftover, fetched
 * each app session and never saved to disk (lib/query-persist-rules.ts), and
 * offers the same DELETE /drivers/me/wellness as "Turn off and delete".
 */
export interface WellnessLeftoverLike {
  hasData: boolean;
}

/** The Trike Profile row's status text. */
export const TRIKE_WELLNESS_ROW_STATUS = "Data from e-jeep driving — tap to delete";

/** The Trike screen's one line above the list of what is deleted. */
export const TRIKE_WELLNESS_INTRO =
  "Wellness sharing is only for e-jeep drivers in MOVE LGU Driver. You can delete the wellness data from your earlier e-jeep driving here.";

export const TRIKE_WELLNESS_NO_DATA = "You have no wellness data stored.";

export const TRIKE_WELLNESS_CONFIRM = {
  title: "Delete my wellness data?",
  message:
    "Your heart-rate summaries are deleted, your watch is disconnected and your agreement is withdrawn. This can't be undone.",
  cancel: "Keep it",
  confirm: "Delete",
} as const;

/**
 * Ruling C5: the delete-only wellness path (row and screen) is for the
 * C-trike build, and for an e-trike account in the LGU build (e-trike
 * accounts used the Trike build before, and wellness sharing stays e-jeep
 * only). An e-jeep account in the LGU build gets the sharing screen.
 */
export function wellnessDeleteOnly(appVariant: string, serviceClass: string | null | undefined): boolean {
  return appVariant === "trike" || serviceClass === "etrike";
}

/**
 * The delete-only Profile row (wellnessDeleteOnly): only when this session's
 * leftover check says there is data. Hidden before it answers, when it fails
 * and when it says no. An e-jeep account keeps its own row
 * (showWellnessProfileRow).
 */
export function showTrikeWellnessRow(input: { deleteOnly: boolean; leftover: WellnessLeftoverLike | undefined }): boolean {
  return input.deleteOnly && input.leftover?.hasData === true;
}

export type TrikeWellnessScreenState =
  | { kind: "loading" }
  /** The first check failed: the error and "Try again". */
  | { kind: "error" }
  /** Nothing stored: say so, no button. */
  | { kind: "none" }
  /** Data stored: the line, the list and "Delete my wellness data". */
  | { kind: "delete" }
  /** Deleted this session: the confirmation. */
  | { kind: "deleted" };

/**
 * Which state the Trike screen shows. `leftover` is this session's answer
 * (kept through a later failed refetch); `deleted` wins once the delete
 * succeeded, so the confirmation stays while the check refetches.
 */
export function trikeWellnessScreenState(input: {
  leftover: WellnessLeftoverLike | undefined;
  loadFailed: boolean;
  deleted: boolean;
}): TrikeWellnessScreenState {
  if (input.deleted) return { kind: "deleted" };
  if (!input.leftover) return input.loadFailed ? { kind: "error" } : { kind: "loading" };
  return input.leftover.hasData ? { kind: "delete" } : { kind: "none" };
}

// --- Last 24 hours ----------------------------------------------------------------

const MANILA_OFFSET_MS = 8 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function hourLabel(hour24: number): string {
  const h = ((hour24 % 24) + 24) % 24;
  const suffix = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12} ${suffix}`;
}

export interface WellnessHourRow {
  /** Manila hour start (ms since epoch), the React key. */
  key: number;
  /** "2 PM – 3 PM" (Manila). */
  label: string;
  avgBpm: number;
  minBpm: number;
  maxBpm: number;
  summaries: number;
  a11yLabel: string;
}

const DAY_MS = 24 * HOUR_MS;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Manila day number (days since epoch) of an instant. */
function manilaDay(ms: number): number {
  return Math.floor((ms + MANILA_OFFSET_MS) / DAY_MS);
}

/** "" for today, "Yesterday ", or "Dec 14 " for older hours (M5: a 24 h list covers the current hour twice). */
function dayPrefix(hourStartMs: number, nowMs: number): string {
  const diff = manilaDay(nowMs) - manilaDay(hourStartMs);
  if (diff <= 0) return "";
  if (diff === 1) return "Yesterday ";
  const d = new Date(hourStartMs + MANILA_OFFSET_MS);
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()} `;
}

/**
 * The last 24 h grouped by Manila clock hour, newest hour first: at most 25
 * rows instead of ~288 five-minute summaries. A summary belongs to the hour
 * of its last reading (`windowEnd - 1 ms`), so a 09:55–10:00 window is in
 * "9 AM – 10 AM" (M6). Hours before today (Manila) carry "Yesterday" or the
 * date (M5). The hour's average is weighted by each summary's readings.
 */
export function wellnessHourRows(summaries: readonly WellnessSummaryLike[], nowMs: number = Date.now()): WellnessHourRow[] {
  const groups = new Map<number, WellnessSummaryLike[]>();
  for (const s of summaries) {
    const end = Date.parse(s.windowEnd);
    if (!Number.isFinite(end)) continue;
    const local = end - 1 + MANILA_OFFSET_MS;
    const key = local - (((local % HOUR_MS) + HOUR_MS) % HOUR_MS) - MANILA_OFFSET_MS;
    const list = groups.get(key);
    if (list) list.push(s);
    else groups.set(key, [s]);
  }
  return [...groups.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([key, list]) => {
      const readings = list.reduce((n, s) => n + Math.max(1, s.sampleCount), 0);
      const avg = list.reduce((sum, s) => sum + s.avgBpm * Math.max(1, s.sampleCount), 0) / readings;
      const minBpm = Math.round(Math.min(...list.map((s) => s.minBpm)));
      const maxBpm = Math.round(Math.max(...list.map((s) => s.maxBpm)));
      const avgBpm = Math.round(avg);
      const startHour = new Date(key + MANILA_OFFSET_MS).getUTCHours();
      const label = `${dayPrefix(key, nowMs)}${hourLabel(startHour)} – ${hourLabel(startHour + 1)}`;
      const n = list.length;
      return {
        key,
        label,
        avgBpm,
        minBpm,
        maxBpm,
        summaries: n,
        a11yLabel: `${label.replace("–", "to")}: average ${avgBpm} beats per minute, lowest ${minBpm}, highest ${maxBpm}, from ${n} ${n === 1 ? "summary" : "summaries"}`,
      };
    });
}

/** "Last summary 3 min ago" for the newest summary, or null with none. Display only. */
export function lastSummaryAgo(summaries: readonly WellnessSummaryLike[], nowMs: number): string | null {
  let newest = -Infinity;
  for (const s of summaries) {
    const t = Date.parse(s.receivedAt);
    if (Number.isFinite(t) && t > newest) newest = t;
  }
  if (!Number.isFinite(newest)) return null;
  const minutes = Math.max(0, Math.floor((nowMs - newest) / 60_000));
  if (minutes < 1) return "Last summary just now";
  if (minutes < 60) return `Last summary ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  return `Last summary ${hours} ${hours === 1 ? "hour" : "hours"} ago`;
}
