import Toybox.Application;
import Toybox.Lang;
import Toybox.System;
import Toybox.WatchUi;

// Annotated (:background) because Connect IQ loads the AppBase in the background process too.
// getInitialView only ever runs in the foreground.
(:background)
class MoveWellnessApp extends Application.AppBase {

    private var _controller = null;

    function initialize() {
        AppBase.initialize();
    }

    function onStart(state) {
    }

    function onStop(state) {
    }

    function getInitialView() {
        var controller = new WellnessController();
        _controller = controller;
        // Foreground start-up: register, re-interval or delete the temporal event to match the
        // stored state (cleans up after a background 401, applies a 15-minute back-off).
        controller.syncTemporalEvent();
        return [new MoveWellnessView(controller), new MoveWellnessDelegate(controller)];
    }

    function getServiceDelegate() {
        return [new WellnessServiceDelegate()];
    }

    // The background service already wrote its result to Application.Storage (allowed from
    // API 3.2, the manifest minimum), and that stays the primary path. As a safeguard until a
    // device test confirms the foreground sees those writes, the exit data is applied here too
    // (see WellnessServiceDelegate.onSummaryResponse). Exit data saved while the app was
    // closed arrives when it next opens, possibly after a new pairing, so each value is only
    // applied to the token it was produced with. Then re-read and redraw.
    function onBackgroundData(data) {
        if (data instanceof Dictionary) {
            var token = WellnessApi.getToken();
            var cleared = data["cleared"];
            var at = data["at"];
            if (cleared instanceof String) {
                // 401: clear the link only if it is still the token that was refused.
                if (token != null && token.equals(cleared)) {
                    WellnessApi.clearLink();
                }
            } else if (at instanceof Number && token != null && token.equals(data["tok"])) {
                // 201: lastSent only moves forward.
                var last = WellnessApi.getLastSent();
                if (last == null || (at as Number) > last) {
                    Application.Storage.setValue(WellnessApi.KEY_LAST_SENT, at);
                }
            }
        }
        if (_controller != null) {
            _controller.refresh();
        }
        WatchUi.requestUpdate();
    }
}
