import assert from "node:assert/strict";
import { test } from "node:test";
import { LATE_MS, type SentPrompt, SentPrompts, SETTLE_MS } from "../src/browser/sent.ts";
import type { ChatFile, ChatQuote, ChatRow, PromptRow, QueuedView } from "../src/web/api.ts";
import { addQuotes, shortQuote, splitQuotes } from "../src/web/quotes.ts";

const at = (second: number) => `2026-12-29T10:00:${String(second).padStart(2, "0")}.000Z`;
const user = (id: number, text: string, more: Partial<PromptRow> = {}): ChatRow => ({ id, time: at(id), kind: "prompt", from: "user", text, ...more });
const answer = (id: number): ChatRow => ({ id, time: at(id), kind: "answer", text: "ok" });
const file = (name: string): ChatFile => ({ name, url: `/files/web/t/${name}`, isImage: false });
const shown = (sent: SentPrompts, now = 0) => sent.rows(now).map((row) => row.kind === "prompt" && row.text);

test("the row of the transcript takes the place of the prompt", () => {
  const sent = new SentPrompts();
  sent.confirm([user(0, "old"), answer(1)]);
  sent.add("  hello\tyou\n");
  assert.deepEqual(sent.rows(0), [{ id: -1, kind: "prompt", from: "user", text: "hello    you", sent: "sending" }]);
  sent.confirm([user(2, "hello    you")]);
  assert.deepEqual(shown(sent), []);
});

test("an older row with the same text is not the prompt, also if all rows come again", () => {
  const sent = new SentPrompts();
  const old = [user(0, "go on"), answer(1)];
  sent.confirm(old);
  sent.add("go on");
  sent.confirm(old);
  assert.deepEqual(shown(sent), ["go on"]);
  sent.confirm([...old, user(2, "go on")]);
  assert.deepEqual(shown(sent), []);
});

test("mail of the user in the same chat takes the place of no prompt", () => {
  const sent = new SentPrompts();
  sent.add("go on");
  sent.confirm([user(0, "go on", { mail: { chat: "web/lead" } })]);
  assert.deepEqual(shown(sent), ["go on"]);
  // Nor does a mail with another text, although there is only one of both.
  sent.confirm([user(1, "hello", { mail: {} })]);
  assert.deepEqual(shown(sent), ["go on"]);
  sent.confirm([user(2, "go on")]);
  assert.deepEqual(shown(sent), []);
});

test("two equal prompts need two rows", () => {
  const sent = new SentPrompts();
  sent.add("again");
  sent.add("again");
  sent.confirm([user(0, "again")]);
  assert.deepEqual(sent.rows(0).map(({ id }) => id), [-2]);
  // A new connection brings the first row again.
  sent.confirm([user(0, "again"), answer(1)]);
  assert.deepEqual(shown(sent), ["again"]);
  sent.confirm([user(2, "again")]);
  assert.deepEqual(shown(sent), []);
});

test("both rows can come at the same time", () => {
  const sent = new SentPrompts();
  sent.add("again");
  sent.add("again");
  sent.confirm([user(0, "again"), answer(1), user(2, "again")]);
  assert.deepEqual(shown(sent), []);
});

test("spaces, tabs, line breaks and the marks of a paste make no difference", () => {
  const sent = new SentPrompts();
  sent.add("a");
  sent.add("if x:\n\treturn\n\n\nend");
  sent.confirm([user(0, "if x:\n    return\n\nend")]);
  assert.deepEqual(shown(sent), ["a"]);
  sent.add("<pasted_content id=\"1\">b</pasted_content>");
  sent.confirm([user(1, "b")]);
  assert.deepEqual(shown(sent), ["a"]);
});

test("a very long prompt is known by its start, because the server cuts it", () => {
  const sent = new SentPrompts();
  sent.add("a");
  sent.add("word ".repeat(5_000));
  sent.confirm([user(0, `${"word ".repeat(4_000)}\n… (5000 more characters are in the transcript)`)]);
  assert.deepEqual(shown(sent), ["a"]);
});

test("a changed text is the prompt if there is only one of both", () => {
  const sent = new SentPrompts();
  sent.confirm([user(0, "old")]);
  sent.add("one");
  sent.confirm([user(0, "old"), answer(1), user(2, "something else")]);
  assert.deepEqual(shown(sent), []);
});

test("a changed text is nothing if two prompts are on their way, or if two rows come", () => {
  const sent = new SentPrompts();
  sent.add("one");
  sent.add("two");
  sent.confirm([user(0, "something else")]);
  assert.deepEqual(shown(sent), ["one", "two"]);
  sent.confirm([user(1, "one")]);
  sent.confirm([user(2, "x"), user(3, "y")]);
  assert.deepEqual(shown(sent), ["two"]);
});

