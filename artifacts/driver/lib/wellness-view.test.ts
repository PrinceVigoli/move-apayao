import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PAIRING_CODE_ALPHABET,
  WELLNESS_CONSENT_NOTE,
  WELLNESS_CONSENT_VERSION,
  WELLNESS_DELETED_ITEMS,
  PAIRING_EXPIRED_MESSAGE,
  WELLNESS_OFF_MESSAGE,
  WELLNESS_OFF_MESSAGE_NO_DATA,
  WELLNESS_PENDING_POLL_MS,
  WELLNESS_POLL_MAX_FAILURES,
  TRIKE_WELLNESS_CONFIRM,
  TRIKE_WELLNESS_INTRO,
  TRIKE_WELLNESS_NO_DATA,
  TRIKE_WELLNESS_ROW_STATUS,
  formatPairingCode,
  isCompletePairingCode,
  lastSummaryAgo,
  normalisePairingCodeInput,
  pairingCodeA11yLabel,
  pairingCodeProblem,
  pairingOutcome,
  showTrikeWellnessRow,
  showWellnessProfileRow,
  trikeWellnessScreenState,
  wellnessErrorView,
  wellnessHourRows,
  wellnessOffMessage,
  wellnessRefetchInterval,
  wellnessRowStatus,
  wellnessDeleteOnly,
  wellnessScreenState,
  type MyWellnessLike,
  type WellnessSummaryLike,
} from "./wellness-view";
import { readFileSync } from "node:fs";
import { setDeviceOffline } from "./offline-errors";

function w(over: Partial<MyWellnessLike> & { consented?: boolean; current?: boolean } = {}): MyWellnessLike {
  const { consented = false, current = false, ...rest } = over;
  return {
    enabled: true,
    consentVersion: WELLNESS_CONSENT_VERSION,
    consent: { consented, current },
    linked: false,
    pairingPending: false,
    summaries: [],
    ...rest,
  };
}

function summary(windowEnd: string, avg: number, min: number, max: number, count = 60, receivedAt = windowEnd): WellnessSummaryLike {
  const end = Date.parse(windowEnd);
  return {
    windowStart: new Date(end - 5 * 60_000).toISOString(),
    windowEnd,
    avgBpm: avg,
    minBpm: min,
    maxBpm: max,
    sampleCount: count,
    receivedAt,
  };
}

describe("consent note", () => {
  it("matches the server's consent version", () => {
    assert.equal(WELLNESS_CONSENT_VERSION, "2026-12-18");
  });

  it("covers what, why, who, how long and the choice (spec item 1)", () => {
    const text = [WELLNESS_CONSENT_NOTE.intro, ...WELLNESS_CONSENT_NOTE.points.map((p) => `${p.label} ${p.text}`)].join(" ");
    assert.match(text, /heart-rate summaries/);
    assert.match(text, /only while you are online/i);
    assert.match(text, /wellbeing/);
    assert.match(text, /administrators who have been given wellness access/);
    assert.match(text, /audit log/);
    assert.match(text, /30 days/);
    assert.match(text, /optional/i);
    assert.match(text, /turn it off at any time/i);
    assert.match(text, /deletes your wellness data/);
  });

  it("tells the driver about the anonymous statistics, right after how long data is kept (spec 2026-12-18)", () => {
    const labels = WELLNESS_CONSENT_NOTE.points.map((p) => p.label);
    const at = labels.indexOf("Anonymous statistics");
    assert.ok(at >= 0, "an \"Anonymous statistics\" point");
    assert.equal(labels[at - 1], "How long it is kept");
    const text = WELLNESS_CONSENT_NOTE.points[at]!.text;
    assert.match(text, /at least two other drivers/);
    assert.match(text, /anonymous monthly statistics/);
    assert.match(text, /DOST reporting/);
    assert.match(text, /never name or identify you/);
    assert.match(text, /kept after your data is deleted/);
  });

  it("uses no verdict or alert wording (monitoring only)", () => {
    const all = JSON.stringify(WELLNESS_CONSENT_NOTE) + WELLNESS_OFF_MESSAGE + WELLNESS_DELETED_ITEMS.join(" ");
    for (const word of [/fatigue/i, /unwell/i, /tired/i, /danger/i, /warning:/i, /take a break/i, /unsafe/i]) {
      assert.doesNotMatch(all, word);
    }
  });
});

