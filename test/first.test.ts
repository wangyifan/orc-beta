import assert from "node:assert/strict";
import { test } from "node:test";
import { EXAMPLES, isFirstMessage, withExample } from "../src/browser/first.ts";
import { SentPrompts } from "../src/browser/sent.ts";
import type { ChatRow } from "../src/web/api.ts";

const event = (text: string): ChatRow => ({ id: 0, kind: "event", text });
const [first, second] = EXAMPLES as [(typeof EXAMPLES)[0], (typeof EXAMPLES)[0]];

test("the hint waits for the conversation, and for a lead that takes a message", () => {
  assert.equal(isFirstMessage(undefined, true), false);
  assert.equal(isFirstMessage([], false), false);
  assert.equal(isFirstMessage([], true), true);
});

test("a command such as /clear is no message, and each other row is one", () => {
  assert.equal(isFirstMessage([event("/clear"), event("/model opus")], true), true);
  const rows: ChatRow[] = [
    { id: 1, kind: "prompt", from: "user", text: "Add a lead" },
    { id: 1, kind: "prompt", from: "orc", text: "Read the handoff" },
    { id: 1, kind: "answer", text: "Hello" },
    { id: 1, kind: "tool", name: "Bash", summary: "ls", input: "command: ls" },
    event("Claude Code compacted the conversation"),
  ];
  for (const row of rows) assert.equal(isFirstMessage([event("/clear"), row], true), false, row.kind);
});

test("the hint goes away with a message that is still on its way", () => {
  const sent = new SentPrompts();
  const prompt = sent.add("Add a lead for ~/code/shop");
  assert.equal(isFirstMessage(sent.rows(0), true), false);
  sent.remove(prompt);
  assert.equal(isFirstMessage(sent.rows(0), true), true);
});

test("an example selects the part that the user must change", () => {
  for (const example of EXAMPLES) {
    const { value, start, end } = withExample(" \n", example);
    assert.deepEqual([value, value.slice(start, end)], [example.text, example.change]);
  }
});

test("an example replaces another one, but never a text of the user", () => {
  assert.equal(withExample(first.text, second).value, second.text);
  const mine = "Add a lead for ~/code/shop";
  const { value, start, end } = withExample(mine, second);
  assert.deepEqual([value, value.slice(start, end)], [`${mine}\n\n${second.text}`, second.change]);
  assert.equal(start, value.lastIndexOf(second.change, end));
});
