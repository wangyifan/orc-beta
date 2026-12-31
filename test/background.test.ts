import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";
import { check } from "../src/daemon.ts";
import { runHook } from "../src/hook.ts";
import { runLead } from "../src/lead.ts";
import { readMessages } from "../src/mailbox.ts";
import { runProcess } from "../src/process.ts";
import { type Activity, readState, sessionFiles, updateActivity, writeState } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  await f.run(runLead, "start", "web");
  hook("SessionStart", A, 1, "startup");
  transcript(A);
});

afterEach(() => {
  mock.restoreAll();
  syncBuiltinESMExports();
  f.dispose();
});

const [A, B, C, D] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()] as [string, string, string, string];
const cwd = () => join(f.home, "web");
const stateFile = () => sessionFiles(f.home, "web", "lead").state;
const present = () => readFileSync(join(cwd(), "state/lead.conversation"), "utf8").trim();
const leadIs = (activity: Activity) => updateActivity(stateFile(), activity);
const launches = () => f.calls.filter(({ args }) => args.includes("new-session")).map(({ args }) => args.join(" "));
const stops = () => f.claudeCalls.filter((call) => call.startsWith("stop"));
const transcript = (id: string, age = 1) =>
  f.writeTranscriptOf(cwd(), id, [{ type: "assistant", timestamp: new Date(Date.now() - age * 1000).toISOString(), message: { id, stop_reason: "end_turn", content: [{ type: "text", text: id }] } }]);

/** A hook of a session with the settings of the lead. Its process has the number `pid`. */
function hook(event: string, id: string, pid: number | undefined, source?: string): void {
  const input = { source, transcript_path: join(f.claudeConfig, "projects", cwd().replace(/[^a-zA-Z0-9]/g, "-"), `${id}.jsonl`) };
  const env = { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: "lead", ...(pid && { CLAUDE_PID: String(pid) }) };
  runHook(event, () => JSON.stringify(input), env);
}

/** The user runs /background: the terminal ends, and the conversation goes on with a new id in another process. */
function toBackground(id = B, pid = 2): void {
  hook("SessionStart", id, pid, "fork");
  f.addAgent(id, { pid });
  transcript(id, 0);
  f.sessions["orc-web"] = [];
}

async function crashCheck(): Promise<string> {
  const old = new Date(Date.now() - 120_000).toISOString();
  writeState(stateFile(), { ...readState(stateFile()), created: old, changed: old });
  return f.run((_, context) => check(context));
}

test("stop also ends the lead in the background, and the next start continues the same conversation", async () => {
  toBackground();
  assert.equal(await f.run(runLead, "stop", "web"), `stopped "a task" (${B.slice(0, 8)}) in the background of Claude Code\nstopped web/lead`);
  assert.deepEqual([f.agents, present()], [[], B]);
  assert.match(await f.run(runLead, "start", "web"), /continues the last conversation/);
  assert.ok(launches().at(-1)?.includes(`--resume ${B} `));
});

test("stop of a lead that runs only in tmux lists the sessions one time and stops nothing else", async () => {
  assert.equal(await f.run(runLead, "stop", "web"), "stopped web/lead");
  assert.deepEqual(f.claudeCalls, ["agents --json"]);
  await assert.rejects(f.run(runLead, "stop", "web"), /web has no lead/);
});

test("stop finds a lead in the background without a tmux session and a state file", async () => {
  toBackground();
  await f.run(runLead, "stop", "web");
  f.addAgent(B, { pid: 2 });
  assert.match(await f.run(runLead, "stop", "web"), /stopped web\/lead/);
  assert.deepEqual(f.agents, []);
});

test("stop leaves other sessions alone, and names those in the same directory", async () => {
  const others = [f.addAgent(C, { name: "of the user" }), f.addAgent(D, { cwd: f.repo })];
  f.addAgent(randomUUID(), { id: "12345678", kind: "interactive" });
  const output = await f.run(runLead, "stop", "web");
  assert.match(output, new RegExp(`^warning: left "of the user" \\(${others[0]}\\) alone: .*"claude stop ${others[0]}"\nstopped web/lead$`));
  assert.deepEqual([stops(), f.agents], [[], ["12345678", ...others].sort()]);
});