describe("wellnessScreenState", () => {
  it("switch off: off, delete offered only when there is something to delete", () => {
    assert.deepEqual(wellnessScreenState(w({ enabled: false })), { kind: "off", canDelete: false });
    assert.deepEqual(wellnessScreenState(w({ enabled: false, consented: true, current: true })), { kind: "off", canDelete: true });
    assert.deepEqual(wellnessScreenState(w({ enabled: false, linked: true })), { kind: "off", canDelete: true });
    assert.deepEqual(wellnessScreenState(w({ enabled: false, pairingPending: true })), { kind: "off", canDelete: true });
  });

  it("not consented: the consent note", () => {
    assert.deepEqual(wellnessScreenState(w()), { kind: "consent", outdated: false });
  });

  it("consented to an older note: the note again, before linked", () => {
    assert.deepEqual(wellnessScreenState(w({ consented: true, current: false, linked: true })), {
      kind: "consent",
      outdated: true,
    });
  });

  it("the server wants a note this build doesn't have: update the app", () => {
    assert.deepEqual(wellnessScreenState(w({ consentVersion: "2027-03-01" })), { kind: "update_app", canDelete: false });
    assert.deepEqual(wellnessScreenState(w({ consentVersion: "2027-03-01", consented: true, linked: true })), {
      kind: "update_app",
      canDelete: true,
    });
    // A current consent is not affected by the bundled version.
    assert.deepEqual(wellnessScreenState(w({ consentVersion: "2027-03-01", consented: true, current: true })), { kind: "link" });
  });

  it("consented: link, waiting, linked", () => {
    assert.deepEqual(wellnessScreenState(w({ consented: true, current: true })), { kind: "link" });
    assert.deepEqual(wellnessScreenState(w({ consented: true, current: true, pairingPending: true })), { kind: "waiting" });
    assert.deepEqual(wellnessScreenState(w({ consented: true, current: true, linked: true })), {
      kind: "linked",
      newWatchPending: false,
    });
    assert.deepEqual(wellnessScreenState(w({ consented: true, current: true, linked: true, pairingPending: true })), {
      kind: "linked",
      newWatchPending: true,
    });
  });

  it("refetches every 5 s only while a code waits for the watch", () => {
    assert.equal(WELLNESS_PENDING_POLL_MS, 5000);
    assert.equal(wellnessRefetchInterval(undefined), false);
    assert.equal(wellnessRefetchInterval(w({ consented: true, current: true })), false);
    assert.equal(wellnessRefetchInterval(w({ consented: true, current: true, pairingPending: true })), 5000);
    assert.equal(wellnessRefetchInterval(w({ enabled: false, pairingPending: true })), false);
  });

  it("M1: stops polling after a failed fetch or repeated failures", () => {
    const pending = w({ consented: true, current: true, pairingPending: true });
    assert.equal(WELLNESS_POLL_MAX_FAILURES, 3);
    assert.equal(wellnessRefetchInterval(pending, { status: "success", failureCount: 0 }), 5000);
    assert.equal(wellnessRefetchInterval(pending, { status: "success", failureCount: 2 }), 5000);
    assert.equal(wellnessRefetchInterval(pending, { status: "success", failureCount: 3 }), false);
    assert.equal(wellnessRefetchInterval(pending, { status: "error", failureCount: 1 }), false);
  });

  it("row status", () => {
    assert.equal(wellnessRowStatus(w()), "Off");
    assert.equal(wellnessRowStatus(w({ enabled: false, linked: true })), "Paused");
    assert.equal(wellnessRowStatus(w({ consented: true, current: true })), "Watch not linked");
    assert.equal(wellnessRowStatus(w({ consented: true, current: true, pairingPending: true })), "Linking watch");
    assert.equal(wellnessRowStatus(w({ consented: true, current: true, linked: true })), "Sharing");
    assert.equal(wellnessRowStatus(w({ consented: true, current: false, linked: true })), "Off");
  });
});

