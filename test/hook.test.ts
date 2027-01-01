import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { hookEvents, type HookInput, runHook } from "../src/hook.ts";
import { readMessages } from "../src/mailbox.ts";
import { runRm } from "../src/sessions.ts";
import { sessionSettings } from "../src/settings.ts";
import { LEAD, readState, type Role, sessionFiles, writeState } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;
let file: string;

beforeEach(async () => {
  f = new Fixture();
  await f.startWorker();
  file = sessionFiles(f.home, "web", "t").state;
});

afterEach(() => f.dispose());

const sessionEnv = () => ({ ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t" });
const hook = (event: string, input: HookInput = {}) => runHook(event, () => JSON.stringify(input), sessionEnv());
const log = () => readFileSync(join(f.home, "logs/hooks.log"), "utf8");

function activity(): unknown[] {
  const { status, reason, tool, message } = readState(file);
  return [status, reason ?? tool, message].filter((value) => value !== undefined);
}

test("follows a turn with a permission prompt", () => {
  hook("SessionStart", { source: "startup" });
  assert.deepEqual(activity(), ["waiting", "idle"]);
  hook("UserPromptSubmit");
  assert.deepEqual(activity(), ["working"]);
  hook("PreToolUse", { tool_name: "Bash" });
  assert.deepEqual(activity(), ["working", "Bash"]);
  hook("PermissionRequest", { tool_name: "Bash", tool_input: { command: "touch x\nls" } });
  assert.deepEqual(activity(), ["waiting", "permission", "Bash: touch x"]);
  hook("Notification", { notification_type: "permission_prompt", message: "Claude needs your permission" });
  assert.deepEqual(activity(), ["waiting", "permission", "Bash: touch x"]);
  hook("PostToolBatch");
  assert.deepEqual(activity(), ["working"]);
  hook("Stop", { last_assistant_message: "\nAll done.\nDetails", background_tasks: [] });
  assert.deepEqual(activity(), ["done", "All done."]);
  hook("Notification", { notification_type: "idle_prompt", message: "Claude is waiting" });
  assert.deepEqual(activity(), ["done", "All done."]);
  hook("SessionEnd", { reason: "other" });
  assert.deepEqual(activity(), ["done", "All done."], "the daemon handles a session that was killed");
  hook("SessionEnd", { reason: "prompt_input_exit" });
  assert.deepEqual(activity(), ["exited"]);
});

test("follows errors, interrupts and questions", () => {
  hook("UserPromptSubmit");
  hook("StopFailure", { last_assistant_message: "API Error: Rate limit reached" });
  assert.deepEqual(activity(), ["waiting", "error", "API Error: Rate limit reached"]);
  hook("Interrupt");
  assert.deepEqual(activity(), ["waiting", "idle"]);
  hook("Notification", { notification_type: "elicitation_dialog", message: "Which one?" });
  assert.deepEqual(activity(), ["waiting", "input", "Which one?"]);
  hook("PostToolBatch");
  hook("PermissionRequest", { tool_name: "AskUserQuestion", tool_input: { questions: [{ question: "A or B?" }] } });
  assert.deepEqual(activity(), ["waiting", "input", "A or B?"]);
  hook("Notification", { notification_type: "permission_prompt", message: "Claude needs your permission" });
  assert.deepEqual(activity(), ["waiting", "input", "A or B?"]);
  hook("PermissionRequest", { tool_name: "ExitPlanMode", tool_input: {} });
  assert.deepEqual(activity(), ["waiting", "permission", "Approve the plan"]);
});

test("says what to do for a plan, with its title if there is one, and no internal name of a tool", () => {
  const messageFor = (tool_name: string, tool_input: Record<string, unknown> = {}) => {
    hook("PostToolBatch");
    hook("PermissionRequest", { tool_name, tool_input });
    return readState(file).message;
  };
  assert.equal(messageFor("ExitPlanMode", { plan: "\n# Move `a` to **b**\n\n1. Move it." }), "Approve the plan: Move a to b");
  assert.equal(messageFor("ExitPlanMode", { plan: "# Plan: Move a\n" }), "Approve the plan: Move a");
  for (const plan of ["1. Move it.", "", `# ${"long ".repeat(30)}`, 5]) assert.equal(messageFor("ExitPlanMode", { plan }), "Approve the plan");
  assert.equal(messageFor("EnterPlanMode"), "Plan mode");
  assert.equal(messageFor("mcp__linear__list_issues", { url: "x" }), "linear · list_issues: x");
  assert.equal(messageFor("Bash", { command: "ls" }), "Bash: ls");
});

test("a permission notification without a request, and an idle prompt after a lost Stop", () => {
  hook("UserPromptSubmit");
  hook("Notification", { notification_type: "permission_prompt", message: "Network access" });
  assert.deepEqual(activity(), ["waiting", "permission", "Network access"]);
  hook("UserPromptSubmit");
  hook("Notification", { notification_type: "idle_prompt" });
  assert.deepEqual(activity(), ["waiting", "idle"]);
});

test("stays at working while a background agent runs, but not for a background shell", () => {
  hook("UserPromptSubmit");
  hook("Stop", { background_tasks: [{ type: "shell" }, { type: "subagent" }] });
  assert.deepEqual(activity(), ["working"]);
  hook("Stop", { background_tasks: [{ type: "shell" }] });
  assert.deepEqual(activity(), ["done"]);
});

test("reports only a change of status or reason, and keeps its time", () => {
  assert.equal(hook("UserPromptSubmit")?.status, "working");
  const { changed } = readState(file);
  assert.equal(hook("PreToolUse", { tool_name: "Read" }), undefined);
  assert.equal(readState(file).changed, changed);
  assert.equal(hook("PermissionRequest", { tool_name: "Bash" })?.reason, "permission");
  assert.equal(hook("PermissionRequest", { tool_name: "Edit" }), undefined);
});

test("the result stays until the next turn begins, and each end of a turn gives a new one", () => {
  mock.timers.enable({ apis: ["Date"], now: 1_000 });
  try {
    const result = () => {
      const { time, message } = readState(file).result ?? {};
      return time && [Date.parse(time), message];
    };
    hook("UserPromptSubmit");
    assert.equal(result(), undefined);
    hook("Stop", { last_assistant_message: "one" });
    assert.deepEqual(result(), [1_000, "one"]);
    mock.timers.tick(1_000);
    hook("Notification", { notification_type: "idle_prompt" });
    hook("SessionStart", { source: "resume" });
    assert.deepEqual([activity(), result()], [["waiting", "idle"], [1_000, "one"]]);
    hook("UserPromptSubmit");
    assert.equal(result(), undefined);
    hook("Stop", { last_assistant_message: "two" });
    const { changed } = readState(file);
    mock.timers.tick(1_000);
    // Claude went on by itself and used no tool.
    hook("Stop", { last_assistant_message: "three" });
    assert.deepEqual([readState(file).changed, result()], [changed, [3_000, "three"]]);
  } finally {
    mock.timers.reset();
  }
});

test("the first change after an update of orc keeps the result of a session that is done", () => {
  hook("Stop", { last_assistant_message: "one" });
  const { result, ...old } = readState(file);
  writeState(file, old);
  hook("SessionStart", { source: "resume" });
  assert.deepEqual(readState(file).result, { time: old.changed, message: "one" });
});

test("cuts a long message", () => {
  hook("Stop", { last_assistant_message: "x".repeat(500) });
  assert.equal(readState(file).message, `${"x".repeat(199)}…`);
});

test("a late hook does not bring back a removed session", async () => {
  await f.run(runRm, "t");
  hook("SessionEnd", { reason: "other" });
  assert.ok(!existsSync(file));
  assert.deepEqual(readdirSync(join(f.home, "web/state")), []);
  assert.match(log(), /SessionEnd web\/t: cannot read the state file/);
});

test("never throws, and logs bad input", () => {
  hook("Nope");
  runHook("Stop", () => "{", sessionEnv());
  assert.match(log(), /Nope web\/t: unknown hook event "Nope"\n.* Stop web\/t: .*JSON/);
  runHook("Stop", () => "{}", {});
});

test("the settings call the CLI for each event, and the CLI exits with 0 and prints nothing", () => {
  const settings = sessionSettings(f.config, f.domains.web!, "t", readState(file)) as { hooks: Record<string, { hooks: { command: string }[] }[]> };
  assert.deepEqual(Object.keys(settings.hooks), Object.keys(hookEvents("worker")));
  const command = settings.hooks.Stop?.[0]?.hooks[0]?.command ?? "";
  const source = command.replace("/src/cli.js", "/src/cli.ts"); // The tests run without a build.
  assert.notEqual(source, command);
  const run = (input: string) => execFileSync("sh", ["-c", source], { input, env: { ...sessionEnv(), NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE }, encoding: "utf8" });
  assert.equal(run('{"last_assistant_message":"hi"}'), "");
  assert.deepEqual(activity(), ["done", "hi"]);
  assert.equal(run("not json"), "");
});

/** Runs a hook of the lead or of the worker "t", and returns what it prints for Claude. */
function printed(role: Role, event: string, input: string): string {
  const texts: string[] = [];
  runHook(event, () => input, { ...sessionEnv(), ORC_SESSION: role === "lead" ? LEAD : "t" }, (text) => texts.push(text));
  return texts.join("\n");
}

function addLead(): string {
  const { state } = sessionFiles(f.home, "web", LEAD);
  const now = new Date(0).toISOString();
  writeState(state, { role: "lead", domain: "web", directory: join(f.home, "web"), created: now, changed: now, status: "working", tool: "Bash" });
  return state;
}

test("only the settings of a lead have the hooks for a compaction", () => {
  const compaction = (role: Role) => {
    const { SessionStart = "", ...others } = hookEvents(role);
    return [SessionStart.split("|").includes("compact"), "PreCompact" in others];
  };
  assert.deepEqual([compaction("lead"), compaction("worker")], [[true, true], [false, false]]);
  const settings = sessionSettings(f.config, f.domains.web!, LEAD, readState(addLead())) as { hooks: Record<string, { matcher?: string }[]> };
  assert.equal(settings.hooks.SessionStart?.[0]?.matcher, "startup|resume|clear|fork|compact");
  assert.ok(settings.hooks.PreCompact);
});

test("each write of the state gives another value, also if nothing else changes", () => {
  hook("Interrupt");
  const { write, ...before } = readState(file);
  hook("Interrupt");
  const { write: next, ...after } = readState(file);
  assert.deepEqual(after, before);
  assert.ok(write && next && write !== next);
});

test("each compaction of a lead gives one text for the summary and one after it, and changes no status", () => {
  const state = addLead();
  for (const trigger of ["auto", "manual"]) {
    const before = readFileSync(state, "utf8");
    assert.match(printed("lead", "PreCompact", JSON.stringify({ trigger })), /section "Facts for the memory"/);
    assert.match(printed("lead", "SessionStart", '{"source":"compact"}'), /^\[orc\] .*compacted[^]*"Facts for the memory"/);
    assert.equal(readFileSync(state, "utf8"), before);
    assert.equal(printed("lead", "PostToolBatch", "{}"), "");
    assert.equal(printed("lead", "UserPromptSubmit", '{"prompt":"next"}'), "", "a prompt gets no second reminder");
    writeState(state, JSON.parse(before));
  }
});

test("a lead gets no reminder without a compaction, and a worker never", () => {
  addLead();
  for (const source of ["startup", "resume", "clear", "fork"]) {
    assert.equal(printed("lead", "SessionStart", JSON.stringify({ source })), "");
  }
  hook("PreToolUse", { tool_name: "Bash" });
  const before = readFileSync(file, "utf8");
  assert.equal(printed("worker", "PreCompact", "{}"), "");
  assert.equal(printed("worker", "SessionStart", '{"source":"compact"}'), "");
  assert.equal(readFileSync(file, "utf8"), before);
});

test("bad input or a missing state gives no reminder and an entry in the log", () => {
  assert.equal(printed("lead", "PreCompact", "{}"), "");
  assert.match(log(), /PreCompact web\/lead: cannot read the state file/);
  addLead();
  assert.equal(printed("lead", "PreCompact", "{"), "");
  assert.match(log(), /PreCompact web\/lead: .*JSON/);
});

test("the end of a turn notes the background tasks, and only a new turn, a new start or the exit removes them", () => {
  const tasks = () => readState(file).backgroundTaskIds;
  const stop = (...ids: string[]) => hook("Stop", { background_tasks: ids.map((id) => ({ id, type: "shell" })) });
  hook("UserPromptSubmit");
  stop("a", "b");
  assert.deepEqual([activity(), tasks()], [["done"], ["a", "b"]]);
  hook("Notification", { notification_type: "idle_prompt" });
  hook("SessionStart", { source: "fork" });
  assert.deepEqual([activity(), tasks()], [["done"], ["a", "b"]], "after a move to the background of Claude Code");
  // Claude went on by itself and used no tool.
  stop("b");
  assert.deepEqual(tasks(), ["b"]);
  hook("SessionStart", { source: "clear" });
  assert.deepEqual([activity(), tasks()], [["waiting", "idle"], ["b"]], "the process is the same");
  for (const [event, input] of [["UserPromptSubmit", {}], ["SessionStart", { source: "resume" }], ["SessionStart", { source: "startup" }], ["SessionEnd", { reason: "prompt_input_exit" }]] as const) {
    stop("a");
    assert.deepEqual(tasks(), ["a"]);
    hook(event, input);
    assert.equal(tasks(), undefined, event);
  }
  stop();
  assert.equal(tasks(), undefined);
});

test("a scheduled prompt is no background task, and an older version of Claude Code sends no list", () => {
  runHook("Stop", () => JSON.stringify({ background_tasks: [], session_crons: [{ id: "c", schedule: "0 9 * * *" }] }), sessionEnv());
  assert.deepEqual([activity(), readState(file).backgroundTaskIds], [["done"], undefined]);
  hook("Stop");
  hook("Stop", { background_tasks: [{ type: "shell" }] });
  assert.deepEqual([activity(), readState(file).backgroundTaskIds], [["done"], undefined]);
});

test("a prompt that waited begins the next turn without a hook, so the end of a turn says working", () => {
  const at = (second: number) => new Date(Date.now() + second * 1_000).toISOString();
  const queue = (operation: string, content?: string) => ({ type: "queue-operation", operation, timestamp: at(1), content });
  const prompt = (content: string, promptSource: string) => ({ type: "user", timestamp: at(2), promptSource, message: { content } });
  const start = prompt("go", "typed");
  const answer = { type: "assistant", timestamp: at(1), message: { content: [{ type: "text", text: "ok" }] } };
  const stopped = { type: "user", timestamp: at(1), message: { content: "[Request interrupted by user]" } };
  const after = (event: string, ...records: unknown[]) => {
    hook("UserPromptSubmit");
    hook(event, { last_assistant_message: "First.", transcript_path: f.writeTranscript("t", "a", [start, ...records]) });
    const { status, fromQueue } = readState(file);
    return fromQueue ? `${status}, from the queue` : status;
  };
  const begins = "working, from the queue";
  assert.equal(after("Stop", answer), "done");
  assert.equal(after("Stop", queue("enqueue", "next"), answer), begins);
  assert.equal(after("StopFailure", queue("enqueue", "next")), begins);
  // The hook of a stop can run before the rows of the next turn, or after them.
  assert.equal(after("Interrupt", queue("enqueue", "next"), queue("dequeue"), stopped), begins);
  assert.equal(after("Interrupt", queue("enqueue", "next"), queue("dequeue"), stopped, prompt("next", "queued")), begins);
  assert.equal(after("Interrupt", prompt("next", "queued"), stopped), "waiting");
  // The turn of a prompt that waited ends, and its answer is not in the transcript yet.
  assert.equal(after("Stop", stopped, prompt("next", "queued")), "done");
  // These begin no turn, or run a hook.
  assert.equal(after("Stop", queue("enqueue", "/context"), queue("enqueue", "<task-notification>x</task-notification>"), answer), "done");
  assert.equal(after("Stop", queue("enqueue", "next"), queue("popAll", "next"), answer), "done");
  assert.equal(after("Stop", queue("enqueue", "next"), queue("remove", "next"), { type: "attachment", attachment: { type: "queued_command", prompt: "next" } }, answer), "done");
  // Claude Code began this turn itself, and the answer is not in the transcript yet.
  const system = { ...prompt("The limit has reset.", "system"), isMeta: true };
  assert.equal(after("Stop", queue("enqueue", "The limit has reset."), queue("dequeue"), system), "done");
  // The next hook ends the mark, and the report of the first turn is not lost.
  after("Stop", queue("enqueue", "next"), answer);
  hook("PreToolUse", { tool_name: "Bash" });
  assert.equal(readState(file).fromQueue, undefined);
});

test("the lead gets the result of each turn, also if a prompt waited", () => {
  writeState(sessionFiles(f.home, "web", LEAD).state, { ...readState(file), role: LEAD } as never);
  const time = new Date(Date.now() + 1_000).toISOString();
  const transcript_path = f.writeTranscript("t", "a", [
    { type: "user", timestamp: time, promptSource: "typed", message: { content: "go" } },
    { type: "queue-operation", operation: "enqueue", timestamp: time, content: "next" },
  ]);
  hook("UserPromptSubmit");
  hook("Stop", { last_assistant_message: "First.", transcript_path });
  f.writeTranscript("t", "a", [{ type: "user", timestamp: time, promptSource: "typed", message: { content: "go" } }]);
  hook("Stop", { last_assistant_message: "Second.", transcript_path });
  assert.deepEqual(readMessages(f.home, "web", LEAD).filter(({ subject }) => subject?.endsWith("is done")).map(({ body }) => body), ["First.", "Second."]);
});