test("stop also ends older conversations of the lead, but only in the process that had its settings", async () => {
  toBackground(B, 2);
  toBackground(C, 3);
  // The user opened this old conversation again without orc: no hook has seen the process.
  f.addAgent(A, { pid: 4 });
  const output = await f.run(runLead, "stop", "web");
  assert.deepEqual(stops().sort(), [B, C].map((id) => `stop ${id.slice(0, 8)}`).sort());
  assert.match(output, new RegExp(`left "a task" \\(${A.slice(0, 8)}\\) alone`));
});

test("a session of the user that has the number of an old process of the lead is not the lead", async () => {
  toBackground(B, 2);
  toBackground(C, 3);
  f.addAgent(B, { pid: 9 });
  const other = [f.addAgent(D, { pid: 2 }), B.slice(0, 8)];
  await f.run(runLead, "stop", "web");
  assert.deepEqual([stops(), f.agents], [[`stop ${C.slice(0, 8)}`], other.sort()]);
});

test("a session that the user starts from the list of agents is not the lead, also after /clear there", async () => {
  toBackground();
  hook("SessionStart", D, 5, "startup");
  hook("UserPromptSubmit", D, 5);
  transcript(D, -5);
  hook("Stop", D, 5);
  assert.equal(present(), B);
  hook("SessionStart", C, 5, "clear");
  hook("SessionStart", C, 6, "resume");
  assert.equal(present(), B);
  const other = f.addAgent(C, { pid: 6 });
  await f.run(runLead, "stop", "web");
  assert.deepEqual(f.agents, [other]);
});

test("after /clear in the background, the short id is that of the first conversation", async () => {
  toBackground();
  hook("SessionStart", C, 2, "clear");
  f.addAgent(C, { id: B.slice(0, 8), pid: 2 });
  assert.equal(present(), C);
  await f.run(runLead, "stop", "web");
  assert.deepEqual([stops(), f.agents], [[`stop ${B.slice(0, 8)}`], []]);
});

test("without the process in the hooks, only the present conversation is sure", async () => {
  hook("SessionStart", B, undefined, "fork");
  hook("SessionStart", C, undefined, "clear");
  f.addAgent(B);
  f.addAgent(C);
  await f.run(runLead, "stop", "web");
  assert.deepEqual(f.agents, [B.slice(0, 8)]);
});

test("a record of the hooks from before this version is not necessary", async () => {
  toBackground();
  writeFileSync(join(cwd(), "state/lead.starts"), "");
  await f.run(runLead, "stop", "web");
  assert.deepEqual(f.agents, []);
});

/** Each program still gets its own time limit, but it is over after a tenth of it. */
function shortenTimeouts(): void {
  const { spawn } = childProcess;
  mock.method(childProcess, "spawn", (command: string, args: string[], options: childProcess.SpawnOptions) =>
    spawn(command, args, { ...options, ...(options.timeout && { timeout: options.timeout / 10 }) }));
  syncBuiltinESMExports();
}

for (const [problem, script, reason] of [
  ["fails", "echo broken >&2; exit 1", /"claude agents --json" failed: broken/],
  ["prints no list", "echo usage", /printed no list/],
  ["hangs", "exec /bin/sleep 30", /failed: no answer within 5 s/],
] as const) {
  test(`stop closes the terminal if claude ${problem}, and says what to do`, async () => {
    writeFileSync(f.claude, `#!/bin/sh\n${script}\n`);
    if (problem === "hangs") shortenTimeouts();
    const output = await f.run(runLead, "stop", "web");
    assert.match(output, reason);
    assert.match(output, /Look with "claude agents", and stop it with "claude stop <id>"\nstopped web\/lead$/);
    assert.deepEqual([f.sessions["orc-web"], existsSync(stateFile())], [[], false]);
  });
}

test("a program that hangs ends at the timeout, also if its child holds the output open", async () => {
  const begin = Date.now();
  const { code, stderr } = await runProcess("/bin/sh", ["-c", "/bin/sleep 3 & wait"], { timeoutMs: 100 });
  assert.deepEqual([code, stderr], [1, "no answer within 0.1 s"]);
  assert.ok(Date.now() - begin < 2_000);
});