describe("showWellnessProfileRow", () => {
  it("only in the E-Jeep build, for an e-jeep driver, with the switch on", () => {
    const on = w();
    assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: "ejeep", wellness: on }), true);
    assert.equal(showWellnessProfileRow({ appVariant: "trike", serviceClass: "ejeep", wellness: on }), false);
    for (const sc of ["ctrike", "etrike", null, undefined]) {
      assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: sc, wellness: on }), false, String(sc));
    }
    // Not fetched this session yet: hidden.
    assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: "ejeep", wellness: undefined }), false);
  });

  it("I1: switch off → hidden without data, shown (Paused) with consent, a watch or a pending code", () => {
    assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: "ejeep", wellness: w({ enabled: false }) }), false);
    for (const off of [
      w({ enabled: false, consented: true, current: true }),
      w({ enabled: false, consented: true, current: false }),
      w({ enabled: false, linked: true }),
      w({ enabled: false, pairingPending: true }),
    ]) {
      assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: "ejeep", wellness: off }), true);
      assert.equal(wellnessRowStatus(off), "Paused");
    }
    // Never in the Trike build or for another class, even with data.
    const data = w({ enabled: false, linked: true });
    assert.equal(showWellnessProfileRow({ appVariant: "trike", serviceClass: "ejeep", wellness: data }), false);
    assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: "ctrike", wellness: data }), false);
  });
});

describe("pairingOutcome (M2)", () => {
  const T1 = "2026-12-16T01:00:00Z";
  const T2 = "2026-12-16T02:00:00Z";
  it("pending then gone without a new watch: expired", () => {
    assert.equal(pairingOutcome({ pairingPending: true, linkedAt: null }, { pairingPending: false, linked: false, linkedAt: null }), "expired");
    // Re-link of a second watch that expired: the old watch is still the linked one.
    assert.equal(pairingOutcome({ pairingPending: true, linkedAt: T1 }, { pairingPending: false, linked: true, linkedAt: T1 }), "expired");
    assert.match(PAIRING_EXPIRED_MESSAGE, /expired.*new code on your watch/);
  });
  it("pending then a new link: linked", () => {
    assert.equal(pairingOutcome({ pairingPending: true, linkedAt: null }, { pairingPending: false, linked: true, linkedAt: T2 }), "linked");
    assert.equal(pairingOutcome({ pairingPending: true, linkedAt: T1 }, { pairingPending: false, linked: true, linkedAt: T2 }), "linked");
  });
  it("nothing to report otherwise", () => {
    assert.equal(pairingOutcome(null, { pairingPending: false, linked: false, linkedAt: null }), null);
    assert.equal(pairingOutcome({ pairingPending: false, linkedAt: null }, { pairingPending: false, linked: false, linkedAt: null }), null);
    assert.equal(pairingOutcome({ pairingPending: true, linkedAt: null }, { pairingPending: true, linked: false, linkedAt: null }), null);
  });
});

describe("pairing code", () => {
  it("alphabet has no lookalikes", () => {
    assert.equal(PAIRING_CODE_ALPHABET.length, 31);
    for (const c of "01OIL") assert.equal(PAIRING_CODE_ALPHABET.includes(c), false, c);
  });

  it("normalises case, spaces and dashes and keeps 6 characters", () => {
    assert.equal(normalisePairingCodeInput("abc def"), "ABCDEF");
    assert.equal(normalisePairingCodeInput(" ab-c d-ef "), "ABCDEF");
    assert.equal(normalisePairingCodeInput("ABCDEFGH"), "ABCDEF");
    assert.equal(normalisePairingCodeInput("a.b_c"), "ABC");
    assert.equal(normalisePairingCodeInput(""), "");
  });

  it("complete only with 6 alphabet characters", () => {
    assert.equal(isCompletePairingCode("ABC234"), true);
    assert.equal(isCompletePairingCode("ABC23"), false);
    assert.equal(isCompletePairingCode("ABC2340"), false);
    assert.equal(isCompletePairingCode("ABCO23"), false);
    assert.equal(isCompletePairingCode("abc234"), false);
  });

  it("explains what is wrong", () => {
    assert.equal(pairingCodeProblem("ABC234"), null);
    assert.match(pairingCodeProblem("ABC")!, /all 6 characters/);
    assert.match(pairingCodeProblem("")!, /all 6 characters/);
    assert.match(pairingCodeProblem("AB0DEF")!, /never use 0, O, 1, I or L/);
    assert.match(pairingCodeProblem("ABL")!, /never use/);
    assert.match(pairingCodeProblem("ab cdef")!, /only the letters and numbers/);
  });

  it("formats for reading and for screen readers", () => {
    assert.equal(formatPairingCode("ABC234"), "ABC 234");
    assert.equal(formatPairingCode("AB"), "AB");
    assert.equal(pairingCodeA11yLabel("AB2"), "A, B, 2");
  });
});

