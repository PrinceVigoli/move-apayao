import Toybox.Graphics;
import Toybox.Lang;
import Toybox.Time;
import Toybox.Time.Gregorian;
import Toybox.WatchUi;

// One screen: "MOVE Wellness", then "Sharing" / "Not linked", the pairing code while pairing,
// and the time the last summary was sent. Neutral black and white: no alerts, no verdicts.
class MoveWellnessView extends WatchUi.View {

    private var _c as WellnessController;

    function initialize(controller as WellnessController) {
        View.initialize();
        _c = controller;
    }

    function onShow() as Void {
        _c.onShow();
    }

    function onHide() as Void {
        _c.onHide();
    }

    function onUpdate(dc as Graphics.Dc) as Void {
        dc.setColor(Graphics.COLOR_WHITE, Graphics.COLOR_BLACK);
        dc.clear();

        var w = dc.getWidth();
        var h = dc.getHeight();
        var cx = w / 2;
        var center = Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER;

        dc.drawText(cx, h * 18 / 100, Graphics.FONT_SMALL, str(Rez.Strings.AppName), center);

        var linked = _c.isLinked();
        dc.drawText(cx, h * 38 / 100, Graphics.FONT_MEDIUM,
            str(linked ? Rez.Strings.Sharing : Rez.Strings.NotLinked), center);

        if (linked) {
            dc.drawText(cx, h * 62 / 100, Graphics.FONT_TINY, lastSentLine(), center);
            return;
        }

        var state = _c.state;
        var code = _c.code;
        if (state == WellnessController.STATE_SHOWING_CODE && code != null) {
            dc.drawText(cx, h * 58 / 100, Graphics.FONT_LARGE, code, center);
            drawHint(dc, h * 78 / 100, Rez.Strings.EnterCode);
        } else if (state == WellnessController.STATE_NO_SERVER) {
            drawHint(dc, h * 64 / 100, Rez.Strings.ServerNotSet);
        } else if (state == WellnessController.STATE_UNAVAILABLE) {
            drawHint(dc, h * 64 / 100, Rez.Strings.NotAvailable);
        } else if (state == WellnessController.STATE_NO_CONNECTION) {
            drawHint(dc, h * 64 / 100, Rez.Strings.NoConnection);
        } else {
            drawHint(dc, h * 64 / 100, Rez.Strings.GettingCode);
        }
    }

    // FONT_TINY, wrapped to the inner 70% of the round screen (at most two lines) so it is not
    // clipped at the edges of the 208x208 display.
    private function drawHint(dc as Graphics.Dc, y as Number, id) as Void {
        var w = dc.getWidth();
        var font = Graphics.FONT_TINY;
        var text = str(id);
        var lineH = dc.getFontHeight(font);
        var wrapped = Graphics.fitTextToArea(text, font, w * 70 / 100, lineH * 2, true);
        if (wrapped == null) {
            wrapped = text;
        }
        dc.drawText(w / 2, y, font, wrapped,
            Graphics.TEXT_JUSTIFY_CENTER | Graphics.TEXT_JUSTIFY_VCENTER);
    }

    private function lastSentLine() as String {
        var sec = WellnessApi.getLastSent();
        if (sec == null) {
            return str(Rez.Strings.NotSentYet);
        }
        var info = Gregorian.info(new Time.Moment(sec), Time.FORMAT_SHORT);
        return str(Rez.Strings.LastSent) + " "
            + (info.hour as Number).format("%02d") + ":" + (info.min as Number).format("%02d");
    }

    private function str(id) as String {
        return WatchUi.loadResource(id) as String;
    }
}
