import Toybox.Background;
import Toybox.Communications;
import Toybox.Lang;
import Toybox.Time;
import Toybox.Timer;
import Toybox.WatchUi;

// Foreground state and pairing flow (Task 30 "Pairing flow"):
// 1. POST /wellness/pairings -> show the 6-character code.
// 2. The driver types it in the E-Jeep Driver app (Profile -> Driver wellness).
// 3. Poll GET /wellness/pairings/<id> with x-poll-secret until { status: "linked", deviceToken }.
// Pairing only runs while the app is open (polling every few seconds is not possible from the
// background, whose minimum interval is 5 minutes).
class WellnessController {

    enum {
        STATE_NO_SERVER,     // placeholder base URL: never send anything
        STATE_LINKED,        // token stored, background service sends summaries
        STATE_REQUESTING,    // asking the server for a pairing code
        STATE_SHOWING_CODE,  // code on screen, polling
        STATE_UNAVAILABLE,   // 409 (feature off) or 429: retry later
        STATE_NO_CONNECTION  // phone / network not reachable: retry later
    }

    var state = STATE_REQUESTING;
    var code as String or Null = null;

    private var _pairingId as String or Null = null;
    private var _pollSecret as String or Null = null;
    private var _deadlineSec = 0;
    private var _pollSec = WellnessApi.DEFAULT_POLL_SEC;
    private var _busy = false;
    private var _visible = false;
    private var _timer as Timer.Timer or Null = null;

    function initialize() {
        _timer = new Timer.Timer();
        refresh();
    }

    private function stopTimer() as Void {
        var t = _timer;
        if (t != null) {
            t.stop();
        }
    }

    // Re-read storage (the background may have cleared the token after a 401).
    function refresh() as Void {
        if (WellnessApi.baseUrl() == null) {
            state = STATE_NO_SERVER;
        } else if (WellnessApi.getToken() != null) {
            state = STATE_LINKED;
            clearPairing();
        } else if (state == STATE_LINKED || state == STATE_NO_SERVER) {
            state = STATE_REQUESTING;
            syncTemporalEvent();
            if (_visible) {
                startPairing(); // the link was cleared while the screen is open
            }
            return;
        }
        syncTemporalEvent();
    }

    function isLinked() as Boolean {
        return state == STATE_LINKED;
    }

    function onShow() as Void {
        _visible = true;
        refresh();
        if (state == STATE_SHOWING_CODE && _pairingId != null && Time.now().value() < _deadlineSec) {
            schedule(_pollSec);
        } else if (state != STATE_LINKED && state != STATE_NO_SERVER) {
            startPairing();
        }
    }

    function onHide() as Void {
        _visible = false;
        stopTimer();
    }

    // SELECT button: retry at once instead of waiting.
    function retryNow() as Void {
        if (state == STATE_UNAVAILABLE || state == STATE_NO_CONNECTION) {
            stopTimer();
            startPairing();
        }
    }

    // Long-press UP (menu) -> confirm -> unlink. Local only: the server device is revoked when
    // the driver turns wellness off in the app or links another watch.
    function unlink() as Void {
        stopTimer();
        WellnessApi.clearLink();
        clearPairing();
        state = STATE_REQUESTING;
        syncTemporalEvent();
        WatchUi.requestUpdate();
    }

    // The temporal event runs only while the watch is linked and a server is set, at the wanted
    // interval (5 min, or 15 min after a 202 idle reason). Runs at every foreground start-up, so it
    // also cleans up after a background 401 and applies a back-off the background could not.
    function syncTemporalEvent() as Void {
        var wanted = WellnessApi.baseUrl() != null && WellnessApi.getToken() != null;
        var registered = Background.getTemporalEventRegisteredTime();
        if (!wanted) {
            if (registered != null) {
                Background.deleteTemporalEvent();
            }
            return;
        }
        var interval = WellnessApi.wantedInterval();
        if (registered == null
                || !(registered instanceof Time.Duration)
                || (registered as Time.Duration).value() != interval) {
            WellnessApi.applyInterval(interval);
        }
    }

    // ---- pairing ----

