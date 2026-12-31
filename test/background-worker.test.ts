import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { check } from "../src/daemon.ts";
import { runGc } from "../src/gc.ts";
import { type HookInput, runHook } from "../src/hook.ts";
import { runLead } from "../src/lead.ts";
import { readMessages } from "../src/mailbox.ts";
import { runNew } from "../src/new.ts";
import { runResume } from "../src/resume.ts";
import { runLs, runRm } from "../src/sessions.ts";
import { type Activity, readState, sessionFiles, updateActivity, type WorkerState, writeState } from "../src/state.ts";
import { FakeTui } from "./fake-tui.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runLead, "start", "web");
  await f.run(runNew, "web", "t");
  hook("SessionStart", A, 1, { source: "startup" });
  transcript(A);
  f.calls.length = 0;
});

afterEach(() => f.dispose());

const [A, B, C] = [randomUUID(), randomUUID(), randomUUID()] as [string, string, string];
const short = (id: string) => id.slice(0, 8);
const files = () => sessionFiles(f.home, "web", "t");
const state = () => readState(files().state) as WorkerState;
const is = (activity: Activity) => updateActivity(files().state, activity);
const status = () => [state().status, state().reason ?? state().tool].filter(Boolean).join(" ");
const inbox = () => readMessages(f.home, "web", "lead").map(({ subject }) => subject);
const stops = () => f.claudeCalls.filter((call) => call.startsWith("stop"));
const launches = () => f.calls.filter(({ args }) => args.includes("new-session")).map(({ args }) => args.join(" "));
const path = (id: string) => join(f.claudeConfig, "projects", f.worktree("t").replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`);
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
const answer = (id: string, age = 1) => ({ type: "assistant", timestamp: ago(age), message: { id, stop_reason: "end_turn", content: [{ type: "text", text: id }] } });
const transcript = (id: string, ...others: object[]) => f.writeTranscript("t", id, [answer(id), ...others]);
const runCheck = () => f.run((_, context) => check(context));
/** The daemon does not wait for a start that began long ago. */
const age = () => writeState(files().state, { ...state(), changed: ago(120) });

/** A hook of a session with the settings of the worker. Its process has the number `pid`. */
function hook(event: string, id: string, pid: number, input: HookInput = {}): void {
  const env = { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "t", CLAUDE_PID: String(pid) };
  runHook(event, () => JSON.stringify({ transcript_path: path(id), ...input }), env);
}

/** The user runs /background. Claude Code runs the same hook as after /exit first. The number of this test is a process that runs. */
function toBackground(id = B, pid = 2, agent = {}): void {
  transcript(A, { type: "continued-in", timestamp: ago(0), continuedInSessionId: id }, { type: "user", timestamp: ago(0), message: { content: [] } });
  hook("SessionEnd", A, 1, { reason: "prompt_input_exit" });
  hook("SessionStart", id, pid, { source: "fork" });
  f.addAgent(id, { pid, cwd: f.worktree("t"), ...agent });
  f.sessions["orc-web"] = ["lead"];
}

/** Lets `claude stop` run a command first. */
function onStop(command: string): void {
  writeFileSync(f.claude, readFileSync(f.claude, "utf8").replace("exec /bin/rm", `${command}; exec /bin/rm`));
}

test("rm stops the worker in the background, and the name is free again", async () => {
  is({ status: "working" });
  toBackground();
  assert.equal(await f.run(runRm, "t"), `stopped "a task" (${short(B)}) in the background of Claude Code\nremoved web/t (branch orc/web/t deleted)`);
  assert.deepEqual([f.agents, existsSync(f.worktree("t")), existsSync(files().starts)], [[], false, false]);

  await f.run(runNew, "web", "t");
  f.addAgent(B, { pid: 2, cwd: f.root });
  await f.run(runRm, "t");
  assert.deepEqual(f.agents, [short(B)], "an old conversation is not the new worker");
});

test("rm of a worker that runs only in tmux lists the sessions one time", async () => {
  await f.run(runRm, "t");
  assert.deepEqual(f.claudeCalls, ["agents --json"]);
});

test("rm also stops a worker whose terminal shows it from the background, or the list of agents", async () => {
  toBackground();
  f.sessions["orc-web"] = ["lead", "t"];
  await f.run(runRm, "t");
  assert.deepEqual([f.agents, f.sessions["orc-web"]], [[], ["lead"]]);
});

test("a refused rm does not stop the worker", async () => {
  is({ status: "working" });
  toBackground();
  writeFileSync(join(f.worktree("t"), "new.txt"), "");
  await assert.rejects(f.run(runRm, "t"), /has uncommitted changes/);
  assert.deepEqual([stops(), status()], [[], "working"]);
});

test("rm keeps what the worker writes until it stops", async () => {
  is({ status: "working" });
  toBackground();
  onStop(`: > "${f.worktree("t")}/late.txt"`);
  await assert.rejects(f.run(runRm, "t"), /^Error: stopped web\/t, but removed nothing: it has uncommitted changes in .*"orc resume web\/t"/);
  assert.deepEqual([f.agents, existsSync(join(f.worktree("t"), "late.txt")), status()], [[], true, "exited"]);
  assert.equal(await runCheck(), "", "the lead hears of no crash");
});

test("rm removes nothing if Claude Code cannot stop the worker, or cannot list the sessions", async () => {
  toBackground();
  f.sessions["orc-web"] = ["lead", "t"];
  const script = readFileSync(f.claude, "utf8");
  writeFileSync(f.claude, script.replace("exec /bin/rm", "echo no >&2; exit 1; :"));
  await assert.rejects(f.run(runRm, "t"), new RegExp(`removed nothing, because web/t still runs .*"claude stop ${short(B)}"`));
  writeFileSync(f.claude, "#!/bin/sh\nexit 1\n");
  await assert.rejects(f.run(runRm, "t"), /removed nothing, because orc cannot see if web\/t runs/);
  assert.deepEqual([f.sessions["orc-web"], existsSync(f.worktree("t")), f.agents], [["lead", "t"], true, [short(B)]]);
});

test("rm leaves an unknown session in the worktree alone, and keeps its files", async () => {
  mkdirSync(join(f.worktree("t"), "src"));
  hook("SessionStart", C, 5, { source: "startup" }); // From the list of agents.
  hook("UserPromptSubmit", C, 5);
  for (const cwd of [f.worktree("t"), join(f.worktree("t"), "src")]) {
    const other = f.addAgent(C, { pid: 5, cwd, name: "of the user" });
    await assert.rejects(f.run(runRm, "t"), new RegExp(`removed nothing, because "of the user" \\(${other}\\) runs in the worktree`));
    assert.deepEqual([stops(), f.agents, f.sessions["orc-web"], state().conversation], [[], [other], ["lead", "t"], A]);
  }
});

test("lead stop does not name a worker in the background", async () => {
  toBackground();
  assert.equal(await f.run(runLead, "stop", "web"), "stopped web/lead");
  assert.deepEqual(f.agents, [short(B)]);
});

test("a worker without a note of its starts: only the present conversation is sure", async () => {
  toBackground();
  writeFileSync(files().starts, "");
  const old = f.addAgent(A, { pid: 1, cwd: f.worktree("t") });
  await assert.rejects(f.run(runRm, "t"), new RegExp(`\\(${old}\\) runs in the worktree`));
  f.addAgent(A, { kind: "interactive" });
  assert.match(await f.run(runRm, "t"), new RegExp(`\\(${short(B)}\\)`));
});

test("resume opens a worker in the background, and keeps its turn", async () => {
  is({ status: "working", tool: "Bash" });
  toBackground();
  assert.equal(await f.run(runResume, "t"), "opened web/t, which runs in the background of Claude Code");
  assert.ok(launches().at(-1)?.endsWith(`${f.claude} attach ${short(B)}`));
  assert.deepEqual([status(), stops(), f.sessions["orc-web"]], ["working Bash", [], ["lead", "t"]]);
});

test("resume brings a text to a worker in the background, or says that it did not", async () => {
  toBackground();
  const start = f.tmux.newSession.bind(f.tmux);
  f.tmux.newSession = async (...args) => {
    await start(...args);
    f.tui = new FakeTui();
  };
  assert.match(await f.run(runResume, "t", "Use blue."), /^opened web\/t, .*\nsent to web\/t$/);
  assert.deepEqual(f.pasted, ["[from: user] Use blue."]);

  f.sessions["orc-web"] = ["lead"];
  f.tmux.newSession = async () => {
    f.sessions["orc-web"]?.push("t");
    f.tui = Object.assign(new FakeTui(), { box: "a draft" });
  };
  await assert.rejects(f.run(runResume, "t", "Use red."), /^Error: web\/t is open, but it did not get your text: the input box of web\/t already has text/);
});

test("resume continues a worker whose process in the background was killed", async () => {
  toBackground();
  transcript(B);
  f.addAgent(B, { pid: undefined, cwd: f.worktree("t") });
  assert.match(await f.run(runResume, "t"), /^resumed web\/t \(continues the conversation\)/);
  assert.ok(launches().at(-1)?.includes(`--resume ${B} `));
});

test("a move to the background is no exit: the status stays, and the lead gets no message", () => {
  is({ status: "working", tool: "Bash" });
  toBackground();
  assert.deepEqual([status(), inbox()], ["working Bash", []]);
  is({ status: "done" });
  toBackground();
  assert.deepEqual([status(), inbox()], ["done", []]);
  // An old record of a move does not hide a real /exit.
  is({ status: "working" });
  transcript(B, { type: "continued-in", timestamp: ago(60), continuedInSessionId: C });
  hook("SessionEnd", B, 2, { reason: "prompt_input_exit" });
  assert.deepEqual([status(), inbox()], ["exited", ["the user closed web/t before it was done"]]);
});

test("the daemon opens a worker in the background again, and reports no crash", async () => {
  for (const activity of [{ status: "working" }, { status: "done" }] as const) {
    is(activity);
    toBackground(B, process.pid);
    writeState(files().state, { ...state(), opened: ago(120) });
    assert.equal(await runCheck(), "opened web/t again, because it runs in the background of Claude Code");
    assert.deepEqual([f.sessions["orc-web"], inbox(), state().status], [["lead", "t"], [], activity.status]);
    f.sessions["orc-web"] = ["lead"];
    assert.equal(await runCheck(), "", "not in a loop");
  }
});

test("the daemon does not ask Claude Code about a worker that is done and has ended", async () => {
  is({ status: "done" });
  f.sessions["orc-web"] = ["lead"];
  assert.equal(await runCheck(), "");
  assert.deepEqual(f.claudeCalls, []);
});

test("after a reboot, a worker from the background is lost as before", async () => {
  is({ status: "working" });
  toBackground();
  f.addAgent(B, { pid: undefined, cwd: f.worktree("t") });
  assert.equal(await runCheck(), "web/t ended before it was done");
  assert.deepEqual([status(), inbox()], ["exited", ["web/t ended before it was done"]]);
});

test("a worker that works in the background keeps its slot", async () => {
  f.maxWorkers = 1;
  is({ status: "working" });
  toBackground(B, process.pid);
  assert.match(await f.run(runNew, "web", "next"), /^queued web\/next/);
  is({ status: "done" });
  assert.match(await f.run(runNew, "web", "third"), /^queued web\/third/, "the older one goes first");
  assert.match(await f.run(runLs), /web\/next .* queued/);
});

test("gc stops an old worker in the background, and keeps one with an unknown session", async () => {
  is({ status: "done" });
  toBackground();
  age();
  const other = f.addAgent(C, { pid: 5, cwd: f.worktree("t") });
  assert.match(await f.run(runGc, "--days", "0"), new RegExp(`^warning: cannot remove web/t: removed nothing, .*${other}`));
  f.addAgent(C, { pid: 5, cwd: f.root });
  assert.match(await f.run(runGc, "--days", "0"), /removed web\/t/);
  assert.deepEqual(f.agents, [other]);
});
