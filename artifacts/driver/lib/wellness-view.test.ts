import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PAIRING_CODE_ALPHABET,
  WELLNESS_CONSENT_NOTE,
  WELLNESS_CONSENT_VERSION,
  WELLNESS_DELETED_ITEMS,
  WELLNESS_OFF_MESSAGE,
  WELLNESS_PENDING_POLL_MS,
  formatPairingCode,
  isCompletePairingCode,
  lastSummaryAgo,
  normalisePairingCodeInput,
  pairingCodeA11yLabel,
  pairingCodeProblem,
  showWellnessProfileRow,
  wellnessErrorView,
  wellnessHourRows,
  wellnessRefetchInterval,
  wellnessRowStatus,
  wellnessScreenState,
  withdrawConfirmed,
  type MyWellnessLike,
  type WellnessSummaryLike,
} from "./wellness-view";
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
    assert.equal(WELLNESS_CONSENT_VERSION, "2026-12-15");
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

  it("row status", () => {
    assert.equal(wellnessRowStatus(w()), "Off");
    assert.equal(wellnessRowStatus(w({ consented: true, current: true })), "Watch not linked");
    assert.equal(wellnessRowStatus(w({ consented: true, current: true, pairingPending: true })), "Linking watch");
    assert.equal(wellnessRowStatus(w({ consented: true, current: true, linked: true })), "Sharing");
    assert.equal(wellnessRowStatus(w({ consented: true, current: false, linked: true })), "Off");
  });
});

describe("showWellnessProfileRow", () => {
  it("only in the E-Jeep build, for an e-jeep driver, with the switch on", () => {
    const on = { enabled: true };
    assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: "ejeep", wellness: on }), true);
    assert.equal(showWellnessProfileRow({ appVariant: "trike", serviceClass: "ejeep", wellness: on }), false);
    for (const sc of ["ctrike", "etrike", null, undefined]) {
      assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: sc, wellness: on }), false, String(sc));
    }
    assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: "ejeep", wellness: { enabled: false } }), false);
    // Not fetched this session yet: hidden.
    assert.equal(showWellnessProfileRow({ appVariant: "ejeep", serviceClass: "ejeep", wellness: undefined }), false);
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

  it("switch off (409 WELLNESS_DISABLED): friendly, refetch", () => {
    for (const action of ["consent", "link"] as const) {
      const v = wellnessErrorView(api(409, "WELLNESS_DISABLED"), action);
      assert.equal(v.title, "Driver wellness is paused");
      assert.equal(v.message, WELLNESS_OFF_MESSAGE);
      assert.equal(v.refetch, true);
    }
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
    assert.match(wellnessErrorView(err, "withdraw").message, /offline/);
    setDeviceOffline(true);
    try {
      const abort = new Error("aborted");
      abort.name = "AbortError";
      assert.match(wellnessErrorView(abort, "withdraw").message, /offline/);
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
  it("confirmed only when nothing is left", () => {
    assert.equal(withdrawConfirmed(w()), true);
    assert.equal(withdrawConfirmed(w({ consented: true })), false);
    assert.equal(withdrawConfirmed(w({ linked: true })), false);
    assert.equal(withdrawConfirmed(w({ pairingPending: true })), false);
    assert.equal(withdrawConfirmed(w({ summaries: [summary("2026-12-16T02:00:00Z", 80, 70, 90)] })), false);
  });

  it("lists what was deleted", () => {
    const text = WELLNESS_DELETED_ITEMS.join(" ");
    assert.match(text, /heart-rate summaries/);
    assert.match(text, /watch/);
    assert.match(text, /agreement/);
  });
});

describe("wellnessHourRows", () => {
  it("groups by Manila hour, newest first, weighted average", () => {
    // 01:55Z = 09:55 Manila; 02:05Z and 02:10Z = 10:05 / 10:10 Manila.
    const rows = wellnessHourRows([
      summary("2026-12-16T01:55:00Z", 80, 70, 95),
      summary("2026-12-16T02:05:00Z", 90, 75, 110, 30),
      summary("2026-12-16T02:10:00Z", 84, 72, 100, 90),
    ]);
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

  it("labels midnight and noon, and a window ending on the hour belongs to the next hour", () => {
    const rows = wellnessHourRows([
      summary("2026-12-16T16:00:00Z", 70, 60, 80), // 00:00 Manila Dec 17
      summary("2026-12-16T04:30:00Z", 70, 60, 80), // 12:30 Manila
      summary("2026-12-16T15:59:00Z", 70, 60, 80), // 23:59 Manila
    ]);
    assert.deepEqual(rows.map((r) => r.label), ["12 AM – 1 AM", "11 PM – 12 AM", "12 PM – 1 PM"]);
  });

  it("skips unparseable times and handles none", () => {
    assert.deepEqual(wellnessHourRows([]), []);
    assert.equal(wellnessHourRows([summary("2026-12-16T02:00:00Z", 1, 1, 1), { ...summary("2026-12-16T02:00:00Z", 1, 1, 1), windowEnd: "bad" }]).length, 1);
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
