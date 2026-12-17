import Toybox.Lang;
import Toybox.WatchUi;

// Buttons. Nothing is needed during a shift: the background service runs on its own.
// SELECT (START): retry getting a pairing code now.
// MENU (long-press UP): unlink this watch, after a confirmation.
class MoveWellnessDelegate extends WatchUi.BehaviorDelegate {

    private var _c as WellnessController;

    function initialize(controller as WellnessController) {
        BehaviorDelegate.initialize();
        _c = controller;
    }

    function onSelect() as Boolean {
        _c.retryNow();
        return true;
    }

    function onMenu() as Boolean {
        if (!_c.isLinked()) {
            return false;
        }
        WatchUi.pushView(
            new WatchUi.Confirmation(WatchUi.loadResource(Rez.Strings.ConfirmUnlink) as String),
            new UnlinkConfirmationDelegate(_c),
            WatchUi.SLIDE_IMMEDIATE
        );
        return true;
    }
}

class UnlinkConfirmationDelegate extends WatchUi.ConfirmationDelegate {

    private var _c as WellnessController;

    function initialize(controller as WellnessController) {
        ConfirmationDelegate.initialize();
        _c = controller;
    }

    function onResponse(response) as Boolean {
        if (response == WatchUi.CONFIRM_YES) {
            _c.unlink();
        }
        return true;
    }
}
