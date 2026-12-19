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
    // Only reads the sensor; the maths is in windowStartSec and aggregate (unit-tested in
    // WellnessSummaryTest.mc).
    function build(now as Time.Moment, lastWindowEnd as Number or Null) as Dictionary or Null {
        if (!(Toybox has :SensorHistory) || !(SensorHistory has :getHeartRateHistory)) {
            return null;
        }
        var nowSec = now.value();
        var start = windowStartSec(nowSec, lastWindowEnd);
        if (start == null) {
            return null;
        }
        var startSec = start as Number;

        var iter = SensorHistory.getHeartRateHistory({
            :period => new Time.Duration(nowSec - startSec),
            :order => SensorHistory.ORDER_NEWEST_FIRST
        });
        if (iter == null) {
            return null;
        }

        // Outside an activity the watch records heart rate about once a minute or less, so
        // these arrays stay small (at most one entry per second of the window).
        var times = [] as Array<Number>;
        var bpms = [] as Array<Number or Float or Null>;
        var sample = iter.next();
        while (sample != null) {
            var when = sample.when;
            if (when != null) {
                var t = when.value();
                if (t <= startSec) {
                    break; // newest first: everything after this belongs to an earlier window
                }
                times.add(t);
                bpms.add(sample.data);
            }
            sample = iter.next();
        }
        return aggregate(times, bpms, startSec, nowSec, Time.now().value());
    }

    // Start of the next window (epoch seconds): now - 5 min, or lastWindowEnd when that lies
    // inside (now - 5 min, now]. Null when the window would be shorter than MIN_WINDOW_SEC
    // (two events fired close together).
    function windowStartSec(nowSec as Number, lastWindowEnd as Number or Null) as Number or Null {
        var startSec = nowSec - WellnessApi.SUMMARY_WINDOW_SEC;
        if (lastWindowEnd != null && lastWindowEnd > startSec && lastWindowEnd <= nowSec) {
            startSec = lastWindowEnd;
        }
        if (nowSec - startSec < WellnessApi.MIN_WINDOW_SEC) {
            return null;
        }
        return startSec;
    }

    // The summary body for the samples in (startSec, endSec]. times[i] (epoch seconds) belongs
    // to bpms[i]. Null, zero and out-of-range (MIN_BPM..MAX_BPM) readings are skipped. Returns
    // null when no usable reading is left. sentSec is the watch clock at send time.
    function aggregate(
        times as Array<Number>,
        bpms as Array<Number or Float or Null>,
        startSec as Number,
        endSec as Number,
        sentSec as Number
    ) as Dictionary or Null {
        var count = 0;
        var sum = 0;
        var minBpm = 0;
        var maxBpm = 0;
        var n = times.size() < bpms.size() ? times.size() : bpms.size();
        for (var i = 0; i < n; i++) {
            var t = times[i];
            var bpm = bpms[i];
            if (t > startSec && t <= endSec && bpm != null && bpm >= WellnessApi.MIN_BPM && bpm <= WellnessApi.MAX_BPM) {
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
            "windowEnd" => isoUtc(new Time.Moment(endSec)),
            "avgBpm" => avg,
            "minBpm" => minBpm,
            "maxBpm" => maxBpm,
            "sampleCount" => count,
            "sentAt" => isoUtc(new Time.Moment(sentSec))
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