    private function startPairing() as Void {
        var base = WellnessApi.baseUrl();
        if (base == null || _busy) {
            return;
        }
        clearPairing();
        state = STATE_REQUESTING;
        _busy = true;
        Communications.makeWebRequest(
            base + WellnessApi.PATH_PAIRINGS,
            {},
            {
                :method => Communications.HTTP_REQUEST_METHOD_POST,
                :headers => { "Content-Type" => Communications.REQUEST_CONTENT_TYPE_JSON },
                :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
            },
            method(:onPairingCreated)
        );
        WatchUi.requestUpdate();
    }

    function onPairingCreated(responseCode, data) as Void {
        _busy = false;
        if (responseCode == 201 && data instanceof Dictionary
                && data["pairingId"] instanceof String
                && data["code"] instanceof String
                && data["pollSecret"] instanceof String) {
            _pairingId = data["pairingId"] as String;
            _pollSecret = data["pollSecret"] as String;
            code = data["code"] as String;
            _pollSec = WellnessApi.DEFAULT_POLL_SEC;
            var interval = data["pollIntervalSeconds"];
            if (interval instanceof Number && interval >= WellnessApi.DEFAULT_POLL_SEC && interval <= WellnessApi.MAX_POLL_SEC) {
                _pollSec = interval as Number;
            }
            // Local deadline from the 10-minute TTL (avoids parsing expiresAt on the watch).
            _deadlineSec = Time.now().value() + WellnessApi.PAIRING_TTL_SEC - _pollSec;
            state = STATE_SHOWING_CODE;
            schedule(_pollSec);
        } else {
            failAndRetry(responseCode);
        }
        WatchUi.requestUpdate();
    }

    private function poll() as Void {
        var base = WellnessApi.baseUrl();
        if (base == null || _busy || _pairingId == null || _pollSecret == null) {
            return;
        }
        _busy = true;
        Communications.makeWebRequest(
            base + WellnessApi.PATH_PAIRINGS + "/" + _pairingId,
            null,
            {
                :method => Communications.HTTP_REQUEST_METHOD_GET,
                :headers => { WellnessApi.HEADER_POLL_SECRET => _pollSecret },
                :responseType => Communications.HTTP_RESPONSE_CONTENT_TYPE_JSON
            },
            method(:onPollResponse)
        );
    }

    function onPollResponse(responseCode, data) as Void {
        _busy = false;
        if (state != STATE_SHOWING_CODE) {
            return; // unlinked or restarted meanwhile
        }
        if (responseCode == 200 && data instanceof Dictionary) {
            var status = data["status"];
            if (WellnessApi.POLL_LINKED.equals(status) && data["deviceToken"] instanceof String) {
                // Returned exactly once by the server: store it now.
                WellnessApi.saveToken(data["deviceToken"] as String);
                clearPairing();
                state = STATE_LINKED;
                syncTemporalEvent();
            } else if (WellnessApi.POLL_PENDING.equals(status)) {
                pollAgainOrRestart();
            } else {
                // expired, linked_elsewhere_or_used, or unknown: start again with a new code.
                startPairing();
            }
        } else if (responseCode == 404) {
            startPairing();
        } else {
            // 429, network error or other: keep the code while it is still valid.
            pollAgainOrRestart();
        }
        WatchUi.requestUpdate();
    }

    private function pollAgainOrRestart() as Void {
        if (Time.now().value() >= _deadlineSec) {
            startPairing();
        } else {
            schedule(_pollSec);
        }
    }

    private function failAndRetry(responseCode) as Void {
        clearPairing();
        state = (responseCode instanceof Number && responseCode < 0) ? STATE_NO_CONNECTION : STATE_UNAVAILABLE;
        schedule(WellnessApi.RETRY_SEC);
    }

    private function schedule(seconds as Number) as Void {
        stopTimer();
        var t = _timer;
        if (_visible && t != null) {
            t.start(method(:onTimer), seconds * 1000, false);
        }
    }

    function onTimer() as Void {
        if (state == STATE_SHOWING_CODE) {
            pollAgainOrRestartNow();
        } else if (state == STATE_UNAVAILABLE || state == STATE_NO_CONNECTION) {
            startPairing();
        }
    }

    private function pollAgainOrRestartNow() as Void {
        if (Time.now().value() >= _deadlineSec) {
            startPairing();
        } else {
            poll();
        }
    }

    private function clearPairing() as Void {
        _pairingId = null;
        _pollSecret = null;
        code = null;
        _deadlineSec = 0;
    }
}