test("a message of the lead or of orc and an answer are not the prompt", () => {
  const sent = new SentPrompts();
  sent.add("hello");
  sent.confirm([user(0, "hello", { from: "orc" }), user(1, "hello", { from: "lead" }), answer(2)]);
  assert.deepEqual(shown(sent), ["hello"]);
});

test("files count, also without a text", () => {
  const sent = new SentPrompts();
  sent.add("", [file("a.txt")]);
  sent.add("");
  // The server can change the name of a file.
  sent.confirm([user(0, "", { files: [file("a-1.txt")] })]);
  assert.deepEqual(sent.rows(0).map(({ id }) => id), [-2]);
});

test("the page shows the files with their address after the upload", () => {
  const sent = new SentPrompts();
  const prompt = sent.add("look", [{ name: "a b.txt", url: "", isImage: false }]);
  prompt.files = [file("a-b.txt")];
  assert.deepEqual(sent.rows(0).map((row) => row.kind === "prompt" && row.files), [[file("a-b.txt")]]);
});

test("a new transcript, for example after /clear, has the prompt although its rows begin with 0 again", () => {
  const sent = new SentPrompts();
  sent.confirm([user(20, "old"), answer(21)]);
  sent.add("new");
  sent.confirm([{ ...user(0, "new"), time: at(22) }]);
  assert.deepEqual(shown(sent), []);
});

test("an error removes the prompt, and a later equal row belongs to the next one", () => {
  const sent = new SentPrompts();
  sent.remove(sent.add("hello"));
  assert.deepEqual(shown(sent), []);
  sent.add("hello");
  sent.confirm([user(0, "hello")]);
  assert.deepEqual(shown(sent), []);
});

test("after a reload the page knows no prompts, and the rows need none", () => {
  const sent = new SentPrompts();
  sent.confirm([user(0, "hello"), user(1, "hello")]);
  assert.deepEqual([shown(sent), sent.takeLost(LATE_MS, 0)], [[], []]);
});

const textsOf = (prompts: SentPrompt[]) => prompts.map(({ text }) => text);

test("a prompt without a row says so after 10 s, and stays as long as the session is not free", () => {
  const sent = new SentPrompts();
  const prompt = sent.add("hello");
  prompt.sent = 1_000;
  assert.equal(sent.rows(1_000 + LATE_MS - 1)[0]?.sent, "sending");
  assert.equal(sent.rows(1_000 + LATE_MS)[0]?.sent, "late");
  // The page asks for lost prompts only if the session is free. With an open question, nobody calls takeLost.
  assert.deepEqual(shown(sent, 60 * LATE_MS), ["hello"]);
  sent.confirm([user(0, "hello")]);
  assert.deepEqual(sent.takeLost(60 * LATE_MS, 0), []);
});

test("a lost prompt comes back one time, but not before 10 s", () => {
  const sent = new SentPrompts();
  const prompt = sent.add("hello");
  // The time counts from the end of the action, because an upload can take long.
  assert.deepEqual(sent.takeLost(5 * LATE_MS, 0), []);
  prompt.sent = 1_000;
  assert.deepEqual(sent.takeLost(1_000 + LATE_MS - 1, 0), []);
  assert.deepEqual(sent.takeLost(1_000 + LATE_MS, 0), [prompt]);
  assert.deepEqual([shown(sent), sent.takeLost(5 * LATE_MS, 0)], [[], []]);
});

test("a row that comes after a lost prompt came back brings no second copy", () => {
  const sent = new SentPrompts();
  sent.add("hello").sent = 0;
  sent.takeLost(LATE_MS, 0);
  sent.confirm([user(0, "hello")]);
  assert.deepEqual([shown(sent), sent.takeLost(5 * LATE_MS, 0)], [[], []]);
});

test("lost prompts come back together and in their order", () => {
  const sent = new SentPrompts();
  sent.add("one").sent = 0;
  const two = sent.add("two");
  // The second one is still on its way, or not late yet.
  assert.deepEqual(sent.takeLost(LATE_MS, 0), []);
  two.sent = 3_000;
  assert.deepEqual(sent.takeLost(LATE_MS, 0), []);
  assert.deepEqual(textsOf(sent.takeLost(3_000 + LATE_MS, 0)), ["one", "two"]);
});

test("the transcript has one of two prompts, and only the other one comes back", () => {
  const sent = new SentPrompts();
  sent.add("one").sent = 0;
  sent.add("two").sent = 0;
  sent.confirm([user(0, "two")]);
  assert.deepEqual(textsOf(sent.takeLost(LATE_MS, 0)), ["one"]);
});

