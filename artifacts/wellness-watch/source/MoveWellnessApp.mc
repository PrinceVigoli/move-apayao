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
        _controller = new WellnessController();
        return [new MoveWellnessView(_controller), new MoveWellnessDelegate(_controller)];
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
