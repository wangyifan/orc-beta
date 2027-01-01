import assert from "node:assert/strict";
import { test } from "node:test";
import type { Conversation } from "../src/chat.ts";
import { Conversations } from "../src/web/conversations.ts";

/** A page opens the conversation, reads so many characters, and leaves it. */
function visit(all: Conversations, name: string, size: number): Conversation {
  const conversation = all.enter(name);
  conversation.size = size;
  all.leave(name);
  return conversation;
}

/** True if the conversation is still there. */
function has(all: Conversations, name: string, conversation: Conversation): boolean {
  const found = all.enter(name);
  all.leave(name);
  return found === conversation;
}

test("a conversation stays after its last page, and several pages share it", () => {
  const all = new Conversations(100);
  const first = all.enter("a");
  assert.equal(all.enter("a"), first);
  assert.notEqual(all.enter("b"), first);
  all.leave("a");
  all.leave("a");
  assert.equal(all.enter("a"), first);
});

test("above the limit, those that the pages left first go", () => {
  const all = new Conversations(100);
  const [a, b, c] = ["a", "b", "c"].map((name) => visit(all, name, 40)) as [Conversation, Conversation, Conversation];
  assert.deepEqual([has(all, "c", c), has(all, "b", b), has(all, "a", a)], [true, true, false]);
});

test("the last one stays also if it is larger than the limit, and an open one never goes", () => {
  const all = new Conversations(100);
  const open = all.enter("open");
  open.size = 500;
  const small = visit(all, "small", 10);
  const large = visit(all, "large", 500);
  assert.equal(all.enter("open"), open);
  assert.equal(has(all, "large", large), true);
  assert.equal(has(all, "small", small), false);
});
