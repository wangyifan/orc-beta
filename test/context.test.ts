import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { contextTexts, shortNumber } from "../src/browser/context.ts";
import { readContext } from "../src/context.ts";
import { runHook } from "../src/hook.ts";
import { runLead } from "../src/lead.ts";
import { readState, sessionFiles } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runLead, "start", "web");
});

afterEach(() => f.dispose());

const [A, B] = [randomUUID(), randomUUID()] as [string, string];
const MODEL = "claude-opus-5-6";
const directory = () => join(f.home, "web");
const context = () => readContext(f.env, readState(sessionFiles(f.home, "web", "lead").state));
const at = (seconds: number) => new Date(Date.now() + seconds * 1000).toISOString();

function hook(event: string, input: object = {}, id = A): void {
  const path = join(f.claudeConfig, "projects", directory().replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
  runHook(event, () => JSON.stringify({ transcript_path: path, ...input }), { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "lead", CLAUDE_PID: "1" });
}

const windowOf = (size: number, model = MODEL) => ({ model, context_window: { context_window_size: size } });
const write = (records: unknown[], id = A) => f.writeTranscriptOf(directory(), id, records);

/** An answer whose three parts of the input have this sum. */
function answer(used: number, { model = MODEL, seconds = 0, ...others }: Record<string, unknown> & { seconds?: number } = {}) {
  const usage = { input_tokens: 2, cache_read_input_tokens: used - 1002, cache_creation_input_tokens: 1000, output_tokens: 700 };
  return { type: "assistant", timestamp: at(seconds), message: { id: "m", model, usage, stop_reason: "end_turn", content: [] }, ...others };
}
const prompt = (seconds = 0) => ({ type: "user", timestamp: at(seconds), message: { content: "go on" } });
/** The size after the compaction is without the system prompt and the tools, so it is not the size of the context. */
const boundary = (seconds = 0) => ({
  ...{ type: "system", subtype: "compact_boundary", timestamp: at(seconds) },
  compactMetadata: { trigger: "auto", preTokens: 367_264, postTokens: 57_344 },
});

test("the context is the whole input of the last answer, and the window comes from the hooks", () => {
  hook("SessionStart", { source: "startup" });
  write([prompt(), answer(100_000), prompt(), answer(333_014)]);
  assert.deepEqual(context(), { used: 333_014, size: undefined }, "no hook has told the size yet");
  hook("PreToolUse", { tool_name: "Bash", ...windowOf(1_000_000) });
  assert.deepEqual(context(), { used: 333_014, size: 1_000_000 });
  // An event without these fields does not remove the size.
  hook("UserPromptSubmit");
  assert.deepEqual(context(), { used: 333_014, size: 1_000_000 });
});

test("a turn that still runs updates the context with each answer", () => {
  hook("SessionStart", { source: "startup" });
  hook("PreToolUse", { tool_name: "Bash", ...windowOf(1_000_000) });
  const records: unknown[] = [prompt(), answer(20_000)];
  write(records);
  assert.equal(context()?.used, 20_000);
  write([...records, { type: "user", timestamp: at(0), message: { content: [{ type: "tool_result", content: "x".repeat(700_000) }] } }]);
  assert.equal(context()?.used, 20_000, "also before a large result");
  write([...records, prompt(), answer(45_000)]);
  assert.equal(context()?.used, 45_000);
});

test("a new lead without an answer has no context", () => {
  assert.equal(context(), undefined, "no transcript");
  hook("SessionStart", { source: "startup" });
  write([prompt()]);
  assert.equal(context(), undefined);
});

test("subagents and messages of Claude Code itself do not count", () => {
  hook("SessionStart", { source: "startup" });
  hook("Stop", windowOf(1_000_000));
  const error = { ...answer(1002, { model: "<synthetic>" }), isApiErrorMessage: true };
  write([answer(50_000), answer(9_000, { isSidechain: true }), error, answer(1002, { model: "<synthetic>" })]);
  assert.deepEqual(context(), { used: 50_000, size: 1_000_000 });
  // The hook of a subagent has the model and the window of the subagent.
  hook("PreToolUse", { tool_name: "Read", agent_id: "a1", ...windowOf(200_000) });
  assert.deepEqual(context(), { used: 50_000, size: 1_000_000 });
});

test("after a compaction there is no number until the next answer", () => {
  hook("SessionStart", { source: "startup" });
  const before = [prompt(-9), answer(367_000, { seconds: -8 }), boundary(-5), { ...prompt(-6), isCompactSummary: true }];
  write(before);
  assert.equal(context(), undefined);
  write([...before, answer(119_662)]);
  assert.equal(context()?.used, 119_662);
});

test("a file that begins with a compaction has old answers after it", () => {
  hook("SessionStart", { source: "startup" });
  const kept = [{ type: "mode" }, boundary(-5), { ...prompt(-6), isCompactSummary: true }, prompt(-9), answer(367_000, { seconds: -8 })];
  write(kept);
  assert.equal(context(), undefined);
  write([...kept, prompt(-2), answer(119_662, { seconds: -1 })]);
  assert.equal(context()?.used, 119_662);
});

test("a copied answer without its numbers gives no context", () => {
  hook("SessionStart", { source: "startup" });
  const empty = answer(0);
  Object.assign(empty.message.usage, { input_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
  write([answer(50_000), empty]);
  assert.equal(context(), undefined);
});

test("after /clear the old number is gone, also before the new conversation has a file", () => {
  hook("SessionStart", { source: "startup" });
  write([prompt(), answer(333_014)]);
  assert.equal(context()?.used, 333_014);
  hook("SessionStart", { source: "clear" }, B);
  assert.equal(context(), undefined, "no file");
  write([prompt(1)], B);
  assert.equal(context(), undefined, "no answer");
  write([prompt(1), answer(24_000, { seconds: 2 })], B);
  assert.equal(context()?.used, 24_000);
  hook("SessionStart", { source: "resume" }, A);
  assert.equal(context()?.used, 333_014, "/resume of the first one");
});

test("a move to the background keeps the number until the new file has an answer", () => {
  hook("SessionStart", { source: "startup" });
  write([prompt(), answer(333_014), { type: "continued-in", timestamp: at(0), continuedInSessionId: B }]);
  hook("SessionStart", { source: "fork" }, B);
  assert.equal(context()?.used, 333_014);
  write([prompt(1), answer(340_000, { seconds: 2 })], B);
  assert.equal(context()?.used, 340_000);
});

test("after a change of the model, the size is absent until the hook and the answer agree", () => {
  hook("SessionStart", { source: "startup" });
  hook("Stop", windowOf(1_000_000));
  write([answer(150_000)]);
  hook("PreToolUse", { tool_name: "Bash", ...windowOf(200_000, "claude-sonnet-4-6") });
  assert.deepEqual(context(), { used: 150_000, size: undefined }, "the hook is first");
  write([answer(150_000), answer(151_000, { model: "claude-sonnet-4-6" })]);
  assert.deepEqual(context(), { used: 151_000, size: 200_000 });
  hook("Stop", windowOf(1_000_000, "claude-sonnet-4-6[1m]"));
  assert.deepEqual(context(), { used: 151_000, size: 1_000_000 }, "the name in the transcript has no [1m]");
  write([answer(152_000, { model: "someone-elses-model" })]);
  assert.deepEqual(context(), { used: 152_000, size: undefined }, "the answer is first");
});

test("a size that is too small for the context is wrong", () => {
  hook("SessionStart", { source: "startup" });
  hook("Stop", windowOf(200_000));
  write([answer(333_014)]);
  assert.deepEqual(context(), { used: 333_014, size: undefined });
});

test("a start forgets the size, because the settings can be new", async () => {
  hook("Stop", windowOf(1_000_000));
  await f.run(runLead, "stop", "web");
  await f.run(runLead, "start", "web");
  assert.equal(readState(sessionFiles(f.home, "web", "lead").state).window, undefined);
});

test("the page writes short numbers and exact ones", () => {
  assert.deepEqual([0, 999, 1000, 333_014, 999_499, 999_500, 1_000_000, 1_048_576, 1_500_000].map(shortNumber), ["0", "999", "1k", "333k", "999k", "1M", "1M", "1M", "1.5M"]);
  assert.deepEqual(contextTexts({ used: 333_014, size: 1_000_000 }), {
    percent: 33,
    level: "low",
    tokens: "333k/1M",
    tooltip: "Context window: 333,014 of 1,000,000 tokens (33%)",
    spoken: "Context 33% full, 333k of 1M tokens",
  });
  assert.deepEqual(contextTexts({ used: 333_014 }), { tokens: "333k", tooltip: "Context window: 333,014 tokens", spoken: "Context: 333k tokens" });
});

test("the bar is green below 40%, yellow below 60% and red from there on, after the rounded number", () => {
  const levels = [39, 39.4, 39.5, 40, 59.4, 59.5, 60, 90, 100].map((used) => {
    const { percent, level } = contextTexts({ used: used * 10_000, size: 1_000_000 });
    return [percent, level];
  });
  assert.deepEqual(levels, [
    [39, "low"],
    [39, "low"],
    [40, "high"],
    [40, "high"],
    [59, "high"],
    [60, "full"],
    [60, "full"],
    [90, "full"],
    [100, "full"],
  ]);
  assert.equal(contextTexts({ used: 333_014 }).level, undefined, "no bar");
});
