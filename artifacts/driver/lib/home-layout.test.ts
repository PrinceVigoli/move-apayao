/** The map-first Home shell: offsets, map padding, the details sheet (release 2, D05). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  HOME_GAP,

  TopBanners,
  homeBottomMaxHeight,
  homeBottomOffset,
  homeMapPadding,
  homeTopOffset,
  onlineSignShows,
  settleDetails,
  sheetProgress,
  stripButtonBeside,
} from "./home-layout";
import { onlineButtonLine } from "./trike-home";

const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

test("the top bar sits below the phone's bar, and the screens below each banner that shows", () => {
  assert.equal(homeTopOffset(32), 32 + HOME_GAP);

  const banners = new TopBanners();
  let told = 0;
  const stop = banners.subscribe(() => told++);
  assert.equal(banners.height(), 0);
  // Only "no signal".
  banners.set("signal", 30);
  assert.equal(banners.height(), 30);
  // Both: the gate notice is under the signal bar, two lines tall.
  banners.set("gate", 49);
  assert.equal(banners.height(), 79);
  assert.equal(banners.signalHeight(), 30);
  // Signal is back: only the gate notice.
  banners.set("signal", 0);
  assert.equal(banners.height(), 49);
  banners.set("gate", 0);
  assert.equal(banners.height(), 0);
  assert.equal(told, 4);
  // The same height again is not news.
  banners.set("gate", 0);
  assert.equal(told, 4);
  stop();
  banners.set("signal", 30);
  assert.equal(told, 4);
});

test("the buttons clear the tab bar and the phone's own bar", () => {
  assert.equal(homeBottomOffset(0, false), 64 + HOME_GAP);
  assert.equal(homeBottomOffset(48, false), 64 + 48 + HOME_GAP);
});

test("large text: the buttons take at most 55 % of the page and never reach the top bar", () => {
  assert.equal(homeBottomMaxHeight({ pageHeight: 800, top: 92, bottom: 72 }), 440);
  // A short page: SOS and the pill stay free.
  const short = homeBottomMaxHeight({ pageHeight: 480, top: 200, bottom: 120 });
  assert.equal(short, 480 - 200 - 120);
  // Before the first layout.
  assert.equal(homeBottomMaxHeight({ pageHeight: 0, top: 92, bottom: 72 }), 0);
  const shell = read("../components/home/DriverMapHome.tsx");
  assert.match(shell, /maxHeight: bottomMaxHeight/);
  // Short of room it scrolls, starting at the main button.
  assert.match(shell, /scrollEnabled=\{bottomContent > bottomMaxHeight\}/);
  assert.match(shell, /scrollToEnd/);
  // The passenger card starts at its own top, not where the buttons were scrolled to.
  assert.match(shell, /key=\{bottomOverride \? "card" : "buttons"\}/);
});

test("the map's padding is what the top bar and the buttons cover", () => {
  assert.deepEqual(homeMapPadding({ pageHeight: 800, top: 92, bottom: 250 }), {
    top: 92,
    right: 0,
    bottom: 250,
    left: 0,
  });
  // Small phone, big text: some map always stays free, or Google drops the padding.
  const tight = homeMapPadding({ pageHeight: 500, top: 150, bottom: 420 });
  assert.ok(500 - tight.top - tight.bottom >= 119, JSON.stringify(tight));
  assert.ok(tight.bottom > tight.top);
  // Before the first layout.
  assert.deepEqual(homeMapPadding({ pageHeight: 0, top: 92, bottom: 250 }), { top: 0, right: 0, bottom: 0, left: 0 });
});

test("dragging the handle moves the sheet with the finger, and never past its ends", () => {
  assert.equal(sheetProgress(0, -300, 600), 0.5);
  assert.equal(sheetProgress(1, 150, 600), 0.75);
  assert.equal(sheetProgress(1, -200, 600), 1);
  assert.equal(sheetProgress(0, 200, 600), 0);
  assert.equal(sheetProgress(0, -10, 0), 0);
});

test("letting go: a flick decides, else the nearer end", () => {
  assert.equal(settleDetails(0.1, -900), true, "flick up");
  assert.equal(settleDetails(0.9, 900), false, "flick down");
  assert.equal(settleDetails(0.6, 0), true);
  assert.equal(settleDetails(0.4, 0), false);
});

test("wiring: the sheet is part of the page, SOS is the shell's own and only one", () => {
  const shell = read("../components/home/DriverMapHome.tsx");
  assert.doesNotMatch(shell, /\bModal\b|BottomSheet/);
  assert.equal(shell.match(/<SosButton/g)?.length, 1);
  assert.match(shell, /homeTopOffset\(insets\.top\)/);
  assert.match(shell, /homeBottomOffset\(insets\.bottom/);
  // Back closes the sheet, only while this tab is in front.
  assert.match(shell, /hardwareBackPress/);
  assert.match(shell, /useFocusEffect/);
  // LGU's additions.
  for (const prop of ["detailsOpen", "onDetailsOpenChange", "bottomOverride", "tone"]) {
    assert.match(shell, new RegExp(`${prop}\\?:`), prop);
  }
  assert.doesNotMatch(shell, /request\w*Permission/);
});

test("wiring: a notice that stays only for seconds can lie over the small cards, and never over the open sheet", () => {
  const shell = read("../components/home/DriverMapHome.tsx");
  const under = shell.indexOf("{!noticesInFront && noticeLayer}");
  const over = shell.indexOf("{noticesInFront && noticeLayer}");
  const cards = shell.indexOf("styles.bottom, { bottom }");
  assert.ok(0 < under && under < cards, "under the cards, as in the LGU app");
  assert.ok(cards < over && over < shell.indexOf("(sheetShown || open) &&"), "over the cards, under the sheet");
  assert.match(shell, /noticesInFront = false,/);
});

test("wiring: the frame of the app adds the height of the bars to every screen's inset, and they are outside it", () => {
  // Seen on a phone (26 Dec 2026): "Location is off" lay over the name and the SOS button in the chat.
  const layout = read("../app/_layout.tsx");
  assert.match(layout, /top: insets\.top \+ barsHeight \}/);
  assert.match(layout, /<SafeAreaInsetsContext\.Provider value=\{screenInsets\}>\s*<Stack [\s\S]*<\/Stack>\s*<\/SafeAreaInsetsContext\.Provider>/);
  // Both say how tall they are, and stay below the phone's own bar themselves.
  for (const [file, slot] of [["OfflineBanner", "signal"], ["DeferredGateBanner", "gate"]]) {
    const bar = read(`../components/${file}.tsx`);
    assert.match(bar, new RegExp(`topBanners\\.set\\("${slot}", e\\.nativeEvent\\.layout\\.height\\)`));
    assert.match(bar, /top: insets\.top/);
    assert.ok(layout.search(new RegExp(`<${file}\\s`)) > layout.indexOf("</SafeAreaInsetsContext.Provider>"), file);
  }
  assert.match(read("../components/DeferredGateBanner.tsx"), /top: insets\.top \+ signalBar/);
  // Their words grow with the phone's text up to 1.3: more would leave a small phone no room for the page.
  for (const file of ["OfflineBanner", "DeferredGateBanner"]) {
    const texts = read(`../components/${file}.tsx`).match(/<Text\b[^>]*>/g) ?? [];
    assert.ok(texts.length > 0 && texts.every((text) => text.includes("maxFontSizeMultiplier={1.3}")), file);
  }
});

test("wiring: a box over the page is over the bars too, so it keeps the phone's own inset", () => {
  assert.match(read("../app/_layout.tsx"), /<PhoneInsets\.Provider value=\{insets\}>\s*<SafeAreaInsetsContext\.Provider/);
  assert.match(read("../hooks/useModalInsets.ts"), /const now = useContext\(PhoneInsets\) \?\? here;/);
});

test("wiring: with the keyboard open the chat's button about Location makes room, else 'Send' is behind the keys", () => {
  const chat = read("../app/trip/[id]/chat.tsx");
  assert.match(chat, /const keyboardOpen = useKeyboardState\(\(state\) => state\.isVisible\);/);
  assert.equal(chat.match(/<LocationSettingsChip/g)?.length, 1);
  assert.match(chat, /\{!keyboardOpen && <LocationSettingsChip /);
  // So does the line that only repeats the bar. The screen reader and the photo page still get it.
  assert.match(chat, /\{composer\.notice && !\(keyboardOpen && composer\.notice === OFFLINE_TEXT\) && \(\s*<View/);
  assert.equal(chat.match(/keyboardOpen/g)?.length, 3);
});

test("'Online' and 'Walk-up' side by side: neither breaks on a phone 360 dp wide, whatever the text size", () => {
  const limit = (file: string, style: string) => {
    const text = new RegExp(`<Text maxFontSizeMultiplier=\\{([\\d.]+)\\} style=\\{\\[styles\\.${style},`);
    return Number(text.exec(read(`../components/${file}.tsx`))?.[1]);
  };
  // Measured in the app's own font files: "Online" (bold 20) and "Walk-up" (semibold 16), each with its limit.
  const online = 3.153 * 20 * limit("home/OnlineButton", "title");
  const walkUp = 4.125 * 16 * limit("TrikeTerminalPanel", "walkUpText") + 2 * 8 + 2 * 1.5;
  const row = 360 - 2 * 12 - 8;
  // In the switch: its edge and padding, the round sign, the small switch and the gaps between them.
  assert.ok(online <= row - walkUp - (2 * 2 + 2 * 12 + 44 + 52 + 2 * 12));
});

test("the online button's second line beside 'Walk-up' on a phone 360 dp wide: short, and no word breaks in two, whatever the text size", () => {
  // Every line an online driver can read, word by word, measured in the app's own font file (medium 13).
  const space = 0.267;
  const em: Record<string, number> = {
    One: 1.956, "moment…": 4.82, Turn: 2.243, on: 1.206, Location: 4.112, to: 0.944, get: 1.547, requests: 4.199,
    No: 1.36, "signal.": 3.135, Requests: 4.46, "can't": 2.4, reach: 2.721, "you.": 2.084, Waiting: 3.636, for: 1.37, ride: 1.844,
  };
  const lines = new Set<string | null>();
  for (const busy of [false, true]) {
    for (const locationOff of [false, true]) {
      for (const noSignal of [false, true]) {
        lines.add(onlineButtonLine({ busy, on: true, isOnline: true, workOpen: false, locationOff, noSignal }));
      }
    }
  }
  assert.equal(lines.size, 4);
  const rows = (line: string, size: number, room: number) => {
    let count = 1;
    let used = 0;
    for (const word of line.split(" ")) {
      const width = em[word]! * size;
      assert.ok(width <= room, `${word} at ${size}: ${room} dp`);
      const joined = used + space * size + width;
      if (used > 0 && joined > room) count++;
      used = used > 0 && joined <= room ? joined : width;
    }
    return count;
  };
  // More rows would push "Details" out of view and take the map's room.
  const most = new Map([[0.85, 2], [1, 2], [1.15, 2], [1.3, 3], [1.5, 2], [1.8, 3], [2, 3]]);
  for (const [fontScale, max] of most) {
    const walkUp = Math.max(92, 4.125 * 16 * Math.min(fontScale, 1.2) + 2 * 8 + 2 * 1.5);
    const sign = onlineSignShows({ besideButton: true, fontScale }) ? 44 + 12 : 0;
    const room = 360 - 2 * 12 - 8 - walkUp - (2 * 2 + 2 * 12 + sign);
    for (const line of lines) {
      const count = rows(line!, 13 * fontScale, room);
      assert.ok(count <= max, `${line} at text size ${fontScale}: ${count} rows`);
    }
  }
  // Alone in its row (the LGU app, off duty) it keeps the sign.
  assert.equal(onlineSignShows({ besideButton: false, fontScale: 2 }), true);
  const src = read("../components/home/OnlineButton.tsx");
  assert.match(src, /\{onlineSignShows\(\{ besideButton, fontScale \}\) && \(\s*<View\s+style=\{\[\s*styles\.signal,/);
  // The line has that room because the small switch is in the title's row. Alone it stays at the end of the button.
  assert.match(src, /\{besideButton \? \(\s*<View style=\{styles\.titleRow\}>\s*\{name\}\s*\{smallSwitch\}\s*<\/View>\s*\) : \(\s*name\s*\)\}/);
  assert.match(src, /<\/View>\s*\{!besideButton && smallSwitch\}\s*<\/Pressable>/);
  assert.equal(src.match(/\{smallSwitch\}|smallSwitch\}/g)?.length, 2);
  // Nothing cuts the line.
  assert.match(src, /<Text style=\{\[styles\.subtitle, [^>]*>\{subtitle\}<\/Text>/);
});

test("the terminal card with 'Join queue': no word breaks in two on a phone 360 dp wide, whatever the text size", () => {
  // The widest words that can stand there, measured in the app's own font file (semibold): a town's name and the label.
  const name = 5.068 * 17; // Calanasan
  const label = 5.169 * 12 + 8 * 0.8; // TERMINAL
  for (const fontScale of [0.85, 1, 1.15, 1.3, 1.5, 1.8, 2]) {
    const card = 360 - 2 * 12 - 2 * 1 - 2 * 12;
    const button = Math.max(136, (5.345 * 16 + 10 * 0.1) * fontScale + 2 * 18);
    const room = stripButtonBeside(fontScale) ? card - 12 - button : card;
    assert.ok(Math.max(name, label) * fontScale <= room, `text size ${fontScale}: ${room} dp`);
    assert.ok(button <= card, `text size ${fontScale}: the button`);
  }
  assert.equal(stripButtonBeside(1), true);
  assert.equal(stripButtonBeside(1.3), false, "large text: under the words");
  assert.match(read("../components/home/DriverMapHome.tsx"), /const beside = stripButtonBeside\(useWindowDimensions\(\)\.fontScale\);/);
});

test("wiring: the online button is one big switch that cannot be pressed twice", () => {
  const src = read("../components/home/OnlineButton.tsx");
  assert.match(src, /accessibilityRole="switch"/);
  assert.match(src, /disabled=\{disabled \|\| busy\}/);
  assert.match(src, /minHeight: 72/);
});
