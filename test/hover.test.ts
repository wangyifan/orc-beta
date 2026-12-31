import assert from "node:assert/strict";
import { beforeEach, mock, test } from "node:test";
import { DELAY_MS, GRACE_MS, Hover, placePreview } from "../src/browser/hover.ts";

/** Each change of the preview. "-" means that it closed. */
let shown: string[];
let hover: Hover<string>;

beforeEach(() => {
  mock.timers.reset();
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  shown = [];
  hover = new Hover((target) => shown.push(target ?? "-"));
});

const wait = (ms: number) => mock.timers.tick(ms);

/** Opens the preview of "web". */
function openWeb(): void {
  hover.move("web");
  wait(DELAY_MS);
  assert.deepEqual(shown.splice(0), ["web"]);
}

test("the preview opens after the delay, and closes at once when the mouse leaves", () => {
  hover.move("web");
  wait(DELAY_MS - 1);
  assert.deepEqual(shown, []);
  wait(1);
  assert.deepEqual(shown, ["web"]);
  hover.move(undefined);
  assert.deepEqual(shown, ["web", "-"]);
});

test("a mouse that only passes opens nothing", () => {
  for (const target of ["web", undefined, "bi", undefined, "ai", undefined]) {
    hover.move(target);
    wait(DELAY_MS / 2);
  }
  wait(DELAY_MS * 2);
  assert.deepEqual(shown, []);
});

test("the same target again does not start the delay again and does not draw again", () => {
  hover.move("web");
  wait(DELAY_MS - 1);
  hover.move("web");
  wait(1);
  for (let i = 0; i < 20; i++) hover.move("web");
  assert.deepEqual(shown, ["web"]);
});

test("the preview of the next lead needs no delay, also after a short way between the two", () => {
  openWeb();
  hover.move("bi");
  assert.deepEqual(shown.splice(0), ["-", "bi"]);
  hover.move(undefined);
  wait(GRACE_MS - 1);
  hover.move("ai");
  assert.deepEqual(shown, ["-", "ai"]);
});

test("the delay is back after a longer time without a preview", () => {
  openWeb();
  hover.move(undefined);
  wait(GRACE_MS);
  hover.move("bi");
  assert.deepEqual(shown, ["-"]);
  wait(DELAY_MS);
  assert.deepEqual(shown, ["-", "bi"]);
});

test("after a click or a scroll, the same picture opens again only after the mouse has left it", () => {
  openWeb();
  hover.close();
  hover.move("web");
  wait(DELAY_MS * 2);
  assert.deepEqual(shown.splice(0), ["-"]);
  hover.move(undefined);
  hover.move("web");
  assert.deepEqual(shown, [], "with the delay");
  wait(DELAY_MS);
  assert.deepEqual(shown, ["web"]);
});

test("a click before the end of the delay stops the preview", () => {
  hover.move("web");
  wait(DELAY_MS - 1);
  hover.close();
  wait(DELAY_MS);
  assert.deepEqual(shown, []);
});

const PORTRAIT = { width: 1000, height: 1333 };
const SQUARE = { width: 1000, height: 1000 };
const WIDE = { width: 1600, height: 900 };

test("the preview is 500 px wide and has the ratio of the picture", () => {
  const window = { width: 1440, height: 900 };
  const place = { left: 64, top: 100, width: 500 };
  assert.deepEqual(placePreview({ right: 52, top: 100 }, PORTRAIT, window), { ...place, height: 667 });
  assert.deepEqual(placePreview({ right: 52, top: 100 }, SQUARE, window), { ...place, height: 500 });
  assert.deepEqual(placePreview({ right: 52, top: 100 }, WIDE, window), { ...place, height: 281 });
  // A small file has the same preview.
  assert.deepEqual(placePreview({ right: 52, top: 100 }, { width: 108, height: 144 }, window), { ...place, height: 667 });
});

test("the preview stands next to the avatar, and near the bottom it moves up", () => {
  const window = { width: 1440, height: 900 };
  const topOf = (top: number, picture = SQUARE) => placePreview({ right: 52, top }, picture, window).top;
  assert.deepEqual([topOf(100), topOf(850), topOf(850, PORTRAIT), topOf(850, WIDE)], [100, 388, 221, 607]);
  // A lead that the column cuts at its top.
  assert.equal(topOf(-20), 12);
  // A zoom of the browser gives parts of a pixel, which would blur the picture.
  assert.deepEqual(placePreview({ right: 52.4, top: 99.7 }, SQUARE, window), { left: 64, top: 100, width: 500, height: 500 });
});

test("a small window makes both sides of the preview smaller, and all of it stays in the window", () => {
  const low = { width: 1440, height: 400 };
  assert.deepEqual(placePreview({ right: 52, top: 100 }, PORTRAIT, low), { left: 64, top: 12, width: 282, height: 376 });
  assert.deepEqual(placePreview({ right: 52, top: 100 }, SQUARE, low), { left: 64, top: 12, width: 376, height: 376 });
  assert.deepEqual(placePreview({ right: 52, top: 100 }, WIDE, low), { left: 64, top: 100, width: 500, height: 281 });
  const narrow = { width: 500, height: 900 };
  assert.deepEqual(placePreview({ right: 52, top: 300 }, PORTRAIT, narrow), { left: 64, top: 300, width: 424, height: 565 });
  assert.deepEqual(placePreview({ right: 52, top: 300 }, SQUARE, narrow), { left: 64, top: 300, width: 424, height: 424 });
  assert.deepEqual(placePreview({ right: 52, top: 300 }, WIDE, narrow), { left: 64, top: 300, width: 424, height: 239 });
  const none = placePreview({ right: 52, top: 0 }, PORTRAIT, { width: 60, height: 10 });
  assert.deepEqual([none.width, none.height], [0, 0]);
});