test("if claude cannot stop the lead, stop reports it, and new does not start a second lead", async () => {
  toBackground();
  leadIs({ status: "done" });
  const script = readFileSync(f.claude, "utf8");
  writeFileSync(f.claude, script.replace("exec /bin/rm", "echo no >&2; exit 1; :"));
  const id = B.slice(0, 8);
  await assert.rejects(f.run(runLead, "new", "web", "--no-handoff"), new RegExp(`no new lead, .*"claude stop ${id}"`));
  assert.deepEqual([launches().length, present(), readState(stateFile()).status], [1, B, "done"]);
  await assert.rejects(f.run(runLead, "stop", "web"), new RegExp(`still runs in the background of Claude Code \\(run "claude stop ${id}"\\)`));
  assert.ok(!existsSync(stateFile()), "the daemon does not start it again");
});

test("start opens a lead that runs in the background, and keeps its state", async () => {
  toBackground();
  leadIs({ status: "working", tool: "Bash" });
  assert.match(await f.run(runLead, "start", "web"), /^opened web\/lead, which runs in the background of Claude Code\n/);
  assert.ok(launches().at(-1)?.endsWith(`${f.claude} attach ${B.slice(0, 8)}`));
  assert.deepEqual([readState(stateFile()).status, readState(stateFile()).tool, stops()], ["working", "Bash", []]);
});

test("start continues the conversation if the process in the background was killed", async () => {
  toBackground();
  f.addAgent(B, { pid: undefined });
  assert.match(await f.run(runLead, "start", "web"), /continues the last conversation/);
  assert.ok(launches().at(-1)?.includes(`--resume ${B} `));
  f.sessions["orc-web"] = [];
  f.addAgent(C, { pid: undefined });
  assert.ok(!(await f.run(runLead, "stop", "web")).includes("alone"));
});

test("start takes the status from Claude Code if orc has none", async () => {
  for (const [status, expected] of [["busy", "working"], ["waiting", "waiting input"], ["idle", "waiting idle"]]) {
    toBackground();
    leadIs({ status: "exited" });
    f.addAgent(B, { pid: 2, status });
    await f.run(runLead, "start", "web");
    const state = readState(stateFile());
    assert.equal([state.status, state.reason].filter(Boolean).join(" "), expected);
  }
});

test("the daemon opens a lead in the background one time, without a message about a crash", async () => {
  toBackground();
  leadIs({ status: "working" });
  assert.equal(await crashCheck(), "opened web/lead again, because it runs in the background of Claude Code");
  assert.deepEqual([readMessages(f.home, "web", "lead"), readState(stateFile()).status], [[], "working"]);
  assert.equal(await crashCheck(), "");
});

test("the daemon starts a lead as before if claude cannot list the sessions", async () => {
  toBackground();
  writeFileSync(f.claude, "#!/bin/sh\nexit 1\n");
  assert.match(await crashCheck(), /^warning: orc cannot see if web\/lead runs .*\nstarted web\/lead again, because its session was gone$/);
  assert.ok(launches().at(-1)?.includes(`--resume ${B} `));
});

test("the handoff reaches a lead in the background, and new stops it", async () => {
  toBackground();
  leadIs({ status: "done" });
  // After the left arrow, the terminal shows the list of agents.
  f.sessions["orc-web"] = ["lead"];
  assert.match(await f.run(runLead, "handoff", "web"), /^asked web\/lead/);
  assert.ok(launches().at(-1)?.endsWith(`attach ${B.slice(0, 8)}`));
  assert.equal(readMessages(f.home, "web", "lead").length, 1);

  writeFileSync(join(cwd(), "handoff.md"), "Go on.");
  leadIs({ status: "working" });
  f.sessions["orc-web"] = [];
  await assert.rejects(f.run(runLead, "new", "web"), /in the middle of a turn/);
  leadIs({ status: "done" });
  assert.match(await f.run(runLead, "new", "web"), /started web\/lead \(new conversation\)/);
  assert.deepEqual(f.agents, []);
  assert.ok(!/attach|--resume/.test(launches().at(-1) ?? ""));
});

test("a domain without a directory has no lead to stop", async () => {
  f.addDomain("data", { app: f.repo });
  f.addAgent(C, { cwd: join(f.root, "gone") });
  await assert.rejects(f.run(runLead, "stop", "data"), /data has no lead/);
  mkdirSync(join(f.home, "data"));
  await assert.rejects(f.run(runLead, "stop", "data"), /data has no lead/);
});
