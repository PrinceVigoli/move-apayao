import Toybox.Lang;
import Toybox.Test;

// Unit tests for the summary maths in WellnessSummary (windowStartSec, aggregate).
// (:test) code is only compiled with `monkeyc -t`; run it with `monkeydo ... -t` (README §3).
// UNRUN: the Connect IQ SDK was not available when these were written.
// 1797235500 = 2026-12-14T08:05:00Z, 1797235800 = 2026-12-14T08:10:00Z.

(:test)
function summaryDropsNullAndOutOfRange(logger as Test.Logger) as Boolean {
    var s = 1797235500;
    var times = [s + 10, s + 20, s + 30, s + 40, s + 50, s + 60] as Array<Number>;
    var bpms = [null, 29, 221, 0, 30, 220] as Array<Number or Float or Null>;
    var result = WellnessSummary.aggregate(times, bpms, s, s + 300, s + 305);
    Test.assertMessage(result != null, "expected a summary: 30 and 220 are kept");
    var summary = result as Dictionary;
    Test.assertEqualMessage(2, summary["sampleCount"], "only 30 and 220 count");
    Test.assertEqualMessage(30, summary["minBpm"], "minBpm");
    Test.assertEqualMessage(220, summary["maxBpm"], "maxBpm");
    Test.assertMessage((summary["avgBpm"] as Double) == 125.0d, "avgBpm 125.0");
    return true;
}

(:test)
function summaryIsNullWithoutUsableSample(logger as Test.Logger) as Boolean {
    var s = 1797235500;
    var times = [s + 10, s + 20, s + 30, s + 40] as Array<Number>;
    var bpms = [null, 0, 29, 221] as Array<Number or Float or Null>;
    Test.assertMessage(WellnessSummary.aggregate(times, bpms, s, s + 300, s + 305) == null,
        "expected null when every sample is unusable");
    Test.assertMessage(
        WellnessSummary.aggregate([] as Array<Number>, [] as Array<Number or Float or Null>, s, s + 300, s + 305) == null,
        "expected null with no samples");
    return true;
}

(:test)
function summaryBodyHasTheSevenFieldsAndIsoTimes(logger as Test.Logger) as Boolean {
    var s = 1797235500;
    var times = [s + 60, s + 120, s + 180] as Array<Number>;
    var bpms = [70, 80, 90] as Array<Number or Float or Null>;
    var result = WellnessSummary.aggregate(times, bpms, s, s + 300, s + 305);
    Test.assertMessage(result != null, "expected a summary");
    var summary = result as Dictionary;
    Test.assertEqualMessage(7, summary.size(), "body has exactly the seven schema fields");
    Test.assertMessage("2026-12-14T08:05:00Z".equals(summary["windowStart"]), "windowStart ISO-8601");
    Test.assertMessage("2026-12-14T08:10:00Z".equals(summary["windowEnd"]), "windowEnd ISO-8601");
    Test.assertMessage("2026-12-14T08:10:05Z".equals(summary["sentAt"]), "sentAt ISO-8601");
    Test.assertEqualMessage(70, summary["minBpm"], "minBpm");
    Test.assertEqualMessage(90, summary["maxBpm"], "maxBpm");
    Test.assertEqualMessage(3, summary["sampleCount"], "sampleCount");
    var avg = summary["avgBpm"] as Double;
    Test.assertMessage(avg == 80.0d, "avgBpm 80.0");
    Test.assertMessage(70 <= avg && avg <= 90, "min <= avg <= max");
    return true;
}

(:test)
function summaryRoundsAverageToOneDecimalHalfUp(logger as Test.Logger) as Boolean {
    var s = 1797235500;
    // (70 + 71 + 71) / 3 = 70.67 -> 70.7
    var a = WellnessSummary.aggregate([s + 10, s + 20, s + 30] as Array<Number>,
        [70, 71, 71] as Array<Number or Float or Null>, s, s + 300, s + 305) as Dictionary;
    Test.assertMessage((a["avgBpm"] as Double) == 70.7d, "70.67 rounds to 70.7");
    // (80 + 81) / 2 = 80.5 exactly
    var b = WellnessSummary.aggregate([s + 10, s + 20] as Array<Number>,
        [80, 81] as Array<Number or Float or Null>, s, s + 300, s + 305) as Dictionary;
    Test.assertMessage((b["avgBpm"] as Double) == 80.5d, "80.5 stays 80.5");
    // (70 + 70 + 70 + 71) / 4 = 70.25 -> 70.3 (half up)
    var c = WellnessSummary.aggregate([s + 10, s + 20, s + 30, s + 40] as Array<Number>,
        [70, 70, 70, 71] as Array<Number or Float or Null>, s, s + 300, s + 305) as Dictionary;
    Test.assertMessage((c["avgBpm"] as Double) == 70.3d, "70.25 rounds half up to 70.3");
    return true;
}

