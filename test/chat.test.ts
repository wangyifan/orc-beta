import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { afterEach, beforeEach, test } from "node:test";
import { ChatReader } from "../src/chat.ts";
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
  assert.deepEqual([update?.reset, update?.rows.map(({ id }) => id)], [false, [2, 1]]);
  assert.deepEqual(rows(update), [
    { kind: "answer", text: "größer ✓" },
    { kind: "tool", name: "Bash", summary: "ls", input: "command: ls", result: "a.ts" },
  ]);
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
  assert.deepEqual(read(), { reset: true, earlier: 0, rows: [] });
  assert.equal(read(), undefined);
});
