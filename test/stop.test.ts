import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { SETTLE_MS, TurnStop } from "../src/browser/stop.ts";

/** Lets the code after an `await` run. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

/** `answer` is the answer of the server. `shown` has what the line says after each change. */
function start(t: TestContext) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const shown: boolean[] = [];
  let calls = 0;
  let answer: (isSent: boolean) => void = () => {};
  const send = () => {
    calls++;
    return new Promise<boolean>((resolve) => (answer = resolve));
  };
  const stop: TurnStop = new TurnStop(send, () => shown.push(stop.isStopping));
  return { stop, shown, calls: () => calls, answer: async (isSent = true) => (answer(isSent), settle()) };
}

test("without a turn, a press sends nothing", (t) => {
  const { stop, shown, calls } = start(t);
  void stop.press();
  stop.update(true);
  stop.update(false);
  void stop.press();
  assert.deepEqual([calls(), shown], [0, []]);
});

test("the line says at once that the stop is on its way, until the page hears of the end", async (t) => {
  const { stop, shown, calls, answer } = start(t);
  stop.update(true);
  void stop.press();
  assert.deepEqual([calls(), shown, stop.isPossible], [1, [true], false]);
  stop.update(true);
  assert.deepEqual(shown, [true]);
  stop.update(false);
  assert.deepEqual(shown, [true, false]);
  await answer();
  t.mock.timers.tick(SETTLE_MS);
  await settle();
  assert.deepEqual(shown, [true, false]);
});

test("more presses before the answer of the server send nothing, also if a new turn has begun", async (t) => {
  const { stop, calls, answer } = start(t);
  stop.update(true);
  void stop.press();
  void stop.press();
  stop.update(false);
  stop.update(true);
  void stop.press();
  assert.equal(calls(), 1);
  await answer();
  void stop.press();
  assert.equal(calls(), 2);
});

test("if the status stays the same, the words go on a moment after the answer", async (t) => {
  const { stop, shown, answer } = start(t);
  stop.update(true);
  void stop.press();
  await answer();
  assert.deepEqual(shown, [true]);
  t.mock.timers.tick(SETTLE_MS);
  await settle();
  assert.deepEqual([shown, stop.isPossible], [[true, false], true]);
});

test("after an error, the button is there again at once", async (t) => {
  const { stop, shown, answer } = start(t);
  stop.update(true);
  void stop.press();
  await answer(false);
  assert.deepEqual([shown, stop.isPossible], [[true, false], true]);
});