(:test)
function summaryKeepsOnlySamplesInsideTheWindow(logger as Test.Logger) as Boolean {
    var s = 1797235500;
    var e = s + 300;
    // At windowStart (excluded), just after it, at windowEnd (included), after windowEnd.
    var times = [s, s + 1, e, e + 1] as Array<Number>;
    var bpms = [100, 60, 70, 200] as Array<Number or Float or Null>;
    var summary = WellnessSummary.aggregate(times, bpms, s, e, e + 5) as Dictionary;
    Test.assertEqualMessage(2, summary["sampleCount"], "only (start, end] counts");
    Test.assertEqualMessage(60, summary["minBpm"], "minBpm");
    Test.assertEqualMessage(70, summary["maxBpm"], "maxBpm");
    return true;
}

(:test)
function windowStartDefaultsToFiveMinutes(logger as Test.Logger) as Boolean {
    var now = 1797235800;
    Test.assertEqualMessage(now - 300, WellnessSummary.windowStartSec(now, null), "no previous window");
    return true;
}

(:test)
function windowStartClampsToLastWindowEnd(logger as Test.Logger) as Boolean {
    var now = 1797235800;
    Test.assertEqualMessage(now - 120, WellnessSummary.windowStartSec(now, now - 120), "starts at lastWindowEnd");
    Test.assertEqualMessage(now - 60, WellnessSummary.windowStartSec(now, now - 60), "exactly MIN_WINDOW_SEC is kept");
    return true;
}

(:test)
function windowStartSkipsAShortWindow(logger as Test.Logger) as Boolean {
    var now = 1797235800;
    Test.assertMessage(WellnessSummary.windowStartSec(now, now - 30) == null, "under 60 s is skipped");
    Test.assertMessage(WellnessSummary.windowStartSec(now, now) == null, "an empty window is skipped");
    return true;
}

(:test)
function windowStartIgnoresAnOutOfRangeLastWindowEnd(logger as Test.Logger) as Boolean {
    var now = 1797235800;
    Test.assertEqualMessage(now - 300, WellnessSummary.windowStartSec(now, now + 10), "lastWindowEnd in the future");
    Test.assertEqualMessage(now - 300, WellnessSummary.windowStartSec(now, now - 600), "lastWindowEnd older than 5 minutes");
    return true;
}

// Gap 11: the 202 reasons that switch the watch to the 15-minute back-off. The strings
// must match the server's IngestRejection values (artifacts/api-server/src/lib/wellness.ts).
(:test)
function idleReasonsAreTheServersIdleRejections(logger as Test.Logger) as Boolean {
    Test.assertMessage(WellnessApi.isIdleReason("offline"), "offline backs off");
    Test.assertMessage(WellnessApi.isIdleReason("disabled"), "disabled backs off");
    Test.assertMessage(WellnessApi.isIdleReason("no_consent"), "no_consent backs off");
    Test.assertMessage(WellnessApi.isIdleReason("not_eligible"), "not_eligible backs off");
    Test.assertMessage(!WellnessApi.isIdleReason("implausible"), "implausible keeps 5 minutes");
    Test.assertMessage(!WellnessApi.isIdleReason("duplicate"), "duplicate keeps 5 minutes");
    Test.assertMessage(!WellnessApi.isIdleReason("OFFLINE"), "reasons are case-sensitive");
    Test.assertMessage(!WellnessApi.isIdleReason(null), "no reason keeps 5 minutes");
    Test.assertMessage(!WellnessApi.isIdleReason(5), "a non-string keeps 5 minutes");
    return true;
}