describe("wellnessErrorView", () => {
  const api = (status: number, code?: string) => ({ status, data: code ? { error: "x", code } : { error: "x" } });

  it("switch off (409 WELLNESS_DISABLED): friendly, refetch; no 'kept' claim before consent (M4)", () => {
    for (const [action, message] of [
      ["consent", WELLNESS_OFF_MESSAGE_NO_DATA],
      ["link", WELLNESS_OFF_MESSAGE],
    ] as const) {
      const v = wellnessErrorView(api(409, "WELLNESS_DISABLED"), action);
      assert.equal(v.title, "Driver wellness is paused");
      assert.equal(v.message, message);
      assert.equal(v.refetch, true);
    }
    assert.equal(wellnessOffMessage(true), WELLNESS_OFF_MESSAGE);
    assert.equal(wellnessOffMessage(false), WELLNESS_OFF_MESSAGE_NO_DATA);
    assert.doesNotMatch(WELLNESS_OFF_MESSAGE_NO_DATA, /kept/);
  });

  it("outdated consent: read again, refetch", () => {
    const v = wellnessErrorView(api(409, "WELLNESS_CONSENT_OUTDATED"), "consent");
    assert.match(v.message, /read the note again/);
    assert.equal(v.refetch, true);
  });

  it("consent required on link: refetch", () => {
    assert.equal(wellnessErrorView(api(409, "WELLNESS_CONSENT_REQUIRED"), "link").refetch, true);
  });

  it("bad code: 400 vs 404 copy", () => {
    assert.match(wellnessErrorView(api(400, "PAIRING_CODE_INVALID"), "link").message, /6-character code/);
    const v = wellnessErrorView(api(404, "PAIRING_CODE_INVALID"), "link");
    assert.match(v.message, /didn't work/);
    assert.match(v.message, /10 minutes/);
    assert.equal(v.refetch, false);
  });

  it("rate limited", () => {
    assert.match(wellnessErrorView(api(429, "WELLNESS_RATE_LIMITED"), "link").message, /15 minutes/);
    assert.match(wellnessErrorView(api(429), "link").message, /Too many tries/);
  });

  it("e-jeep only", () => {
    assert.match(wellnessErrorView(api(403, "WELLNESS_EJEEP_ONLY"), "load").message, /e-jeep drivers only/);
  });

  it("offline", () => {
    const err = Object.assign(new TypeError("Network request failed"));
    assert.match(wellnessErrorView(err, "withdraw").message, /No signal/);
    setDeviceOffline(true);
    try {
      const abort = new Error("aborted");
      abort.name = "AbortError";
      assert.match(wellnessErrorView(abort, "withdraw").message, /No signal/);
    } finally {
      setDeviceOffline(false);
    }
  });

  it("anything else: generic, titled by action", () => {
    const v = wellnessErrorView(api(500), "withdraw");
    assert.equal(v.title, "Could not turn off sharing");
    assert.match(v.message, /try again/i);
    assert.equal(wellnessErrorView(null, "consent").title, "Could not turn on sharing");
  });

  it("reads the code from a response-shaped error too", () => {
    const v = wellnessErrorView({ response: { data: { code: "WELLNESS_DISABLED" } } }, "link");
    assert.equal(v.title, "Driver wellness is paused");
  });
});

describe("withdraw", () => {
  it("lists what was deleted", () => {
    const text = WELLNESS_DELETED_ITEMS.join(" ");
    assert.match(text, /heart-rate summaries/);
    assert.match(text, /watch/);
    assert.match(text, /agreement/);
  });
});

describe("wellnessHourRows", () => {
  // 2026-12-16 11:00 Manila.
  const NOW = Date.parse("2026-12-16T03:00:00Z");

  it("groups by Manila hour, newest first, weighted average", () => {
    // 01:55Z = 09:55 Manila; 02:05Z and 02:10Z = 10:05 / 10:10 Manila.
    const rows = wellnessHourRows(
      [
        summary("2026-12-16T01:55:00Z", 80, 70, 95),
        summary("2026-12-16T02:05:00Z", 90, 75, 110, 30),
        summary("2026-12-16T02:10:00Z", 84, 72, 100, 90),
      ],
      NOW,
    );
    assert.equal(rows.length, 2);
    assert.equal(rows[0].label, "10 AM – 11 AM");
    assert.equal(rows[0].avgBpm, Math.round((90 * 30 + 84 * 90) / 120)); // 86 (85.5 rounds up)
    assert.equal(rows[0].minBpm, 72);
    assert.equal(rows[0].maxBpm, 110);
    assert.equal(rows[0].summaries, 2);
    assert.equal(rows[1].label, "9 AM – 10 AM");
    assert.equal(rows[1].summaries, 1);
    assert.match(rows[1].a11yLabel, /9 AM to 10 AM: average 80 beats per minute, lowest 70, highest 95, from 1 summary$/);
  });

  it("M6: a window ending exactly on the hour is in the hour its readings were taken", () => {
    // 01:55–02:00Z = 09:55–10:00 Manila → "9 AM – 10 AM".
    const rows = wellnessHourRows([summary("2026-12-16T02:00:00Z", 80, 70, 90)], NOW);
    assert.deepEqual(rows.map((r) => r.label), ["9 AM – 10 AM"]);
    // One millisecond later starts the next hour.
    assert.deepEqual(wellnessHourRows([summary("2026-12-16T02:00:00.001Z", 80, 70, 90)], NOW).map((r) => r.label), ["10 AM – 11 AM"]);
  });

  it("labels midnight and noon (Dec 17 now)", () => {
    const now = Date.parse("2026-12-16T17:00:00Z"); // 01:00 Manila Dec 17
    const rows = wellnessHourRows(
      [
        summary("2026-12-16T16:05:00Z", 70, 60, 80), // 00:05 Manila Dec 17
        summary("2026-12-16T04:30:00Z", 70, 60, 80), // 12:30 Manila Dec 16
        summary("2026-12-16T16:00:00Z", 70, 60, 80), // ends 00:00 → 23:55–24:00 Dec 16
      ],
      now,
    );
    assert.deepEqual(rows.map((r) => r.label), ["12 AM – 1 AM", "Yesterday 11 PM – 12 AM", "Yesterday 12 PM – 1 PM"]);
  });

  it("M5: the current clock hour from yesterday is not a duplicate label", () => {
    // Now 10:20 Manila Dec 16; summaries at 10:05 Dec 15 and 10:05 Dec 16.
    const now = Date.parse("2026-12-16T02:20:00Z");
    const rows = wellnessHourRows(
      [summary("2026-12-15T02:05:00Z", 70, 60, 80), summary("2026-12-16T02:05:00Z", 72, 61, 82)],
      now,
    );
    assert.deepEqual(rows.map((r) => r.label), ["10 AM – 11 AM", "Yesterday 10 AM – 11 AM"]);
    assert.match(rows[1].a11yLabel, /^Yesterday 10 AM to 11 AM:/);
    // Older than yesterday: the date.
    const old = wellnessHourRows([summary("2026-12-14T02:05:00Z", 70, 60, 80)], now);
    assert.equal(old[0].label, "Dec 14 10 AM – 11 AM");
  });

  it("skips unparseable times and handles none", () => {
    assert.deepEqual(wellnessHourRows([], NOW), []);
    assert.equal(
      wellnessHourRows([summary("2026-12-16T02:00:00Z", 1, 1, 1), { ...summary("2026-12-16T02:00:00Z", 1, 1, 1), windowEnd: "bad" }], NOW).length,
      1,
    );
  });
});

describe("lastSummaryAgo", () => {
  const now = Date.parse("2026-12-16T03:00:00Z");
  it("newest received summary", () => {
    assert.equal(lastSummaryAgo([], now), null);
    assert.equal(
      lastSummaryAgo(
        [summary("2026-12-16T02:50:00Z", 80, 70, 90, 60, "2026-12-16T02:51:00Z"), summary("2026-12-16T02:55:00Z", 80, 70, 90, 60, "2026-12-16T02:57:00Z")],
        now,
      ),
      "Last summary 3 min ago",
    );
    assert.equal(lastSummaryAgo([summary("2026-12-16T02:59:40Z", 80, 70, 90)], now), "Last summary just now");
    assert.equal(lastSummaryAgo([summary("2026-12-16T01:00:00Z", 80, 70, 90)], now), "Last summary 2 hours ago");
    assert.equal(lastSummaryAgo([summary("2026-12-16T01:59:00Z", 80, 70, 90)], now), "Last summary 1 hour ago");
    // A receivedAt slightly ahead of the device clock reads "just now".
    assert.equal(lastSummaryAgo([summary("2026-12-16T03:01:00Z", 80, 70, 90)], now), "Last summary just now");
  });
});

describe("Delete-only path: wellness data left from e-jeep driving", () => {
  it("the Profile row shows only on the delete-only path when this session's check says there is data", () => {
    assert.equal(showTrikeWellnessRow({ deleteOnly: true, leftover: { hasData: true } }), true);
    assert.equal(showTrikeWellnessRow({ deleteOnly: true, leftover: { hasData: false } }), false);
    // Not answered yet, or the check failed: hidden.
    assert.equal(showTrikeWellnessRow({ deleteOnly: true, leftover: undefined }), false);
    // An e-jeep account in MOVE LGU Driver keeps its own row.
    assert.equal(showTrikeWellnessRow({ deleteOnly: false, leftover: { hasData: true } }), false);
    assert.equal(TRIKE_WELLNESS_ROW_STATUS, "Data from e-jeep driving — tap to delete");
  });

  it("screen state: loading, error, none, delete, then deleted", () => {
    assert.deepEqual(trikeWellnessScreenState({ leftover: undefined, loadFailed: false, deleted: false }), { kind: "loading" });
    assert.deepEqual(trikeWellnessScreenState({ leftover: undefined, loadFailed: true, deleted: false }), { kind: "error" });
    assert.deepEqual(trikeWellnessScreenState({ leftover: { hasData: false }, loadFailed: false, deleted: false }), { kind: "none" });
    assert.deepEqual(trikeWellnessScreenState({ leftover: { hasData: true }, loadFailed: false, deleted: false }), { kind: "delete" });
    // A later failed refetch keeps the answer already shown.
    assert.deepEqual(trikeWellnessScreenState({ leftover: { hasData: true }, loadFailed: true, deleted: false }), { kind: "delete" });
    // After a delete this session: the confirmation, even once the check says no.
    for (const leftover of [undefined, { hasData: true }, { hasData: false }]) {
      assert.deepEqual(trikeWellnessScreenState({ leftover, loadFailed: false, deleted: true }), { kind: "deleted" });
    }
  });

  it("copy: e-jeep only, deletable here, can't be undone; no data line", () => {
    assert.match(TRIKE_WELLNESS_INTRO, /only for e-jeep drivers in MOVE LGU Driver/);
    assert.match(TRIKE_WELLNESS_INTRO, /delete/);
    assert.equal(TRIKE_WELLNESS_NO_DATA, "You have no wellness data stored.");
    assert.match(TRIKE_WELLNESS_CONFIRM.message, /This can't be undone\./);
    assert.match(TRIKE_WELLNESS_CONFIRM.confirm, /Delete/);
  });

  it("a failed delete has its own title", () => {
    const v = wellnessErrorView({ status: 500, data: { error: "x" } }, "delete");
    assert.equal(v.title, "Could not delete your wellness data");
    assert.equal(v.message, "Something went wrong. Please try again.");
    setDeviceOffline(true);
    try {
      assert.match(wellnessErrorView(new TypeError("Network request failed"), "delete").message, /No signal/);
    } finally {
      setDeviceOffline(false);
    }
  });
});

describe("e-trike accounts in MOVE LGU Driver: delete-only wellness", () => {
  it("wellnessDeleteOnly: the C-trike build, or an e-trike account in the LGU build", () => {
    assert.equal(wellnessDeleteOnly("trike", "ctrike"), true);
    assert.equal(wellnessDeleteOnly("trike", undefined), true);
    assert.equal(wellnessDeleteOnly("ejeep", "etrike"), true);
    assert.equal(wellnessDeleteOnly("ejeep", "ejeep"), false);
    assert.equal(wellnessDeleteOnly("ejeep", null), false);
  });
  it("wiring: the Profile row and the screen pick the delete-only path from it", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
    const row = read("../components/WellnessProfileRow.tsx");
    assert.match(row, /if \(wellnessDeleteOnly\(APP_VARIANT, serviceClass\)\) return <TrikeRow serviceClass=\{serviceClass\} \/>;/);
    assert.match(row, /showTrikeWellnessRow\(\{ deleteOnly: true, leftover \}\)/);
    const screen = read("../app/wellness.tsx");
    assert.match(screen, /const deleteOnly = wellnessDeleteOnly\(APP_VARIANT, useDriverGate\(\)\.mode\);/);
    assert.match(screen, /\{deleteOnly \? \(\s*<TrikeWellnessBody/);
  });
});
