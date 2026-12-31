import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { check } from "../src/daemon.ts";
import { hookLog, runHook } from "../src/hook.ts";
import { runLead } from "../src/lead.ts";
import { readMessages } from "../src/mailbox.ts";
import { runNew } from "../src/new.ts";
import { runResume } from "../src/resume.ts";
import { runLs, runRm } from "../src/sessions.ts";
import { type Activity, readState, sessionFiles, type SessionState, updateActivity, writeState } from "../src/state.ts";
import { Fixture } from "./fixture.ts";

let f: Fixture;

beforeEach(async () => {
  f = new Fixture();
  writeFileSync(join(f.root, "task.md"), "the task");
  await f.run(runLead, "start", "web");
  await f.run(runNew, "web", "t", "--prompt", join(f.root, "task.md"));
  for (const session of ["lead", "t"]) change(session, { created: minutesAgo(60), changed: minutesAgo(30), status: "working" });
  f.calls.length = 0;
});

afterEach(() => f.dispose());

const files = (session = "t") => sessionFiles(f.home, "web", session);
const state = (session = "t") => readState(files(session).state);
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const change = (session: string, part: Partial<SessionState>) => writeState(files(session).state, { ...state(session), ...part } as SessionState);
const is = (session: string, activity: Activity) => updateActivity(files(session).state, activity);
const inbox = () => readMessages(f.home, "web", "lead").map(({ subject }) => subject);
const runCheck = () => f.run((_, context) => check(context));
const launches = () => f.calls.filter(({ args }) => args.includes("new-session")).map(({ args }) => args);
const conversation = [{ type: "user", message: { content: "q" } }];

function endAll(): void {
  f.sessions["orc-web"] = [];
}

test("after a reboot, the lead continues its conversation and hears about its worker", async () => {
  f.writeTranscriptOf(join(f.home, "web"), "a", conversation);
  endAll();
  assert.equal(await runCheck(), "started web/lead again, because its session was gone\nweb/t ended before it was done");
  assert.deepEqual(f.sessions["orc-web"], ["lead"]);
  assert.ok(launches()[0]?.join(" ").includes("--resume a --system-prompt-snapshot off"));
  assert.deepEqual(inbox(), ["your session ended in the middle of a turn, and orc started it again", "web/t ended before it was done"]);
  assert.match(await f.run(runLs), /^web\/t .* exited /m);

  assert.equal(await runCheck(), "", "says it one time");
  assert.equal(launches().length, 1);
});

test("a lead that was idle gets no message about its restart, and one that ends at once waits for the next try", async () => {
  is("lead", { status: "waiting", reason: "idle" });
  is("t", { status: "done" });
  endAll();
  assert.match(await runCheck(), /^started web\/lead again/);
  assert.deepEqual([inbox(), state().status], [[], "done"]);
  endAll();
  is("lead", { status: "waiting", reason: "idle" });
  assert.equal(await runCheck(), "");
  change("lead", { created: minutesAgo(2) });
  rmSync(f.claude);
  assert.match(await runCheck(), /^error: cannot start web\/lead again: cannot find "claude" on PATH$/);
  assert.equal(await runCheck(), "", "no loop");
});

test("the last result of a lead stays through a restart after a crash, but not in a new conversation", async () => {
  is("lead", { status: "done", message: "ok" });
  const { result } = state("lead") as SessionState;
  endAll();
  await runCheck();
  assert.deepEqual([state("lead").status, state("lead").result], ["starting", result]);
  is("lead", { status: "waiting", reason: "idle" });
  assert.deepEqual([result?.message, state("lead").result], ["ok", result]);
  await f.run(runLead, "new", "web", "--no-handoff");
  assert.equal(state("lead").result, undefined);
});

test("without a lead, the user gets a ping about a lost worker", async () => {
  await f.run(runLead, "stop", "web");
  f.domains.web!.slack = { channel: "C1", tokenEnv: "NO_TOKEN" };
  endAll();
  // The missing token shows that orc tried to send the ping.
  assert.match(await runCheck(), /^web\/t ended before it was done\nerror: the environment variable NO_TOKEN is not set/);
});

test("an exit of the user is final", async () => {
  const exit = (session: string) =>
    runHook("SessionEnd", () => JSON.stringify({ reason: "prompt_input_exit" }), { ORC_HOME: f.home, ORC_DOMAIN: "web", ORC_SESSION: session });
  exit("t");
  exit("lead");
  endAll();
  assert.equal(await runCheck(), "");
  assert.deepEqual(f.sessions["orc-web"], []);
  assert.deepEqual(inbox(), ["the user closed web/t before it was done"]);
});

