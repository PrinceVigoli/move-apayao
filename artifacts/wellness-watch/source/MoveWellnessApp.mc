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

    // The background service already wrote its result to Application.Storage
    // (allowed from API 3.2, the manifest minimum). Just re-read and redraw.
    function onBackgroundData(data) {
        if (_controller != null) {
            _controller.refresh();
        }
        WatchUi.requestUpdate();
    }
}
