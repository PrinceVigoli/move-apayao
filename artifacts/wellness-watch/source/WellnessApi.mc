import Toybox.Application;
import Toybox.Background;
import Toybox.Lang;
import Toybox.Time;

// Server contract for the watch (Task 30 report, "Pairing flow" and "Watch ingest format").
// The contract is under review: endpoint paths, header names and limits live ONLY here.
(:background)
module WellnessApi {

    // ---- Endpoints (relative to the ApiBaseUrl property, which already ends in /api) ----
    // POST <base>/wellness/pairings            -> 201 { pairingId, code, pollSecret, expiresAt, pollIntervalSeconds }
    // GET  <base>/wellness/pairings/<id>       -> 200 { status: pending | linked | expired | linked_elsewhere_or_used }
    // POST <base>/wellness/summaries           -> 201 { stored: true } | 202 { stored: false, reason }
    const PATH_PAIRINGS = "/wellness/pairings";
    const PATH_SUMMARIES = "/wellness/summaries";

    // ---- Headers ----
    const HEADER_POLL_SECRET = "x-poll-secret";
    const HEADER_AUTHORIZATION = "Authorization";
    const AUTH_SCHEME_PREFIX = "Device ";

    // ---- Poll statuses ----
    const POLL_PENDING = "pending";
    const POLL_LINKED = "linked";
    const POLL_EXPIRED = "expired";
    const POLL_USED = "linked_elsewhere_or_used";

    // ---- Limits ----
    // Connect IQ temporal events cannot fire more often than every 5 minutes.
    const TEMPORAL_INTERVAL_SEC = 300;
    // After a 202 with an idle reason (see isIdleReason: feature switched off, no current
    // consent, not an e-jeep driver, or not on shift) the watch backs off to 15 minutes,
    // and returns to 5 minutes after the next 201.
    const BACKOFF_INTERVAL_SEC = 900;
    const REASON_OFFLINE = "offline";
    const REASON_DISABLED = "disabled";
    const REASON_NO_CONSENT = "no_consent";
    const REASON_NOT_ELIGIBLE = "not_eligible";
    // One summary covers at most the last 5 minutes (server allows a window of at most 10 minutes).
    // A window starts no earlier than the end of the last window sent, so windows never overlap.
    const SUMMARY_WINDOW_SEC = 300;
    // Skip a run whose window would be shorter than this (two events fired close together).
    const MIN_WINDOW_SEC = 60;
    // Server plausibility range. Samples outside it are treated as sensor noise and skipped.
    const MIN_BPM = 30;
    const MAX_BPM = 220;
    // Pairing codes expire 10 minutes after creation.
    const PAIRING_TTL_SEC = 600;
    const DEFAULT_POLL_SEC = 5;
    const MAX_POLL_SEC = 60;
    // Wait before asking for a new code after 409 / 429 / no connection.
    const RETRY_SEC = 60;

    // ---- Application.Storage keys ----
    const KEY_TOKEN = "deviceToken";
    const KEY_LAST_SENT = "lastSentAt";      // epoch seconds of the last summary the server stored (201)
    const KEY_LAST_WINDOW_END = "lastWindowEnd"; // epoch seconds: end of the last window the server answered (201/202)
    const KEY_INTERVAL = "intervalSec";      // wanted temporal interval: TEMPORAL_INTERVAL_SEC, or BACKOFF_INTERVAL_SEC after a 202 idle reason

    // ---- Build-time setting ----
    const PROPERTY_BASE_URL = "ApiBaseUrl";
    const PLACEHOLDER_HOST = "example.invalid";

    // The API base URL from resources/properties/properties.xml, without a trailing slash.
    // Null while the committed placeholder is still in place, so nothing is ever sent to it.
    function baseUrl() as String or Null {
        var url = Application.Properties.getValue(PROPERTY_BASE_URL);
        if (!(url instanceof String)) {
            return null;
        }
        var s = url as String;
        var len = s.length();
        if (len == 0 || s.find(PLACEHOLDER_HOST) != null) {
            return null;
        }
        var last = s.substring(len - 1, len);
        if (last != null && last.equals("/")) {
            var trimmed = s.substring(0, len - 1);
            if (trimmed != null) {
                s = trimmed;
            }
        }
        return s;
    }

    function getToken() as String or Null {
        var token = Application.Storage.getValue(KEY_TOKEN);
        if (token instanceof String && (token as String).length() > 0) {
            return token as String;
        }
        return null;
    }

    function saveToken(token as String) as Void {
        Application.Storage.setValue(KEY_TOKEN, token);
    }

    // Forget the link (unpair, or the server answered 401).
    function clearLink() as Void {
        Application.Storage.deleteValue(KEY_TOKEN);
        Application.Storage.deleteValue(KEY_LAST_SENT);
        Application.Storage.deleteValue(KEY_LAST_WINDOW_END);
        Application.Storage.deleteValue(KEY_INTERVAL);
    }

    // Only 401 means "this token is no longer valid". A 403 (e.g. from a proxy or WAF in front
    // of the API) keeps the token and the next run simply tries again.
    function isUnauthorized(responseCode) as Boolean {
        return responseCode == 401;
    }

    function getLastSent() as Number or Null {
        return storedNumber(KEY_LAST_SENT);
    }

    function getLastWindowEnd() as Number or Null {
        return storedNumber(KEY_LAST_WINDOW_END);
    }

    // True for a 202 reason that describes the driver's state rather than this one summary:
    // "offline", "disabled", "no_consent" or "not_eligible". Those last until the driver (or a
    // superadmin) acts, so the watch backs off. "implausible", "duplicate", null or anything
    // that is not a String keep the 5-minute interval.
    function isIdleReason(reason) as Boolean {
        if (!(reason instanceof String)) {
            return false;
        }
        return REASON_OFFLINE.equals(reason)
            || REASON_DISABLED.equals(reason)
            || REASON_NO_CONSENT.equals(reason)
            || REASON_NOT_ELIGIBLE.equals(reason);
    }

    // The interval the temporal event should use now (5 min, or 15 min after a 202 idle reason).
    function wantedInterval() as Number {
        var v = storedNumber(KEY_INTERVAL);
        if (v != null && v == BACKOFF_INTERVAL_SEC) {
            return BACKOFF_INTERVAL_SEC;
        }
        return TEMPORAL_INTERVAL_SEC;
    }

    // Store the wanted interval and (re-)register the temporal event with it. Called from the
    // background on 201 / 202 with an idle reason, and from the foreground sync. Re-registering from the
    // background is believed to be allowed but is UNVERIFIED on a device; the foreground
    // sync re-applies KEY_INTERVAL at every app start either way.
    function applyInterval(sec as Number) as Void {
        Application.Storage.setValue(KEY_INTERVAL, sec);
        Background.registerForTemporalEvent(new Time.Duration(sec));
    }

    function storedNumber(key as String) as Number or Null {
        var v = Application.Storage.getValue(key);
        if (v instanceof Number) {
            return v as Number;
        }
        return null;
    }
}
