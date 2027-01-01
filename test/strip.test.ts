import assert from "node:assert/strict";
import { test } from "node:test";
import { blockOf, canScroll, type ChatView, firstLine, GRAB_PX, Hold, marksOf, MIN_BLOCK_PX, ownAbove, type Part, PITCH_PX, type Row } from "../src/browser/strip.ts";

const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-6, `${actual} is not ${expected}`);

/** Four screens: the block has a quarter of the strip. */
const SHORT: ChatView = { height: 600, content: 2400, scroll: 0 };
/** The block has its smallest height. */
const LONG: ChatView = { height: 600, content: 600_000, scroll: 0 };
const endOf = (view: ChatView) => ({ ...view, scroll: view.content - view.height });

test("a chat that fits on the screen needs no strip", () => {
  assert.equal(canScroll({ height: 600, content: 600, scroll: 0 }), false);
  assert.equal(canScroll({ height: 600, content: 601, scroll: 0 }), false);
  assert.equal(canScroll({ height: 600, content: 602, scroll: 0 }), true);
  assert.equal(canScroll({ height: 0, content: 500, scroll: 0 }), false);
});

test("the block has the height of the visible part, and a smallest one in a long chat", () => {
  assert.equal(blockOf(SHORT).height, 150);
  assert.equal(blockOf(LONG).height, MIN_BLOCK_PX);
  assert.equal(blockOf({ height: 5, content: 1000, scroll: 0 }).height, 5);
});

test("the block is the part on the screen, in the scale of the marks", () => {
  for (const content of [700, 2400, 50_000, 60_000]) {
    for (const part of [0, 0.3, 0.77, 1]) {
      const view = { height: 600, content, scroll: part * (content - 600) };
      const { top, height } = blockOf(view);
      near(top, (view.scroll * 600) / content);
      near(top + height, ((view.scroll + 600) * 600) / content);
    }
  }
  // A higher block has the true place in its middle.
  const { top, height } = blockOf({ ...LONG, scroll: 200_000 });
  near(top + height / 2, 200.3);
});

test("the mark of a message is in the block exactly if the message is on the screen", () => {
  for (const content of [20_000, 50_000, 60_000]) {
    const scale = 600 / content;
    const rows = Array.from({ length: content / 1000 }, (_, i) => row("own", i * 1000 + 300 + ((i * 37) % 300), 50 + ((i * 13) % 200)));
    const marks = marksOf(rows, () => [], { x: 0.1, y: scale }, 80);
    assert.equal(marks.length, rows.length);
    for (let scroll = 0; scroll <= content - 600; scroll += 90) {
      const block = blockOf({ height: 600, content, scroll });
      rows.forEach((message, i) => {
        const middle = message.top + message.height / 2;
        // Both sides of an edge differ only by the rounding of the computer.
        if (Math.min(Math.abs(middle - scroll), Math.abs(middle - scroll - 600)) < 1e-6) return;
        const isOnScreen = middle > scroll && middle < scroll + 600;
        const mark = marks[i]!.top + marks[i]!.height / 2;
        assert.equal(mark > block.top && mark < block.top + block.height, isOnScreen, `message ${i} of ${content} at ${scroll}`);
      });
    }
  }
});

test("the block reaches the first and the last line exactly", () => {
  for (const view of [SHORT, LONG]) {
    assert.equal(blockOf(view).top, 0);
    const { top, height } = blockOf(endOf(view));
    assert.equal(top + height, view.height);
  }
});

test("a scroll position outside of the chat does not move the block out of the strip", () => {
  assert.equal(blockOf({ ...SHORT, scroll: -50 }).top, 0);
  assert.equal(blockOf({ ...SHORT, scroll: 9999 }).top, 450);
});

test("a press on the block does not scroll, and a drag moves it with the mouse", () => {
  const view = { ...SHORT, scroll: 400 };
  const { top } = blockOf(view);
  const hold = new Hold(top + 30, view);
  assert.equal(hold.scroll, 400);
  hold.move(top + 40, view);
  near(blockOf({ ...view, scroll: hold.scroll }).top, top + 10);
});

test("a drag from the first to the last line and back ends exactly there, also outside of the strip", () => {
  for (const view of [SHORT, LONG]) {
    const hold = new Hold(5, view);
    hold.move(5000, view);
    assert.equal(hold.scroll, view.content - view.height);
    assert.equal(hold.isAtEnd, true);
    hold.move(-300, view);
    assert.equal(hold.scroll, 0);
    assert.equal(hold.isAtEnd, false);
  }
});

test("a press next to the block brings that place to the middle of the screen", () => {
  assert.equal(new Hold(300, SHORT).scroll, 900);
  assert.equal(new Hold(300, LONG).scroll, 299_700);
  assert.equal(new Hold(599, SHORT).scroll, 1800);
  assert.equal(new Hold(599, SHORT).isAtEnd, true);
  assert.equal(new Hold(2, endOf(SHORT)).scroll, 0);
});

test("directly next to a low block, a drag moves it without a jump, and a click goes to that place", () => {
  const view = { ...LONG, scroll: 300_000 };
  const { top, height } = blockOf(view);
  const near = (GRAB_PX - height) / 2;
  for (const y of [top - near + 1, top + height + near - 1]) {
    const hold = new Hold(y, view);
    assert.equal(hold.scroll, view.scroll);
    assert.equal(hold.click, y * 1000 - 300);
    hold.move(y + 1, view);
    assert.equal(hold.scroll, view.scroll);
    hold.move(y + 10, view);
    assert.equal(hold.click, undefined);
    assert.ok(Math.abs(hold.scroll - view.scroll - 10_000) < 1e-3);
  }
  // On the block, and far from it, the press itself says all.
  assert.equal(new Hold(top + 1, view).click, undefined);
  assert.equal(new Hold(top - near - 1, view).click, undefined);
});

