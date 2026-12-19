import Toybox.Application;
import Toybox.Background;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.System;
import Toybox.Time;

// Background service. The foreground registers a temporal event every 5 minutes
// (the Connect IQ minimum) while the watch is linked. Each run builds one summary,
// sends it once and exits. Missed or failed summaries are dropped, never queued.
(:background)
class WellnessServiceDelegate extends System.ServiceDelegate {

    private var _token as String or Null = null;
    private var _windowEndSec as Number or Null = null;

    function initialize() {
        ServiceDelegate.initialize();
    }

    function onTemporalEvent() as Void {
        var base = WellnessApi.baseUrl();
        var token = WellnessApi.getToken();
        if (base == null || token == null) {
            Background.exit(null);
            return;
        }
        var now = Time.now();
        var body = WellnessSummary.build(now, WellnessApi.getLastWindowEnd());
        if (body == null) {
            Background.exit(null);
            return;
        }
        _token = token;
        _windowEndSec = now.value();
        Communications.makeWebRequest(
            base + WellnessApi.PATH_SUMMARIES,
            body,
            {
                :method => Communications.HTTP_REQUEST_METHOD_POST,
                :headers => {
                    "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON,
                    WellnessApi.HEADER_AUTHORIZATION => WellnessApi.AUTH_SCHEME_PREFIX + token
                },
                :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
            },
            method(:onSummaryResponse)
        );
    }

    // 201 stored -> back to the 5-minute interval if backed off.
    // 202 not stored (disabled, no_consent, not_eligible, offline, implausible, duplicate):
    //     an idle reason (offline, disabled, no_consent, not_eligible; WellnessApi.isIdleReason)
    //     -> back off to 15 minutes; implausible / duplicate -> nothing to do.
    // 401 -> the link is gone: clear the token and stop the temporal event; the watch shows
    //     "Not linked" and pairs again when the driver opens the app.
    // Anything else (403, 429, 5xx, negative BLE codes): drop this summary, keep the token.
    //
    // The exit data mirrors what was written to Storage, so the foreground can apply it too
    // (MoveWellnessApp.onBackgroundData): "at" + "tok" after a 201 (lastSent and the token it
    // was sent with), "cleared" (the token) after a 401 cleared the link.
    function onSummaryResponse(responseCode, data) as Void {
        var result = "dropped";
        var exitData = {} as Dictionary;
        if (responseCode == 201 || responseCode == 202) {
            if (_windowEndSec != null) {
                Application.Storage.setValue(WellnessApi.KEY_LAST_WINDOW_END, _windowEndSec);
            }
        }
        if (responseCode == 201) {
            var sentSec = Time.now().value();
            Application.Storage.setValue(WellnessApi.KEY_LAST_SENT, sentSec);
            exitData["at"] = sentSec;
            exitData["tok"] = _token;
            if (WellnessApi.wantedInterval() != WellnessApi.TEMPORAL_INTERVAL_SEC) {
                WellnessApi.applyInterval(WellnessApi.TEMPORAL_INTERVAL_SEC);
            }
            result = "stored";
        } else if (responseCode == 202) {
            var reason = (data instanceof Dictionary) ? data["reason"] : null;
            if (WellnessApi.isIdleReason(reason)
                    && WellnessApi.wantedInterval() != WellnessApi.BACKOFF_INTERVAL_SEC) {
                WellnessApi.applyInterval(WellnessApi.BACKOFF_INTERVAL_SEC);
            }
            result = "not_stored";
        } else if (WellnessApi.isUnauthorized(responseCode)) {
            // Only clear the token this request used; a new pairing may have replaced it meanwhile.
            var current = WellnessApi.getToken();
            if (current != null && _token != null && current.equals(_token)) {
                WellnessApi.clearLink();
                exitData["cleared"] = _token;
                // NEEDS DEVICE CHECK: deleteTemporalEvent() from the background process is
                // believed to be allowed. If it is not, the event keeps firing (each run exits at
                // once because there is no token) until the foreground start-up sync deletes it.
                Background.deleteTemporalEvent();
            }
            result = "unlinked";
        }
        exitData["result"] = result;
        Background.exit(exitData);
    }
}
