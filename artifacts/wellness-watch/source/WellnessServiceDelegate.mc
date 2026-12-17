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
        var body = WellnessSummary.build(Time.now());
        if (body == null) {
            Background.exit(null);
            return;
        }
        _token = token;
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

    // 201 stored; 202 not stored (disabled, no_consent, not_eligible, offline, implausible,
    // duplicate): nothing to do. 401/403: the link is gone, clear the token so the watch
    // shows "Not linked" and pairs again. Anything else (incl. negative BLE codes): drop.
    function onSummaryResponse(responseCode, data) as Void {
        var result = "dropped";
        if (responseCode == 201) {
            Application.Storage.setValue(WellnessApi.KEY_LAST_SENT, Time.now().value());
            result = "stored";
        } else if (responseCode == 202) {
            result = "not_stored";
        } else if (WellnessApi.isAuthFailure(responseCode)) {
            // Only clear the token this request used; a new pairing may have replaced it meanwhile.
            var current = WellnessApi.getToken();
            if (current != null && _token != null && current.equals(_token)) {
                WellnessApi.clearLink();
            }
            result = "unlinked";
        }
        Background.exit({ "result" => result });
    }
}
