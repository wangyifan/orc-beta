import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { HOLD_MS, HOLD_PX, landingOf, limitOffset, moveItem, Press, scrollSpeed, shiftOf, slotOf, START_PX } from "../src/browser/drag.ts";

let press: Press;
let drags: number;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout"] });
  drags = 0;
  press = new Press(() => drags++);
});

const wait = (ms: number) => mock.timers.tick(ms);
const START = { x: 100, y: 100 };
const down = (distance: number) => ({ x: 100, y: 100 + distance });

test("a mouse drags after a few pixels in each direction, and not with time", () => {
  press.down(START, true);
  wait(HOLD_MS * 5);
  press.move(down(START_PX - 1));
  assert.deepEqual([drags, press.hasDragged, press.isWaiting], [0, false, true]);
  press.move({ x: 100 - START_PX, y: 100 });
  press.move(down(50));
  assert.deepEqual([drags, press.hasDragged, press.isWaiting], [1, true, false]);
});

test("takes the event of the browser, which has its place in getters", () => {
  class Event {
    get x() {
      return 100;
    }
    get y() {
      return 100;
    }
  }
  press.down(new Event(), true);
  press.move(down(START_PX));
  assert.equal(drags, 1);
});

test("a press without a move is a click", () => {
  press.down(START, true);
  press.end();
  press.move(down(50));
  assert.deepEqual([drags, press.hasDragged], [0, false]);
});

test("a finger that rests drags after the time, also if it trembles", () => {
  press.down(START, false);
  press.move(down(HOLD_PX));
  wait(HOLD_MS - 1);
  assert.equal(drags, 0);
  wait(1);
  assert.deepEqual([drags, press.hasDragged], [1, true]);
});

test("a swipe and a tap never drag", () => {
  press.down(START, false);
  press.move(down(HOLD_PX + 1));
  press.move(START);
  wait(HOLD_MS);
  assert.deepEqual([drags, press.isWaiting], [0, false]);
  press.down(START, false);
  wait(100);
  press.end();
  wait(HOLD_MS);
  assert.deepEqual([drags, press.hasDragged], [0, false]);
});

test("the click after a drag does not count, and the one after the next press does", () => {
  press.down(START, true);
  press.move(down(50));
  press.end();
  assert.equal(press.hasDragged, true);
  press.down(START, true);
  assert.equal(press.hasDragged, false);
});

// Four leads with 50 px each and gaps of 2 px. The second one has two open workers.
const BLOCKS = [
  { top: 0, height: 50 },
  { top: 52, height: 114 },
  { top: 168, height: 50 },
  { top: 220, height: 50 },
];

test("a lead lands where its edge has passed the middle of another one", () => {
  const land = (from: number, ...offsets: number[]) => offsets.map((offset) => landingOf(BLOCKS, from, offset));
  // The middle of the second block is at 109, and the lower edge of the first one at 50.
  assert.deepEqual(land(0, 0, 59, 60, 143, 144, 220), [0, 0, 1, 1, 2, 3]);
  assert.deepEqual(land(3, 0, -27, -28, -112, -196, -220), [3, 3, 2, 1, 0, 0]);
  // The large one needs only a half of a small one.
  assert.deepEqual(land(1, -27, -28, 27, 28, 80), [1, 0, 1, 2, 3]);
});

test("the held lead stays between the first and the last place, and reaches both", () => {
  for (const [from, { top, height }] of BLOCKS.entries()) {
    const [first, last] = [limitOffset(BLOCKS, from, -1000), limitOffset(BLOCKS, from, 1000)];
    assert.deepEqual([top + first, top + height + last], [0, 270]);
    assert.deepEqual([landingOf(BLOCKS, from, first), landingOf(BLOCKS, from, last)], [0, 3]);
  }
  assert.equal(limitOffset(BLOCKS, 1, 10), 10);
  assert.deepEqual([limitOffset([BLOCKS[0]!], 0, 30), landingOf([BLOCKS[0]!], 0, 0)], [0, 0]);
});

test("the other leads make exactly the place that the held one needs", () => {
  for (const from of BLOCKS.keys()) {
    for (const to of BLOCKS.keys()) {
      const tops = BLOCKS.map(({ top }, i) => (i === from ? slotOf(BLOCKS, from, to) : top + shiftOf(BLOCKS, from, to, i)));
      let expected = 0;
      for (const i of moveItem([...BLOCKS.keys()], from, to)) {
        assert.equal(tops[i], expected, `${from} to ${to}, block ${i}`);
        expected += BLOCKS[i]!.height + 2;
      }
    }
  }
});

test("the list scrolls near an edge, but only in the direction of the drag", () => {
  const edges = { top: 100, bottom: 700 };
  const speed = (y: number, start = 400) => scrollSpeed(y, start, edges);
  assert.deepEqual([speed(400), speed(200), speed(600)], [0, 0, 0]);
  assert.ok(speed(120) < 0 && speed(105) < speed(120));
  assert.ok(speed(680) > 0 && speed(695) > speed(680));
  assert.deepEqual([speed(100), speed(-500)], [speed(0), speed(0)], "outside of the list, it does not get faster");
  // A row near the edge that the user has only picked up.
  assert.deepEqual([speed(120, 120), speed(130, 120), speed(680, 690)], [0, 0, 0]);
});

test("moves one item and keeps the list from before", () => {
  const names = ["a", "b", "c", "d"];
  assert.deepEqual([moveItem(names, 0, 2), moveItem(names, 3, 0), moveItem(names, 1, 1)].map((list) => list.join("")), ["bcad", "dabc", "abcd"]);
  assert.equal(names.join(""), "abcd");
});
