import Toybox.Lang;
import Toybox.SensorHistory;
import Toybox.Time;
import Toybox.Time.Gregorian;

// Builds one heart-rate SUMMARY for the last 5 minutes. Raw samples never leave the watch:
// only avg, min, max and the sample count are sent.
(:background)
module WellnessSummary {

    // Returns the request body for POST /wellness/summaries, or null when there is nothing
    // to send (no history support, window too short, or no usable sample in the window).
    // The window is [max(now - 5 min, lastWindowEnd), now], so consecutive windows never overlap.
    function build(now as Time.Moment, lastWindowEnd as Number or Null) as Dictionary or Null {
        if (!(Toybox has :SensorHistory) || !(SensorHistory has :getHeartRateHistory)) {
            return null;
        }
        var nowSec = now.value();
        var startSec = nowSec - WellnessApi.SUMMARY_WINDOW_SEC;
        if (lastWindowEnd != null && lastWindowEnd > startSec && lastWindowEnd <= nowSec) {
            startSec = lastWindowEnd;
        }
        if (nowSec - startSec < WellnessApi.MIN_WINDOW_SEC) {
            return null;
        }

        var iter = SensorHistory.getHeartRateHistory({
            :period => new Time.Duration(nowSec - startSec),
            :order => SensorHistory.ORDER_NEWEST_FIRST
        });
        if (iter == null) {
            return null;
        }

        var count = 0;
        var sum = 0;
        var minBpm = 0;
        var maxBpm = 0;
        var sample = iter.next();
        while (sample != null) {
            var when = sample.when;
            if (when != null) {
                var t = when.value();
                if (t <= startSec) {
                    break; // newest first: everything after this belongs to an earlier window
                }
                var bpm = sample.data;
                if (t <= nowSec && bpm != null && bpm >= WellnessApi.MIN_BPM && bpm <= WellnessApi.MAX_BPM) {
                    var b = (bpm as Number or Float).toNumber();
                    if (count == 0 || b < minBpm) {
                        minBpm = b;
                    }
                    if (count == 0 || b > maxBpm) {
                        maxBpm = b;
                    }
                    sum += b;
                    count += 1;
                }
            }
            sample = iter.next();
        }
        if (count == 0) {
            return null;
        }

        // One decimal, rounded half up in integer arithmetic (all values are positive), then a
        // Double so it serialises as e.g. 82.4. min <= avg <= max still holds after rounding
        // because min and max are integers.
        var avgTenths = (sum * 10 + count / 2) / count;
        var avg = avgTenths.toDouble() / 10.0d;

        return {
            "windowStart" => isoUtc(new Time.Moment(startSec)),
            "windowEnd" => isoUtc(now),
            "avgBpm" => avg,
            "minBpm" => minBpm,
            "maxBpm" => maxBpm,
            "sampleCount" => count,
            "sentAt" => isoUtc(Time.now())
        };
    }

    // ISO 8601 UTC, e.g. 2026-12-16T01:59:00Z
    function isoUtc(m as Time.Moment) as String {
        var i = Gregorian.utcInfo(m, Time.FORMAT_SHORT);
        return Lang.format("$1$-$2$-$3$T$4$:$5$:$6$Z", [
            (i.year as Number).format("%04d"),
            (i.month as Number).format("%02d"),
            (i.day as Number).format("%02d"),
            (i.hour as Number).format("%02d"),
            (i.min as Number).format("%02d"),
            (i.sec as Number).format("%02d")
        ]);
    }
}
