import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { followNewHeight, staysAtEnd } from "./chat-scroll";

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
  const chat = readFileSync(new URL("../app/trip/[id]/chat.tsx", import.meta.url), "utf8").replace(/\r\n/g, "\n");
  assert.match(chat, /atBottom\.current = staysAtEnd\(atBottom\.current, lastOffset\.current, /);
  // FlatList's own scrollToEnd counts with the old height of a row that just grew.
  assert.doesNotMatch(chat, /listRef\.current\?\.scrollToEnd/);
  assert.match(chat, /const scroller = listRef\.current\?\.getScrollResponder\(\)[^;]*;\s*scroller\?\.scrollToEnd\(\{ animated: !firstLayout\.current \}\)/);
  // Its own height changes too, and only somebody at the end is taken along.
  assert.match(chat, /<FlatList\n(?:(?!\/>)[\s\S])*onLayout=\{onListLayout\}/);
  assert.match(chat, /const onListLayout = \(\) =>\s*followNewHeight\(\s*\(\) => !firstLayout\.current && atBottom\.current,/);
  assert.match(chat, /const scroller = listRef\.current\?\.getScrollResponder\(\)[^;]*;\s*scroller\?\.scrollToEnd\(\{ animated: false \}\)/);
});
