import Toybox.Application;
import Toybox.Lang;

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
    // One summary covers the last 5 minutes (server allows a window of at most 10 minutes).
    const SUMMARY_WINDOW_SEC = 300;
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
        if (s.length() == 0 || s.find(PLACEHOLDER_HOST) != null) {
            return null;
        }
        if (s.substring(s.length() - 1, s.length()).equals("/")) {
            s = s.substring(0, s.length() - 1);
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

    // Forget the link (unpair, or the server answered 401/403).
    function clearLink() as Void {
        Application.Storage.deleteValue(KEY_TOKEN);
        Application.Storage.deleteValue(KEY_LAST_SENT);
    }

    function isAuthFailure(responseCode as Number) as Boolean {
        return responseCode == 401 || responseCode == 403;
    }

    function getLastSent() as Number or Null {
        var v = Application.Storage.getValue(KEY_LAST_SENT);
        if (v instanceof Number) {
            return v as Number;
        }
        return null;
    }
}
