import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { nextWord, RunningWord, WORD_MS, WORDS } from "../src/browser/words.ts";

test("each word is short, ends with -ing and is there once", () => {
  assert.equal(new Set(WORDS).size, WORDS.length);
  for (const word of WORDS) assert.match(word, /^[A-Z][a-z]{2,8}ing$/);
});

test("the next word comes by chance from the whole list, and it is never the last one", () => {
  assert.deepEqual([nextWord(undefined, () => 0), nextWord(undefined, () => 0.9999)], [WORDS[0], WORDS.at(-1)]);
  for (const last of WORDS) {
    const others = WORDS.filter((word) => word !== last);
    assert.deepEqual(others.map((_, i) => nextWord(last, () => (i + 0.5) / others.length)), others);
  }
});

/** Returns the words that the page showed. An empty text is the end of a turn. */
function start(t: TestContext) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const shown: string[] = [];
  return { shown, word: new RunningWord((word) => shown.push(word ?? "")) };
}

test("the status of each second does not change the word, and 10 seconds do", (t) => {
  const { shown, word } = start(t);
  word.update(false, true);
  assert.deepEqual(shown, [], "nothing runs yet");
  for (let second = 0; second < 30; second++) {
    word.update(true, true);
    assert.equal(shown.length, 1 + Math.floor((second * 1000) / WORD_MS));
    t.mock.timers.tick(1000);
  }
  assert.equal(shown.length, 4);
  shown.forEach((next, i) => assert.notEqual(next, shown[i - 1]));
});

test("the word goes away with the end of the turn, and the next turn has another one", (t) => {
  const { shown, word } = start(t);
  word.update(true, true);
  word.update(false, true);
  t.mock.timers.tick(5 * WORD_MS);
  assert.deepEqual(shown.slice(1), [""]);
  word.update(true, true);
  assert.equal(shown.length, 3);
  assert.notEqual(shown[2], shown[0]);
});

test("a hidden tab and reduced motion keep the word", (t) => {
  const { shown, word } = start(t);
  word.update(true, false);
  t.mock.timers.tick(5 * WORD_MS);
  assert.equal(shown.length, 1);
  word.update(true, true);
  assert.equal(shown.length, 1, "the tab is visible again");
  t.mock.timers.tick(WORD_MS);
  assert.equal(shown.length, 2);
  word.update(true, false);
  t.mock.timers.tick(5 * WORD_MS);
  assert.equal(shown.length, 2);
});