test("does not take a session that starts, waits in the queue or is being removed for a crash", async () => {
  endAll();
  change("lead", { status: "exited" });
  change("t", { status: "starting", changed: new Date().toISOString() });
  assert.equal(await runCheck(), "");
  change("t", { status: "queued" });
  assert.equal(await runCheck(), "");

  change("t", { status: "working" });
  f.sessions["orc-web"] = ["t"];
  let during: Promise<string> | undefined;
  f.intercept = (command) => {
    // The session is gone, but its state file is still there.
    if (command === "kill-session") during = runCheck();
    return undefined;
  };
  await f.run(runRm, "web/t");
  assert.equal(await during, "");
  assert.deepEqual(inbox(), []);
});

test("resume continues the conversation, and does not run the task again", async () => {
  f.writeTranscript("t", "a", conversation);
  await assert.rejects(f.run(runResume, "t"), /web\/t still runs/);
  endAll();
  await runCheck();
  const { created } = state();
  assert.equal(await f.run(runResume, "t", "Go on."), "resumed web/t (continues the conversation)");
  assert.ok(launches().at(-1)?.join(" ").includes("--resume"));
  assert.equal(readFileSync(files().prompt, "utf8"), "[from: user] Go on.");
  assert.deepEqual([state().status, state().message, state().created], ["starting", undefined, created]);

  endAll();
  await f.run(runResume, "t");
  assert.ok(!existsSync(files().prompt), "without a text, claude waits for a prompt");
});

test("after a crash, resume uses the model and effort of the start, also if the config changed", async () => {
  f.domains.web!.worker = { model: "opus", effort: "high" };
  await f.run(runNew, "web", "u");
  is("u", { status: "working" });
  f.writeTranscript("u", "a", conversation);
  f.domains.web!.worker = { model: "sonnet", effort: "low" };
  endAll();
  await runCheck();
  await f.run(runResume, "u");
  assert.ok(launches().at(-1)?.join(" ").includes("--resume a --system-prompt-snapshot off --model opus --effort high --settings"));

  f.writeTranscript("t", "a", conversation);
  await f.run(runResume, "t");
  const args = launches().at(-1) ?? [];
  assert.ok(args.includes("--resume"));
  assert.ok(!args.includes("--model") && !args.includes("--effort"), "a worker without values keeps the settings of the user");
});

test("resume starts the task if the worker never got to it", async () => {
  endAll();
  f.callerDomain = "web";
  f.env.ORC_SESSION = "lead";
  assert.equal(await f.run(runResume, "t", "Use blue."), "resumed web/t (new conversation)");
  assert.ok(!launches().at(-1)?.includes("--resume"));
  assert.equal(readFileSync(files().prompt, "utf8"), "[orc] Task from the user:\n\nthe task\n\n[from: lead] Use blue.");
});

test("resume rejects leads, queued tasks, workers without a worktree and agents without the right", async () => {
  endAll();
  await assert.rejects(f.run(runResume, "web/lead"), /is not a worker \(use "orc lead start web"\)/);
  await assert.rejects(f.run(runResume, "t", "!ls"), /shell mode/);
  f.callerDomain = "web";
  f.env.ORC_SESSION = "other";
  await assert.rejects(f.run(runResume, "t"), /only a lead can resume a worker/);
  f.env.ORC_SESSION = "lead";
  writeFileSync(files().control, '{"spoke":false}');
  await assert.rejects(f.run(runResume, "t"), /only the user can resume it/);
  change("t", { status: "queued" });
  await assert.rejects(f.run(runResume, "t"), /still in the queue/);
  change("t", { status: "exited" });
  rmSync(f.worktree("t"), { recursive: true });
  await assert.rejects(f.run(runResume, "t"), /has no worktree any more \(remove it with "orc rm web\/t"\)/);
});

test("moves a large log away", async () => {
  const log = hookLog(f.home);
  writeFileSync(log, "x".repeat(1024 * 1024 + 1));
  await runCheck();
  assert.deepEqual([existsSync(log), existsSync(`${log}.1`)], [false, true]);
  writeFileSync(log, "small");
  await runCheck();
  assert.equal(readFileSync(log, "utf8"), "small");
});
