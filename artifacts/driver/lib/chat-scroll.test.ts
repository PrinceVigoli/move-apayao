import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { followNewHeight, staysAtEnd } from "./chat-scroll";

const chat = readFileSync(new URL("../app/trip/[id]/chat.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");

test("the chat stays at its end while a photo makes it longer", () => {
  // 1000 long, 600 on the screen: the end is at 400.
  assert.equal(staysAtEnd(true, 400, { offset: 400, content: 1000, visible: 600 }), true);
  // The photo grew by 150 and the list did not move yet.
  assert.equal(staysAtEnd(true, 400, { offset: 400, content: 1150, visible: 600 }), true);
  // On its way to the new end.
  assert.equal(staysAtEnd(true, 400, { offset: 440, content: 1150, visible: 600 }), true);
});

test("only scrolling up leaves the end, and coming back to it counts again", () => {
  assert.equal(staysAtEnd(true, 400, { offset: 370, content: 1000, visible: 600 }), true, "a small nudge");
  assert.equal(staysAtEnd(true, 370, { offset: 300, content: 1000, visible: 600 }), false);
  assert.equal(staysAtEnd(false, 200, { offset: 300, content: 1000, visible: 600 }), false, "still reading above");
  assert.equal(staysAtEnd(false, 300, { offset: 390, content: 1000, visible: 600 }), true);
});

test("the chat knows where a quick swipe ends", () => {
  const throttle = Number(/scrollEventThrottle=\{(\d+)\}/.exec(chat)?.[1]);
  // 3000 long, 600 on the screen: the end is at 2400. A quick swipe goes 40 a frame.
  const swipe = (from: number, to: number) => {
    let atEnd = from === 2400;
    let lastOffset = from;
    let sentAt = -Infinity;
    for (let frame = 0; frame <= Math.abs(to - from) / 40; frame += 1) {
      const now = (frame * 1000) / 60;
      // Android leaves out what comes this soon after the last place it sent,
      // also the place where the list stops (ReactScrollViewHelper.kt).
      if (throttle >= Math.max(17, now - sentAt)) continue;
      const offset = from + Math.sign(to - from) * 40 * frame;
      atEnd = staysAtEnd(atEnd, lastOffset, { offset, content: 3000, visible: 600 });
      lastOffset = offset;
      sentAt = now;
    }
    return atEnd;
  };
  for (const from of [1800, 1840, 1880, 1920, 1960, 2000, 2040]) {
    assert.equal(swipe(from, 2400), true, `back to the newest message from ${from}`);
  }
  assert.equal(swipe(2400, 2240), false, "up to an older message");
});

test("the newest message that is back on the screen without scrolling counts again", () => {
  // A chat of 500, read from its top with the keyboard open: 280 on the screen.
  assert.equal(staysAtEnd(true, 220, { offset: 0, content: 500, visible: 280 }), false);
  // The keyboard closes and the whole chat is on the screen. The list did not
  // move, so Android reports nothing and the page has to look for itself.
  assert.equal(staysAtEnd(false, 0, { offset: 0, content: 500, visible: 560 }), true);
  assert.equal(staysAtEnd(false, 0, { offset: 0, content: 1000, visible: 560 }), false, "still reading above");
  assert.match(
    chat,
    /const lookForEnd = \(\) => \{\s*atBottom\.current = staysAtEnd\(atBottom\.current, lastOffset\.current, \{\s*offset: lastOffset\.current,\s*content: contentHeight\.current,\s*visible: listHeight\.current,\s*\}\);/,
  );
  // It looks before a message makes the chat longer, and before the list gets shorter.
  assert.match(chat, /const onContentSizeChange = \(_width: number, height: number\) => \{\s*lookForEnd\(\);\s*contentHeight\.current = height;/);
  // Not while the list gets taller: that would move somebody who reads older messages.
  assert.match(chat, /if \(height < listHeight\.current\) lookForEnd\(\);\s*listHeight\.current = height;\s*followNewHeight\(/);
});

test("older messages that load while the list still glides do not throw the reader down to the newest one", () => {
  // 3000 dp of older messages come in above. Android moves the list down by as
  // much, and tells that before it tells the new height of the chat.
  const place = { offset: 786 + 3000, visible: 560 };
  assert.equal(staysAtEnd(false, place.offset, { ...place, content: 3880 }), true, "with the old height it looks like the end");
  assert.equal(staysAtEnd(false, place.offset, { ...place, content: 3880 + 3000 }), false);
  // So the page takes the place and the height of the same moment.
  assert.match(chat, /lastOffset\.current = contentOffset\.y;\s*contentHeight\.current = contentSize\.height;\s*\};/);
});

test("the chat stays at its end when the keyboard, a notice or a second typed line takes room from it", () => {
  // 1000 long, 600 on the screen: the end is at 400.
  const list = { offset: 400, visible: 600 };
  const frames: (() => void)[] = [];
  const follow = () =>
    followNewHeight(
      () => true,
      () => {
        list.offset = 1000 - list.visible;
      },
      (run) => frames.push(run),
    );

  // The keyboard: the new height is there already, and the chat keeps up with it.
  list.visible = 350;
  follow();
  assert.equal(list.offset, 650);
  while (frames.length > 0) frames.shift()!();
  assert.equal(list.offset, 650);

  // A second line: Android scrolls first, and the new height may even be a frame late.
  follow();
  frames.shift()!();
  list.visible = 330;
  while (frames.length > 0) frames.shift()!();
  assert.equal(list.offset, 670);
});

test("who reads older messages is not moved when the list gets another height", () => {
  let atEnd = false;
  let scrolls = 0;
  const frames: (() => void)[] = [];
  const follow = () => followNewHeight(() => atEnd, () => (scrolls += 1), (run) => frames.push(run));

  follow();
  while (frames.length > 0) frames.shift()!();
  assert.equal(scrolls, 0);

  // At the end when the keyboard comes, and scrolling up right after it.
  atEnd = true;
  follow();
  atEnd = false;
  while (frames.length > 0) frames.shift()!();
  assert.equal(scrolls, 1);
});

test("the chat page goes to the real end of the list", () => {
  assert.match(chat, /atBottom\.current = staysAtEnd\(atBottom\.current, lastOffset\.current, /);
  // FlatList's own scrollToEnd counts with the old height of a row that just grew.
  assert.doesNotMatch(chat, /listRef\.current\?\.scrollToEnd/);
  assert.match(chat, /const scroller = listRef\.current\?\.getScrollResponder\(\)[^;]*;\s*scroller\?\.scrollToEnd\(\{ animated: !firstLayout\.current \}\)/);
  // Its own height changes too, and only somebody at the end is taken along.
  assert.match(chat, /<FlatList\n(?:(?!\/>)[\s\S])*onLayout=\{onListLayout\}/);
  assert.match(chat, /const onListLayout = \(e: LayoutChangeEvent\) => \{(?:(?!\n  \};)[\s\S])*followNewHeight\(\s*\(\) => !firstLayout\.current && atBottom\.current,/);
  assert.match(chat, /const scroller = listRef\.current\?\.getScrollResponder\(\)[^;]*;\s*scroller\?\.scrollToEnd\(\{ animated: false \}\)/);
});
