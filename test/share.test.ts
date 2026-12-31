import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { chatWidth, HALF, LEAST_PX, shareAt, ShareChoice, shownShare } from "../src/browser/share.ts";

const KEY = "config-chat-share";
let stored: Map<string, string>;

beforeEach(() => {
  stored = new Map();
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => void stored.set(key, value),
    removeItem: (key: string) => void stored.delete(key),
  };
  define({ value: localStorage });
});

function define(descriptor: PropertyDescriptor): void {
  Object.defineProperty(globalThis, "localStorage", { ...descriptor, configurable: true });
}

test("the line is where the pointer is, and both columns keep their minimum", () => {
  assert.equal(shareAt(500, 1000), 0.5);
  assert.equal(shareAt(612, 1000), 0.612);
  for (const x of [-5000, 0, LEAST_PX - 1, LEAST_PX]) assert.equal(shareAt(x, 1000), 0.36);
  for (const x of [1000 - LEAST_PX, 1000 - LEAST_PX + 1, 5000]) assert.equal(shareAt(x, 1000), 0.64);
});

test("a choice from a wide window keeps both minimums in a narrow one, and fits again in the wide one", () => {
  assert.equal(shownShare(0.8, 1800), 0.8);
  assert.equal(shownShare(0.8, 900), 0.6);
  assert.equal(shownShare(0.2, 900), 0.4);
  assert.equal(shownShare(HALF, 900), HALF);
});

test("the style sheet gets the same limits", () => {
  assert.equal(chatWidth(0.25), "clamp(360px, 25%, 100% - 360px)");
});

test("the browser saves the choice for the next page, and the default is no choice", () => {
  const choice = new ShareChoice();
  assert.equal(choice.value, HALF);
  choice.save(0.7);
  assert.deepEqual([choice.value, new ShareChoice().value, stored.get(KEY)], [0.7, 0.7, "0.7"]);
  choice.save(HALF);
  assert.deepEqual([choice.value, stored.has(KEY)], [HALF, false]);
});

test("a stored value that is not a part of the width does not count", () => {
  for (const value of ["", "0", "1", "-0.4", "443", "443px", "NaN", "Infinity", "null"]) {
    stored.set(KEY, value);
    assert.equal(new ShareChoice().value, HALF, value);
  }
});

test("if the browser blocks localStorage, the choice counts in this page", () => {
  define({
    get() {
      throw new Error("SecurityError");
    },
  });
  const choice = new ShareChoice();
  assert.equal(choice.value, HALF);
  choice.save(0.7);
  assert.equal(choice.value, 0.7);
  choice.save(HALF);
  assert.equal(choice.value, HALF);
});
