import assert from "node:assert/strict";
import { test } from "node:test";
import { shouldConnect } from "../src/browser/connect.ts";

type Status = Parameters<typeof shouldConnect>[0];

/** Shows statuses to a page whose server refuses each try, and returns the statuses at which it tries. */
function triesOf(...statuses: Status[]): Status[] {
  const tries: Status[] = [];
  let last: Status;
  for (const status of statuses) {
    if (shouldConnect(last, status)) tries.push(status);
    last = status;
  }
  return tries;
}

test("the terminal of a queued worker connects once when the worker runs", () => {
  // orc takes the worker from the queue before tmux has its session, and the page then shows "exited".
  assert.deepEqual(triesOf("queued", "queued", "exited", "starting", "working", "waiting"), ["starting"]);
  assert.deepEqual(triesOf("queued", "working"), ["working"]);
});

test("the terminal connects again after a resume", () => {
  assert.deepEqual(triesOf("working", "exited", "exited", "starting", "done"), ["working", "starting"]);
});

test("a refusal for another reason gives no loop", () => {
  assert.deepEqual(triesOf("working", "working", "done", "waiting", "running"), ["working"]);
  assert.deepEqual(triesOf("queued", "exited", undefined), []);
});