test("directly after the end of a turn, Claude Code can still begin with the prompt", () => {
  const sent = new SentPrompts();
  sent.add("hello").sent = 0;
  const end = 3 * LATE_MS;
  assert.equal(sent.areLost(end + SETTLE_MS - 1, end), false);
  assert.deepEqual(sent.takeLost(end + SETTLE_MS - 1, end), []);
  assert.equal(sent.areLost(end + SETTLE_MS, end), true);
  assert.deepEqual(textsOf(sent.takeLost(end + SETTLE_MS, end)), ["hello"]);
});

const quote = (text: string): ChatQuote => ({ from: "agent", time: at(0), extent: "all", text });

test("the row takes the place of a prompt with quotes, and both show the same", () => {
  const sent = new SentPrompts();
  sent.add("a");
  sent.add("why?", [], [quote("long ".repeat(100)), quote("two\n\nlines")]);
  const { sent: state, id, ...shown } = sent.rows(0)[1]!;
  // The way of the prompt: the server writes it, and reads it back from the transcript.
  const { quotes, text } = splitQuotes(addQuotes([quote("long ".repeat(100)), quote("two\n\nlines")], "why?"));
  const row = user(1, text, { quotes: quotes.map(shortQuote) });
  assert.deepEqual({ ...shown, id: 1, time: at(1) }, row);
  sent.confirm([row]);
  assert.deepEqual(sent.rows(0).map(({ id }) => id), [-1]);
});

test("two equal texts with another number of quotes are two prompts", () => {
  const sent = new SentPrompts();
  sent.add("why?", [], [quote("a")]);
  sent.add("why?");
  sent.confirm([user(0, "why?")]);
  assert.deepEqual(sent.rows(0).map(({ id }) => id), [-1]);
  sent.confirm([user(1, "why?", { quotes: [quote("a")] })]);
  assert.deepEqual(sent.takeLost(LATE_MS, 0), []);
  assert.deepEqual(sent.rows(0), []);
});

test("a lost prompt comes back with its whole quotes", () => {
  const sent = new SentPrompts();
  const long = quote("long ".repeat(100));
  sent.add("why?", [], [long]).sent = 0;
  assert.deepEqual(sent.takeLost(LATE_MS, 0)[0]?.quotes, [long]);
});

const waits = (id: number, text: string | undefined, second: number): QueuedView => ({ id, time: at(second), ...(text !== undefined && { prompt: { kind: "prompt", from: "user", text } }) });
const states = (sent: SentPrompts, now = 0) => sent.rows(now).map(({ text, sent }) => [text, sent]);

test("a prompt during a turn has the icon at once, until the queue of Claude Code has it", () => {
  const sent = new SentPrompts();
  sent.confirm([user(0, "old")]);
  sent.add("free");
  sent.add("one", [], [], true).sent = 0;
  assert.deepEqual(states(sent), [["free", "sending"], ["one", "queued"]]);
  assert.deepEqual(states(sent, LATE_MS), [["free", "sending"], ["one", "late"]]);
  sent.confirm([], [waits(1, "one", 2)]);
  assert.deepEqual(states(sent), [["free", "sending"]]);
});

test("two equal prompts need two places in the queue, and the list that comes again is no second place", () => {
  const sent = new SentPrompts();
  sent.add("again", [], [], true);
  sent.add("again", [], [], true);
  sent.confirm([], [waits(1, "again", 1)]);
  sent.confirm([answer(2)], [waits(1, "again", 1)]);
  assert.deepEqual(shown(sent), ["again"]);
  // Claude reads the first one. The second one is still on its way.
  sent.confirm([user(3, "again")], []);
  assert.deepEqual(shown(sent), ["again"]);
  sent.confirm([], [waits(2, "again", 4)]);
  assert.deepEqual(shown(sent), []);
});

test("the row of a prompt that waited takes the place of no other prompt", () => {
  const sent = new SentPrompts();
  sent.confirm([user(0, "old")], [waits(1, "first", 1)]);
  sent.add("second", [], [], true);
  // The time of the row is the one of the click, before the time in the queue.
  sent.confirm([{ ...user(3, "first"), time: "2026-12-29T10:00:00.960Z" }], []);
  assert.deepEqual(shown(sent), ["second"]);
});

test("during a compaction, Claude Code does not tell the text, and the prompt is not lost", () => {
  const sent = new SentPrompts();
  sent.add("hello").sent = 0;
  sent.confirm([], [waits(1, undefined, 1)]);
  assert.deepEqual(states(sent, 9 * LATE_MS), [["hello", "queued"]]);
  assert.deepEqual(sent.takeLost(9 * LATE_MS, 0), []);
  sent.confirm([user(2, "hello")], []);
  assert.deepEqual([shown(sent), sent.unknown], [[], 0]);
});