test("after such a press the mouse is on the block, and the drag goes on without a jump", () => {
  for (const view of [SHORT, LONG]) {
    for (let y = 0; y < 600; y += 7) {
      const hold = new Hold(y, endOf(view));
      const { scroll } = hold;
      const { top, height } = blockOf({ ...view, scroll });
      // The last place directly next to the block still waits for a click or a drag.
      const rest = hold.click === undefined ? 1e-6 : GRAB_PX / 2;
      assert.ok(y >= top - rest && y <= top + height + rest, `${y} is not on the block`);
      hold.move(y, view);
      near(hold.scroll / view.content, scroll / view.content);
    }
  }
});

test("the block stays under the mouse if the conversation grows during the drag", () => {
  const hold = new Hold(10, SHORT);
  const grown = { ...SHORT, content: 4800 };
  hold.move(210, grown);
  near(blockOf({ ...grown, scroll: hold.scroll }).top, 200);
});

const line = (top: number, width = 800, left = 0): Part => ({ top, height: 20, left, width, isBlock: false });
const row = (kind: Row["kind"], top: number, height: number, width = 800): Row => ({ kind, top, height, width });
const TENTH = { x: 0.1, y: 0.1 };

test("each line has its place and its length", () => {
  const marks = marksOf([row("answer", 100, 100)], () => [line(0, 700), line(40, 300, 50)], TENTH, 80);
  assert.deepEqual(marks, [
    { paint: "text", left: 0, width: 70, top: 10, height: 1 },
    { paint: "text", left: 5, width: 30, top: 14, height: 1 },
  ]);
});

test("a table, code or a picture is a block, and it is a line if it is too low", () => {
  const block = (top: number, height: number): Part => ({ top, height, left: 0, width: 9999, isBlock: true });
  const marks = marksOf([row("answer", 0, 400)], () => [block(0, 200), block(300, 10)], TENTH, 80);
  assert.deepEqual(marks, [
    { paint: "block", left: 0, width: 80, top: 0, height: 20 },
    { paint: "block", left: 0, width: 80, top: 30, height: 1 },
  ]);
});

test("the line of a tool call is short", () => {
  assert.deepEqual(marksOf([row("step", 0, 20)], () => [line(0)], TENTH, 80), [{ paint: "step", left: 0, width: 32, top: 0, height: 1 }]);
});

test("in a long chat each place shows one line, and only its row is read", () => {
  const rows = Array.from({ length: 5000 }, (_, i) => row("answer", i * 100, 80));
  let reads = 0;
  const parts = () => {
    reads++;
    return [line(0), line(30), line(60)];
  };
  const marks = marksOf(rows, parts, { x: 0.1, y: 600 / 500_000 }, 80);
  const tops = marks.map(({ top }) => top);
  assert.equal(new Set(tops).size, tops.length);
  assert.ok(tops.every((top) => top % PITCH_PX === 0 && top < 600));
  assert.ok(marks.length > 250 && reads <= 600, `${marks.length} lines, ${reads} reads`);
});

test("a message of the user is on the right side, over all others, and never too small to see", () => {
  const rows = [row("own", 0, 40, 30), row("answer", 10, 40), row("own", 9000, 40, 700), row("answer", 9300, 40)];
  const marks = marksOf(rows, () => [line(0)], { x: 0.1, y: 0.01 }, 80);
  assert.deepEqual(marks.map(({ paint }) => paint), ["text", "own", "own"]);
  assert.deepEqual(marks[1], { paint: "own", left: 56, width: 24, top: 0, height: 3 });
  // The true place, 90 to 90.4, is in the middle.
  assert.deepEqual(marks[2], { paint: "own", left: 10, width: 70, top: 88.7, height: 3 });
});

test("many small messages of the user do not become one area, and a high one keeps its end", () => {
  const rows = [row("own", 0, 40), row("own", 100, 40), row("own", 200, 40), row("own", 600, 40), row("own", 700, 5000)];
  const marks = marksOf(rows, () => [], { x: 0.1, y: 0.01 }, 80);
  assert.deepEqual(marks.map(({ top, height }) => [top, height]), [[0, 3], [5, 3], [10, 47]]);
});

test("the tooltip has the nearest message of the user above the mouse", () => {
  const rows = [row("answer", 0, 50), row("own", 400, 50), row("answer", 500, 900), row("own", 1600, 50), row("answer", 1700, 50)];
  const at = (y: number) => rows.indexOf(ownAbove(rows, y, SHORT)!);
  assert.equal(at(50), -1);
  assert.equal(at(100), 1);
  assert.equal(at(398), 1);
  assert.equal(at(400), 3);
  assert.equal(at(599), 3);
});

test("the tooltip has the first line with text, or the names of the files", () => {
  assert.equal(firstLine({ text: "\n  Fix the list \nIt jumps." }), "Fix the list");
  assert.equal(firstLine({ text: "", files: [{ name: "a.png" }, { name: "b.pdf" }] }), "a.png, b.pdf");
  assert.equal(firstLine({ text: "" }), "");
});
