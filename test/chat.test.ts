import assert from "node:assert/strict";
import { appendFileSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { ChatReader, Conversation } from "../src/chat.ts";
import { formatMessages } from "../src/mailbox.ts";
import { filesDirectory, readState, sessionFiles } from "../src/state.ts";
import type { ChatUpdate } from "../src/web/api.ts";
import { addQuotes } from "../src/web/quotes.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let reader: ChatReader;

beforeEach(async () => {
  f = new Fixture();
  await f.startWorker();
  reader = new ChatReader(100);
});

afterEach(() => f.dispose());

const user = (content: unknown, more = {}) => ({ type: "user", message: { content }, ...more });
const assistant = (...content: unknown[]) => ({ type: "assistant", message: { id: "m", content } });
const text = (text: string) => ({ type: "text", text });
const read = () => reader.read(f.env, readState(sessionFiles(f.home, "web", "t").state), filesDirectory(f.home, "web", "t"));
const rows = (update: ChatUpdate | undefined) => update?.rows.map(({ id, time, ...row }) => row);
const add = (file: string, ...records: unknown[]) => appendFileSync(file, records.map((record) => `${JSON.stringify(record)}\n`).join(""));

test("shows a plan and a question with a clear name and their first line", () => {
  f.writeTranscript("t", "a", [
    assistant({ type: "tool_use", id: "1", name: "ExitPlanMode", input: { plan: "# Move a\n\n1. Move it." } }),
    assistant({ type: "tool_use", id: "2", name: "AskUserQuestion", input: { questions: [{ question: "A or B?" }] } }),
    assistant({ type: "tool_use", id: "3", name: "mcp__linear__list_issues", input: {} }),
  ]);
  const rows = read()?.rows.map((row) => (row.kind === "tool" ? [row.name, row.summary] : row));
  assert.deepEqual(rows, [["Plan", "Move a"], ["Question", "A or B?"], ["linear · list_issues", ""]]);
});

test("shows who wrote a prompt, the answers and the tools with their results", () => {
  const worktree = f.worktree("t");
  f.writeTranscript("t", "a", [
    user("[orc] Task from the user:\n\nFix it", { timestamp: "2026-12-28T10:00:00Z" }),
    { type: "permission-mode" },
    assistant({ type: "thinking", thinking: "hm" }),
    assistant(text("I look.")),
    assistant({ type: "tool_use", id: "1", name: "Read", input: { file_path: `${worktree}/a.ts`, limit: 5 } }),
    assistant({ type: "tool_use", id: "2", name: "Bash", input: { command: "ls\npwd", description: "x" } }),
    user([{ type: "tool_result", tool_use_id: "2", content: "boom", is_error: true }]),
    user([{ type: "tool_result", tool_use_id: "1", content: [text("line"), { type: "image" }] }]),
    { type: "attachment", attachment: { type: "queued_command", prompt: "[from: user] and b" } },
    user('\n\n<pasted_content id="1">\n[from: lead] also c\n</pasted_content id="1">\n'),
    user("typed"),
    user("not shown", { isMeta: true }),
    user("not shown", { isSidechain: true }),
  ]);
  const update = read();
  assert.deepEqual([update?.reset, update?.earlier, update?.rows[0]?.time], [true, 0, "2026-12-28T10:00:00Z"]);
  assert.deepEqual(rows(update), [
    { kind: "prompt", from: "orc", text: "Task from the user:\n\nFix it" },
    { kind: "answer", text: "I look." },
    { kind: "tool", name: "Read", summary: "a.ts", input: `file_path: ${worktree}/a.ts\nlimit: 5`, result: "line\n[image]" },
    { kind: "tool", name: "Bash", summary: "ls", input: "command:\nls\npwd\ndescription: x", result: "boom", failed: true },
    { kind: "prompt", from: "user", text: "and b" },
    { kind: "prompt", from: "lead", text: "also c" },
    { kind: "prompt", from: "user", text: "typed" },
  ]);
});

test("mail of the user is a message of the user, and mail of a lead never", () => {
  const time = "2026-12-31T22:02:11.123Z";
  const files = filesDirectory(f.home, "web", "t");
  const body = addQuotes([{ from: "agent", time, extent: "all", text: "Use **a**." }], `ok?\n\nFiles for this prompt:\n- ${files}/00000000-a.png`, "data/lead");
  const message = { id: "1", to: "web/lead", ts: time };
  const own = { ...message, from: "user", chat: "data/lead", body };
  const plain = { ...message, from: "user", subject: "Hello", body: "hi" };
  const lead = { ...message, from: "data", body: `x\n\n${formatMessages([plain])}` };
  f.writeTranscript("t", "a", [
    user(`<pasted_content id="1">\n${formatMessages([own, plain])}\n</pasted_content id="1">`),
    user(formatMessages([lead])),
    user(formatMessages([plain, lead])),
  ]);
  const [first, second, ...others] = rows(read()) ?? [];
  assert.deepEqual(first, {
    ...{ kind: "prompt", from: "user", text: "ok?", mail: { chat: "data/lead" } },
    files: [{ name: "a.png", url: "/files/web/t/00000000-a.png", isImage: true }],
    quotes: [{ from: "agent", time, extent: "all", text: "Use a." }],
  });
  assert.deepEqual(second, { kind: "prompt", from: "user", text: "hi", mail: { subject: "Hello" } });
  assert.deepEqual(others.map((row) => row.kind === "prompt" && [row.from, row.mail]), [["orc", undefined], ["orc", undefined]]);
});

test("shows commands and messages of Claude Code as events", () => {
  f.writeTranscript("t", "a", [
    user("<command-name>/compact</command-name>\n<command-message>compact</command-message>\n<command-args>short</command-args>"),
    user("<local-command-stdout>ok</local-command-stdout>"),
    user("This session is being continued", { isCompactSummary: true }),
    user("<task-notification>\n<summary>Build is done</summary>\n</task-notification>"),
    user([text("[Request interrupted by user]")]),
    { ...assistant(text("API Error: 529")), isApiErrorMessage: true },
  ]);
  assert.deepEqual(rows(read()), [
    { kind: "event", text: "/compact short" },
    { kind: "event", text: "Claude Code compacted the conversation", detail: "This session is being continued" },
    { kind: "event", text: "Build is done" },
    { kind: "event", text: "Interrupted" },
    { kind: "event", text: "API Error: 529", failed: true },
  ]);
});

test("reads only what is new, also with half a line and a late result", () => {
  const file = f.writeTranscript("t", "a", [user("q"), assistant({ type: "tool_use", id: "1", name: "Bash", input: { command: "ls" } })]);
  assert.equal(read()?.rows.length, 2);
  assert.equal(read(), undefined);
  const line = `${JSON.stringify(assistant(text("größer ✓")))}\n`;
  const bytes = Buffer.from(line);
  const half = bytes.indexOf("ß") + 1; // In the middle of a character.
  appendFileSync(file, bytes.subarray(0, half));
  assert.equal(read(), undefined);
  appendFileSync(file, bytes.subarray(half));
  add(file, user([{ type: "tool_result", tool_use_id: "1", content: "a.ts" }]));
  const update = read();
  assert.deepEqual([update?.reset, update?.rows.map(({ id }) => id)], [false, [1, 2]]);
  assert.deepEqual(rows(update), [
    { kind: "tool", name: "Bash", summary: "ls", input: "command: ls", result: "a.ts" },
    { kind: "answer", text: "größer ✓" },
  ]);
});

test("reads a long transcript in parts, also with a line that is longer than a part", () => {
  const picture = { type: "image", source: { data: "ü".repeat(2_500_000) } };
  const call = (id: string) => assistant({ type: "tool_use", id, name: "Read", input: { file_path: id } });
  const result = (id: string, ...content: unknown[]) => user([{ type: "tool_result", tool_use_id: id, content }]);
  f.writeTranscript("t", "a", [call("1"), result("1", text("one"), picture), call("2"), result("2", text("two")), user("end")]);
  const conversation = new Conversation();
  const readPart = () => conversation.readPart(f.env, readState(sessionFiles(f.home, "web", "t").state), filesDirectory(f.home, "web", "t"));
  assert.equal(readPart(), false);
  assert.equal(readPart(), true);
  const { isNew, rows } = conversation.since(0);
  assert.deepEqual([isNew, rows.map((row) => (row.kind === "tool" ? row.result : row.kind === "prompt" && row.text))], [true, ["one\n[image]", "two", "end"]]);
  assert.ok(conversation.size > 0 && conversation.size < 1_000, "a picture does not count, because orc does not keep it");
});

test("starts again if somebody has written the transcript again, also with a longer text", () => {
  f.writeTranscript("t", "a", [user("one")]);
  read();
  f.writeTranscript("t", "a", [user("two"), user("three")]);
  const update = read();
  assert.deepEqual([update?.reset, view(update)[0]], [true, ["two", "three"]]);
});

test("two pages share a conversation, and each one gets what it does not have", () => {
  const file = f.writeTranscript("t", "a", [user("1"), user("2"), user("3")]);
  const conversation = new Conversation();
  const pages = [new ChatReader(100, conversation), new ChatReader(2, conversation)];
  const readAll = () => pages.map((page) => page.read(f.env, readState(sessionFiles(f.home, "web", "t").state), filesDirectory(f.home, "web", "t")));
  assert.deepEqual(readAll().map((update) => [update?.reset, update?.earlier, view(update)[0]]), [[true, 0, ["1", "2", "3"]], [true, 1, ["2", "3"]]]);
  add(file, user("4"));
  assert.deepEqual(readAll().map((update) => [update?.reset, view(update)[0]]), [[false, ["4"]], [false, ["4"]]]);
  assert.deepEqual(readAll(), [undefined, undefined]);
  // For example after /clear.
  f.writeTranscript("t", "b", [user("new")], -5);
  assert.deepEqual(readAll().map((update) => [update?.reset, view(update)[0]]), [[true, ["new"]], [true, ["new"]]]);
});

test("starts again with a new transcript, for example after /clear", () => {
  f.writeTranscript("t", "a", [user("old")], -1);
  read();
  f.writeTranscript("t", "b", [user("new")], -2);
  assert.deepEqual([read()?.reset, read()], [true, undefined]);
});

test("leaves out old rows and says how many", () => {
  f.writeTranscript("t", "a", [user("1"), user("2"), user("3")]);
  reader = new ChatReader(2);
  const update = read();
  assert.deepEqual([update?.earlier, update?.rows.map(({ id }) => id)], [1, [1, 2]]);
  f.writeTranscript("t", "a", [user("x".repeat(30_000))]);
  reader = new ChatReader(2);
  assert.match(JSON.stringify(read()?.rows[0]), /… \(10000 more characters are in the transcript\)/);
});

test("a session without a transcript has an empty chat, and the page hears of it one time", () => {
  assert.deepEqual(read(), { reset: true, earlier: 0, rows: [], queued: [] });
  assert.equal(read(), undefined);
});

/** In the future, because an older transcript belongs to an older worker. */
const at = (second: number) => new Date(Date.now() + second * 1_000).toISOString();
const queue = (second: number, operation: string, content?: string) => ({ type: "queue-operation", operation, timestamp: at(second), ...(content !== undefined && { content }) });
const prompt = (second: number, content: string, promptSource = "queued") => user(content, { timestamp: at(second), promptSource });
const absorbed = (second: number, text: string) => ({ type: "attachment", timestamp: at(second), attachment: { type: "queued_command", prompt: text } });
/** The texts of the rows, and of what waits. */
const view = (update: ChatUpdate | undefined) => [
  update?.rows.map((row) => ("text" in row ? row.text : row.name)),
  update?.queued.map(({ prompt }) => prompt && (prompt.from === "user" ? prompt.text : `${prompt.from}: ${prompt.text}`)),
];

test("prompts wait in their order, and get their rows when the turn is over", () => {
  const file = f.writeTranscript("t", "a", [prompt(0, "go", "typed"), queue(1, "enqueue", "[from: user] one"), queue(2, "enqueue", '<pasted_content id="1">\n[from: lead] two\n</pasted_content id="1">')]);
  assert.deepEqual(view(read()), [["go"], ["one", "lead: two"]]);
  // Another page, or the same one after a reload.
  reader = new ChatReader(100);
  assert.deepEqual(view(read()), [["go"], ["one", "lead: two"]]);
  assert.equal(read(), undefined);
  // Until the row is there, the prompt still waits. An old answer can come between them.
  add(file, queue(3, "dequeue"), queue(3, "dequeue"), { ...assistant(text("half")), timestamp: at(2) });
  assert.deepEqual(view(read()), [["half"], ["one", "lead: two"]]);
  add(file, prompt(3, "[from: user] one"));
  assert.deepEqual(view(read()), [["one"], ["lead: two"]]);
  add(file, prompt(3, '<pasted_content id="1">\n[from: lead] two\n</pasted_content id="1">'));
  assert.deepEqual(view(read()), [["two"], []]);
});

test("Claude reads a prompt in the middle of a turn, and the user takes others back in the terminal", () => {
  const file = f.writeTranscript("t", "a", [queue(1, "enqueue", "same"), queue(2, "enqueue", "same"), queue(3, "enqueue", "last")]);
  assert.deepEqual(view(read()), [[], ["same", "same", "last"]]);
  add(file, queue(4, "remove", "same"));
  assert.equal(read(), undefined);
  add(file, absorbed(1, "same"));
  assert.deepEqual(view(read()), [["same"], ["same", "last"]]);
  add(file, queue(5, "popAll", "same"), queue(5, "popAll", "last"));
  assert.deepEqual(view(read()), [[], []]);
});

test("a command and the messages of orc, of a subagent and of Claude Code itself do not wait as a message", () => {
  const notification = "<task-notification>\n<summary>Done</summary>\n</task-notification>";
  const texts = ["/context", "[orc] 1 message", '<agent-message from="a">hi</agent-message>', notification, "mine"];
  const file = f.writeTranscript("t", "a", texts.map((content, i) => queue(i, "enqueue", content)));
  assert.deepEqual(view(read()), [[], ["mine"]]);
  // Claude Code takes the message of the user before the older notification.
  add(file, queue(8, "dequeue"), prompt(8, "mine"), { ...assistant(text("ok")), timestamp: at(9) });
  assert.deepEqual(view(read()), [["mine", "ok"], []]);
});

test("a prompt that Claude Code writes itself does not wait any more when its row comes", () => {
  const limit = "Your usage limit has reset. Continue the task.";
  const system = (second: number, content: string) => ({ ...prompt(second, content, "system"), isMeta: true });
  const file = f.writeTranscript("t", "a", [queue(1, "enqueue", limit), queue(1, "dequeue"), system(1, limit)]);
  assert.deepEqual(view(read()), [[], []]);
  // During a turn, it looks like a message of the user until Claude reads it.
  add(file, queue(2, "enqueue", limit), queue(3, "enqueue", "mine"));
  assert.deepEqual(view(read()), [[], [limit, "mine"]]);
  add(file, queue(4, "dequeue"), queue(4, "dequeue"), system(4, limit), prompt(4, "mine"));
  assert.deepEqual(view(read()), [["mine"], []]);
  // After a compaction, its text is not known. Another hidden row says nothing about what waits.
  add(file, queue(5, "enqueue"), queue(6, "dequeue"), { ...system(6, "A hint."), promptSource: undefined });
  assert.deepEqual(view(read()), [[], [undefined]]);
  add(file, system(6, limit));
  assert.deepEqual(view(read()), [[], []]);
});

test("during a compaction, the text is missing until the row comes", () => {
  const file = f.writeTranscript("t", "a", [queue(1, "enqueue"), queue(2, "enqueue")]);
  assert.deepEqual(view(read()), [[], [undefined, undefined]]);
  add(file, queue(3, "dequeue"), queue(3, "dequeue"), prompt(3, "one"), prompt(3, "two"));
  assert.deepEqual(view(read()), [["one", "two"], []]);
});

test("a prompt without a row does not wait for ever", () => {
  f.writeTranscript("t", "a", [queue(-30, "enqueue", "gone"), queue(-20, "dequeue"), queue(-3, "enqueue", "two"), queue(-1, "dequeue")]);
  assert.deepEqual(view(read()), [[], ["two"]]);
});

test("a prompt that waited when Claude Code ended says that nobody read it, at its place", () => {
  const { starts } = sessionFiles(f.home, "web", "t");
  const id = "11111111-2222-3333-4444-555555555555";
  const file = f.writeTranscript("t", id, [prompt(0, "go", "typed"), queue(1, "enqueue", "lost")]);
  writeFileSync(starts, `launch\n${id} 1 worker\n${id} 2 worker ${at(-5)}\n`);
  assert.deepEqual(view(read()), [["go"], ["lost"]]);
  appendFileSync(starts, `launch ${at(5)}\n${id} 3 worker ${at(5)}\n`);
  const update = read();
  assert.deepEqual([rows(update), update?.queued], [[{ kind: "prompt", from: "user", text: "lost", isUnread: true }], []]);
  assert.equal(read(), undefined);
  add(file, prompt(10, "next", "typed"));
  reader = new ChatReader(100);
  assert.deepEqual(view(read()), [["go", "lost", "next"], []]);
});

test("without the times of the starts, the next typed prompt says that the older ones are gone", () => {
  const records = [queue(1, "enqueue", "lost"), queue(7, "enqueue", "new"), prompt(5, "typed", "typed")];
  f.writeTranscript("t", "a", records);
  const update = read();
  assert.deepEqual(view(update), [["lost", "typed"], ["new"]]);
  assert.deepEqual(update?.rows.map((row) => row.kind === "prompt" && row.isUnread), [true, undefined]);
});
